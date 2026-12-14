import * as jpeg from 'jpeg-js';
import { imagenDeDocx, pareceTexto, textoCsv, textoDocx, textoXlsx, tipoDeZip } from './documentos';

/*
 * ─── Comprobantes en cualquier formato: la conversión, pura ────────────────────────────────────
 *
 * El equipo: el comprobante llega en cualquier formato y por cualquier vía de WhatsApp (foto o documento). El modelo
 * de visión (DeepSeek por la pasarela) solo acepta JPEG, PNG, GIF y WebP (api-docs.deepseek.com/guides/vision,
 * consultada: «Supported image formats: JPEG, PNG, GIF, and WebP»; el formato se detecta por el contenido;
 * las imágenes grandes se reducen a unos 1300×1300 antes de leerlas). Aquí, lo demás se lleva a JPEG o a texto:
 *  · HEIC/HEIF (iPhone): heic-decode 2.1.0 (libheif-js 1.23.5 en WebAssembly) → JPEG;
 *  · TIFF: utif2 4.1.0 (JS puro) → JPEG;
 *  · BMP: el decodificador de abajo (sin compresión o con máscaras de bits; RLE no) → JPEG;
 *  · PDF: unpdf 2.2.1 (PDF.js empaquetado, JS puro, sin el lienzo nativo): el texto de las primeras `PAGINAS_PDF_MAX`
 * páginas (antes solo la primera), hasta `TEXTO_DOCUMENTO_MAX` caracteres; si no tiene texto (un PDF
 *    escaneado), la imagen más grande de la primera página → JPEG.
 * : Word (DOCX), Excel (XLSX, la primera hoja) y CSV → su texto (`documentos.ts`: ZIP y XML con node:zlib, sin
 *    librerías); un Word sin texto, su imagen más grande (un comprobante pegado).
 * Todo JS puro o WebAssembly: nada que compilar en la imagen del agente (node:24-bookworm-slim). Este archivo corre dentro
 * del hilo de conversión (`convertir-hilo.ts`), con su plazo y su tope de memoria; nada de aquí toca disco ni red.
 */

/** Lo que se reconoce por los primeros bytes (no por lo que se declara). */
export const FORMATO_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const FORMATO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const FORMATO_CSV = 'text/csv';
/** los documentos que se leen como texto (el modelo recibe su texto, no una imagen). */
export type FormatoDocumento = 'application/pdf' | typeof FORMATO_DOCX | typeof FORMATO_XLSX | typeof FORMATO_CSV;
export type FormatoArchivo = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' | 'image/heic' | 'image/tiff' | 'image/bmp' | FormatoDocumento;

/** Lado mayor de la imagen que se manda al modelo (él la reduce a unos 1300×1300 de todas formas). */
export const LADO_MAX_POR_DEFECTO = 2_000;
/** Una imagen de más píxeles no se decodifica (una foto de 48 MP cabe; una bomba de descompresión, no). */
export const MAX_PIXELES = 50_000_000;
/** Calidad del JPEG que se manda al modelo. */
export const CALIDAD_JPEG = 85;
/** lo más que se lee del texto de un documento (PDF, Word, Excel o CSV). */
export const TEXTO_DOCUMENTO_MAX = 8_000;
/** El mismo tope, con el nombre de antes. */
export const TEXTO_PDF_MAX = TEXTO_DOCUMENTO_MAX;
/** las páginas de un PDF que se leen (antes, solo la primera). */
export const PAGINAS_PDF_MAX = 5;
/** Menos que esto (sin espacios) no es texto que se pueda leer: el PDF se trata como escaneado. */
export const TEXTO_PDF_MIN = 12;

const MARCAS_HEIF = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);

/**
 * El formato por los primeros bytes; `null` si no es uno de los que se leen. Pura.
 * un ZIP es Word o Excel según su índice; un CSV no tiene firma: vale si `pista` (el tipo declarado por Chatwoot
 * o la extensión) dice CSV y los bytes parecen texto.
 */
export function formatoDeArchivo(datos: Uint8Array, pista: string | null = null): FormatoArchivo | null {
  const b = (i: number) => datos[i] ?? -1;
  const ascii = (desde: number, hasta: number) => String.fromCharCode(...datos.subarray(desde, hasta));
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  if (b(0) === 0x89 && ascii(1, 4) === 'PNG' && b(4) === 0x0d && b(5) === 0x0a && b(6) === 0x1a && b(7) === 0x0a) return 'image/png';
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 8) === 'ftyp' && MARCAS_HEIF.has(ascii(8, 12).replace(/\0/g, ' ').trim())) return 'image/heic';
  if ((b(0) === 0x49 && b(1) === 0x49 && b(2) === 0x2a && b(3) === 0x00) || (b(0) === 0x4d && b(1) === 0x4d && b(2) === 0x00 && b(3) === 0x2a)) return 'image/tiff';
  if (ascii(0, 2) === 'BM' && datos.byteLength > 54) return 'image/bmp';
  // «%PDF-» al principio (algunos generadores dejan basura antes: se busca en los primeros 1.024 bytes, como PDF.js).
  if (ascii(0, Math.min(datos.byteLength, 1_024)).includes('%PDF-')) return 'application/pdf';
  const zip = tipoDeZip(datos);
  if (zip) return zip === 'docx' ? FORMATO_DOCX : FORMATO_XLSX;
  if (pista && esPistaCsv(pista) && pareceTexto(datos)) return FORMATO_CSV;
  return null;
}

/** ¿Dice el tipo declarado o la extensión que es un CSV? Pura. */
export function esPistaCsv(pista: string): boolean {
  const p = pista.split(';')[0]!.trim().toLowerCase();
  return p === 'text/csv' || p === 'application/csv' || p === 'text/comma-separated-values' || p === 'csv' || p === '.csv';
}

/** ¿Se lee como texto (PDF con texto, Word, Excel o CSV)? Pura. */
export function esDocumento(formato: FormatoArchivo | null): formato is FormatoDocumento {
  return formato === 'application/pdf' || formato === FORMATO_DOCX || formato === FORMATO_XLSX || formato === FORMATO_CSV;
}

/** Una imagen decodificada: RGBA, 4 bytes por píxel, por filas desde arriba. */
export interface Rgba {
  ancho: number;
  alto: number;
  datos: Uint8Array;
}

function revisarDimensiones(ancho: number, alto: number): void {
  if (!Number.isInteger(ancho) || !Number.isInteger(alto) || ancho < 1 || alto < 1) throw new Error('dimensiones inválidas');
  if (ancho * alto > MAX_PIXELES) throw new Error('imagen demasiado grande');
}

/**
 * BMP sin compresión (1, 4, 8, 16, 24 o 32 bits) o con máscaras de bits (16 y 32). RLE y JPEG/PNG incrustados: error
 * (el cliente lo reenvía como foto). Pura.
 */
export function decodificarBmp(datos: Uint8Array): Rgba {
  const v = new DataView(datos.buffer, datos.byteOffset, datos.byteLength);
  if (datos.byteLength < 54 || v.getUint16(0, true) !== 0x4d42) throw new Error('no es BMP');
  const inicioPixeles = v.getUint32(10, true);
  const tamCabecera = v.getUint32(14, true);
  if (tamCabecera < 40) throw new Error('BMP de cabecera antigua');
  const ancho = v.getInt32(18, true);
  const altoConSigno = v.getInt32(22, true);
  const bits = v.getUint16(28, true);
  const compresion = v.getUint32(30, true);
  const alto = Math.abs(altoConSigno);
  const deAbajo = altoConSigno > 0;
  revisarDimensiones(ancho, alto);
  if (compresion !== 0 && compresion !== 3) throw new Error('BMP comprimido');
  let mascaras: [number, number, number, number] | null = null;
  if (compresion === 3) {
    if (bits !== 16 && bits !== 32) throw new Error('máscaras sin 16 ni 32 bits');
    const desde = 54;
    mascaras = [v.getUint32(desde, true), v.getUint32(desde + 4, true), v.getUint32(desde + 8, true), tamCabecera >= 56 ? v.getUint32(54 + 12, true) : 0];
  } else if (bits === 16) {
    mascaras = [0x7c00, 0x03e0, 0x001f, 0];
  }
  let paleta: Uint8Array | null = null;
  if (bits <= 8) {
    const colores = v.getUint32(46, true) || 1 << bits;
    const desde = 14 + tamCabecera;
    paleta = new Uint8Array(colores * 3);
    for (let i = 0; i < colores; i++) {
      paleta[i * 3] = datos[desde + i * 4 + 2] ?? 0;
      paleta[i * 3 + 1] = datos[desde + i * 4 + 1] ?? 0;
      paleta[i * 3 + 2] = datos[desde + i * 4] ?? 0;
    }
  } else if (bits !== 16 && bits !== 24 && bits !== 32) {
    throw new Error('BMP de profundidad no soportada');
  }
  const fila = Math.floor((bits * ancho + 31) / 32) * 4;
  if (inicioPixeles + fila * alto > datos.byteLength) throw new Error('BMP truncado');
  const salida = new Uint8Array(ancho * alto * 4);
  const canal = (px: number, m: number) => {
    if (!m) return 255;
    const corrida = Math.clz32(0) - Math.clz32(m & -m) - 1;
    const valor = (px & m) >>> corrida;
    const max = m >>> corrida;
    return Math.round((valor * 255) / max);
  };
  for (let y = 0; y < alto; y++) {
    const origen = inicioPixeles + (deAbajo ? alto - 1 - y : y) * fila;
    for (let x = 0; x < ancho; x++) {
      const o = (y * ancho + x) * 4;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 255;
      if (paleta) {
        const bit = x * bits;
        const byte = datos[origen + (bit >> 3)] ?? 0;
        const indice = bits === 8 ? byte : (byte >> (8 - bits - (bit & 7))) & ((1 << bits) - 1);
        r = paleta[indice * 3] ?? 0;
        g = paleta[indice * 3 + 1] ?? 0;
        b = paleta[indice * 3 + 2] ?? 0;
      } else if (bits === 24 || (bits === 32 && !mascaras)) {
        const p = origen + x * (bits / 8);
        b = datos[p] ?? 0;
        g = datos[p + 1] ?? 0;
        r = datos[p + 2] ?? 0;
      } else if (mascaras) {
        const px = bits === 16 ? v.getUint16(origen + x * 2, true) : v.getUint32(origen + x * 4, true);
        r = canal(px, mascaras[0]);
        g = canal(px, mascaras[1]);
        b = canal(px, mascaras[2]);
        a = mascaras[3] ? canal(px, mascaras[3]) : 255;
      }
      salida[o] = r;
      salida[o + 1] = g;
      salida[o + 2] = b;
      salida[o + 3] = a;
    }
  }
  return { ancho, alto, datos: salida };
}

/** TIFF (la primera página) con utif2. */
export async function decodificarTiff(datos: Uint8Array): Promise<Rgba> {
  const modulo = (await import('utif2')) as unknown as { default?: typeof import('utif2') } & typeof import('utif2');
  const utif = modulo.default ?? modulo;
  const copia = datos.buffer.slice(datos.byteOffset, datos.byteOffset + datos.byteLength) as ArrayBuffer;
  const paginas = utif.decode(copia);
  const primera = paginas[0];
  if (!primera) throw new Error('TIFF sin páginas');
  const ancho = Number((primera['t256'] as number[] | undefined)?.[0]);
  const alto = Number((primera['t257'] as number[] | undefined)?.[0]);
  revisarDimensiones(ancho, alto);
  utif.decodeImage(copia, primera);
  revisarDimensiones(primera.width, primera.height);
  return { ancho: primera.width, alto: primera.height, datos: utif.toRGBA8(primera) };
}

/** HEIC/HEIF (la imagen principal) con heic-decode (libheif-js en WebAssembly). */
export async function decodificarHeic(datos: Uint8Array): Promise<Rgba> {
  const heic = await import('heic-decode');
  const decodificar = (heic as unknown as { default?: typeof heic }).default ?? heic;
  const imagenes = await decodificar.all({ buffer: datos });
  try {
    const primera = imagenes[0];
    if (!primera) throw new Error('HEIF sin imagen');
    revisarDimensiones(primera.width, primera.height);
    const r = await primera.decode();
    return { ancho: r.width, alto: r.height, datos: new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength) };
  } finally {
    imagenes.dispose();
  }
}

/** Lo que se saca de un PDF: el texto de sus primeras páginas o, si no tiene, la imagen más grande de la primera. */
export type LecturaPdf = { texto: string } | { imagen: Rgba };

/** El texto de un PDF, limpio: una sola línea por renglón, sin espacios de más, hasta `TEXTO_PDF_MAX`. Pura. */
export function textoLimpioPdf(texto: string): string {
  return texto
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[\t\f\v ]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, TEXTO_PDF_MAX)
    .trim();
}

/**
 * El PDF: el texto de las primeras `PAGINAS_PDF_MAX` páginas (cada una tras «— página N —» si hay más de una) o, sin texto,
 * la imagen más grande de la primera. Sin `eval` (isEvalSupported: false) ni scripts.
 */
export async function leerPdf(datos: Uint8Array): Promise<LecturaPdf> {
  const unpdf = await import('unpdf');
  const documento = await unpdf.getDocumentProxy(new Uint8Array(datos), { isEvalSupported: false, enableXfa: false, disableFontFace: true, useSystemFonts: false });
  try {
    if (documento.numPages < 1) throw new Error('PDF sin páginas');
    const { text } = await unpdf.extractText(documento, { mergePages: false });
    const paginas = text.slice(0, PAGINAS_PDF_MAX).map((t) => textoLimpioPdf(t ?? ''));
    const conTexto = paginas.filter((t) => t.replace(/\s/g, '').length > 0).length;
    const texto = textoLimpioPdf(paginas.map((t, i) => (conTexto > 1 && t ? `— página ${i + 1} —\n${t}` : t)).filter(Boolean).join('\n'));
    if (texto.replace(/\s/g, '').length >= TEXTO_PDF_MIN) return { texto };
    const imagenes = await unpdf.extractImages(documento, 1);
    let mayor: Rgba | null = null;
    for (const im of imagenes) {
      if (!im.width || !im.height || im.width * im.height > MAX_PIXELES) continue;
      const canales = im.channels ?? Math.round(im.data.byteLength / (im.width * im.height));
      if (canales !== 1 && canales !== 3 && canales !== 4) continue;
      if (mayor && mayor.ancho * mayor.alto >= im.width * im.height) continue;
      mayor = { ancho: im.width, alto: im.height, datos: aRgba(im.data, im.width * im.height, canales) };
    }
    if (!mayor) throw new Error('PDF sin texto ni imagen');
    return { imagen: mayor };
  } finally {
    // PDF.js libera el documento con `destroy` (o, en esta versión empaquetada, `cleanup`).
    await Promise.resolve(documento.destroy?.() ?? documento.cleanup?.()).catch(() => undefined);
  }
}

function aRgba(datos: Uint8Array | Uint8ClampedArray, pixeles: number, canales: number): Uint8Array {
  if (canales === 4) return new Uint8Array(datos.buffer, datos.byteOffset, pixeles * 4);
  const salida = new Uint8Array(pixeles * 4);
  for (let i = 0; i < pixeles; i++) {
    const r = datos[i * canales] ?? 0;
    salida[i * 4] = r;
    salida[i * 4 + 1] = canales === 3 ? (datos[i * 3 + 1] ?? 0) : r;
    salida[i * 4 + 2] = canales === 3 ? (datos[i * 3 + 2] ?? 0) : r;
    salida[i * 4 + 3] = 255;
  }
  return salida;
}

/** La imagen reducida (promedio por cajas) para que su lado mayor sea `ladoMax`; si ya cabe, la misma. Pura. */
export function reducir(imagen: Rgba, ladoMax: number): Rgba {
  const escala = Math.max(imagen.ancho, imagen.alto) / ladoMax;
  if (escala <= 1) return imagen;
  const ancho = Math.max(1, Math.round(imagen.ancho / escala));
  const alto = Math.max(1, Math.round(imagen.alto / escala));
  const salida = new Uint8Array(ancho * alto * 4);
  for (let y = 0; y < alto; y++) {
    const y0 = Math.floor((y * imagen.alto) / alto);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * imagen.alto) / alto));
    for (let x = 0; x < ancho; x++) {
      const x0 = Math.floor((x * imagen.ancho) / ancho);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * imagen.ancho) / ancho));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const o = (yy * imagen.ancho + xx) * 4;
          r += imagen.datos[o] ?? 0;
          g += imagen.datos[o + 1] ?? 0;
          b += imagen.datos[o + 2] ?? 0;
          a += imagen.datos[o + 3] ?? 0;
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const d = (y * ancho + x) * 4;
      salida[d] = Math.round(r / n);
      salida[d + 1] = Math.round(g / n);
      salida[d + 2] = Math.round(b / n);
      salida[d + 3] = Math.round(a / n);
    }
  }
  return { ancho, alto, datos: salida };
}

/** La imagen como JPEG (lo transparente, sobre blanco: un comprobante con fondo transparente se sigue leyendo). Pura. */
export function aJpeg(imagen: Rgba, calidad = CALIDAD_JPEG): Uint8Array {
  const datos = new Uint8Array(imagen.datos.byteLength);
  for (let i = 0; i < datos.byteLength; i += 4) {
    const a = (imagen.datos[i + 3] ?? 255) / 255;
    datos[i] = Math.round((imagen.datos[i] ?? 0) * a + 255 * (1 - a));
    datos[i + 1] = Math.round((imagen.datos[i + 1] ?? 0) * a + 255 * (1 - a));
    datos[i + 2] = Math.round((imagen.datos[i + 2] ?? 0) * a + 255 * (1 - a));
    datos[i + 3] = 255;
  }
  const r = jpeg.encode({ width: imagen.ancho, height: imagen.alto, data: datos }, calidad);
  // Copia propia (el Buffer de jpeg-js puede ser parte del grupo compartido de Node): se transfiere al hilo principal.
  return new Uint8Array(r.data);
}

/** Lo que devuelve la conversión de un formato que el modelo no acepta (`formato`: la imagen de un Word va tal cual). */
export type Conversion = { tipo: 'imagen'; datos: Uint8Array; ancho: number; alto: number; formato?: 'image/jpeg' | 'image/png' } | { tipo: 'texto'; texto: string };

/** El texto de un documento de oficina, limpio y con tope; menos de `TEXTO_PDF_MIN` letras: `null`. Pura. */
function textoDeDocumento(t: string): string | null {
  const limpio = textoLimpioPdf(t);
  return limpio.replace(/\s/g, '').length >= TEXTO_PDF_MIN ? limpio : null;
}

/** Tope de la imagen que se saca de un Word (la misma que se manda al modelo, como mucho). */
const IMAGEN_DOCX_MAX = 8 * 1024 * 1024;

/** Convierte HEIC, TIFF, BMP o PDF a JPEG (o a texto, un PDF con texto). Lanza si no se puede. */
export async function convertirArchivo(formato: FormatoArchivo, datos: Uint8Array, ladoMax = LADO_MAX_POR_DEFECTO): Promise<Conversion> {
  let imagen: Rgba;
  if (formato === 'image/heic') imagen = await decodificarHeic(datos);
  else if (formato === 'image/tiff') imagen = await decodificarTiff(datos);
  else if (formato === 'image/bmp') imagen = decodificarBmp(datos);
  else if (formato === 'application/pdf') {
    const pdf = await leerPdf(datos);
    if ('texto' in pdf) return { tipo: 'texto', texto: pdf.texto };
    imagen = pdf.imagen;
  } else if (formato === FORMATO_DOCX) {
    const texto = textoDeDocumento(textoDocx(datos));
    if (texto) return { tipo: 'texto', texto };
    // Un Word sin texto: el comprobante pegado como imagen (JPEG o PNG, que el modelo lee tal cual).
    const pegada = imagenDeDocx(datos, IMAGEN_DOCX_MAX);
    const formatoPegada = pegada ? formatoDeArchivo(pegada) : null;
    if (pegada && (formatoPegada === 'image/jpeg' || formatoPegada === 'image/png')) return { tipo: 'imagen', datos: new Uint8Array(pegada), ancho: 0, alto: 0, formato: formatoPegada };
    throw new Error('Word sin texto ni imagen');
  } else if (formato === FORMATO_XLSX || formato === FORMATO_CSV) {
    const texto = textoDeDocumento(formato === FORMATO_XLSX ? textoXlsx(datos) : textoCsv(datos));
    if (texto) return { tipo: 'texto', texto };
    throw new Error('hoja sin texto');
  } else throw new Error(`formato sin conversión: ${formato}`);
  const reducida = reducir(imagen, ladoMax);
  return { tipo: 'imagen', datos: aJpeg(reducida), ancho: reducida.ancho, alto: reducida.alto };
}
