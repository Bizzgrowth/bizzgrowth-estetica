/**
 * «Llenar el día desde» de un profesional: la hora desde la que se llena su día. Los cupos que empiezan antes de esa
 * hora solo se ofrecen cuando ese mismo día ya no le queda ningún cupo libre desde esa hora («comiénceme la agenda
 * desde las 9; si ya se llena, póngame las 8»). Sin hora, no cambia nada.
 *
 * Se guarda en `profesionales.preferencias_agenda.llenarDesde` (`HH:MM` del negocio) y lo usan la agenda (la siguiente
 * hora libre que se sugiere) y la Agenda de la IA (los cupos que ofrece y los que deja apartar).
 */

export const CLAVE_LLENAR_DESDE = 'llenarDesde';

const ES_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

export function esHoraLlenarDesde(valor: unknown): valor is string {
  return typeof valor === 'string' && ES_HORA.test(valor);
}

/** La hora guardada en las preferencias de agenda del profesional, o `null` si no tiene (o está mal escrita). */
export function llenarDesdeDe(preferencias: unknown): string | null {
  if (!preferencias || typeof preferencias !== 'object') return null;
  const valor = (preferencias as Record<string, unknown>)[CLAVE_LLENAR_DESDE];
  return esHoraLlenarDesde(valor) ? valor : null;
}

function minutos(hora: string): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

/**
 * Los cupos de UN profesional que se pueden ofrecer con su «llenar el día desde». `dia` da la fecha del negocio del cupo
 * (AAAA-MM-DD) y `minuto`, su hora de inicio en minutos del día. Un cupo antes de la hora se queda solo si ese día no
 * hay ningún cupo de la lista desde la hora. Conserva el orden. Pura.
 */
export function filtrarLlenarDesde<T>(cupos: readonly T[], llenarDesde: string | null | undefined, dia: (cupo: T) => string, minuto: (cupo: T) => number): T[] {
  if (!esHoraLlenarDesde(llenarDesde)) return [...cupos];
  const desde = minutos(llenarDesde);
  const diasConCupoDesde = new Set(cupos.filter(c => minuto(c) >= desde).map(dia));
  return cupos.filter(c => minuto(c) >= desde || !diasConCupoDesde.has(dia(c)));
}

/** ¿Un cupo que empieza en `minuto` (minutos del día) queda antes de la hora de «llenar el día desde»? */
export function antesDeLlenarDesde(llenarDesde: string | null | undefined, minuto: number): boolean {
  return esHoraLlenarDesde(llenarDesde) && minuto < minutos(llenarDesde);
}
