import { diaEnZona, desfaseZonaMs } from '../../nucleo/zona';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import {
  DIAS_POR_VENCER,
  LARGO_CONSULTA_DOCUMENTAL,
  TIPO_ARCHIVO_DOCX,
  type EstadoDocumento,
  type EstadoVencimiento,
  type SemaforoVencimiento,
  type TipoArchivoDocumento,
} from '../../comun/contratos';

/**
 * Reglas puras del módulo documental (P7): fechas del negocio, vigencia de un
 * documento, semáforo de un vencimiento, tipo real de un archivo y limpieza de
 * la consulta en lenguaje natural. Sin base ni red: se prueban solas.
 */

export const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DIA_MS = 24 * 60 * 60 * 1000;

/** AAAA-MM-DD del instante en la zona del negocio. */
export function diaBogota(instante: Date): string {
  return diaEnZona(instante);
}

/** Hora (0–23) del instante en la zona del negocio. */
export function horaBogota(instante: Date): number {
  return new Date(instante.getTime() + desfaseZonaMs(instante)).getUTCHours();
}

/** ¿Es una fecha de calendario real con forma AAAA-MM-DD? (rechaza). */
export function esFecha(valor: unknown): valor is string {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return false;
  const fecha = new Date(`${valor}T00:00:00Z`);
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 10) === valor;
}

/** Días de calendario de `desde` a `hasta` (positivo si `hasta` es posterior). */
export function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / DIA_MS);
}

/**
 * Vigencia de un documento: incompleto si su categoría exige
 * vencimiento y no lo tiene; vencido si la fecha ya pasó (vence el mismo día:
 * sigue vigente ese día); por vencer si faltan {@link DIAS_POR_VENCER} días o
 * menos; vigente en lo demás, también si no tiene vencimiento y no lo exige.
 */
export function estadoDocumento(
  documento: { fechaVencimiento: string | null; exigeVencimiento: boolean },
  hoy: string,
): EstadoDocumento {
  if (documento.fechaVencimiento === null) return documento.exigeVencimiento ? 'incompleto' : 'vigente';
  const faltan = diasEntre(hoy, documento.fechaVencimiento);
  if (faltan < 0) return 'vencido';
  if (faltan <= DIAS_POR_VENCER) return 'por_vencer';
  return 'vigente';
}

/**
 * Semáforo del tablero: resuelto; vencido si pasó la fecha; rojo
 * con 15 días o menos o con un aviso sin atender; amarillo con 30 o menos;
 * verde en lo demás.
 */
export function semaforoVencimiento(
  vencimiento: { diasRestantes: number; estado: EstadoVencimiento; sinAtender: boolean },
): SemaforoVencimiento {
  if (vencimiento.estado === 'resuelto') return 'resuelto';
  if (vencimiento.diasRestantes < 0) return 'vencido';
  if (vencimiento.diasRestantes <= 15 || vencimiento.sinAtender) return 'rojo';
  if (vencimiento.diasRestantes <= DIAS_POR_VENCER) return 'amarillo';
  return 'verde';
}

/** ¿Aparece este texto ASCII entre los bytes? (los nombres de las entradas de un ZIP van sin comprimir). */
function contieneAscii(bytes: Uint8Array, texto: string): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(Buffer.from(texto, 'latin1'));
}

/**
 * ¿Es un Word (.docx)? Un ZIP (`PK\x03\x04`) con `[Content_Types].xml` y `word/document.xml`. Un Word con macros
 * (`vbaProject.bin`, los .docm) no entra aunque lo renombren a .docx.
 */
export function esDocx(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) return false;
  return contieneAscii(bytes, '[Content_Types].xml') && contieneAscii(bytes, 'word/document.xml') && !contieneAscii(bytes, 'vbaProject.bin');
}

/**
 * Tipo real del archivo por sus primeros bytes. Se compara con lo que declara
 * el navegador: un ejecutable con extensión .pdf no entra. `text/plain` exige
 * UTF-8 válido y sin bytes de control (salvo tabulador y saltos de línea).
 */
export function tipoArchivoReal(bytes: Uint8Array): TipoArchivoDocumento | null {
  if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return 'application/pdf';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (esDocx(bytes)) return TIPO_ARCHIVO_DOCX;
  if (bytes.length === 0) return null;
  try {
    const texto = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(texto)) return null;
    return 'text/plain';
  } catch {
    return null;
  }
}

/** Largo máximo del texto guardado de un archivo (el CHECK de `documental_documentos.texto` en la 043). */
export const LARGO_MAXIMO_TEXTO = 200_000;

/**
 * El texto leído de un archivo, listo para guardar: sin guiones de corte invisibles, sin el carácter nulo (PostgreSQL
 * no lo admite en `text`) ni otros de control, con los espacios seguidos de una línea en uno solo, sin más de una línea en blanco seguida y recortado a
 * {@link LARGO_MAXIMO_TEXTO}.
 */
export function limpiarTextoLeido(texto: string): string {
  return texto
    .replace(/\r\n?/g, '\n')
    .replace(/\u00ad/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, LARGO_MAXIMO_TEXTO);
}

/** Letras mínimas por página para dar por legible un PDF; menos es un escaneo con, a lo sumo, un sello o un pie. */
export const LETRAS_MINIMAS_POR_PAGINA = 20;

/**
 * ¿El PDF no trae texto legible? Cierto si tiene menos de {@link LETRAS_MINIMAS_POR_PAGINA} letras por página leída
 * (al menos esas en total): es un escaneo o una imagen y, sin OCR, de él solo se buscan los metadatos.
 */
export function sinTextoLegible(texto: string, paginasLeidas: number): boolean {
  const letras = texto.match(/\p{L}/gu)?.length ?? 0;
  return letras < LETRAS_MINIMAS_POR_PAGINA * Math.max(1, paginasLeidas);
}

/** Minúsculas y sin tildes, como `documental_normalizar` de la 043. */
export function normalizar(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * Palabras que la gente pone alrededor de lo que busca («búsqueme la cámara de
 * comercio», «regáleme el consentimiento»). Ya normalizadas. Los artículos y
 * preposiciones también los quita el diccionario `spanish`, pero se quitan aquí
 * para que no cuenten en el parecido del título.
 */
export const PALABRAS_DE_RELLENO: ReadonlySet<string> = new Set([
  'busqueme', 'buscame', 'busque', 'busca', 'buscar', 'busco', 'buscando', 'busquen', 'buscarme',
  'encuentre', 'encuentreme', 'encuentrame', 'encontrar', 'regalame', 'regaleme', 'dame', 'deme', 'denme',
  'pasame', 'paseme', 'mandame', 'mandeme', 'envieme', 'enviame', 'muestreme', 'muestrame', 'traeme', 'traigame',
  'necesito', 'necesitamos', 'quiero', 'quisiera', 'podria', 'puede', 'puedes', 'favor', 'porfa', 'porfavor', 'por',
  'me', 'nos', 'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'a', 'en', 'y', 'o', 'que', 'con', 'para',
  'documento', 'documentos', 'archivo', 'archivos', 'doc', 'docs', 'favorcito', 'hola', 'gracias',
]);

/**
 * Lo que se busca de una consulta en lenguaje natural: normalizada, sin
 * puntuación ni palabras de relleno, como mucho {@link LARGO_CONSULTA_DOCUMENTAL}
 * caracteres. Vacía si solo había relleno.
 */
export function terminosDeConsulta(consulta: string): string {
  const palabras = normalizar(consulta.slice(0, LARGO_CONSULTA_DOCUMENTAL))
    .replace(/[^a-z0-9ñ\s]/g, ' ')
    .split(/\s+/)
    .filter(palabra => palabra.length >= 2 && !PALABRAS_DE_RELLENO.has(palabra));
  return palabras.join(' ');
}

/**
 * Una celda de CSV segura para una hoja de cálculo: entre comillas y, si empieza
 * por `=`, `+`, `-`, `@`, tabulador o retorno, con un apóstrofo delante para que
 * no se ejecute como fórmula.
 */
export function celdaCsv(valor: unknown): string {
  let texto = valor === null || valor === undefined ? '' : String(valor);
  if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`;
  return `"${texto.replace(/"/g, '""')}"`;
}

/** Bytes que el cifrado añade a cada archivo: 12 de IV y 16 de etiqueta GCM. */
export const SOBRECARGA_CIFRADO = 28;

/**
 * Cifra el archivo antes de guardarlo: AES-256-GCM
 * con la clave del CRM (`CIFRADO_CLAVE`, la misma de los datos de clientes) y el
 * id del documento como dato asociado, para que un archivo no se pueda pasar a
 * otro documento sin que falle al abrirlo. Formato: IV (12) | etiqueta (16) | datos.
 */
export function cifrarArchivo(clave: Buffer, documentoId: string, datos: Buffer): Buffer {
  const iv = randomBytes(12);
  const cifrador = createCipheriv('aes-256-gcm', clave, iv);
  cifrador.setAAD(Buffer.from(documentoId, 'utf8'));
  const cifrado = Buffer.concat([cifrador.update(datos), cifrador.final()]);
  return Buffer.concat([iv, cifrador.getAuthTag(), cifrado]);
}

export function descifrarArchivo(clave: Buffer, documentoId: string, sobre: Buffer): Buffer {
  if (sobre.length < SOBRECARGA_CIFRADO) throw new Error('archivo_cifrado_invalido');
  const descifrador = createDecipheriv('aes-256-gcm', clave, sobre.subarray(0, 12));
  descifrador.setAAD(Buffer.from(documentoId, 'utf8'));
  descifrador.setAuthTag(sobre.subarray(12, SOBRECARGA_CIFRADO));
  return Buffer.concat([descifrador.update(sobre.subarray(SOBRECARGA_CIFRADO)), descifrador.final()]);
}
