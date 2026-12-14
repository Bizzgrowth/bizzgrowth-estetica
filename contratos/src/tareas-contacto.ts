import type { DetalleCampo } from './errores';

//*******************************************************************//
//****  Tareas con fecha por contacto y seguimiento al no asistir  ****//
//*******************************************************************//

/** `manual`: la creó una persona; `llamada`: salió de una llamada «volver a llamar»; `no_asistio`: la creó el CRM; `regla`: una regla automática del pipeline. */
export const ORIGENES_TAREA_CONTACTO = ['manual', 'llamada', 'no_asistio', 'regla'] as const;
export type OrigenTareaContacto = (typeof ORIGENES_TAREA_CONTACTO)[number];

export const ESTADOS_TAREA_CONTACTO = ['pendiente', 'hecha', 'cancelada'] as const;
export type EstadoTareaContacto = (typeof ESTADOS_TAREA_CONTACTO)[number];

/** Largo máximo del título de una tarea: lo que hay que hacer, en una línea. */
export const TITULO_TAREA_MAX = 160;

/** Cuántas citas sin asistir marcan a una persona como «no asiste seguido» en su ficha. */
export const UMBRAL_REINCIDENCIA_NO_ASISTIO = 2;

/** Hasta cuántos días hacia adelante se puede fijar una tarea (un año). */
export const DIAS_MAXIMOS_TAREA = 366;

/** El título que se propone al crear una tarea y al marcar «volver a llamar». */
export const TITULO_VOLVER_A_LLAMAR = 'Volver a llamar';

export interface TareaContactoVista {
  id: string;
  /** De quién es: la ruta de su ficha en el CRM sale de aquí (`/panel/leads?ficha=` o `/panel/clientes?ficha=`). */
  persona: { tipo: 'lead' | 'cliente'; id: string; nombre: string };
  titulo: string;
  /** Día (AAAA-MM-DD, hora de Colombia). */
  fecha: string;
  /** Hora (HH:MM) o `null` si es para cualquier momento del día. */
  hora: string | null;
  responsable: { id: string; nombre: string } | null;
  origen: OrigenTareaContacto;
  citaId: string | null;
  estado: EstadoTareaContacto;
  /** Pendiente con fecha anterior a hoy. */
  vencida: boolean;
  creadaPorNombre: string | null;
  creadoEn: string;
  cerradaEn: string | null;
  cerradaPorNombre: string | null;
  /** Citas a las que no asistió la persona (solo clientes; 0 en un lead). */
  noAsistio: number;
}

/** Lo que muestra la ficha de una persona: sus tareas y si no asiste seguido. */
export interface SeguimientoContactoVista {
  /** Pendientes primero (por fecha) y después las cerradas más recientes. */
  tareas: TareaContactoVista[];
  /** Citas a las que no asistió. */
  noAsistio: number;
  /** `noAsistio` llega al umbral de reincidencia. */
  reincide: boolean;
}

/** La lista «Para hoy»: lo vencido y lo de hoy, de quien mira o de todo el equipo. */
export interface ParaHoyVista {
  hoy: string;
  vencidas: TareaContactoVista[];
  deHoy: TareaContactoVista[];
  /** `mias`: las de quien mira y las sin responsable; `todas`: las de todo el equipo. */
  alcance: 'mias' | 'todas';
  /** Solo la coordinación (ámbito «todos») puede ver las de todo el equipo. */
  puedeVerTodas: boolean;
}

/** Una persona del equipo a quien se le puede dejar una tarea. */
export interface ResponsableTareaVista {
  id: string;
  nombre: string;
}

export interface TareaContactoEntrada {
  titulo: string;
  fecha: string;
  hora: string | null;
  /** `undefined`: quien la crea; `null`: sin responsable. */
  responsableId: string | null | undefined;
}

export interface CambioTareaContactoEntrada {
  estado?: EstadoTareaContacto;
  fecha?: string;
  hora?: string | null;
  responsableId?: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Un día real con formato AAAA-MM-DD, o `null`. */
export function fechaTareaValida(valor: unknown): string | null {
  if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
  const fecha = new Date(`${valor}T00:00:00.000Z`);
  if (Number.isNaN(fecha.getTime()) || fecha.toISOString().slice(0, 10) !== valor) return null;
  return valor;
}

/** HH:MM de 00:00 a 23:59, o `null`. */
export function horaTareaValida(valor: unknown): string | null {
  return typeof valor === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(valor) ? valor : null;
}

/** El día de hoy en Colombia (UTC−5 todo el año), AAAA-MM-DD. */
export function hoyColombia(ahora: Date = new Date()): string {
  return new Date(ahora.getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
}

/** `fecha` + `dias` (AAAA-MM-DD). */
export function sumarDias(fecha: string, dias: number): string {
  const base = new Date(`${fecha}T00:00:00.000Z`);
  return new Date(base.getTime() + dias * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Fecha de una tarea: un día real, no antes de hoy (al crearla o moverla) y como mucho a un año. Devuelve el mensaje
 * del problema o `null` si está bien.
 */
export function problemaFechaTarea(fecha: string | null, hoy: string): string | null {
  if (!fecha) return 'Elige un día.';
  if (fecha < hoy) return 'Elige hoy o un día que venga.';
  if (fecha > sumarDias(hoy, DIAS_MAXIMOS_TAREA)) return 'Elige un día dentro del próximo año.';
  return null;
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  return !cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo) ? {} : (cuerpo as Record<string, unknown>);
}

function responsableDe(valor: unknown, detalles: DetalleCampo[]): string | null | undefined {
  if (valor === undefined) return undefined;
  if (valor === null || valor === '') return null;
  if (typeof valor === 'string' && UUID.test(valor)) return valor.toLowerCase();
  detalles.push({ campo: 'responsableId', mensaje: 'Elige a alguien del equipo.' });
  return undefined;
}

function horaDe(valor: unknown, detalles: DetalleCampo[]): string | null {
  if (valor === undefined || valor === null || valor === '') return null;
  const hora = horaTareaValida(valor);
  if (!hora) detalles.push({ campo: 'hora', mensaje: 'Escribe la hora como 09:30.' });
  return hora;
}

/** Crear una tarea: título, día (hoy o después), hora opcional y responsable. `hoy` lo da el servidor. */
export function validarTareaContacto(cuerpo: unknown, hoy: string): { detalles: DetalleCampo[]; valor: TareaContactoEntrada | null } {
  const origen = objeto(cuerpo);
  const detalles: DetalleCampo[] = [];
  const titulo = typeof origen['titulo'] === 'string' ? origen['titulo'].trim().replace(/\s+/g, ' ') : '';
  if (!titulo) detalles.push({ campo: 'titulo', mensaje: 'Escribe qué hay que hacer.' });
  else if (titulo.length > TITULO_TAREA_MAX) detalles.push({ campo: 'titulo', mensaje: `Máximo ${TITULO_TAREA_MAX} caracteres.` });
  const fecha = fechaTareaValida(origen['fecha']);
  const problema = problemaFechaTarea(fecha, hoy);
  if (problema) detalles.push({ campo: 'fecha', mensaje: problema });
  const hora = horaDe(origen['hora'], detalles);
  const responsableId = responsableDe(origen['responsableId'], detalles);
  if (detalles.length > 0 || !fecha) return { detalles, valor: null };
  return { detalles: [], valor: { titulo, fecha, hora, responsableId } };
}

/** Cerrar, reabrir, mover de día u hora, o cambiar de responsable. Al menos un cambio. */
export function validarCambioTareaContacto(cuerpo: unknown, hoy: string): { detalles: DetalleCampo[]; valor: CambioTareaContactoEntrada | null } {
  const origen = objeto(cuerpo);
  const detalles: DetalleCampo[] = [];
  const valor: CambioTareaContactoEntrada = {};
  if (origen['estado'] !== undefined) {
    const estado = origen['estado'];
    if (typeof estado === 'string' && (ESTADOS_TAREA_CONTACTO as readonly string[]).includes(estado)) valor.estado = estado as EstadoTareaContacto;
    else detalles.push({ campo: 'estado', mensaje: 'Elige pendiente, hecha o cancelada.' });
  }
  if (origen['fecha'] !== undefined) {
    const fecha = fechaTareaValida(origen['fecha']);
    const problema = problemaFechaTarea(fecha, hoy);
    if (problema) detalles.push({ campo: 'fecha', mensaje: problema });
    else valor.fecha = fecha!;
  }
  if (origen['hora'] !== undefined) valor.hora = horaDe(origen['hora'], detalles);
  const responsableId = responsableDe(origen['responsableId'], detalles);
  if (responsableId !== undefined) valor.responsableId = responsableId;
  if (detalles.length === 0 && Object.keys(valor).length === 0) detalles.push({ campo: 'general', mensaje: 'No hay nada que cambiar.' });
  return detalles.length > 0 ? { detalles, valor: null } : { detalles: [], valor };
}
