/**
 * Zona horaria del negocio (nombre IANA), de la variable `ZONA_HORARIA`. Es la misma que reciben la base y los
 * servicios en docker-compose.yml; sin configurar, America/Bogota.
 */
export const ZONA_HORARIA: string = process.env.ZONA_HORARIA?.trim() || 'America/Bogota';
