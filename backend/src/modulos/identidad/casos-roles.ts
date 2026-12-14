import { Injectable } from '@nestjs/common';
import { FabricaRol, esRolAdministrativo, esRolDelNegocio, rolDeCuentaPorCodigo, type CodigoPermiso, type NombreRol } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { permisosDeNegocio, permisosEfectivos, puedeEfectivo } from '../../nucleo/guardia';
import { exigirLimitesDelNegocio, gestionaSuNegocio, invalidarEnlacesPendientes } from './poder-administrativo';
import { asegurarFichaProfesional } from '../agenda/ficha-profesional';

export type AmbitoPermiso = 'todos' | 'propios';

export interface RolVista {
  id: string;
  codigo: string;
  nombre: string;
  descripcion: string;
  exigeMfa: boolean;
  permisos: { codigo: string; ambito: AmbitoPermiso }[];
}

/**
 * Catálogo de roles de negocio, con RECEPCIÓN añadido por.
 *
 * Los roles de negocio conviven con los tres de plataforma de `usuarios.rol`:
 * el rol de plataforma decide la frontera dura (quién administra cuentas y
 * usuarios) y estos dicen qué hace cada persona del equipo dentro de su cuenta.
 * Una cuenta, un rol: una persona del equipo tiene
 * exactamente uno, que se elige entero; nunca se suman. La migración 091 lo
 * garantiza con un índice único en `usuario_roles(usuario_id)`.
 *
 * El catálogo vive en la base y no en código porque es un documento que el
 * cliente revisa y firma: tiene que poder consultarse y auditarse.
 */
@Injectable()
export class CasosRoles {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  async listar(): Promise<{ items: RolVista[] }> {
    const roles = await this.db.query<{
      id: string;
      codigo: string;
      nombre: string;
      descripcion: string;
      exige_mfa: boolean;
    }>(`SELECT id, codigo, nombre, descripcion, exige_mfa FROM roles ORDER BY codigo`);

    const permisos = await this.db.query<{ rol_id: string; permiso_codigo: string; ambito: AmbitoPermiso }>(
      `SELECT rol_id, permiso_codigo, ambito FROM rol_permisos`,
    );

    return {
      items: roles.rows.map(rol => ({
        id: rol.id,
        codigo: rol.codigo,
        nombre: rol.nombre,
        descripcion: rol.descripcion,
        exigeMfa: rol.exige_mfa,
        permisos: permisos.rows
          .filter(fila => fila.rol_id === rol.id)
          .map(fila => ({ codigo: fila.permiso_codigo, ambito: fila.ambito }))
          .sort((a, b) => a.codigo.localeCompare(b.codigo)),
      })),
    };
  }

  /** Roles de negocio asignados a un usuario, sin comprobar quién pregunta. */
  async rolesDe(usuarioId: string): Promise<string[]> {
    const consulta = await this.db.query<{ codigo: string }>(
      `SELECT r.codigo FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = $1 ORDER BY r.codigo`,
      [usuarioId],
    );
    return consulta.rows.map(fila => fila.codigo);
  }

  /**
   * Roles de un usuario y sus permisos efectivos (la misma regla de la guardia),
   * comprobando que quien pregunta puede verlo: un admin no inspecciona a gente
   * de otra cuenta. Con los permisos, Usuarios enseña qué módulos ve la persona.
   */
  async rolesVisibles(contexto: Contexto, usuarioId: string): Promise<{ roles: string[]; permisos: CodigoPermiso[] }> {
    const consulta = await this.db.query<{ rol: NombreRol; cuenta_id: string | null }>(
      `SELECT rol, cuenta_id FROM usuarios WHERE id = $1`,
      [usuarioId],
    );
    const destino = consulta.rows[0];
    if (!destino) throw new ErrorNoEncontrado('No encontramos ese usuario.');
    this.exigirAlcance(contexto, destino);
    return {
      roles: await this.rolesDe(usuarioId),
      permisos: await permisosEfectivos(this.db, usuarioId, FabricaRol.desde(destino.rol)),
    };
  }

  /**
   * Aislamiento: un admin de plataforma no toca a gente de otra cuenta ni los
   * roles de negocio de dirección o de otra administración, y una persona del
   * equipo (`user`, con un rol de negocio que gestiona usuarios) solo toca al
   * equipo de SU cuenta. Solo el owner opera de forma transversal. Se responde
   * «no encontrado» para no delatar que existe.
   */
  private exigirAlcance(contexto: Contexto, destino: { rol: string; cuenta_id: string | null }): void {
    if (contexto.actor.rol === 'admin' && destino.rol !== 'user') {
      throw new ErrorNoEncontrado('No encontramos ese usuario.');
    }
    if (contexto.actor.rol === 'user') {
      if (destino.rol !== 'user' || destino.cuenta_id === null || destino.cuenta_id !== contexto.actor.cuentaId) {
        throw new ErrorNoEncontrado('No encontramos ese usuario.');
      }
      return;
    }
    if (
      contexto.actor.rol !== 'owner' &&
      destino.cuenta_id !== null &&
      destino.cuenta_id !== contexto.actor.cuentaId &&
      destino.cuenta_id !== contexto.cuentaId
    ) {
      throw new ErrorNoEncontrado('No encontramos ese usuario.');
    }
  }

  /**
   * Permisos que suman los roles de negocio de un usuario. Se combinan con los
   * del rol de plataforma: el acceso es la unión, nunca la intersección, y los
   * de plataforma no cuentan (`permisosDeNegocio`, la regla de la guardia).
   */
  async permisosDe(usuarioId: string): Promise<CodigoPermiso[]> {
    return permisosDeNegocio(this.db, usuarioId);
  }

  /** ¿Alguno de sus roles de negocio exige segundo factor? */
  async exigeMfa(usuarioId: string): Promise<boolean> {
    const consulta = await this.db.query<{ existe: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
         WHERE ur.usuario_id = $1 AND r.exige_mfa
       ) AS existe`,
      [usuarioId],
    );
    return consulta.rows[0]?.existe === true;
  }

  /**
   * Cambia el rol de una persona del equipo: llega exactamente uno
   * (`{ roles: ['ASESOR'] }`) y sustituye al que tenía. Dos o más, ninguno o
   * uno que no se ofrece: 422. Dirección y Administración no llevan rol de
   * negocio: su rol es el de plataforma.
   */
  async asignar(contexto: Contexto, usuarioId: string, cuerpo: unknown): Promise<{ roles: string[] }> {
    const codigo = this.leerCodigo(cuerpo);

    const usuario = await this.db.query<{ id: string; rol: string; cuenta_id: string | null }>(
      `SELECT id, rol, cuenta_id FROM usuarios WHERE id = $1`,
      [usuarioId],
    );
    const destino = usuario.rows[0];
    if (!destino) throw new ErrorNoEncontrado('No encontramos ese usuario.');
    this.exigirAlcance(contexto, destino);
    if (destino.rol !== 'user') {
      throw new ErrorValidacion('Dirección y Administración no llevan otro rol.', [
        { campo: 'roles', mensaje: 'Su rol ya dice lo que pueden hacer.' },
      ]);
    }

    const antes = await this.rolesDe(usuarioId);
    const codigos = [codigo];
    // desde un negocio nadie cambia su propio rol (como en `PATCH /usuarios/:id`), ni toca una cuenta de
    // servicio, ni deja el negocio sin Gestión del negocio activa.
    if (contexto.actor.rol === 'user' && usuarioId === contexto.actor.id && !antes.includes(codigo)) {
      throw new ErrorReglaNegocio('No puedes cambiar tu propio rol.');
    }
    await this.puedeOtorgar(contexto, antes, codigos, usuarioId);
    const estado = await this.db.query<{ estado: string }>(`SELECT estado FROM usuarios WHERE id = $1`, [usuarioId]);
    await exigirLimitesDelNegocio(this.db, contexto, { ...destino, estado: estado.rows[0]?.estado }, antes.includes('ADMIN') && codigo !== 'ADMIN');

    const roles = await this.db.query<{ id: string; codigo: string }>(
      `SELECT id, codigo FROM roles WHERE codigo = $1`,
      [codigo],
    );
    const rol = roles.rows[0];
    if (!rol) {
      throw new ErrorValidacion('Ese rol no existe.', [{ campo: 'roles', mensaje: `No existe: ${codigo}.` }]);
    }

    // Quien gana un rol administrativo no puede seguir con un enlace de
    // restablecimiento que pidió alguien sin poder para nombrarlo.
    const ganaPoder = esRolAdministrativo(codigo) && !antes.includes(codigo);
    await this.db.transaccion(async cliente => {
      await cliente.query(`DELETE FROM usuario_roles WHERE usuario_id = $1`, [usuarioId]);
      await cliente.query(
        `INSERT INTO usuario_roles (usuario_id, rol_id, asignado_por) VALUES ($1, $2, $3)`,
        [usuarioId, rol.id, contexto.actor.id],
      );
      // con el rol Profesional, su ficha (sale en la Agenda); sin él, no hace nada.
      await asegurarFichaProfesional(cliente, usuarioId);
      if (ganaPoder) await invalidarEnlacesPendientes(cliente, usuarioId);
    });

    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: 'roles_asignados',
      recurso: 'usuario',
      recursoId: usuarioId,
      solicitudId: contexto.solicitudId,
      antes: { roles: antes },
      despues: { roles: codigos },
    });
    return { roles: codigos };
  }

  /**
   * Quién puede conceder o retirar qué.
   *
   * Sin esto, el módulo Usuarios bastaría para asignarse el rol ADMIN
   * y con él los 46 permisos, incluido el kill switch: una escalada de
   * privilegios por la puerta de atrás. Añadir **o quitar** un rol que da
   * poder administrativo exige el mismo permiso que nombrar a un admin: si
   * solo se mirara la lista nueva, un admin de plataforma retiraba la
   * SUPERVISIÓN que nombró el owner. Se
   * compara antes y después, así que conservar el rol tal cual no exige nada.
   * Y nadie se otorga a sí mismo uno de esos roles —quien lo necesite debe
   * pedírselo a otra persona, que es lo que deja rastro en la auditoría—.
   *
   * (147): Gestión del negocio (`usuario:gestionar-cuenta`) da y quita
   * cualquier rol del negocio a su equipo (`exigirAlcance` ya acotó el
   * destino a su cuenta), también los administrativos; SISTEMA no, porque no
   * se ofrece (`esRolDelNegocio`). Es la regla de `puedeOtorgarRol` en
   * `contratos`, la misma que usa el panel.
   */
  private async puedeOtorgar(contexto: Contexto, antes: string[], despues: string[], usuarioId: string): Promise<void> {
    const anadidos = despues.filter(codigo => esRolAdministrativo(codigo) && !antes.includes(codigo));
    const quitados = antes.filter(codigo => esRolAdministrativo(codigo) && !despues.includes(codigo));
    if (anadidos.length === 0 && quitados.length === 0) return;

    const desdelNegocio = [...anadidos, ...quitados].every(esRolDelNegocio) && (await gestionaSuNegocio(this.db, contexto));
    if (!desdelNegocio && !(await puedeEfectivo(this.db, contexto, 'usuario:otorgar-admin'))) {
      const verbo = anadidos.length > 0 ? 'asignar' : 'quitar';
      throw new ErrorProhibido(
        `Para ${verbo} ${[...anadidos, ...quitados].join(', ')} hace falta permiso para nombrar administradores.`,
      );
    }
    if (anadidos.length > 0 && usuarioId === contexto.actor.id) {
      throw new ErrorProhibido('No puedes asignarte a ti mismo un rol administrativo.');
    }
  }

  /** El único código de rol del cuerpo `{ roles: [codigo] }`. */
  private leerCodigo(cuerpo: unknown): string {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [
        { campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' },
      ]);
    }
    const origen = cuerpo as Record<string, unknown>;
    if (!Array.isArray(origen.roles) || origen.roles.some(valor => typeof valor !== 'string')) {
      throw new ErrorValidacion('Indica el rol.', [
        { campo: 'roles', mensaje: 'Debe ser una lista con el código del rol.' },
      ]);
    }
    if (origen.roles.length !== 1) {
      throw new ErrorValidacion(origen.roles.length === 0 ? 'Elige el rol de la persona.' : 'Cada persona lleva un solo rol.', [
        { campo: 'roles', mensaje: 'Exactamente un rol.' },
      ]);
    }
    const codigo = origen.roles[0] as string;
    const elegido = rolDeCuentaPorCodigo(codigo);
    // Solo los que se ofrecen a una persona del equipo: ni `owner`/`admin`
    // (eso es el rol de plataforma) ni los técnicos SISTEMA y ETIQUETAS.
    if (!elegido || !elegido.negocio) {
      throw new ErrorValidacion('Ese rol no se puede asignar.', [{ campo: 'roles', mensaje: `No se asigna: ${codigo}.` }]);
    }
    return elegido.negocio;
  }
}
