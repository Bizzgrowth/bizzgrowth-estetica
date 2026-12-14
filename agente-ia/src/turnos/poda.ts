import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { BaseDatos } from '../nucleo/base-datos';
import { Configuracion } from '../nucleo/configuracion';

const CADA_DIA_MS = 24 * 3_600_000;

/**
 * Cuándo un turno sin terminar ya no lo va a terminar nadie. Un turno vivo
 * termina en segundos: la cola reintenta 5 veces con espera exponencial desde
 * 2 s (~30 s en total), el modelo tiene 20 s y un mensaje que espera a otro
 * deja de bloquear a los 2 minutos. Una hora es holgura de sobra.
 */
export const ATASCADO_TRAS = `interval '1 hour'`;

/**
 * Olvido de las trazas de turnos (regla 9 de DESARROLLO.md: política escrita
 * antes de que crezca el almacén). Borra los turnos terminados de más de
 * `TURNOS_RETENCION_DIAS` días; el estado de cada conversación (consentimiento
 * incluido) no se borra aquí. Con la misma retención, las marcas de rechazos
 * sin turno y las filas del seguimiento.
 *
 * un turno que se quedó a medias (`esperando`,
 * `decidido`, `redactando` o `enviando`: el proceso murió y el trabajo se
 * perdió en la cola) no tenía `terminado_en`, así que nunca se podaba y
 * guardaba para siempre la respuesta pendiente. Ahora, pasada una hora, se
 * cierra: `incierto` si estaba enviando (no se sabe si llegó), `fallido` si
 * no, motivo `atascado`, sin respuesta ni nota pendientes; y entra en la
 * retención normal. Queda como error en el log, con la conversación de
 * Chatwoot, para que una persona la mire: la poda no habla con Chatwoot.
 */
@Injectable()
export class PodaTurnos implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Poda');
  private reloj: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: BaseDatos,
    private readonly configuracion: Configuracion,
  ) {}

  onModuleInit(): void {
    const podar = () => {
      this.podar().catch(error => this.log.warn(`No se pudo podar: ${String(error)}`));
    };
    // Tras el arranque, no durante: las migraciones tienen que haber corrido.
    setTimeout(podar, 60_000).unref();
    this.reloj = setInterval(podar, CADA_DIA_MS);
    this.reloj.unref();
  }

  /** Cierra los turnos atascados y borra los terminados fuera de la retención. */
  async podar(): Promise<{ cerrados: number; borrados: number }> {
    // el motivo de un turno de riesgo vital no se pierde al cerrarlo (queda en los flags) y el log lo dice como URGENTE.
    const cerrados = await this.db.query<{ chatwoot_conversacion_id: string; vital: boolean }>(
      `UPDATE turnos SET estado = CASE WHEN estado = 'enviando' THEN 'incierto' ELSE 'fallido' END, motivo = 'atascado',
         flags = CASE WHEN motivo = 'riesgo_vital' AND NOT flags ? 'riesgo_vital' THEN flags || '["riesgo_vital"]'::jsonb ELSE flags END,
         respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now()
       WHERE terminado_en IS NULL AND estado IN ('esperando', 'decidido', 'redactando', 'enviando') AND recibido_en < now() - ${ATASCADO_TRAS}
       RETURNING chatwoot_conversacion_id::text, flags ? 'riesgo_vital' AS vital`,
    );
    if (cerrados.rows.length > 0) {
      const conversaciones = [...new Set(cerrados.rows.map(f => f.chatwoot_conversacion_id))].join(', ');
      this.log.error(`Cerrados ${cerrados.rows.length} turnos atascados (sin respuesta ni paso a personas); conversaciones de Chatwoot: ${conversaciones}`);
      const vitales = [...new Set(cerrados.rows.filter(f => f.vital).map(f => f.chatwoot_conversacion_id))];
      if (vitales.length) this.log.error(`URGENTE: turnos de riesgo vital atascados sin aviso; conversaciones de Chatwoot: ${vitales.join(', ')}`);
    }
    const borrados = await this.db.query(
      `DELETE FROM turnos WHERE terminado_en IS NOT NULL AND terminado_en < now() - make_interval(days => $1)`,
      [this.configuracion.retencionTurnosDias],
    );
    if ((borrados.rowCount ?? 0) > 0) this.log.log(`Borrados ${borrados.rowCount} turnos de más de ${this.configuracion.retencionTurnosDias} días`);
    // H5: las marcas de rechazos sin turno (solo ids y fecha), con la misma retención.
    await this.db.query(`DELETE FROM rechazos_sin_turno WHERE avisado_en < now() - make_interval(days => $1)`, [this.configuracion.retencionTurnosDias]);
    // las filas del seguimiento (ids, modo y motivo; nada del cliente), con la misma
    // retención que los turnos, contada desde su último cambio. Pasada la retención, una conversación que siga viva
    // podría recibir otro seguimiento: es otra sesión (la misma regla que olvida sus turnos).
    const seguimientos = await this.db.query(`DELETE FROM seguimientos WHERE actualizado_en < now() - make_interval(days => $1)`, [this.configuracion.retencionTurnosDias]);
    if ((seguimientos.rowCount ?? 0) > 0) this.log.log(`Borradas ${seguimientos.rowCount} filas de seguimiento de más de ${this.configuracion.retencionTurnosDias} días`);
    return { cerrados: cerrados.rows.length, borrados: borrados.rowCount ?? 0 };
  }

  onModuleDestroy(): void {
    if (this.reloj) clearInterval(this.reloj);
  }
}
