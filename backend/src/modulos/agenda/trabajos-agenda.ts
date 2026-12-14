import { randomUUID } from 'crypto';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AJUSTES_INICIALES_AGENDA_IA } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Colas } from '../../nucleo/colas';
import { CasosConfirmaciones } from './casos-confirmaciones';
/**
 * Horas que una cita puede quedarse en `propuesta` antes de liberar el hueco, si el negocio no las cambió en «Agenda ›
 * Lo que agenda la IA › Reglas» (`agenda_ia_ajustes.horas_liberar_citas`, 182). Una propuesta que nadie confirma no
 * puede bloquear la agenda indefinidamente.
 */
export const HORAS_PARA_LIBERAR = AJUSTES_INICIALES_AGENDA_IA.horasLiberarCitas;

/** Confirmación de la cita al cliente al agendar, cada 5 minutos. */
export const TRABAJO_CONFIRMACIONES_CITA = 'agenda:confirmaciones-cita';
export const CRON_CONFIRMACIONES_CITA = '*/5 * * * *';

/**
 * Trabajos diferidos de la agenda.
 *
 * Son idempotentes por construcción: la consulta solo toca citas que siguen en
 * `propuesta`, así que repetir la ejecución no cambia nada. Es lo que exige
 * BullMQ, que garantiza «al menos una vez».
 */
@Injectable()
export class TrabajosAgenda implements OnModuleInit {
  private readonly log = new Logger('TrabajosAgenda');

  constructor(
    private readonly colas: Colas,
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly confirmaciones: CasosConfirmaciones,
  ) {}

  onModuleInit(): void {
    this.colas.registrar('agenda:liberar-vencidas', () => this.liberarVencidas());

    // Cada hora en punto, hora del negocio: las horas para liberar se cuentan en
    // horas enteras, así que no hace falta más resolución.
    void this.colas.programar('scheduled', 'agenda:liberar-vencidas', '0 * * * *');

    // Recordatorios de confirmación: cada hora se revisa qué citas toca
    // avisar y cuáles ya agotaron los tres intentos.
    this.colas.registrar('agenda:recordatorios', () => this.confirmaciones.procesarPendientes());
    void this.colas.programar('scheduled', 'agenda:recordatorios', '15 * * * *');

    // confirmación al agendar con plantilla (confirmacion_cita_v1),
    // cada 5 min para que llegue poco después de agendar. Se programa siempre:
    // con CRM_CONFIRMACION_CITA apagado el manejador no hace nada.
    this.colas.registrar(TRABAJO_CONFIRMACIONES_CITA, () => this.confirmaciones.procesarConfirmaciones());
    void this.colas.programar('scheduled', TRABAJO_CONFIRMACIONES_CITA, CRON_CONFIRMACIONES_CITA);
  }

  /**
   * Libera las citas propuestas que llevan demasiado tiempo sin confirmar.
   *
   * No cancela: pasa a `liberada`, que es el estado que la máquina de citas
   * reserva para «el cupo vuelve a estar disponible». La diferencia importa
   * porque una cancelación es una decisión de alguien y esto no lo es.
   *
   * No libera una cita en la que el cliente pulsó «Confirmo» en un
   * recordatorio («Con «Confirmo» no
   * se libera»; `citas.confirmo_cliente_en`, migración 054). Sigue en
   * `propuesta` hasta que recepción la confirme. «Necesito cambiarla»
   * no la frena («Parar recordatorios y avisar»: si nadie la mueve, se libera
   * aquí, a las horas que fijó el negocio).
   */
  async liberarVencidas(cuentaId?: string): Promise<{ liberadas: number }> {
    // Sin cuenta barre todas, que es como lo llama el trabajo programado. El
    // disparo manual desde el panel pasa la cuenta de quien lo pide, para que
    // nadie pueda liberar huecos de otra.
    // Las horas son las de cada negocio (sin fila de ajustes, las de siempre).
    const vencidas = await this.db.query<{ id: string; cuenta_id: string; inicio: Date; horas: number }>(
      `SELECT c.id, c.cuenta_id, c.inicio, coalesce(a.horas_liberar_citas, $1::int) AS horas
         FROM citas c LEFT JOIN agenda_ia_ajustes a ON a.cuenta_id = c.cuenta_id
       WHERE c.estado = 'propuesta'
         AND c.creado_en < now() - make_interval(hours => coalesce(a.horas_liberar_citas, $1::int))
         AND ($2::uuid IS NULL OR c.cuenta_id = $2)
         AND c.confirmo_cliente_en IS NULL
       ORDER BY c.creado_en
       LIMIT 200`,
      [HORAS_PARA_LIBERAR, cuentaId ?? null],
    );

    if (vencidas.rowCount === 0) return { liberadas: 0 };

    // Un identificador por corrida: `auditoria.solicitud_id` es uuid, y así
    // todas las liberaciones de una misma ejecución quedan correlacionadas.
    const solicitudId = randomUUID();
    let liberadas = 0;

    for (const cita of vencidas.rows) {
      // Una a una y volviendo a comprobar el estado y «Confirmo» en la misma
      // sentencia: entre la consulta y la escritura alguien pudo confirmarla
      // desde el panel, o el cliente pulsar el botón (el bloqueo de la fila
      // ordena las dos escrituras).
      const resultado = await this.db.query(
        `UPDATE citas SET estado = 'liberada' WHERE id = $1 AND estado = 'propuesta' AND confirmo_cliente_en IS NULL`,
        [cita.id],
      );
      if ((resultado.rowCount ?? 0) === 0) continue;
      liberadas += 1;

      await this.auditor.registrar({
        cuentaId: cita.cuenta_id,
        // Sin actor: lo hizo el sistema, no una persona. Queda explícito en la
        // auditoría para que nadie cargue con una decisión automática.
        actorId: null,
        accion: 'cita_liberada_por_timeout',
        recurso: 'cita',
        recursoId: cita.id,
        solicitudId,
        antes: { estado: 'propuesta' },
        despues: { estado: 'liberada', motivo: `sin confirmar en ${Number(cita.horas)} h` },
      });
    }

    if (liberadas > 0) this.log.log(`Huecos liberados por falta de confirmación: ${liberadas}`);
    return { liberadas };
  }
}
