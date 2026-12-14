import { ZONA } from '../../../core/shared/utilidades/formato';
const FORMATO = new Intl.DateTimeFormat('es-CO', {
  timeZone: ZONA,
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** «20 oct, 10:01» en hora del negocio, sea cual sea la zona del equipo que abre el panel. */
export function horaNegocio(iso: string | null): string {
  if (!iso) return '';
  const fecha = new Date(iso);
  return Number.isNaN(fecha.getTime()) ? '' : FORMATO.format(fecha);
}
