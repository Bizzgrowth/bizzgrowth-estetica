/**
 * «IA de WhatsApp», el apagado general de la IA desde el menú de Chatwoot.
 * Portado de abogados (`panel-incrustado/src/extensiones/interruptores.ts`, que a su vez viene de
 * una instalación real, donde nació de un fallo real: al apagar el bot a mano, dos conversaciones se quedaron en
 * `pending` sin nadie).
 *
 * ── Qué es «encendida»
 *
 * Que el Agent Bot de la línea esté conectado a su bandeja (`set_agent_bot`), lo mismo que el ajuste
 * nativo de Chatwoot. Sin bot, Chatwoot no le manda eventos al agente. Al apagar, las conversaciones
 * `pending` (las que llevaba el bot) pasan a `open` y al equipo de la línea (contact center, id 1).
 *
 * El estado nunca se recuerda aquí: se le pregunta a Chatwoot antes y después.
 *
 * `CRM_INTERRUPTORES_IA="4:1:WhatsApp +57 300 111 2222:1"` → `bandeja:bot:nombre[:equipo]`, varias
 * separadas por comas. Vacía (por defecto): no hay interruptor y el menú no lo enseña.
 */

export interface InterruptorDeLinea {
  bandeja: string;
  botId: number;
  nombre: string;
  /** Equipo al que pasan las conversaciones al apagar. */
  equipo?: number;
}

/** `"4:1:WhatsApp (300):1,1:1:Pruebas"` → las líneas. Lanza si una entrada está mal o se repite. */
export function leerInterruptores(crudo: string | undefined): InterruptorDeLinea[] {
  const texto = (crudo ?? '').trim();
  if (!texto) return [];
  const lineas = texto.split(',').map((parte) => {
    const m = /^\s*(\d+)\s*:\s*(\d+)\s*:\s*([^:]+?)\s*(?::\s*(\d+)\s*)?$/.exec(parte);
    if (!m) throw new Error(`CRM_INTERRUPTORES_IA: «${parte.trim()}» no es «bandeja:bot:nombre[:equipo]»`);
    const [, bandeja, bot, nombre, equipo] = m;
    return { bandeja: String(Number(bandeja)), botId: Number(bot), nombre: nombre!, ...(equipo ? { equipo: Number(equipo) } : {}) };
  });
  const vistas = new Set<string>();
  for (const l of lineas) {
    if (vistas.has(l.bandeja)) throw new Error(`CRM_INTERRUPTORES_IA: la bandeja ${l.bandeja} está dos veces`);
    vistas.add(l.bandeja);
  }
  return lineas;
}

export interface CuentaChatwoot {
  baseUrl: string;
  accountId: string;
  /** Token de un ADMINISTRADOR: conectar o quitar un bot es solo de administradores en Chatwoot. */
  token: string;
}

type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === 'object' ? (x as Obj) : {});

/** Una llamada a la API de la cuenta con el token del CRM. También la usa `lineas.ts` (req. 05), solo con GET. */
export async function api(c: CuentaChatwoot, ruta: string, metodo = 'GET', cuerpo?: unknown): Promise<Obj> {
  const r = await fetch(`${c.baseUrl}/api/v1/accounts/${c.accountId}${ruta}`, {
    method: metodo,
    headers: { 'api-access-token': c.token, 'Content-Type': 'application/json' },
    ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Chatwoot ${metodo} ${ruta.split('?')[0]} respondió ${r.status}`);
  const t = await r.text();
  return t ? o(JSON.parse(t)) : {};
}

export interface EstadoDeLinea {
  bandeja: string;
  nombre: string;
  encendido: boolean;
}

export async function estadoDeLinea(c: CuentaChatwoot, l: InterruptorDeLinea): Promise<EstadoDeLinea> {
  const r = await api(c, `/inboxes/${l.bandeja}/agent_bot`);
  return { bandeja: l.bandeja, nombre: l.nombre, encendido: Number(o(r.agent_bot).id) === l.botId };
}

/** Tope de vueltas al abrir las pendientes (25 por página): más es que algo no cambia. */
const MAX_PAGINAS = 40;

/** Pasa a `open` las `pending` de la bandeja y las da al equipo de la línea. Devuelve cuántas. */
async function abrirPendientes(c: CuentaChatwoot, l: InterruptorDeLinea): Promise<number> {
  let abiertas = 0;
  for (let vuelta = 0; vuelta < MAX_PAGINAS; vuelta++) {
    // Siempre la página 1: cada una que se abre sale de la lista.
    const r = await api(c, `/conversations?status=pending&inbox_id=${l.bandeja}&assignee_type=all&page=1`);
    const pendientes = (o(r.data).payload as Obj[] | undefined) ?? [];
    if (pendientes.length === 0) return abiertas;
    const antes = abiertas;
    for (const conv of pendientes) {
      const id = Number(conv.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      await api(c, `/conversations/${id}/toggle_status`, 'POST', { status: 'open' });
      // Con asesora, no se cambia de equipo: hacerlo le quitaría la conversación si no es de ese equipo
      // (v4.17.1 assignment_handler.rb, ensure_assignee_is_from_team).
      const meta = o(conv.meta);
      const conAsesora = !!meta.assignee && meta.assignee_type !== 'AgentBot';
      if (l.equipo && !conAsesora) await api(c, `/conversations/${id}/assignments`, 'POST', { team_id: l.equipo }).catch(() => undefined);
      abiertas += 1;
    }
    if (abiertas === antes) break;
  }
  return abiertas;
}

/** Enciende o apaga una línea. Devuelve el estado MEDIDO después; lanza si no quedó como se pidió. */
export async function cambiarLinea(
  c: CuentaChatwoot,
  l: InterruptorDeLinea,
  encender: boolean,
): Promise<EstadoDeLinea & { abiertas: number }> {
  await api(c, `/inboxes/${l.bandeja}/set_agent_bot`, 'POST', { agent_bot: encender ? l.botId : null });
  const abiertas = encender ? 0 : await abrirPendientes(c, l);
  const estado = await estadoDeLinea(c, l);
  if (estado.encendido !== encender) throw new Error(`Chatwoot no quedó ${encender ? 'encendido' : 'apagado'} tras pedirlo`);
  return { ...estado, abiertas };
}

/** la línea de pruebas (una bandeja de API de Chatwoot, la 5 «WhatsApp CRM») no cuenta para «una sola con IA». */
export const CANAL_LINEA_PRUEBAS = 'Channel::Api';

/**
 * solo UNA línea de WhatsApp con la IA encendida a la vez. Al encender una,
 * antes se apagan las demás encendidas (con `cambiarLinea`: sus conversaciones `pending` pasan a su equipo); si alguna no
 * se puede apagar, esta no se enciende (nunca dos a la vez). La línea de pruebas no cuenta y se deja como esté. Apagar
 * no toca a las demás. Solo mueve lo que ya existía (el bot de cada bandeja de `CRM_INTERRUPTORES_IA`): qué líneas PUEDEN
 * llevar IA lo sigue diciendo el servidor (`CRM_BANDEJAS_IA`, `CRM_INTERRUPTORES_IA` y `AGENTE_BANDEJAS` del agente).
 * Lo usan el menú «IA de WhatsApp» de Chatwoot y «Conexiones» del CRM: la misma regla en los dos.
 */
export async function cambiarLineaExclusiva(
  c: CuentaChatwoot,
  lineas: readonly InterruptorDeLinea[],
  l: InterruptorDeLinea,
  encender: boolean,
): Promise<EstadoDeLinea & { abiertas: number; apagadas: string[] }> {
  const apagadas: string[] = [];
  if (encender) {
    const r = await api(c, '/inboxes');
    const pruebas = new Set(
      (Array.isArray(r.payload) ? (r.payload as unknown[]) : [])
        .map(o)
        .filter((b) => b.channel_type === CANAL_LINEA_PRUEBAS)
        .map((b) => String(b.id)),
    );
    for (const otra of lineas) {
      if (otra.bandeja === l.bandeja || pruebas.has(otra.bandeja)) continue;
      if (!(await estadoDeLinea(c, otra)).encendido) continue;
      await cambiarLinea(c, otra, false);
      apagadas.push(otra.bandeja);
    }
  }
  return { ...(await cambiarLinea(c, l, encender)), apagadas };
}
