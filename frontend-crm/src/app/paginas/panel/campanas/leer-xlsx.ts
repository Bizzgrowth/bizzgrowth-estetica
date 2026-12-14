/**
 * Lee la primera hoja de un Excel (.xlsx) en el navegador, sin librerías
 * (el negocio sube sus listas en Excel o en CSV).
 *
 * Un .xlsx es un ZIP con XML dentro. Se lee el directorio central del ZIP, se
 * descomprime cada parte con `DecompressionStream('deflate-raw')` (o se toma
 * tal cual si va sin comprimir), y se leen `xl/sharedStrings.xml` y la primera
 * hoja (según `xl/workbook.xml`) con `DOMParser`. El resultado es el mismo
 * texto que llegaría de un CSV («;» como separador, comillas de Excel): el
 * servidor lo lee igual venga de donde venga (`campanas-lista.ts`), así la
 * regla de qué es un número válido vive en un solo sitio.
 *
 * Números guardados como número: `3001234567` y `3.001234567E9` dan
 * «3001234567». Uno que en el archivo ya perdió cifras (`3.00123E+09`, lo que
 * queda al abrir un CSV en Excel y volver a guardarlo) se deja tal cual y el
 * servidor lo rechaza: nunca se adivina un número que podría ser de otra
 * persona.
 */

const FIRMA_FIN_DIRECTORIO = 0x06054b50;
const FIRMA_DIRECTORIO = 0x02014b50;
const FIRMA_LOCAL = 0x04034b50;

/** Error de lectura con un texto para la pantalla (sin datos del archivo). */
export class ErrorArchivoLista extends Error {}

interface EntradaZip {
  nombre: string;
  metodo: number;
  tamanoComprimido: number;
  desplazamientoLocal: number;
}

function entradasZip(bytes: Uint8Array): EntradaZip[] {
  const vista = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // El fin del directorio central está al final (con hasta 64 KB de comentario).
  let fin = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i -= 1) {
    if (vista.getUint32(i, true) === FIRMA_FIN_DIRECTORIO) {
      fin = i;
      break;
    }
  }
  if (fin < 0) throw new ErrorArchivoLista('El archivo no es un Excel (.xlsx) válido.');
  const total = vista.getUint16(fin + 10, true);
  let posicion = vista.getUint32(fin + 16, true);
  const decodificador = new TextDecoder('utf-8');
  const entradas: EntradaZip[] = [];
  for (let n = 0; n < total; n += 1) {
    if (posicion + 46 > bytes.length || vista.getUint32(posicion, true) !== FIRMA_DIRECTORIO) {
      throw new ErrorArchivoLista('El archivo no es un Excel (.xlsx) válido.');
    }
    const metodo = vista.getUint16(posicion + 10, true);
    const tamanoComprimido = vista.getUint32(posicion + 20, true);
    const largoNombre = vista.getUint16(posicion + 28, true);
    const largoExtra = vista.getUint16(posicion + 30, true);
    const largoComentario = vista.getUint16(posicion + 32, true);
    const desplazamientoLocal = vista.getUint32(posicion + 42, true);
    const nombre = decodificador.decode(bytes.subarray(posicion + 46, posicion + 46 + largoNombre));
    entradas.push({ nombre, metodo, tamanoComprimido, desplazamientoLocal });
    posicion += 46 + largoNombre + largoExtra + largoComentario;
  }
  return entradas;
}

async function contenidoDe(bytes: Uint8Array, entrada: EntradaZip): Promise<string> {
  const vista = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const local = entrada.desplazamientoLocal;
  if (vista.getUint32(local, true) !== FIRMA_LOCAL) throw new ErrorArchivoLista('El archivo no es un Excel (.xlsx) válido.');
  const inicio = local + 30 + vista.getUint16(local + 26, true) + vista.getUint16(local + 28, true);
  const datos = bytes.slice(inicio, inicio + entrada.tamanoComprimido);
  if (entrada.metodo === 0) return new TextDecoder('utf-8').decode(datos);
  if (entrada.metodo !== 8) throw new ErrorArchivoLista('Este Excel usa una compresión que no se puede leer: guárdalo otra vez como .xlsx o como CSV.');
  const flujo = new Blob([datos]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new TextDecoder('utf-8').decode(await new Response(flujo).arrayBuffer());
}

function xml(texto: string): Document {
  const documento = new DOMParser().parseFromString(texto, 'application/xml');
  if (documento.getElementsByTagName('parsererror').length > 0) throw new ErrorArchivoLista('El archivo no es un Excel (.xlsx) válido.');
  return documento;
}

/** Los hijos con ese nombre local (los XML de Excel llevan espacios de nombres). */
function hijos(nodo: Element | Document, nombre: string): Element[] {
  return Array.from(nodo.getElementsByTagNameNS('*', nombre));
}

/** El texto de una cadena compartida o en línea: todos sus `<t>`, sin la fonética (`<rPh>`). */
function textoDe(si: Element): string {
  return hijos(si, 't')
    .filter(t => t.parentElement?.localName !== 'rPh')
    .map(t => t.textContent ?? '')
    .join('');
}

/** «AB12» → 27 (columna base 0). */
function columnaDe(referencia: string): number {
  const letras = /^[A-Z]+/i.exec(referencia)?.[0]?.toUpperCase() ?? '';
  let n = 0;
  for (const letra of letras) n = n * 26 + (letra.charCodeAt(0) - 64);
  return n - 1;
}

/**
 * Un número guardado como número, como texto: entero sin notación científica
 * si se puede sin inventar cifras; si no, tal cual (el servidor lo rechaza).
 */
export function textoDeNumero(valor: string): string {
  const limpio = valor.trim();
  const numero = Number(limpio);
  if (!Number.isFinite(numero) || !Number.isInteger(numero) || Math.abs(numero) >= 1e15) return limpio;
  const cientifica = /^([+-]?)(\d*)\.?(\d*)[eE]([+-]?\d+)$/.exec(limpio);
  if (cientifica) {
    const significativas = `${cientifica[2]}${cientifica[3]}`.replace(/^0+/, '').length;
    const cifras = String(Math.abs(numero)).length;
    if (significativas < cifras) return limpio;
  }
  return String(numero);
}

/** Celda de CSV con comillas de Excel si hace falta. */
function celdaCsv(valor: string): string {
  return /[;"\r\n]/.test(valor) ? `"${valor.replace(/"/g, '""')}"` : valor;
}

/** Las filas de la primera hoja (celdas vacías como ''). */
export async function filasDeXlsx(contenido: ArrayBuffer): Promise<string[][]> {
  const bytes = new Uint8Array(contenido);
  const entradas = entradasZip(bytes);
  const porNombre = new Map(entradas.map(e => [e.nombre.replace(/^\/+/, ''), e]));
  const leer = async (nombre: string) => {
    const entrada = porNombre.get(nombre);
    return entrada ? contenidoDe(bytes, entrada) : null;
  };

  // La primera hoja del libro, por su relación; si no se encuentra, sheet1.
  let rutaHoja = 'xl/worksheets/sheet1.xml';
  const libro = await leer('xl/workbook.xml');
  const relaciones = await leer('xl/_rels/workbook.xml.rels');
  if (libro && relaciones) {
    const primera = hijos(xml(libro), 'sheet')[0];
    const id = primera?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? primera?.getAttribute('r:id');
    const relacion = hijos(xml(relaciones), 'Relationship').find(r => r.getAttribute('Id') === id);
    const destino = relacion?.getAttribute('Target');
    if (destino) rutaHoja = destino.startsWith('/') ? destino.slice(1) : `xl/${destino.replace(/^\.\//, '')}`;
  }
  const hoja = await leer(rutaHoja);
  if (!hoja) throw new ErrorArchivoLista('No encontramos ninguna hoja en el Excel.');

  const compartidas = await leer('xl/sharedStrings.xml');
  const cadenas = compartidas ? hijos(xml(compartidas), 'si').map(textoDe) : [];

  const filas: string[][] = [];
  for (const fila of hijos(xml(hoja), 'row')) {
    const celdas: string[] = [];
    let siguiente = 0;
    for (const celda of hijos(fila, 'c')) {
      const referencia = celda.getAttribute('r');
      const columna = referencia ? columnaDe(referencia) : siguiente;
      siguiente = columna + 1;
      const tipo = celda.getAttribute('t') ?? 'n';
      const v = hijos(celda, 'v')[0]?.textContent ?? '';
      let valor: string;
      if (tipo === 's') valor = cadenas[Number(v)] ?? '';
      else if (tipo === 'inlineStr') valor = hijos(celda, 'is').map(textoDe).join('');
      else if (tipo === 'n') valor = v === '' ? '' : textoDeNumero(v);
      else valor = v;
      while (celdas.length < columna) celdas.push('');
      celdas[columna] = valor.trim();
    }
    // Filas vacías (con formato pero sin datos) no cuentan.
    if (celdas.some(c => c !== '')) filas.push(celdas);
  }
  return filas;
}

/** La primera hoja del Excel como el texto de un CSV con «;». */
export async function csvDeXlsx(contenido: ArrayBuffer): Promise<string> {
  return (await filasDeXlsx(contenido)).map(fila => fila.map(celdaCsv).join(';')).join('\n');
}

/** ¿Empieza como un ZIP («PK\x03\x04»)? */
export function esZip(contenido: ArrayBuffer): boolean {
  const b = new Uint8Array(contenido.slice(0, 4));
  return b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
}

/**
 * El texto de la lista a partir del archivo elegido: Excel (.xlsx) por su
 * contenido, o CSV/TXT. Un CSV de Excel en español suele venir en Windows-1252:
 * si no es UTF-8 válido, se lee así (las tildes no se pierden).
 */
export async function textoDeArchivoLista(archivo: Blob): Promise<string> {
  const contenido = await archivo.arrayBuffer();
  if (esZip(contenido)) return csvDeXlsx(contenido);
  // Excel antiguo (.xls, binario): no se lee aquí.
  const firma = new Uint8Array(contenido.slice(0, 4));
  if (firma[0] === 0xd0 && firma[1] === 0xcf && firma[2] === 0x11 && firma[3] === 0xe0) {
    throw new ErrorArchivoLista('Este es un Excel antiguo (.xls). Ábrelo y guárdalo como «Libro de Excel (.xlsx)» o como CSV.');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(contenido);
  } catch {
    return new TextDecoder('windows-1252').decode(contenido);
  }
}
