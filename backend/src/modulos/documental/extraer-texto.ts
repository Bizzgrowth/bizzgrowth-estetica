import { Worker } from 'worker_threads';
import { PAGINAS_MAXIMAS_LECTURA, TAMANO_MAXIMO_DOCUMENTO, TIPO_ARCHIVO_DOCX, type TipoArchivoDocumento } from '../../comun/contratos';
import { limpiarTextoLeido, sinTextoLegible } from './reglas-documental';

/** Tiempo máximo para leer un archivo; pasado, se corta el hilo y queda en error. */
export const TIEMPO_MAXIMO_LECTURA_MS = 90_000;
/** Memoria máxima del hilo que lee (MB). El worker de producción tiene 512 MB en total. */
export const MEMORIA_MAXIMA_LECTURA_MB = 192;

export type ResultadoLectura =
  | { estado: 'leido'; texto: string; paginas: number | null; detalle: string | null }
  | { estado: 'sin_texto'; paginas: number | null; detalle: string }
  | { estado: 'error'; detalle: string };

export interface OpcionesLectura {
  paginasMaximas?: number;
  tiempoMaximoMs?: number;
}

/** Lo que devuelve el hilo: el texto en bruto o el error con su nombre (`PasswordException`, `InvalidPDFException`…). */
type MensajeHilo =
  | { ok: true; texto: string; paginas: number | null; leidas: number | null }
  | { ok: false; nombre: string; mensaje: string };

/**
 * Código del hilo que lee. Va como texto (`eval`) para que funcione igual compilado que con tsx; las rutas de
 * unpdf y de mammoth llegan resueltas desde aquí. pdf.js (el que trae unpdf): sin `eval`, sin XFA, sin fuentes del
 * sistema ni del navegador y solo con los avisos de error; se lee página a página y se suelta cada una.
 */
const CODIGO_HILO = `
const { parentPort, workerData } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
(async () => {
  const { tipo, bytes, paginasMaximas, rutaPdf, rutaMammoth } = workerData;
  try {
    if (tipo === 'application/pdf') {
      const { getDocumentProxy } = await import(pathToFileURL(rutaPdf).href);
      const documento = await getDocumentProxy(bytes, {
        isEvalSupported: false, enableXfa: false, disableFontFace: true, useSystemFonts: false,
        useWorkerFetch: false, stopAtErrors: false, verbosity: 0,
      });
      const paginas = documento.numPages;
      const leidas = Math.min(paginas, paginasMaximas);
      const partes = [];
      for (let n = 1; n <= leidas; n++) {
        const pagina = await documento.getPage(n);
        const contenido = await pagina.getTextContent();
        partes.push(contenido.items.map(i => (typeof i.str === 'string' ? i.str + (i.hasEOL ? '\\n' : '') : '')).join(''));
        pagina.cleanup();
      }
      if (documento.loadingTask) await documento.loadingTask.destroy();
      parentPort.postMessage({ ok: true, texto: partes.join('\\n\\n'), paginas, leidas });
    } else {
      const mammoth = require(rutaMammoth);
      const resultado = await mammoth.extractRawText({ buffer: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) });
      parentPort.postMessage({ ok: true, texto: String(resultado.value || ''), paginas: null, leidas: null });
    }
  } catch (error) {
    parentPort.postMessage({ ok: false, nombre: String((error && error.name) || 'Error'), mensaje: String((error && error.message) || error).slice(0, 200) });
  }
})();
`;

let rutas: { rutaPdf: string; rutaMammoth: string } | null = null;
function rutasLibrerias(): { rutaPdf: string; rutaMammoth: string } {
  rutas ??= {
    rutaPdf: require.resolve('unpdf'),
    rutaMammoth: require.resolve('mammoth'),
  };
  return rutas;
}

/** El motivo de un error de lectura, en palabras de la pantalla. */
export function motivoError(nombre: string): string {
  if (nombre === 'PasswordException') return 'El PDF tiene clave: no se puede leer su texto.';
  if (nombre === 'InvalidPDFException' || nombre === 'FormatError') return 'El archivo está dañado o no es un PDF válido.';
  return 'No pudimos leer el texto de este archivo.';
}

/** Corre el hilo con tope de tiempo y de memoria. Nunca lanza: un fallo vuelve como mensaje de error. */
function enHilo(tipo: TipoArchivoDocumento, bytes: Uint8Array, paginasMaximas: number, tiempoMaximoMs: number): Promise<MensajeHilo> {
  return new Promise(resolver => {
    let terminado = false;
    const fin = (mensaje: MensajeHilo): void => {
      if (terminado) return;
      terminado = true;
      clearTimeout(reloj);
      void hilo.terminate();
      resolver(mensaje);
    };
    let hilo: Worker;
    try {
      hilo = new Worker(CODIGO_HILO, {
        eval: true,
        workerData: { tipo, bytes, paginasMaximas, ...rutasLibrerias() },
        resourceLimits: { maxOldGenerationSizeMb: MEMORIA_MAXIMA_LECTURA_MB, maxYoungGenerationSizeMb: 32 },
        stdout: true,
        stderr: true,
      });
    } catch (error) {
      resolver({ ok: false, nombre: 'Error', mensaje: (error as Error).message });
      return;
    }
    // Lo que el hilo escribe en consola (avisos de pdf.js) no sale al registro: podría llevar trozos del documento.
    hilo.stdout.resume();
    hilo.stderr.resume();
    const reloj = setTimeout(() => fin({ ok: false, nombre: 'Tiempo', mensaje: 'tiempo agotado' }), tiempoMaximoMs);
    hilo.once('message', (mensaje: MensajeHilo) => fin(mensaje));
    hilo.once('error', (error: Error & { code?: string }) =>
      fin({ ok: false, nombre: error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'Memoria' : 'Error', mensaje: error.message }),
    );
    hilo.once('exit', () => fin({ ok: false, nombre: 'Error', mensaje: 'el hilo terminó sin respuesta' }));
  });
}

/**
 * Lee el texto de un PDF (pdf.js de Mozilla, empaquetado por unpdf: la misma librería que usa el agente) o de un Word
 * .docx (mammoth), en un hilo aparte con tope de tiempo ({@link TIEMPO_MAXIMO_LECTURA_MS}), de memoria
 * ({@link MEMORIA_MAXIMA_LECTURA_MB} MB), de tamaño (el de la carga, 10 MB) y de páginas ({@link PAGINAS_MAXIMAS_LECTURA}):
 * un archivo malicioso o enorme no tumba el proceso. Todo ocurre en el servidor del CRM, sin servicios externos. Sin
 * OCR: un PDF escaneado queda `sin_texto`.
 */
export async function extraerTexto(tipo: TipoArchivoDocumento, bytes: Uint8Array, opciones: OpcionesLectura = {}): Promise<ResultadoLectura> {
  if (tipo !== 'application/pdf' && tipo !== TIPO_ARCHIVO_DOCX) return { estado: 'error', detalle: 'Este tipo de archivo no tiene texto que leer.' };
  if (bytes.length > TAMANO_MAXIMO_DOCUMENTO) return { estado: 'error', detalle: 'El archivo pesa más de 10 MB.' };
  const paginasMaximas = opciones.paginasMaximas ?? PAGINAS_MAXIMAS_LECTURA;
  const mensaje = await enHilo(tipo, new Uint8Array(bytes), paginasMaximas, opciones.tiempoMaximoMs ?? TIEMPO_MAXIMO_LECTURA_MS);
  if (!mensaje.ok) {
    if (mensaje.nombre === 'Tiempo') return { estado: 'error', detalle: 'El archivo tardó demasiado en leerse.' };
    if (mensaje.nombre === 'Memoria') return { estado: 'error', detalle: 'El archivo es demasiado pesado para leer su texto.' };
    return { estado: 'error', detalle: motivoError(mensaje.nombre) };
  }
  const texto = limpiarTextoLeido(mensaje.texto);
  const parcial =
    mensaje.paginas !== null && mensaje.leidas !== null && mensaje.leidas < mensaje.paginas
      ? `Se leyeron las primeras ${mensaje.leidas} de ${mensaje.paginas} páginas.`
      : null;
  if (tipo === 'application/pdf' && sinTextoLegible(texto, mensaje.leidas ?? 1)) {
    return { estado: 'sin_texto', paginas: mensaje.paginas, detalle: 'Sin texto legible (escaneado o imagen): solo se busca por sus datos.' };
  }
  return { estado: 'leido', texto, paginas: mensaje.paginas, detalle: parcial };
}
