/**
 * Qué es un «lead activo»: una sola definición en SQL (plan «leads y
 * pipeline», T10;). Vive en `crm/`, junto a
 * los leads, y no en `scoring/`: la usan módulos distintos.
 *
 * Un lead deja de ser activo por dos caminos, y los dos se leen aquí:
 * - su `estado` es `convertido` o `perdido` (lo cambia el CRM al convertirlo o
 *   al darlo por perdido desde la ficha);
 * su posición está en una etapa que cierra el lead
 *   (`pipeline_etapas.resultado`, 094): `ganado` o `perdido`. El equipo cierra
 *   el lead moviendo la tarjeta; `leads.estado` no se toca al mover, así que
 *   las métricas leen la posición (una sola fuente). Qué etapa cierra se
 *   configura en el pipeline, nunca por su nombre en el código.
 *
 * Un lead no activo no sale en el tablero por temperatura ni en el panel de
 * leads, y no cuenta para el tiempo de respuesta (SLA), sus avisos ni los
 * canales del Dashboard. La usan el tablero por temperatura
 * (`CasosScoring.kanban` y `columnaKanban`), el panel de leads
 * (`CasosPanelLeads`: lo más urgente y la carga por asesora), los avisos del
 * SLA (`TrabajosSla`), las secciones `porCanal` y `sla` del Dashboard
 * (`CasosMetricasDashboard`), las etiquetas de temperatura de Chatwoot
 * (`EtiquetasTemperatura`) y la etiqueta de datos mínimos.
 *
 * El pipeline automático (`PipelineAutomatico`) usa {@link sqlLeadSinCerrar}:
 * él mismo saca a la persona de una etapa que cierra cuando hay un hecho nuevo
 * (p. ej. de «Enviar a asesoría perdida» a «Asesoría» si vuelve a
 * agendar), así que no puede dejar de verla por estar en ella.
 *
 * La única excepción es «Mostrar perdidos» del tablero por temperatura
 * con `incluirPerdidos` el fragmento
 * deja pasar los perdidos (por estado o por etapa), nunca los convertidos ni
 * los de una etapa ganada.
 */

const ALIAS_SQL = /^[a-z_][a-z0-9_]*$/i;
/** Un parámetro booleano de la consulta, p. ej. `$2::boolean`. */
const PARAMETRO_BOOLEANO = /^\$\d+::boolean$/;

function validar(alias: string, incluirPerdidos?: string): void {
  if (!ALIAS_SQL.test(alias)) throw new Error(`Alias SQL no válido para lead activo: ${alias}`);
  if (incluirPerdidos !== undefined && !PARAMETRO_BOOLEANO.test(incluirPerdidos)) {
    throw new Error(`Parámetro booleano no válido para lead activo: ${incluirPerdidos}`);
  }
}

/**
 * Condición SQL (entre paréntesis) de un lead sin cerrar por su `estado`
 * (ni `convertido` ni `perdido`), sin mirar la etapa. Solo para el pipeline
 * automático (ver arriba); el resto usa {@link sqlLeadActivo}.
 */
export function sqlLeadSinCerrar(alias: string): string {
  validar(alias);
  return `(${alias}.estado <> 'convertido' AND ${alias}.estado <> 'perdido')`;
}

/**
 * Condición SQL (entre paréntesis) que cumple un lead activo de la tabla
 * `leads` con el alias dado: sin cerrar por estado y sin posición en una etapa
 * que cierra.
 *
 * `incluirPerdidos`, si llega, es el parámetro booleano de la consulta que
 * decide si los perdidos entran (`'$2::boolean'`); sin él, nunca entran. Los
 * dos argumentos son texto del código, nunca de la petición: por eso se
 * validan con una expresión fija y cualquier otra cosa es un error de
 * programación.
 */
export function sqlLeadActivo(alias: string, incluirPerdidos?: string): string {
  validar(alias, incluirPerdidos);
  const estado = `${alias}.estado`;
  const perdido = incluirPerdidos === undefined ? `${estado} <> 'perdido'` : `(${incluirPerdidos} OR ${estado} <> 'perdido')`;
  const cierra = incluirPerdidos === undefined ? `la_pe.resultado IS NOT NULL` : `(la_pe.resultado = 'ganado' OR (la_pe.resultado = 'perdido' AND NOT ${incluirPerdidos}))`;
  // `cuenta_id` primero: usa el índice (cuenta_id, lead_id) de pipeline_posiciones (030).
  const enEtapaQueCierra =
    `EXISTS (SELECT 1 FROM pipeline_posiciones la_pp JOIN pipeline_etapas la_pe ON la_pe.id = la_pp.etapa_id ` +
    `WHERE la_pp.cuenta_id = ${alias}.cuenta_id AND la_pp.lead_id = ${alias}.id AND ${cierra})`;
  return `(${estado} <> 'convertido' AND ${perdido} AND NOT ${enEtapaQueCierra})`;
}

/**
 * Condición SQL (entre paréntesis): el lead está en una etapa que cierra como
 * venta lograda (`resultado = 'ganado'`). La usa el embudo del Dashboard.
 */
export function sqlLeadEnEtapaGanada(alias: string): string {
  validar(alias);
  return (
    `EXISTS (SELECT 1 FROM pipeline_posiciones la_pp JOIN pipeline_etapas la_pe ON la_pe.id = la_pp.etapa_id ` +
    `WHERE la_pp.cuenta_id = ${alias}.cuenta_id AND la_pp.lead_id = ${alias}.id AND la_pe.resultado = 'ganado')`
  );
}
