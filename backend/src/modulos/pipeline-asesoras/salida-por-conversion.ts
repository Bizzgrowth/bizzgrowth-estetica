import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';

/**
 * Un lead que se convierte en cliente sale de su pipeline de leads (decisión
 * del equipo; v-07).
 *
 * Se llama DENTRO de la transacción de la conversión (`CasosCrm.convertirLead`),
 * después de marcar el lead como convertido: si algo falla, ni se convierte ni
 * sale. Deja una fila de historial `salida_por_conversion` en el pipeline del
 * que sale (migración 030) y borra la posición. Con la regla estricta de
 * `moverPersona` (un lead convertido no entra), un lead convertido no queda en
 * ningún pipeline de leads.
 *
 * Devuelve dónde estaba, para la auditoría, o `null` si no estaba en ninguno.
 * La auditoría la escribe quien llama, después de confirmar la transacción.
 */
export interface SalidaPorConversion {
  pipelineId: string;
  etapaId: string;
  /** Desde cuándo estaba en esa etapa (ISO). */
  desde: string;
}

export async function sacarLeadPorConversion(
  cliente: Pick<PoolClient, 'query'>,
  datos: { cuentaId: string; leadId: string; actorId: string | null },
): Promise<SalidaPorConversion | null> {
  // Bloqueada, para que un movimiento a la vez no la deje a medias.
  const actual = await cliente.query<{ id: string; pipeline_id: string; etapa_id: string; etapa_nombre: string; movido_en: Date | string }>(
    `SELECT p.id, p.pipeline_id, p.etapa_id, e.nombre AS etapa_nombre, p.movido_en
     FROM pipeline_posiciones p JOIN pipeline_etapas e ON e.id = p.etapa_id
     WHERE p.cuenta_id = $1 AND p.lead_id = $2 FOR UPDATE OF p`,
    [datos.cuentaId, datos.leadId],
  );
  const posicion = actual.rows[0];
  if (!posicion) return null;
  const desde = new Date(posicion.movido_en).toISOString();
  // La etapa destino es la misma de la que sale: la columna de la 029 no
  // admite NULL y la 030 solo añade (`pipeline_movimientos_salida`).
  await cliente.query(
    `INSERT INTO pipeline_movimientos (id, cuenta_id, pipeline_id, tipo_persona, lead_id,
       etapa_origen_id, etapa_origen_nombre, en_origen_desde, etapa_destino_id, etapa_destino_nombre, origen, movido_por, tipo)
     VALUES ($1, $2, $3, 'lead', $4, $5, $6, $7, $5, $6, 'panel', $8, 'salida_por_conversion')`,
    [randomUUID(), datos.cuentaId, posicion.pipeline_id, datos.leadId, posicion.etapa_id, posicion.etapa_nombre, desde, datos.actorId],
  );
  await cliente.query(`DELETE FROM pipeline_posiciones WHERE id = $1`, [posicion.id]);
  return { pipelineId: posicion.pipeline_id, etapaId: posicion.etapa_id, desde };
}
