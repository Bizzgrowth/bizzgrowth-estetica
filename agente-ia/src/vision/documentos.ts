import { inflateRawSync } from 'node:zlib';

/*
 * ─── Documentos de oficina: Word (DOCX), Excel (XLSX) y CSV ───────────────────────────────────────────────
 *
 * Un comprobante o una relación de pagos llega también como documento de Word, hoja de Excel o CSV. Aquí se saca su texto
 * para el modelo (la misma instrucción y el mismo JSON que un PDF con texto). Sin librerías: DOCX y XLSX son un ZIP con
 * XML dentro, y el ZIP se lee con `node:zlib` (incluido en Node; nada que compilar en node:24-bookworm-slim). Corre en el
 * hilo de conversión (`convertir-hilo.ts`), con su plazo y su tope de memoria. Nada toca disco ni red.
 *
 * Defensas: solo se descomprimen las entradas que hacen falta, cada una con tope (`ENTRADA_MAX_BYTES`, también contra una
 * bomba de descompresión: `maxOutputLength`), como mucho `ENTRADAS_MAX` entradas en el índice, sin ZIP64 ni cifrado.
 */

/** Lo más que se descomprime de una entrada del ZIP (el XML de un documento o de una hoja, o una imagen). */
export const ENTRADA_MAX_BYTES = 20 * 1024 * 1024;
/** Entradas como mucho en el índice del ZIP (un DOCX o un XLSX normal trae decenas). */
export const ENTRADAS_MAX = 5_000;
/** Filas que se leen de una hoja (la primera) o de un CSV. */
export const FILAS_MAX = 300;

export interface EntradaZip {
  nombre: string;
  metodo: number;
  comprimido: number;
  tamano: number;
  desdeCabecera: number;
  cifrada: boolean;
}

/** El índice (directorio central) de un ZIP, o `null` si no lo es o no se puede leer. Pura. */
export function indiceZip(datos: Uint8Array): EntradaZip[] | null {
  if (datos.byteLength < 22) return null;
  const v = new DataView(datos.buffer, datos.byteOffset, datos.byteLength);
  // El fin del directorio central: firma 0x06054b50, en los últimos 22 + 65.535 bytes (el comentario).
  let fin = -1;
  for (let i = datos.byteLength - 22; i >= Math.max(0, datos.byteLength - 22 - 0xffff); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      fin = i;
      break;
    }
  }
  if (fin < 0) return null;
  const total = v.getUint16(fin + 10, true);
  const desde = v.getUint32(fin + 16, true);
  if (total === 0xffff || desde === 0xffffffff || total > ENTRADAS_MAX || desde >= datos.byteLength) return null;
  const entradas: EntradaZip[] = [];
  let p = desde;
  for (let n = 0; n < total; n++) {
    if (p + 46 > datos.byteLength || v.getUint32(p, true) !== 0x02014b50) return null;
    const bits = v.getUint16(p + 8, true);
    const metodo = v.getUint16(p + 10, true);
    const comprimido = v.getUint32(p + 20, true);
    const tamano = v.getUint32(p + 24, true);
    const largoNombre = v.getUint16(p + 28, true);
    const largoExtra = v.getUint16(p + 30, true);
    const largoComentario = v.getUint16(p + 32, true);
    const desdeCabecera = v.getUint32(p + 42, true);
    if (p + 46 + largoNombre > datos.byteLength) return null;
    const nombre = new TextDecoder('utf-8').decode(datos.subarray(p + 46, p + 46 + largoNombre));
    entradas.push({ nombre, metodo, comprimido, tamano, desdeCabecera, cifrada: (bits & 1) === 1 });
    p += 46 + largoNombre + largoExtra + largoComentario;
  }
  return entradas;
}

/** Los bytes de una entrada (guardada o con deflate), con tope. Lanza si no se puede. Pura. */
export function leerEntradaZip(datos: Uint8Array, e: EntradaZip, tope = ENTRADA_MAX_BYTES): Uint8Array {
  if (e.cifrada) throw new Error('entrada cifrada');
  if (e.tamano > tope) throw new Error('entrada demasiado grande');
  const v = new DataView(datos.buffer, datos.byteOffset, datos.byteLength);
  const h = e.desdeCabecera;
  if (h + 30 > datos.byteLength || v.getUint32(h, true) !== 0x04034b50) throw new Error('cabecera local inválida');
  const inicio = h + 30 + v.getUint16(h + 26, true) + v.getUint16(h + 28, true);
  const fin = inicio + e.comprimido;
  if (fin > datos.byteLength) throw new Error('entrada truncada');
  const crudo = datos.subarray(inicio, fin);
  if (e.metodo === 0) return crudo;
  if (e.metodo !== 8) throw new Error('compresión no soportada');
  return new Uint8Array(inflateRawSync(crudo, { maxOutputLength: tope }));
}

/** ¿Qué documento de oficina es este ZIP? Por las entradas de su índice. Pura. */
export function tipoDeZip(datos: Uint8Array): 'docx' | 'xlsx' | null {
  if (datos[0] !== 0x50 || datos[1] !== 0x4b || datos[2] !== 0x03 || datos[3] !== 0x04) return null;
  const nombres = new Set((indiceZip(datos) ?? []).map((e) => e.nombre));
  if (nombres.has('word/document.xml')) return 'docx';
  if (nombres.has('xl/workbook.xml')) return 'xlsx';
  return null;
}

function texto(datos: Uint8Array): string {
  return new TextDecoder('utf-8').decode(datos);
}

function entrada(datos: Uint8Array, indice: readonly EntradaZip[], nombre: string): string | null {
  const e = indice.find((x) => x.nombre === nombre);
  return e ? texto(leerEntradaZip(datos, e)) : null;
}

/** Las entidades de XML (las cinco con nombre y las numéricas). Pura. */
export function desdeXml(t: string): string {
  return t.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(lt|gt|amp|quot|apos));/gi, (todo, dec: string | undefined, hex: string | undefined, nombre: string | undefined) => {
    if (nombre) return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[nombre.toLowerCase() as 'lt'] ?? todo;
    const n = dec ? Number(dec) : Number.parseInt(hex ?? '', 16);
    return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : todo;
  });
}

/** El texto del cuerpo de un DOCX (`word/document.xml`): un renglón por párrafo, tabuladores y saltos. Pura salvo lanzar. */
export function textoDocx(datos: Uint8Array): string {
  const indice = indiceZip(datos);
  if (!indice) throw new Error('DOCX ilegible');
  const xml = entrada(datos, indice, 'word/document.xml');
  if (xml === null) throw new Error('DOCX sin documento');
  let salida = '';
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)\b[^>]*\/>|<\/w:p>/g)) {
    if (m[1] !== undefined) salida += desdeXml(m[1]);
    else if (m[0].startsWith('<w:tab')) salida += '\t';
    else salida += '\n';
  }
  return salida;
}

/** La imagen más grande (JPEG o PNG) que trae un DOCX (`word/media/`): un comprobante pegado en Word. `null` si no hay. */
export function imagenDeDocx(datos: Uint8Array, tope: number): Uint8Array | null {
  const indice = indiceZip(datos) ?? [];
  const candidatas = indice.filter((e) => /^word\/media\/[^/]+\.(?:jpe?g|png)$/i.test(e.nombre) && e.tamano > 0 && e.tamano <= tope).sort((a, b) => b.tamano - a.tamano);
  const mayor = candidatas[0];
  return mayor ? leerEntradaZip(datos, mayor, tope) : null;
}

/** El índice de una columna desde su referencia («A1» → 0, «AB12» → 27). Pura. */
function columna(ref: string): number {
  const letras = /^([A-Z]{1,3})/i.exec(ref)?.[1]?.toUpperCase() ?? '';
  let n = 0;
  for (const l of letras) n = n * 26 + (l.charCodeAt(0) - 64);
  return n - 1;
}

/** El texto de los `<t>` de un fragmento de XML de Excel (cadena compartida o en línea). Pura. */
function textosT(xml: string): string {
  return [...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => desdeXml(m[1] ?? '')).join('');
}

/**
 * La primera hoja de un XLSX como texto: una fila por renglón, las celdas separadas por « | » (las vacías del medio
 * quedan vacías, para que se lea en qué columna va cada valor). Hasta `FILAS_MAX` filas. Pura salvo lanzar.
 */
export function textoXlsx(datos: Uint8Array): string {
  const indice = indiceZip(datos);
  if (!indice) throw new Error('XLSX ilegible');
  const libro = entrada(datos, indice, 'xl/workbook.xml');
  if (libro === null) throw new Error('XLSX sin libro');
  const id = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(libro)?.[1];
  const rels = entrada(datos, indice, 'xl/_rels/workbook.xml.rels') ?? '';
  let destino: string | null = null;
  for (const r of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = r[1] ?? '';
    if (id && new RegExp(`\\bId="${id.replace(/[^\w-]/g, '')}"`).test(attrs)) destino = /\bTarget="([^"]+)"/.exec(attrs)?.[1] ?? null;
  }
  const ruta = destino ? (destino.startsWith('/') ? destino.slice(1) : `xl/${destino.replace(/^\.\//, '')}`) : 'xl/worksheets/sheet1.xml';
  const hoja = entrada(datos, indice, ruta) ?? entrada(datos, indice, 'xl/worksheets/sheet1.xml');
  if (hoja === null) throw new Error('XLSX sin hoja');
  const compartidas = [...(entrada(datos, indice, 'xl/sharedStrings.xml') ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textosT(m[1] ?? ''));
  const filas: string[] = [];
  for (const f of hoja.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (filas.length >= FILAS_MAX) break;
    const celdas: string[] = [];
    for (const c of (f[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1] ?? '';
      const cuerpo = c[2] ?? '';
      const tipo = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? 'n';
      const v = /<v>([^<]*)<\/v>/.exec(cuerpo)?.[1];
      let valor = '';
      if (tipo === 's') valor = compartidas[Number(v)] ?? '';
      else if (tipo === 'inlineStr') valor = textosT(cuerpo);
      else if (tipo === 'b') valor = v === '1' ? 'VERDADERO' : v === '0' ? 'FALSO' : '';
      else valor = desdeXml(v ?? '');
      const ref = /\br="([A-Z]{1,3}\d+)"/i.exec(attrs)?.[1];
      const col = ref ? columna(ref) : celdas.length;
      if (col < 0 || col > 200) continue;
      while (celdas.length < col) celdas.push('');
      celdas[col] = valor.replace(/\s+/g, ' ').trim();
    }
    while (celdas.length && !celdas[celdas.length - 1]) celdas.pop();
    if (celdas.length) filas.push(celdas.join(' | '));
  }
  return filas.join('\n');
}

/** ¿Parece texto (sin bytes nulos en el principio)? Para un CSV, que no tiene firma. Pura. */
export function pareceTexto(datos: Uint8Array): boolean {
  const muestra = datos.subarray(0, 4_096);
  return muestra.byteLength > 0 && !muestra.includes(0);
}

/** El texto de un CSV: UTF-8 (o, si no lo es, Windows-1252, el de Excel en español), sin BOM, hasta `FILAS_MAX` filas. Pura. */
export function textoCsv(datos: Uint8Array): string {
  let t: string;
  try {
    t = new TextDecoder('utf-8', { fatal: true }).decode(datos);
  } catch {
    t = new TextDecoder('windows-1252').decode(datos);
  }
  return t.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').slice(0, FILAS_MAX).join('\n');
}
