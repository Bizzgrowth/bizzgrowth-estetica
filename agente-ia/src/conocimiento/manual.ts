/**
 * IA28 («el agente de IA debería usar ese manual de servicios como una
 * herramienta y toda la información tenerla en cuenta»): búsqueda por código en los dos manuales del negocio, para el
 * bloque CONOCIMIENTO de cada turno y para la herramienta `buscar_conocimiento`.
 *
 * - `conocimiento/plantillas-servicios.json`: la guía 2.0 de las asesoras (60 servicios; fuente
 *   `contexto-negocio/PLANTILLAS_SERVICIOS_AREA_APLICACIONES_2.0.docx` y `SERVICIOS-plantillas-asesoras-2.0.md`).
 * - `conocimiento/preguntas-frecuentes.json`: el manual de preguntas y respuestas sacado de las conversaciones reales
 *   de la plataforma anterior (42 temas, 73 preguntas).
 *
 * Sin embeddings ni proveedor nuevo: palabras normalizadas (sin tildes), prefijos y una distancia de edición de 1 para
 * las faltas («flasida»). Nunca devuelve una cifra de dinero distinta de la asesoría (la quita). Pura salvo la carga.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Fragmento } from './conocimiento';
import { normalizar } from '../motor/salida';

interface Servicio {
  id: string;
  nombre: string;
  sinonimos?: string[];
  necesidades?: string[];
  area?: string;
  texto_asesora?: string;
  que_es?: string;
  para_que_sirve?: string[];
  sesiones?: string;
  duracion?: string;
  resultados?: string;
  cuidados?: string;
  contraindicaciones?: string[];
  no_agendar_si?: string[];
}
interface Pregunta {
  pregunta: string;
  variantes?: string[];
  respuesta?: string;
}
interface Tema {
  id: string;
  tema: string;
  preguntas: Pregunta[];
}

const VACIAS = new Set(
  'que qué para por con los las del una uno unos unas como cual cuales cuanto cuanta cuantos cuantas tiene tienen tengo quiero quisiera saber sobre este esta esto ese esa eso hay muy mas más mis tus sus pero porque cuando donde algo hola buenas buenos dias tardes noches gracias favor me te se le lo la el de en y o a un al es son manejan manejar maneja manejo servicio servicios tratamiento tratamientos tema temas especializados informacion puedo puede hacer hacen'.split(' '),
);

function palabras(texto: string): string[] {
  return normalizar(texto)
    .split(/[^a-z0-9ñ]+/)
    .filter((p) => p.length >= 3 && !VACIAS.has(p));
}

/** Distancia de edición ≤ 1 (para «flasida» ~ «flacida»). */
function casi(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let cambios = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++cambios > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return cambios + (a.length - i) + (b.length - j) <= 1;
}

/** ¿Coincide una palabra de la consulta con una del texto? Igual, mismo prefijo de 5 o una falta en palabras largas. */
function coincide(q: string, t: string): boolean {
  if (q === t) return true;
  if (q.length >= 5 && t.length >= 5 && q.slice(0, 5) === t.slice(0, 5)) return true;
  return q.length >= 5 && casi(q, t);
}

function puntaje(consulta: string[], campos: [string, number][]): number {
  let total = 0;
  for (const q of consulta) {
    let mejor = 0;
    for (const [texto, peso] of campos) {
      if (peso <= mejor) continue;
      if (palabras(texto).some((t) => coincide(q, t))) mejor = peso;
    }
    total += mejor;
  }
  return total;
}

/**
 * Quita cada frase con una cifra de dinero que no sea el valor de la asesoría configurado (los manuales no deben llevar
 * precios; y si la asesoría cambia, el valor viejo no sale). Sin marcadores que el modelo pudiera copiar.
 */
const DINERO = /\$\s?\d[\d.,]*(?:\s?(?:mil|millones?))?|\b\d[\d.,]*\s?(?:mil|millones?)\s?(?:pesos)?\b/gi;
function sinPrecios(texto: string, costoAsesoriaCop: number): string {
  const esLaAsesoria = (m: string) => costoAsesoriaCop > 0 && Number(m.replace(/\D/g, '')) * (/mil\b/i.test(m) ? 1000 : 1) === costoAsesoriaCop;
  return texto
    .split(/(?<=[.!?])\s+/)
    .filter((frase) => (frase.match(DINERO) ?? []).every(esLaAsesoria))
    .join(' ');
}

let cache: { servicios: Servicio[]; temas: Tema[] } | null = null;
function leer<T>(archivo: string, clave: string): T[] {
  const candidatas = [join(process.cwd(), 'conocimiento', archivo), join(__dirname, '..', '..', 'conocimiento', archivo)];
  const ruta = candidatas.find((r) => existsSync(r));
  if (!ruta) return [];
  try {
    const datos = JSON.parse(readFileSync(ruta, 'utf8')) as Record<string, unknown>;
    return Array.isArray(datos[clave]) ? (datos[clave] as T[]) : [];
  } catch {
    return [];
  }
}
function manual(): { servicios: Servicio[]; temas: Tema[] } {
  cache ??= { servicios: leer<Servicio>('plantillas-servicios.json', 'servicios'), temas: leer<Tema>('preguntas-frecuentes.json', 'temas') };
  return cache;
}

const lista = (x?: string[]) => (x ?? []).filter(Boolean).join('; ');

function fichaServicio(p: Servicio): string {
  const partes = [
    p.texto_asesora || p.que_es || '',
    p.para_que_sirve?.length ? `Para qué sirve: ${lista(p.para_que_sirve)}.` : '',
    p.sesiones ? `Sesiones: ${p.sesiones}` : '',
    p.duracion ? `Duración: ${p.duracion}` : '',
    p.resultados ? `Resultados: ${p.resultados}` : '',
    p.cuidados ? `Cuidados: ${p.cuidados}` : '',
    p.contraindicaciones?.length ? `Contraindicaciones: ${lista(p.contraindicaciones)}.` : '',
    p.no_agendar_si?.length ? `No se agenda si: ${lista(p.no_agendar_si)} (pasa a una persona).` : '',
  ];
  return partes.filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 1200);
}

/**
 * Lo del manual que responde a `consulta`: hasta `maxServicios` servicios y `maxPreguntas` preguntas
 * frecuentes, como fragmentos del bloque CONOCIMIENTO (`[manual:<id>]` y `[faq:<id>]`). Pura salvo la carga.
 */
export function buscarEnManual(consulta: string, costoAsesoriaCop: number, maxServicios = 3, maxPreguntas = 2): Fragmento[] {
  const q = [...new Set(palabras(consulta))];
  if (!q.length) return [];
  const { servicios, temas } = manual();
  const procs = servicios
    .map((p) => ({
      p,
      s: puntaje(q, [
        [`${p.nombre} ${lista(p.sinonimos)}`, 4],
        [lista(p.necesidades), 3],
        [lista(p.para_que_sirve), 2],
        [`${p.texto_asesora ?? ''} ${p.que_es ?? ''}`, 1],
      ]),
    }))
    .filter((x) => x.s >= 3)
    .sort((a, b) => b.s - a.s)
    .slice(0, maxServicios)
    .map(({ p }) => ({ clave: `manual:${p.id}`, servicio: p.id, titulo: p.nombre, texto: sinPrecios(fichaServicio(p), costoAsesoriaCop) }));
  const faqs = temas
    .flatMap((t) => t.preguntas.map((pr) => ({ t, pr })))
    .filter(({ pr }) => pr.respuesta)
    .map(({ t, pr }) => ({ t, pr, s: puntaje(q, [[`${pr.pregunta} ${lista(pr.variantes)}`, 3], [t.tema, 2], [pr.respuesta ?? '', 1]]) }))
    .filter((x) => x.s >= 4)
    .sort((a, b) => b.s - a.s)
    .slice(0, maxPreguntas)
    .map(({ t, pr }) => ({ clave: `faq:${t.id}`, servicio: null, titulo: pr.pregunta, texto: sinPrecios(pr.respuesta ?? '', costoAsesoriaCop).slice(0, 900) }));
  return [...procs, ...faqs];
}

/**
 * R10 (la base solo dice del Fixer «equipo: Fixer DV9» y el modelo lo describió con la ficha del Total
 * Face): qué es y para qué sirve un servicio según el manual de las asesoras (guía 2.0), por su nombre exacto (sin
 * tildes ni mayúsculas), sin cifras de dinero ni lo especializado (los mismos filtros de siempre: `sinPrecios`). `null` si no
 * está. Pura salvo la carga.
 */
export function queEsSegunElManual(nombre: string, costoAsesoriaCop: number): string | null {
  const n = normalizar(nombre).trim();
  const p = manual().servicios.find((x) => normalizar(x.nombre).trim() === n);
  if (!p) return null;
  const texto = [p.que_es || p.texto_asesora || '', p.para_que_sirve?.length ? `Para qué sirve: ${lista(p.para_que_sirve)}.` : ''].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  return texto ? sinPrecios(texto, costoAsesoriaCop) : null;
}

/**
 * (B1): el nombre de un servicio del manual por su id (la marca `interes:<id>` de los turnos: `total-face` →
 * «Plan total»), para el texto del seguimiento. `null` si no está. Pura salvo la carga.
 */
export function nombreDelManualPorId(id: string): string | null {
  return manual().servicios.find((p) => p.id === id)?.nombre ?? null;
}

/** Los nombres y sinónimos de los servicios del manual (para no confundirlos con el nombre de una persona). */
export function nombresDelManual(): string[] {
  return manual().servicios.flatMap((p) => [p.nombre, ...(p.sinonimos ?? [])]);
}
