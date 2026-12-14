import { ErrorValidacion } from '../nucleo/errores-http';

/**
 * Paginación por cursor.
 *
 * Se usa cursor y no `OFFSET` porque estas listas se ordenan por fecha de
 * creación descendente y reciben altas constantemente: con offset, crear un
 * cliente mientras alguien pasa de página hace que una fila se repita o se
 * salte. El cursor apunta a una fila concreta, así que el desplazamiento no
 * depende de cuántas filas haya antes.
 *
 * El cursor es opaco a propósito: quien consume la API no debe construirlo ni
 * deducir de él cuántos registros hay.
 */

/** Posición dentro de una lista ordenada por (creado_en, id). */
export interface Cursor {
  creadoEn: string;
  id: string;
}

export function codificarCursor(cursor: Cursor): string {
  return Buffer.from(`${cursor.creadoEn}|${cursor.id}`, 'utf8').toString('base64url');
}

export function decodificarCursor(valor: unknown): Cursor | null {
  if (valor === undefined || valor === null || valor === '') return null;
  if (typeof valor !== 'string') {
    throw new ErrorValidacion('Cursor inválido.', [{ campo: 'cursor', mensaje: 'Cursor inválido.' }]);
  }
  const plano = Buffer.from(valor, 'base64url').toString('utf8');
  const separador = plano.lastIndexOf('|');
  const creadoEn = separador === -1 ? '' : plano.slice(0, separador);
  const id = separador === -1 ? '' : plano.slice(separador + 1);
  if (!creadoEn || !id || Number.isNaN(Date.parse(creadoEn))) {
    throw new ErrorValidacion('Cursor inválido.', [{ campo: 'cursor', mensaje: 'Cursor inválido.' }]);
  }
  return { creadoEn, id };
}

/**
 * Corta la página y calcula el cursor siguiente.
 *
 * Quien consulta pide `limite + 1` filas: si vuelven todas, es que hay más y
 * la de más se descarta. Así se sabe si hay página siguiente sin contar el
 * total, que en una tabla grande es caro.
 */
export function armarPagina<T extends { id: string; creado_en: Date | string }>(
  filas: T[],
  limite: number,
): { pagina: T[]; siguienteCursor: string | null } {
  const hayMas = filas.length > limite;
  const pagina = hayMas ? filas.slice(0, limite) : filas;
  const ultima = pagina[pagina.length - 1];
  if (!hayMas || !ultima) return { pagina, siguienteCursor: null };
  const creadoEn =
    ultima.creado_en instanceof Date ? ultima.creado_en.toISOString() : String(ultima.creado_en);
  return { pagina, siguienteCursor: codificarCursor({ creadoEn, id: ultima.id }) };
}

/**
 * Condición SQL del cursor para un orden `(creado_en DESC, id DESC)`.
 *
 * Se compara la pareja completa —no solo la fecha— porque dos filas creadas en
 * el mismo instante se perderían o repetirían al paginar.
 *
 * @param indiceBase número del último parámetro ya usado en la consulta.
 */
export function condicionCursor(
  cursor: Cursor | null,
  indiceBase: number,
  alias = '',
): { sql: string; parametros: unknown[] } {
  if (!cursor) return { sql: '', parametros: [] };
  const prefijo = alias ? `${alias}.` : '';
  return {
    sql: ` AND (${prefijo}creado_en, ${prefijo}id) < ($${indiceBase + 1}::timestamptz, $${indiceBase + 2}::uuid)`,
    parametros: [cursor.creadoEn, cursor.id],
  };
}
