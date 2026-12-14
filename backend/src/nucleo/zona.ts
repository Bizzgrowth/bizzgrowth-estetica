/**
 * Zona horaria del negocio (nombre IANA), de la variable `ZONA_HORARIA`. Es la misma que reciben la base y los
 * servicios en docker-compose.yml; sin configurar, `America/Bogota`.
 */
export const ZONA_HORARIA: string = process.env.ZONA_HORARIA?.trim() || 'America/Bogota';

const FORMATO_DIA = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA, year: 'numeric', month: '2-digit', day: '2-digit' });
const FORMATO_DESFASE = new Intl.DateTimeFormat('en-US', { timeZone: ZONA_HORARIA, timeZoneName: 'longOffset' });

/** El día AAAA-MM-DD de un instante en la zona del negocio. Pura. */
export function diaEnZona(instante: Date | number): string {
  return FORMATO_DIA.format(instante);
}

/** Desfase de la zona del negocio en ese instante, en milisegundos respecto de UTC (−18 000 000 para UTC−5). Pura. */
export function desfaseZonaMs(instante: Date | number): number {
  const nombre = FORMATO_DESFASE.formatToParts(instante).find(p => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /^GMT(?:([+−-])(\d{1,2})(?::(\d{2}))?)?$/.exec(nombre);
  if (!m || !m[1]) return 0;
  const ms = (Number(m[2]) * 60 + Number(m[3] ?? 0)) * 60_000;
  return m[1] === '+' ? ms : -ms;
}

/** El desfase de la zona en ese instante como texto ISO: `-05:00`, `+01:00`, `+00:00`. Pura. */
export function desfaseZona(instante: Date | number): string {
  const ms = desfaseZonaMs(instante);
  const minutos = Math.abs(ms) / 60_000;
  const hh = String(Math.floor(minutos / 60)).padStart(2, '0');
  const mm = String(minutos % 60).padStart(2, '0');
  return `${ms < 0 ? '-' : '+'}${hh}:${mm}`;
}

/**
 * El instante en que los relojes de la zona del negocio marcan `fecha` (AAAA-MM-DD) y `hora` (HH:MM o HH:MM:SS), con
 * el horario de verano de la zona si lo tiene. Pura. Una fecha inexistente da `Invalid Date`.
 */
export function instanteEnZona(fecha: string, hora = '00:00:00'): Date {
  const completa = /^\d{2}:\d{2}$/.test(hora) ? `${hora}:00` : hora;
  const comoUtc = Date.parse(`${fecha}T${completa}Z`);
  if (Number.isNaN(comoUtc)) return new Date(NaN);
  const primero = comoUtc - desfaseZonaMs(comoUtc);
  return new Date(comoUtc - desfaseZonaMs(primero));
}

/** El instante en que empieza el día `fecha` (AAAA-MM-DD) en la zona del negocio. Pura. */
export function inicioDiaEnZona(fecha: string): Date {
  return instanteEnZona(fecha, '00:00:00');
}
