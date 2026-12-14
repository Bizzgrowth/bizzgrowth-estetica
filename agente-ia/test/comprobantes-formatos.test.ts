/**
 * el comprobante de pago en cualquier formato y por cualquier vía.
 *
 * 1. Cualquier formato: JPEG, PNG, GIF y WebP van tal cual al modelo de visión (DeepSeek los acepta); HEIC/HEIF, TIFF, BMP
 *    y PDF se convierten antes (a JPEG o, un PDF con texto, a su texto), en un hilo aparte con plazo. Llega como foto o
 *    como documento adjunto, con o sin texto. Lo que no se puede abrir: se le pide reenviarlo como foto o captura y el
 *    turno no se cae.
 * 2. La IA no valida el pago: solo dice si ES un comprobante. Si lo es, el protocolo «Comprobante de pago» pasa a una
 *    persona con lo leído, por verificar; si no lo es, no se trata como un pago.
 * 3. Decir «ya pagué» no basta: sin el comprobante, se le pide y no pasa a nadie.
 *
 * Archivos de prueba: `test/fixtures/comprobantes/` (240×160, un comprobante inventado: «Billetera de prueba», $ 50.000,
 * «Negocio Ejemplo», Ref. M0000123) y los que se arman aquí (PNG, JPEG, PDF con texto). Ninguna prueba sale a la red:
 * el gateway es un doble HTTP local y Chatwoot un doble de la descarga. Datos inventados.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import * as jpeg from 'jpeg-js';
import { comprobanteQueFalta } from '../src/cerebro/herramientas';
import { LARGO_LINEA_INDICE } from '../src/cerebro/instrucciones';
import { IA_POR_DEFECTO } from '../src/comun/contratos';
import type { ContextoAgente } from '../src/comun/contratos';
import { FLAG_PIDE_COMPROBANTE, MOTIVO_PAGO, TEXTO_PAGO, TEXTO_PIDE_COMPROBANTE, diceQueYaPagoSinComprobante } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import type { Configuracion } from '../src/nucleo/configuracion';
import { archivoDelTurno, AVISO_ARCHIVO_SIN_ABRIR, AVISO_COMPROBANTE_SIN_LEER, avisoDeAdjunto, FLAGS_DE_PAGO } from '../src/turnos/casos-turno';
import { decidir, MOTIVO_FOTO_A_PERSONA, type EstadoConversacion, type OpcionesDecidir } from '../src/turnos/decidir';
import { clasificar } from '../src/turnos/evento';
import { FLAG_ARCHIVO_ILEGIBLE, FLAG_FOTO_SIN_LEER, FLAG_HABLA_DE_PAGO, TEXTOS_GRACIAS_COMPROBANTE, TEXTO_REENVIAR_ARCHIVO, conArchivoIlegible } from '../src/turnos/fotos';
import { ErrorDependencia } from '../src/nucleo/errores';
import type { PuertoChatwoot } from '../src/turnos/puertos';
import { esDirecto, prepararParaVision } from '../src/vision/convertir';
import { decodificarBmp, FORMATO_CSV, FORMATO_DOCX, FORMATO_XLSX, formatoDeArchivo, reducir, TEXTO_DOCUMENTO_MAX } from '../src/vision/decodificar';
import {
  imagenDeAdjunto,
  INSTRUCCION_VISION,
  INSTRUCCION_VISION_PDF,
  LectorImagenes,
  MARCA_ARCHIVO_ILEGIBLE,
  pideReenviar,
  type AdjuntoImagen,
  type AjustesVision,
  type ResultadoVision,
} from '../src/vision/lector-imagenes';
import { conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';
import { correrConCola, type AccionSimulada, type CorridaSimulada, type NombreConfiguracion, type PasoEscenario } from './e-buf-escenario';

Logger.overrideLogger(false);

// ───────────────────────── archivos de prueba ─────────────────────────

const FIXTURES = join(__dirname, 'fixtures', 'comprobantes');
const fixture = (nombre: string) => new Uint8Array(readFileSync(join(FIXTURES, nombre)));
const HEIC = fixture('comprobante.heic');
const TIFF = fixture('comprobante.tif');
const BMP = fixture('comprobante.bmp');
const PDF_ESCANEADO = fixture('comprobante-escaneado.pdf');

/** Un PDF de una página con texto (como los que mandan los bancos), armado a mano: Helvetica, sin imágenes. */
function pdfConTexto(lineas: readonly string[]): Uint8Array {
  const contenido = lineas.map((l, i) => `BT /F1 11 Tf 20 ${180 - i * 16} Td (${l}) Tj ET`).join('\n');
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${contenido.length} >>\nstream\n${contenido}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let salida = '%PDF-1.4\n';
  const desplazamientos: number[] = [];
  objetos.forEach((o, i) => {
    desplazamientos.push(salida.length);
    salida += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = salida.length;
  salida += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n${desplazamientos.map((d) => `${String(d).padStart(10, '0')} 00000 n \n`).join('')}`;
  salida += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(salida, 'latin1'));
}
const PDF_TEXTO = pdfConTexto(['Transferencia exitosa', 'Billetera de prueba', 'Valor: $ 50.000', 'Para: Negocio Ejemplo', 'Ref. M0000123']);

/** Un PNG de verdad (RGB, sin entrelazar), armado con zlib. */
function png(ancho: number, alto: number, rgb: [number, number, number]): Uint8Array {
  const trozo = (tipo: string, datos: Buffer) => {
    const largo = Buffer.alloc(4);
    largo.writeUInt32BE(datos.length);
    const cuerpo = Buffer.concat([Buffer.from(tipo, 'latin1'), datos]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(cuerpo));
    return Buffer.concat([largo, cuerpo, crc]);
  };
  const cabecera = Buffer.alloc(13);
  cabecera.writeUInt32BE(ancho, 0);
  cabecera.writeUInt32BE(alto, 4);
  cabecera.set([8, 2, 0, 0, 0], 8);
  const filas = Buffer.alloc((ancho * 3 + 1) * alto);
  for (let y = 0; y < alto; y++) for (let x = 0; x < ancho; x++) filas.set(rgb, y * (ancho * 3 + 1) + 1 + x * 3);
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), trozo('IHDR', cabecera), trozo('IDAT', deflateSync(filas)), trozo('IEND', Buffer.alloc(0))]));
}
const PNG = png(8, 6, [110, 30, 150]);
const JPEG = (() => {
  const datos = Buffer.alloc(16 * 12 * 4, 255);
  return new Uint8Array(jpeg.encode({ width: 16, height: 12, data: datos }, 80).data);
})();
/** Lo que no se puede abrir: un Word (ZIP) y un HEIC cortado. */
const WORD = new Uint8Array(Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.alloc(200, 1)]));
const HEIC_ROTO = HEIC.subarray(0, 300);

/** El JPEG que salió de una conversión: decodificado, con su tamaño y el color de un punto. */
function verJpeg(datos: Uint8Array) {
  const im = jpeg.decode(datos, { useTArray: true, formatAsRGBA: true });
  const punto = (x: number, y: number) => Array.from(im.data.subarray((y * im.width + x) * 4, (y * im.width + x) * 4 + 3));
  return { ancho: im.width, alto: im.height, punto };
}
/** ¿Se parece un color a otro? (el JPEG pierde un poco). */
const cerca = (a: number[], b: number[], tolerancia = 30) => a.every((v, i) => Math.abs(v - b[i]!) <= tolerancia);
const MORADO = [110, 30, 150];
const BLANCO = [255, 255, 255];

// ───────────────────────── 1. conversión ─────────────────────────

describe('1. cualquier formato llega al modelo en uno que acepta', () => {
  it('cada formato se reconoce por sus bytes (no por lo que se declara)', () => {
    assert.equal(formatoDeArchivo(JPEG), 'image/jpeg');
    assert.equal(formatoDeArchivo(PNG), 'image/png');
    assert.equal(formatoDeArchivo(HEIC), 'image/heic');
    assert.equal(formatoDeArchivo(TIFF), 'image/tiff');
    assert.equal(formatoDeArchivo(BMP), 'image/bmp');
    assert.equal(formatoDeArchivo(PDF_ESCANEADO), 'application/pdf');
    assert.equal(formatoDeArchivo(PDF_TEXTO), 'application/pdf');
    assert.equal(formatoDeArchivo(WORD), null);
    assert.equal(formatoDeArchivo(new Uint8Array()), null);
    assert.ok(esDirecto('image/webp') && esDirecto('image/gif') && !esDirecto('image/heic') && !esDirecto('application/pdf'));
  });

  for (const [nombre, datos, formato] of [
    ['HEIC (iPhone)', HEIC, 'image/heic'],
    ['TIFF', TIFF, 'image/tiff'],
    ['BMP', BMP, 'image/bmp'],
    ['PDF escaneado (solo una imagen)', PDF_ESCANEADO, 'application/pdf'],
  ] as const) {
    it(`${nombre} → JPEG con la imagen de verdad (240×160, la franja morada arriba y el fondo blanco)`, async () => {
      const r = await prepararParaVision(datos);
      assert.equal(r.tipo, 'imagen', JSON.stringify(r));
      if (r.tipo !== 'imagen') return;
      assert.equal(r.formato, 'image/jpeg');
      assert.equal(r.original, formato);
      assert.equal(r.convertido, true);
      const v = verJpeg(r.datos);
      assert.deepEqual([v.ancho, v.alto], [240, 160]);
      assert.ok(cerca(v.punto(200, 6), MORADO), `franja: ${v.punto(200, 6)}`);
      assert.ok(cerca(v.punto(200, 150), BLANCO), `fondo: ${v.punto(200, 150)}`);
    });
  }

  it('PDF con texto (el del banco) → su texto, que el modelo lee', async () => {
    const r = await prepararParaVision(PDF_TEXTO);
    assert.equal(r.tipo, 'texto', JSON.stringify(r));
    if (r.tipo !== 'texto') return;
    assert.equal(r.original, 'application/pdf');
    for (const t of ['Transferencia exitosa', 'Billetera de prueba', '$ 50.000', 'Negocio Ejemplo', 'M0000123']) assert.ok(r.texto.includes(t), `${t} en «${r.texto}»`);
  });

  it('JPEG y PNG van tal cual (los mismos bytes, sin hilo)', async () => {
    for (const [datos, formato] of [[JPEG, 'image/jpeg'], [PNG, 'image/png']] as const) {
      const r = await prepararParaVision(datos);
      assert.ok(r.tipo === 'imagen' && r.formato === formato && r.convertido === false && r.datos === datos);
    }
  });

  it('lo que no se puede abrir es un fallo, nunca una excepción: formato desconocido, HEIC roto o fuera de plazo', async () => {
    assert.deepEqual(await prepararParaVision(WORD), { tipo: 'fallo', motivo: 'formato', original: null });
    assert.deepEqual(await prepararParaVision(HEIC_ROTO), { tipo: 'fallo', motivo: 'conversion', original: 'image/heic' });
    assert.deepEqual(await prepararParaVision(TIFF, { plazoMs: 1 }), { tipo: 'fallo', motivo: 'plazo', original: 'image/tiff' });
    // Un BMP comprimido (RLE) no se decodifica: lo dice, sin colgarse.
    const rle = new Uint8Array(BMP);
    new DataView(rle.buffer).setUint32(30, 1, true);
    assert.throws(() => decodificarBmp(rle), /comprimido/);
  });

  it('una imagen grande se reduce a 2.000 px de lado (el modelo la lleva a unos 1.300 de todas formas)', () => {
    const grande = { ancho: 4_000, alto: 100, datos: new Uint8Array(4_000 * 100 * 4).fill(200) };
    const r = reducir(grande, 2_000);
    assert.deepEqual([r.ancho, r.alto], [2_000, 50]);
    assert.equal(r.datos[0], 200);
    assert.equal(reducir(grande, 5_000), grande);
  });
});

// ───────────────────────── 2. el lector, con el doble del gateway ─────────────────────────

interface PeticionGateway {
  messages: { role: string; content: string | { type: string; text?: string; image_url?: { url: string } }[] }[];
}

const COMPROBANTE = {
  tipo: 'comprobante_pago',
  descripcion: 'Comprobante de una transferencia por $ 50.000 desde una billetera.',
  requiere_persona: true,
  comprobante: { monto: '$ 50.000', fecha: '', hora: '10:15', medio: 'Billetera de prueba', destinatario: 'Negocio Ejemplo', cuenta: null, referencia: 'M0000123' },
};
const ROSTRO = { tipo: 'rostro', descripcion: 'Rostro con manchas leves en las mejillas.', requiere_persona: false };

async function dobleGateway() {
  const estado = { peticiones: [] as PeticionGateway[], lectura: COMPROBANTE as Record<string, unknown> };
  const servidor = createServer((peticion, respuesta) => {
    const partes: Buffer[] = [];
    peticion.on('data', (d: Buffer) => partes.push(d));
    peticion.on('end', () => {
      estado.peticiones.push(JSON.parse(Buffer.concat(partes).toString('utf8')) as PeticionGateway);
      respuesta.writeHead(200, { 'content-type': 'application/json' });
      respuesta.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(estado.lectura) } }], usage: { prompt_tokens: 700, completion_tokens: 90 } }));
    });
  });
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  return {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    estado,
    cerrar: () =>
      new Promise<void>((ok) => {
        servidor.closeAllConnections();
        servidor.close(() => ok());
      }),
  };
}

let gateway: Awaited<ReturnType<typeof dobleGateway>>;
before(async () => {
  gateway = await dobleGateway();
});
after(async () => gateway.cerrar());

const ENCENDIDA: AjustesVision = { encendida: true, maxMb: 8, maxBytes: 8 * 1024 * 1024, imagenesDia: 300 };

/** El lector de verdad; la descarga de Chatwoot devuelve `archivo`. */
function lector(archivo: Uint8Array, lectura: Record<string, unknown> = COMPROBANTE) {
  gateway.estado.peticiones = [];
  gateway.estado.lectura = lectura;
  const chatwoot = { descargarAdjunto: async () => ({ datos: new Uint8Array(archivo), tipo: null }) } as unknown as PuertoChatwoot;
  const configuracion = { llm: { modo: 'produccion', url: gateway.url, clave: 'sk-doble', modelo: 'agente', inboxesPrueba: [] } } as unknown as Configuracion;
  const v = new LectorImagenes(configuracion, chatwoot, ENCENDIDA);
  v.esperasDescargaMs = [];
  return v;
}

/** Lo que llegó al modelo de visión como imagen (decodificada) o como texto. */
function loQueVioElModelo(): { imagen: Uint8Array | null; formato: string | null; texto: string | null; sistema: string } {
  assert.equal(gateway.estado.peticiones.length, 1);
  const [sistema, usuario] = gateway.estado.peticiones[0]!.messages;
  if (typeof usuario?.content === 'string') return { imagen: null, formato: null, texto: usuario.content, sistema: String(sistema?.content) };
  const url = usuario?.content.find((c) => c.type === 'image_url')?.image_url?.url ?? '';
  const m = /^data:([^;]+);base64,(.*)$/.exec(url);
  return { imagen: m ? new Uint8Array(Buffer.from(m[2]!, 'base64')) : null, formato: m?.[1] ?? null, texto: null, sistema: String(sistema?.content) };
}

const leida = (r: ResultadoVision) => {
  assert.equal(r.estado, 'leida', JSON.stringify(r));
  return r as Extract<ResultadoVision, { estado: 'leida' }>;
};
const URL_ADJUNTO = 'https://chat.publico.example/rails/active_storage/blobs/redirect/abc/comprobante';

describe('2. el lector: foto o documento, en cualquier formato', () => {
  it('el adjunto: una foto (cualquier imagen) o un documento con imagen, PDF, Word, Excel o CSV; un audio, no', () => {
    const doc = (content_type: string | undefined, extension: string | null = null): AdjuntoImagen | null =>
      imagenDeAdjunto({ file_type: 'file', data_url: `${URL_ADJUNTO}.${extension ?? 'bin'}`, ...(content_type ? { content_type } : {}), file_size: 1000, extension });
    assert.deepEqual(doc('application/pdf', 'pdf'), { url: `${URL_ADJUNTO}.pdf`, tipo: 'application/pdf', bytes: 1000, documento: true });
    assert.ok(doc('image/heic', 'heic')?.documento);
    assert.ok(doc('image/jpeg', 'jpg') && doc('image/webp', 'webp') && doc('image/tiff', 'tif') && doc('image/bmp', 'bmp'));
    assert.ok(doc('application/octet-stream', 'pdf'), 'sin tipo, por la extensión');
    assert.ok(doc(undefined, 'HEIC'), 'sin tipo, por la extensión (en mayúsculas)');
    // Word, Excel y CSV también se leen (su texto).
    assert.ok(doc('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx')?.documento);
    assert.ok(doc(undefined, 'docx') && doc(undefined, 'xlsx') && doc('text/csv', 'csv') && doc('text/plain', 'csv'));
    assert.equal(doc('text/plain', 'txt'), null);
    assert.equal(doc('audio/ogg', 'ogg'), null);
    assert.deepEqual(imagenDeAdjunto({ file_type: 'image', data_url: `${URL_ADJUNTO}.heic`, content_type: 'image/heic', file_size: 9 }), { url: `${URL_ADJUNTO}.heic`, tipo: 'image/heic', bytes: 9 });
  });

  for (const [nombre, archivo, tipo, original] of [
    ['HEIC como documento', HEIC, 'image/heic', 'image/heic'],
    ['TIFF como documento', TIFF, 'image/tiff', 'image/tiff'],
    ['PDF escaneado como documento', PDF_ESCANEADO, 'application/pdf', 'application/pdf'],
    ['PNG como foto', PNG, 'image/png', 'image/png'],
    ['JPEG como foto', JPEG, 'image/jpeg', 'image/jpeg'],
  ] as const) {
    it(`${nombre}: llega al modelo como imagen que acepta y se lee el comprobante, que pasa a una persona`, async () => {
      const r = leida(await lector(archivo).leer(`m-${nombre}`, { url: URL_ADJUNTO, tipo, bytes: archivo.byteLength, ...(nombre.includes('documento') ? { documento: true } : {}) }));
      const visto = loQueVioElModelo();
      assert.equal(visto.sistema, INSTRUCCION_VISION);
      assert.ok(visto.imagen, 'una imagen');
      if (archivo === PNG || archivo === JPEG) {
        assert.equal(visto.formato, tipo);
        assert.deepEqual(visto.imagen, archivo, 'tal cual');
      } else {
        assert.equal(visto.formato, 'image/jpeg');
        assert.deepEqual([verJpeg(visto.imagen!).ancho, verJpeg(visto.imagen!).alto], [240, 160]);
      }
      assert.equal(r.formato, original);
      assert.equal(r.tipo, 'comprobante_pago');
      assert.equal(r.requierePersona, true);
      assert.equal(r.comprobante?.monto, '$ 50.000');
      assert.equal(r.comprobante?.referencia, 'M0000123');
      assert.match(r.texto, /^\[El cliente envió (una foto|un documento PDF): Comprobante de una transferencia por \$ 50\.000/);
    });
  }

  it('PDF con texto: el modelo lee su texto (la misma instrucción y el mismo JSON) y el turno sabe que fue un PDF', async () => {
    const r = leida(await lector(PDF_TEXTO).leer('m-pdf-texto', { url: `${URL_ADJUNTO}.pdf`, tipo: 'application/pdf', bytes: PDF_TEXTO.byteLength, documento: true }));
    const visto = loQueVioElModelo();
    assert.equal(visto.imagen, null);
    assert.equal(visto.sistema, INSTRUCCION_VISION_PDF);
    // La instrucción del PDF es la de la imagen salvo la primera y la última línea.
    assert.deepEqual(INSTRUCCION_VISION_PDF.split('\n').slice(1, -1), INSTRUCCION_VISION.split('\n').slice(1, -1));
    assert.match(visto.texto!, /<<<PDF\n[\s\S]*Transferencia exitosa[\s\S]*Ref\. M0000123[\s\S]*\nPDF>>>$/);
    assert.equal(r.formato, 'application/pdf');
    assert.match(r.texto, /^\[El cliente envió un documento PDF: /);
    assert.equal(r.requierePersona, true);
    assert.equal(r.comprobante?.medio, 'Billetera de prueba');
  });

  it('lo que no se abre (un Word, un HEIC roto) no va al modelo y pide reenviarlo; los fallos nuestros, no', async () => {
    for (const archivo of [WORD, HEIC_ROTO]) {
      const r = await lector(archivo).leer(`m-roto-${archivo.byteLength}`, { url: URL_ADJUNTO, tipo: null, bytes: archivo.byteLength, documento: true });
      assert.equal(r.estado, 'no_se_pudo_leer');
      assert.ok(r.estado === 'no_se_pudo_leer' && pideReenviar(r.motivo), JSON.stringify(r));
      assert.equal(gateway.estado.peticiones.length, 0);
    }
    for (const motivo of ['descarga', 'plazo', 'gateway', 'json_invalido'] as const) assert.equal(pideReenviar(motivo), false, motivo);
  });
});

// ───────────────────────── 3. el webhook ─────────────────────────

describe('3. el webhook: foto o documento, con o sin texto', () => {
  const entrante = (adjuntos: Record<string, unknown>[], cambios: Record<string, unknown> = {}) => ({
    event: 'message_created', id: 801, message_type: 'incoming', content: null, conversation: { id: 31, status: 'pending' }, sender: { id: 9, type: 'contact' }, attachments: adjuntos, ...cambios,
  });
  const pdf = { id: 1, file_type: 'file', content_type: 'application/pdf', extension: 'pdf', file_size: 3_210, data_url: `${URL_ADJUNTO}.pdf` };

  it('un PDF adjunto como documento trae su imagen (para leerlo); el adjunto sigue siendo «file»', () => {
    const c = clasificar(entrante([pdf]));
    assert.ok(c.tipo === 'turno');
    assert.deepEqual(c.trabajo.imagen, { url: pdf.data_url, tipo: 'application/pdf', bytes: 3_210, documento: true });
    assert.deepEqual(c.trabajo.adjunto, ['file']);
  });

  it('con texto («ya pagué, aquí está»): el texto y la imagen; un WebP adjunto como documento no es un sticker', () => {
    const c = clasificar(entrante([pdf], { content: 'ya pagué, aquí está' }));
    assert.ok(c.tipo === 'turno' && c.trabajo.texto === 'ya pagué, aquí está' && c.trabajo.imagen?.documento === true);
    const webp = clasificar(entrante([{ ...pdf, content_type: 'image/webp', extension: 'webp' }]));
    assert.ok(webp.tipo === 'turno' && webp.trabajo.imagen && webp.trabajo.adjunto?.join() === 'file');
  });

  it('un Word adjunto o dos archivos: sin imagen (como hasta hoy)', () => {
    const word = clasificar(entrante([{ ...pdf, content_type: 'application/msword', extension: 'doc' }]));
    assert.ok(word.tipo === 'turno' && word.trabajo.imagen === undefined && word.trabajo.adjunto?.join() === 'file');
    const dos = clasificar(entrante([pdf, { ...pdf, id: 2 }]));
    assert.ok(dos.tipo === 'turno' && dos.trabajo.imagen === undefined);
  });
});

// ───────────────────────── 4. el turno de punta a punta (camino de reglas) ─────────────────────────

const enviados = (r: CorridaSimulada) => r.m.llamadas.filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0]));
const notas = (r: CorridaSimulada) => r.m.llamadas.filter((l) => l.metodo === 'nota').map((l) => String(l.args[0]));
const abrio = (r: CorridaSimulada) => r.m.llamadas.some((l) => l.metodo === 'abrir');
const SOLO_ARCHIVO: PasoEscenario[] = [{ conversacion: '9287', texto: '', enS: 0, foto: {} }];
/**
 * Desde b3a69a24 solo se leen imágenes de pagos: el archivo va al modelo de
 * visión (o a la conversión) si su pie habla de un pago o si la conversación tuvo en las últimas 24 h un turno del paso
 * del pago. Las pruebas del camino de la lectura llevan ese pie, como lo manda el cliente con su comprobante.
 */
const CON_PIE_DE_PAGO: PasoEscenario[] = [{ ...SOLO_ARCHIVO[0]!, texto: 'te envío el comprobante' }];
/** El otro contexto que exige la regla: un turno previo en el que la IA le pidió el comprobante (sin pie en la foto). */
const ID_PASO_DEL_PAGO = '60001';
const pasoDelPago: AccionSimulada = {
  enMs: Date.parse('2026-10-26T15:05:00Z'),
  hacer: async (m) => {
    await m.db.query(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, flags) VALUES ($1, $2, '9287', 'enviado', $3::jsonb)`, [
      randomUUID(),
      ID_PASO_DEL_PAGO,
      JSON.stringify([FLAG_PIDE_COMPROBANTE]),
    ]);
  },
};
/** La fila del turno del archivo (la del mensaje 70001), sin el turno sembrado del paso del pago. */
const filaDelArchivo = (r: CorridaSimulada) => r.filas.find((f) => f.mensajeId === '70001')!;

describe('4. el turno: el comprobante convertido pasa a una persona; lo ilegible pide reenviarlo', () => {
  for (const [nombre, archivo] of [
    ['HEIC', HEIC],
    ['PDF con texto', PDF_TEXTO],
    ['PNG', PNG],
  ] as const) {
    it(`${nombre}: llega a la visión convertido (o tal cual) y pasa a una persona con lo leído, por verificar`, async () => {
      // Desde b3a69a24 solo se leen imágenes de pagos. Con un pie («te envío el comprobante») el motor ya pasa la
      // conversación por el pago (A-INTAG H1: ella lo escribió); para medir el archivo solo, el turno previo del pago.
      const r = await correrConCola('defecto', SOLO_ARCHIVO, { vision: lector(archivo), acciones: [pasoDelPago] });
      assert.equal(gateway.estado.peticiones.length, 1, 'una lectura');
      const visto = loQueVioElModelo();
      if (archivo === PDF_TEXTO) assert.match(visto.texto ?? '', /Transferencia exitosa/);
      else assert.equal(visto.formato, archivo === PNG ? 'image/png' : 'image/jpeg');
      assert.deepEqual(r.turnos.map((t) => t.resultado), [{ estado: 'escalado', motivo: MOTIVO_FOTO_A_PERSONA }]);
      assert.ok(abrio(r), 'pasa a una persona (open)');
      // el agradecimiento del comprobante varía (sin anunciar el traspaso).
      assert.equal(enviados(r).length, 1);
      assert.ok(TEXTOS_GRACIAS_COMPROBANTE.includes(enviados(r)[0]!), enviados(r)[0]);
      assert.equal(notas(r).length, 1);
      assert.match(notas(r)[0]!, /comprobante de pago/);
      assert.match(notas(r)[0]!, /Lo que se lee en la imagen \(por verificar; la IA no lo dio por pagado\): monto: \$ 50\.000;.*referencia: M0000123\./);
      assert.ok(filaDelArchivo(r).flags.includes('foto_comprobante_pago'));
    });
  }

  for (const nombre of ['defecto', 'produccion'] as NombreConfiguracion[]) {
    it(`${nombre} · un archivo ilegible: se le pide reenviarlo como foto o captura, sin pasar a nadie, y el turno no se cae`, async () => {
      // Desde b3a69a24 solo se leen (o se intentan abrir) los archivos de pagos: el Word llega con su pie de pago.
      const r = await correrConCola(nombre, CON_PIE_DE_PAGO, { vision: lector(WORD) });
      assert.equal(gateway.estado.peticiones.length, 0, 'no va al modelo de visión');
      assert.deepEqual(r.turnos.map((t) => t.resultado.estado), ['enviado']);
      assert.equal(abrio(r), false);
      assert.equal(notas(r).length, 0);
      assert.ok(filaDelArchivo(r).flags.includes(FLAG_ARCHIVO_ILEGIBLE), filaDelArchivo(r).flags.join(','));
      // El texto fijo o, si redacta el modelo (el doble responde lo suyo), el modelo recibe el pedido de reenviarlo.
      const vio = JSON.stringify(r.m.peticiones);
      assert.ok(enviados(r)[0]?.includes(TEXTO_REENVIAR_ARCHIVO) || vio.includes(MARCA_ARCHIVO_ILEGIBLE) || vio.includes(TEXTO_REENVIAR_ARCHIVO), enviados(r).join(' | '));
    });
  }

  it('una foto que no es de un pago (sin pie de pago ni pago en 24 h): no se manda a leer y se trata como sin la lectura, no como un pago', async () => {
    // Desde b3a69a24 solo se leen imágenes de pagos, nunca fotos de personas: antes esta foto (un rostro) se leía; ahora ni
    // se descarga ni va al modelo, y el turno es exactamente el de una foto sin leer (la ve una persona, como hoy).
    const hoy = await correrConCola('defecto', SOLO_ARCHIVO);
    const r = await correrConCola('defecto', SOLO_ARCHIVO, { vision: lector(HEIC, ROSTRO) });
    assert.equal(gateway.estado.peticiones.length, 0, 'no va al modelo de visión');
    assert.deepEqual(r.m.llamadas, hoy.m.llamadas);
    assert.deepEqual(r.turnos.map((t) => t.resultado), hoy.turnos.map((t) => t.resultado));
    assert.notEqual(r.turnos[0]!.resultado.motivo, MOTIVO_PAGO);
    assert.ok(!r.filas[0]!.flags.includes(MOTIVO_PAGO) && !r.filas[0]!.flags.includes('foto_leida'), r.filas[0]!.flags.join(','));
  });

  it('en el paso del pago, una foto que no es un comprobante (un rostro): se lee y no pasa a una persona por pago', async () => {
    // Desde b3a69a24 solo se leen imágenes de pagos: con el turno previo del pago la foto se lee; que no sea un
    // comprobante no la convierte en un pago.
    const r = await correrConCola('defecto', SOLO_ARCHIVO, { vision: lector(HEIC, ROSTRO), acciones: [pasoDelPago] });
    assert.equal(gateway.estado.peticiones.length, 1);
    assert.deepEqual(r.turnos.map((t) => t.resultado.estado), ['enviado']);
    assert.equal(abrio(r), false);
    assert.ok(filaDelArchivo(r).flags.includes('foto_rostro'), filaDelArchivo(r).flags.join(','));
    assert.ok(!filaDelArchivo(r).flags.includes(MOTIVO_PAGO));
  });

  it('«ya pagué» sin imagen: pide el comprobante y no pasa a nadie', async () => {
    const r = await correrConCola('defecto', [{ conversacion: '9287', texto: 'ya pagué la asesoría', enS: 0 }]);
    assert.deepEqual(r.turnos.map((t) => t.resultado.estado), ['enviado']);
    assert.equal(abrio(r), false);
    assert.equal(notas(r).length, 0);
    assert.ok(!r.filas[0]!.flags.includes(MOTIVO_PAGO), r.filas[0]!.flags.join(','));
  });
});

// ───────────────────────── 5. el motor (camino de reglas) ─────────────────────────

describe('5. el motor: «ya pagué» pide el comprobante; el otro paso del pago, como siempre', () => {
  const actual: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
  const contexto: ContextoAgente = {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000f1', nombre: 'Persona Ejemplo', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
  const opciones = { cerebro: true } as OpcionesDecidir;
  const decide = (t: string) => decidir(t, 'pending', actual, contexto, [], opciones);
  /** El texto sin los saltos de párrafo que pone el formato del mensaje. */
  const plano = (t: string | null) => (t ?? '').replace(/\s+/g, ' ').trim();

  it('«ya pagué», «ya hice la transferencia», «te envío el comprobante»: lo pide, sin traspaso', () => {
    for (const t of ['ya pagué la asesoría', 'Ya hice la transferencia del abono', 'te envío el comprobante', 'ya cancelé el abono', 'Hola, ya consigné']) {
      assert.ok(diceQueYaPagoSinComprobante(normalizar(t)), t);
      const d = decide(t);
      assert.equal(d.escalar, false, t);
      assert.equal(plano(d.respuesta), TEXTO_PIDE_COMPROBANTE, t);
      assert.ok(d.flags.includes(FLAG_PIDE_COMPROBANTE), t);
    }
  });

  it('con el comprobante en el mensaje, el enlace, la cuenta o una devolución: pasa a una asesora como siempre', () => {
    assert.equal(diceQueYaPagoSinComprobante(normalizar('ya pagué [El cliente envió una foto: comprobante]')), false);
    for (const t of ['¿me pasas el link de pago?', 'ya pagué pero no me llegó el enlace', '¿me envías el enlace para pagar el abono?', 'ya transferí, ¿cuál es el número de cuenta?']) {
      const d = decide(t);
      assert.equal(d.escalar, true, t);
      assert.equal(plano(d.respuesta), TEXTO_PAGO, t);
      assert.equal(d.motivo, MOTIVO_PAGO, t);
    }
  });

  it('conArchivoIlegible: pide reenviar; si ya pasa a una persona por otro motivo, manda ese', () => {
    const turno = { actual, contexto, opciones };
    const base = decide(MARCA_ARCHIVO_ILEGIBLE);
    const d = conArchivoIlegible(base, turno);
    assert.equal(d.escalar, false);
    assert.ok(d.respuesta?.includes(TEXTO_REENVIAR_ARCHIVO));
    const urgente = { ...base, escalar: true, motivo: 'riesgo_vital' };
    assert.equal(conArchivoIlegible(urgente, turno).escalar, true);
    const pago = decide(`ya pagué ${MARCA_ARCHIVO_ILEGIBLE}`);
    assert.equal(conArchivoIlegible(pago, turno).escalar, false, 'un «ya pagué» con el archivo ilegible tampoco pasa: se le pide reenviarlo');
  });
});

// ───────────────────────── 6. el modo con IA (producción): el protocolo y su salvaguarda ─────────────────────────

const fin = (t: string) =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'pago', abuso: 'ninguno' }));
const APLICAR = herramienta(['aplicar_servicio', { clave: 'comprobante-pago', resumen: 'El cliente dice que ya pagó la asesoría.' }]);

describe('6. con el cerebro: el protocolo del comprobante solo con el comprobante', () => {
  it('el «Cuándo aplica» del protocolo (el del CRM, 098) pide el comprobante y entra entero en la línea del índice', () => {
    const p = IA_POR_DEFECTO.elementos.servicio.find((x) => x.clave === 'comprobante-pago')!.datos;
    assert.match(p.cuandoAplica ?? '', /en imagen o PDF/);
    assert.match(p.cuandoAplica ?? '', /Si solo dice que ya pagó o abonó, no aplica: pídele amablemente el comprobante \(foto, captura o PDF\) y no pases la conversación por eso\.$/);
    // Como la arma `armarPrompt` (instrucciones.ts): más larga que LARGO_LINEA_INDICE, se cortaría la regla.
    const linea = `- comprobante-pago: ${p.nombre} (${(p.cuandoAplica ?? '').replace(/\.$/, '')})`;
    assert.ok(linea.length <= LARGO_LINEA_INDICE, `${linea.length} caracteres`);
  });

  it('«ya pagué» sin archivo: el protocolo no se aplica, no pasa a nadie y la IA pide el comprobante', async () => {
    const t = await conversacion().turno('ya pagué la asesoría', [APLICAR, fin('¡Gracias! 🌸 ¿Me envías por aquí el comprobante? Puede ser una foto, una captura o el PDF.')], { archivoDelTurno: null });
    const r = t.r!;
    assert.equal(r.escalar, false, 'no pasa a una persona');
    assert.ok(!r.flags.includes('etiqueta:pago-por-verificar'), r.flags.join(','));
    assert.equal(r.nota ?? null, null);
    const paso = resultadoDe(t.modelo.vistas, 'aplicar_servicio')!;
    assert.equal(paso['ok'], false);
    assert.match(String(paso['motivo']), /decir que ya pagó no basta.*foto, la captura o el PDF del comprobante; no pases la conversación/);
    assert.match(r.texto, /comprobante/);
  });

  it('una imagen que no es un comprobante o un archivo ilegible: tampoco; cada uno con lo que hay que pedirle', async () => {
    for (const [archivo, pide] of [
      ['otro', /no es un comprobante de pago.*no lo trates como un pago/],
      ['ilegible', /no se pudo abrir.*reenvíe como foto o captura de pantalla/],
    ] as const) {
      const t = await conversacion().turno('[El cliente envió una foto: x]', [APLICAR, fin('Entendido 🌸')], { archivoDelTurno: archivo });
      assert.equal(t.r!.escalar, false, archivo);
      assert.match(String(resultadoDe(t.modelo.vistas, 'aplicar_servicio')!['motivo']), pide);
    }
  });

  it('con el comprobante (leído o sin poder mirarlo): pasa a una persona con la etiqueta, como ', async () => {
    for (const archivo of ['comprobante', 'sin_leer'] as const) {
      const t = await conversacion().turno(['ya pagué', '[El cliente envió una foto: Comprobante de una transferencia por $ 50.000.]'], [APLICAR, fin('Recibí tu comprobante 🌸 El equipo lo verifica.')], { archivoDelTurno: archivo });
      const r = t.r!;
      assert.equal(r.escalar, true, archivo);
      assert.equal(r.motivo, 'servicio:comprobante-pago');
      assert.ok(r.flags.includes('etiqueta:pago-por-verificar'));
    }
  });
});


// ───────────────────────── 7. Lote 3: fotos sin leer, sin bucles, y documentos de oficina ─────────────────────────

/** Un ZIP mínimo (deflate), como los DOCX y XLSX. */
function zip(entradas: Record<string, string | Uint8Array>): Uint8Array {
  const locales: Buffer[] = [];
  const centrales: Buffer[] = [];
  let desde = 0;
  for (const [nombre, contenido] of Object.entries(entradas)) {
    const datos = typeof contenido === 'string' ? Buffer.from(contenido, 'utf8') : Buffer.from(contenido);
    const comprimido = deflateRawSync(datos);
    const n = Buffer.from(nombre, 'utf8');
    const crc = crc32(datos) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comprimido.length, 18);
    local.writeUInt32LE(datos.length, 22);
    local.writeUInt16LE(n.length, 26);
    locales.push(local, n, comprimido);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comprimido.length, 20);
    central.writeUInt32LE(datos.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(desde, 42);
    centrales.push(central, n);
    desde += 30 + n.length + comprimido.length;
  }
  const dir = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(Object.keys(entradas).length, 8);
  fin.writeUInt16LE(Object.keys(entradas).length, 10);
  fin.writeUInt32LE(dir.length, 12);
  fin.writeUInt32LE(desde, 16);
  return new Uint8Array(Buffer.concat([...locales, dir, fin]));
}
const W = (cuerpo: string) => `<?xml version="1.0"?><w:document xmlns:w="w"><w:body>${cuerpo}</w:body></w:document>`;
const parrafo = (...t: string[]) => `<w:p>${t.map((x) => (x === '\t' ? '<w:r><w:tab/></w:r>' : `<w:r><w:t xml:space="preserve">${x}</w:t></w:r>`)).join('')}</w:p>`;
const DOCX = zip({
  '[Content_Types].xml': '<Types/>',
  'word/document.xml': W(parrafo('Transferencia exitosa') + parrafo('Valor: $ 50.000', '\t', 'Ref. M0000123') + parrafo('Para: Negocio Ejemplo &amp; Cia')),
});
const DOCX_SOLO_IMAGEN = zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': W('<w:p/>'), 'word/media/image1.png': PNG });
const XLSX = zip({
  '[Content_Types].xml': '<Types/>',
  'xl/workbook.xml': '<workbook><sheets><sheet name="Pagos" sheetId="1" r:id="rId1"/><sheet name="Otra" sheetId="2" r:id="rId2"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId2" Target="worksheets/sheet2.xml"/><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Concepto</t></si><si><t>Valor</t></si><si><r><t>Abono </t></r><r><t>asesoría</t></r></si></sst>',
  'xl/worksheets/sheet1.xml':
    '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>50000</v></c><c r="D2" t="inlineStr"><is><t>Ref. M0000123</t></is></c></row></sheetData></worksheet>',
  'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>NO DEBE SALIR</t></is></c></row></sheetData></worksheet>',
});
/** Un CSV de Excel en español (Windows-1252, separado por punto y coma). */
const CSV = new Uint8Array(Buffer.from('Fecha;Concepto;Valor\r\n2026-11-24;Abono asesoría;50000\r\n', 'latin1'));
/** Un PDF de varias páginas con texto (cada página, sus líneas). */
function pdfDePaginas(paginas: readonly (readonly string[])[]): Uint8Array {
  const n = paginas.length;
  const objetos: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${paginas.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${n} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  paginas.forEach((lineas, i) => {
    const contenido = lineas.map((l, j) => `BT /F1 11 Tf 20 ${180 - j * 16} Td (${l}) Tj ET`).join('\n');
    objetos.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    objetos.push(`<< /Length ${contenido.length} >>\nstream\n${contenido}\nendstream`);
  });
  let salida = '%PDF-1.4\n';
  const desplazamientos: number[] = [];
  objetos.forEach((o, i) => {
    desplazamientos.push(salida.length);
    salida += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = salida.length;
  salida += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n${desplazamientos.map((d) => `${String(d).padStart(10, '0')} 00000 n \n`).join('')}`;
  salida += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(salida, 'latin1'));
}

describe('Lote 3 · 1. documentos: PDF de varias páginas, Word, Excel y CSV (su texto)', () => {
  it('Word y Excel se reconocen por su índice ZIP; un CSV, solo si lo declara (no tiene firma)', () => {
    assert.equal(formatoDeArchivo(DOCX), FORMATO_DOCX);
    assert.equal(formatoDeArchivo(XLSX), FORMATO_XLSX);
    assert.equal(formatoDeArchivo(CSV), null);
    assert.equal(formatoDeArchivo(CSV, 'text/csv'), FORMATO_CSV);
    assert.equal(formatoDeArchivo(CSV, 'csv'), FORMATO_CSV);
    assert.equal(formatoDeArchivo(PNG, 'text/csv'), 'image/png', 'los bytes mandan');
    assert.equal(formatoDeArchivo(WORD), null, 'un ZIP roto no es un Word');
  });

  it('Word → su texto (párrafos, tabuladores y entidades); sin texto, la imagen pegada tal cual', async () => {
    const r = await prepararParaVision(DOCX);
    assert.ok(r.tipo === 'texto' && r.original === FORMATO_DOCX, JSON.stringify(r));
    if (r.tipo !== 'texto') return;
    assert.deepEqual(r.texto.split('\n'), ['Transferencia exitosa', 'Valor: $ 50.000 Ref. M0000123', 'Para: Negocio Ejemplo & Cia']);
    const img = await prepararParaVision(DOCX_SOLO_IMAGEN);
    assert.ok(img.tipo === 'imagen' && img.formato === 'image/png' && img.original === FORMATO_DOCX, JSON.stringify({ ...img, datos: undefined }));
    if (img.tipo === 'imagen') assert.deepEqual(img.datos, PNG);
  });

  it('Excel → la primera hoja (por su relación, no por el orden), una fila por renglón y las celdas con « | »', async () => {
    const r = await prepararParaVision(XLSX);
    assert.ok(r.tipo === 'texto' && r.original === FORMATO_XLSX, JSON.stringify(r));
    if (r.tipo !== 'texto') return;
    assert.deepEqual(r.texto.split('\n'), ['Concepto | Valor', 'Abono asesoría | 50000 | | Ref. M0000123']);
    assert.ok(!r.texto.includes('NO DEBE SALIR'));
  });

  it('CSV de Excel en español (Windows-1252) → su texto, con la tilde bien', async () => {
    const r = await prepararParaVision(CSV, { pista: 'text/csv' });
    assert.ok(r.tipo === 'texto' && r.original === FORMATO_CSV, JSON.stringify(r));
    if (r.tipo === 'texto') assert.deepEqual(r.texto.split('\n'), ['Fecha;Concepto;Valor', '2026-11-24;Abono asesoría;50000']);
  });

  it('PDF de varias páginas: el texto de las 5 primeras (con su número), con tope de caracteres', async () => {
    const r = await prepararParaVision(pdfDePaginas([['Comprobante de pago'], ['Valor: $ 50.000'], ['Ref. M0000123'], ['Pagina cuatro'], ['Pagina cinco'], ['Pagina seis NO']]));
    assert.ok(r.tipo === 'texto', JSON.stringify(r));
    if (r.tipo !== 'texto') return;
    for (const t of ['— página 1 —', 'Comprobante de pago', '— página 2 —', 'Valor: $ 50.000', 'Ref. M0000123', 'Pagina cinco']) assert.ok(r.texto.includes(t), `${t} en «${r.texto}»`);
    assert.ok(!r.texto.includes('Pagina seis'), 'la sexta página no');
    const larga = await prepararParaVision(pdfDePaginas(Array.from({ length: 5 }, (_, i) => Array.from({ length: 10 }, (_, j) => `Linea ${i}-${j} ${'x'.repeat(200)}`))));
    assert.ok(larga.tipo === 'texto' && larga.texto.length <= TEXTO_DOCUMENTO_MAX, String(larga.tipo === 'texto' && larga.texto.length));
  });

  for (const [nombre, archivo, tipo, que] of [
    ['Word', DOCX, FORMATO_DOCX, 'un documento de Word'],
    ['Excel', XLSX, FORMATO_XLSX, 'una hoja de Excel'],
    ['CSV', CSV, 'text/csv', 'un archivo CSV'],
  ] as const) {
    it(`${nombre} como documento: el modelo lee su texto con la instrucción de los documentos y el comprobante sale como uno`, async () => {
      const r = leida(await lector(archivo).leer(`m-doc-${nombre}`, { url: `${URL_ADJUNTO}.x`, tipo, bytes: archivo.byteLength, documento: true }));
      const visto = loQueVioElModelo();
      assert.equal(visto.imagen, null);
      assert.equal(visto.sistema, INSTRUCCION_VISION_PDF);
      assert.match(visto.texto!, new RegExp(`^Responde solo con el JSON sobre este ${que.split(' ').slice(1).join(' ')} que envió el cliente`));
      assert.match(visto.texto!, /M0000123|50000|50\.000/);
      assert.match(r.texto, new RegExp(`^\\[El cliente envió ${que}: `));
      assert.equal(r.tipo, 'comprobante_pago');
      assert.equal(r.requierePersona, true);
    });
  }

  it('un Excel con el comprobante, en el paso del pago: pasa a una persona con lo leído (como una foto)', async () => {
    const r = await correrConCola('defecto', [{ ...SOLO_ARCHIVO[0]!, foto: { tipo: FORMATO_XLSX, bytes: XLSX.byteLength } }], { vision: lector(XLSX), acciones: [pasoDelPago] });
    assert.equal(gateway.estado.peticiones.length, 1);
    assert.deepEqual(r.turnos.map((t) => t.resultado), [{ estado: 'escalado', motivo: MOTIVO_FOTO_A_PERSONA }]);
    assert.match(notas(r)[0] ?? '', /comprobante de pago/);
  });
});

describe('Lote 3 · 2. foto sin leer: nunca «no pude abrir la foto» por la regla, sin bucles y, en el pago, el protocolo', () => {
  it('el aviso al modelo: una foto que no se abre no «falló» ni se pide escribirla; en el pago, el protocolo del comprobante', () => {
    for (const tipos of [['image'], ['file'], ['image', 'file']]) {
      const aviso = avisoDeAdjunto(tipos);
      assert.equal(aviso, AVISO_ARCHIVO_SIN_ABRIR);
      assert.doesNotMatch(aviso, /no se pudo ver|no lo puedes abrir: pídele/);
      assert.match(aviso, /no digas que no pudiste abrirlo.*no le pidas que lo reenvíe ni que te lo escriba/);
      assert.equal(avisoDeAdjunto(tipos, 'pago'), AVISO_COMPROBANTE_SIN_LEER);
    }
    assert.match(AVISO_COMPROBANTE_SIN_LEER, /aplica el servicio del comprobante de pago.*No le pidas que lo reenvíe/);
    assert.match(avisoDeAdjunto(['image', 'video']), /una foto y un video; no lo puedes abrir/);
  });

  it('las marcas del agente con IA también dejan la conversación en el paso del pago (la 5373)', () => {
    for (const f of [FLAG_HABLA_DE_PAGO, 'traspaso:pago_sin_comprobante', 'traspaso:medios_de_pago_se_responde', 'cerebro:servicio=comprobante-pago']) assert.ok(FLAGS_DE_PAGO.includes(f), f);
  });

  it('con el cerebro: hablar de un pago deja su marca; el aviso de una foto sin abrir, no; un archivo ilegible deja la suya', async () => {
    const pago = await conversacion().turno('¿cómo pago la asesoría?', [fin('Puedes pagarla por Nequi o en el negocio 🌸 Cuando la pagues, me envías el comprobante por aquí.')]);
    assert.ok(pago.r!.flags.includes(FLAG_HABLA_DE_PAGO), pago.r!.flags.join(','));
    const foto = await conversacion().turno(AVISO_ARCHIVO_SIN_ABRIR, [fin('¡Gracias por enviarla! 🌸 ¿Qué te gustaría consultar?')], { archivoDelTurno: 'sin_leer' });
    assert.ok(!foto.r!.flags.includes(FLAG_HABLA_DE_PAGO), foto.r!.flags.join(','));
    const ilegible = await conversacion().turno(MARCA_ARCHIVO_ILEGIBLE, [fin('No pude abrir el archivo 🌸 ¿Me lo reenvías como foto o captura?')], { archivoDelTurno: 'ilegible' });
    assert.ok(ilegible.r!.flags.includes(FLAG_ARCHIVO_ILEGIBLE), ilegible.r!.flags.join(','));
  });

  it('en el paso del pago, si la foto no se pudo bajar (fallo nuestro): no se le pide reenviarla; va el protocolo (pasa a una persona)', async () => {
    const v = lector(JPEG);
    (v as unknown as { chatwoot: PuertoChatwoot }).chatwoot = {
      descargarAdjunto: async () => {
        throw new ErrorDependencia('chatwoot', '500 al descargar el adjunto', 500);
      },
    } as unknown as PuertoChatwoot;
    const r = await correrConCola('defecto', SOLO_ARCHIVO, { vision: v, acciones: [pasoDelPago] });
    assert.equal(gateway.estado.peticiones.length, 0);
    assert.equal(r.turnos[0]!.resultado.estado, 'escalado');
    assert.ok(abrio(r), 'pasa a una persona');
    assert.ok(!enviados(r).some((t) => t.includes(TEXTO_REENVIAR_ARCHIVO)), enviados(r).join(' | '));
    assert.match(notas(r).join('\n'), /comprobante de pago\): no se pudo abrir; está en la conversación/);
    assert.ok(filaDelArchivo(r).flags.includes(FLAG_FOTO_SIN_LEER), filaDelArchivo(r).flags.join(','));
  });

  it('ilegible por segunda vez en 24 h: no se le vuelve a pedir que lo reenvíe (sin bucles); va el protocolo', async () => {
    const yaPedido: AccionSimulada = {
      enMs: Date.parse('2026-10-26T15:05:00Z'),
      hacer: async (m) => {
        await m.db.query(`INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, flags) VALUES ($1, $2, '9287', 'enviado', $3::jsonb)`, [
          randomUUID(),
          ID_PASO_DEL_PAGO,
          JSON.stringify([FLAG_PIDE_COMPROBANTE, FLAG_ARCHIVO_ILEGIBLE]),
        ]);
      },
    };
    const r = await correrConCola('defecto', CON_PIE_DE_PAGO, { vision: lector(WORD), acciones: [yaPedido] });
    assert.equal(gateway.estado.peticiones.length, 0);
    assert.ok(!enviados(r).some((t) => t.includes(TEXTO_REENVIAR_ARCHIVO)), enviados(r).join(' | '));
    assert.ok(!JSON.stringify(r.m.peticiones).includes(MARCA_ARCHIVO_ILEGIBLE));
    assert.equal(r.turnos[0]!.resultado.estado, 'escalado');
    assert.ok(abrio(r));
    assert.ok(filaDelArchivo(r).flags.includes(FLAG_FOTO_SIN_LEER), filaDelArchivo(r).flags.join(','));
  });
});
