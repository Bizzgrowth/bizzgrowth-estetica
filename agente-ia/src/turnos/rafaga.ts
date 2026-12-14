import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { normalizar } from '../motor/salida';
import { Configuracion, urlRedisVolatil } from '../nucleo/configuracion';
import { ComprobadorVolatil } from '../nucleo/memoria-volatil';
import { fotoGuardada, type FotoLeida } from './fotos';

/**
 * Contexto de ráfaga.
 *
 * En WhatsApp una persona parte una idea en varios mensajes seguidos: «Hola
 * le escribo por mi tía» / «a ella le hicieron el plan integral aquí» / «y
 * tiene el ojo derecho muy rojo». El motor decidía cada mensaje solo y
 * ninguno, por sí mismo, escalaba. Al decidir, los detectores de riesgo miran
 * también los mensajes ENTRANTES recientes de la misma conversación.
 *
 * b: de dónde salen. Chatwoot no se los da al bot (medido en v4.17.1,
 * `access_token_auth_helper.rb:2-7`: el token del agent bot no puede
 * `messages#index`, da 401; y `conversations#show` solo trae el último
 * mensaje). Así que el agente los apunta él mismo, al recibir el webhook, en
 * SU Redis, con lo mínimo (protección de datos, finalidad y circulación
 * restringida; minimización):
 *  · solo los 3 últimos entrantes de cada conversación, en texto normalizado
 *    (sin tildes ni mayúsculas, hasta 1.000 caracteres, sin adjuntos);
 *  · cada texto en su propia clave con caducidad de 5 minutos (`EX 300`):
 *    pasado ese tiempo Redis lo borra solo, haya o no mensajes nuevos;
 *  · el índice de la conversación guarda solo ids de Chatwoot, también con
 *    caducidad;
 *  · nada en PostgreSQL (la base `agente` sigue sin texto del cliente) ni
 *    en el log.
 * Si Redis falla, el turno se decide con el mensaje actual, como antes.
 */

/** Un entrante de la ráfaga, como se guardó. */
export interface MensajeRafaga {
  id: string;
  /** Ya normalizado. */
  texto: string;
  /** Hora del mensaje en Chatwoot (o de llegada), en milisegundos. */
  creadoEnMs: number;
}

/** Los entrantes que se guardan por conversación (el actual y los 2 anteriores). */
export const RAFAGA_GUARDADOS = 3;
/** Caducidad de cada texto en Redis, y ventana de la ráfaga: 5 minutos. */
export const RAFAGA_TTL_SEGUNDOS = 300;
export const RAFAGA_VENTANA_MS = RAFAGA_TTL_SEGUNDOS * 1000;
/** Lo que se guarda de cada mensaje, como mucho. */
export const RAFAGA_MAX_CARACTERES = 1_000;
/** Plazo para leer o escribir en Redis: si no responde, se sigue sin ráfaga. */
export const RAFAGA_PLAZO_MS = 500;

/**
 * Los textos de los entrantes que forman la ráfaga del mensaje actual, del
 * más antiguo al más nuevo: anteriores a él (id de Chatwoot menor), con texto
 * y de los 5 minutos anteriores al mensaje. Pura: se prueba sin Redis.
 */
export function previosDeLaRafaga(
  mensajes: readonly MensajeRafaga[],
  actual: { id: string; creadoEnMs: number },
  maxPrevios = RAFAGA_GUARDADOS - 1,
  ventanaMs = RAFAGA_VENTANA_MS,
): string[] {
  const idActual = Number(actual.id);
  if (!Number.isFinite(idActual)) return [];
  const vistos = new Set<string>();
  return mensajes
    .filter((m) => {
      if (vistos.has(m.id)) return false;
      vistos.add(m.id);
      return (
        m.texto.trim().length > 0 &&
        Number.isFinite(Number(m.id)) &&
        Number(m.id) < idActual &&
        actual.creadoEnMs - m.creadoEnMs <= ventanaMs
      );
    })
    .sort((a, b) => Number(a.id) - Number(b.id))
    .slice(-maxPrevios)
    .map((m) => m.texto.trim());
}

/** `created_at` de Chatwoot: segundos Unix, milisegundos o ISO. */
export function instanteMs(valor: unknown): number | null {
  if (typeof valor === 'number' && Number.isFinite(valor)) return valor < 1e12 ? valor * 1000 : valor;
  if (typeof valor === 'string' && valor.trim()) {
    const numero = Number(valor);
    if (Number.isFinite(numero)) return instanteMs(numero);
    const ms = Date.parse(valor);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

/** Rechaza si la promesa no termina en `ms`: un Redis colgado no puede retener el turno ni el webhook. */
export async function conPlazo<T>(promesa: Promise<T>, ms: number): Promise<T> {
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const vencido = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => rechazar(new Error(`sin respuesta en ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promesa, vencido]);
  } finally {
    clearTimeout(temporizador);
  }
}

/** Lo que la ráfaga necesita de Redis (ioredis lo cumple; las pruebas usan uno en memoria). */
export interface ClienteRafaga {
  set(clave: string, valor: string, modo: 'EX', segundos: number): Promise<unknown>;
  mget(...claves: string[]): Promise<(string | null)[]>;
  del(...claves: string[]): Promise<unknown>;
  lrem(clave: string, cuantos: number, valor: string): Promise<unknown>;
  rpush(clave: string, ...valores: string[]): Promise<unknown>;
  lrange(clave: string, inicio: number, fin: number): Promise<string[]>;
  ltrim(clave: string, inicio: number, fin: number): Promise<unknown>;
  expire(clave: string, segundos: number): Promise<unknown>;
}

export const claveIndiceRafaga = (conversacionId: string) => `agente:rafaga:${conversacionId}`;
export const claveTextoRafaga = (conversacionId: string, mensajeId: string) => `agente:rafaga:${conversacionId}:${mensajeId}`;

/**
 * AGN un mensaje de la ráfaga que ESPERA respuesta (`AGENTE_RAFAGA_ESPERA_S` > 0), para el turno
 * que la responde: el texto tal cual (el modelo y las reglas lo leen entero, en orden), sus adjuntos si no trae
 * texto, y si es la transcripción de una nota de voz. Vive en el mismo Redis SIN persistencia que la ráfaga, en su
 * propia clave, con caducidad (`EX`), y se borra en cuanto el turno que la responde queda decidido. Nada en
 * PostgreSQL: allí solo están los ids y las horas (`conversaciones.rafaga_en_espera`).
 */
export interface EntradaEspera {
  texto: string;
  adjunto: string[] | null;
  transcrito: boolean;
  /**
   * AGN INT-AG (parte 2): la foto leída de este mensaje (tipo, si pasa a una persona y la descripción, que ya va
   * en `texto`), para que el turno que responde la ráfaga decida el traspaso. Ausente sin foto leída (siempre con
   * AGENTE_VISION apagado): lo guardado es entonces exactamente lo de antes.
   */
  foto?: FotoLeida;
}
export const claveEsperaRafaga = (conversacionId: string, mensajeId: string) => `agente:rafaga-espera:${conversacionId}:${mensajeId}`;
/** Lo que se guarda del texto de cada mensaje en espera, como mucho (un mensaje de WhatsApp no pasa de 4.096). */
export const RAFAGA_ESPERA_MAX_CARACTERES = 4_000;
/** Caducidad de cada mensaje en espera: la de la ráfaga, o el tope más la espera y 2 minutos si es más. */
export function ttlEsperaSegundos(esperaMs: number, topeMs: number): number {
  return Math.max(RAFAGA_TTL_SEGUNDOS, Math.ceil((esperaMs + topeMs) / 1000) + 120);
}

/**
 * Los últimos entrantes de cada conversación, en Redis y con caducidad. Un
 * mensaje reentregado (mismo id) reemplaza al anterior en vez de duplicarse.
 */
export class MemoriaRafaga {
  constructor(
    private readonly cliente: ClienteRafaga,
    private readonly log: Pick<Logger, 'warn'> = new Logger('Rafaga'),
    readonly plazoMs = RAFAGA_PLAZO_MS,
  ) {}

  /** Si se puede usar. */
  protected activa(): boolean {
    return true;
  }

  /** Apunta un entrante. Nunca lanza: si Redis falla, la ráfaga de los siguientes será más corta. */
  async anotar(conversacionId: string, mensajeId: string, texto: string, creadoEnMs: number): Promise<void> {
    if (!this.activa()) return;
    try {
      await conPlazo(this.escribir(conversacionId, mensajeId, texto, creadoEnMs), this.plazoMs);
    } catch (error) {
      this.log.warn(`No se pudo apuntar el mensaje en la ráfaga de la conversación ${conversacionId}: ${String(error).slice(0, 160)}`);
    }
  }

  /** Los entrantes guardados de la conversación (los caducados ya no están). Lanza si Redis falla. */
  async leer(conversacionId: string): Promise<MensajeRafaga[]> {
    if (!this.activa()) return [];
    return conPlazo(this.consultar(conversacionId), this.plazoMs);
  }

  /** AGN ¿se puede esperar la ráfaga? Solo con este Redis activo (sin él no hay dónde guardar sus textos). */
  disponible(): boolean {
    return this.activa();
  }

  /** AGN guarda un mensaje de la ráfaga en espera (reemplaza si ya estaba). Nunca lanza: si falla, `false`. */
  async guardarEspera(conversacionId: string, mensajeId: string, entrada: EntradaEspera, ttlSegundos: number): Promise<boolean> {
    if (!this.activa()) return false;
    const valor = JSON.stringify({ t: entrada.texto.slice(0, RAFAGA_ESPERA_MAX_CARACTERES), a: entrada.adjunto, v: entrada.transcrito, ...(entrada.foto ? { f: entrada.foto } : {}) });
    try {
      await conPlazo(this.cliente.set(claveEsperaRafaga(conversacionId, mensajeId), valor, 'EX', ttlSegundos), this.plazoMs);
      return true;
    } catch (error) {
      this.log.warn(`No se pudo guardar un mensaje de la ráfaga en espera de la conversación ${conversacionId}: ${String(error).slice(0, 160)}`);
      return false;
    }
  }

  /** AGN los mensajes en espera que siguen guardados (los caducados o que faltan, no están). Nunca lanza. */
  async leerEspera(conversacionId: string, ids: readonly string[]): Promise<Map<string, EntradaEspera>> {
    const leidos = new Map<string, EntradaEspera>();
    if (!this.activa() || ids.length === 0) return leidos;
    try {
      const valores = await conPlazo(this.cliente.mget(...ids.map((id) => claveEsperaRafaga(conversacionId, id))), this.plazoMs);
      ids.forEach((id, i) => {
        const crudo = valores[i];
        if (!crudo) return;
        try {
          const v = JSON.parse(crudo) as { t?: unknown; a?: unknown; v?: unknown; f?: unknown };
          const adjunto = Array.isArray(v.a) ? v.a.filter((x): x is string => typeof x === 'string') : null;
          // AGN INT-AG (parte 2): la foto leída, si la hay y se entiende.
          const foto = fotoGuardada(v.f);
          if (typeof v.t === 'string') leidos.set(id, { texto: v.t, adjunto: adjunto && adjunto.length ? adjunto : null, transcrito: v.v === true, ...(foto ? { foto } : {}) });
        } catch {
          // Un valor ilegible se ignora: caduca solo.
        }
      });
    } catch (error) {
      this.log.warn(`No se pudo leer la ráfaga en espera de la conversación ${conversacionId}: ${String(error).slice(0, 160)}`);
    }
    return leidos;
  }

  /** AGN borra los mensajes en espera ya respondidos. Nunca lanza (si falla, caducan solos). */
  async borrarEspera(conversacionId: string, ids: readonly string[]): Promise<void> {
    if (!this.activa() || ids.length === 0) return;
    try {
      await conPlazo(Promise.resolve(this.cliente.del(...ids.map((id) => claveEsperaRafaga(conversacionId, id)))), this.plazoMs);
    } catch (error) {
      this.log.warn(`No se pudo borrar la ráfaga respondida de la conversación ${conversacionId} (caduca sola): ${String(error).slice(0, 160)}`);
    }
  }

  private async escribir(conversacionId: string, mensajeId: string, texto: string, creadoEnMs: number): Promise<void> {
    const indice = claveIndiceRafaga(conversacionId);
    const guardado = JSON.stringify({ t: normalizar(texto).slice(0, RAFAGA_MAX_CARACTERES), en: creadoEnMs });
    await this.cliente.set(claveTextoRafaga(conversacionId, mensajeId), guardado, 'EX', RAFAGA_TTL_SEGUNDOS);
    await this.cliente.lrem(indice, 0, mensajeId);
    await this.cliente.rpush(indice, mensajeId);
    // Olvido de lo que pasa de 3: se borra el texto, no solo el índice.
    const ids = await this.cliente.lrange(indice, 0, -1);
    const sobran = ids.slice(0, Math.max(0, ids.length - RAFAGA_GUARDADOS));
    if (sobran.length) {
      await this.cliente.del(...sobran.map((id) => claveTextoRafaga(conversacionId, id)));
      await this.cliente.ltrim(indice, -RAFAGA_GUARDADOS, -1);
    }
    await this.cliente.expire(indice, RAFAGA_TTL_SEGUNDOS);
  }

  private async consultar(conversacionId: string): Promise<MensajeRafaga[]> {
    const ids = await this.cliente.lrange(claveIndiceRafaga(conversacionId), 0, -1);
    if (ids.length === 0) return [];
    const valores = await this.cliente.mget(...ids.map((id) => claveTextoRafaga(conversacionId, id)));
    const mensajes: MensajeRafaga[] = [];
    ids.forEach((id, i) => {
      const crudo = valores[i];
      if (!crudo) return; // caducado
      try {
        const v = JSON.parse(crudo) as { t?: unknown; en?: unknown };
        if (typeof v.t === 'string' && typeof v.en === 'number') mensajes.push({ id, texto: v.t, creadoEnMs: v.en });
      } catch {
        // Un valor ilegible se ignora: caduca solo.
      }
    });
    return mensajes;
  }
}

/**
 * La ráfaga sobre el Redis SIN persistencia del agente (proveedor de Nest;
 * rondas 8 y 9: `redis-volatil`, nunca el de la cola, que guarda un AOF). Falla
 * rápido: sin cola fuera de línea. solo se usa si `REDIS_VOLATIL_URL`
 * existe y ese Redis no guarda nada en disco (lo comprueba al conectar y en
 * cada reconexión); si no, no se escribe ni se lee (el turno se decide con el
 * mensaje suelto) y `/salud` lo dice.
 */
@Injectable()
export class Rafaga extends MemoriaRafaga implements OnModuleDestroy {
  private readonly redis: Redis | null;
  readonly comprobador: ComprobadorVolatil;

  constructor(configuracion: Configuracion) {
    const url = urlRedisVolatil(configuracion);
    const log = new Logger('Rafaga');
    const redis = url ? new Redis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false, lazyConnect: false }) : null;
    redis?.on('error', (error) => log.warn(`Redis: ${error.message}`));
    super((redis ?? SIN_REDIS) as unknown as ClienteRafaga, log);
    this.redis = redis;
    this.comprobador = new ComprobadorVolatil(redis, 'la ráfaga', log);
  }

  protected override activa(): boolean {
    return this.comprobador.estado.activa;
  }

  async onModuleDestroy(): Promise<void> {
    this.redis?.disconnect();
  }
}

/** Sin Redis volátil: un cliente que no se usa nunca (la ráfaga está inactiva). */
const SIN_REDIS = new Proxy({}, { get: () => () => Promise.reject(new Error('ráfaga desactivada')) });
