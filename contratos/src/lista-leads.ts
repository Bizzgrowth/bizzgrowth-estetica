import { ZONA_HORARIA } from './zona';
import type { Canal, EstadoLead } from './modelo';
import { CANALES, ESTADOS_LEAD } from './modelo';
import type { LineaConversacion, ListaConSincronizacion, LeadConConversacion, PipelineDelLead, QuienResponde, TotalesLeads } from './conversaciones';
import { QUIENES_RESPONDEN } from './conversaciones';

/**
 * («el rendimiento del CRM ante tantos pipelines o leads»): la lista de Leads se filtra, se ordena y
 * se pagina en el SERVIDOR (`GET /api/conversaciones/leads?pagina=…`). Antes llegaba entera al navegador (hasta 5.000,
 * 3,8 MB y ~0,5 s con 20.000 leads sembrados) y los más viejos no se podían ni buscar.
 *
 * Las reglas de qué pasa un filtro, en qué orden van y qué opciones ofrece cada selector viven AQUÍ, una sola vez: las
 * usa el backend (`modulos/crm/casos-conversaciones.ts`) y las pruebas del panel, que simulan la API con esta misma
 * función. Son las del panel de antes, sin cambios de comportamiento.
 */

/** Tarjetas por página: 12 se reparte sin huecos en 1, 2, 3 y 4 columnas (rediseño). */
export const LEADS_POR_PAGINA = 12;
export const LEADS_POR_PAGINA_MAXIMO = 100;
/** Tope de lo que se escribe en «Buscar» (más no busca mejor y una URL enorme no ayuda). */
export const BUSQUEDA_LEADS_MAXIMO = 100;

/** Filtro «Llegó». `todos` no filtra; los números son días de calendario de Bogotá hacia atrás contando hoy. */
export const LLEGADAS_LEAD = ['hoy', '7', '30', 'todos'] as const;
export type LlegadaLead = (typeof LLEGADAS_LEAD)[number];

const ZONA = ZONA_HORARIA;

/** Hoy en Bogotá, AAAA-MM-DD. */
export function hoyEnBogota(ahora: number = Date.now()): string {
  return new Date(ahora).toLocaleDateString('en-CA', { timeZone: ZONA });
}

/**
 * Días de calendario entre el día en que llegó el lead y `hoy`, los dos en hora de Bogotá: un lead de las 11 p. m. de
 * ayer «llegó ayer» aunque el navegador esté en otra zona. 0 = hoy.
 */
export function diasDesdeLlegada(iso: string, hoy: string = hoyEnBogota()): number {
  const dia = new Date(iso).toLocaleDateString('en-CA', { timeZone: ZONA });
  return Math.round((Date.parse(`${hoy}T12:00:00Z`) - Date.parse(`${dia}T12:00:00Z`)) / 86_400_000);
}

/** ¿El lead entra en el filtro «Llegó»? «Últimos 7 días» es hoy y los 6 anteriores. */
export function llegoEn(iso: string, llegada: LlegadaLead, hoy: string = hoyEnBogota()): boolean {
  if (llegada === 'todos') return true;
  const dias = diasDesdeLlegada(iso, hoy);
  if (llegada === 'hoy') return dias <= 0;
  return dias < Number(llegada);
}

/** Minúsculas y sin tildes, para buscar «maria» y encontrar «María». */
export function planoBusqueda(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/** ¿Es un número de teléfono (cifras, «+», espacios, guiones, puntos o paréntesis) y no una identidad interna? */
export function esCelular(valor: string | null | undefined): boolean {
  const limpio = (valor ?? '').trim();
  return /\d/.test(limpio) && /^[+\d\s().-]+$/.test(limpio);
}

/**
 * Busca en el nombre, en las notas (lo que escribió el lead) y en el celular. El celular se compara por dígitos y con al
 * menos 3, para que «30» no case con todos los números. `aguja` ya va en {@link planoBusqueda}. La identidad interna de
 * quien no tiene celular (`chatwoot:3775`) no es un número: «377» no la encuentra.
 */
export function coincideBusquedaLead(lead: { nombre: string; telefono: string; notas: string | null }, aguja: string, digitos: string): boolean {
  if (planoBusqueda(lead.nombre).includes(aguja)) return true;
  if (lead.notas && planoBusqueda(lead.notas).includes(aguja)) return true;
  return digitos.length >= 3 && esCelular(lead.telefono) && lead.telefono.replace(/\D/g, '').includes(digitos);
}

/** Lo que pide el panel. Todo opcional: sin nada, la página 1 de 12 de todos los leads. */
export interface ConsultaLeads {
  pagina?: number;
  porPagina?: number;
  q?: string;
  estado?: EstadoLead | 'todos';
  canal?: string;
  campana?: string;
  llegada?: LlegadaLead;
  /** Id de la etapa del pipeline. */
  etapa?: string;
  tratamiento?: string;
  responde?: QuienResponde | '';
  /** Id de la línea de WhatsApp (bandeja de Chatwoot) por la que escribió: solo quien tiene una conversación en ella. */
  linea?: string;
  /** Un lead por su id (el enlace `?ficha=` desde Chatwoot): solo él, sin mirar los demás filtros. */
  id?: string;
}

/** Lo que el filtro mira de cada lead (un `LeadConConversacion` lo cumple). */
export interface LeadFiltrable {
  id: string;
  nombre: string;
  telefono: string;
  notas: string | null;
  canal: Canal | string;
  estado: EstadoLead;
  utmCampana: string | null;
  creadoEn: string;
  pipeline: PipelineDelLead | null;
  conversacion: { tratamiento: string | null; responde: QuienResponde; ultimaActividad: string | null; lineas?: readonly LineaConversacion[] } | null;
}

export interface GrupoEtapasLeads {
  id: string;
  nombre: string;
  etapas: { id: string; nombre: string }[];
}

/**
 * Las opciones de los selectores, de TODOS los leads de la cuenta (no solo de la página): canales en el orden del
 * contrato, campañas, tratamientos y etapas de pipeline que tienen algún lead. `hayConversaciones`: la sincronización
 * con Chatwoot está activa y algún lead tiene conversación (sin eso, tratamiento y «quién responde» no se ofrecen ni
 * filtran).
 */
export interface OpcionesFiltroLeads {
  canales: Canal[];
  campanas: string[];
  tratamientos: string[];
  etapas: GrupoEtapasLeads[];
  hayConversaciones: boolean;
  /** Las líneas de WhatsApp por las que escribió algún lead, por nombre. Opcional: un backend anterior no la manda. */
  lineas?: LineaConversacion[];
}

/** `GET /api/conversaciones/leads?pagina=…`: una página y lo que el panel cuenta. */
export interface PaginaLeads extends ListaConSincronizacion<LeadConConversacion> {
  /** La página que se devuelve (si se pidió una fuera de rango, la última que existe). */
  pagina: number;
  porPagina: number;
  /** Leads que pasan todos los filtros, también el de estado. */
  total: number;
  /** Por estado, con todos los filtros MENOS el de estado: los números de las pestañas «Todos», «Nuevos»… */
  conteos: TotalesLeads;
  /** Los leads de la cuenta por estado, contados en la base. */
  totales: TotalesLeads;
  opciones: OpcionesFiltroLeads;
}

export interface ResultadoFiltroLeads<T> {
  items: T[];
  pagina: number;
  porPagina: number;
  total: number;
  conteos: TotalesLeads;
  opciones: OpcionesFiltroLeads;
}

/** Valida lo que llega por la URL. Devuelve el error de cada campo, o la consulta limpia. */
export function leerConsultaLeads(crudo: Record<string, unknown>): { valor: ConsultaLeads } | { errores: { campo: string; mensaje: string }[] } {
  const texto = (campo: string): string | undefined => {
    const v = crudo[campo];
    if (v === undefined || v === null || v === '') return undefined;
    return typeof v === 'string' ? v : String(v);
  };
  const errores: { campo: string; mensaje: string }[] = [];
  const entero = (campo: string, minimo: number, maximo: number): number | undefined => {
    const v = texto(campo);
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < minimo || n > maximo) {
      errores.push({ campo, mensaje: `Entero entre ${minimo} y ${maximo}.` });
      return undefined;
    }
    return n;
  };
  const deLista = <T extends string>(campo: string, lista: readonly T[]): T | undefined => {
    const v = texto(campo);
    if (v === undefined) return undefined;
    if (!(lista as readonly string[]).includes(v)) {
      errores.push({ campo, mensaje: `Uno de: ${lista.join(', ')}.` });
      return undefined;
    }
    return v as T;
  };
  const deFormato = (campo: string, patron: RegExp, mensaje: string): string | undefined => {
    const v = texto(campo);
    if (v === undefined) return undefined;
    if (!patron.test(v)) {
      errores.push({ campo, mensaje });
      return undefined;
    }
    return v;
  };
  const corto = (campo: string, maximo: number): string | undefined => {
    const v = texto(campo);
    if (v === undefined) return undefined;
    if (v.length > maximo) {
      errores.push({ campo, mensaje: `Hasta ${maximo} caracteres.` });
      return undefined;
    }
    return v;
  };
  const valor: ConsultaLeads = {
    pagina: entero('pagina', 1, 1_000_000),
    porPagina: entero('porPagina', 1, LEADS_POR_PAGINA_MAXIMO),
    q: corto('q', BUSQUEDA_LEADS_MAXIMO),
    estado: deLista('estado', ['todos', ...ESTADOS_LEAD] as const),
    canal: corto('canal', 40),
    campana: corto('campana', 120),
    llegada: deLista('llegada', LLEGADAS_LEAD),
    etapa: corto('etapa', 40),
    tratamiento: corto('tratamiento', 80),
    responde: deLista('responde', QUIENES_RESPONDEN),
    linea: deFormato('linea', /^[1-9]\d{0,9}$/, 'El número de la línea.'),
    id: corto('id', 40),
  };
  if (errores.length > 0) return { errores };
  return { valor: Object.fromEntries(Object.entries(valor).filter(([, v]) => v !== undefined)) as ConsultaLeads };
}

/** Lo de la consulta que filtra (sin página): sirve de clave estable para la caché del panel. */
export function claveConsultaLeads(c: ConsultaLeads): string {
  return [c.pagina ?? 1, c.porPagina ?? LEADS_POR_PAGINA, c.q ?? '', c.estado ?? 'todos', c.canal ?? '', c.campana ?? '', c.llegada ?? 'todos', c.etapa ?? '', c.tratamiento ?? '', c.responde ?? '', c.id ?? '', c.linea ?? ''].join('|');
}

function porCodigo(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function contar(lista: readonly LeadFiltrable[]): TotalesLeads {
  const porEstado = Object.fromEntries(ESTADOS_LEAD.map(e => [e, 0])) as Record<EstadoLead, number>;
  for (const l of lista) if (l.estado in porEstado) porEstado[l.estado] += 1;
  return { todos: lista.length, porEstado };
}

/** Las opciones de los selectores, de toda la lista. */
export function opcionesDeLeads(todos: readonly LeadFiltrable[], sincronizacionConfigurada: boolean): OpcionesFiltroLeads {
  const canales = new Set<string>();
  const campanas = new Set<string>();
  const tratamientos = new Set<string>();
  const lineas = new Map<number, LineaConversacion>();
  const grupos = new Map<string, { id: string; nombre: string; etapas: Map<string, { id: string; nombre: string }> }>();
  let conConversacion = false;
  for (const l of todos) {
    canales.add(l.canal);
    if (l.utmCampana) campanas.add(l.utmCampana);
    if (l.conversacion) {
      conConversacion = true;
      if (l.conversacion.tratamiento) tratamientos.add(l.conversacion.tratamiento);
      for (const linea of l.conversacion.lineas ?? []) if (!lineas.has(linea.id)) lineas.set(linea.id, { id: linea.id, nombre: linea.nombre });
    }
    const p = l.pipeline;
    if (p) {
      const grupo = grupos.get(p.pipelineId) ?? { id: p.pipelineId, nombre: p.pipelineNombre, etapas: new Map() };
      grupo.etapas.set(p.etapaId, { id: p.etapaId, nombre: p.etapaNombre });
      grupos.set(p.pipelineId, grupo);
    }
  }
  const porNombre = (a: { nombre: string }, b: { nombre: string }) => a.nombre.localeCompare(b.nombre, 'es');
  return {
    canales: CANALES.filter(c => canales.has(c)),
    campanas: [...campanas].sort((a, b) => a.localeCompare(b, 'es')),
    tratamientos: [...tratamientos].sort((a, b) => a.localeCompare(b, 'es')),
    etapas: [...grupos.values()].map(g => ({ id: g.id, nombre: g.nombre, etapas: [...g.etapas.values()].sort(porNombre) })).sort(porNombre),
    hayConversaciones: sincronizacionConfigurada && conConversacion,
    lineas: [...lineas.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es') || a.id - b.id),
  };
}

/**
 * Filtra, cuenta, ordena y corta una página. Reglas (las del panel desde):
 *  - un filtro solo cuenta si su selector se ofrece: «Etapa» si hay etapas; tratamiento, «quién responde» y la línea si
 *    `hayConversaciones` (uno escondido no puede dejar la lista vacía);
 *  - `conteos` cuenta con todos los filtros menos el de estado; `total`, con todos;
 *  - orden: primero lo que se movió hace poco en WhatsApp, luego lo más nuevo (y el id, para que no baile);
 *  - una página fuera de rango devuelve la última que existe.
 */
export function filtrarLeads<T extends LeadFiltrable>(
  todos: readonly T[],
  consulta: ConsultaLeads,
  opciones: { hoy: string; sincronizacionConfigurada: boolean },
): ResultadoFiltroLeads<T> {
  const porPagina = Math.min(Math.max(1, consulta.porPagina ?? LEADS_POR_PAGINA), LEADS_POR_PAGINA_MAXIMO);
  const ofrecidas = opcionesDeLeads(todos, opciones.sincronizacionConfigurada);
  if (consulta.id) {
    const uno = todos.filter(l => l.id === consulta.id);
    return { items: uno, pagina: 1, porPagina, total: uno.length, conteos: contar(uno), opciones: ofrecidas };
  }
  const busqueda = consulta.q ?? '';
  const aguja = planoBusqueda(busqueda);
  const digitos = busqueda.replace(/\D/g, '');
  const etapa = ofrecidas.etapas.length > 0 ? (consulta.etapa ?? '') : '';
  const tratamiento = ofrecidas.hayConversaciones ? (consulta.tratamiento ?? '') : '';
  const responde = ofrecidas.hayConversaciones ? (consulta.responde ?? '') : '';
  // La línea, como tratamiento y «quién responde»: sale de la conversación; sin conversaciones no filtra.
  const linea = ofrecidas.hayConversaciones && consulta.linea ? Number(consulta.linea) : null;
  const llegada = consulta.llegada ?? 'todos';
  const filtrados = todos.filter(lead => {
    if (aguja && !coincideBusquedaLead(lead, aguja, digitos)) return false;
    if (consulta.canal && lead.canal !== consulta.canal) return false;
    if (consulta.campana && lead.utmCampana !== consulta.campana) return false;
    if (!llegoEn(lead.creadoEn, llegada, opciones.hoy)) return false;
    if (etapa && lead.pipeline?.etapaId !== etapa) return false;
    const c = lead.conversacion;
    if (tratamiento && c?.tratamiento !== tratamiento) return false;
    if (responde && c?.responde !== responde) return false;
    if (linea !== null && !(c?.lineas ?? []).some(l => l.id === linea)) return false;
    return true;
  });
  const estado = consulta.estado ?? 'todos';
  // Fechas ISO e ids: se comparan por código (`<`), no con `localeCompare` (31 ms frente a 5 ms al ordenar 20.000).
  const visibles = (estado === 'todos' ? [...filtrados] : filtrados.filter(l => l.estado === estado)).sort(
    (a, b) =>
      porCodigo(b.conversacion?.ultimaActividad ?? '', a.conversacion?.ultimaActividad ?? '') ||
      porCodigo(b.creadoEn, a.creadoEn) ||
      porCodigo(b.id, a.id),
  );
  const paginas = Math.max(1, Math.ceil(visibles.length / porPagina));
  const pagina = Math.min(Math.max(1, consulta.pagina ?? 1), paginas);
  return {
    items: visibles.slice((pagina - 1) * porPagina, pagina * porPagina),
    pagina,
    porPagina,
    total: visibles.length,
    conteos: contar(filtrados),
    opciones: ofrecidas,
  };
}
