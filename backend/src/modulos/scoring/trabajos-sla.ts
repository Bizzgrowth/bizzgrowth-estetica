import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { sqlLeadActivo } from '../crm/lead-activo';
import { porcentajeSla, SLA_MINUTOS_POR_DEFECTO, UMBRALES_SLA } from './motor-scoring';

/**
 * Escalones de aviso del SLA, con a quién avisa cada uno. Los porcentajes
 * son los de `UMBRALES_SLA` (`motor-scoring.ts`, T1); `nivel` es el código que
 * se guarda en `avisos_sla.nivel` (`CHECK (nivel IN ('50','100','150'))` de la
 * 008) y por eso se queda escrito.
 */
const ESCALONES = [
  { nivel: '50', porcentaje: UMBRALES_SLA.porVencer, avisa: 'asesor' },
  { nivel: '100', porcentaje: UMBRALES_SLA.vencido, avisa: 'asesor_y_supervisor' },
  { nivel: '150', porcentaje: UMBRALES_SLA.critico, avisa: 'coordinacion' },
] as const;

/**
 * Avisos escalonados del SLA de primera respuesta.
 *
 * Tres escalones: al 50 % se avisa al asesor cuando todavía puede reaccionar,
 * al 100 % al asesor y al supervisor porque ya se incumplió, y al 150 % a
 * coordinación con marca de vencido.
 *
 * Solo cuenta la primera respuesta **humana**: los mensajes automáticos de
 * bienvenida de P1 no detienen el contador, porque si lo detuvieran el SLA
 * mediría que el bot contestó rápido, que no es lo que se quiere medir.
 *
 * Solo los leads activos (`sqlLeadActivo`, decisión 3): un
 * lead convertido o perdido no recibe avisos.
 */
@Injectable()
export class TrabajosSla {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  /**
   * Emite los avisos que toquen. Idempotente por `(lead_id, nivel)`: correrlo
   * dos veces no duplica avisos.
   *
   * `cuentaId` acota el barrido. Sin él, un trabajo disparado por alguien de
   * una cuenta recorrería todas —el mismo fallo que ya apareció en las
   * confirmaciones de P2—.
   */
  async revisar(cuentaId: string | null): Promise<{ avisos: number }> {
    const leads = await this.db.query<{
      id: string;
      cuenta_id: string;
      creado_en: Date;
      sla_min: number;
    }>(
      `SELECT l.id, l.cuenta_id, l.creado_en,
              coalesce(u.sla_primera_respuesta_min, $2::int) AS sla_min
       FROM leads l
       LEFT JOIN umbrales_scoring u ON u.cuenta_id = l.cuenta_id
       WHERE l.primera_respuesta_en IS NULL
         AND ${sqlLeadActivo('l')}
         AND ($1::uuid IS NULL OR l.cuenta_id = $1)
       LIMIT 500`,
      [cuentaId, SLA_MINUTOS_POR_DEFECTO],
    );

    let avisos = 0;
    for (const lead of leads.rows) {
      // Sin primera respuesta (la consulta lo exige): `null` solo con un SLA no positivo, que no avisa.
      const porcentaje = porcentajeSla(lead.creado_en, null, lead.sla_min, Date.now()) ?? 0;

      for (const escalon of ESCALONES) {
        if (porcentaje < escalon.porcentaje) continue;
        const insertado = await this.db.query(
          `INSERT INTO avisos_sla (id, cuenta_id, lead_id, nivel)
           VALUES ($1,$2,$3,$4) ON CONFLICT (lead_id, nivel) DO NOTHING`,
          [randomUUID(), lead.cuenta_id, lead.id, escalon.nivel],
        );
        // Solo se audita lo que de verdad se insertó: si el aviso ya existía,
        // repetir la entrada en auditoría convertiría el registro en ruido.
        if ((insertado.rowCount ?? 0) > 0) {
          avisos += 1;
          await this.auditor.registrar({
            cuentaId: lead.cuenta_id,
            actorId: null,
            accion: 'sla_aviso_emitido',
            recurso: 'lead',
            recursoId: lead.id,
            solicitudId: randomUUID(),
            despues: {
              nivel: escalon.nivel,
              avisa: escalon.avisa,
              vencido: escalon.porcentaje >= UMBRALES_SLA.vencido,
            },
          });
        }
      }
    }
    return { avisos };
  }
}
