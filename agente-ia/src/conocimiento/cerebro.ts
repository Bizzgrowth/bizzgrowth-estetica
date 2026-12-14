import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { validarEsquema } from './esquema-json';

/**
 * El cerebro del negocio:
 * reglas (`RB-nnn`), preguntas-respuesta (`PR-nnn`), hechos (`H-nnn`),
 * tratamientos, perfiles, momentos, intenciones y material, como DATOS
 * versionados en `conocimiento/cerebro/` (copia de `cerebro/*.json` y
 * `cerebro.schema.json`; el porqué de cada campo está en el `esquema.md` del
 * cerebro). Una corrección de la auditoría es reemplazar esos archivos: el
 * código no tiene ningún texto del negocio que dependa de ellos.
 *
 * Se valida al arrancar contra el esquema y la integridad (todo id citado
 * existe). Si no valida, el agente arranca SIN cerebro y con el
 * comportamiento de antes, y lo dice en el log.
 *
 * Qué usa el agente según el estado (decisión):
 *  · VIGENTE: lo afirma (el modelo recibe el texto modelo de la asesora).
 *  · CONTRADICTORIA: la opción por defecto de su pregunta al negocio; si no
 *    la trae, «el equipo te lo confirma al agendar».
 *  · POR CONFIRMAR: no se afirma nunca; respuesta neutra y marca para el equipo.
 *  · DESEADO: no se usa (ni se indexa).
 */

export type Estado = 'VIGENTE' | 'POR CONFIRMAR' | 'CONTRADICTORIA' | 'DESEADO';

export interface PreguntaNegocio {
  texto: string;
  opciones?: string[];
  opcion_defecto: string;
  a_quien: string;
}

export interface Version {
  dice: string;
  fuentes: unknown[];
  fecha_mas_reciente?: string;
  frecuencia?: number;
}

export interface Hecho {
  id: string;
  nombre: string;
  valor: string;
  estado: Estado;
  confirma: string;
  pregunta?: PreguntaNegocio;
  versiones?: Version[];
  dueno_externo?: string;
  /** Nombre del hueco `{x}` con que reglas y respuestas citan este hecho (p. ej. `abono_asesoria`). */
  variable?: string;
  /** El texto que sustituye a `{variable}` mientras el hecho no cambie. */
  texto_variable?: string;
}

export interface Tratamiento {
  id: string;
  nombre: string;
  area: string;
  familia?: string;
  se_realiza: 'si' | 'no' | 'por_confirmar';
  /** Estado del bloque de salud (duración, dolor, cuidados): si no es VIGENTE, el agente no lo afirma. */
  estado_info_especializada?: Estado;
  sinonimos?: string[];
  alternativa?: string;
  material?: string[];
  asesoria_virtual?: string;
}

export interface Perfil {
  id: string;
  nombre: string;
  como_se_detecta: string[];
  reglas: string[];
}

export interface Momento {
  id: string;
  nombre: string;
  orden?: number;
  objetivo: string;
  siguiente: string[];
  reglas: string[];
}

export interface Regla {
  id: string;
  titulo: string;
  aplica: { tratamientos: string[]; perfiles: string[]; momentos: string[]; intenciones?: string[]; condicion?: string };
  hacer: string[];
  decir: string;
  no_hacer: string[];
  material: string[];
  hechos?: string[];
  estado: Estado;
  confirma: string;
  pregunta?: PreguntaNegocio;
  versiones?: Version[];
  /** El texto canónico de riesgo vital (lo dice el motor: TEXTO_RIESGO_VITAL). */
  decir_riesgo_vital?: string;
}

export interface PreguntaRespuesta {
  id: string;
  intencion: string;
  titulo?: string;
  formulaciones: string[];
  respuesta: string;
  variantes?: { perfil: string; texto: string }[];
  reglas: string[];
  material: string[];
  tratamientos: string[];
  perfiles: string[];
  momentos?: string[];
  estado: Estado;
  /** Hechos que cita directamente. */
  hechos?: string[];
  /** Texto fijo de botones o anuncios del flujo (no es lo que escribe el cliente): se reconoce por código, exacto. */
  formulaciones_boton?: string[];
}

export interface Material {
  id: string;
  tipo: 'imagen_ficha' | 'imagen' | 'pdf' | 'enlace' | 'texto_plantilla' | 'audio_guion' | 'video';
  nombre: string;
  archivo?: string | null;
  texto?: string;
  cuando: string;
  momentos?: string[];
  tratamientos?: string[];
  estado: Estado;
  hechos?: string[];
}

/** Una pieza que se puede recuperar: una regla o una pregunta-respuesta (nunca DESEADO). */
export interface Pieza {
  clave: string;
  tipo: 'regla' | 'pregunta';
  estado: Exclude<Estado, 'DESEADO'>;
  titulo: string;
  intenciones: string[];
  tratamientos: string[];
  perfiles: string[];
  momentos: string[];
  material: string[];
  /** Columna de peso A de la búsqueda: nombres y sinónimos de sus servicios, título y formulaciones. */
  nombres: string;
  /** Columna de peso B: el texto (respuesta o «decir» + «hacer»). */
  texto: string;
  /** Textos de botón o anuncio que llevan a esta pieza por coincidencia exacta (no van a la búsqueda). */
  botones: string[];
}

export interface Cerebro {
  version: string;
  /** sha256 de los archivos cargados (ordenados por nombre): la versión que queda en la traza. */
  hash: string;
  hechos: Map<string, Hecho>;
  tratamientos: Map<string, Tratamiento>;
  perfiles: Map<string, Perfil>;
  momentos: Map<string, Momento>;
  reglas: Map<string, Regla>;
  preguntas: Map<string, PreguntaRespuesta>;
  material: Map<string, Material>;
  /** Intenciones de la taxonomía, con su momento típico del embudo (`*`: cualquiera). */
  intenciones: Map<string, string>;
  /** Las piezas indexables (VIGENTE, CONTRADICTORIA y POR CONFIRMAR), por clave. */
  piezas: Map<string, Pieza>;
}

/** Los archivos del cerebro y la definición del esquema con la que se valida cada uno. */
export const ARCHIVOS_CEREBRO = [
  'indice',
  'hechos',
  'tratamientos',
  'perfiles',
  'momentos',
  'intenciones',
  'reglas',
  'preguntas',
  'material',
  'relaciones',
] as const;

/** Carpeta versionada del cerebro (dentro de la imagen: /srv/agente-ia/conocimiento/cerebro). */
export const CARPETA_CEREBRO = join(process.cwd(), 'conocimiento', 'cerebro');

export type Carga = { ok: true; cerebro: Cerebro } | { ok: false; errores: string[] };

/**
 * Lee y valida el cerebro de `carpeta`. Nunca lanza: un archivo que falta, un
 * JSON roto, un esquema que no valida o un id citado que no existe devuelven
 * `{ ok: false, errores }` (los primeros 20) y el agente sigue sin cerebro.
 */
export function cargarCerebro(carpeta: string = CARPETA_CEREBRO): Carga {
  const errores: string[] = [];
  let esquema: Record<string, unknown>;
  const crudos: Record<string, string> = {};
  try {
    crudos['cerebro.schema'] = readFileSync(join(carpeta, 'cerebro.schema.json'), 'utf8');
    esquema = JSON.parse(crudos['cerebro.schema']) as Record<string, unknown>;
  } catch (error) {
    return { ok: false, errores: [`cerebro.schema.json: ${String(error).slice(0, 200)}`] };
  }
  const datos: Record<string, unknown> = {};
  const raiz = esquema['properties'] as Record<string, Record<string, unknown>> | undefined;
  for (const nombre of ARCHIVOS_CEREBRO) {
    try {
      crudos[nombre] = readFileSync(join(carpeta, `${nombre}.json`), 'utf8');
      datos[nombre] = JSON.parse(crudos[nombre]);
    } catch (error) {
      errores.push(`${nombre}.json: ${String(error).slice(0, 200)}`);
      continue;
    }
    const definicion = raiz?.[nombre];
    if (!definicion) {
      errores.push(`${nombre}.json: el esquema no define «${nombre}»`);
      continue;
    }
    for (const e of validarEsquema(datos[nombre], definicion, esquema, nombre)) errores.push(`${e.ruta}: ${e.mensaje}`);
  }
  if (errores.length) return { ok: false, errores: errores.slice(0, 20) };

  const hash = createHash('sha256');
  for (const nombre of Object.keys(crudos).sort()) hash.update(nombre).update('\0').update(crudos[nombre] ?? '').update('\0');
  const cerebro = construir(datos, String((datos['indice'] as { version?: string }).version ?? '?'), hash.digest('hex'));
  const rotas = integridad(cerebro, datos['relaciones'] as { de: string; a: string; tipo: string }[]);
  if (rotas.length) return { ok: false, errores: rotas.slice(0, 20) };
  return { ok: true, cerebro };
}

function porId<T extends { id: string }>(lista: unknown): Map<string, T> {
  return new Map((lista as T[]).map((x) => [x.id, x]));
}

function construir(datos: Record<string, unknown>, version: string, hash: string): Cerebro {
  const tratamientos = porId<Tratamiento>(datos['tratamientos']);
  const reglas = porId<Regla>(datos['reglas']);
  const preguntas = porId<PreguntaRespuesta>(datos['preguntas']);
  const nombresDe = (ids: readonly string[]) =>
    ids
      .map((id) => tratamientos.get(id))
      .filter((t): t is Tratamiento => Boolean(t))
      .flatMap((t) => [t.nombre, ...(t.sinonimos ?? [])])
      .join(' ');
  const piezas = new Map<string, Pieza>();
  for (const p of preguntas.values()) {
    if (p.estado === 'DESEADO') continue;
    piezas.set(p.id, {
      clave: p.id,
      tipo: 'pregunta',
      estado: p.estado,
      titulo: p.titulo ?? p.formulaciones[0] ?? p.id,
      intenciones: [p.intencion],
      tratamientos: p.tratamientos,
      perfiles: p.perfiles,
      momentos: p.momentos ?? [],
      material: p.material,
      // Los textos de botón o anuncio también van a la búsqueda (como en eval/evaluar.py), además de la coincidencia exacta.
      nombres: [nombresDe(p.tratamientos), p.titulo ?? '', ...p.formulaciones, ...(p.formulaciones_boton ?? [])].join(' '),
      texto: [p.respuesta, ...(p.variantes ?? []).map((v) => v.texto)].join(' '),
      botones: p.formulaciones_boton ?? [],
    });
  }
  for (const r of reglas.values()) {
    if (r.estado === 'DESEADO') continue;
    piezas.set(r.id, {
      clave: r.id,
      tipo: 'regla',
      estado: r.estado,
      titulo: r.titulo,
      intenciones: r.aplica.intenciones ?? [],
      tratamientos: r.aplica.tratamientos,
      perfiles: r.aplica.perfiles,
      momentos: r.aplica.momentos,
      material: r.material,
      nombres: [nombresDe(r.aplica.tratamientos), r.titulo].join(' '),
      texto: [r.decir, ...r.hacer].join(' '),
      botones: [],
    });
  }
  return {
    version,
    hash,
    hechos: porId<Hecho>(datos['hechos']),
    tratamientos,
    perfiles: porId<Perfil>(datos['perfiles']),
    momentos: porId<Momento>(datos['momentos']),
    reglas,
    preguntas,
    material: porId<Material>(datos['material']),
    intenciones: new Map((datos['intenciones'] as { id: string; momento_tipico?: string }[]).map((i) => [i.id, i.momento_tipico ?? '*'])),
    piezas,
  };
}

/**
 * Integridad: todo id citado existe (reglas, hechos, material, tratamientos,
 * perfiles, momentos, intenciones y las relaciones aplanadas). `*` es el
 * comodín de «todos». Lo mismo que comprueba `verificar-cerebro.sh` del
 * cerebro, pero aquí lo que manda es lo que el agente va a usar.
 */
function integridad(c: Cerebro, relaciones: { de: string; a: string; tipo: string }[]): string[] {
  const rotas: string[] = [];
  const existe = (conjunto: { has(id: string): boolean }, id: string) => id === '*' || conjunto.has(id);
  const mirar = (de: string, que: string, conjunto: { has(id: string): boolean }, ids: readonly string[] | undefined) => {
    for (const id of ids ?? []) if (!existe(conjunto, id)) rotas.push(`${de}: ${que} «${id}» no existe`);
  };
  for (const r of c.reglas.values()) {
    mirar(r.id, 'tratamiento', c.tratamientos, r.aplica.tratamientos);
    mirar(r.id, 'perfil', c.perfiles, r.aplica.perfiles);
    mirar(r.id, 'momento', c.momentos, r.aplica.momentos);
    mirar(r.id, 'intención', c.intenciones, r.aplica.intenciones);
    mirar(r.id, 'material', c.material, r.material);
    mirar(r.id, 'hecho', c.hechos, r.hechos);
    if ((r.estado === 'CONTRADICTORIA' || r.estado === 'POR CONFIRMAR') && !r.pregunta) rotas.push(`${r.id}: ${r.estado} sin pregunta para el negocio`);
  }
  for (const p of c.preguntas.values()) {
    mirar(p.id, 'regla', c.reglas, p.reglas);
    mirar(p.id, 'material', c.material, p.material);
    mirar(p.id, 'tratamiento', c.tratamientos, p.tratamientos);
    mirar(p.id, 'perfil', c.perfiles, p.perfiles);
    mirar(p.id, 'momento', c.momentos, p.momentos);
    mirar(p.id, 'intención', c.intenciones, [p.intencion]);
    mirar(p.id, 'hecho', c.hechos, p.hechos);
  }
  for (const m of c.material.values()) mirar(m.id, 'hecho', c.hechos, m.hechos);
  // Un hueco `{x}` lo resuelve un solo hecho.
  const variables = [...c.hechos.values()].filter((h) => h.variable).map((h) => h.variable);
  for (const v of new Set(variables)) if (variables.filter((x) => x === v).length > 1) rotas.push(`variable {${v}} en más de un hecho`);
  for (const h of c.hechos.values()) {
    if ((h.estado === 'CONTRADICTORIA' || h.estado === 'POR CONFIRMAR') && !h.pregunta) rotas.push(`${h.id}: ${h.estado} sin pregunta para el negocio`);
  }
  for (const p of c.perfiles.values()) mirar(p.id, 'regla', c.reglas, p.reglas);
  for (const m of c.momentos.values()) {
    mirar(m.id, 'regla', c.reglas, m.reglas);
    mirar(m.id, 'momento siguiente', c.momentos, m.siguiente);
  }
  for (const t of c.tratamientos.values()) mirar(t.id, 'material', c.material, t.material);
  const todos = {
    has: (id: string) =>
      c.reglas.has(id) || c.preguntas.has(id) || c.hechos.has(id) || c.material.has(id) || c.tratamientos.has(id) ||
      c.perfiles.has(id) || c.momentos.has(id) || c.intenciones.has(id) || [...c.tratamientos.values()].some((t) => t.familia === id),
  };
  for (const r of relaciones) {
    if (!existe(todos, r.de)) rotas.push(`relación ${r.tipo}: «${r.de}» no existe`);
    if (!existe(todos, r.a)) rotas.push(`relación ${r.tipo}: «${r.a}» no existe`);
  }
  return rotas;
}

/** Texto que el agente usa cuando una contradicción no trae opción por defecto (decisión). */
export const SIN_OPCION_POR_DEFECTO = 'el equipo te lo confirma al agendar tu asesoría';

/**
 * La opción por defecto de una pieza CONTRADICTORIA: la de su propia pregunta
 * al negocio y la de los hechos CONTRADICTORIOS que cita; para una
 * pregunta-respuesta, la de sus reglas CONTRADICTORIAS o POR CONFIRMAR (y sus
 * hechos). Si ninguna la trae, `SIN_OPCION_POR_DEFECTO`. Son las mismas opciones
 * de `preguntas-para-el-negocio.md`, que se genera de estos JSON.
 *
 * Los hechos de una regla VIGENTE no cuentan: una regla vigente cita hechos de
 * otros temas (RB-032, el precio de la asesoría, cita el abono H-007) y su
 * opción por defecto contestaría otra cosa (PR-010 pregunta por la duración).
 */
export function opcionesPorDefecto(c: Cerebro, clave: string): string[] {
  const salida: string[] = [];
  const sumar = (p?: PreguntaNegocio) => {
    if (p?.opcion_defecto && !salida.includes(p.opcion_defecto)) salida.push(p.opcion_defecto);
  };
  const regla = c.reglas.get(clave);
  const pregunta = c.preguntas.get(clave);
  // Los hechos CONTRADICTORIOS que cita la propia pregunta-respuesta (PR-010 → H-016, la duración de la asesoría).
  for (const h of pregunta?.hechos ?? []) {
    const hecho = c.hechos.get(h);
    if (hecho && hecho.estado === 'CONTRADICTORIA') sumar(hecho.pregunta);
  }
  const reglas = (regla ? [regla] : (pregunta?.reglas ?? []).map((id) => c.reglas.get(id)))
    .filter((r): r is Regla => Boolean(r) && r!.estado !== 'VIGENTE');
  for (const r of reglas) {
    sumar(r.pregunta);
    for (const h of r.hechos ?? []) {
      const hecho = c.hechos.get(h);
      if (hecho && hecho.estado === 'CONTRADICTORIA') sumar(hecho.pregunta);
    }
  }
  return salida.length ? salida : [SIN_OPCION_POR_DEFECTO];
}

/** La pregunta al negocio que deja una pieza POR CONFIRMAR (para la nota al equipo). */
export function preguntaPendiente(c: Cerebro, clave: string): string | null {
  const regla = c.reglas.get(clave);
  if (regla?.pregunta) return regla.pregunta.texto;
  const pregunta = c.preguntas.get(clave);
  for (const id of pregunta?.reglas ?? []) {
    const r = c.reglas.get(id);
    if (r && r.estado !== 'VIGENTE' && r.pregunta) return r.pregunta.texto;
  }
  return null;
}
