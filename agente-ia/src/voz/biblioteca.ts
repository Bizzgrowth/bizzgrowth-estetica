import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Configuracion } from '../nucleo/configuracion';
import { duracionOggSegundos, esOggOpusMono, TEMAS_BIBLIOTECA, VOZ_MAX_BYTES, type TemaBiblioteca } from './voz';

/**
 * Biblioteca de audios aprobados de las asesoras.
 *
 * El equipo: «si ya las empleadas han grabado audios y explicado cada servicio, ¿por qué
 * no reenviamos el mismo audio explicando?». Cuando la respuesta del agente explica un tema que tiene un
 * audio aprobado, sale ESE audio en vez de la voz sintética (`Voz.notaDelTurno`). Apagada por defecto
 * (`AGENTE_AUDIOS_BIBLIOTECA`).
 *
 * El manifiesto (`AGENTE_AUDIOS_MANIFIESTO`, fuera del repo: los audios llevan la voz de las empleadas) es
 *   {version, temas: {<tema>: {archivo, sha256, duracion_s, texto, aprobado_por, aprobado_en}}}
 * con `archivo` relativo a la carpeta del manifiesto. Al arrancar se valida cada entrada y cada archivo:
 * tema conocido, aprobado por una persona (`aprobado_por` y `aprobado_en`), sin precio, fecha ni marca de
 * dato en su texto, archivo dentro de la carpeta, OGG/Opus mono (lo que WhatsApp exige a una nota de voz) y
 * con el sha256 del manifiesto. Lo que no cumple se ignora con un aviso y nunca se manda. Al enviar se
 * vuelve a comprobar el sha256: un archivo cambiado después del arranque tampoco sale.
 *
 * Los logs no llevan el texto de los audios (solo temas, rutas y cifras).
 */

/** Una entrada del manifiesto tal como se escribe (lo que exporta la hoja de revisión). */
export interface EntradaManifiesto {
  archivo: string;
  sha256: string;
  duracion_s: number;
  texto: string;
  aprobado_por: string | null;
  aprobado_en: string | null;
}

/** Un audio que pasó la validación del manifiesto (falta comprobar el archivo). */
export interface AudioAprobado {
  tema: TemaBiblioteca;
  /** Ruta absoluta, dentro de la carpeta del manifiesto. */
  ruta: string;
  /** la carpeta del manifiesto (absoluta), para comprobar el destino real de un enlace simbólico. */
  carpeta: string;
  sha256: string;
  duracionS: number;
  aprobadoPor: string;
  aprobadoEn: string;
}

/** Duración aceptada de un audio de la biblioteca (segundos). */
export const DURACION_MIN_S = 3;
export const DURACION_MAX_S = 180;
/** Lo que un audio reutilizable no puede decir (el texto lo transcribió una máquina: es una defensa más). */
const TEXTO_NO_REUTILIZABLE = /\[[A-Z]+\]|\$\s?\d|\b\d{1,3}(\.\d{3})+\b|\bpesos\b|\d+\s?%|\bdescuento|\bpromoci[oó]n|\bgratis\b|\b(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|ma[ñn]ana|hoy)\b/i;

const esTema = (x: string): x is TemaBiblioteca => Object.prototype.hasOwnProperty.call(TEMAS_BIBLIOTECA, x);
const texto = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : null);

/**
 * Pura: valida la forma del manifiesto y devuelve las entradas usables (con la ruta resuelta) y un aviso por
 * cada una que se ignora. No lee los audios.
 */
export function leerManifiesto(json: unknown, carpeta: string): { aprobados: AudioAprobado[]; avisos: string[] } {
  const avisos: string[] = [];
  const raiz = json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  if (!raiz || (typeof raiz['version'] !== 'number' && typeof raiz['version'] !== 'string')) {
    return { aprobados: [], avisos: ['el manifiesto no es un objeto con «version»: no se usa ningún audio'] };
  }
  const temas = raiz['temas'];
  if (!temas || typeof temas !== 'object' || Array.isArray(temas)) {
    return { aprobados: [], avisos: ['el manifiesto no tiene «temas»: no se usa ningún audio'] };
  }
  const base = resolve(carpeta);
  const aprobados: AudioAprobado[] = [];
  for (const [tema, valor] of Object.entries(temas as Record<string, unknown>)) {
    const e = valor && typeof valor === 'object' ? (valor as Partial<Record<keyof EntradaManifiesto, unknown>>) : {};
    const ignorar = (porque: string) => avisos.push(`tema «${tema.slice(0, 40)}» ignorado: ${porque}`);
    if (!esTema(tema)) {
      ignorar(`no es un tema de la biblioteca (${Object.keys(TEMAS_BIBLIOTECA).join(', ')})`);
      continue;
    }
    const archivo = texto(e.archivo);
    const sha = texto(e.sha256)?.toLowerCase() ?? null;
    const duracion = e.duracion_s;
    const dicho = texto(e.texto);
    const por = texto(e.aprobado_por);
    const en = texto(e.aprobado_en);
    if (!por || !en || /\[EJEMPLO\]/i.test(por)) {
      ignorar('sin aprobar (falta aprobado_por o aprobado_en)');
      continue;
    }
    if (Number.isNaN(Date.parse(en))) {
      ignorar('aprobado_en no es una fecha');
      continue;
    }
    if (!archivo || isAbsolute(archivo)) {
      ignorar('archivo vacío o con ruta absoluta (va relativo a la carpeta del manifiesto)');
      continue;
    }
    const ruta = resolve(base, archivo);
    const desdeBase = relative(base, ruta);
    if (desdeBase.startsWith('..') || isAbsolute(desdeBase) || desdeBase.split(sep).includes('..')) {
      ignorar('el archivo sale de la carpeta del manifiesto');
      continue;
    }
    if (!sha || !/^[0-9a-f]{64}$/.test(sha)) {
      ignorar('sha256 ausente o mal escrito');
      continue;
    }
    if (typeof duracion !== 'number' || !Number.isFinite(duracion) || duracion < DURACION_MIN_S || duracion > DURACION_MAX_S) {
      ignorar(`duracion_s fuera de ${DURACION_MIN_S}–${DURACION_MAX_S} s`);
      continue;
    }
    if (!dicho) {
      ignorar('sin el texto del audio');
      continue;
    }
    if (TEXTO_NO_REUTILIZABLE.test(dicho)) {
      ignorar('su texto lleva un precio, una promoción, un día o una marca de dato');
      continue;
    }
    aprobados.push({ tema, ruta, carpeta: base, sha256: sha, duracionS: duracion, aprobadoPor: por, aprobadoEn: en });
  }
  return { aprobados, avisos };
}

/** El sha256 de unos bytes, en hexadecimal. */
export function sha256De(datos: Uint8Array): string {
  return createHash('sha256').update(datos).digest('hex');
}

/**
 * la ruta real del archivo (siguiendo enlaces simbólicos, también de carpetas intermedias)
 * si sigue dentro de la carpeta real del manifiesto; si no, el motivo. La comprobación de `leerManifiesto` es léxica:
 * un enlace `audios/x.ogg → ../fuera/secreto.ogg` la pasaba.
 */
export async function rutaReal(audio: Pick<AudioAprobado, 'ruta' | 'carpeta'>, real: (ruta: string) => Promise<string> = realpath): Promise<{ ruta: string } | { motivo: string }> {
  let carpeta: string;
  let archivo: string;
  try {
    carpeta = await real(audio.carpeta);
    archivo = await real(audio.ruta);
  } catch {
    return { motivo: 'el archivo no existe o no se puede leer' };
  }
  const desde = relative(carpeta, archivo);
  if (!desde || desde.startsWith('..') || isAbsolute(desde) || desde.split(sep).includes('..')) return { motivo: 'el archivo sale de la carpeta del manifiesto (enlace simbólico)' };
  return { ruta: archivo };
}

/**
 * Pura salvo la lectura (inyectable): ¿se puede mandar este archivo como el audio aprobado? Existe, está de verdad
 * dentro de la carpeta del manifiesto (`rutaReal`), cabe en una nota de voz, es OGG/Opus mono y su sha256 es el del
 * manifiesto. Devuelve los bytes o el motivo. Lee la ruta real (la ya comprobada).
 */
export async function comprobarAudio(
  audio: AudioAprobado,
  leer: (ruta: string) => Promise<Uint8Array> = readFile,
  real: (ruta: string) => Promise<string> = realpath,
): Promise<{ datos: Buffer } | { motivo: string }> {
  const destino = await rutaReal(audio, real);
  if ('motivo' in destino) return destino;
  let datos: Buffer;
  try {
    datos = Buffer.from(await leer(destino.ruta));
  } catch {
    return { motivo: 'el archivo no existe o no se puede leer' };
  }
  if (datos.length === 0 || datos.length > VOZ_MAX_BYTES) return { motivo: `el archivo tiene ${datos.length} bytes` };
  if (sha256De(datos) !== audio.sha256) return { motivo: 'su sha256 no es el del manifiesto' };
  if (!esOggOpusMono(datos)) return { motivo: 'no es OGG/Opus mono (lo que WhatsApp exige a una nota de voz)' };
  const segundos = duracionOggSegundos(datos);
  if (segundos !== null && Math.abs(segundos - audio.duracionS) > 2) return { motivo: `dura ${segundos.toFixed(1)} s y el manifiesto dice ${audio.duracionS} s` };
  return { datos };
}

/**
 * la biblioteca cargada. Con `AGENTE_AUDIOS_BIBLIOTECA=apagado` (por defecto) no lee nada y
 * `encendida` es falso: ningún audio sale. Nunca lanza: un manifiesto roto deja la biblioteca vacía.
 */
@Injectable()
export class BibliotecaAudios implements OnModuleInit {
  private readonly log = new Logger('BibliotecaAudios');
  /** Lectura de archivos (solo las pruebas la cambian). */
  leer: (ruta: string) => Promise<Uint8Array> = readFile;
  private validos = new Map<TemaBiblioteca, AudioAprobado>();

  constructor(private readonly configuracion: Configuracion) {}

  async onModuleInit(): Promise<void> {
    await this.cargar();
  }

  /** Pedida por el entorno (aunque no haya cargado ningún audio). */
  get encendida(): boolean {
    return this.configuracion.audios?.biblioteca === true;
  }

  /** Los temas con un audio aprobado y comprobado. */
  temas(): TemaBiblioteca[] {
    return [...this.validos.keys()];
  }

  tiene(tema: TemaBiblioteca): boolean {
    return this.encendida && this.validos.has(tema);
  }

  /** Lee el manifiesto y comprueba cada audio. Se puede volver a llamar (p. ej. tras instalar audios nuevos). */
  async cargar(): Promise<void> {
    this.validos = new Map();
    const c = this.configuracion.audios;
    if (!c?.biblioteca) return;
    if (!c.manifiesto) {
      // La configuración ya lo impide; queda por si llega una configuración parcial.
      this.log.warn('AGENTE_AUDIOS_BIBLIOTECA=encendido sin AGENTE_AUDIOS_MANIFIESTO: ningún audio de la biblioteca sale.');
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(Buffer.from(await this.leer(c.manifiesto)).toString('utf8'));
    } catch (error) {
      this.log.warn(`No se pudo leer el manifiesto de audios (${c.manifiesto}): ${String((error as Error)?.message ?? error).slice(0, 160)}. Ningún audio de la biblioteca sale.`);
      return;
    }
    const { aprobados, avisos } = leerManifiesto(json, dirname(c.manifiesto));
    for (const aviso of avisos) this.log.warn(`Biblioteca de audios: ${aviso}.`);
    for (const audio of aprobados) {
      const r = await comprobarAudio(audio, this.leer);
      if ('motivo' in r) this.log.warn(`Biblioteca de audios: tema «${audio.tema}» ignorado: ${r.motivo} (${audio.ruta}).`);
      else this.validos.set(audio.tema, audio);
    }
    this.log.log(`Biblioteca de audios encendida: ${this.validos.size} tema(s) con audio aprobado${this.validos.size ? ` (${this.temas().join(', ')})` : ''}.`);
  }

  /**
   * Los bytes del audio aprobado de `tema`, comprobados otra vez (sha256 y formato), o `null`: apagada, sin
   * audio para el tema, o el archivo cambió o desapareció después del arranque (entonces sale de la biblioteca).
   */
  async audio(tema: TemaBiblioteca): Promise<Buffer | null> {
    const aprobado = this.encendida ? this.validos.get(tema) : undefined;
    if (!aprobado) return null;
    const r = await comprobarAudio(aprobado, this.leer);
    if ('motivo' in r) {
      this.validos.delete(tema);
      this.log.warn(`Biblioteca de audios: tema «${tema}» retirado al enviarlo: ${r.motivo} (${aprobado.ruta}). No se manda.`);
      return null;
    }
    return r.datos;
  }
}
