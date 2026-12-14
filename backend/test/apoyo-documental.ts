import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import type { PGlite } from '@electric-sql/pglite';
import { BusquedaDocumental } from '../src/modulos/documental/busqueda-documental';
import { CasosDocumental, type ArchivoSubido } from '../src/modulos/documental/casos-documental';
import { CasosVencimientos } from '../src/modulos/documental/casos-vencimientos';
import { TrabajoAlarmasDocumentales, type PuertoNotas } from '../src/modulos/documental/trabajo-alarmas';
import { TrabajoTextoDocumental } from '../src/modulos/documental/trabajo-texto';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';

/**
 * Apoyo de las pruebas de P7 (frente E-P7): los casos de uso sobre PGlite con
 * las migraciones reales, una cuenta con una persona por rol de negocio y
 * archivos mínimos con la firma de cada tipo.
 */

export function casosDocumentales(pg: PGlite, notas: PuertoNotas = notasApagadas()) {
  const db = baseConTransaccion(pg);
  const auditor = new Auditor(db as never);
  const vencimientos = new CasosVencimientos(db as never, auditor);
  return {
    db,
    vencimientos,
    documentos: new CasosDocumental(db as never, auditor, vencimientos, CONFIGURACION_PRUEBA),
    busqueda: new BusquedaDocumental(db as never),
    alarmas: new TrabajoAlarmasDocumentales(db as never, { modoProceso: 'todo' } as never, notas, auditor),
    texto: new TrabajoTextoDocumental(db as never, { modoProceso: 'todo', ...CONFIGURACION_PRUEBA }, auditor),
  };
}

/** Clave de cifrado de prueba (32 bytes), como en las demás pruebas que cifran. */
export const CONFIGURACION_PRUEBA = { cifradoClave: Buffer.alloc(32, 7) };

export function notasApagadas(): PuertoNotas {
  return { configurada: () => false, notaPrivada: async () => null };
}

/** Una cuenta con una persona por rol de negocio (todas con rol de plataforma `user`). */
export async function escenarioDocumental(pg: PGlite) {
  const cuentaId = await crearCuenta(pg);
  const ids = {
    admin: await crearUsuario(pg, cuentaId, 'Gerencia Admin', ['ADMIN']),
    auxiliar: await crearUsuario(pg, cuentaId, 'Secretaría Auxiliar', ['AUXILIAR']),
    supervisor: await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']),
    auditoria: await crearUsuario(pg, cuentaId, 'Auditoría', ['AUDITORIA']),
    asesor: await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']),
    recepcion: await crearUsuario(pg, cuentaId, 'Recepción', ['RECEPCION']),
  };
  const ctx = {
    admin: contextoDe(cuentaId, ids.admin, 'user', 'Gerencia Admin'),
    auxiliar: contextoDe(cuentaId, ids.auxiliar, 'user', 'Secretaría Auxiliar'),
    supervisor: contextoDe(cuentaId, ids.supervisor, 'user', 'Supervisión'),
    auditoria: contextoDe(cuentaId, ids.auditoria, 'user', 'Auditoría'),
    asesor: contextoDe(cuentaId, ids.asesor, 'user', 'Asesora'),
    recepcion: contextoDe(cuentaId, ids.recepcion, 'user', 'Recepción'),
  };
  return { cuentaId, ids, ctx };
}

/** Un PDF mínimo (firma `%PDF-`) distinto en cada llamada, para no chocar con la deduplicación. */
export function pdf(nombre = 'documento.pdf'): ArchivoSubido {
  const buffer = Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n1 0 obj << >> endobj\n%%EOF\n`, 'latin1');
  return { originalname: nombre, mimetype: 'application/pdf', size: buffer.length, buffer };
}

export function txt(contenido: string, nombre = 'nota.txt'): ArchivoSubido {
  const buffer = Buffer.from(contenido, 'utf8');
  return { originalname: nombre, mimetype: 'text/plain', size: buffer.length, buffer };
}

/** AAAA-MM-DD a `dias` de hoy en la zona del negocio. */
export function enDias(dias: number, desde: Date = new Date()): string {
  const bogota = new Date(desde.getTime() - 5 * 3_600_000);
  bogota.setUTCDate(bogota.getUTCDate() + dias);
  return bogota.toISOString().slice(0, 10);
}

/** Un instante a las `hora` del negocio del día `dia` (AAAA-MM-DD). */
export function aLas(dia: string, hora = 8): Date {
  return new Date(`${dia}T${String(hora + 5).padStart(2, '0')}:00:00Z`);
}

/** Un PDF válido con xref, armado a mano: un objeto por entrada, en orden desde el 1. */
function armarPdf(objetos: Buffer[]): Buffer {
  const partes: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  const desplazamientos: number[] = [];
  let largo = partes[0]!.length;
  objetos.forEach((cuerpo, i) => {
    desplazamientos.push(largo);
    const objeto = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), cuerpo, Buffer.from('\nendobj\n', 'latin1')]);
    partes.push(objeto);
    largo += objeto.length;
  });
  const xref = [`xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`, ...desplazamientos.map(d => `${String(d).padStart(10, '0')} 00000 n \n`)].join('');
  partes.push(Buffer.from(`${xref}trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${largo}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(partes);
}

function flujo(contenido: Buffer, diccionario = ''): Buffer {
  return Buffer.concat([Buffer.from(`<< /Length ${contenido.length}${diccionario} >>\nstream\n`, 'latin1'), contenido, Buffer.from('\nendstream', 'latin1')]);
}

/**
 * Un PDF con texto (Helvetica, WinAnsi: admite tildes y eñes), una página por elemento de `paginas` y una línea por
 * elemento de cada página. Distinto en cada llamada (un comentario con un UUID) por la deduplicación.
 */
export function pdfConTexto(paginas: string[][], nombre = 'protocolo.pdf'): ArchivoSubido {
  const escapar = (linea: string) => linea.replace(/[\\()]/g, m => `\\${m}`);
  const objetos: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'),
    Buffer.from(`<< /Type /Pages /Kids [${paginas.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${paginas.length} >>`, 'latin1'),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', 'latin1'),
  ];
  paginas.forEach((lineas, i) => {
    objetos.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, 'latin1'));
    const texto = lineas.map((linea, j) => `BT /F1 12 Tf 72 ${720 - j * 18} Td (${escapar(linea)}) Tj ET`).join('\n');
    objetos.push(flujo(Buffer.from(texto, 'latin1')));
  });
  const buffer = Buffer.concat([armarPdf(objetos), Buffer.from(`% ${randomUUID()}\n`, 'latin1')]);
  return { originalname: nombre, mimetype: 'application/pdf', size: buffer.length, buffer };
}

/** Un PDF «escaneado»: cada página es solo una imagen (gris, 2×2 píxeles), sin una letra de texto. */
export function pdfEscaneado(paginas = 2, nombre = 'escaneo.pdf'): ArchivoSubido {
  const objetos: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'),
    Buffer.from(`<< /Type /Pages /Kids [${Array.from({ length: paginas }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${paginas} >>`, 'latin1'),
    flujo(Buffer.from([0x80, 0x40, 0xc0, 0x20]), ' /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8'),
  ];
  for (let i = 0; i < paginas; i++) {
    objetos.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, 'latin1'));
    objetos.push(flujo(Buffer.from('q 612 0 0 792 0 0 cm /Im1 Do Q', 'latin1')));
  }
  const buffer = Buffer.concat([armarPdf(objetos), Buffer.from(`% ${randomUUID()}\n`, 'latin1')]);
  return { originalname: nombre, mimetype: 'application/pdf', size: buffer.length, buffer };
}

/** Un ZIP sin compresión (método 0) con estas entradas, en orden. */
function zipSinComprimir(entradas: [string, Buffer][]): Buffer {
  const locales: Buffer[] = [];
  const centrales: Buffer[] = [];
  let desplazamiento = 0;
  for (const [nombre, datos] of entradas) {
    const nombreBytes = Buffer.from(nombre, 'utf8');
    const crc = crc32(datos);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(datos.length, 18);
    local.writeUInt32LE(datos.length, 22);
    local.writeUInt16LE(nombreBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(datos.length, 20);
    central.writeUInt32LE(datos.length, 24);
    central.writeUInt16LE(nombreBytes.length, 28);
    central.writeUInt32LE(desplazamiento, 42);
    locales.push(local, nombreBytes, datos);
    centrales.push(central, nombreBytes);
    desplazamiento += local.length + nombreBytes.length + datos.length;
  }
  const directorio = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(entradas.length, 8);
  fin.writeUInt16LE(entradas.length, 10);
  fin.writeUInt32LE(directorio.length, 12);
  fin.writeUInt32LE(desplazamiento, 16);
  return Buffer.concat([...locales, directorio, fin]);
}

/** Un Word (.docx) mínimo con un párrafo por elemento. `conMacros` le agrega `word/vbaProject.bin` (como un .docm). */
export function docx(parrafos: string[], nombre = 'manual.docx', conMacros = false): ArchivoSubido {
  const xml = (texto: string) => texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const entradas: [string, Buffer][] = [
    [
      '[Content_Types].xml',
      Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    ],
    [
      '_rels/.rels',
      Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    ],
    [
      'word/document.xml',
      Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>` +
          parrafos.map(p => `<w:p><w:r><w:t xml:space="preserve">${xml(p)}</w:t></w:r></w:p>`).join('') +
          `<!-- ${randomUUID()} --></w:body></w:document>`,
      ),
    ],
  ];
  if (conMacros) entradas.push(['word/vbaProject.bin', Buffer.from('macros')]);
  const buffer = zipSinComprimir(entradas);
  return { originalname: nombre, mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: buffer.length, buffer };
}
