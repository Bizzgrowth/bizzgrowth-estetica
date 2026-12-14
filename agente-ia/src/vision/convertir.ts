import { extname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { esDocumento, formatoDeArchivo, LADO_MAX_POR_DEFECTO, type FormatoArchivo, type FormatoDocumento } from './decodificar';

/*
 * ─── Comprobantes en cualquier formato: qué recibe el modelo de visión ────────────────────────
 *
 * JPEG, PNG, GIF y WebP van tal cual (los acepta el modelo). HEIC/HEIF, TIFF, BMP y PDF se convierten en un hilo aparte
 * (`convertir-hilo.ts`, con `decodificar.ts`): a JPEG o, un PDF con texto, a su texto. El hilo tiene plazo
 * (`PLAZO_CONVERSION_MS`) y tope de memoria; si se pasa, se termina. Nunca lanza: lo que no se puede convertir es un
 * `fallo` y el turno le pide al cliente que lo reenvíe como foto o captura (casos-turno.ts, `leerFoto`).
 */

/** Los formatos que el modelo de visión acepta tal cual (api-docs.deepseek.com/guides/vision). */
export const FORMATOS_DIRECTOS = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type FormatoDirecto = (typeof FORMATOS_DIRECTOS)[number];

/** Tope de la conversión (decodificar y codificar). Pasado, `fallo` («plazo»). Medido: un HEIC de 12 MP (4032×3024, 8,7 MB) tarda 6,4 s en la laptop cargada. */
export const PLAZO_CONVERSION_MS = 15_000;
/** Memoria del hilo de conversión (el montón de JS; la imagen decodificada va aparte y la limita `MAX_PIXELES`). */
const MEMORIA_HILO_MB = 256;

export type Preparado =
  | { tipo: 'imagen'; formato: FormatoDirecto; datos: Uint8Array; original: FormatoArchivo; convertido: boolean }
  | { tipo: 'texto'; texto: string; original: FormatoDocumento }
  | { tipo: 'fallo'; motivo: 'formato' | 'conversion' | 'plazo'; original: FormatoArchivo | null };

export interface OpcionesPreparar {
  plazoMs?: number;
  ladoMax?: number;
  /** el tipo declarado o la extensión (un CSV no tiene firma en sus bytes). */
  pista?: string | null;
}

/** ¿El modelo lo acepta tal cual? */
export function esDirecto(formato: FormatoArchivo | null): formato is FormatoDirecto {
  return formato !== null && (FORMATOS_DIRECTOS as readonly string[]).includes(formato);
}

/** Lo que se le manda al modelo de visión por este archivo. Nunca lanza. */
export async function prepararParaVision(datos: Uint8Array, opciones: OpcionesPreparar = {}): Promise<Preparado> {
  const original = formatoDeArchivo(datos, opciones.pista ?? null);
  if (!original) return { tipo: 'fallo', motivo: 'formato', original: null };
  if (esDirecto(original)) return { tipo: 'imagen', formato: original, datos, original, convertido: false };
  const r = await convertirEnHilo(original, datos, opciones.plazoMs ?? PLAZO_CONVERSION_MS, opciones.ladoMax ?? LADO_MAX_POR_DEFECTO);
  if (r.ok === false) return { tipo: 'fallo', motivo: r.plazo ? 'plazo' : 'conversion', original };
  if (r.tipo === 'texto') return esDocumento(original) ? { tipo: 'texto', texto: r.texto, original } : { tipo: 'fallo', motivo: 'conversion', original };
  return { tipo: 'imagen', formato: r.formato ?? 'image/jpeg', datos: r.datos, original, convertido: true };
}

type RespuestaHilo = { ok: true; tipo: 'imagen'; datos: Uint8Array; formato?: 'image/jpeg' | 'image/png' } | { ok: true; tipo: 'texto'; texto: string } | { ok: false; plazo?: boolean };

/**
 * El hilo: `convertir-hilo.js` junto a este en la imagen compilada. En las pruebas (`.ts` con tsx) el hilo no hereda la
 * resolución de tsx (Node 24 lo cargaría como ESM sin ella): se arranca con `tsx/cjs`, solo instalado para las pruebas.
 */
function crearHilo(): Worker {
  const opciones = { resourceLimits: { maxOldGenerationSizeMb: MEMORIA_HILO_MB } };
  const ext = extname(__filename) || '.js';
  const archivo = join(__dirname, `convertir-hilo${ext}`);
  if (ext !== '.ts') return new Worker(archivo, opciones);
  return new Worker(`require('tsx/cjs'); require(${JSON.stringify(archivo)});`, { ...opciones, eval: true });
}

function convertirEnHilo(formato: FormatoArchivo, datos: Uint8Array, plazoMs: number, ladoMax: number): Promise<RespuestaHilo> {
  return new Promise((resolver) => {
    let hecho = false;
    let hilo: Worker | null = null;
    const terminar = (r: RespuestaHilo) => {
      if (hecho) return;
      hecho = true;
      clearTimeout(reloj);
      resolver(r);
      void hilo?.terminate().catch(() => undefined);
    };
    const reloj = setTimeout(() => terminar({ ok: false, plazo: true }), plazoMs);
    try {
      hilo = crearHilo();
    } catch {
      terminar({ ok: false });
      return;
    }
    hilo.once('message', (m: unknown) => {
      const r = m as Record<string, unknown> | null;
      if (r?.['ok'] === true && r['tipo'] === 'imagen' && r['datos'] instanceof Uint8Array) terminar({ ok: true, tipo: 'imagen', datos: r['datos'], ...(r['formato'] === 'image/png' ? { formato: 'image/png' as const } : {}) });
      else if (r?.['ok'] === true && r['tipo'] === 'texto' && typeof r['texto'] === 'string') terminar({ ok: true, tipo: 'texto', texto: r['texto'] });
      else terminar({ ok: false });
    });
    hilo.once('error', () => terminar({ ok: false }));
    hilo.once('exit', () => terminar({ ok: false }));
    // Una copia: el hilo se queda con ella y la descarga original no se toca.
    const copia = new Uint8Array(datos);
    hilo.postMessage({ formato, datos: copia, ladoMax }, [copia.buffer]);
  });
}
