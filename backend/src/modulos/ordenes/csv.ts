/**
 * CSV para abrir en Excel en el computador del negocio.
 *
 * Mismas reglas que la exportación general (`ajustes/casos-exportacion.ts`):
 * comillas siempre, BOM al inicio para que Excel reconozca UTF-8 y fórmulas
 * neutralizadas con un apóstrofo, porque descripciones y nombres los escribe
 * cualquiera desde el panel. Además:
 *
 * - Se mira el texto **sin los espacios ni saltos del principio**: Excel y
 *   LibreOffice ignoran los blancos iniciales, así que « =1+1» también se
 *   evalúa.
 * - Se neutralizan `|` (DDE) y las variantes de ancho completo (＝＋－＠).
 * - Los números no se tocan: un valor negativo sigue siendo un número.
 *
 * @param separador `,` o `;` (Excel con configuración regional de Colombia
 *   suele esperar `;` [VERIFICAR]).
 */
const INICIO_DE_FORMULA = /^[=+\-@\t\r|＝＋－＠]/u;

export function aCsv(cabecera: string[], filas: (string | number | null)[][], separador: ',' | ';' = ','): string {
  const escapar = (valor: string | number | null): string => {
    let texto = String(valor ?? '');
    if (typeof valor !== 'number' && INICIO_DE_FORMULA.test(texto.trimStart())) texto = `'${texto}`;
    return `"${texto.replace(/"/gu, '""')}"`;
  };
  const lineas = [cabecera.map(escapar).join(separador), ...filas.map(fila => fila.map(escapar).join(separador))];
  const bom = String.fromCharCode(0xfeff);
  return bom + lineas.join('\r\n');
}
