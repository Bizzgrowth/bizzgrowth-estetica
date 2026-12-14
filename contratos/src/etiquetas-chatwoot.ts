/**
 * Etiquetas de una conversación de Chatwoot sin que un escritor pise a otro.
 *
 * Por qué hace falta (Chatwoot v4.17.1, leído en la imagen `chatwoot/chatwoot:v4.17.1-ce`):
 * - `POST /conversations/:id/labels` REEMPLAZA la lista entera (`label_concern.rb#create` →
 *   `labelable.rb#update_labels`, `update!(label_list: labels)`). Quien lee, suma la suya y escribe borra lo que otro
 *   puso entre su lectura y su escritura.
 * - `POST /bulk_actions` con `labels: { add, remove }` lo aplica después un trabajo de Chatwoot
 *   (`bulk_actions_job.rb`) sobre la lista que hay EN ESE MOMENTO: es lo más parecido a «agregar sin reemplazar» que
 *   tiene Chatwoot, pero no es atómico: el trabajo escribe `label_list - remove` (si viene `remove`, aunque esté vacío)
 *   y luego `labels + add` (`labelable.rb#add_labels`) con la lista que cargó. Dos trabajos de la misma conversación a la
 *   vez se pisan. Así se perdió una etiqueta puesta por una regla del pipeline cuando, un segundo después, una acción
 *   de etapa etiquetó la misma conversación: las dos figuraban como hechas porque nadie comprobaba que quedara.
 *
 * Lo que se hace: todos los procesos que etiquetan (la API y el worker del CRM, y el agente de IA) toman el MISMO
 * candado por conversación en el Redis que comparten ({@link CandadoEtiquetasRedis}). Dentro de él:
 * - el CRM (token de administrador) pide el cambio a Chatwoot como delta (`bulk_actions`, sin `remove` si no quita
 *   nada) y NO suelta el candado hasta releer y ver el cambio hecho ({@link cambiarEtiquetasPorDelta}). Así dos
 *   trabajos suyos nunca corren a la vez en Chatwoot, y lo que ponga a la vez alguien que no pasa por el candado (una
 *   macro, una persona) lo sigue respetando el delta;
 * - el agente (token del bot, que no puede `bulk_actions`) y los avisos del CRM con el token de envío leen, cambian solo
 *   lo pedido, escriben la lista y releen ({@link cambiarEtiquetasConRelectura}).
 * Si la relectura no lo muestra a tiempo, error: quien llama lo reintenta (pedir lo mismo otra vez no cambia nada). Si
 * la lectura falla no se escribe nada: escribir sin saber qué hay borraría las etiquetas de otros.
 *
 * Aquí solo vive lo común (la clave, el candado y los dos algoritmos), sin dependencias: cada proceso le pasa su cliente
 * de Redis (ioredis lo cumple) y sus llamadas a Chatwoot.
 */

/** Lo que el candado usa de Redis. `ioredis` lo cumple. */
export interface RedisParaCandado {
  set(clave: string, valor: string, modo: 'PX', milisegundos: number, condicion: 'NX'): Promise<string | null>;
  eval(script: string, numeroClaves: number, ...argumentos: string[]): Promise<unknown>;
}

/** Un candado por conversación: `en` corre `trabajo` cuando nadie más está cambiando las etiquetas de esa conversación. */
export interface CandadoEtiquetas {
  en<T>(conversacionId: string | number, trabajo: () => Promise<T>): Promise<T>;
}

/** Prefijo de la clave en Redis. El CRM y el agente usan la misma: si cambia aquí, cambia para los dos. */
export const PREFIJO_CANDADO_ETIQUETAS = 'candado:chatwoot-etiquetas';

/** `candado:chatwoot-etiquetas:<cuenta de Chatwoot>:<conversación>`. */
export function claveCandadoEtiquetas(cuentaChatwoot: string | number, conversacionId: string | number): string {
  return `${PREFIJO_CANDADO_ETIQUETAS}:${String(cuentaChatwoot).trim()}:${String(conversacionId).trim()}`;
}

/** Suelta el candado solo si sigue siendo de quien lo tomó (si venció y lo tomó otro, no se le quita). */
export const SCRIPT_SOLTAR_CANDADO = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/** No se pudo tomar el candado a tiempo (otro proceso lo tiene o Redis no responde). Se reintenta más tarde. */
export class ErrorCandadoEtiquetas extends Error {
  readonly reintentable = true;
}

/** Trabajos encadenados por clave dentro del proceso: cada uno empieza cuando termina el anterior de la misma clave. */
export class ColaEtiquetasEnProceso implements CandadoEtiquetas {
  private readonly colas = new Map<string, Promise<unknown>>();

  en<T>(conversacionId: string | number, trabajo: () => Promise<T>): Promise<T> {
    const clave = String(conversacionId);
    // El fallo de un trabajo no frena a los siguientes de la misma conversación.
    const actual = (this.colas.get(clave) ?? Promise.resolve()).catch(() => undefined).then(trabajo);
    const cola = actual.catch(() => undefined);
    this.colas.set(clave, cola);
    // Sin trabajos pendientes, la clave se borra: el mapa no crece con las conversaciones.
    void cola.then(() => {
      if (this.colas.get(clave) === cola) this.colas.delete(clave);
    });
    return actual;
  }

  /** Conversaciones con trabajos en curso (para las pruebas). */
  get pendientes(): number {
    return this.colas.size;
  }
}

export interface OpcionesCandadoRedis {
  /** Cuánto vive el candado si quien lo tiene se cae sin soltarlo. Mayor que el peor caso de leer, escribir y releer dos veces. */
  vidaMs?: number;
  /** Cuánto se espera a que lo suelte otro antes de rendirse (error reintentable). */
  esperaMaxMs?: number;
  /** Pausa entre intentos (con algo de azar para que dos procesos no choquen al mismo ritmo). */
  pausaMs?: number;
  /** Reloj y espera (las pruebas los cambian). */
  ahora?: () => number;
  dormir?: (ms: number) => Promise<void>;
}

/**
 * El candado compartido entre procesos: `SET clave ficha NX PX vida` en Redis, y se suelta con
 * {@link SCRIPT_SOLTAR_CANDADO}. Dentro del proceso, además, una cola por conversación: dos trabajos del mismo proceso
 * no se disputan el candado de Redis.
 */
export class CandadoEtiquetasRedis implements CandadoEtiquetas {
  private readonly local = new ColaEtiquetasEnProceso();
  private readonly vidaMs: number;
  private readonly esperaMaxMs: number;
  private readonly pausaMs: number;
  private readonly ahora: () => number;
  private readonly dormir: (ms: number) => Promise<void>;

  constructor(
    private readonly redis: RedisParaCandado,
    private readonly cuentaChatwoot: string | number,
    opciones: OpcionesCandadoRedis = {},
  ) {
    this.vidaMs = opciones.vidaMs ?? 60_000;
    this.esperaMaxMs = opciones.esperaMaxMs ?? 20_000;
    this.pausaMs = opciones.pausaMs ?? 100;
    this.ahora = opciones.ahora ?? (() => Date.now());
    this.dormir = opciones.dormir ?? (ms => new Promise(listo => setTimeout(listo, ms)));
  }

  en<T>(conversacionId: string | number, trabajo: () => Promise<T>): Promise<T> {
    return this.local.en(conversacionId, async () => {
      const clave = claveCandadoEtiquetas(this.cuentaChatwoot, conversacionId);
      const ficha = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      await this.tomar(clave, ficha, conversacionId);
      try {
        return await trabajo();
      } finally {
        // Si no se puede soltar (Redis caído), vence solo con `vidaMs`.
        await this.redis.eval(SCRIPT_SOLTAR_CANDADO, 1, clave, ficha).catch(() => undefined);
      }
    });
  }

  private async tomar(clave: string, ficha: string, conversacionId: string | number): Promise<void> {
    const limite = this.ahora() + this.esperaMaxMs;
    for (;;) {
      let tomado: string | null;
      try {
        tomado = await this.redis.set(clave, ficha, 'PX', this.vidaMs, 'NX');
      } catch (error) {
        throw new ErrorCandadoEtiquetas(`No se pudo apartar la conversación ${conversacionId} para cambiar sus etiquetas (Redis): ${(error as Error).message}`);
      }
      if (tomado === 'OK') return;
      if (this.ahora() >= limite) {
        throw new ErrorCandadoEtiquetas(`Otra parte de la plataforma lleva más de ${Math.round(this.esperaMaxMs / 1000)} s cambiando las etiquetas de la conversación ${conversacionId}: se reintenta después.`);
      }
      await this.dormir(this.pausaMs + Math.floor(Math.random() * this.pausaMs));
    }
  }
}

/** ¿`lista` ya tiene todo lo de `poner` y nada de `quitar`? */
function cumple(lista: readonly string[], quitar: readonly string[], poner: readonly string[]): boolean {
  return poner.every(e => lista.includes(e)) && !quitar.some(e => lista.includes(e));
}

/**
 * Quita `quitar` y suma `poner` sin tocar las demás: leer → cambiar → escribir → releer, y un reintento si la relectura
 * no lo muestra. Debe correr DENTRO del candado de la conversación. Si algo está en las dos listas, gana `poner`. Si
 * ya está como se pide, no escribe (no deja un mensaje de actividad de más). `leer` que lanza corta todo antes de
 * escribir. Devuelve la lista que quedó (vacía si no se pidió nada: entonces ni lee).
 */
export async function cambiarEtiquetasConRelectura(
  leer: () => Promise<string[]>,
  escribir: (etiquetas: string[]) => Promise<void>,
  quitarPedidas: readonly string[],
  ponerPedidas: readonly string[],
): Promise<string[]> {
  const poner = [...new Set(ponerPedidas.map(e => e.trim()).filter(Boolean))];
  const quitar = [...new Set(quitarPedidas.map(e => e.trim()).filter(e => e && !poner.includes(e)))];
  if (poner.length === 0 && quitar.length === 0) return [];
  for (let intento = 0; intento < 2; intento++) {
    const actuales = await leer();
    if (cumple(actuales, quitar, poner)) return actuales;
    const nueva = [...actuales.filter(e => !quitar.includes(e)), ...poner.filter(e => !actuales.includes(e))];
    await escribir(nueva);
    const despues = await leer();
    if (cumple(despues, quitar, poner)) return despues;
  }
  throw new Error(
    `Chatwoot no conservó el cambio de etiquetas (poner: ${poner.join(', ') || '—'}; quitar: ${quitar.join(', ') || '—'}) tras releer y reintentar una vez.`,
  );
}

/** La lista de `GET /conversations/:id/labels` (`{ payload: [...] }`); cualquier otra forma es un error (no se escribe a ciegas). */
export function etiquetasDeRespuesta(respuesta: unknown): string[] {
  const payload = respuesta && typeof respuesta === 'object' ? (respuesta as { payload?: unknown }).payload : undefined;
  if (!Array.isArray(payload)) throw new Error('Chatwoot devolvió las etiquetas de la conversación en una forma que no entendemos: no se cambió nada.');
  return payload.filter((e): e is string => typeof e === 'string');
}

/** Chatwoot no mostró el cambio de etiquetas en el tiempo de espera (su cola va atrasada). Se reintenta más tarde. */
export class ErrorEtiquetasSinAplicar extends Error {
  readonly reintentable = true;
}

export interface OpcionesDelta {
  /** Cuánto se espera, releyendo, a que Chatwoot aplique el delta. */
  esperaMaxMs?: number;
  /** Pausa entre relecturas. */
  pausaMs?: number;
  ahora?: () => number;
  dormir?: (ms: number) => Promise<void>;
}

/**
 * Quita `quitar` y suma `poner` como delta en Chatwoot y espera a verlo hecho. Debe correr DENTRO del candado de la
 * conversación: mientras no se ve aplicado, nadie más de la plataforma pide otro cambio sobre ella. Si ya está como se
 * pide, no pide nada. Solo se pide lo que falta (no se nombra una etiqueta que no hay que tocar) y `quitar` solo va si
 * hay algo que quitar. Si algo está en las dos listas, gana `poner`. `leer` que lanza corta todo antes de pedir nada.
 */
export async function cambiarEtiquetasPorDelta(
  leer: () => Promise<string[]>,
  pedirDelta: (quitar: string[], poner: string[]) => Promise<void>,
  quitarPedidas: readonly string[],
  ponerPedidas: readonly string[],
  opciones: OpcionesDelta = {},
): Promise<string[]> {
  const poner = [...new Set(ponerPedidas.map(e => e.trim()).filter(Boolean))];
  const quitar = [...new Set(quitarPedidas.map(e => e.trim()).filter(e => e && !poner.includes(e)))];
  if (poner.length === 0 && quitar.length === 0) return [];
  const ahora = opciones.ahora ?? (() => Date.now());
  const dormir = opciones.dormir ?? ((ms: number) => new Promise<void>(listo => setTimeout(listo, ms)));
  const actuales = await leer();
  if (cumple(actuales, quitar, poner)) return actuales;
  await pedirDelta(
    quitar.filter(e => actuales.includes(e)),
    poner.filter(e => !actuales.includes(e)),
  );
  const limite = ahora() + (opciones.esperaMaxMs ?? 15_000);
  for (;;) {
    const despues = await leer();
    if (cumple(despues, quitar, poner)) return despues;
    if (ahora() >= limite) {
      throw new ErrorEtiquetasSinAplicar(
        `Chatwoot todavía no aplica el cambio de etiquetas (poner: ${poner.join(', ') || '—'}; quitar: ${quitar.join(', ') || '—'}): se reintenta después.`,
      );
    }
    await dormir(opciones.pausaMs ?? 250);
  }
}
