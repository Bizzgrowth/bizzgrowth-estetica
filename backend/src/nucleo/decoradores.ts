import { SetMetadata, applyDecorators } from '@nestjs/common';
import type { CodigoPermiso } from '../comun/contratos';

export const PUBLICO = 'publico';
export const Publico = () => SetMetadata(PUBLICO, true);

export const SIN_CUENTA = 'sin_cuenta';
export const SinCuenta = () => SetMetadata(SIN_CUENTA, true);

/**
 * Una ruta de la sesión (`perfil:leer`) que igual pide el segundo factor cuando es obligatorio: la portada (Inicio)
 * lleva números de los módulos. Sin esto, todo lo que va con el permiso de la sesión queda abierto sin MFA.
 */
export const EXIGE_MFA = 'exige_mfa';
export const ExigeMfa = () => SetMetadata(EXIGE_MFA, true);

/**
 * Un POST que solo consulta (una vista previa, una exportación): un rol de
 * solo lectura (`ROLES_SOLO_LECTURA`) puede usarlo. Sin esta marca, la
 * guardia le niega a ese rol todo método que escribe.
 */
export const SOLO_LEE = 'solo_lee';
export const SoloLee = () => SetMetadata(SOLO_LEE, true);

/** El permiso del módulo de la ruta (el primero de `@Permiso`). */
export const PERMISO = 'permiso';
/** Todos los que acepta la ruta: el del módulo y, si los hay, los de los módulos que leen esa ruta. */
export const PERMISOS_ACEPTADOS = 'permisos_aceptados';
/**
 * El permiso del módulo al que pertenece la ruta. Un permiso por módulo: casi
 * siempre es uno. Varios (vale cualquiera) solo en las lecturas que otro módulo
 * necesita para su propio trabajo, como buscar a la persona al agendar o al
 * registrar un pago; la ruta sigue acotada por el ámbito de quien pregunta.
 */
export const Permiso = (codigo: CodigoPermiso, ...otros: CodigoPermiso[]) =>
  applyDecorators(SetMetadata(PERMISO, codigo), SetMetadata(PERMISOS_ACEPTADOS, [codigo, ...otros]));
