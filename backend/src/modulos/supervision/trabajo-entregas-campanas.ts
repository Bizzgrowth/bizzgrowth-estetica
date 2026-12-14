import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit, Optional, type Provider } from '@nestjs/common';
import { LectorChatwoot } from '../../integraciones/lector-chatwoot';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import {
  entregaDeMensaje,
  type EstadoEntrega,
  type OpcionesEntregas,
  opcionesEntregasDesdeEntorno,
  PRIMERA_LECTURA_MS,
  REVISION_MAXIMA_MS,
  REVISION_MINIMA_MS,
  SEGUIMIENTO_MS,
  VARIABLE_ENTREGAS,
} from './campanas-entregas';

/** Token de las opciones (las pruebas pasan las suyas). */
export const OPCIONES_ENTREGAS_CAMPANAS = Symbol('OpcionesEntregasCampanas');

/** Cada cuánto se mira si hay algo que preguntar, cuando la vuelta anterior no tenía nada. */
export const CADA_MS_ENTREGAS = 60_000;
/** Tras una vuelta llena (quedó trabajo), la siguiente empieza a los pocos segundos; el ritmo lo pone `porMinuto`. */
const TRAS_VUELTA_LLENA_MS = 5_000;
/** Espera tras un 429 de Chatwoot sin `Retry-After`. */
export const ESPERA_SATURADO_MS = 120_000;
/** Fallos seguidos (5xx o red) que cortan la vuelta. */
const FALLOS_QUE_CORTAN = 3;
/** Llamadas por conversación y vuelta (cada una trae hasta 100 mensajes). */
const LLAMADAS_POR_CONVERSACION = 3;

type Consultable = Pick<BaseDatos, 'query'>;
type Lector = Pick<LectorChatwoot, 'configurado' | 'mensajesDesde'>;

export interface ResultadoVueltaEntregas {
  estado: 'hecha' | 'en_curso' | 'apagado' | 'en_espera';
  /** Mensajes tomados para preguntar. */
  revisados: number;
  /** Mensajes cuyo estado de entrega cambió. */
  cambiados: number;
  /** Llamadas a Chatwoot. */
  consultas: number;
  /** Conversaciones que Chatwoot no dejó ver (404, 403). */
  sinAcceso: number;
  /** Por qué se cortó la vuelta antes de terminar (429, token, fallos), o `null`. */
  corte: string | null;
}

interface Tomado {
  id: string;
  mensaje: number;
  conversacion: number;
  entrega: EstadoEntrega | null;
  antes: Date | string | null;
}

/**
 * Entrega real de los mensajes de campaña.
 *
 * Le pregunta a Chatwoot, mensaje por mensaje, el `status` que Meta le dio
 * (enviado, entregado, leído o fallido, con su `external_error`) y lo anota en
 * `envios_campana.entrega_*` (113). Solo lee de Chatwoot y solo escribe esas
 * columnas: no toca el envío, sus límites ni la ventana horaria, ni le escribe a
 * nadie. Por qué preguntar y no un webhook: (el `message_updated` de
 * Chatwoot 4.17.1 no trae el estado).
 *
 * **Qué pregunta.** Los mensajes de campaña `enviado` con su id de Chatwoot, sin
 * entrega definitiva (leído y no entregado ya no cambian): los nuevos primero y,
 * los ya mirados, cuando toca otra vez (`esperaRevision`: un cuarto de su edad,
 * entre 5 min y 6 h) y solo hasta 72 h después de salir. Uno por el que nunca se
 * preguntó (enviado antes de la 113) se mira una vez si es de los últimos 30 días.
 *
 * **Suave con Chatwoot.** Una llamada a la vez (`GET …/messages?after=`, una por
 * conversación), espaciadas para no pasar de `CRM_ENTREGAS_CAMPANAS_POR_MINUTO`
 * (120 por defecto). Un 429 corta la vuelta y espera lo que diga `Retry-After` (o
 * 2 min); un 401 corta la vuelta (token); tres fallos seguidos (5xx o red), también.
 * Lo que no se pudo preguntar vuelve a quedar como estaba, para la vuelta siguiente.
 *
 * **Dónde corre: en el proceso de la API** (como el sincronizador de Chatwoot y el
 * envío de campañas), nunca en el worker. Con varias réplicas, cada vuelta toma
 * sus mensajes con `FOR UPDATE SKIP LOCKED` y marca `entrega_revisada_en`: dos
 * procesos no preguntan a la vez por el mismo.
 *
 * **Apagado** (`CRM_ENTREGAS_CAMPANAS=apagado`, o `CRM_LEER_CHATWOOT=apagado`, o
 * sin Chatwoot configurado): no se programa y las métricas dicen «sin confirmar».
 */
@Injectable()
export class TrabajoEntregasCampanas implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('EntregasCampanas');
  private readonly opciones: OpcionesEntregas;
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoVueltaEntregas> | null = null;
  /** Hasta cuándo no se le pregunta nada a Chatwoot (tras un 429). */
  private esperaHasta = 0;

  constructor(
    @Inject(BaseDatos) private readonly db: Consultable,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(LectorChatwoot) private readonly lector: Lector,
    @Optional() @Inject(OPCIONES_ENTREGAS_CAMPANAS) opciones?: OpcionesEntregas | null,
  ) {
    this.opciones = opciones ?? opcionesEntregasDesdeEntorno();
  }

  onModuleInit(): void {
    this.arrancar();
  }

  /** ¿Se pregunta? Solo en la API, con Chatwoot configurado y sin apagar. */
  activo(): boolean {
    return this.configuracion.modoProceso !== 'worker' && this.lector.configurado() && this.opciones.activo;
  }

  /** Programa las vueltas si toca. Devuelve si quedó programado (pruebas). */
  arrancar(): boolean {
    if (!this.activo()) {
      if (this.configuracion.modoProceso !== 'worker' && !this.opciones.activo) {
        this.log.log(`${VARIABLE_ENTREGAS} apagado (o CRM_LEER_CHATWOOT=apagado): el CRM no pregunta si los mensajes de campaña llegaron.`);
      }
      return false;
    }
    this.log.log(`Entrega de los mensajes de campaña: se pregunta a Chatwoot, hasta ${this.opciones.porMinuto} consultas por minuto.`);
    this.programar(CADA_MS_ENTREGAS);
    return true;
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(espera: number): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.vuelta().then(r =>
        this.programar(r.estado === 'hecha' && r.revisados >= this.opciones.porMinuto && !r.corte ? TRAS_VUELTA_LLENA_MS : CADA_MS_ENTREGAS),
      );
    }, espera);
    this.temporizador.unref?.();
  }

  /** Pausa entre consultas para no pasar de `porMinuto`. */
  private ritmoMs(): number {
    return Math.ceil(60_000 / this.opciones.porMinuto);
  }

  /** Una vuelta: hasta `porMinuto` mensajes. Nunca dos a la vez y nunca lanza. */
  vuelta(
    ahora: () => Date = () => new Date(),
    dormir: (ms: number) => Promise<void> = ms => new Promise(listo => setTimeout(listo, ms)),
  ): Promise<ResultadoVueltaEntregas> {
    const vacia = (estado: ResultadoVueltaEntregas['estado']): ResultadoVueltaEntregas => ({ estado, revisados: 0, cambiados: 0, consultas: 0, sinAcceso: 0, corte: null });
    if (this.enCurso) return Promise.resolve(vacia('en_curso'));
    if (!this.opciones.activo || !this.lector.configurado()) return Promise.resolve(vacia('apagado'));
    if (ahora().getTime() < this.esperaHasta) return Promise.resolve(vacia('en_espera'));
    this.enCurso = this.vueltaInterna(ahora, dormir)
      .catch(error => {
        this.log.error(`La vuelta de entregas de campañas falló: ${String((error as Error).message).slice(0, 200)}`);
        return { ...vacia('hecha'), corte: 'error' };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vueltaInterna(ahora: () => Date, dormir: (ms: number) => Promise<void>): Promise<ResultadoVueltaEntregas> {
    const resultado: ResultadoVueltaEntregas = { estado: 'hecha', revisados: 0, cambiados: 0, consultas: 0, sinAcceso: 0, corte: null };
    const tomados = await this.tomar(ahora());
    resultado.revisados = tomados.length;
    if (tomados.length === 0) return resultado;

    // Por conversación: una llamada trae todos sus mensajes desde el más antiguo que se busca.
    const porConversacion = new Map<number, Tomado[]>();
    for (const t of tomados) porConversacion.set(t.conversacion, [...(porConversacion.get(t.conversacion) ?? []), t]);

    const pendientes = new Set(tomados.map(t => t.id));
    let fallosSeguidos = 0;
    try {
      for (const [conversacion, delGrupo] of porConversacion) {
        if (this.detenido || resultado.corte) break;
        let faltan = [...delGrupo].sort((a, b) => a.mensaje - b.mensaje);
        for (let llamada = 0; llamada < LLAMADAS_POR_CONVERSACION && faltan.length > 0; llamada++) {
          if (resultado.consultas > 0) await dormir(this.ritmoMs());
          resultado.consultas += 1;
          let respuesta: Awaited<ReturnType<Lector['mensajesDesde']>>;
          try {
            respuesta = await this.lector.mensajesDesde(conversacion, faltan[0]!.mensaje);
          } catch {
            respuesta = { ok: false, http: 0, reintentarEnMs: null };
          }
          if (!respuesta.ok) {
            if (respuesta.http === 404 || respuesta.http === 403) {
              // La conversación no existe o el token no la ve: no se insiste hasta que toque otra vez.
              resultado.sinAcceso += 1;
              for (const t of faltan) pendientes.delete(t.id);
              faltan = [];
              fallosSeguidos = 0;
              break;
            }
            if (respuesta.http === 429) {
              this.esperaHasta = ahora().getTime() + (respuesta.reintentarEnMs ?? ESPERA_SATURADO_MS);
              resultado.corte = 'Chatwoot pidió esperar (429)';
            } else if (respuesta.http === 401) {
              resultado.corte = 'Chatwoot no aceptó el token de lectura (401)';
            } else if (++fallosSeguidos >= FALLOS_QUE_CORTAN) {
              resultado.corte = `${FALLOS_QUE_CORTAN} fallos seguidos de Chatwoot (último: ${respuesta.http || 'red'})`;
            }
            break;
          }
          fallosSeguidos = 0;
          const leidos = new Map<number, ReturnType<typeof entregaDeMensaje>>();
          for (const m of respuesta.mensajes) {
            const e = entregaDeMensaje(m);
            if (e) leidos.set(e.id, e);
          }
          const sigue: Tomado[] = [];
          for (const t of faltan) {
            const e = leidos.get(t.mensaje);
            if (e) {
              if (await this.anotar(t, e.estado, e.codigo, e.error, ahora())) resultado.cambiados += 1;
              pendientes.delete(t.id);
            } else {
              sigue.push(t);
            }
          }
          // Menos de 100: no hay más mensajes; lo que no apareció no está (o no lo ve el token).
          if (respuesta.mensajes.length < 100) {
            for (const t of sigue) pendientes.delete(t.id);
            faltan = [];
          } else {
            const ultimo = respuesta.mensajes.reduce<number>((mayor, m) => Math.max(mayor, Number((m as { id?: unknown })?.id) || 0), 0);
            for (const t of sigue.filter(x => x.mensaje <= ultimo)) pendientes.delete(t.id);
            faltan = sigue.filter(x => x.mensaje > ultimo);
          }
        }
        // Lo que no se llegó a preguntar en esta conversación (tope de llamadas o fallo) se devuelve abajo.
      }
    } finally {
      // Lo que no se pudo preguntar vuelve a como estaba: la siguiente vuelta lo toma otra vez.
      if (pendientes.size > 0) await this.devolver(tomados.filter(t => pendientes.has(t.id)), ahora());
    }
    if (resultado.cambiados > 0 || resultado.corte || resultado.sinAcceso > 0) {
      // Solo números: nada de la persona ni del mensaje.
      this.log.log(
        `entregas: revisados=${resultado.revisados} cambiados=${resultado.cambiados} consultas=${resultado.consultas} sin_acceso=${resultado.sinAcceso}${resultado.corte ? ` corte=«${resultado.corte}»` : ''}`,
      );
    }
    return resultado;
  }

  /** Toma, en una sentencia, los mensajes que toca preguntar y les pone la marca de revisión (con la de antes, para devolverla). */
  private async tomar(ahora: Date): Promise<Tomado[]> {
    const filas = await this.db.query<{ id: string; id_externo: string; conversacion_externa: string; entrega_estado: EstadoEntrega | null; antes: Date | string | null }>(
      `WITH elegidos AS (
         SELECT id, entrega_revisada_en AS antes FROM envios_campana
         WHERE estado = 'enviado' AND NOT es_demo AND enviado_en IS NOT NULL
           AND id_externo ~ '^[0-9]{1,10}$' AND conversacion_externa ~ '^[0-9]{1,10}$'
           AND (entrega_estado IS NULL OR entrega_estado IN ('enviado', 'entregado'))
           AND (
             (entrega_revisada_en IS NULL AND enviado_en > $1::timestamptz - $3::bigint * interval '1 millisecond')
             OR (entrega_revisada_en IS NOT NULL AND enviado_en > $1::timestamptz - $4::bigint * interval '1 millisecond'
                 AND entrega_revisada_en < $1::timestamptz - LEAST($6::bigint * interval '1 millisecond',
                       GREATEST($5::bigint * interval '1 millisecond', ($1::timestamptz - enviado_en) / 4)))
           )
         ORDER BY entrega_revisada_en NULLS FIRST, enviado_en DESC
         LIMIT $2
         FOR UPDATE SKIP LOCKED
       )
       UPDATE envios_campana e SET entrega_revisada_en = $1
       FROM elegidos WHERE e.id = elegidos.id
       RETURNING e.id, e.id_externo, e.conversacion_externa, e.entrega_estado, elegidos.antes`,
      [ahora, this.opciones.porMinuto, PRIMERA_LECTURA_MS, SEGUIMIENTO_MS, REVISION_MINIMA_MS, REVISION_MAXIMA_MS],
    );
    return filas.rows.map(f => ({ id: f.id, mensaje: Number(f.id_externo), conversacion: Number(f.conversacion_externa), entrega: f.entrega_estado, antes: f.antes }));
  }

  /** Devuelve la marca de revisión de antes (solo si nadie la cambió desde que se tomó). */
  private async devolver(tomados: readonly Tomado[], ahora: Date): Promise<void> {
    for (const t of tomados) {
      await this.db.query(`UPDATE envios_campana SET entrega_revisada_en = $2 WHERE id = $1 AND entrega_revisada_en = $3`, [t.id, t.antes, ahora]);
    }
  }

  /**
   * Anota lo que dijo Chatwoot. Nunca baja de «entregado» a «enviado» ni toca una entrega definitiva. Devuelve si el
   * estado (o el código) cambió.
   */
  private async anotar(t: Tomado, estado: EstadoEntrega, codigo: string | null, error: string | null, ahora: Date): Promise<boolean> {
    if (t.entrega === 'entregado' && estado === 'enviado') return false;
    const fila = await this.db.query<{ cambio: boolean }>(
      `WITH antes AS (SELECT entrega_estado, entrega_codigo FROM envios_campana WHERE id = $1)
       UPDATE envios_campana e
       SET entrega_estado = $2::varchar, entrega_codigo = $3::varchar, entrega_error = $4::varchar,
           entrega_actualizada_en = CASE WHEN antes.entrega_estado IS DISTINCT FROM $2::varchar OR antes.entrega_codigo IS DISTINCT FROM $3::varchar
                                         THEN $5::timestamptz ELSE e.entrega_actualizada_en END
       FROM antes
       WHERE e.id = $1 AND (e.entrega_estado IS NULL OR e.entrega_estado IN ('enviado', 'entregado'))
         AND (e.entrega_estado IS DISTINCT FROM 'entregado' OR $2::varchar <> 'enviado')
       RETURNING (antes.entrega_estado IS DISTINCT FROM $2::varchar OR antes.entrega_codigo IS DISTINCT FROM $3::varchar) AS cambio`,
      [t.id, estado, codigo, error, ahora],
    );
    return fila.rows[0]?.cambio === true;
  }
}

/** Lo que `app.module.ts` registra: las opciones leídas del entorno y el trabajo (que no se programa si está apagado). */
export function proveedoresEntregasCampanas(entorno: NodeJS.ProcessEnv = process.env): Provider[] {
  const opciones = opcionesEntregasDesdeEntorno(entorno);
  if (opciones.avisos.length > 0) new Logger('EntregasCampanas').warn(opciones.avisos.join(' '));
  return [{ provide: OPCIONES_ENTREGAS_CAMPANAS, useValue: opciones }, TrabajoEntregasCampanas];
}
