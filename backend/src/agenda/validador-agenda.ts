import { desfaseZonaMs } from '../nucleo/zona';
import type { MotivoValidacionCita, ResultadoValidacionCita } from '../comun/contratos';

/**
 * ¿Se puede poner una cita en ese tramo de la agenda de un profesional?
 * (AGENDA-CALENDARIO, pedido del usuario, punto 8).
 *
 * Es una función pura: recibe lo que hay en la base ya leído (lo lee
 * `CasosAgenda`) y no consulta nada. Así se prueba sin base de datos y la
 * misma regla sirve al crear, al reprogramar y al «validar sin guardar» del
 * diálogo.
 *
 * **Lo único que impide agendar a mano es que el profesional ya esté
 * ocupado**: que tenga otra cita viva que se cruce con ese tramo. Decisión del
 * responsable: cuando el personal agenda o reprograma en el CRM,
 * no se miran la jornada del profesional, sus bloqueos propios (pausas,
 * ausencias), los festivos ni los
 * bloqueos de la agenda de la IA (`agenda_ia_bloqueos`, 042). El calendario
 * los sigue pintando para que se vean, pero no impiden elegir el hueco. Las
 * reglas de horario son del agente de IA, que solo ofrece cupos en el horario
 * laboral (su propia agenda, `modulos/agenda-ia`).
 *
 * Fuera de eso solo se rechaza un tramo imposible: un fin que no va después
 * del inicio o una cita que pasa de un día a otro.
 *
 * Los mensajes van en tuteo y nunca nombran a un cliente: el de cruce no
 * dice de quién es la otra cita.
 */

/** Otra cita viva (ni cancelada ni liberada) del mismo profesional. */
export interface OcupacionValidacion {
  id: string;
  inicio: Date;
  fin: Date;
}

export interface DatosValidacionAgenda {
  inicio: Date;
  fin: Date;
  /** La cita que se está moviendo: no se cruza consigo misma. */
  citaId?: string | null;
  citas: readonly OcupacionValidacion[];
}

const VALIDA: ResultadoValidacionCita = { valida: true, motivo: null, mensaje: null };

function rechazo(motivo: MotivoValidacionCita, mensaje: string): ResultadoValidacionCita {
  return { valida: false, motivo, mensaje };
}

/** Día y minuto del día en la zona del negocio. */
function enBogota(instante: Date): { fecha: string; minutos: number } {
  const local = new Date(instante.getTime() + desfaseZonaMs(instante));
  return {
    fecha: local.toISOString().slice(0, 10),
    minutos: local.getUTCHours() * 60 + local.getUTCMinutes() + local.getUTCSeconds() / 60,
  };
}

/** Dos tramos semiabiertos [a, b) y [c, d) se pisan. Tocarse en el borde no es cruzarse. */
function sePisan(a: number, b: number, c: number, d: number): boolean {
  return a < d && c < b;
}

export function validarAgenda(datos: DatosValidacionAgenda): ResultadoValidacionCita {
  const inicioMs = datos.inicio.getTime();
  const finMs = datos.fin.getTime();
  if (!Number.isFinite(inicioMs) || !Number.isFinite(finMs) || finMs <= inicioMs) {
    return rechazo('fuera_de_horario', 'La hora de fin tiene que ser posterior a la de inicio.');
  }
  // Una cita no pasa de un día a otro; terminar justo a medianoche sí vale.
  const desde = enBogota(datos.inicio);
  const hasta = enBogota(datos.fin);
  const mismoDia = hasta.fecha === desde.fecha || (hasta.minutos === 0 && finMs - inicioMs <= 86_400_000);
  if (!mismoDia) return rechazo('fuera_de_horario', 'Una cita empieza y termina el mismo día.');

  // Cruce con otra cita viva del mismo profesional: el profesional ya está ocupado.
  const cruza = datos.citas.some(
    cita => cita.id !== datos.citaId && sePisan(inicioMs, finMs, cita.inicio.getTime(), cita.fin.getTime()),
  );
  if (cruza) return rechazo('cruce_cita', 'El profesional ya está ocupado en ese horario.');

  return VALIDA;
}

/** Un bloqueo de la agenda del profesional (`bloqueos_profesional`, 067), tal como se lee de la base. */
export interface BloqueoValidacion {
  clase: 'puntual' | 'semanal';
  inicio: Date | null;
  fin: Date | null;
  /** Semanal: 0 domingo … 6 sábado y horas HH:MM del negocio. */
  diaSemana: number | null;
  horaInicio: string | null;
  horaFin: string | null;
  tipo: string;
}

const NOMBRE_BLOQUEO: Record<string, string> = {
  almuerzo: 'almuerzo',
  congreso: 'congreso',
  vacaciones: 'vacaciones',
  otro: 'ausencia',
};

/**
 * El aviso de «ese horario está bloqueado en la agenda del profesional», o
 * `null` si el tramo no toca ningún bloqueo. No decide si se puede agendar
 * (eso es `validarAgenda`): solo lo dice. Tocarse en el borde no es cruzarse.
 */
export function avisoBloqueo(inicio: Date, fin: Date, bloqueos: readonly BloqueoValidacion[]): string | null {
  const desde = enBogota(inicio);
  const hasta = enBogota(fin);
  const finMin = hasta.fecha === desde.fecha ? hasta.minutos : 24 * 60;
  const dia = new Date(`${desde.fecha}T12:00:00Z`).getUTCDay();
  const aMinutos = (hora: string) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5));
  const cruzado = bloqueos.find(b => {
    if (b.clase === 'puntual') {
      return !!b.inicio && !!b.fin && sePisan(inicio.getTime(), fin.getTime(), b.inicio.getTime(), b.fin.getTime());
    }
    if (b.diaSemana !== dia || !b.horaInicio || !b.horaFin) return false;
    return sePisan(desde.minutos, finMin, aMinutos(b.horaInicio), aMinutos(b.horaFin));
  });
  if (!cruzado) return null;
  const nombre = NOMBRE_BLOQUEO[cruzado.tipo] ?? 'ausencia';
  return `Ese horario está bloqueado en la agenda del profesional (${nombre}). Se puede agendar igual: confírmalo con el profesional.`;
}

/** Una franja de la jornada semanal del profesional (`disponibilidad`): 0 domingo … 6 sábado y horas HH:MM del negocio. */
export interface FranjaValidacion {
  diaSemana: number;
  horaInicio: string;
  horaFin: string;
}

const NOMBRE_DIA = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'];

/** «8:00», «14:30»: la hora como la lee el negocio. */
function horaLegible(minutos: number): string {
  return `${Math.floor(minutos / 60)}:${String(minutos % 60).padStart(2, '0')}`;
}

/**
 * Las franjas de un día en minutos, ordenadas y unidas cuando se tocan o se pisan (8:00–9:00 y 9:00–13:00 son
 * 8:00–13:00).
 */
export function franjasDelDia(franjas: readonly FranjaValidacion[], dia: number): { desde: number; hasta: number }[] {
  const aMinutos = (hora: string) => Number(hora.slice(0, 2)) * 60 + Number(hora.slice(3, 5));
  const delDia = franjas
    .filter(f => f.diaSemana === dia)
    .map(f => ({ desde: aMinutos(f.horaInicio), hasta: aMinutos(f.horaFin) }))
    .sort((a, b) => a.desde - b.desde);
  const unidas: { desde: number; hasta: number }[] = [];
  for (const f of delDia) {
    const ultima = unidas[unidas.length - 1];
    if (ultima && f.desde <= ultima.hasta) ultima.hasta = Math.max(ultima.hasta, f.hasta);
    else unidas.push({ ...f });
  }
  return unidas;
}

/**
 * El aviso de «esa hora está fuera del horario del profesional», o `null` si cabe entera en una de sus franjas de ese
 * día o si no tiene horario cargado (no hay con qué comparar). No decide si se puede agendar (a mano se puede): solo lo
 * dice, con el horario de ese día para que quien agenda proponga otra hora.
 */
export function avisoJornada(inicio: Date, fin: Date, franjas: readonly FranjaValidacion[], nombre: string): string | null {
  if (franjas.length === 0) return null;
  const desde = enBogota(inicio);
  const hasta = enBogota(fin);
  const finMin = hasta.fecha === desde.fecha ? hasta.minutos : 24 * 60;
  const dia = new Date(`${desde.fecha}T12:00:00Z`).getUTCDay();
  const delDia = franjasDelDia(franjas, dia);
  if (delDia.some(f => f.desde <= desde.minutos && f.hasta >= finMin)) return null;
  const quien = nombre.trim() || 'el profesional';
  if (delDia.length === 0) {
    return `Fuera del horario de ${quien}: los ${NOMBRE_DIA[dia]} no atiende. Se puede agendar igual: confírmalo con el profesional.`;
  }
  const horas = delDia.map(f => `${horaLegible(f.desde)} a ${horaLegible(f.hasta)}`).join(' y de ');
  return `Fuera del horario de ${quien}: ese día atiende de ${horas}. Se puede agendar igual: confírmalo con el profesional.`;
}
