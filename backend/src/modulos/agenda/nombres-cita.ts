import type { EstadoCita } from '../../comun/contratos';

/** Cómo se nombra cada estado de la cita en los mensajes de la pantalla. */
export const NOMBRE_ESTADO_CITA: Readonly<Record<EstadoCita, string>> = {
  propuesta: 'por confirmar',
  confirmada_local: 'confirmada',
  asistio: 'atendida',
  no_asistio: 'marcada como «no asistió»',
  cancelada: 'cancelada',
  liberada: 'liberada',
};

/** El nombre de un estado de cita; si llega uno desconocido, «en otro estado». */
export function nombreEstadoCita(estado: string): string {
  return (NOMBRE_ESTADO_CITA as Readonly<Record<string, string>>)[estado] ?? 'en otro estado';
}
