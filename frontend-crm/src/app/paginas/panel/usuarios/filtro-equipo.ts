import {
  ESTADOS_USUARIO,
  ROLES_DE_CUENTA,
  rolDeCuentaDe,
  type EstadoUsuario,
  type UsuarioVista,
} from '@bizzgrowth-crm/contratos';

/**
 * Filtros de la pantalla «Equipo» (pedido).
 *
 * Todo se filtra en el navegador: `GET /api/usuarios` devuelve la lista
 * entera y cada usuario trae nombre, correo, rol de plataforma, su único rol de
 * negocio y estado. El filtro de rol es por el rol de la cuenta:
 * «Asesor comercial», no «Equipo».
 *
 * Son funciones puras para probarlas sin montar la pantalla.
 */
export interface FiltroEquipo {
  busqueda: string;
  /** Código del rol de la cuenta (`ROLES_DE_CUENTA`), `SIN_ROL` o vacío. */
  rol: string;
  estado: EstadoUsuario | '';
}

/** Sin tildes ni mayúsculas: «sofia» encuentra a «Sofía». */
export function plano(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/** Lo que pasa los tres filtros. Un filtro vacío no filtra. */
export function filtrarEquipo(items: readonly UsuarioVista[], filtro: FiltroEquipo): UsuarioVista[] {
  const aguja = plano(filtro.busqueda);
  return items.filter(usuario => {
    if (aguja && !plano(`${usuario.nombreCompleto} ${usuario.email}`).includes(aguja)) return false;
    if (filtro.rol && codigoRolDeCuenta(usuario) !== filtro.rol) return false;
    if (filtro.estado && usuario.estado !== filtro.estado) return false;
    return true;
  });
}

/** Valor del filtro para quien no tiene un rol de la lista. */
export const SIN_ROL = 'sin-rol';

/** El código del rol de la cuenta de una persona de la lista, o `SIN_ROL`. */
export function codigoRolDeCuenta(usuario: Pick<UsuarioVista, 'rol' | 'rolNegocio'>): string {
  return rolDeCuentaDe(usuario.rol, usuario.rolNegocio ? [usuario.rolNegocio] : [])?.codigo ?? SIN_ROL;
}

/**
 * Roles de cuenta que hay en la lista, en el orden de `ROLES_DE_CUENTA`, con
 * «Sin rol» al final si hace falta. Un selector con una sola opción no filtra
 * nada: la plantilla lo esconde en ese caso.
 */
export function rolesPresentes(items: readonly UsuarioVista[]): { codigo: string; nombre: string }[] {
  const hay = new Set(items.map(codigoRolDeCuenta));
  const presentes = ROLES_DE_CUENTA.filter(rol => hay.has(rol.codigo)).map(rol => ({ codigo: rol.codigo as string, nombre: rol.nombre }));
  return hay.has(SIN_ROL) ? [...presentes, { codigo: SIN_ROL, nombre: 'Sin rol' }] : presentes;
}

/** Estados que hay en la lista, en el orden del contrato (`ESTADOS_USUARIO`). */
export function estadosPresentes(items: readonly UsuarioVista[]): EstadoUsuario[] {
  const hay = new Set(items.map(usuario => usuario.estado));
  return ESTADOS_USUARIO.filter(estado => hay.has(estado));
}
