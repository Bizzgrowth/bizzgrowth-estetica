/**
 * los números de los atajos de la bandeja de Chatwoot, en UNA llamada al CRM.
 *
 * Antes, `botones-ia.js` pedía a Chatwoot un `…/conversations/meta` (o unas páginas de la lista) por atajo y por estado:
 * 12 a 23 peticiones del navegador cada vez que la asesora cambiaba de bandeja, todas detrás de la lista de Chatwoot y
 * compitiendo con ella. Ahora el script manda la vista (la consulta de la pestaña y la línea), el corte de la fecha y la
 * condición de cada atajo (la sigue sacando el script del catálogo, `condDe`: es la misma que usa para recortar la lista),
 * y el CRM cuenta aquí, con la sesión de quien pregunta (Chatwoot solo cuenta lo que esa persona puede ver):
 *  - con una caché corta (CACHE_MS) compartida entre asesoras cuando el número no depende de quién mira (una línea
 *    elegida y una vista que no es «Mías»), y por persona en los demás casos;
 *  - con un tope de peticiones a Chatwoot a la vez para todo el CRM (MAX_A_LA_VEZ), para no ocuparle todos sus hilos.
 * La cuenta es la de siempre: «alguna de P y ninguna de N» = |P∪N| − |N| (Chatwoot junta `labels[]` con «cualquiera»),
 * una vez por estado si la pestaña es «Todos» y la lista pide unos estados; «sin asesora» lee `unassigned_count` (en
 * Mías, 0); con fecha o «Sin responder», por páginas en su orden (hasta PAGINAS_CONTAR; más, `mas`).
 */
import { createHash } from 'node:crypto';
import { contarAtajo, type Conteo, type LlamarChatwoot, type PedidoConteos } from '../../comun/contratos';
import type { SesionChatwoot } from './sesion-chatwoot';

export { contarAtajo, leerPedidoConteos, type AtajoAContar, type CondicionAtajo, type Conteo, type LlamarChatwoot, type PedidoConteos } from '../../comun/contratos';

export const CACHE_MS = 45_000;
export const MAX_A_LA_VEZ = 4;

/** Un semáforo sencillo: como mucho `max` trabajos a la vez; los demás esperan su turno. */
export class Turnos {
  private activos = 0;
  private readonly cola: (() => void)[] = [];
  constructor(private readonly max: number) {}
  async con<T>(trabajo: () => Promise<T>): Promise<T> {
    if (this.activos >= this.max) await new Promise<void>((listo) => this.cola.push(listo));
    this.activos++;
    try {
      return await trabajo();
    } finally {
      this.activos--;
      this.cola.shift()?.();
    }
  }
}

/**
 * Los conteos con caché y tope. `quien`: el id de la persona de Chatwoot (la caché es suya si el número depende de quién
 * mira). Un atajo que falla da `null` (el script pinta «?»), sin tumbar a los demás; un fallo no se guarda en la caché.
 */
export class ConteosAtajos {
  private readonly cache = new Map<string, { vence: number; valor: Promise<{ n: number; mas: boolean }> }>();
  private readonly turnos: Turnos;

  constructor(
    maxALaVez = MAX_A_LA_VEZ,
    private readonly cacheMs = CACHE_MS,
    private readonly reloj: () => number = Date.now,
  ) {
    this.turnos = new Turnos(maxALaVez);
  }

  async contar(llamar: LlamarChatwoot, quien: number, pedido: PedidoConteos): Promise<Record<string, Conteo>> {
    const ahoraMs = this.reloj();
    for (const [k, v] of this.cache) if (v.vence <= ahoraMs) this.cache.delete(k);
    const vista = new URLSearchParams(pedido.q);
    const compartida = vista.has('inbox_id') && vista.get('assignee_type') !== 'me';
    // El corte de «Hoy» cambia cada segundo: se redondea al minuto para que la caché sirva.
    const corte = pedido.corte === null ? '' : String(Math.floor(pedido.corte / 60));
    const llamarConTurno: LlamarChatwoot = (m, r, c) => this.turnos.con(() => llamar(m, r, c));
    const salida: Record<string, Conteo> = {};
    await Promise.all(
      pedido.atajos.map(async (a) => {
        const clave = createHash('sha256')
          .update(JSON.stringify([compartida ? '*' : quien, pedido.q, pedido.campo, corte, a.cond, a.payload]))
          .digest('hex');
        let guardado = this.cache.get(clave);
        if (!guardado) {
          const valor = contarAtajo(llamarConTurno, pedido, a, Math.floor(ahoraMs / 1000));
          guardado = { vence: ahoraMs + this.cacheMs, valor };
          this.cache.set(clave, guardado);
          valor.catch(() => {
            if (this.cache.get(clave)?.valor === valor) this.cache.delete(clave);
          });
        }
        try {
          salida[a.clave] = await guardado.valor;
        } catch {
          salida[a.clave] = null;
        }
      }),
    );
    return salida;
  }
}

/** Con la sesión de quien pregunta, contra la cuenta del negocio. */
export function llamarConSesion(baseUrl: string, accountId: string, s: SesionChatwoot): LlamarChatwoot {
  return async (metodo, ruta, cuerpo) => {
    const r = await fetch(`${baseUrl}/api/v1/accounts/${encodeURIComponent(accountId)}${ruta}`, {
      method: metodo,
      headers: {
        'access-token': s.accessToken,
        client: s.client,
        uid: s.uid,
        'token-type': 'Bearer',
        Accept: 'application/json',
        ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`Chatwoot respondió ${r.status}`);
    const j = (await r.json()) as unknown;
    return j && typeof j === 'object' ? (j as Record<string, unknown>) : {};
  };
}
