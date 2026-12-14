import { ROLES_DE_CUENTA, puedeOtorgarRol, rolDeCuentaDe, type CodigoPermiso, type RolDeCuenta, type UsuarioVista } from '@bizzgrowth-crm/contratos';

/**
 * ¿La sesión es de una persona del equipo de un negocio (`user`)? Gestión del negocio gestiona a su equipo con
 * `usuario:gestionar-cuenta` solo desde su negocio: la plataforma tiene sus propios permisos.
 */
export function sesionDeUnNegocio(sesion: { usuario?: () => Pick<UsuarioVista, 'rol'> | null }): boolean {
  return sesion.usuario?.()?.rol === 'user';
}

/**
 * Qué roles de cuenta ofrece esta sesión. Solo los que puede dar: el
 * backend rechaza lo demás (`casos-identidad.ts` y `casos-roles.ts`) y
 * ofrecer opciones que van a fallar es una trampa. Las reglas de quién nombra
 * a quién son las de `puedeOtorgarRol`, en `contratos`: Gestión del negocio
 * (`deUnNegocio` y `usuario:gestionar-cuenta`) da cualquier rol de la
 * negocio, nunca Dirección ni Administración.
 */
export function rolesQuePuedeDar(puede: (permiso: CodigoPermiso) => boolean, soloEquipo = false, deUnNegocio = false): RolDeCuenta[] {
  return ROLES_DE_CUENTA.filter(rol => {
    if (soloEquipo && rol.plataforma !== 'user') return false;
    return puedeOtorgarRol(rol, puede, deUnNegocio);
  });
}

/** ¿Esta sesión puede dar o quitar este rol? */
export function rolOtorgable(rol: RolDeCuenta, puede: (permiso: CodigoPermiso) => boolean, deUnNegocio = false): boolean {
  return puedeOtorgarRol(rol, puede, deUnNegocio);
}

/**
 * El nombre del rol de una cuenta de la lista: «Dirección», «Administración» o
 * el de su único rol de negocio. Sin rol (o con uno técnico), «Sin rol».
 */
export function nombreRolDeCuenta(usuario: Pick<UsuarioVista, 'rol' | 'rolNegocio'>): string {
  const rol = rolDeCuentaDe(usuario.rol, usuario.rolNegocio ? [usuario.rolNegocio] : []);
  return rol?.nombre ?? 'Sin rol';
}
