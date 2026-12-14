import { ZONA_HORARIA } from '../../nucleo/zona';
import type { RazonAlternativasCita } from '../../comun/contratos';
import { CalendarioZona } from '../../agenda/calendario';

/**
 * Reglas puras de la reasignación asistida: qué servicio nombra el motivo de una cita, a quién se le puede pasar
 * y en qué orden, y si un profesional está libre a esa hora. Sin base de datos: `casos-reasignacion.ts` lee y llama aquí.
 */

const zona = new CalendarioZona(ZONA_HORARIA);

/** Sin tildes, en minúsculas y con un solo espacio: «Plan  Botulínica» → «servicio de ejemplo». */
export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * El servicio del catálogo que nombra el motivo de la cita («Asesoría de servicio de ejemplo» → «Plan
 * botulínica»). Si nombra varios, el de nombre más largo (el más específico). Se compara por palabras completas.
 */
export function servicioDelMotivo<T extends { nombre: string }>(motivo: string | null, servicios: readonly T[]): T | null {
  if (!motivo) return null;
  const texto = ` ${normalizar(motivo)} `;
  let mejor: T | null = null;
  for (const p of servicios) {
    const nombre = normalizar(p.nombre);
    if (!nombre || !texto.includes(` ${nombre} `)) continue;
    if (!mejor || nombre.length > normalizar(mejor.nombre).length) mejor = p;
  }
  return mejor;
}

/** Una fila de «Quién lo atiende» (`matriz_routing`). */
export interface FilaQuienLoAtiende {
  servicioId: string;
  profesionalId: string;
  prioridad: number;
}

/**
 * Los profesionales a los que se les puede ofrecer la cita, en orden, sin el ausente:
 * - con servicio reconocido: los de su «Quién lo atiende», en ese orden;
 * - si no: los que hacen alguno de los servicios del ausente, por su mejor lugar en esas listas;
 * - si el ausente no tiene servicios: todos (`todos`), por nombre.
 * Los empates se ordenan por nombre.
 */
export function candidatosEnOrden(
  ausenteId: string,
  servicioId: string | null,
  matriz: readonly FilaQuienLoAtiende[],
  activos: readonly { id: string; nombre: string }[],
): { razon: RazonAlternativasCita; ids: string[] } {
  const nombre = new Map(activos.map(e => [e.id, e.nombre]));
  const ordenar = (lugar: Map<string, number>) =>
    [...lugar.entries()]
      .filter(([id]) => id !== ausenteId && nombre.has(id))
      .sort((a, b) => a[1] - b[1] || (nombre.get(a[0]) ?? '').localeCompare(nombre.get(b[0]) ?? '', 'es'))
      .map(([id]) => id);
  const mejorLugar = (filas: readonly FilaQuienLoAtiende[]) => {
    const lugar = new Map<string, number>();
    for (const f of filas) lugar.set(f.profesionalId, Math.min(lugar.get(f.profesionalId) ?? Infinity, f.prioridad));
    return lugar;
  };
  if (servicioId) {
    return { razon: 'servicio', ids: ordenar(mejorLugar(matriz.filter(f => f.servicioId === servicioId))) };
  }
  const delAusente = new Set(matriz.filter(f => f.profesionalId === ausenteId).map(f => f.servicioId));
  if (delAusente.size > 0) {
    return { razon: 'comparten', ids: ordenar(mejorLugar(matriz.filter(f => delAusente.has(f.servicioId)))) };
  }
  const todos = new Map(activos.map(e => [e.id, 0]));
  return { razon: 'todos', ids: ordenar(todos) };
}

/** Un bloqueo de profesional tal como está guardado (puntual con instantes, o semanal con día y horas del negocio). */
export interface BloqueoGuardado {
  clase: 'puntual' | 'semanal';
  inicio: Date | null;
  fin: Date | null;
  diaSemana: number | null;
  horaInicio: string | null;
  horaFin: string | null;
}

function minutosDe(hora: string): number {
  const [h, m] = hora.slice(0, 5).split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Día de la semana (0 domingo) y minutos del día de un instante, en hora del negocio. */
function enBogota(instante: Date): { dia: number; minutos: number } {
  const p = zona.partes(instante);
  return { dia: p.diaSemana, minutos: p.hora * 60 + p.minuto };
}

/** ¿El tramo [inicio, fin) cruza el bloqueo? Un semanal se mira en el día del negocio del inicio del tramo. */
export function cruzaBloqueo(inicio: Date, fin: Date, b: BloqueoGuardado): boolean {
  if (b.clase === 'puntual') return !!b.inicio && !!b.fin && b.inicio.getTime() < fin.getTime() && b.fin.getTime() > inicio.getTime();
  if (b.diaSemana === null || !b.horaInicio || !b.horaFin) return false;
  const desde = enBogota(inicio);
  if (desde.dia !== b.diaSemana) return false;
  const hasta = desde.minutos + Math.round((fin.getTime() - inicio.getTime()) / 60_000);
  return minutosDe(b.horaInicio) < hasta && minutosDe(b.horaFin) > desde.minutos;
}

/**
 * ¿El tramo cae dentro de alguna franja de su horario semanal? Sin horario cargado no se sabe: cuenta como libre (la
 * agenda a mano tampoco impide agendar fuera del horario).
 */
export function dentroDelHorario(inicio: Date, fin: Date, franjas: readonly { diaSemana: number; horaInicio: string; horaFin: string }[]): boolean {
  if (franjas.length === 0) return true;
  const desde = enBogota(inicio);
  const hasta = desde.minutos + Math.round((fin.getTime() - inicio.getTime()) / 60_000);
  return franjas.some(f => f.diaSemana === desde.dia && minutosDe(f.horaInicio) <= desde.minutos && minutosDe(f.horaFin) >= hasta);
}

/** ¿Está libre a esa hora? Sin otra cita encima, sin un bloqueo y dentro de su horario (si lo tiene). */
export function estaLibre(
  inicio: Date,
  fin: Date,
  ocupado: { citas: readonly { inicio: Date; fin: Date }[]; bloqueos: readonly BloqueoGuardado[]; franjas: readonly { diaSemana: number; horaInicio: string; horaFin: string }[] },
): boolean {
  if (ocupado.citas.some(c => c.inicio.getTime() < fin.getTime() && c.fin.getTime() > inicio.getTime())) return false;
  if (ocupado.bloqueos.some(b => cruzaBloqueo(inicio, fin, b))) return false;
  return dentroDelHorario(inicio, fin, ocupado.franjas);
}
