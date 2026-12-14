/**
 * reglas de la Agenda de la IA por servicio.: «que la agenda de la IA
 * tenga las reglas que usa la operación real»: cuánto dura el cupo de un servicio, qué días y en qué horas se
 * ofrece y si solo se ofrece cuando atiende alguno de sus profesionales.
 *
 * Un dato, un solo dueño:
 * - los profesionales que hacen cada servicio son los de «Servicios › quién lo atiende» (`matriz_routing`) y
 *   sus ausencias, las de la agenda de cada profesional (`bloqueos_profesional`, 067). Aquí solo se elige si cuentan;
 * el cupo por franja (`capacidadFranja`, 4 por), el margen, el horizonte y la caducidad de las apartadas siguen
 * en los ajustes de la Agenda de la IA. La IA solo agenda asesorías (peso 1): una cita más larga que una
 *   franja ocupa un cupo en cada franja que toca.
 *
 * Sin efecto al desplegar: un servicio sin regla se agenda como hoy (la franja del horario base, cualquier día y
 * hora del horario, sin mirar profesionales). Tabla en `backend/sql/144_agenda_ia_reglas_servicio.sql`.
 */
import type { DetalleCampo } from './errores';

/** Límites que también exige la base (144). */
export const LIMITES_REGLA_SERVICIO_AGENDA_IA = {
  /** Duración del cupo en minutos, múltiplo de 5, de 15 minutos a 8 horas. */
  duracionMin: { min: 15, max: 480, paso: 5 },
} as const;

/** Rutas del panel, relativas a `/api/agenda-ia/` (ver: `agenda-ia:ver` o `administrar`; cambiar: `agenda-ia:administrar`). */
export const RUTAS_REGLAS_SERVICIO_AGENDA_IA = {
  /** `GET` → `ReglaServicioAgendaIa[]`: todos los servicios activos del catálogo, con o sin regla. */
  lista: 'servicios',
  /** `PUT servicios/:servicioId/regla` (`PeticionReglaServicioAgendaIa`) y `DELETE` (vuelve a «como los demás»). */
  regla: (servicioId: string) => `servicios/${servicioId}/regla`,
} as const;

/** Lo que el negocio decide para un servicio. `null` en cada campo = sin límite (como los demás servicios). */
export interface PeticionReglaServicioAgendaIa {
  /** Días en que se ofrece (0 domingo … 6 sábado). `null` = todos los días del horario base. */
  dias: number[] | null;
  /** Desde qué hora se ofrece (`HH:MM` de Bogotá). `null` = desde que abre. */
  desde: string | null;
  /** Hasta qué hora debe haber terminado la cita (`HH:MM`). `null` = hasta que cierra. */
  hasta: string | null;
  /** Cuánto dura el cupo, en minutos. `null` = lo que dura una franja. */
  duracionMin: number | null;
  /** Solo se ofrece cuando atiende alguno de sus profesionales (según su agenda y sus ausencias). */
  segunProfesionales: boolean;
}

/** Un servicio del catálogo con su regla (si la tiene) y lo que viene de su dueño, de solo lectura. */
export interface ReglaServicioAgendaIa extends PeticionReglaServicioAgendaIa {
  servicioId: string;
  servicio: string;
  categoria: string | null;
  /** Tiene regla propia; sin ella, todos los campos están como los demás. */
  tieneRegla: boolean;
  /** Quiénes lo hacen («Servicios › quién lo atiende»). Vacía: nadie marcado. */
  profesionales: string[];
  actualizadoPor: string | null;
  actualizadoEn: string | null;
}

/**
 * Lo que manda `franjas` al agente cuando el servicio tiene regla propia (`reglaServicio`, opcional: sin regla
 * la respuesta no cambia). Un texto llano para que el agente explique por qué no hay un día u hora, sin inventarlo.
 */
export interface ReglaServicioParaAgente {
  resumen: string;
}

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const NOMBRES_DIA = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'] as const;

function minutos(hora: string): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

/** «8:00 a. m.», «1:30 p. m.». */
export function horaLlanaAgendaIa(hora: string): string {
  const total = minutos(hora);
  const h = Math.floor(total / 60);
  const m = String(total % 60).padStart(2, '0');
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m} ${h < 12 ? 'a. m.' : 'p. m.'}`;
}

/** «los lunes, miércoles y viernes». */
function diasLlanos(dias: readonly number[]): string {
  const nombres = [...new Set(dias)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map(d => NOMBRES_DIA[d] ?? '');
  if (nombres.length === 1) return `los ${nombres[0]}`;
  return `los ${nombres.slice(0, -1).join(', ')} y ${nombres.at(-1)}`;
}

/**
 * La regla en una frase llana (panel y agente). `null` si no limita nada. Pura.
 * Ej.: «Se ofrece los martes y jueves, de 8:00 a. m. a 12:00 p. m.; la cita dura 90 minutos; solo cuando atiende alguno de
 * sus profesionales.»
 */
export function resumenReglaServicioAgendaIa(r: PeticionReglaServicioAgendaIa): string | null {
  const partes: string[] = [];
  const cuando: string[] = [];
  if (r.dias && r.dias.length > 0 && r.dias.length < 7) cuando.push(diasLlanos(r.dias));
  if (r.desde && r.hasta) cuando.push(`de ${horaLlanaAgendaIa(r.desde)} a ${horaLlanaAgendaIa(r.hasta)}`);
  else if (r.desde) cuando.push(`desde las ${horaLlanaAgendaIa(r.desde)}`);
  else if (r.hasta) cuando.push(`hasta las ${horaLlanaAgendaIa(r.hasta)}`);
  if (cuando.length) partes.push(`Se ofrece ${cuando.join(', ')}`);
  if (r.duracionMin) partes.push(`la cita dura ${r.duracionMin} minutos`);
  if (r.segunProfesionales) partes.push('solo cuando atiende alguno de sus profesionales');
  if (!partes.length) return null;
  const texto = partes.join('; ');
  const frase = `${texto.charAt(0).toUpperCase()}${texto.slice(1)}`;
  return frase.endsWith('.') ? frase : `${frase}.`;
}

/** ¿La regla limita algo? Sin nada, guardarla es lo mismo que no tenerla. */
export function reglaServicioLimita(r: PeticionReglaServicioAgendaIa): boolean {
  return resumenReglaServicioAgendaIa(r) !== null;
}

/** Valida el cuerpo de `PUT servicios/:id/regla`. Pura. */
export function validarReglaServicioAgendaIa(cuerpo: unknown): { valor: PeticionReglaServicioAgendaIa | null; detalles: DetalleCampo[] } {
  const detalles: DetalleCampo[] = [];
  const o = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
  if (!o) return { valor: null, detalles: [{ campo: 'regla', mensaje: 'Debe ser un objeto.' }] };
  const conocidas = ['dias', 'desde', 'hasta', 'duracionMin', 'segunProfesionales'];
  for (const clave of Object.keys(o)) if (!conocidas.includes(clave)) detalles.push({ campo: clave, mensaje: 'Campo desconocido.' });

  let dias: number[] | null = null;
  if (o.dias !== undefined && o.dias !== null) {
    if (!Array.isArray(o.dias) || o.dias.some(d => typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)) {
      detalles.push({ campo: 'dias', mensaje: 'Elige los días de la semana (de domingo a sábado).' });
    } else {
      const unicos = [...new Set(o.dias as number[])].sort((a, b) => a - b);
      if (unicos.length === 0) detalles.push({ campo: 'dias', mensaje: 'Elige al menos un día, o deja «Todos los días».' });
      // Los siete días es lo mismo que no limitar.
      dias = unicos.length === 7 ? null : unicos;
    }
  }
  const hora = (valor: unknown, campo: 'desde' | 'hasta'): string | null => {
    if (valor === undefined || valor === null || valor === '') return null;
    if (typeof valor !== 'string' || !HORA.test(valor.trim())) {
      detalles.push({ campo, mensaje: 'Usa una hora como 08:00.' });
      return null;
    }
    return valor.trim();
  };
  const desde = hora(o.desde, 'desde');
  const hasta = hora(o.hasta, 'hasta');
  if (desde && hasta && minutos(hasta) <= minutos(desde)) detalles.push({ campo: 'hasta', mensaje: '«Hasta» debe ser después de «Desde».' });

  let duracionMin: number | null = null;
  if (o.duracionMin !== undefined && o.duracionMin !== null && o.duracionMin !== '') {
    const { min, max, paso } = LIMITES_REGLA_SERVICIO_AGENDA_IA.duracionMin;
    const n = typeof o.duracionMin === 'number' ? o.duracionMin : Number.NaN;
    if (!Number.isInteger(n) || n < min || n > max || n % paso !== 0) {
      detalles.push({ campo: 'duracionMin', mensaje: `Entre ${min} y ${max} minutos, de ${paso} en ${paso}.` });
    } else duracionMin = n;
  }
  if (desde && hasta && duracionMin && minutos(hasta) - minutos(desde) < duracionMin) {
    detalles.push({ campo: 'duracionMin', mensaje: 'La cita no cabe entre «Desde» y «Hasta».' });
  }

  let segunProfesionales = false;
  if (o.segunProfesionales !== undefined && o.segunProfesionales !== null) {
    if (typeof o.segunProfesionales !== 'boolean') detalles.push({ campo: 'segunProfesionales', mensaje: 'Sí o no.' });
    else segunProfesionales = o.segunProfesionales;
  }
  if (detalles.length) return { valor: null, detalles };
  return { valor: { dias, desde, hasta, duracionMin, segunProfesionales }, detalles: [] };
}
