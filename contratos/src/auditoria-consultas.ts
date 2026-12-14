/**
 * Auditoría: qué eventos son solo consultas (alguien abrió, leyó, buscó o descargó algo) y cuáles cambian algo. La
 * pantalla abre en «Cambios»: las decenas de «abrió la agenda» tapaban lo que de verdad pasó. Una sola regla para el
 * filtro de la API (`GET /api/auditoria?tipo=`) y para el panel.
 *
 * Las exportaciones (CSV de Auditoría, datos exportados, ejecutados exportados) NO son consultas: sacan datos de la
 * plataforma y se ven entre los cambios.
 */
export const PATRON_ACCION_CONSULTA = '^(ver|buscar|descargar|documental_lectura_texto_pedida)$|_(leido|leida|leidos|leidas|consultado|consultada|consultados|consultadas|abierto|descargado)$';

const CONSULTA = new RegExp(PATRON_ACCION_CONSULTA);

export function esAccionDeConsulta(accion: string): boolean {
  return CONSULTA.test(accion);
}

/** El filtro de la pantalla: solo cambios, solo consultas o todo. */
export const TIPOS_EVENTO_AUDITORIA = ['cambios', 'consultas', 'todos'] as const;
export type TipoEventoAuditoria = (typeof TIPOS_EVENTO_AUDITORIA)[number];
