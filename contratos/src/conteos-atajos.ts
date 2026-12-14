/**
 * cómo se cuentan los atajos de la bandeja de Chatwoot (una sola implementación: la usa el CRM en
 * `backend/src/modulos/chatwoot-botones/conteos-atajos.ts`, con su caché y su tope, y la prueba del script de Chatwoot).
 * Sin nada de Node: solo recibe una función que le pregunta a Chatwoot.
 */

export interface CondicionAtajo {
  pos: string[];
  neg: string[];
  estados: string[] | null;
  sinAsesora: boolean;
  espera: number | null;
  desconocida: boolean;
}

export interface AtajoAContar {
  clave: string;
  cond: CondicionAtajo;
  /** Solo si `cond.desconocida`: las condiciones del filtro avanzado de Chatwoot. */
  payload: unknown[] | null;
}

export interface PedidoConteos {
  /** La consulta de la vista, sin etiquetas: `status`, `assignee_type`, `inbox_id`, `conversation_type`, `team_id`. */
  q: string;
  campo: 'all_count' | 'mine_count';
  /** Con un filtro de fecha: desde cuándo (segundos), por `last_activity_at`. */
  corte: number | null;
  atajos: AtajoAContar[];
}

export type Conteo = { n: number; mas: boolean } | null;

const PAGINAS_CONTAR = 4;
const MAX_ATAJOS = 30;
const ESTADOS = ['open', 'pending', 'resolved', 'snoozed', 'all'];
const ETIQUETA = /^[a-z0-9_-]{1,50}$/;
const CLAVE = /^[a-z0-9:_-]{1,60}$/;
const PARAMETROS: Record<string, RegExp> = {
  status: /^(open|pending|resolved|snoozed|all)$/,
  assignee_type: /^(me|unassigned|all|assigned)$/,
  inbox_id: /^\d{1,9}$/,
  team_id: /^\d{1,9}$/,
  conversation_type: /^(unattended|mention|participating)$/,
};

/** El pedido del navegador, validado; `null` si algo no tiene la forma esperada (no se le pregunta nada a Chatwoot). */
export function leerPedidoConteos(cuerpo: unknown): PedidoConteos | null {
  if (!cuerpo || typeof cuerpo !== 'object') return null;
  const c = cuerpo as Record<string, unknown>;
  if (typeof c.q !== 'string' || c.q.length > 300) return null;
  const params = new URLSearchParams(c.q);
  const limpio = new URLSearchParams();
  for (const [k, v] of params) {
    const regla = PARAMETROS[k];
    if (!regla || !regla.test(v) || limpio.has(k)) return null;
    limpio.set(k, v);
  }
  if (c.campo !== 'all_count' && c.campo !== 'mine_count') return null;
  const corte = c.corte === null || c.corte === undefined ? null : Number(c.corte);
  if (corte !== null && !(Number.isInteger(corte) && corte > 0)) return null;
  if (!Array.isArray(c.atajos) || c.atajos.length === 0 || c.atajos.length > MAX_ATAJOS) return null;
  const atajos: AtajoAContar[] = [];
  for (const crudo of c.atajos) {
    const a = crudo && typeof crudo === 'object' ? (crudo as Record<string, unknown>) : null;
    const cond = a && a.cond && typeof a.cond === 'object' ? (a.cond as Record<string, unknown>) : null;
    if (!a || !cond || typeof a.clave !== 'string' || !CLAVE.test(a.clave)) return null;
    const lista = (x: unknown) => (Array.isArray(x) && x.length <= 10 && x.every((l) => typeof l === 'string' && ETIQUETA.test(l)) ? (x as string[]) : null);
    const pos = lista(cond.pos);
    const neg = lista(cond.neg);
    const estados = cond.estados === null ? null : Array.isArray(cond.estados) && cond.estados.every((e) => ESTADOS.includes(String(e))) ? cond.estados.map(String) : undefined;
    const espera = cond.espera === null ? null : Number(cond.espera);
    if (!pos || !neg || estados === undefined || (espera !== null && !(Number.isInteger(espera) && espera >= 1 && espera <= 1440))) return null;
    const desconocida = cond.desconocida === true;
    const payload = desconocida ? (Array.isArray(a.payload) && a.payload.length > 0 && a.payload.length <= 10 ? a.payload : null) : null;
    if (desconocida && !payload) return null;
    atajos.push({ clave: a.clave, cond: { pos, neg, estados, sinAsesora: cond.sinAsesora === true, espera, desconocida }, payload });
  }
  return { q: limpio.toString().replace(/%5B%5D/g, '[]'), campo: c.campo, corte, atajos };
}

/** Lo que el CRM le pregunta a Chatwoot: GET de una ruta de la cuenta, o el POST del filtro avanzado. */
export type LlamarChatwoot = (metodo: 'GET' | 'POST', ruta: string, cuerpo?: unknown) => Promise<Record<string, unknown>>;

function numeroMeta(j: Record<string, unknown>, campo: string): number {
  const meta = j && typeof j.meta === 'object' && j.meta ? (j.meta as Record<string, unknown>) : {};
  const n = Number(meta[campo]);
  if (!(Number.isFinite(n) && n >= 0)) throw new Error(`respuesta sin meta.${campo}`);
  return Math.floor(n);
}

function cumple(cond: CondicionAtajo, c: Record<string, unknown>, ahora: number): boolean {
  const labels = Array.isArray(c.labels) ? (c.labels as unknown[]).map(String) : [];
  if (cond.pos.length && !cond.pos.some((l) => labels.includes(l))) return false;
  if (cond.neg.some((l) => labels.includes(l))) return false;
  if (cond.estados && !cond.estados.includes(String(c.status))) return false;
  const meta = c.meta && typeof c.meta === 'object' ? (c.meta as Record<string, unknown>) : {};
  if (cond.sinAsesora && meta.assignee) return false;
  if (cond.espera) {
    const w = Number(c.waiting_since);
    if (!(w > 0 && w <= ahora - cond.espera * 60)) return false;
  }
  return true;
}

/** Cuántas de la vista cumplen la condición del atajo (ver la cabecera). `ahora` en segundos. */
export async function contarAtajo(llamar: LlamarChatwoot, pedido: Pick<PedidoConteos, 'q' | 'campo' | 'corte'>, a: AtajoAContar, ahora: number): Promise<{ n: number; mas: boolean }> {
  const base = '/conversations';
  if (a.cond.desconocida) {
    const j = await llamar('POST', `${base}/filter?page=1`, { payload: a.payload });
    return { n: numeroMeta(j, 'all_count'), mas: false };
  }
  const cond = a.cond;
  const vista = new URLSearchParams(pedido.q);
  const estadoVista = vista.get('status') || 'open';
  if (cond.sinAsesora && vista.get('assignee_type') === 'me') return { n: 0, mas: false };
  if (cond.estados && estadoVista !== 'all' && !cond.estados.includes(estadoVista)) return { n: 0, mas: false };
  const texto = (p: URLSearchParams) => p.toString().replace(/labels%5B%5D=/g, 'labels[]=');
  if (pedido.corte !== null || cond.espera) {
    const q = new URLSearchParams(pedido.q);
    cond.pos.forEach((l) => q.append('labels[]', l));
    if (cond.estados && cond.estados.length === 1 && estadoVista === 'all') q.set('status', cond.estados[0]!);
    if (cond.sinAsesora && (q.get('assignee_type') || 'all') === 'all') q.set('assignee_type', 'unassigned');
    const orden = cond.espera ? 'waiting_since_asc' : 'last_activity_at_desc';
    const contiguo = (c: Record<string, unknown>) => {
      if (cond.espera) {
        const w = Number(c.waiting_since);
        return w > 0 && w <= ahora - cond.espera * 60;
      }
      return Number(c.last_activity_at) >= (pedido.corte as number);
    };
    let total = 0;
    for (let p = 1; p <= PAGINAS_CONTAR; p++) {
      const j = await llamar('GET', `${base}?${texto(q)}&sort_by=${orden}&page=${p}`);
      const data = j.data && typeof j.data === 'object' ? (j.data as Record<string, unknown>) : {};
      const lista = Array.isArray(data.payload) ? (data.payload as Record<string, unknown>[]) : null;
      if (!lista) throw new Error('lista sin payload');
      for (const c of lista) {
        if (!contiguo(c)) return { n: total, mas: false };
        if (cumple(cond, c, ahora) && (pedido.corte === null || Number(c.last_activity_at) >= pedido.corte)) total += 1;
      }
      if (lista.length < 25) return { n: total, mas: false };
    }
    return { n: total, mas: true };
  }
  const estados = estadoVista === 'all' ? cond.estados || ['all'] : [estadoVista];
  const campo = cond.sinAsesora ? 'unassigned_count' : pedido.campo;
  const meta = async (estado: string, etiquetas: string[]) => {
    const m = new URLSearchParams(pedido.q);
    m.set('status', estado);
    etiquetas.forEach((l) => m.append('labels[]', l));
    return numeroMeta(await llamar('GET', `${base}/meta?${texto(m)}`), campo);
  };
  const union = cond.pos.concat(cond.neg.filter((l) => !cond.pos.includes(l)));
  const ns = await Promise.all(
    estados.map(async (estado) => {
      if (cond.pos.length && cond.neg.length) return (await meta(estado, union)) - (await meta(estado, cond.neg));
      if (cond.pos.length) return meta(estado, cond.pos);
      if (cond.neg.length) return (await meta(estado, [])) - (await meta(estado, cond.neg));
      return meta(estado, []);
    }),
  );
  return { n: Math.max(0, ns.reduce((s, x) => s + x, 0)), mas: false };
}

