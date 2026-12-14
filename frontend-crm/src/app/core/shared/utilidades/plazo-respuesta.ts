/**
 * El tiempo de primera respuesta de un lead dicho en palabras: «Vence en 2 h», «Vencido hace 3 días», «Respondido».
 * Un porcentaje del plazo («30737 % del plazo») no le dice nada a nadie; cuánto falta o cuánto lleva vencido, sí.
 */

const MINUTO_MS = 60_000;
const HORA_MS = 60 * MINUTO_MS;
const DIA_MS = 24 * HORA_MS;

/** «5 min», «3 h», «1 día», «21 días». Por debajo de un minuto, «1 min». Desde dos días, en días. */
export function duracionEnPalabras(ms: number): string {
  const valor = Math.max(0, ms);
  if (valor < HORA_MS) return `${Math.max(1, Math.round(valor / MINUTO_MS))} min`;
  if (valor < 2 * DIA_MS) return `${Math.max(1, Math.floor(valor / HORA_MS))} h`;
  const dias = Math.floor(valor / DIA_MS);
  return `${dias} ${dias === 1 ? 'día' : 'días'}`;
}

/** Lo que hace falta del lead (`FilaPanelLeads`): si sigue sin respuesta, cuándo vence; y desde cuándo espera. */
export interface PlazoLead {
  /** `null` si ya tuvo primera respuesta (el reloj se detuvo). */
  porcentajeSla: number | null;
  /** Cuándo vence el plazo; `null` si ya tuvo respuesta. */
  slaVenceEn: string | null;
  minutosDesdeCreacion: number;
}

/**
 * «Respondido» si ya tuvo primera respuesta; si no, «Vence en 40 min» o «Vencido hace 3 días». Sin fecha de
 * vencimiento (no debería pasar), cuánto lleva esperando: «Sin respuesta hace 2 h».
 */
export function textoPlazoRespuesta(lead: PlazoLead, ahora: number = Date.now()): string {
  if (lead.porcentajeSla === null) return 'Respondido';
  const vence = lead.slaVenceEn ? Date.parse(lead.slaVenceEn) : Number.NaN;
  if (Number.isNaN(vence)) return `Sin respuesta hace ${duracionEnPalabras(lead.minutosDesdeCreacion * MINUTO_MS)}`;
  if (vence > ahora) return `Vence en ${duracionEnPalabras(vence - ahora)}`;
  return `Vencido hace ${duracionEnPalabras(ahora - vence)}`;
}
