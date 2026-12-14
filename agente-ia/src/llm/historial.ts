import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { Configuracion, urlRedisVolatil } from '../nucleo/configuracion';
import { ComprobadorVolatil } from '../nucleo/memoria-volatil';
import type { DatosValidados } from '../motor/validar-datos';

export interface EntradaHistorial {
  rol: 'user' | 'assistant';
  /** Siempre seudonimizado: es lo mismo que ya vio el modelo. */
  texto: string;
}

/**
 * Turnos (campos del hash) que se le dan al modelo. A-HIST H2: los 25 últimos (un lote importado de
 * Chatwoot cuenta como uno); con 4 el agente olvidaba el nombre y el servicio tras 4 idas y vueltas.
 */
export const TURNOS = 25;
/** Olvido escrito: 24 h. El historial completo está en Chatwoot. */
const TTL_SEGUNDOS = 24 * 3600;

/** Lo que el historial necesita de Redis: un hash por conversación. */
export interface ClienteHistorial {
  hgetall(clave: string): Promise<Record<string, string>>;
  hset(clave: string, campo: string, valor: string): Promise<unknown>;
  hdel(clave: string, ...campos: string[]): Promise<unknown>;
  expire(clave: string, segundos: number): Promise<unknown>;
}

interface TurnoGuardado {
  /** Milisegundos: ordena los turnos. */
  en: number;
  entradas: EntradaHistorial[];
  /**
   * H2: el id de Chatwoot más alto que cubre este campo (la respuesta enviada
   * del turno, o el último mensaje importado). Lo importado después empieza
   * aquí: nada se importa dos veces.
   */
  ultimoId?: number;
}

/** Campo del hash para un lote importado de Chatwoot (H2): no choca con los ids de los turnos. */
export const prefijoImportado = 'cw:';

export function claveHistorial(conversacionId: string): string {
  return `agente:historial:${conversacionId}`;
}

/** la clave del nombre recordado de la conversación. */
export function claveNombre(conversacionId: string): string {
  return `agente:nombre:${conversacionId}`;
}

/** A2 (verificador R6b): cuántos mensajes de la agenda se recuerdan para el extractor y hasta qué largo cada uno. */
export const MENSAJES_AGENDA_MAX = 4;
const CARACTERES_MENSAJE_AGENDA = 300;
/** A2: la lista guardada, o `[]` si no hay o no se puede leer. Pura. */
function mensajesDe(crudo: string | undefined): string[] {
  if (!crudo) return [];
  try {
    const v: unknown = JSON.parse(crudo);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-MENSAJES_AGENDA_MAX) : [];
  } catch {
    return [];
  }
}

/** R3-A (C3): la clave de los valores de los datos de la agenda de la conversación. */
export function claveDatosAgenda(conversacionId: string): string {
  return `agente:datos-agenda:${conversacionId}`;
}

/**
 * R3-A (C3): lo leído de Redis con la forma de `DatosValidados`, o `null` (un campo de otra versión o corrupto no se usa:
 * mejor volver a pedir el dato que leerle al cliente algo roto). Pura.
 */
export function datosValidadosDe(crudo: unknown): DatosValidados | null {
  if (!crudo || typeof crudo !== 'object' || Array.isArray(crudo)) return null;
  const o = crudo as Record<string, unknown>;
  const texto = (k: string) => o[k] === null || typeof o[k] === 'string';
  const forma =
    ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'fechaNacimiento', 'eleccion', 'servicio'].every(texto) &&
    (o['edad'] === null || typeof o['edad'] === 'number') &&
    Array.isArray(o['partes']) &&
    Array.isArray(o['rechazados']);
  return forma ? (o as unknown as DatosValidados) : null;
}

/**
 * Memoria corta de la conversación para el modelo: un hash de Redis por
 * conversación, un campo por mensaje de Chatwoot (su id), con caducidad.
 *
 * Por mensaje y no en una lista: anotar el mismo mensaje dos veces (un envío
 * reintentado) reemplaza el campo en vez de duplicarlo. Se anota solo lo que
 * ya se envió (casos-turno.ts).
 *
 * No es fuente de verdad ni se respalda: si se pierde, el modelo responde sin
 * contexto previo. Si Redis falla, se sigue sin historial.
 */
export class MemoriaHistorial {
  constructor(
    private readonly cliente: ClienteHistorial,
    private readonly log: Pick<Logger, 'warn'> = new Logger('Historial'),
  ) {}

  /** Si se puede usar. */
  protected activa(): boolean {
    return true;
  }

  /**
   * S3a: el mismo cliente del Redis SIN persistencia, para el estado del cerebro con herramientas
   * (`MemoriaEstadoCerebro`, sin valores personales), solo mientras esté activo (si no, `null`: el cerebro empieza de cero
   * cada turno). Se pide en cada uso: el comprobador puede apagarlo en caliente.
   */
  clienteVolatil(): ClienteHistorial | null {
    return this.activa() ? this.cliente : null;
  }

  async leer(conversacionId: string): Promise<EntradaHistorial[]> {
    if (!this.activa()) return [];
    try {
      return ultimos(await this.cliente.hgetall(claveHistorial(conversacionId))).flatMap(([, t]) => t.entradas);
    } catch {
      return [];
    }
  }

  /**
   * H2: el id de Chatwoot más alto que el historial ya tiene, o `null` (vacío,
   * caducado, Redis caído o inactivo). Nunca lanza.
   */
  async ultimoConocido(conversacionId: string): Promise<number | null> {
    if (!this.activa()) return null;
    try {
      // Una entrada de antes (sin ultimoId) no dice hasta dónde llega: se ignora; la importación
      // la sustituye (`importar` la borra) y así la respuesta de entonces no queda dos veces.
      const ids = ultimos(await this.cliente.hgetall(claveHistorial(conversacionId)))
        .map(([, t]) => t.ultimoId)
        .filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
      return ids.length ? Math.max(...ids) : null;
    } catch {
      return null;
    }
  }

  /**
   * H2: un lote importado de Chatwoot. Sustituye a las entradas de antes de
   * H2 (sin `ultimoId`): lo importado ya las contiene, y dejarlas duplicaría
   * la respuesta del bot de entonces. Nunca lanza.
   */
  async importar(conversacionId: string, campo: string, entradas: EntradaHistorial[], en: number, ultimoId: number): Promise<void> {
    if (!this.activa()) return;
    try {
      const antiguos = sinUltimoId(await this.cliente.hgetall(claveHistorial(conversacionId)));
      if (antiguos.length) await this.cliente.hdel(claveHistorial(conversacionId), ...antiguos);
    } catch (error) {
      this.log.warn(`No se pudo limpiar el historial antiguo: ${String(error)}`);
    }
    await this.anotar(conversacionId, campo, entradas, en, ultimoId);
  }

  /**
   * el nombre de pila que el cliente dijo («me llamo Ana»). Al modelo le llega como [NOMBRE] y el
   * código lo restaura, pero solo en el turno en que lo dijo: al siguiente «¿cómo me llamo?» el modelo veía el marcador
   * sin valor y contestaba «me llega como un dato reservado». Se guarda en el mismo Redis sin persistencia y con el mismo
   * olvido de 24 h que el historial, en su propia clave (la importación de Chatwoot no la borra). Nunca va al modelo.
   */
  async recordarNombre(conversacionId: string, nombre: string): Promise<void> {
    if (!this.activa()) return;
    try {
      await this.cliente.hset(claveNombre(conversacionId), 'nombre', nombre);
      await this.cliente.expire(claveNombre(conversacionId), TTL_SEGUNDOS);
    } catch (error) {
      this.log.warn(`No se pudo recordar el nombre: ${String(error)}`);
    }
  }

  /** el nombre recordado, o `null`. Nunca lanza. */
  async nombreRecordado(conversacionId: string): Promise<string | null> {
    if (!this.activa()) return null;
    try {
      return (await this.cliente.hgetall(claveNombre(conversacionId)))['nombre'] || null;
    } catch {
      return null;
    }
  }

  /**
   * R3-A, C3 de `auditoria-r1/diseno-r2.md`: los VALORES de los datos de la agenda que pasaron la validación
   * (`motor/validar-datos.ts`), para leérselos al cliente antes de confirmar y para el panel del sandbox. Como el nombre
   * de: en el mismo Redis sin persistencia, con el mismo olvido de 24 h y en su propia clave (nunca en la base
   * ni en el CRM, que solo reciben qué partes dio). Nunca va al modelo que conversa. Nunca lanza.
   */
  async recordarDatosAgenda(conversacionId: string, datos: DatosValidados): Promise<void> {
    if (!this.activa()) return;
    try {
      const k = claveDatosAgenda(conversacionId);
      // H-K (verificador r4b): el olvido de 24 h era deslizante (cada turno lo renovaba) y los datos podían
      // vivir días. Ahora cuenta desde el PRIMER dato: si la clave ya existe, HSET la reemplaza sin tocar su caducidad.
      const yaEstaba = Object.keys(await this.cliente.hgetall(k)).length > 0;
      await this.cliente.hset(k, 'datos', JSON.stringify(datos));
      if (!yaEstaba) await this.cliente.expire(k, TTL_SEGUNDOS);
    } catch (error) {
      this.log.warn(`No se pudieron recordar los datos de la agenda: ${String(error)}`);
    }
  }

  /**
   * H-K (verificador r4b): borra los valores de los datos de la agenda: al confirmar la cita (ya no hacen falta), al revocar
   * la autorización o al pedir que se supriman sus datos (protección de datos). Sin el campo, Redis borra la clave. Nunca lanza.
   */
  async olvidarDatosAgenda(conversacionId: string): Promise<void> {
    if (!this.activa()) return;
    try {
      // A2 (verificador R6b): con sus mensajes recordados para el extractor.
      await this.cliente.hdel(claveDatosAgenda(conversacionId), 'datos', 'mensajes', 'beneficiario');
    } catch (error) {
      this.log.warn(`No se pudieron olvidar los datos de la agenda: ${String(error)}`);
    }
  }

  /**
   * A2 (verificador R6b; C20: «Sara Milena Quintero López 1032998877» y después «29», y el extractor solo veía
   * el mensaje del turno): los últimos MENSAJES_AGENDA_MAX mensajes del cliente en los turnos de la Agenda de la IA (los
   * que ya vio el extractor), para que el extractor del turno siguiente complete con ellos un dato que falte. En la MISMA
   * clave y con el MISMO olvido que los valores (24 h desde el primer dato, sin renovarse; `olvidarDatosAgenda` los borra
   * con ellos), cada uno recortado. Nunca los de una menor (`olvidarMensajesAgenda`). Nunca va al modelo que conversa ni a
   * la base. Nunca lanza.
   */
  async recordarMensajesAgenda(conversacionId: string, mensajes: readonly string[]): Promise<void> {
    if (!this.activa()) return;
    const nuevos = mensajes.map((m) => m.replace(/\s+/g, ' ').trim().slice(0, CARACTERES_MENSAJE_AGENDA)).filter(Boolean);
    if (!nuevos.length) return;
    try {
      const k = claveDatosAgenda(conversacionId);
      const actual = await this.cliente.hgetall(k);
      const yaEstaba = Object.keys(actual).length > 0;
      const todos = [...mensajesDe(actual['mensajes']), ...nuevos].slice(-MENSAJES_AGENDA_MAX);
      await this.cliente.hset(k, 'mensajes', JSON.stringify(todos));
      if (!yaEstaba) await this.cliente.expire(k, TTL_SEGUNDOS);
    } catch (error) {
      this.log.warn(`No se pudieron recordar los mensajes de la agenda: ${String(error)}`);
    }
  }

  /** A2: los mensajes recordados para el extractor (los más antiguos primero), o `[]`. Nunca lanza. */
  async mensajesAgendaRecordados(conversacionId: string): Promise<string[]> {
    if (!this.activa()) return [];
    try {
      return mensajesDe((await this.cliente.hgetall(claveDatosAgenda(conversacionId)))['mensajes']);
    } catch {
      return [];
    }
  }

  /** A2: borra los mensajes recordados para el extractor (una menor). Nunca lanza. */
  async olvidarMensajesAgenda(conversacionId: string): Promise<void> {
    if (!this.activa()) return;
    try {
      await this.cliente.hdel(claveDatosAgenda(conversacionId), 'mensajes');
    } catch (error) {
      this.log.warn(`No se pudieron olvidar los mensajes de la agenda: ${String(error)}`);
    }
  }

  /** C3: los datos de la agenda recordados (lo validado), o `null` (nada, caducado, ilegible o Redis caído). Nunca lanza. */
  async datosAgendaRecordados(conversacionId: string): Promise<DatosValidados | null> {
    if (!this.activa()) return null;
    try {
      const crudo = (await this.cliente.hgetall(claveDatosAgenda(conversacionId)))['datos'];
      return crudo ? datosValidadosDe(JSON.parse(crudo)) : null;
    } catch {
      return null;
    }
  }

  /**
   * Sandbox (caso 3: el panel mostraba «1 de 6» con los datos de la mamá en su ficha): con la cita para la
   * beneficiario, para quién es y sus datos validados, para el panel del sandbox. En la MISMA clave y
   * con el MISMO olvido que los de quien escribe (24 h desde el primer dato; `olvidarDatosAgenda` los borra). Nunca los de
   * una menor (quien llama no los pasa). Nunca va al modelo que conversa ni a la base. Nunca lanza.
   */
  async recordarDatosBeneficiario(conversacionId: string, beneficiario: { relacion: string; datos: DatosValidados }): Promise<void> {
    if (!this.activa()) return;
    try {
      const k = claveDatosAgenda(conversacionId);
      const yaEstaba = Object.keys(await this.cliente.hgetall(k)).length > 0;
      await this.cliente.hset(k, 'beneficiario', JSON.stringify({ relacion: beneficiario.relacion.slice(0, 40), datos: beneficiario.datos }));
      if (!yaEstaba) await this.cliente.expire(k, TTL_SEGUNDOS);
    } catch (error) {
      this.log.warn(`No se pudieron recordar los datos del beneficiario: ${String(error)}`);
    }
  }

  /** Para quién es la cita y sus datos recordados (`recordarDatosBeneficiario`), o `null`. Nunca lanza. */
  async datosBeneficiarioRecordados(conversacionId: string): Promise<{ relacion: string; datos: DatosValidados | null } | null> {
    if (!this.activa()) return null;
    try {
      const crudo = (await this.cliente.hgetall(claveDatosAgenda(conversacionId)))['beneficiario'];
      if (!crudo) return null;
      const v = JSON.parse(crudo) as { relacion?: unknown; datos?: unknown };
      if (typeof v.relacion !== 'string' || !v.relacion) return null;
      return { relacion: v.relacion, datos: v.datos ? datosValidadosDe(v.datos) : null };
    } catch {
      return null;
    }
  }

  async anotar(conversacionId: string, mensajeId: string, entradas: EntradaHistorial[], ahora = Date.now(), ultimoId: number | null = null): Promise<void> {
    if (!this.activa()) return;
    const k = claveHistorial(conversacionId);
    try {
      const guardado: TurnoGuardado = { en: ahora, entradas, ...(ultimoId !== null && Number.isFinite(ultimoId) ? { ultimoId } : {}) };
      await this.cliente.hset(k, mensajeId, JSON.stringify(guardado));
      await this.cliente.expire(k, TTL_SEGUNDOS);
      // Olvido de lo que ya no se le da al modelo: no crece con la conversación.
      const todos = await this.cliente.hgetall(k);
      const quedan = new Set(ultimos(todos).map(([id]) => id));
      const sobran = Object.keys(todos).filter((id) => !quedan.has(id));
      if (sobran.length) await this.cliente.hdel(k, ...sobran);
    } catch (error) {
      this.log.warn(`No se pudo anotar el historial: ${String(error)}`);
    }
  }
}

/** Los campos del hash sin `ultimoId` (escritos antes de H2). */
function sinUltimoId(campos: Record<string, string>): string[] {
  return Object.entries(campos)
    .filter(([, crudo]) => {
      try {
        return typeof (JSON.parse(crudo) as TurnoGuardado).ultimoId !== 'number';
      } catch {
        return true;
      }
    })
    .map(([campo]) => campo);
}

/** Los últimos TURNOS turnos, del más viejo al más reciente. Lo ilegible se ignora. */
function ultimos(campos: Record<string, string>): [string, TurnoGuardado][] {
  const turnos: [string, TurnoGuardado][] = [];
  for (const [id, crudo] of Object.entries(campos)) {
    try {
      const t = JSON.parse(crudo) as TurnoGuardado;
      if (typeof t.en === 'number' && Array.isArray(t.entradas)) turnos.push([id, t]);
    } catch {
      // Un campo corrupto no puede tumbar el turno: se ignora y caduca con la clave.
    }
  }
  return turnos.sort(([, a], [, b]) => a.en - b.en).slice(-TURNOS);
}

/**
 * El historial sobre el Redis SIN persistencia del agente (proveedor de Nest;
 * solo si `REDIS_VOLATIL_URL` existe y ese Redis no guarda nada en
 * disco; si no, el modelo redacta sin historial y `/salud` lo dice).
 */
@Injectable()
export class Historial extends MemoriaHistorial implements OnModuleDestroy {
  private readonly redis: Redis | null;
  readonly comprobador: ComprobadorVolatil;

  constructor(configuracion: Configuracion) {
    const url = urlRedisVolatil(configuracion);
    const log = new Logger('Historial');
    const redis = url ? new Redis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false, lazyConnect: false }) : null;
    redis?.on('error', (error) => log.warn(`Redis: ${error.message}`));
    super((redis ?? SIN_REDIS) as unknown as ClienteHistorial, log);
    this.redis = redis;
    this.comprobador = new ComprobadorVolatil(redis, 'el historial del modelo', log);
  }

  protected override activa(): boolean {
    return this.comprobador.estado.activa;
  }

  async onModuleDestroy(): Promise<void> {
    this.redis?.disconnect();
  }
}

/** Sin Redis volátil: un cliente que no se usa nunca (el historial está inactivo). */
const SIN_REDIS = new Proxy({}, { get: () => () => Promise.reject(new Error('historial desactivado')) });
