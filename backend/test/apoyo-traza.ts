import type { PGlite } from '@electric-sql/pglite';

/**
 * Las filas de auditoría de una acción en UNA cuenta. La base de PGlite se
 * comparte entre las pruebas de un archivo: filtrar por cuenta evita contar
 * las de otra prueba.
 */
export async function trazaDe(pg: PGlite, accion: string, cuentaId: string): Promise<{ recurso_id: string | null; antes: any; despues: any; actor_id: string | null }[]> {
  const r = await pg.query<{ recurso_id: string | null; antes: any; despues: any; actor_id: string | null }>(
    `SELECT recurso_id, antes, despues, actor_id FROM auditoria WHERE accion = $1 AND cuenta_id = $2 ORDER BY ocurrido_en`,
    [accion, cuentaId],
  );
  return r.rows;
}
