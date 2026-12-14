import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { CARPETA_CEREBRO, cargarCerebro } from '../conocimiento/cerebro';

/**
 * (CIERRE): el área de interés de la conversación, antes del reparto.
 *
 * Fuente: de la [ENT l.397–406] («la IA clasifica el interés por área
 * antes del reparto: "quiero retirar un lunar" → dermatología; muchos clientes quieren varias cosas a
 * la vez»); (reparto por turnos en Chatwoot) sigue igual.
 *
 * De dónde sale el área: del cerebro (`conocimiento/cerebro/tratamientos.json`, campo `area`; medido el
 * las 66 piezas lo traen, con uno de los seis valores del esquema). Lo que el cerebro no
 * traiga va en `conocimiento/areas-equipos.json` (versionado), que además dice qué áreas no se anotan
 * (`no-realizado`: lo que el negocio no hace no es un área) y el equipo de Chatwoot de cada área.
 * Los equipos son de ejemplo (`[EJEMPLO]` en el nombre) hasta que el negocio diga cuáles.
 *
 * Regla de la principal: la del primer tratamiento CON área que nombró el cliente en la conversación
 * (por orden de mensajes y, dentro de un mensaje, por orden en el texto). Un tratamiento sin área no
 * cuenta: «plan integral y lunares» → principal dermatología.
 *
 * Es fontanería: nunca decide qué se le dice al cliente ni toca ningún texto que ella
 * lea; solo lo que se anota en la conversación y, con `asignar`, el equipo al pasar a personas.
 */

/** `AGENTE_EQUIPO_POR_AREA`: `apagado` (por defecto, como antes), `anotar` o `asignar`. */
export type ModoEquipoPorArea = 'apagado' | 'anotar' | 'asignar';

export interface ConfiguracionEquipoPorArea {
  modo: ModoEquipoPorArea;
  /** `AGENTE_EQUIPOS_AREA`: área → id del equipo de Chatwoot en esta instalación (lo escribe equipos-por-area.sh). */
  equipos: Readonly<Record<string, string>>;
}

/** Atributos de conversación de Chatwoot (los crea `ops/compose/prod/chatwoot/equipos-por-area.sh`). */
export const ATRIBUTO_AREAS = 'area_interes';
export const ATRIBUTO_AREA_PRINCIPAL = 'area_principal';

/**
 * (protección de datos, datos de una menor al mínimo): en la conversación de una menor no hay interés ni
 * área, en ningún modo. En los atributos del turno van en `null`, que en `PuertoChatwoot.atributos` quita la clave: así
 * se borran también los que se escribieron antes de saber que era una menor (conversaciones 594 y 596).
 */
export const SIN_INTERES: Readonly<Record<string, null>> = { interes: null, [ATRIBUTO_AREAS]: null, [ATRIBUTO_AREA_PRINCIPAL]: null };

/** Marca de un dato inventado (CIERRE: «inventa los datos y después colocamos los reales»). */
export const MARCA_EJEMPLO = /\[EJEMPLO\]/i;

/** El archivo versionado del mapa (dentro de la imagen: /srv/agente-ia/conocimiento/areas-equipos.json). */
export const ARCHIVO_AREAS = join(process.cwd(), 'conocimiento', 'areas-equipos.json');

const AREA = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * El interruptor y los ids de los equipos, leídos de un entorno. Pura. Un valor raro hace fallar el
 * arranque (como `AGENTE_LLM`): un error de escritura no puede dejar el reparto cambiado sin querer.
 */
export function configuracionEquipoPorArea(entorno: Record<string, string | undefined>): ConfiguracionEquipoPorArea {
  const modo = (entorno['AGENTE_EQUIPO_POR_AREA'] ?? '').trim().toLowerCase() || 'apagado';
  if (modo !== 'apagado' && modo !== 'anotar' && modo !== 'asignar') {
    throw new Error(`AGENTE_EQUIPO_POR_AREA debe ser «apagado», «anotar» o «asignar», no «${modo.slice(0, 20)}».`);
  }
  const equipos: Record<string, string> = {};
  for (const par of (entorno['AGENTE_EQUIPOS_AREA'] ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^([^=\s]+)\s*=\s*(\d+)$/.exec(par);
    if (!m || !AREA.test(m[1] ?? '')) throw new Error(`AGENTE_EQUIPOS_AREA: «${par.slice(0, 40)}» no es «área=id» (p. ej. dermatologia=12).`);
    const [, area = '', id = ''] = m;
    if (area in equipos) throw new Error(`AGENTE_EQUIPOS_AREA: el área «${area}» está dos veces.`);
    equipos[area] = id;
  }
  return { modo, equipos };
}

/** Lo que dice `conocimiento/areas-equipos.json`. */
export interface ArchivoAreas {
  /** Área → su equipo de Chatwoot (nombre; `[EJEMPLO]` si es inventado). */
  areas: Record<string, { equipo?: string | null; descripcion?: string }>;
  /** Áreas del cerebro que no se anotan (p. ej. `no-realizado`). */
  areas_sin_anotar?: string[];
  /** Tratamiento → área, para los que el cerebro no traiga (vacío: las 66 piezas la traen). */
  tratamientos_sin_area_en_el_cerebro?: Record<string, string>;
}

export interface MapaAreas {
  /** Tratamiento (id del clasificador y del cerebro) → área. Sin los servicios de un área que no se anota. */
  areaDe: ReadonlyMap<string, string>;
  /** Área → nombre del equipo de Chatwoot en el archivo. */
  equipoNombre: ReadonlyMap<string, string>;
  /** Áreas cuyo equipo es de ejemplo: con `asignar` NO se ponen (un ejemplo no cambia el reparto de personas reales). */
  equipoDeEjemplo: ReadonlySet<string>;
  /** De dónde salió (para el log, sin datos de nadie). */
  origen: string;
}

/** Valida la forma de `areas-equipos.json`. Lanza con el primer error. Pura. */
export function validarArchivoAreas(datos: unknown): ArchivoAreas {
  const o = datos as Partial<ArchivoAreas> | null;
  if (!o || typeof o !== 'object' || !o.areas || typeof o.areas !== 'object') throw new Error('areas-equipos.json: falta «areas»');
  for (const [area, v] of Object.entries(o.areas)) {
    if (!AREA.test(area)) throw new Error(`areas-equipos.json: área «${area}» no es un id (minúsculas y guiones)`);
    if (!v || typeof v !== 'object') throw new Error(`areas-equipos.json: «${area}» no es un objeto`);
    if (v.equipo !== undefined && v.equipo !== null && (typeof v.equipo !== 'string' || !v.equipo.trim())) {
      throw new Error(`areas-equipos.json: el equipo de «${area}» tiene que ser un nombre o null`);
    }
  }
  for (const a of o.areas_sin_anotar ?? []) if (typeof a !== 'string' || !AREA.test(a)) throw new Error(`areas-equipos.json: área sin anotar «${String(a)}»`);
  for (const [t, a] of Object.entries(o.tratamientos_sin_area_en_el_cerebro ?? {})) {
    if (!AREA.test(t) || typeof a !== 'string' || !AREA.test(a)) throw new Error(`areas-equipos.json: tratamiento «${t}» → «${String(a)}»`);
  }
  const nombres = Object.values(o.areas).map((v) => v.equipo?.trim().toLowerCase()).filter((x): x is string => !!x);
  if (new Set(nombres).size !== nombres.length) throw new Error('areas-equipos.json: dos áreas con el mismo equipo');
  return { areas: o.areas, areas_sin_anotar: o.areas_sin_anotar ?? [], tratamientos_sin_area_en_el_cerebro: o.tratamientos_sin_area_en_el_cerebro ?? {} };
}

/**
 * El mapa a partir de los servicios del cerebro (`null` si no cargó) y del archivo. Pura. El cerebro
 * manda; el archivo solo completa los servicios que el cerebro no trae.
 */
export function construirMapaAreas(tratamientos: readonly { id: string; area: string }[] | null, archivo: ArchivoAreas, origen = 'archivo'): MapaAreas {
  const sinAnotar = new Set(archivo.areas_sin_anotar ?? []);
  const areaDe = new Map<string, string>();
  for (const [t, a] of Object.entries(archivo.tratamientos_sin_area_en_el_cerebro ?? {})) if (!sinAnotar.has(a)) areaDe.set(t, a);
  for (const t of tratamientos ?? []) {
    if (sinAnotar.has(t.area)) areaDe.delete(t.id);
    else areaDe.set(t.id, t.area);
  }
  const equipoNombre = new Map<string, string>();
  const equipoDeEjemplo = new Set<string>();
  for (const [area, v] of Object.entries(archivo.areas)) {
    const nombre = v.equipo?.trim();
    if (!nombre) continue;
    equipoNombre.set(area, nombre);
    if (MARCA_EJEMPLO.test(nombre)) equipoDeEjemplo.add(area);
  }
  return { areaDe, equipoNombre, equipoDeEjemplo, origen };
}

/**
 * El mapa de esta instalación: el cerebro validado de `carpeta` y el archivo. Lanza si el archivo no valida (si falta, solo el cerebro); si el cerebro no valida, sigue solo con el archivo (y lo dice en `origen`).
 */
export function cargarMapaAreas(carpeta: string = CARPETA_CEREBRO, archivo: string = ARCHIVO_AREAS): MapaAreas {
  const datos = existsSync(archivo) ? validarArchivoAreas(JSON.parse(readFileSync(archivo, 'utf8'))) : { areas: {} };
  const carga = cargarCerebro(carpeta);
  const tratamientos = carga.ok ? [...carga.cerebro.tratamientos.values()].map((t) => ({ id: t.id, area: t.area })) : null;
  return construirMapaAreas(tratamientos, datos, carga.ok ? `cerebro ${carga.cerebro.version} + areas-equipos.json` : 'solo areas-equipos.json (el cerebro no validó)');
}

export interface AreasDeInteres {
  /** Todas, en el orden en que aparecieron, sin repetir. */
  areas: string[];
  /** La del primer tratamiento con área, o `null`. */
  principal: string | null;
}

/** Las áreas de los servicios de interés (en el orden de la conversación). Un tratamiento sin área no cuenta. Pura. */
export function areasDeInteres(interes: readonly string[], mapa: Pick<MapaAreas, 'areaDe'>): AreasDeInteres {
  const areas: string[] = [];
  for (const t of interes) {
    const a = mapa.areaDe.get(t);
    if (a && !areas.includes(a)) areas.push(a);
  }
  return { areas, principal: areas[0] ?? null };
}

/** Como el atributo `interes`: el id con espacios en vez de guiones. */
export const areaLegible = (area: string): string => area.replace(/-/g, ' ');

/** Los atributos de conversación del área (vacío si no hay ninguna). Pura. */
export function atributosDeArea(r: AreasDeInteres): Record<string, string> {
  if (!r.principal) return {};
  return { [ATRIBUTO_AREAS]: r.areas.map(areaLegible).join(', '), [ATRIBUTO_AREA_PRINCIPAL]: areaLegible(r.principal) };
}

/**
 * El equipo del área principal con `asignar`, o `null` (entonces el paso a personas sigue como hoy: el
 * equipo de escalado, si lo hay, y el reparto por turnos de). `null` también si el área no tiene id
 * en `AGENTE_EQUIPOS_AREA` o si su equipo es de ejemplo. Pura.
 */
export function equipoDelArea(principal: string | null, configuracion: ConfiguracionEquipoPorArea | undefined, mapa: Pick<MapaAreas, 'equipoDeEjemplo'>): string | null {
  if (!principal || configuracion?.modo !== 'asignar') return null;
  if (mapa.equipoDeEjemplo.has(principal)) return null;
  return configuracion.equipos[principal] ?? null;
}
