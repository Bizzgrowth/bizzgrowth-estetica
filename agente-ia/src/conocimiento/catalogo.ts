/**
 * el catálogo cerrado de servicios.
 *
 * Fuente: `conocimiento/catalogo-servicios.json` (versionado), que es la hoja «Servicios - Profesionales» de
 * la revisión más los cinco servicios que siguen («Hoja + esos 5 siguen», respuesta del equipo a), con
 * la correspondencia nombre de la hoja ↔ tratamiento del clasificador (`clasificar.ts`). Sin profesionales y
 * sin precios.
 *
 *  · El agente solo agenda servicios del catálogo (`enCatalogo`).
 *  · La lista «no se realiza» (RB-014 y PR-023, VIGENTES) nunca inicia la agenda (`noSeRealizaEn`).
 *  · Lo que no está en ninguna de las dos (`fueraDeCatalogoEn`, una lista corta marcada como supuesto) se informa como
 *    no ofrecido; pasa a una persona solo si insiste en una validación excepcional.
 *
 * Es fontanería: reconoce por código; los textos los ponen las reglas del motor. Puro salvo la lectura
 * del archivo, una vez. Si el archivo falta, el catálogo queda vacío y el agente se comporta como antes (nada se
 * bloquea por catálogo): nunca tumba el proceso.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizarClasificador, tratamientosEn } from './clasificar';

export const ARCHIVO_CATALOGO = 'catalogo-servicios.json';

export interface FilaCatalogo {
  codigo: string | null;
  servicio: string | null;
  grupo: string;
  area: string;
  es_asesoria: boolean;
  tratamientos: string[];
}

export interface NoSeRealiza {
  id: string;
  nombre: string;
  tratamientos?: string[];
  patron?: string;
  alternativa?: string;
  fuente: string;
}

export interface FueraDeCatalogo {
  id: string;
  patron: string;
  fuente: string;
}

export interface CatalogoServicios {
  version: string;
  fuente: string;
  hoja: FilaCatalogo[];
  adicionales: { tratamiento: string; nombre: string; fuente: string }[];
  no_se_realiza: NoSeRealiza[];
  fuera_de_catalogo: FueraDeCatalogo[];
}

const VACIO: CatalogoServicios = { version: 'sin-catalogo', fuente: '', hoja: [], adicionales: [], no_se_realiza: [], fuera_de_catalogo: [] };

/** Dónde puede estar el archivo: junto al proceso (imagen: /srv/agente-ia) o junto al código (pruebas). */
function rutaDelCatalogo(): string | null {
  const candidatas = [join(process.cwd(), 'conocimiento', ARCHIVO_CATALOGO), join(__dirname, '..', '..', 'conocimiento', ARCHIVO_CATALOGO)];
  return candidatas.find((r) => existsSync(r)) ?? null;
}

let cargado: CatalogoServicios | null = null;

/** El catálogo (leído una vez). Vacío si el archivo falta o no se puede leer. */
export function catalogo(): CatalogoServicios {
  if (cargado) return cargado;
  const ruta = rutaDelCatalogo();
  try {
    cargado = ruta ? (JSON.parse(readFileSync(ruta, 'utf8')) as CatalogoServicios) : VACIO;
  } catch {
    cargado = VACIO;
  }
  return cargado;
}

let indice: { de: CatalogoServicios; ids: Set<string>; no: { item: NoSeRealiza; rx: RegExp | null }[]; fuera: { item: FueraDeCatalogo; rx: RegExp }[] } | null = null;
function indiceDe(c: CatalogoServicios) {
  if (indice && indice.de === c) return indice;
  const ids = new Set<string>([...c.hoja.flatMap((f) => f.tratamientos), ...c.adicionales.map((a) => a.tratamiento)]);
  const no = c.no_se_realiza.map((item) => ({ item, rx: item.patron ? new RegExp(item.patron) : null }));
  const fuera = c.fuera_de_catalogo.map((item) => ({ item, rx: new RegExp(item.patron) }));
  indice = { de: c, ids, no, fuera };
  return indice;
}

/** ¿Está este servicio del clasificador en el catálogo (la hoja o los cinco que siguen)? */
export function enCatalogo(tratamiento: string): boolean {
  return indiceDe(catalogo()).ids.has(tratamiento);
}

/** ¿Es un servicio de la lista «no se realiza»? */
export function esNoRealizado(tratamiento: string): boolean {
  return indiceDe(catalogo()).no.some(({ item }) => (item.tratamientos ?? []).includes(tratamiento));
}

/**
 * Lo que el texto pide de la lista «no se realiza», o `null`. Una frase concreta de la lista (los plan completo, el
 * plan base en glúteos) manda siempre; un servicio del clasificador de la lista, solo si el texto no nombra
 * además uno del catálogo («tengo un contrato anterior, ¿puedo contratar el plan premium?» pregunta por el plan premium).
 */
export function noSeRealizaEn(texto: string): NoSeRealiza | null {
  const ix = indiceDe(catalogo());
  const n = normalizarClasificador(texto);
  const porFrase = ix.no.find(({ rx }) => rx !== null && rx.test(n));
  if (porFrase) return porFrase.item;
  const nombrados = tratamientosEn(texto);
  // A1b (EVAL-REV): la zona no es un servicio del catálogo. «Plan integral en el abdomen» nombraba también
  // los servicios corporales (por «abdomen») y por eso no se decía que el plan integral no se hace. La zona se quita solo
  // para mirar el catálogo: «plan integral completo» se reconoce como plan integral justamente por ella.
  if (tratamientosEn(n.replace(ZONAS_DEL_CUERPO, ' ')).some((t) => ix.ids.has(t) && t !== 'total-face')) return null;
  return ix.no.find(({ item }) => (item.tratamientos ?? []).some((t) => nombrados.includes(t)))?.item ?? null;
}

/** Palabras de zona que el clasificador lee como tratamientos corporales: no cuentan para «no se realiza» (A1b). */
const ZONAS_DEL_CUERPO = /\b(?:abdomen|abdominal(?:es)?|estomago|barriga)\b/g;

/** Lo que el texto nombra fuera del catálogo y de «no se realiza» (la lista corta del archivo), o `null`. */
export function fueraDeCatalogoEn(texto: string): FueraDeCatalogo | null {
  const ix = indiceDe(catalogo());
  const n = normalizarClasificador(texto);
  return ix.fuera.find(({ rx }) => rx.test(n))?.item ?? null;
}

/** Los tratamientos del texto que se pueden agendar (del catálogo), en el orden de `tratamientosEn`. */
export function tratamientosAgendables(texto: string): string[] {
  const ix = indiceDe(catalogo());
  // Sin catálogo cargado, como antes (todo lo que reconoce el clasificador).
  if (!ix.ids.size) return tratamientosEn(texto);
  return tratamientosEn(texto).filter((t) => ix.ids.has(t));
}
