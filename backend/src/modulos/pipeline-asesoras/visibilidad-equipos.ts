import type { BaseDatos } from '../../nucleo/base-datos';

/**
 * Quién ve un pipeline (CIERRE, migración 032). Una sola regla,
 * aplicada en el SERVIDOR por el tablero del panel, por la API y por la
 * Dashboard App de Chatwoot; el panel nunca filtra por su cuenta.
 *
 * - Quien tiene `pipeline:administrar` ve todos (lo decide quien llama: aquí
 *   no se mira el permiso).
 * - Un pipeline sin equipos (`pipeline_acceso_equipos` vacío para él) lo ve
 *   todo el que tiene `pipeline:leer`: así el pipeline de contact center no
 *   cambia hasta que se le asigne un equipo.
 * - Un pipeline con equipos lo ven solo los miembros de alguno de esos
 *   equipos que siga ACTIVO. Desactivar un equipo no abre el pipeline a
 *   todos: la fila de acceso sigue contando como restricción (falla cerrado).
 *
 * Quién es «la persona» lo dice la sesión del CRM (`contexto.actor.id`, la
 * guardia de siempre), también dentro de Chatwoot: la Dashboard App manda el
 * token del CRM, nunca un id de persona.
 */
type Consultable = Pick<BaseDatos, 'query'>;

/**
 * Condición SQL «el pipeline `alias` es visible para el usuario del parámetro
 * `usuario`» (p. ej. `visibleSql('p', '$3')`). Para un `WHERE` o un `AND`.
 */
export function visibleSql(alias: string, usuario: string): string {
  return `(NOT EXISTS (SELECT 1 FROM pipeline_acceso_equipos ae WHERE ae.pipeline_id = ${alias}.id)
    OR EXISTS (
      SELECT 1 FROM pipeline_acceso_equipos ae
      JOIN equipos eq ON eq.id = ae.equipo_id AND eq.activo
      JOIN equipo_miembros em ON em.equipo_id = ae.equipo_id
      WHERE ae.pipeline_id = ${alias}.id AND em.usuario_id = ${usuario}))`;
}

/** ¿Ve este usuario este pipeline? (sin mirar `pipeline:administrar`, que lo decide quien llama). */
export async function pipelineVisible(db: Consultable, pipelineId: string, usuarioId: string): Promise<boolean> {
  const r = await db.query<{ visible: boolean }>(
    `SELECT ${visibleSql('p', '$2')} AS visible FROM pipelines p WHERE p.id = $1`,
    [pipelineId, usuarioId],
  );
  return r.rows[0]?.visible === true;
}

/**
 * Para un movimiento AUTOMÁTICO, que no
 * tiene persona detrás (Chatwoot no dice en su webhook quién puso la
 * etiqueta): ¿pueden los equipos del pipeline destino ver el pipeline
 * `alias`? Es la regla de «quien no administra no saca a nadie de un pipeline
 * que no ve», con los equipos del destino en lugar de una persona:
 *
 * - si `alias` no tiene equipos, lo ve todo el que lee pipelines: sí;
 * - si los tiene, solo si comparte con el destino algún equipo ACTIVO;
 * - un destino sin equipos no ve ningún pipeline con equipos (falla cerrado).
 *
 * `destino` es el parámetro con el id del pipeline destino (p. ej. `'$3'`).
 */
export function visibleParaEquiposDeSql(alias: string, destino: string): string {
  return `(NOT EXISTS (SELECT 1 FROM pipeline_acceso_equipos ae WHERE ae.pipeline_id = ${alias}.id)
    OR EXISTS (
      SELECT 1 FROM pipeline_acceso_equipos ae
      JOIN equipos eq ON eq.id = ae.equipo_id AND eq.activo
      JOIN pipeline_acceso_equipos ad ON ad.equipo_id = ae.equipo_id AND ad.pipeline_id = ${destino}::uuid
      WHERE ae.pipeline_id = ${alias}.id))`;
}

/**
 * «el pipeline `alias` es visible desde el «Pipeline» del menú
 * de Chatwoot para un AGENTE de Chatwoot» (un administrador de Chatwoot ve
 * todos: lo decide quien llama). Quien mira allí no tiene sesión del CRM, solo
 * la de Chatwoot, así que la regla es otra y más estrecha:
 *
 * el área del pipeline (`pipelines.equipo`) es una de las que
 *   `CRM_PIPELINE_CHATWOOT_EQUIPOS` une a los equipos de Chatwoot de esa
 *   persona (parámetro `areas`, un `text[]`, p. ej. `'$3'`);
 * - y el pipeline NO tiene equipos del CRM (`pipeline_acceso_equipos`): esos
 *   equipos son de personas usuarias del CRM y una sesión de Chatwoot no dice
 *   quién es nadie en el CRM. Un pipeline restringido a equipos del CRM solo lo
 *   ve, desde Chatwoot, un administrador (falla cerrado).
 */
export function visibleChatwootSql(alias: string, areas: string): string {
  return `(${alias}.equipo = ANY(${areas}::text[])
    AND NOT EXISTS (SELECT 1 FROM pipeline_acceso_equipos ae WHERE ae.pipeline_id = ${alias}.id))`;
}
