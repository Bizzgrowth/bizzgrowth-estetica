import type { QueryResult, QueryResultRow } from 'pg';
import type { PasoClientePendiente } from '../../comun/contratos';

interface Consultable {
  query<T extends QueryResultRow>(texto: string, params?: unknown[]): Promise<QueryResult<T>>;
}

/**
 * el paso a cliente que «Marcar como cliente» dejó pendiente porque al lead le faltan datos
 * (`leads.paso_cliente_pendiente_*`, migración 120), con el nombre de la etapa de la acción. Lo enseñan la ficha del
 * panel de Chatwoot y el tablero del CRM; lo escribe y lo reintenta `EjecutorAccionesPipeline`. `null`: nada pendiente.
 */
export async function pasoClientePendienteDe(db: Consultable, cuentaId: string, leadId: string): Promise<PasoClientePendiente | null> {
  const r = await db.query<{ motivo: string; desde: Date | string; etapa: string | null }>(
    `SELECT l.paso_cliente_pendiente_motivo AS motivo, l.paso_cliente_pendiente_desde AS desde, e.nombre AS etapa
       FROM leads l
       LEFT JOIN pipeline_etapa_acciones a ON a.id = l.paso_cliente_pendiente_accion
       LEFT JOIN pipeline_etapas e ON e.id = a.etapa_id
      WHERE l.id = $1 AND l.cuenta_id = $2 AND l.paso_cliente_pendiente_desde IS NOT NULL AND l.cliente_id IS NULL`,
    [leadId, cuentaId],
  );
  const fila = r.rows[0];
  return fila ? { motivo: fila.motivo, desde: new Date(fila.desde).toISOString(), etapa: fila.etapa } : null;
}
