import { ZONA_HORARIA, instanteEnZona } from '../../nucleo/zona';
/**
 * Cálculo del calendario de un protocolo.
 *
 * Lógica pura, sin base ni HTTP, para poder probar las fechas sin levantar
 * nada. Dos reglas sostienen todo lo demás:
 *
 * 1. El seguimiento de los días 1-3 se hace **también en días no laborales**
 * no se corre por festivos ni domingos. Un cliente operado el
 *    viernes necesita que le pregunten el sábado.
 * 2. Un **control** sí se agenda en día hábil, porque exige que el negocio
 * esté abierta y que esté el mismo profesional.
 */

export interface HitoCalculable {
  hitoId: string;
  orden: number;
  nombre: string;
  tipo: 'seguimiento' | 'control' | 'reactivacion';
  diasDesdeServicio: number;
  ventanaDias: number;
  pideFoto: boolean;
}

export interface TareaCalculada {
  hitoId: string;
  orden: number;
  nombre: string;
  tipo: 'seguimiento' | 'control' | 'reactivacion';
  objetivoEn: Date;
  ventanaHasta: Date;
  pideFoto: boolean;
}

export { FESTIVOS_NACIONALES, PRIMER_ANIO_FESTIVOS, ULTIMO_ANIO_FESTIVOS, domingoDePascua, festivosColombiaDelAnio, festivosColombiaConNombre, nombreDelFestivo } from '../../nucleo/festivos';
import { FESTIVOS_NACIONALES } from '../../nucleo/festivos';

/** Fecha en la zona horaria del negocio como AAAA-MM-DD, sin depender de la zona del proceso. */
export function fechaBogota(momento: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONA_HORARIA,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(momento);
}

/** Día de la semana en la zona del negocio: 0 domingo … 6 sábado. */
export function diaSemanaBogota(momento: Date): number {
  const nombre = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONA_HORARIA,
    weekday: 'short',
  }).format(momento);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(nombre);
}

/** ¿Es día hábil en Colombia? Domingo y festivo no lo son. */
export function esHabil(momento: Date): boolean {
  const dia = diaSemanaBogota(momento);
  if (dia === 0) return false;
  return !FESTIVOS_NACIONALES.has(fechaBogota(momento));
}

/** Siguiente día hábil, incluido el propio si ya lo es. */
export function siguienteHabil(momento: Date): Date {
  const resultado = new Date(momento);
  // Tope de 10 días: sin él, un error en la lista de festivos colgaría el
  // proceso en un bucle infinito en producción.
  for (let intento = 0; intento < 10 && !esHabil(resultado); intento += 1) {
    resultado.setUTCDate(resultado.getUTCDate() + 1);
  }
  return resultado;
}

const DIA_MS = 86_400_000;

/**
 * Calcula las tareas de un protocolo a partir de la fecha del servicio.
 *
 * `horaContacto` es la hora local del negocio a la que se contacta al cliente.
 * Está marcada como [PENDIENTE CLIENTE] en, así que se recibe como
 * parámetro configurable en lugar de fijarla aquí.
 */
export function calcularTareas(
  ejecutadoEn: Date,
  hitos: HitoCalculable[],
  horaContacto = 10,
): TareaCalculada[] {
  return hitos.map(hito => {
    const bruto = new Date(ejecutadoEn.getTime() + hito.diasDesdeServicio * DIA_MS);
    const conHora = fijarHoraBogota(bruto, horaContacto);

    // El seguimiento de días 1-3 se hace también en días no laborales.
    // Un control, en cambio, necesita el negocio abierta y al profesional.
    const objetivoEn = hito.tipo === 'seguimiento' ? conHora : siguienteHabil(conHora);

    return {
      hitoId: hito.hitoId,
      orden: hito.orden,
      nombre: hito.nombre,
      tipo: hito.tipo,
      objetivoEn,
      ventanaHasta: new Date(objetivoEn.getTime() + hito.ventanaDias * DIA_MS),
      pideFoto: hito.pideFoto,
    };
  });
}

/** Fija la hora local de la zona del negocio sobre una fecha (con su horario de verano, si lo tiene). */
export function fijarHoraBogota(momento: Date, hora: number): Date {
  return instanteEnZona(fechaBogota(momento), `${String(hora).padStart(2, '0')}:00`);
}

/**
 * ¿Se le puede escribir a este cliente por motivo comercial? (
 * ).
 *
 * «No se persigue al cliente por ítems pendientes de la cotización hasta
 * después del control.» La regla protege al cliente, así que ante la duda el
 * resultado es no escribir: si hay control pendiente, no pasa, salvo excepción
 * vigente y aprobada por una persona.
 */
export function puedeRecibirComercial(
  tieneControlPendiente: boolean,
  excepcionVigente: boolean,
): boolean {
  if (!tieneControlPendiente) return true;
  return excepcionVigente;
}

/**
 * Umbral de avance del plan para invitar a reseñar: ≥ 70 % de los ítems de sus
 * órdenes ejecutados (parametrizable entre 70 y 80 %).
 */
export const UMBRAL_AVANCE_RESENA = 0.7;

/** Plazo del contacto humano tras un CSAT de 1-2. */
export const PLAZO_CONTACTO_HUMANO_MS = 24 * 3_600_000;

/** El gating operativo de. Nada de esto depende de la nota. */
export interface ElegibilidadResena {
  /** Tiene asistencia a un control registrada. */
  controlAsistido: boolean;
  /** Fracción de ítems de sus órdenes emitidas o ejecutadas que ya se hicieron; `null` si no tiene. */
  avancePlan: number | null;
}

/**
 * Clasifica un CSAT según la opción por defecto de, que rige
 * desde que venció su plazo sin otra decisión.
 *
 * - **Reseña:** la invitación es para todo encuestado que cumpla el gating
 *   operativo (control asistido y avance del plan ≥ umbral), **sin mirar la
 *   nota**. Invitar solo a los de 5★ es *review gating*, que Google Business
 * Profile prohíbe (spec de P4, marcador). Aquí solo se marca: el
 *   gancho es de P9, que no actúa hasta que el cliente lo active por escrito y
 * se le haya informado por escrito de este cambio frente a.
 * - **Recuperación:** una nota de 1-2 **además** abre el contacto humano, que
 *   debe hacerse antes de 24 h. Se añade a la invitación; no la sustituye.
 */
export function clasificarCsat(
  puntaje: number,
  elegibilidad: ElegibilidadResena,
  umbral: number = UMBRAL_AVANCE_RESENA,
): {
  requiereRecuperacion: boolean;
  candidataResena: boolean;
} {
  if (!(umbral >= 0.7 && umbral <= 0.8)) {
    throw new RangeError('El umbral de avance para reseñas va de 0,70 a 0,80.');
  }
  const { controlAsistido, avancePlan } = elegibilidad;
  return {
    requiereRecuperacion: puntaje <= 2,
    candidataResena: controlAsistido && avancePlan !== null && avancePlan >= umbral,
  };
}
