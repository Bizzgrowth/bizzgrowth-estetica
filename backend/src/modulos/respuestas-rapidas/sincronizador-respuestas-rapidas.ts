import { ZONA_HORARIA } from '../../nucleo/zona';
import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { PlanRespuestasRapidas, ResumenSincronizacionRespuestas } from '../../comun/contratos';
import { AdministracionChatwoot, ErrorChatwootAdministracion } from '../../integraciones/chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Colas } from '../../nucleo/colas';
import { planSincronizacion, resumenPlan, type OperacionPlan } from './plan-respuestas-rapidas';
import { asegurarEstado, comoFilaPlan, leerDatosRespuestas, leerRespuestas, sembrarSiFalta } from './repositorio-respuestas-rapidas';

/** El trabajo de la cola `integrations` que sincroniza una cuenta. Lo encola cada cambio que afecta los textos. */
export const TRABAJO_SINCRONIZAR_RESPUESTAS = 'respuestas-rapidas:sincronizar';
/** La vuelta de cada hora (cola `scheduled`): reintenta lo que quedó con error o sin llegar a Chatwoot. */
export const TRABAJO_VUELTA_RESPUESTAS = 'respuestas-rapidas:vuelta';
export const CRON_VUELTA_RESPUESTAS = '17 * * * *';
/** Espera antes de sincronizar tras un cambio: varios cambios seguidos se juntan en una sola vuelta. */
const ESPERA_MS = 3_000;
/** Lo que dura la reserva de una sincronización en curso (si el proceso muere, otra la toma después). */
const RESERVA = "interval '3 minutes'";

export type OrigenSincronizacion = 'automatica' | 'manual' | 'programada' | 'encendido';

export type ResultadoSincronizacion =
  | { estado: 'hecho'; resumen: ResumenSincronizacionRespuestas }
  | { estado: 'en_curso' | 'apagada' | 'sin_chatwoot' };

export type PlanVisible = PlanRespuestasRapidas;

/** Error de Chatwoot en palabras del negocio (sin cuerpos ni datos). */
export function errorEnPalabras(error: unknown): string {
  if (error instanceof ErrorChatwootAdministracion) {
    if (error.estado === null) return 'Chatwoot no respondió.';
    if (error.estado === 401 || error.estado === 403) return 'Chatwoot no aceptó la clave del CRM.';
    return `Chatwoot respondió con un error (código ${error.estado}).`;
  }
  return 'No se pudo completar la actualización.';
}

const FECHA = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA_HORARIA, dateStyle: 'long', timeStyle: 'short' });
const PIE_AVISO =
  'Este aviso lo envía el CRM del negocio cuando no puede actualizar las respuestas rápidas de Chatwoot, y otro cuando se arregla. Los correos que lo reciben se cambian en el CRM, en Conexiones › Avisos de la plataforma.';

/**
 * Mantiene al día en Chatwoot las respuestas rápidas que se editan en el CRM.
 *
 * Cada cambio que afecta los textos (una respuesta, el precio de la asesoría, un enlace de «Material para enviar», la
 * política de datos publicada, un servicio) llama a `solicitar`: marca la cuenta como pendiente y encola el trabajo
 * en la cola `integrations` (reintentos de `Colas`: 5, con espera creciente). Sin colas, lo corre aquí mismo en segundo
 * plano. Nada se escribe en Chatwoot con el interruptor «Mantener Chatwoot al día» apagado.
 *
 * Una sola sincronización a la vez por cuenta (reserva en la base). Si llega otro cambio mientras corre, al terminar
 * vuelve a empezar. Cada sincronización queda en la auditoría. Si Chatwoot no responde y se agotan los reintentos, se
 * manda un correo a «Avisos de la plataforma» (una vez por caída) y otro cuando vuelve a funcionar; la vuelta de cada
 * hora lo reintenta mientras tanto.
 */
@Injectable()
export class SincronizadorRespuestasRapidas implements OnModuleInit {
  private readonly log = new Logger('RespuestasRapidas');
  /** La carpeta de donde se lee la lista inicial. Solo las pruebas la cambian. */
  raiz = process.cwd();

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Optional() @Inject(AdministracionChatwoot) private readonly chatwoot?: Pick<AdministracionChatwoot, 'configurada' | 'respuestasPredefinidas' | 'crearRespuestaPredefinida' | 'actualizarRespuestaPredefinida' | 'eliminarRespuestaPredefinida'> | null,
    @Optional() @Inject(Colas) private readonly colas?: Pick<Colas, 'registrar' | 'encolar' | 'programar'> | null,
  ) {}

  onModuleInit(): void {
    if (!this.colas) return;
    this.colas.registrar(TRABAJO_SINCRONIZAR_RESPUESTAS, (datos, job) => this.trabajo(datos, job));
    this.colas.registrar(TRABAJO_VUELTA_RESPUESTAS, () => this.vuelta());
    Promise.resolve(this.colas.programar('scheduled', TRABAJO_VUELTA_RESPUESTAS, CRON_VUELTA_RESPUESTAS)).catch(error =>
      this.log.warn(`No se pudo programar la vuelta de las respuestas rápidas: ${(error as Error).message}`),
    );
  }

  conectado(): boolean {
    return !!this.chatwoot?.configurada();
  }

  /**
   * Un cambio que puede tocar los textos. Nunca lanza: guardar en el CRM no falla porque Chatwoot o la cola fallen.
   * Devuelve si quedó en camino (encolado o corriendo).
   */
  async solicitar(cuentaId: string, motivo: string): Promise<boolean> {
    try {
      await asegurarEstado(this.db, cuentaId);
      const r = await this.db.query<{ activa: boolean }>(
        `UPDATE respuestas_rapidas_sincronizacion SET solicitada_en = now() WHERE cuenta_id = $1 RETURNING activa`,
        [cuentaId],
      );
      if (!r.rows[0]?.activa) return false;
      const id = this.colas
        ? await this.colas
            .encolar('integrations', TRABAJO_SINCRONIZAR_RESPUESTAS, { cuentaId, motivo }, { idempotencia: `respuestas-rapidas-${cuentaId}-${Math.floor(Date.now() / ESPERA_MS)}`, retrasoMs: ESPERA_MS })
            .catch(() => null)
        : null;
      if (id !== null) return true;
      // Sin colas (Redis caído o una prueba): aquí mismo, en segundo plano.
      setTimeout(() => {
        void this.sincronizar(cuentaId, 'automatica').catch(error => this.avisarFallo(cuentaId, error).catch(() => undefined));
      }, 0).unref?.();
      return true;
    } catch (error) {
      this.log.warn(`No se pudo pedir la actualización de las respuestas rápidas (${motivo}): ${(error as Error).message.slice(0, 160)}`);
      return false;
    }
  }

  /** El trabajo de la cola. Lanza si Chatwoot falla (la cola reintenta); en el último intento, avisa por correo. */
  async trabajo(datos: Record<string, unknown>, job?: Pick<Job, 'attemptsMade' | 'opts'>): Promise<ResultadoSincronizacion | { estado: 'omitido' }> {
    const cuentaId = String(datos['cuentaId'] ?? '');
    if (!/^[0-9a-f-]{36}$/i.test(cuentaId)) return { estado: 'omitido' };
    try {
      return await this.sincronizar(cuentaId, 'automatica');
    } catch (error) {
      const ultimo = !job || job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
      if (ultimo) await this.avisarFallo(cuentaId, error);
      throw error;
    }
  }

  /** La vuelta de cada hora: las cuentas encendidas con un error o un cambio que no llegó. */
  async vuelta(): Promise<{ cuentas: number }> {
    const r = await this.db.query<{ cuenta_id: string }>(
      `SELECT cuenta_id FROM respuestas_rapidas_sincronizacion
        WHERE activa AND (estado = 'error' OR solicitada_en > coalesce(ultimo_intento_en, '-infinity'::timestamptz))`,
    );
    for (const { cuenta_id } of r.rows) {
      try {
        await this.sincronizar(cuenta_id, 'programada');
      } catch (error) {
        await this.avisarFallo(cuenta_id, error);
      }
    }
    return { cuentas: r.rows.length };
  }

  /** Lo que haría ahora, sin escribir nada en Chatwoot (para la confirmación de encender). Lanza si Chatwoot falla. */
  async plan(cuentaId: string): Promise<PlanVisible> {
    if (!this.conectado()) return { conectado: false, crear: [], actualizar: [], iguales: 0, quitar: [], ajenas: [], pendientes: [] };
    await sembrarSiFalta(this.db, cuentaId, this.raiz);
    const ops = await this.calcular(cuentaId);
    const codigos = (tipo: OperacionPlan['tipo']) => ops.filter(o => o.tipo === tipo).map(o => o.fila.codigo);
    return {
      conectado: true,
      crear: codigos('crear'),
      actualizar: codigos('actualizar'),
      iguales: ops.filter(o => o.tipo === 'igual').length,
      quitar: ops.filter(o => o.tipo === 'quitar').map(o => o.fila.codigo),
      ajenas: ops.filter(o => o.tipo === 'ajena' || (o.tipo === 'quitar' && o.queda === 'ajena')).map(o => o.fila.codigo),
      pendientes: ops.flatMap(o => (o.tipo === 'pendiente' || (o.tipo === 'quitar' && o.queda === 'pendiente') ? [{ codigo: o.fila.codigo, motivo: o.motivo ?? '' }] : [])),
    };
  }

  /**
   * Deja Chatwoot como dice el CRM. Lanza si Chatwoot falla (después de guardar el error y dejarlo en la auditoría).
   */
  async sincronizar(cuentaId: string, origen: OrigenSincronizacion, actorId: string | null = null, solicitudId: string = randomUUID()): Promise<ResultadoSincronizacion> {
    if (!this.conectado()) return { estado: 'sin_chatwoot' };
    await sembrarSiFalta(this.db, cuentaId, this.raiz);
    const reserva = await this.db.query<{ inicio: Date }>(
      `UPDATE respuestas_rapidas_sincronizacion SET en_curso_hasta = now() + ${RESERVA}
        WHERE cuenta_id = $1 AND activa AND (en_curso_hasta IS NULL OR en_curso_hasta < now())
        RETURNING clock_timestamp() AS inicio`,
      [cuentaId],
    );
    if (!reserva.rows[0]) {
      const fila = await this.db.query<{ activa: boolean }>(`SELECT activa FROM respuestas_rapidas_sincronizacion WHERE cuenta_id = $1`, [cuentaId]);
      return { estado: fila.rows[0]?.activa ? 'en_curso' : 'apagada' };
    }
    let total = { creadas: 0, actualizadas: 0, iguales: 0, quitadas: 0, ajenas: 0, pendientes: 0 };
    let inicio = reserva.rows[0].inicio;
    try {
      // Si llega otro cambio mientras corre, otra vuelta (como mucho tres seguidas; lo que quede lo toma la de la hora).
      for (let vuelta = 0; vuelta < 3; vuelta++) {
        const ops = await this.calcular(cuentaId);
        total = await this.aplicar(cuentaId, ops);
        const otra = await this.db.query<{ inicio: Date }>(
          `UPDATE respuestas_rapidas_sincronizacion SET ultimo_intento_en = $2, en_curso_hasta = now() + ${RESERVA}
            WHERE cuenta_id = $1 AND solicitada_en > $2 RETURNING clock_timestamp() AS inicio`,
          [cuentaId, inicio],
        );
        if (!otra.rows[0]) break;
        inicio = otra.rows[0].inicio;
      }
    } catch (error) {
      const mensaje = errorEnPalabras(error);
      await this.db.query(
        `UPDATE respuestas_rapidas_sincronizacion SET en_curso_hasta = NULL, estado = 'error', ultimo_error = $2, ultimo_intento_en = $3,
                error_desde = coalesce(error_desde, now())
          WHERE cuenta_id = $1`,
        [cuentaId, mensaje, inicio],
      );
      await this.auditar(cuentaId, actorId, solicitudId, 'respuestas_rapidas_sincronizacion_fallida', { origen, error: mensaje, ...total });
      this.log.warn(`Respuestas rápidas de la cuenta ${cuentaId}: ${(error as Error).message.slice(0, 160)}`);
      throw error;
    }
    const antes = await this.db.query<{ aviso_enviado_en: Date | null }>(
      `UPDATE respuestas_rapidas_sincronizacion r SET en_curso_hasta = NULL, estado = 'ok', ultimo_error = NULL, error_desde = NULL,
              ultima_en = now(), ultimo_intento_en = $3, resumen = $2::jsonb, aviso_enviado_en = NULL
         FROM (SELECT aviso_enviado_en FROM respuestas_rapidas_sincronizacion WHERE cuenta_id = $1) a
        WHERE r.cuenta_id = $1 RETURNING a.aviso_enviado_en`,
      [cuentaId, JSON.stringify(total), inicio],
    );
    await this.auditar(cuentaId, actorId, solicitudId, 'respuestas_rapidas_sincronizadas', { origen, ...total });
    if (antes.rows[0]?.aviso_enviado_en) await this.encolarCorreo(cuentaId, 'recuperado', null);
    return { estado: 'hecho', resumen: total };
  }

  /** Avisa por correo una vez por caída (si no se avisó ya). Nunca lanza. */
  async avisarFallo(cuentaId: string, error: unknown): Promise<void> {
    try {
      const tomada = await this.db.query(
        `UPDATE respuestas_rapidas_sincronizacion SET aviso_enviado_en = now() WHERE cuenta_id = $1 AND aviso_enviado_en IS NULL AND estado = 'error'`,
        [cuentaId],
      );
      if ((tomada.rowCount ?? 0) === 0) return;
      await this.encolarCorreo(cuentaId, 'fallo', errorEnPalabras(error));
    } catch (e) {
      this.log.warn(`No se pudo dejar el aviso de las respuestas rápidas: ${(e as Error).message.slice(0, 160)}`);
    }
  }

  private async calcular(cuentaId: string): Promise<OperacionPlan[]> {
    const [filas, datos, chatwoot] = await Promise.all([leerRespuestas(this.db, cuentaId, true), leerDatosRespuestas(this.db, cuentaId), this.chatwoot!.respuestasPredefinidas()]);
    return planSincronizacion(filas.map(comoFilaPlan), chatwoot, datos);
  }

  /** Ejecuta el plan: primero lo que se quita, luego lo que cambia y al final lo que se crea. Guarda cada fila al momento. */
  private async aplicar(cuentaId: string, ops: OperacionPlan[]): Promise<ResumenSincronizacionRespuestas> {
    const orden: Record<OperacionPlan['tipo'], number> = { quitar: 0, olvidar: 0, actualizar: 1, crear: 2, igual: 3, apagada: 3, pendiente: 3, ajena: 3 };
    const resumen = resumenPlan(ops);
    for (const op of [...ops].sort((a, b) => orden[a.tipo] - orden[b.tipo])) {
      const id = op.fila.id;
      switch (op.tipo) {
        case 'quitar':
          await this.chatwoot!.eliminarRespuestaPredefinida(op.chatwootId).catch(error => {
            // Ya no estaba: da igual.
            if (!(error instanceof ErrorChatwootAdministracion && error.estado === 404)) throw error;
          });
          if (op.queda === 'eliminada') await this.db.query(`DELETE FROM respuestas_rapidas WHERE id = $1`, [id]);
          else await this.marcar(id, op.queda, op.motivo);
          break;
        case 'olvidar':
          await this.db.query(`DELETE FROM respuestas_rapidas WHERE id = $1`, [id]);
          break;
        case 'crear':
        case 'actualizar': {
          let chatwootId: number;
          try {
            if (op.tipo === 'crear') chatwootId = (await this.chatwoot!.crearRespuestaPredefinida(op.fila.codigo, op.contenido)).id;
            else {
              await this.chatwoot!.actualizarRespuestaPredefinida(op.chatwootId, op.fila.codigo, op.contenido);
              chatwootId = op.chatwootId;
            }
          } catch (error) {
            // 422: Chatwoot no la aceptó (alguien tomó el código entretanto). Se dice en la fila y se sigue con las demás.
            if (error instanceof ErrorChatwootAdministracion && error.estado === 422) {
              await this.marcar(id, 'ajena', `Chatwoot no aceptó /${op.fila.codigo}: puede que ya exista otra con ese código.`);
              if (op.tipo === 'crear') resumen.creadas--;
              else resumen.actualizadas--;
              resumen.ajenas++;
              break;
            }
            throw error;
          }
          await this.db.query(
            `UPDATE respuestas_rapidas SET chatwoot_id = $2, codigo_publicado = $3, texto_publicado = $4, publicada_en = now(),
                    estado_chatwoot = 'en_chatwoot', motivo = NULL, reemplazar_ajena = false
              WHERE id = $1`,
            [id, chatwootId, op.fila.codigo, op.contenido],
          );
          break;
        }
        case 'igual':
          await this.db.query(
            `UPDATE respuestas_rapidas SET chatwoot_id = $2, codigo_publicado = $3, texto_publicado = $4, publicada_en = coalesce(publicada_en, now()),
                    estado_chatwoot = 'en_chatwoot', motivo = NULL, reemplazar_ajena = false
              WHERE id = $1 AND (chatwoot_id IS DISTINCT FROM $2 OR texto_publicado IS DISTINCT FROM $4 OR estado_chatwoot <> 'en_chatwoot' OR motivo IS NOT NULL)`,
            [id, op.chatwootId, op.fila.codigo, op.contenido],
          );
          break;
        case 'apagada':
          await this.marcar(id, 'apagada', null);
          break;
        case 'pendiente':
        case 'ajena':
          await this.marcar(id, op.tipo, op.motivo);
          break;
      }
    }
    return resumen;
  }

  /** La fila ya no tiene nada nuestro en Chatwoot: queda apagada, pendiente o ajena, con su motivo. */
  private async marcar(id: string, estado: 'apagada' | 'pendiente' | 'ajena', motivo: string | null): Promise<void> {
    await this.db.query(
      `UPDATE respuestas_rapidas SET chatwoot_id = NULL, codigo_publicado = NULL, texto_publicado = NULL, publicada_en = NULL,
              estado_chatwoot = $2, motivo = $3
        WHERE id = $1 AND (estado_chatwoot <> $2 OR motivo IS DISTINCT FROM $3 OR chatwoot_id IS NOT NULL)`,
      [id, estado, motivo?.slice(0, 300) ?? null],
    );
  }

  private async auditar(cuentaId: string, actorId: string | null, solicitudId: string, accion: string, despues: Record<string, unknown>): Promise<void> {
    await this.auditor
      .registrar({ cuentaId, actorId, accion, recurso: 'respuestas_rapidas', recursoId: null, antes: null, despues, solicitudId })
      .catch(error => this.log.warn(`No se pudo auditar ${accion}: ${(error as Error).message.slice(0, 120)}`));
  }

  /** El correo a «Avisos de la plataforma», por la cola de correos que toma el monitoreo del servidor (168/182). */
  private async encolarCorreo(cuentaId: string, tipo: 'fallo' | 'recuperado', error: string | null): Promise<void> {
    const lista = await this.db.query<{ destinatarios: string[] | null }>(`SELECT destinatarios FROM avisos_plataforma WHERE id = 1`);
    const destinatarios = Array.isArray(lista.rows[0]?.destinatarios) ? lista.rows[0]!.destinatarios! : [];
    const cuando = FECHA.format(new Date());
    const correo =
      tipo === 'fallo'
        ? {
            tipo: 'reporte',
            asunto: 'Las respuestas rápidas de Chatwoot no se pudieron actualizar',
            titulo: 'Chatwoot no aceptó la actualización de las respuestas rápidas',
            filas: [
              ['Qué pasa', `El CRM no pudo actualizar en Chatwoot las respuestas rápidas (los textos que las asesoras insertan con «/»). ${error ?? ''}`.trim()],
              ['Desde', cuando],
              ['Qué significa', 'Las asesoras siguen viendo las respuestas que ya había. Si cambiaste un precio, un enlace o un texto, en Chatwoot todavía sale el anterior.'],
              ['Qué hace el CRM', 'Lo vuelve a intentar solo cada hora y te avisa cuando quede al día.'],
            ],
            nota: 'Puedes revisarlo y pulsar «Actualizar ahora» en el CRM, en Inteligencia artificial › Respuestas rápidas de Chatwoot.',
            pie: PIE_AVISO,
          }
        : {
            tipo: 'reporte',
            asunto: 'Las respuestas rápidas de Chatwoot ya están al día',
            titulo: 'Las respuestas rápidas de Chatwoot volvieron a actualizarse',
            filas: [
              ['Qué pasó', 'El CRM volvió a actualizar las respuestas rápidas en Chatwoot.'],
              ['Cuándo', cuando],
            ],
            nota: 'No tienes que hacer nada.',
            pie: PIE_AVISO,
          };
    if (destinatarios.length === 0) {
      await this.auditar(cuentaId, null, randomUUID(), 'respuestas_rapidas_aviso_sin_destinatarios', { tipo });
      return;
    }
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO avisos_marketing_envios (id, cuenta_id, creado_por, alcance, motivo, quien, destinatarios, estado, correo)
       VALUES ($1, $2, NULL, 'reporte', NULL, 'CRM', $3::text[], 'pendiente', $4::jsonb)`,
      [id, cuentaId, destinatarios, JSON.stringify(correo)],
    );
    await this.auditar(cuentaId, null, randomUUID(), 'respuestas_rapidas_aviso_encolado', { tipo, correo: id, destinatarios: destinatarios.length });
  }
}
