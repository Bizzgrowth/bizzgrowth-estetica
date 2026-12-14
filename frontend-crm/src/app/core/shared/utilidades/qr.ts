import qrcode from 'qrcode-generator';

/**
 * Código QR como SVG, para el `otpauth://` de la activación del segundo factor.
 *
 * Se apoya en `qrcode-generator` (MIT, sin dependencias transitivas) en lugar
 * de un codificador propio: generar un QR correcto exige las tablas completas
 * de la norma ISO 18004 —bloques de tamaños distintos por versión, ocho
 * máscaras y su puntuación—, y un QR con un solo bit mal puesto no lo lee
 * ningún teléfono. La librería está probada; mantener eso aquí no aportaría
 * nada y sería una fuente de fallos silenciosos.
 *
 * Se genera SVG (no canvas ni PNG) para que el código se vea nítido a
 * cualquier tamaño y no haya que cargar imágenes.
 */

/**
 * @param texto Contenido a codificar.
 * @param borde Zona de silencio en módulos; la norma pide 4 como mínimo.
 */
export function qrComoSvg(texto: string, borde = 4): string {
  // Tipo 0 = el generador elige la versión más pequeña que quepa.
  // 'M' = corrección de errores media (~15 %), lo habitual para otpauth.
  const codigo = qrcode(0, 'M');
  codigo.addData(texto);
  codigo.make();

  const modulos = codigo.getModuleCount();
  const lado = modulos + borde * 2;

  const trazos: string[] = [];
  for (let fila = 0; fila < modulos; fila += 1) {
    for (let columna = 0; columna < modulos; columna += 1) {
      if (codigo.isDark(fila, columna)) {
        trazos.push(`M${columna + borde} ${fila + borde}h1v1h-1z`);
      }
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${lado} ${lado}"`,
    ` shape-rendering="crispEdges" role="img" aria-label="Código QR de activación">`,
    `<rect width="${lado}" height="${lado}" fill="#ffffff"/>`,
    `<path d="${trazos.join('')}" fill="#000000"/>`,
    `</svg>`,
  ].join('');
}
