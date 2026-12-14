import type { CodigoPermiso } from '../comun/contratos';

/**
 * Modo de la instalación: una sola institución (por defecto) o varias.
 *
 * El software admite varias instituciones en la misma base, cada una con su
 * `cuenta_id`. Una instalación dedicada a una sola institución no necesita
 * las funciones que crean, archivan o eliminan instituciones, ni las que
 * actúan sobre todas a la vez: aquí se apagan para cualquier rol, incluidos
 * los de plataforma, de modo que ninguna persona de la institución las ve en
 * el panel ni las alcanza por la API.
 *
 * Solo `CRM_MULTICUENTA=encendido` las enciende. Vacío, `apagado` o cualquier
 * otro valor las deja apagadas. Como toda variable de entorno, cambiarla
 * exige reiniciar la API.
 */
export const VARIABLE_MULTICUENTA = 'CRM_MULTICUENTA';

/**
 * Permisos cuyo efecto alcanza a otras instituciones o a todas a la vez:
 *
 * - `cuenta:crear`, `cuenta:archivar`, `cuenta:eliminar`: dar de alta otra
 *   institución, dejarla en solo lectura o borrarla con todos sus datos.
 * - `chatbot:pausar-plataforma`: apagar el asistente en todas las
 *   instituciones a la vez. La pausa de la propia institución
 *   (`POST /agente/cortar` con `ia:gestionar`, alcance cuenta o canal)
 *   sigue disponible.
 * - `ajuste:plataforma`: la bandera global de pausa, la misma de arriba.
 *
 * Con la instalación en modo de una sola institución, la guardia responde 404
 * a las rutas que los exigen y `/sesion/yo` no los anuncia.
 */
export const PERMISOS_MULTICUENTA = [
  'cuenta:crear',
  'cuenta:archivar',
  'cuenta:eliminar',
  'chatbot:pausar-plataforma',
  'ajuste:plataforma',
] as const satisfies readonly CodigoPermiso[];

/** ¿Está encendido el modo de varias instituciones? */
export function multicuentaEncendida(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return (entorno[VARIABLE_MULTICUENTA] ?? '').trim().toLowerCase() === 'encendido';
}

/** ¿Este permiso está apagado en esta instalación, sea cual sea el rol? */
export function permisoApagadoEnInstalacion(permiso: string, entorno: NodeJS.ProcessEnv = process.env): boolean {
  return !multicuentaEncendida(entorno) && (PERMISOS_MULTICUENTA as readonly string[]).includes(permiso);
}

/** Aviso al arrancar si el valor de la variable no se entiende. */
export function avisoVariableMulticuenta(entorno: NodeJS.ProcessEnv = process.env): string | null {
  const valor = (entorno[VARIABLE_MULTICUENTA] ?? '').trim().toLowerCase();
  if (valor === '' || valor === 'encendido' || valor === 'apagado') return null;
  return `${VARIABLE_MULTICUENTA}=«${valor}» no se entiende: la instalación queda con una sola institución (solo «encendido» admite varias).`;
}
