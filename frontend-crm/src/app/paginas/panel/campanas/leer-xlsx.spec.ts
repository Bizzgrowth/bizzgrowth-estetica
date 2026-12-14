import { csvDeXlsx, ErrorArchivoLista, filasDeXlsx, textoDeArchivoLista, textoDeNumero } from './leer-xlsx';

/**
 * un Excel de verdad, armado aquí con sus XML (como lo guarda Excel:
 * ZIP con las partes comprimidas en «deflate» y cadenas compartidas), y leído
 * por el mismo código que usa el panel.
 */

async function comprimir(texto: string): Promise<Uint8Array> {
  const flujo = new Blob([new TextEncoder().encode(texto)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(flujo).arrayBuffer());
}

/** Un ZIP mínimo: cabecera local, datos, directorio central y su fin. El CRC va en 0 (el lector no lo usa). */
async function zip(partes: Record<string, string>, comprimidas = true): Promise<ArrayBuffer> {
  const trozos: Uint8Array[] = [];
  const directorio: Uint8Array[] = [];
  let posicion = 0;
  for (const [nombre, texto] of Object.entries(partes)) {
    const nombreBytes = new TextEncoder().encode(nombre);
    const datos = comprimidas ? await comprimir(texto) : new TextEncoder().encode(texto);
    const tamano = new TextEncoder().encode(texto).length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, comprimidas ? 8 : 0, true);
    local.setUint32(18, datos.length, true);
    local.setUint32(22, tamano, true);
    local.setUint16(26, nombreBytes.length, true);
    trozos.push(new Uint8Array(local.buffer), nombreBytes, datos);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(6, 20, true);
    central.setUint16(10, comprimidas ? 8 : 0, true);
    central.setUint32(20, datos.length, true);
    central.setUint32(24, tamano, true);
    central.setUint16(28, nombreBytes.length, true);
    central.setUint32(42, posicion, true);
    directorio.push(new Uint8Array(central.buffer), nombreBytes);
    posicion += 30 + nombreBytes.length + datos.length;
  }
  const tamanoDirectorio = directorio.reduce((n, b) => n + b.length, 0);
  const fin = new DataView(new ArrayBuffer(22));
  fin.setUint32(0, 0x06054b50, true);
  fin.setUint16(8, Object.keys(partes).length, true);
  fin.setUint16(10, Object.keys(partes).length, true);
  fin.setUint32(12, tamanoDirectorio, true);
  fin.setUint32(16, posicion, true);
  const todo = [...trozos, ...directorio, new Uint8Array(fin.buffer)];
  const salida = new Uint8Array(todo.reduce((n, b) => n + b.length, 0));
  let i = 0;
  for (const b of todo) {
    salida.set(b, i);
    i += b.length;
  }
  return salida.buffer;
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

function libro(hojaXml: string, cadenas: string[]): Record<string, string> {
  return {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?><workbook ${NS}><sheets><sheet name="Clientes" sheetId="1" r:id="rId1"/><sheet name="Otra" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/hoja_clientes.xml"/>' +
      '</Relationships>',
    'xl/sharedStrings.xml':
      `<?xml version="1.0" encoding="UTF-8"?><sst ${NS.split(' ')[0]} count="${cadenas.length}">` +
      cadenas.map(c => (c.startsWith('<') ? `<si>${c}</si>` : `<si><t>${c}</t></si>`)).join('') +
      '</sst>',
    'xl/worksheets/hoja_clientes.xml': `<?xml version="1.0" encoding="UTF-8"?><worksheet ${NS}><sheetData>${hojaXml}</sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': `<?xml version="1.0" encoding="UTF-8"?><worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>no es esta</t></is></c></row></sheetData></worksheet>`,
  };
}

// Cadenas: 0 «Nombre», 1 «Teléfono», 2 «María José», 3 texto enriquecido «Pérez; Ana» en dos tramos, 4 «300 765 4321».
const CADENAS = ['Nombre', 'Teléfono', 'María José', '<r><t>Pérez;</t></r><r><t xml:space="preserve"> Ana</t></r>', '300 765 4321'];
const HOJA = [
  '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>',
  // Número como número (lo normal al escribir un celular en Excel).
  '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>3001234567</v></c></row>',
  // Fila vacía con formato: no cuenta.
  '<row r="3"><c r="A3" s="1"/><c r="B3" s="1"/></row>',
  // Texto enriquecido y número en notación científica con todas sus cifras.
  '<row r="4"><c r="A4" t="s"><v>3</v></c><c r="B4" t="n"><v>3.001112222E9</v></c></row>',
  // Número que ya perdió cifras en el archivo: se deja tal cual (el servidor lo rechaza).
  '<row r="5"><c r="A5" t="inlineStr"><is><t>Luis</t></is></c><c r="B5"><v>3.00123E+09</v></c></row>',
  // Celda en la B sin nada en la A, y teléfono como texto.
  '<row r="6"><c r="B6" t="s"><v>4</v></c></row>',
].join('');

describe('leer-xlsx · Excel sin librerías', () => {
  it('lee la primera hoja del libro (por su relación), cadenas compartidas, números y salta filas vacías', async () => {
    const filas = await filasDeXlsx(await zip(libro(HOJA, CADENAS)));
    expect(filas).toEqual([
      ['Nombre', 'Teléfono'],
      ['María José', '3001234567'],
      ['Pérez; Ana', '3001112222'],
      ['Luis', '3.00123E+09'],
      ['', '300 765 4321'],
    ]);
  });

  it('da el mismo texto que un CSV con «;» y comillas de Excel donde hacen falta', async () => {
    const csv = await csvDeXlsx(await zip(libro(HOJA, CADENAS)));
    expect(csv).toBe('Nombre;Teléfono\nMaría José;3001234567\n"Pérez; Ana";3001112222\nLuis;3.00123E+09\n;300 765 4321');
  });

  it('también sin comprimir (partes «stored») y desde el archivo elegido', async () => {
    const archivo = new Blob([await zip(libro(HOJA, CADENAS), false)]);
    expect((await textoDeArchivoLista(archivo)).split('\n')[1]).toBe('María José;3001234567');
  });

  it('un CSV en Windows-1252 (Excel en español) conserva las tildes; uno en UTF-8, también', async () => {
    const ansi = new Uint8Array([0x4d, 0x61, 0x72, 0xed, 0x61, 0x3b, 0x33, 0x30, 0x30]); // «María;300»
    expect(await textoDeArchivoLista(new Blob([ansi]))).toBe('María;300');
    expect(await textoDeArchivoLista(new Blob(['﻿José;3001234567']))).toContain('José;3001234567');
  });

  it('un archivo que no es un Excel ni texto, o un Excel antiguo (.xls), se dice con un texto claro', async () => {
    const roto = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    await expectAsync(textoDeArchivoLista(new Blob([roto]))).toBeRejectedWith(jasmine.any(ErrorArchivoLista));
    const xls = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    await expectAsync(textoDeArchivoLista(new Blob([xls]))).toBeRejectedWithError(ErrorArchivoLista, /\.xlsx/);
  });

  it('números: enteros sin notación científica; nunca se inventan cifras', () => {
    expect(textoDeNumero('3001234567')).toBe('3001234567');
    expect(textoDeNumero('3001234567.0')).toBe('3001234567');
    expect(textoDeNumero('3.001234567E9')).toBe('3001234567');
    expect(textoDeNumero('573001234567')).toBe('573001234567');
    expect(textoDeNumero('3.00123E+09')).toBe('3.00123E+09');
    expect(textoDeNumero('12.5')).toBe('12.5');
  });
});
