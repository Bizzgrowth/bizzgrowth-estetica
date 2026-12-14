import type { CodigoError, DetalleCampo } from '../comun/contratos';

export abstract class ErrorAplicacion extends Error {
  abstract readonly codigo: CodigoError;
  abstract readonly estadoHttp: number;
  readonly detalles: DetalleCampo[];
  constructor(mensaje: string, detalles: DetalleCampo[] = []) {
    super(mensaje);
    this.detalles = detalles;
  }
}

export class ErrorNoAutenticado extends ErrorAplicacion {
  readonly codigo = 'no_autenticado' as const;
  readonly estadoHttp = 401;
  constructor(mensaje = 'Debes iniciar sesión.') {
    super(mensaje);
  }
}

export class ErrorProhibido extends ErrorAplicacion {
  readonly codigo = 'prohibido' as const;
  readonly estadoHttp = 403;
  constructor(mensaje = 'No tienes permiso para esta acción.') {
    super(mensaje);
  }
}

export class ErrorNoEncontrado extends ErrorAplicacion {
  readonly codigo = 'no_encontrado' as const;
  readonly estadoHttp = 404;
  constructor(mensaje = 'No encontramos ese registro. Vuelve a cargar la página.') {
    super(mensaje);
  }
}

export class ErrorConflicto extends ErrorAplicacion {
  readonly codigo = 'conflicto' as const;
  readonly estadoHttp = 409;
  constructor(mensaje: string, detalles: DetalleCampo[] = []) {
    super(mensaje, detalles);
  }
}

export class ErrorValidacion extends ErrorAplicacion {
  readonly codigo = 'validacion' as const;
  readonly estadoHttp = 422;
  constructor(mensaje: string, detalles: DetalleCampo[]) {
    super(mensaje, detalles);
  }
}

export class ErrorReglaNegocio extends ErrorAplicacion {
  readonly codigo = 'regla_negocio' as const;
  readonly estadoHttp = 422;
  constructor(mensaje: string, detalles: DetalleCampo[] = []) {
    super(mensaje, detalles);
  }
}

export class ErrorBloqueado extends ErrorAplicacion {
  readonly codigo = 'bloqueado' as const;
  readonly estadoHttp = 423;
  constructor(mensaje = 'La cuenta quedó bloqueada 15 minutos tras 5 intentos fallidos.') {
    super(mensaje);
  }
}

// 
/**
 * Un rol administrativo sin segundo factor activo, con `CRM_MFA_OBLIGATORIA`
 * encendido: solo puede usar su perfil y activar la MFA. Es un 403 con código
 * propio, distinto de `prohibido`, para que el panel lleve a la persona a
 * activarla en lugar de decirle que no tiene permiso (lo tiene).
 */
export class ErrorMfaRequerida extends ErrorAplicacion {
  readonly codigo = 'mfa_requerida' as const;
  readonly estadoHttp = 403;
  constructor(
    mensaje = 'Tu rol debe tener el código de seguridad (la verificación en dos pasos). Actívalo en «Mi cuenta»; hasta entonces solo puedes usar tu perfil.',
  ) {
    super(mensaje);
  }
}

/**
 * La cuenta entró con la contraseña que le puso otra persona (`usuarios.debe_cambiar_contrasena`): solo puede usar su
 * perfil y cambiarla. Es un 403 con código propio para que el panel lleve a la persona a cambiarla.
 */
export class ErrorContrasenaPorCambiar extends ErrorAplicacion {
  readonly codigo = 'contrasena_por_cambiar' as const;
  readonly estadoHttp = 403;
  constructor(mensaje = 'Antes de seguir, cambia la contraseña que te dieron por una tuya.') {
    super(mensaje);
  }
}

export function esViolacionUnica(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === '23505';
}
