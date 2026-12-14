import { PERMISO_GESTIONAR_CUENTA, ROLES_ADMINISTRATIVOS, type CodigoPermiso } from '../../comun/contratos';
import type { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorProhibido, ErrorReglaNegocio } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';

/**
 * Lo que comparten la gestión de usuarios (`casos-identidad.ts`), la
 * asignación de roles (`casos-roles.ts`) y el restablecimiento de contraseña
 * (`casos-restablecer.ts`). Vive aparte para que ninguno importe a otro.
 */

type Consultable = Pick<BaseDatos, 'query'>;

/**
 * ¿Tiene este usuario algún rol de negocio administrativo? Generar el enlace
 * de restablecimiento de alguien es poder tomar su cuenta, así que exige lo
 * mismo que darle ese rol. Los roles administrativos son los de
 * `ROLES_ADMINISTRATIVOS` (`contratos/src/roles-de-cuenta.ts`), la única lista,
 * que usan también el alta, la asignación de roles y el panel.
 */
export async function tieneRolAdministrativo(db: Consultable, usuarioId: string): Promise<boolean> {
  const consulta = await db.query<{ existe: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
       WHERE ur.usuario_id = $1 AND r.codigo = ANY($2::text[])
     ) AS existe`,
    [usuarioId, ROLES_ADMINISTRATIVOS],
  );
  return consulta.rows[0]?.existe === true;
}

/**
 * Invalida los enlaces de restablecimiento pendientes de un usuario.
 *
 * Se llama al emitir uno nuevo y cada vez que esa persona gana poder (un rol
 * de negocio administrativo o un cambio de rol de plataforma): un enlace que
 * pidió una SUPERVISIÓN para una asesora no puede seguir valiendo dos horas
 * cuando la asesora ya es AUDITORÍA (verificación).
 */
export async function invalidarEnlacesPendientes(db: Consultable, usuarioId: string): Promise<number> {
  const resultado = await db.query(
    `UPDATE restablecimientos SET invalidado_en = now()
     WHERE usuario_id = $1 AND usado_en IS NULL AND invalidado_en IS NULL`,
    [usuarioId],
  );
  return resultado.rowCount ?? 0;
}

/**
 * ¿Puede quien pregunta tomar el acceso de este destino (generar su enlace de contraseña, o restablecer su
 * verificación en dos pasos)? Exige lo mismo que nombrarlo: el de Dirección, `usuario:otorgar-owner`; el de
 * alguien con poder administrativo —owner o admin de plataforma, o un rol de negocio de `ROLES_ADMINISTRATIVOS`—,
 * `usuario:otorgar-admin`. Sin esto, una SUPERVISIÓN o un ADMIN de negocio (con Usuarios, `usuario:leer`) tomaba la
 * cuenta de un colega administrativo, y el admin de plataforma la del owner (verificación).
 */
export async function puedeTomarAccesoDe(
  db: Consultable,
  quien: Pick<Contexto, 'actor' | 'rol'>,
  destino: { id: string; rol: string },
): Promise<boolean> {
  if (destino.rol === 'owner' && !(await puedeEfectivo(db, quien, 'usuario:otorgar-owner'))) return false;
  const administrativo = destino.rol !== 'user' || (await tieneRolAdministrativo(db, destino.id));
  return !administrativo || (await puedeEfectivo(db, quien, 'usuario:otorgar-admin'));
}

//*****************************************************************//
//**** Gestión del negocio gestiona a su equipo ****//
//*****************************************************************//

type Quien = Pick<Contexto, 'actor' | 'rol'>;

/**
 * ¿Gestiona quien pregunta a las personas de SU negocio? Una persona del equipo (`user`) con
 * `usuario:gestionar-cuenta`, que hoy solo trae Gestión del negocio. El destino lo acotan siempre `soloSuEquipo`
 * (`casos-identidad.ts`) y `exigirAlcance` (`casos-roles.ts`): su cuenta, solo gente del equipo.
 */
export async function gestionaSuNegocio(db: Consultable, quien: Quien): Promise<boolean> {
  return quien.actor.rol === 'user' && (await puedeEfectivo(db, quien, PERMISO_GESTIONAR_CUENTA));
}

/**
 * ¿Puede crear, suspender o eliminar usuarios? La plataforma con su permiso (`usuario:crear`, `usuario:suspender`,
 * `usuario:eliminar`: en todos los negocios); Gestión del negocio con el suyo, solo en su negocio.
 */
export async function puedeGestionarUsuarios(
  db: Consultable,
  quien: Quien,
  dePlataforma: Extract<CodigoPermiso, 'usuario:crear' | 'usuario:suspender' | 'usuario:eliminar'>,
): Promise<boolean> {
  return (await puedeEfectivo(db, quien, dePlataforma)) || (await gestionaSuNegocio(db, quien));
}

/**
 * Los límites de quien gestiona desde un negocio, además de `soloSuEquipo`. No aplica a la plataforma.
 *
 * - Una cuenta de servicio (SISTEMA: integraciones, no es una persona) la gestiona la plataforma.
 * - El negocio nunca queda sin nadie activo en Gestión del negocio: si el cambio le quita ese papel a una persona
 *   activa que lo tiene (suspenderla, retirarla, eliminarla o cambiarle el rol: `pierdeGestion`), tiene que quedar otra.
 */
export async function exigirLimitesDelNegocio(
  db: Consultable,
  quien: Quien,
  destino: { id: string; cuenta_id: string | null; estado?: string },
  pierdeGestion: boolean,
): Promise<void> {
  if (quien.actor.rol !== 'user') return;
  const roles = await db.query<{ codigo: string }>(
    `SELECT r.codigo FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = $1`,
    [destino.id],
  );
  const codigos = roles.rows.map(fila => fila.codigo);
  if (codigos.includes('SISTEMA')) throw new ErrorProhibido('Es una cuenta de servicio: la gestiona la plataforma.');
  if (!pierdeGestion || !codigos.includes('ADMIN') || (destino.estado !== undefined && destino.estado !== 'activo')) return;
  const otra = await db.query<{ existe: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM usuarios u
         JOIN usuario_roles ur ON ur.usuario_id = u.id
         JOIN roles r ON r.id = ur.rol_id
        WHERE u.rol = 'user' AND u.cuenta_id = $1 AND u.estado = 'activo' AND u.id <> $2 AND r.codigo = 'ADMIN'
     ) AS existe`,
    [destino.cuenta_id, destino.id],
  );
  if (otra.rows[0]?.existe !== true) {
    throw new ErrorReglaNegocio('El negocio tiene que quedar con al menos una persona activa en Gestión del negocio.');
  }
}
