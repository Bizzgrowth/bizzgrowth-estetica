import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import type { ConversacionChatwootLeida } from '../../integraciones/lector-chatwoot';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorNoEncontrado } from '../../nucleo/errores-http';
import { ConsultaChatwoot } from '../chatwoot-app/consulta-chatwoot';
import { NotasPrivadasChatwoot } from '../vigilancia-traspasos/notas-privadas';
import { LectorMensajesChatwoot, MENSAJES_POR_PAGINA } from './mensajes-chatwoot';
import { contactosPruebaMetaCapi, modoMetaCapi, sinDatos } from './reglas-meta-capi';
import {
  ETIQUETA_DE_RESULTADO,
  INTERRUPTOR_RETORNO_CAPI,
  type Clasificacion,
  type EnvioTerminado,
  clasificarEnvio,
  contactoAdmitido,
  deltaRetorno,
  esNotaCapiDe,
  eventIdGanador,
  resultadoDuplicado,
  retornoCapi,
  retornoCumplido,
  textoNotaCapi,
} from './reglas-retorno-chatwoot';

/** Cada cuánto se mira (el mismo ritmo que el ejecutor). */
export const CADA_MS_RETORNO = 30_000;
/** Solo los envíos terminados en las últimas 24 h: lo anterior ya no se devuelve (tope de la reconciliación). */
export const VENTANA_RETORNO_MS = 24 * 60 * 60_000;
/** Fallos de Chatwoot (o reenvíos sin verse aplicados) por envío y proceso; después se deja en el registro. */
export const MAX_INTENTOS_RETORNO = 5;
/** Escrito y sin verse aplicado (el trabajo de Chatwoot es asíncrono): cuánto se espera antes de reenviar. */
export const REENVIO_RETORNO_MS = 5 * 60_000;
/** Filas leídas por vuelta, como máximo (una cita al día por conversación: sobra). */
export const TOPE_FILAS_RETORNO = 500;
/** Páginas de mensajes (de {@link MENSAJES_POR_PAGINA}) que se leen hacia atrás buscando la nota de un envío. */
export const PAGINAS_NOTA_MAX = 25;
/** Margen por la diferencia de reloj entre el CRM y Chatwoot al cortar la búsqueda de la nota. */
const MARGEN_RELOJ_S = 600;

const ESPERA_BASE_MS = 30_000;
const ESPERA_MAX_MS = 10 * 60_000;

/** Tras el fallo n (1, 2…): 30 s, 1, 2, 4, 8 min, hasta 10. */
export function esperaRetorno(n: number): number {
  return Math.min(ESPERA_MAX_MS, ESPERA_BASE_MS * 2 ** Math.max(0, n - 1));
}

/** Lo que se lee de Chatwoot: la conversación con sus etiquetas y su contacto (`GET /conversations/:id`). */
export type PuertoConversacionRetorno = Pick<ConsultaChatwoot, 'conversacion'>;
/** Quitar y poner etiquetas sin tocar las demás (`AdministracionChatwoot.cambiarEtiquetas`), con el técnico administrador. */
export type PuertoEtiquetasRetorno = Pick<AdministracionChatwoot, 'configurada' | 'cambiarEtiquetas'>;
/** Solo notas privadas: no hay camino a un mensaje que vea el cliente. */
export type PuertoNotasRetorno = Pick<NotasPrivadasChatwoot, 'notaPrivada'>;
/** Las páginas de mensajes, de la más reciente hacia atrás (para encontrar la nota de un envío). */
export type PuertoMensajesRetorno = Pick<LectorMensajesChatwoot, 'mensajesAnteriores'>;

interface FilaRetorno extends EnvioTerminado {
  id: string;
  cuenta_id: string;
  chatwoot_conversacion_id: number;
  event_name: string;
  modo: string;
  terminado_en: Date | string;
}

/** Lo que se recuerda de un envío en este proceso. Se olvida cuando sale de la ventana. */
interface Seguimiento {
  terminadoEn: number;
  hecho: boolean;
  intentos: number;
  proximoEn: number;
  /** Cuándo se mandó el delta (sin verse aplicado aún). */
  escritoEn: number | null;
  /** La nota del envío está en Chatwoot (medida, o creada por este proceso con respuesta de Chatwoot). */
  notaVista: boolean;
  /** Este proceso la escribió. */
  notaEscrita: boolean;
}

export interface ResumenRetorno {
  estado: 'apagado' | 'sin_chatwoot' | 'hecha' | 'en_curso';
  /** Deltas mandados a Chatwoot. */
  etiquetadas: number;
  notas: number;
  /** Ya estaba lo que tocaba (en Chatwoot, o el receptor vio que Chatwoot lo aplicó). */
  yaEstaban: number;
  /** No se devuelve nada (apagado, prueba con un contacto ajeno, conversación borrada…). */
  sinRetorno: number;
  /** Envíos anteriores de una conversación que tiene otro más reciente: manda el último. */
  superadas: number;
  /** Escritos y esperando verse aplicados, esperando el siguiente intento, o un duplicado cuyo ganador sigue pendiente. */
  esperando: number;
  fallidas: number;
  /** Sin más intentos en este proceso: queda en el registro. */
  abandonadas: number;
}

const vacio = (estado: ResumenRetorno['estado']): ResumenRetorno => ({
  estado,
  etiquetadas: 0,
  notas: 0,
  yaEstaban: 0,
  sinRetorno: 0,
  superadas: 0,
  esperando: 0,
  fallidas: 0,
  abandonadas: 0,
});

/**
 * Devuelve a Chatwoot el resultado del envío a Meta (decisión del
 * responsable): al terminar un envío de
 * `meta_capi_envios`, UNA etiqueta en la conversación (`capi_ok`,
 * `capi_duplicado` o `capi_error`; la del último resultado, que quita las
 * otras dos) y, con `capi_error`, una nota privada con el motivo en lenguaje
 * llano. Qué etiqueta para cada estado: `reglas-retorno-chatwoot.ts`.
 *
 * **Una reconciliación, como `crm/etiquetas-temperatura.ts`.** Cada
 * {@link CADA_MS_RETORNO} se leen los envíos terminados de las últimas
 * {@link VENTANA_RETORNO_MS} y, por conversación, solo el más reciente. Un
 * duplicado espera a que termine el envío que ganó el candado (si ese falla,
 * es `capi_error`). El estado se MIDE en Chatwoot, no se recuerda: se relee la
 * conversación justo antes de escribir, y la nota de un `capi_error` se busca
 * en sus mensajes por `Referencia: <event_id>` (hacia atrás, hasta
 * {@link PAGINAS_NOTA_MAX} páginas o hasta antes del envío). Si la etiqueta ya
 * está, no se escribe; si falta la nota de ESTE envío, se deja aunque la
 * etiqueta ya estuviera (de un envío anterior, o porque la escritura de la
 * etiqueta falló después de aplicarse, o por un reinicio entre las dos).
 *
 * **Cómo se escribe.** Igual que la temperatura
 * (`AdministracionChatwoot.cambiarEtiquetas`, con el técnico administrador de
 * `CHATWOOT_TOKEN`): dentro del candado por conversación que comparte toda la
 * plataforma, así que una etiqueta que otro ponga a la vez no se pierde.
 * Se comprueba en la vuelta siguiente; sin verse aplicado, se reenvía tras
 * {@link REENVIO_RETORNO_MS}. La nota va por
 * `NotasPrivadasChatwoot` (`private: true` fijo).
 *
 * **Lo que una persona quitó no se vuelve a poner.** Si la etiqueta no está
 * pero el receptor (035) ya vio a Chatwoot añadirla a la conversación después
 * de terminar el envío (`chatwoot_eventos_etiqueta`), está hecha: se mira
 * siempre que falta, también antes de un reenvío y tras un reinicio.
 *
 * **Sin tocar el envío a Meta.** Este proceso solo LEE `meta_capi_envios`:
 * si Chatwoot falla, el envío sigue como estaba. Cada fallo espera
 * {@link esperaRetorno} y, a los {@link MAX_INTENTOS_RETORNO}, se deja de
 * intentar y queda en el registro. Nunca en bucle.
 *
 * **Sin bucle con el receptor.** Añadir `capi_*` produce un
 * `conversation_updated` que llega al receptor de la 035: solo encola a Meta
 * con `cita-agendada` y no ejecuta reglas de `/panel/equipos` para `capi_*`
 * (`receptor-chatwoot.ts`). Ver `test/meta-capi-retorno.test.ts`.
 *
 * **La nota no despierta al agente ni cuenta como respuesta.** Es privada: el
 * agente de IA ignora `message_created` privado (`agente-ia/src/turnos/evento.ts`,
 * «nota privada»), el CRM no la cuenta como respuesta
 * (`crm/conversaciones-derivadas.ts`, `acumular`: las privadas hacen `continue`)
 * y Chatwoot tampoco (`message.rb` 4.17.1: `valid_first_reply?` y
 * `mark_pending_conversation_as_open_for_human_response` exigen `!private?`).
 *
 * **Interruptores.** Nada con `CRM_META_CAPI` apagado. {@link INTERRUPTOR_RETORNO_CAPI}
 * sigue la convención del repo: solo `encendido` actúa (vacía = apagado). En
 * prueba, solo conversaciones de contactos de `CRM_META_CAPI_PRUEBA_CONTACTOS`:
 * a un cliente real, nada.
 *
 * Corre en la API (no en el worker), como el ejecutor.
 */
@Injectable()
export class RetornoMetaCapiChatwoot implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('MetaCapiRetorno');
  private readonly avisados = new Set<string>();
  private readonly seguimiento = new Map<string, Seguimiento>();
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResumenRetorno> | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Configuracion) private readonly configuracion: Configuracion,
    @Inject(ConsultaChatwoot) private readonly chatwoot: PuertoConversacionRetorno,
    @Inject(AdministracionChatwoot) private readonly etiquetas: PuertoEtiquetasRetorno,
    @Inject(NotasPrivadasChatwoot) private readonly notas: PuertoNotasRetorno,
    @Inject(LectorMensajesChatwoot) private readonly mensajes: PuertoMensajesRetorno,
  ) {}

  onModuleInit(): void {
    if (this.configuracion.modoProceso === 'worker') return;
    const estado = retornoCapi();
    if (estado !== 'encendido') {
      if (estado === 'desconocido') this.log.warn(`${INTERRUPTOR_RETORNO_CAPI} solo admite «encendido» o «apagado» (vacía = apagado): queda apagado.`);
      return;
    }
    this.log.log(`${INTERRUPTOR_RETORNO_CAPI}=encendido: el resultado de cada envío a Meta vuelve a Chatwoot (capi_ok, capi_duplicado, capi_error) cada ${CADA_MS_RETORNO / 1000} s.`);
    this.programar();
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.ejecutar().finally(() => this.programar());
    }, CADA_MS_RETORNO);
    this.temporizador.unref?.();
  }

  /** Una vuelta. Nunca dos a la vez y nunca lanza. `ahora` y `entorno`, para las pruebas. */
  ejecutar(ahora: Date = new Date(), entorno: NodeJS.ProcessEnv = process.env): Promise<ResumenRetorno> {
    if (this.enCurso) return Promise.resolve(vacio('en_curso'));
    this.enCurso = this.vuelta(ahora, entorno)
      .then(resumen => {
        // Una vuelta buena: el próximo fallo inesperado se vuelve a avisar.
        this.resuelto('inesperado');
        return resumen;
      })
      .catch(error => {
        this.avisar('inesperado', `La vuelta del retorno a Chatwoot falló: ${sinDatos((error as Error).message)}`);
        return { ...vacio('hecha'), fallidas: 1 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vuelta(ahora: Date, entorno: NodeJS.ProcessEnv): Promise<ResumenRetorno> {
    const interruptor = retornoCapi(entorno);
    if (interruptor !== 'encendido') {
      if (interruptor === 'desconocido') this.avisar('interruptor', `${INTERRUPTOR_RETORNO_CAPI} tiene un valor que no se entiende: queda apagado.`);
      return vacio('apagado');
    }
    if (!this.etiquetas.configurada()) {
      this.avisar('sin_chatwoot', 'Chatwoot no está configurado: el resultado de los envíos a Meta no vuelve a Chatwoot.');
      return vacio('sin_chatwoot');
    }
    const modo = modoMetaCapi(entorno);
    const ms = ahora.getTime();
    const desde = ms - VENTANA_RETORNO_MS;
    // Regla de olvido: lo que salió de la ventana no se recuerda.
    for (const [id, s] of this.seguimiento) if (s.terminadoEn < desde) this.seguimiento.delete(id);

    const filas = await this.db.query<FilaRetorno>(
      `SELECT id, cuenta_id, chatwoot_conversacion_id, event_name, estado, modo, ultimo_error, codigo_http, eventos_recibidos, fbtrace_id, intentos, event_id, terminado_en
       FROM meta_capi_envios
       WHERE estado IN ('enviado', 'fallido', 'omitido') AND terminado_en >= $1 AND terminado_en <= $2
         -- sin conversación (persona del pipeline sin Chatwoot) no hay dónde devolver el resultado.
         AND chatwoot_conversacion_id IS NOT NULL
       ORDER BY terminado_en DESC, id DESC
       LIMIT $3`,
      [new Date(desde).toISOString(), ahora.toISOString(), TOPE_FILAS_RETORNO],
    );

    const resumen = vacio('hecha');
    const contactos = contactosPruebaMetaCapi(entorno);
    const conversaciones = new Set<number>();
    for (const fila of filas.rows) {
      const s = this.seguir(fila);
      const clasificacion = clasificarEnvio(fila);
      if (!clasificacion) {
        if (!s.hecho) resumen.sinRetorno += 1;
        s.hecho = true;
        continue;
      }
      // Por conversación manda el envío más reciente; los anteriores quedan superados.
      const conversacion = Number(fila.chatwoot_conversacion_id);
      if (conversaciones.has(conversacion)) {
        if (!s.hecho) resumen.superadas += 1;
        s.hecho = true;
        continue;
      }
      conversaciones.add(conversacion);
      if (s.hecho) continue;
      await this.devolver(fila, clasificacion, s, modo, contactos, ms, resumen);
    }
    return resumen;
  }

  private seguir(fila: FilaRetorno): Seguimiento {
    const terminadoEn = new Date(fila.terminado_en).getTime();
    let s = this.seguimiento.get(fila.id);
    // Un envío que se vuelve a encolar (omitido o fallido que se reintenta) termina otra vez: es otro resultado.
    if (!s || s.terminadoEn !== terminadoEn) {
      s = { terminadoEn, hecho: false, intentos: 0, proximoEn: 0, escritoEn: null, notaVista: false, notaEscrita: false };
      this.seguimiento.set(fila.id, s);
    }
    return s;
  }

  /** El retorno de un envío. Nunca lanza: un fallo de Chatwoot cuenta un intento. */
  private async devolver(
    fila: FilaRetorno,
    provisional: Clasificacion,
    s: Seguimiento,
    modo: ReturnType<typeof modoMetaCapi>,
    contactos: readonly number[],
    ms: number,
    resumen: ResumenRetorno,
  ): Promise<void> {
    if (s.proximoEn > ms) {
      resumen.esperando += 1;
      return;
    }
    const conversacionId = Number(fila.chatwoot_conversacion_id);
    try {
      // Un duplicado depende de cómo terminó el envío que ganó el candado.
      let clasificacion = provisional;
      if (provisional.resultado === 'duplicado') {
        const decidido = resultadoDuplicado(await this.ganador(fila));
        if (decidido === 'esperar') {
          resumen.esperando += 1;
          return;
        }
        clasificacion = decidido;
      }
      const etiqueta = ETIQUETA_DE_RESULTADO[clasificacion.resultado];
      const conNota = clasificacion.motivo !== null;

      // Sin nota que medir: si el receptor ya vio a Chatwoot aplicar la etiqueta, está hecho sin leer Chatwoot.
      if (!conNota && s.escritoEn === null && (await this.yaAplicada(fila, etiqueta))) {
        s.hecho = true;
        resumen.yaEstaban += 1;
        return;
      }
      // Se relee JUSTO antes de escribir: las etiquetas actuales y de quién es la conversación.
      let conversacion: ConversacionChatwootLeida;
      try {
        conversacion = await this.chatwoot.conversacion(conversacionId);
      } catch (error) {
        if (error instanceof ErrorNoEncontrado) {
          s.hecho = true;
          resumen.sinRetorno += 1;
          return;
        }
        throw error;
      }
      if (!contactoAdmitido(modo, fila.modo, Number(conversacion.meta?.sender?.id), contactos)) {
        s.hecho = true;
        resumen.sinRetorno += 1;
        return;
      }
      const actuales = Array.isArray(conversacion.labels) ? conversacion.labels.filter((e): e is string => typeof e === 'string') : [];

      // 1. La etiqueta. Si falta pero el receptor ya la vio aplicada, una persona la quitó o la cambió: no se repone.
      let etiquetaLista = retornoCumplido(clasificacion.resultado, actuales);
      if (!etiquetaLista && (await this.yaAplicada(fila, etiqueta))) etiquetaLista = true;
      let esperando = false;
      if (!etiquetaLista) {
        if (s.escritoEn !== null && ms - s.escritoEn < REENVIO_RETORNO_MS) {
          esperando = true;
        } else {
          if (s.escritoEn !== null) {
            // Mandado y sin verse aplicado: el reenvío cuenta como intento.
            s.intentos += 1;
            if (s.intentos >= MAX_INTENTOS_RETORNO) {
              this.abandonar(fila, s, `Chatwoot no aplicó ${etiqueta} tras ${MAX_INTENTOS_RETORNO} intentos`, resumen);
              return;
            }
            this.avisar(`sin_aplicar:${fila.id}`, `Chatwoot no aplicó en ${REENVIO_RETORNO_MS / 60_000} min ${etiqueta} en la conversación ${conversacionId}: se reenvía.`);
          }
          const { quitar, poner } = deltaRetorno(clasificacion.resultado);
          await this.etiquetas.cambiarEtiquetas(conversacionId, quitar, poner);
          s.escritoEn = ms;
          resumen.etiquetadas += 1;
          // Solo ids y la etiqueta: nada del cliente.
          this.log.log(`retorno envío=${fila.id} conversación=${conversacionId} event_id=${fila.event_id} etiqueta=${etiqueta} quita=${quitar.join(',')}`);
        }
      }

      // 2. La nota de ESTE envío (solo capi_error), medida en Chatwoot por su referencia.
      if (conNota && !s.notaVista) {
        if (await this.notaExiste(conversacionId, fila)) {
          s.notaVista = true;
        } else {
          await this.notas.notaPrivada(conversacionId, textoNotaCapi(fila, clasificacion.motivo!));
          s.notaVista = true;
          s.notaEscrita = true;
          resumen.notas += 1;
        }
      }

      if (etiquetaLista) {
        if (s.escritoEn === null && !s.notaEscrita) resumen.yaEstaban += 1;
        s.hecho = true;
        this.resuelto(`sin_aplicar:${fila.id}`);
      } else if (esperando) {
        resumen.esperando += 1;
      }
      this.resuelto('chatwoot');
    } catch (error) {
      s.intentos += 1;
      resumen.fallidas += 1;
      const mensaje = sinDatos((error as Error).message || 'Error desconocido.');
      if (s.intentos >= MAX_INTENTOS_RETORNO) {
        this.abandonar(fila, s, mensaje, resumen);
        return;
      }
      s.proximoEn = ms + esperaRetorno(s.intentos);
      this.avisar('chatwoot', `No se pudo devolver a Chatwoot el resultado del envío ${fila.id} (intento ${s.intentos} de ${MAX_INTENTOS_RETORNO}): ${mensaje}`);
    }
  }

  /** El envío que ganó el candado de un duplicado (su estado), o `null` si no se encuentra. */
  private async ganador(fila: FilaRetorno): Promise<{ estado: string } | null> {
    const eventId = eventIdGanador(fila);
    if (!eventId) return null;
    const r = await this.db.query<{ estado: string }>(
      `SELECT estado FROM meta_capi_envios WHERE cuenta_id = $1 AND event_name = $2 AND event_id = $3 LIMIT 1`,
      [fila.cuenta_id, fila.event_name, eventId],
    );
    return r.rows[0] ?? null;
  }

  /**
   * ¿Vio el receptor (035) que Chatwoot añadió esta etiqueta a la conversación
   * después de terminar el envío? Es la huella que sobrevive a un reinicio.
   */
  private async yaAplicada(fila: FilaRetorno, etiqueta: string): Promise<boolean> {
    const r = await this.db.query<{ uno: number }>(
      `SELECT 1 AS uno FROM chatwoot_eventos_etiqueta
       WHERE cuenta_id = $1 AND chatwoot_conversacion_id = $2 AND $3::varchar = ANY (etiquetas_anadidas) AND recibido_en >= $4
       LIMIT 1`,
      [fila.cuenta_id, Number(fila.chatwoot_conversacion_id), etiqueta, new Date(fila.terminado_en).toISOString()],
    );
    return r.rows.length > 0;
  }

  /**
   * ¿Está ya en Chatwoot la nota de este envío? Se leen las páginas de
   * mensajes de la más reciente hacia atrás hasta encontrarla, hasta una
   * página incompleta (no hay más), hasta mensajes anteriores al envío (la nota
   * no puede ser anterior) o hasta {@link PAGINAS_NOTA_MAX} páginas.
   */
  private async notaExiste(conversacionId: number, fila: FilaRetorno): Promise<boolean> {
    const limite = Math.floor(new Date(fila.terminado_en).getTime() / 1000) - MARGEN_RELOJ_S;
    let antesDe: number | null = null;
    for (let pagina = 0; pagina < PAGINAS_NOTA_MAX; pagina++) {
      const mensajes = await this.mensajes.mensajesAnteriores(conversacionId, antesDe);
      if (mensajes.some(m => esNotaCapiDe(m, fila.event_id))) return true;
      if (mensajes.length < MENSAJES_POR_PAGINA) return false;
      const leidos = mensajes.filter((m): m is { id: number; created_at?: unknown } => !!m && typeof m === 'object' && Number.isSafeInteger((m as { id?: unknown }).id));
      if (leidos.length === 0) return false;
      const masViejo = Math.min(...leidos.map(m => Number(m.created_at)).filter(Number.isFinite));
      if (masViejo < limite) return false;
      antesDe = Math.min(...leidos.map(m => m.id));
    }
    this.avisar(`nota_sin_buscar:${fila.id}`, `No se encontró la nota del envío ${fila.id} en las últimas ${PAGINAS_NOTA_MAX} páginas de la conversación ${conversacionId}: se deja.`);
    return false;
  }

  /** Sin más intentos en este proceso: queda en el registro, una vez, y no se vuelve a intentar. */
  private abandonar(fila: FilaRetorno, s: Seguimiento, motivo: string, resumen: ResumenRetorno): void {
    s.hecho = true;
    resumen.abandonadas += 1;
    this.log.warn(
      `retorno envío=${fila.id} conversación=${Number(fila.chatwoot_conversacion_id)} event_id=${fila.event_id}: no se devolvió a Chatwoot (${motivo}); no se reintenta. El envío a Meta no cambia.`,
    );
  }

  private avisar(clave: string, mensaje: string): void {
    if (this.avisados.has(clave)) return;
    this.avisados.add(clave);
    this.log.warn(mensaje);
  }

  private resuelto(clave: string): void {
    this.avisados.delete(clave);
  }
}
