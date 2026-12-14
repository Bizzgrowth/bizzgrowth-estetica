export const CODIGOS_ERROR = [
  'no_autenticado',
  'prohibido',
  'no_encontrado',
  'conflicto',
  'validacion',
  'regla_negocio',
  'bloqueado',
  // 429: el limitador de peticiones por IP (nucleo/limitador.ts).
  'demasiadas_peticiones',
  // 403 de la guardia a un rol administrativo sin segundo factor activo, con CRM_MFA_OBLIGATORIA=encendido.
  'mfa_requerida',
  // 403 de la guardia a quien entra con la contraseña que le puso otra persona: solo puede usar su perfil hasta cambiarla.
  'contrasena_por_cambiar',
  'error_interno',
] as const;

export type CodigoError = (typeof CODIGOS_ERROR)[number];

export interface DetalleCampo {
  campo: string;
  mensaje: string;
}

/** Cuerpo único de error. El frontend muestra exactamente estos campos. */
export interface CuerpoError {
  codigo: CodigoError;
  mensaje: string;
  detalles: DetalleCampo[];
  solicitudId: string;
}

export function aplanarDetalles(nodos: Array<DetalleCampo | DetalleCampo[]>): DetalleCampo[] {
  if (nodos.length === 0) return [];
  const [cabeza, ...resto] = nodos;
  if (cabeza === undefined) return aplanarDetalles(resto);
  const propios = Array.isArray(cabeza) ? aplanarDetalles(cabeza) : [cabeza];
  return propios.concat(aplanarDetalles(resto));
}
