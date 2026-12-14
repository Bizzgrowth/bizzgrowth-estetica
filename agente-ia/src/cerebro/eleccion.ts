/*
 * ─── Lo que pidió para buscar horarios, como lo dice el MODELO ─────────────────────────────────────────
 *
 * Antes (R7, H-R7-7 y H-R7-11) el código leía con regex lo que ella escribió («la segunda», «entre semana en la tarde»,
 * «el martes») y las herramientas obedecían eso y no al modelo: si la regex no entendía «ese me sirve», apartar_horario
 * se negaba (fila 63 de la auditoría) y la franja del modelo se pisaba con la de la regex (fila 70). Decisión del
 * responsable: el lenguaje lo entiende el modelo; aquí solo queda el cálculo de fechas sobre lo que
 * el modelo pasó a `ver_horarios` (el día, la franja y si son días entre semana o el sábado). Todo puro.
 */
import { deInstante, diaHumano, diaSemanaDe, relojAgenda } from '../motor/agenda-tiempo';

/** Lo que pidió para buscar horarios: el día, la franja y si es entre semana o en sábado (los argumentos del modelo). */
export interface PedidoDeHorario {
  fecha: string | null;
  parte: 'manana' | 'tarde' | null;
  entreSemana: boolean;
  soloSabado: boolean;
}

/** ¿Encaja el horario con lo pedido (entre semana, sábado)? Cálculo de calendario. Pura. */
export function encajaConElPedido(inicio: string, p: Pick<PedidoDeHorario, 'entreSemana' | 'soloSabado'>): boolean {
  const b = deInstante(inicio);
  if (!b) return true;
  const dia = diaSemanaDe(b.fecha);
  if (p.entreSemana && (dia === 6 || dia === 0)) return false;
  if (p.soloSabado && dia !== 6) return false;
  return true;
}

/** «el martes 17 de noviembre en la tarde», «entre semana en la mañana», «el sábado». Pura. */
export function describirPedido(p: PedidoDeHorario, ahora: Date = relojAgenda.ahora()): string | null {
  const dia = p.fecha ? diaHumano(p.fecha, ahora) : p.entreSemana ? 'entre semana' : p.soloSabado ? 'el sábado' : null;
  const parte = p.parte === 'tarde' ? 'en la tarde' : p.parte === 'manana' ? 'en la mañana' : null;
  const x = [dia, parte].filter(Boolean).join(' ');
  return x || null;
}
