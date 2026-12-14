/**
 * Zona horaria del negocio (nombre IANA): la variable `ZONA_HORARIA` cuando hay proceso Node (API y agente), o
 * `BIZZ_CONFIG.zonaHoraria` de `config.js` en el panel (navegador); sin configurar, America/Bogota.
 */
const global = globalThis as {
  process?: { env?: Record<string, string | undefined> };
  BIZZ_CONFIG?: { zonaHoraria?: string };
};
export const ZONA_HORARIA: string =
  global.process?.env?.ZONA_HORARIA?.trim() || global.BIZZ_CONFIG?.zonaHoraria?.trim() || 'America/Bogota';
