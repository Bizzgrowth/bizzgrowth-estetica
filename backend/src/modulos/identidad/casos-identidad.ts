import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  FabricaRol,
  ValidadorCredenciales,
  esRolAdministrativo,
  ValidadorUsuario,
  type CuentaVista,
  type EstadoUsuario,
  type NombreRol,
  type SesionEmitida,
  type UsuarioVista,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorBloqueado, ErrorConflicto, ErrorNoAutenticado, ErrorNoEncontrado, ErrorProhibido, ErrorReglaNegocio, ErrorValidacion, esViolacionUnica } from '../../nucleo/errores-http';
import { esDeSoloLectura, mfaPorActivarAlEntrar, permisosEfectivos, puedeEfectivo } from '../../nucleo/guardia';
import { HasherContrasena } from '../../nucleo/hasher';
import { TokenOpaco, Tokens } from '../../nucleo/tokens';
import { RegistroAccesos, type NuevoAcceso } from '../trazabilidad/registro-accesos';
import { CasosMfa } from './casos-mfa';
import { asegurarFichaProfesional } from '../agenda/ficha-profesional';
import { exigirLimitesDelNegocio, gestionaSuNegocio, invalidarEnlacesPendientes, puedeGestionarUsuarios } from './poder-administrativo';

interface FilaUsuario {
  id: string;
  nombre_completo: string;
  /** Cómo prefiere que le llamen; lo usa el panel para saludar. */
  nombre_corto: string | null;
  email: string;
  password_hash: string;
  rol: NombreRol;
  cuenta_id: string | null;
  estado: EstadoUsuario;
  fallas_login: number;
  bloqueado_hasta: Date | null;
  /** Foto de perfil (data URL) o null para el avatar generado (066). */
  foto?: string | null;
  /** La contraseña la puso otra persona y aún no la cambió (017). */
  debe_cambiar_contrasena?: boolean;
}

/**
 * Margen en el que un refresh ya usado se acepta otra vez y da un par nuevo de la misma sesión: dos pestañas que
 * renuevan a la vez, o el mismo navegador que reintenta porque no le llegó la respuesta (la API se reinició, el proxy
 * cortó). El panel reintenta la renovación tres veces con 10 s de límite cada una y 1, 2 y 4 s de espera (menos de
 * 50 s en total), así que el margen lo cubre. Pasado el margen, un refresh ya usado que vuelve a llegar es una copia:
 * revoca toda la sesión.
 */
export const MARGEN_REINTENTO_REFRESCO_MS = 60_000;

/**
 * Respuesta del login cuando el usuario tiene segundo factor activo: no hay
 * sesión todavía, solo un ticket de un solo uso que se canjea al presentar el
 * código. Una contraseña correcta, por sí sola, no deja nada utilizable.
 */
export interface DesafioMfaEmitido {
  mfaRequerido: true;
  ticket: string;
  expiraEn: number;
}

/**
 * la sesión del segundo paso, con lo que el navegador necesita además: el token de «Recordar este equipo» (si
 * se marcó; el navegador lo guarda y lo manda al entrar) y, si se entró con un código de recuperación, cuántos quedan.
 */
export type SesionConSegundoFactor = SesionEmitida & {
  equipoRecordado?: { token: string; expiraEn: string };
  codigosRecuperacionRestantes?: number;
};

@Injectable()
export class CasosIdentidad {
  private readonly opaco = new TokenOpaco();
  constructor(
    private readonly db: BaseDatos,
    private readonly hasher: HasherContrasena,
    private readonly tokens: Tokens,
    private readonly auditor: Auditor,
    private readonly mfa: CasosMfa,
    // el historial de accesos (opcional: un módulo de prueba sin él sigue igual).
    @Optional() @Inject(RegistroAccesos) private readonly accesos?: RegistroAccesos,
  ) {}

  /** un acceso al CRM en el historial (nunca lanza). */
  private acceso(
    evento: NuevoAcceso['evento'],
    datos: Omit<NuevoAcceso, 'origen' | 'evento'> & { fila?: Pick<FilaUsuario, 'id' | 'nombre_completo' | 'email' | 'cuenta_id'> } = {},
  ): Promise<void> {
    if (!this.accesos) return Promise.resolve();
    const { fila, ...resto } = datos;
    return this.accesos.registrar({
      origen: 'crm',
      evento,
      ...(fila ? { usuario: { id: fila.id, nombre: fila.nombre_completo, correo: fila.email }, cuentaId: fila.cuenta_id } : {}),
      ...resto,
    });
  }

  async entrar(cuerpo: unknown, solicitudId: string): Promise<SesionEmitida | DesafioMfaEmitido> {
    const validado = new ValidadorCredenciales().validar(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa el inicio de sesión.', validado.detalles);
    const consulta = await this.db.query<FilaUsuario>(`SELECT * FROM usuarios WHERE email = $1`, [validado.valor.email]);
    const usuario = consulta.rows[0];
    if (!usuario) {
      await this.auditor.registrar({ cuentaId: null, actorId: null, accion: 'login_fallido', recurso: 'sesion', recursoId: null, solicitudId, despues: { email: 'desconocido' } });
      await this.acceso('inicio_fallido', { resultado: 'usuario_desconocido', correoIntentado: validado.valor.email, solicitudId });
      throw new ErrorNoAutenticado('Correo o contraseña incorrectos.');
    }
    if (usuario.bloqueado_hasta && usuario.bloqueado_hasta.getTime() > Date.now()) {
      await this.acceso('inicio_fallido', { resultado: 'bloqueado', fila: usuario, solicitudId });
      throw new ErrorBloqueado();
    }
    if (usuario.estado !== 'activo') {
      await this.acceso('inicio_fallido', { resultado: 'inactivo', fila: usuario, solicitudId });
      throw new ErrorNoAutenticado('El usuario no está activo.');
    }
    const coincide = await this.hasher.coincide(usuario.password_hash, validado.valor.contrasena);
    if (!coincide) {
      const fallas = usuario.fallas_login + 1;
      if (fallas >= 5) {
        await this.db.query(`UPDATE usuarios SET fallas_login = 0, bloqueado_hasta = now() + interval '15 minutes' WHERE id = $1`, [usuario.id]);
        await this.acceso('inicio_fallido', { resultado: 'contrasena_incorrecta', fila: usuario, solicitudId, detalle: { fallas, bloqueada: true } });
        throw new ErrorBloqueado();
      }
      await this.db.query(`UPDATE usuarios SET fallas_login = $2 WHERE id = $1`, [usuario.id, fallas]);
      await this.acceso('inicio_fallido', { resultado: 'contrasena_incorrecta', fila: usuario, solicitudId, detalle: { fallas } });
      throw new ErrorNoAutenticado('Correo o contraseña incorrectos.');
    }
    if (usuario.rol === 'user' && usuario.cuenta_id) {
      const cuenta = await this.db.query<{ estado: string }>(`SELECT estado FROM cuentas WHERE id = $1`, [usuario.cuenta_id]);
      if (cuenta.rows[0]?.estado === 'archivada') {
        await this.acceso('inicio_fallido', { resultado: 'cuenta_archivada', fila: usuario, solicitudId });
        throw new ErrorReglaNegocio('Tu negocio está archivada: no puedes entrar. Habla con quien administra la plataforma.');
      }
    }
    await this.db.query(`UPDATE usuarios SET fallas_login = 0, bloqueado_hasta = NULL, ultimo_login = now() WHERE id = $1`, [usuario.id]);

    // Con segundo factor activo la contraseña solo abre el primer paso: se
    // entrega un ticket, no una sesión.: salvo en un equipo que la
    // persona pidió recordar (30 días) al dar su código; la contraseña sí.
    const exigeCodigo = await this.mfa.exigido(usuario.id);
    const equipoRecordado = exigeCodigo && (await this.mfa.equipoRecordado(usuario.id, this.objeto(cuerpo).equipos));
    if (exigeCodigo && !equipoRecordado) {
      const desafio = await this.mfa.emitirDesafio(usuario.id);
      await this.auditor.registrar({
        cuentaId: usuario.cuenta_id,
        actorId: usuario.id,
        accion: 'login_mfa_pendiente',
        recurso: 'sesion',
        recursoId: usuario.id,
        solicitudId,
      });
      await this.acceso('segundo_factor', { fila: usuario, solicitudId });
      return { mfaRequerido: true, ticket: desafio.ticket, expiraEn: desafio.expiraEn };
    }

    const emitida: SesionEmitida = await this.emitir(usuario);
    // Ya se le exige el código y no lo tiene: entra solo para activarlo (el panel la lleva a esa pantalla).
    if (!exigeCodigo && (await mfaPorActivarAlEntrar(this.db, usuario.id, usuario.rol))) emitida.mfaPorActivar = true;
    await this.auditor.registrar({
      cuentaId: usuario.cuenta_id,
      actorId: usuario.id,
      accion: 'login',
      recurso: 'sesion',
      recursoId: usuario.id,
      solicitudId,
      ...(equipoRecordado ? { despues: { segundoFactor: 'equipo_recordado' } } : {}),
    });
    await this.acceso('inicio_sesion', { fila: usuario, solicitudId, detalle: { segundoFactor: equipoRecordado ? 'equipo_recordado' : false } });
    return emitida;
  }

  /**
   * Segundo paso del login: canjea el ticket y el código por la sesión real.
   */
  async verificarMfa(cuerpo: unknown, solicitudId: string): Promise<SesionConSegundoFactor> {
    let resuelto: Awaited<ReturnType<CasosMfa['resolverDesafio']>>;
    try {
      resuelto = await this.mfa.resolverDesafio(cuerpo);
    } catch (error) {
      // El ticket no dice de quién es hasta que se resuelve: el fallo queda sin persona (con la red y el equipo).
      await this.acceso('inicio_fallido', { resultado: 'codigo_incorrecto', solicitudId });
      throw error;
    }
    const usuario = await this.porId(resuelto.usuarioId);
    if (!usuario || usuario.estado !== 'activo') {
      if (usuario) await this.acceso('inicio_fallido', { resultado: 'inactivo', fila: usuario, solicitudId });
      throw new ErrorNoAutenticado('El usuario no está activo.');
    }
    const emitida: SesionConSegundoFactor = await this.emitir(usuario);
    // «Recordar este equipo» (30 días). Con un código de recuperación también: quien lo usa suele estar en su
    // propio equipo; el panel le avisa de cuántos le quedan.
    if (this.objeto(cuerpo).recordarEquipo === true) emitida.equipoRecordado = await this.mfa.recordarEquipo(usuario.id);
    if (resuelto.via === 'recuperacion') emitida.codigosRecuperacionRestantes = resuelto.codigosRestantes;
    await this.auditor.registrar({
      cuentaId: usuario.cuenta_id,
      actorId: usuario.id,
      accion: 'login_mfa',
      recurso: 'sesion',
      recursoId: usuario.id,
      solicitudId,
    });
    await this.acceso('inicio_sesion', {
      fila: usuario,
      solicitudId,
      detalle: { segundoFactor: true, via: resuelto.via, ...(emitida.equipoRecordado ? { equipoRecordado: true } : {}) },
    });
    return emitida;
  }

  /**
   * Refresh rotatorio: cada uno sirve una vez y se cambia por otro de la misma sesión (`familia_id`, 178).
   *
   * - Si el mismo refresh vuelve a llegar dentro de {@link MARGEN_REINTENTO_REFRESCO_MS} desde que se usó, es un
   *   reintento del mismo navegador (no recibió la respuesta) o dos pestañas a la vez: se responde como la primera vez,
   *   con un par nuevo de la misma sesión. Así un reinicio del servidor no deja a nadie sin sesión.
   * - Si llega pasado el margen, alguien tiene una copia: se revoca la sesión entera, y con ella el refresh nuevo y los
   *   tokens de acceso que salieron de ella.
   */
  async refrescar(cuerpo: unknown): Promise<SesionEmitida> {
    const refresh = this.leerRefresh(cuerpo);
    const hash = this.opaco.hash(refresh);
    const sesion = await this.db.query<{ id: string; usuario_id: string; familia_id: string; expira_en: Date; revocada: boolean; rotada_en: Date | null }>(
      `SELECT id, usuario_id, familia_id, expira_en, revocada, rotada_en FROM sesiones WHERE refresh_hash = $1`,
      [hash],
    );
    const fila = sesion.rows[0];
    if (!fila) throw new ErrorNoAutenticado('La sesión ya no es válida.');
    if (fila.rotada_en && !fila.revocada && Date.now() - fila.rotada_en.getTime() > MARGEN_REINTENTO_REFRESCO_MS) {
      await this.revocarReuso(fila);
      throw new ErrorNoAutenticado('La sesión ya no es válida.');
    }
    if (fila.revocada || fila.expira_en.getTime() < Date.now()) throw new ErrorNoAutenticado('La sesión ya no es válida.');
    if (!fila.rotada_en) {
      // Se marca como usado solo si nadie lo usó entretanto. Si otra petición con el mismo refresh ganó en este
      // instante, es el caso del margen (dos pestañas o un reintento); si lo que pasó es que se revocó, se rechaza.
      const marcada = await this.db.query(
        `UPDATE sesiones SET rotada_en = now() WHERE id = $1 AND rotada_en IS NULL AND NOT revocada RETURNING id`,
        [fila.id],
      );
      if ((marcada.rowCount ?? 0) === 0) {
        const ahora = await this.db.query<{ revocada: boolean }>(`SELECT revocada FROM sesiones WHERE id = $1`, [fila.id]);
        if (ahora.rows[0]?.revocada !== false) throw new ErrorNoAutenticado('La sesión ya no es válida.');
      }
    }
    const usuario = await this.porId(fila.usuario_id);
    if (!usuario || usuario.estado !== 'activo') throw new ErrorNoAutenticado('El usuario no está activo.');
    const emitida = await this.emitir(usuario, fila.familia_id);
    await this.acceso('refresco', { fila: usuario });
    return emitida;
  }

  /** Un refresh ya usado volvió a llegar: se revoca toda su sesión y queda en la auditoría de la persona. */
  private async revocarReuso(fila: { id: string; usuario_id: string; familia_id: string }): Promise<void> {
    await this.db.query(`UPDATE sesiones SET revocada = true WHERE familia_id = $1`, [fila.familia_id]);
    const usuario = await this.porId(fila.usuario_id);
    await this.auditor.registrar({
      cuentaId: usuario?.cuenta_id ?? null,
      actorId: null,
      accion: 'sesion_revocada_por_reuso',
      recurso: 'sesion',
      recursoId: fila.usuario_id,
      solicitudId: randomUUID(),
      despues: { motivo: 'refresh_reusado' },
    });
  }

  /** Cierra la sesión entera (todos los refrescos de ese inicio): el token de acceso deja de servir en el acto. */
  async cerrar(cuerpo: unknown, solicitudId: string): Promise<{ cerrada: true }> {
    const refresh = this.leerRefresh(cuerpo);
    const hash = this.opaco.hash(refresh);
    // de quién era la sesión, para el historial (la auditoría de `logout` sigue como estaba).
    const deQuien = await this.db.query<{ usuario_id: string }>(`SELECT usuario_id FROM sesiones WHERE refresh_hash = $1`, [hash]);
    await this.db.query(
      `UPDATE sesiones SET revocada = true WHERE familia_id = (SELECT familia_id FROM sesiones WHERE refresh_hash = $1)`,
      [hash],
    );
    await this.auditor.registrar({ cuentaId: null, actorId: null, accion: 'logout', recurso: 'sesion', recursoId: null, solicitudId });
    const usuarioId = deQuien.rows[0]?.usuario_id;
    const usuario = usuarioId ? await this.porId(usuarioId) : null;
    await this.acceso('cierre_sesion', usuario ? { fila: usuario, solicitudId } : { resultado: 'sesion_desconocida', solicitudId });
    return { cerrada: true };
  }

  async yo(contexto: Contexto): Promise<{ usuario: UsuarioVista; cuentaActiva: CuentaVista | null }> {
    const usuario = await this.porId(contexto.actor.id);
    if (!usuario) throw new ErrorNoAutenticado();
    return { usuario: await this.vistaDeSesion(usuario), cuentaActiva: await this.cuentaDe(usuario.cuenta_id) };
  }

  async actualizarPerfil(contexto: Contexto, cuerpo: unknown): Promise<UsuarioVista> {
    const origen = this.objeto(cuerpo);
    const nombre = typeof origen.nombreCompleto === 'string' ? origen.nombreCompleto.trim() : '';
    if (nombre.length < 3 || nombre.length > 200) {
      throw new ErrorValidacion('Revisa el perfil.', [{ campo: 'nombreCompleto', mensaje: 'Entre 3 y 200 caracteres.' }]);
    }
    await this.db.query(`UPDATE usuarios SET nombre_completo = $2 WHERE id = $1`, [contexto.actor.id, nombre]);
    const usuario = await this.porId(contexto.actor.id);
    if (!usuario) throw new ErrorNoEncontrado();
    return this.vistaDeSesion(usuario);
  }

  async listar(contexto: Contexto): Promise<{ items: UsuarioVista[] }> {
    // Con el único rol de negocio de cada persona del equipo: la lista
    // dice «Asesor comercial», no «Equipo».
    const columnas = `SELECT id, nombre_completo, nombre_corto, email, rol, cuenta_id, estado,
      (SELECT r.codigo FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = usuarios.id ORDER BY r.codigo LIMIT 1) AS rol_negocio,
      EXISTS (SELECT 1 FROM mfa_totp m WHERE m.usuario_id = usuarios.id AND m.estado = 'activo') AS segundo_factor_activo
      FROM usuarios`;
    // Una persona del equipo (`user`) que llega aquí por un rol de negocio
    // (ADMIN o AUDITORÍA de la configuración) ve solo al equipo de su cuenta: ni a
    // dirección ni a administración ni a otros negocios.
    if (contexto.actor.rol === 'user') {
      const consulta = await this.db.query<FilaUsuario & { rol_negocio: string | null; segundo_factor_activo: boolean }>(
        `${columnas} WHERE rol = 'user' AND cuenta_id = $1 ORDER BY nombre_completo`,
        [contexto.actor.cuentaId],
      );
      return { items: consulta.rows.map((fila) => this.vista(fila)) };
    }
    const texto = contexto.actor.rol === 'admin'
      ? `${columnas} WHERE rol = 'user' ORDER BY nombre_completo`
      : `${columnas} ORDER BY nombre_completo`;
    const consulta = await this.db.query<FilaUsuario & { rol_negocio: string | null; segundo_factor_activo: boolean }>(texto);
    return { items: consulta.rows.map((fila) => this.vista(fila)) };
  }

  async crear(contexto: Contexto, cuerpo: unknown): Promise<UsuarioVista> {
    const validado = new ValidadorUsuario().validar(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa el usuario.', validado.detalles);
    const pedido = validado.valor;
    // La ruta va con el permiso del módulo (`usuario:leer`); crear exige el de la plataforma o, en su negocio, el de
    // Gestión del negocio.
    if (!(await puedeGestionarUsuarios(this.db, contexto, 'usuario:crear'))) throw new ErrorProhibido();
    const delNegocio = await gestionaSuNegocio(this.db, contexto);
    // desde un negocio solo se crean personas de su equipo, en su cuenta. Otra cuenta: «no encontrada».
    if (delNegocio && pedido.rol !== 'user') throw new ErrorProhibido('Desde el negocio no se crean cuentas de Dirección ni de Administración.');
    if (delNegocio && pedido.cuentaId !== contexto.actor.cuentaId) throw new ErrorNoEncontrado('No encontramos ese negocio, o está archivada.');
    await this.puedeOtorgar(contexto, pedido.rol);
    // Una cuenta, un rol: el equipo llega con su único rol de negocio,
    // y uno administrativo exige lo mismo que nombrar a un admin, salvo que lo
    // dé Gestión del negocio a su propio equipo.
    if (pedido.rolNegocio && esRolAdministrativo(pedido.rolNegocio) && !delNegocio && !(await puedeEfectivo(this.db, contexto, 'usuario:otorgar-admin'))) {
      throw new ErrorProhibido('Ese rol solo lo asigna Dirección.');
    }
    if (pedido.rol === 'user' && pedido.cuentaId) {
      const cuenta = await this.db.query(`SELECT id FROM cuentas WHERE id = $1 AND estado = 'activa'`, [pedido.cuentaId]);
      if ((cuenta.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese negocio, o está archivada.');
    }
    try {
      const id = randomUUID();
      const hash = await this.hasher.hash(pedido.contrasena);
      // Persona y rol en una transacción: nunca queda creada sin su rol.
      await this.db.transaccion(async (cliente) => {
        await cliente.query(
          `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id, debe_cambiar_contrasena) VALUES ($1,$2,$3,$4,$5,$6,true)`,
          [id, pedido.nombreCompleto, pedido.email, hash, pedido.rol, pedido.cuentaId],
        );
        if (pedido.rolNegocio) {
          const insertado = await cliente.query(
            `INSERT INTO usuario_roles (usuario_id, rol_id, asignado_por) SELECT $1, id, $3 FROM roles WHERE codigo = $2`,
            [id, pedido.rolNegocio, contexto.actor.id],
          );
          if ((insertado.rowCount ?? 0) !== 1) {
            throw new ErrorValidacion('Ese rol no existe.', [{ campo: 'roles', mensaje: `No existe: ${pedido.rolNegocio}.` }]);
          }
          // con el rol Profesional, su ficha (sale en la Agenda); sin él, no hace nada.
          await asegurarFichaProfesional(cliente, id);
        }
      });
      await this.auditor.registrar({
        cuentaId: pedido.cuentaId,
        actorId: contexto.actor.id,
        accion: 'usuario_creado',
        recurso: 'usuario',
        recursoId: id,
        solicitudId: contexto.solicitudId,
        despues: { rol: pedido.rol, roles: pedido.rolNegocio ? [pedido.rolNegocio] : [] },
      });
      const creado = await this.porId(id);
      if (!creado) throw new ErrorNoEncontrado();
      return this.vista({ ...creado, rol_negocio: pedido.rolNegocio });
    } catch (error) {
      if (esViolacionUnica(error)) throw new ErrorConflicto('Ya existe un usuario con ese correo.', [{ campo: 'email', mensaje: 'Correo ya registrado.' }]);
      throw error;
    }
  }

  async actualizar(contexto: Contexto, id: string, cuerpo: unknown): Promise<UsuarioVista> {
    const actual = await this.porId(id);
    if (!actual) throw new ErrorNoEncontrado();
    if (contexto.actor.rol === 'admin' && actual.rol !== 'user') throw new ErrorProhibido('Administración solo gestiona a las personas del negocio.');
    this.soloSuEquipo(contexto, actual);
    const origen = this.objeto(cuerpo);
    let rol = actual.rol;
    if (origen.rol !== undefined) {
      if (origen.rol !== 'owner' && origen.rol !== 'admin' && origen.rol !== 'user') {
        throw new ErrorValidacion('Rol no permitido.', [{ campo: 'rol', mensaje: 'Elige un rol de la lista.' }]);
      }
      rol = origen.rol;
      if (rol !== actual.rol) await this.puedeOtorgar(contexto, rol);
      if (id === contexto.actor.id && rol !== actual.rol) throw new ErrorReglaNegocio('No puedes cambiar tu propio rol.');
    }
    let estado = actual.estado;
    if (origen.estado !== undefined) {
      if (origen.estado !== 'activo' && origen.estado !== 'suspendido' && origen.estado !== 'retirado') {
        throw new ErrorValidacion('Estado no permitido.', [{ campo: 'estado', mensaje: 'Usa activo, suspendido o retirado.' }]);
      }
      estado = origen.estado;
      if (
        estado !== 'activo' &&
        !(await puedeGestionarUsuarios(this.db, contexto, 'usuario:suspender')) &&
        !(await puedeEfectivo(this.db, contexto, 'usuario:otorgar-owner'))
      ) {
        throw new ErrorProhibido();
      }
      if (estado !== 'activo' && id === contexto.actor.id) throw new ErrorReglaNegocio('No puedes suspenderte ni retirarte a ti mismo.');
    }
    // desde un negocio, ni cuentas de servicio ni dejarla sin Gestión del negocio activa.
    await exigirLimitesDelNegocio(this.db, contexto, actual, estado !== 'activo');
    const nombre = origen.nombreCompleto === undefined ? actual.nombre_completo : String(origen.nombreCompleto).trim();
    if (nombre.length < 3 || nombre.length > 200) {
      throw new ErrorValidacion('Revisa el nombre.', [{ campo: 'nombreCompleto', mensaje: 'Entre 3 y 200 caracteres.' }]);
    }
    if (actual.rol === 'owner' && (rol !== 'owner' || estado !== 'activo')) {
      const otros = await this.db.query(`SELECT id FROM usuarios WHERE rol = 'owner' AND estado = 'activo' AND id <> $1`, [id]);
      if ((otros.rowCount ?? 0) === 0) throw new ErrorReglaNegocio('Debe quedar al menos una persona activa con el rol Dirección.');
    }
    const cuentaId = rol === 'user' ? actual.cuenta_id : null;
    if (rol === 'user' && !cuentaId) throw new ErrorReglaNegocio('Esta persona no pertenece a ningún negocio: no puede tener un rol del negocio.');
    await this.db.transaccion(async (cliente) => {
      await cliente.query(`UPDATE usuarios SET nombre_completo = $2, rol = $3, estado = $4, cuenta_id = $5 WHERE id = $1`, [id, nombre, rol, estado, cuentaId]);
      // Un enlace de restablecimiento pedido antes del cambio de rol de
      // plataforma no sigue valiendo: lo emitió alguien que quizá no podría
      // emitirlo para el rol nuevo (verificación).
      if (rol !== actual.rol) await invalidarEnlacesPendientes(cliente, id);
      // Una cuenta, un rol: Dirección y Administración no llevan rol de
      // negocio; quien deja de ser del equipo deja también el suyo.
      if (rol !== 'user') await cliente.query(`DELETE FROM usuario_roles WHERE usuario_id = $1`, [id]);
    });
    await this.auditor.registrar({
      cuentaId: actual.cuenta_id,
      actorId: contexto.actor.id,
      accion: 'usuario_actualizado',
      recurso: 'usuario',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { rol: actual.rol, estado: actual.estado },
      // si cambió el nombre, se anota que cambió (no el nombre: el
      // registro se consulta y se exporta, y no hace falta para auditarlo).
      despues: { rol, estado, ...(nombre !== actual.nombre_completo ? { nombreCambiado: true } : {}) },
    });
    const fresco = await this.porId(id);
    if (!fresco) throw new ErrorNoEncontrado();
    return this.vista(fresco);
  }

  async eliminar(contexto: Contexto, id: string): Promise<{ eliminado: true }> {
    if (id === contexto.actor.id) throw new ErrorReglaNegocio('No puedes eliminar tu propio usuario.');
    const actual = await this.porId(id);
    if (!actual) throw new ErrorNoEncontrado();
    if (contexto.actor.rol === 'admin' && actual.rol !== 'user') throw new ErrorProhibido('Administración solo elimina a personas del negocio.');
    this.soloSuEquipo(contexto, actual);
    // La ruta va con el permiso del módulo (`usuario:leer`); eliminar exige el de la plataforma o, en su negocio, el de
    // Gestión del negocio, con sus límites.
    if (!(await puedeGestionarUsuarios(this.db, contexto, 'usuario:eliminar'))) throw new ErrorProhibido();
    await exigirLimitesDelNegocio(this.db, contexto, actual, true);
    if (actual.rol === 'owner') {
      const otros = await this.db.query(`SELECT id FROM usuarios WHERE rol = 'owner' AND estado = 'activo' AND id <> $1`, [id]);
      if ((otros.rowCount ?? 0) === 0) throw new ErrorReglaNegocio('Debe quedar al menos una persona activa con el rol Dirección.');
    }
    // Borrar a un profesional borra su agenda: con citas por venir, sus clientes las perderían sin aviso.
    const futuras = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM citas c JOIN profesionales e ON e.id = c.profesional_id
        WHERE e.usuario_id = $1 AND c.inicio > now() AND c.estado NOT IN ('cancelada', 'liberada')`,
      [id],
    );
    const porVenir = Number(futuras.rows[0]?.n ?? 0);
    if (porVenir > 0) {
      throw new ErrorConflicto(
        `Tiene ${porVenir === 1 ? '1 cita por venir' : `${porVenir} citas por venir`} en su agenda. Muévelas a otro profesional o cancélalas antes de eliminarla, o suspéndela para que deje de entrar.`,
      );
    }
    // Quién era, para que Auditoría diga a quién se eliminó («Persona del equipo: Laura · Asesor comercial»): la fila se
    // borra. Es un dato del equipo (no de clientes) y va como `persona`: el Auditor quita toda clave `nombre`.
    const rolNegocio = (await this.db.query<{ codigo: string }>(
      `SELECT r.codigo FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = $1 ORDER BY r.codigo LIMIT 1`,
      [id],
    )).rows[0]?.codigo ?? null;
    try {
      await this.borrarConRastro(id);
    } catch (error) {
      // 23503: algo aún apunta al usuario y no se pudo desvincular. Se dice claro, no un 500.
      if ((error as { code?: string }).code === '23503') {
        throw new ErrorConflicto(
          'No se puede eliminar porque esta persona tiene registros que se conservan (por ejemplo, citas con pagos u órdenes de servicio). Suspéndela (estado «Retirado») y avisa a soporte.',
        );
      }
      throw error;
    }
    await this.auditor.registrar({
      cuentaId: actual.cuenta_id,
      actorId: contexto.actor.id,
      accion: 'usuario_eliminado',
      recurso: 'usuario',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { rol: actual.rol, estado: actual.estado, rolNegocio, persona: actual.nombre_completo },
    });
    return { eliminado: true };
  }

  /**
   * Borra al usuario conservando lo que hizo: las referencias de «quién lo hizo»
   * son `ON DELETE SET NULL` (151) y la auditoría guarda el id suelto. Aquí solo
   * se limpia lo que es suyo (sesiones, ficha de profesional y su agenda).
   */
  private async borrarConRastro(id: string): Promise<void> {
    await this.db.transaccion(async (cliente) => {
      await cliente.query(`DELETE FROM sesiones WHERE usuario_id = $1`, [id]);
      await cliente.query(`UPDATE citas SET confirmada_por = NULL WHERE confirmada_por = $1`, [id]);
      await cliente.query(`UPDATE ajustes_cuenta SET actualizado_por = NULL WHERE actualizado_por = $1`, [id]);
      await cliente.query(`UPDATE ajustes_plataforma SET actualizado_por = NULL WHERE actualizado_por = $1`, [id]);
      const profesional = await cliente.query<{ id: string }>(`SELECT id FROM profesionales WHERE usuario_id = $1`, [id]);
      const profesionalId = profesional.rows[0]?.id;
      if (profesionalId) {
        await cliente.query(`UPDATE clientes SET profesional_preferido_id = NULL WHERE profesional_preferido_id = $1`, [profesionalId]);
        await cliente.query(`DELETE FROM citas WHERE profesional_id = $1`, [profesionalId]);
        await cliente.query(`DELETE FROM disponibilidad WHERE profesional_id = $1`, [profesionalId]);
        await cliente.query(`DELETE FROM profesionales WHERE id = $1`, [profesionalId]);
      }
      await cliente.query(`DELETE FROM usuarios WHERE id = $1`, [id]);
    });
  }

  private async puedeOtorgar(contexto: Contexto, rol: NombreRol): Promise<void> {
    const puede = (permiso: Parameters<typeof puedeEfectivo>[2]) => puedeEfectivo(this.db, contexto, permiso);
    if (rol === 'owner' && !(await puede('usuario:otorgar-owner'))) throw new ErrorProhibido('Solo la Dirección puede dar el rol de Dirección.');
    if (rol === 'admin' && !(await puede('usuario:otorgar-admin'))) throw new ErrorProhibido('Solo la Dirección puede dar el rol de Administración.');
    if (rol === 'user' && !(await puede('usuario:crear')) && !(await puede('usuario:leer'))) throw new ErrorProhibido();
  }

  /**
   * Una persona del equipo (`user`) con un rol de negocio que gestiona
   * usuarios (Gestión del negocio: ver y renombrar con `usuario:leer`; crear,
   * suspender y eliminar con `usuario:gestionar-cuenta`) solo toca a
   * gente de su misma cuenta y del equipo. Se responde «no encontrado» para no
   * delatar que existe.
   */
  private soloSuEquipo(contexto: Contexto, destino: Pick<FilaUsuario, 'rol' | 'cuenta_id'>): void {
    if (contexto.actor.rol !== 'user') return;
    if (destino.rol !== 'user' || destino.cuenta_id === null || destino.cuenta_id !== contexto.actor.cuentaId) {
      throw new ErrorNoEncontrado();
    }
  }

  /** Un refresh nuevo y su token de acceso. Sin `familia`, un inicio de sesión nuevo; con ella, un refresco de esa sesión. */
  private async emitir(usuario: FilaUsuario, familia?: string): Promise<SesionEmitida> {
    const id = randomUUID();
    const familiaId = familia ?? id;
    const acceso = this.tokens.firmarAcceso({ sub: usuario.id, rol: usuario.rol, cuentaId: usuario.cuenta_id, sid: familiaId });
    const refresh = this.opaco.emitir();
    await this.db.query(
      `INSERT INTO sesiones (id, usuario_id, refresh_hash, expira_en, familia_id) VALUES ($1,$2,$3, now() + interval '7 days', $4)`,
      [id, usuario.id, refresh.hash, familiaId],
    );
    return {
      accessToken: acceso.token,
      refreshToken: refresh.crudo,
      expiraEn: acceso.expiraEn,
      usuario: await this.vistaDeSesion(usuario),
      cuentaActiva: await this.cuentaDe(usuario.cuenta_id),
    };
  }

  /**
   * La vista del usuario que abre la sesión, con los permisos que de verdad
   * tiene: los de su rol de plataforma **y** los de sus roles de negocio del
   * la configuración, menos los de plataforma, que un rol de negocio nunca da.
   * Sale de `permisosEfectivos`, la misma regla que aplica `GuardiaAcceso`:
   * el panel enseña exactamente lo que el servidor deja hacer.
   */
  private async vistaDeSesion(
    usuario: Parameters<CasosIdentidad['vista']>[0] & { foto?: string | null; debe_cambiar_contrasena?: boolean },
  ): Promise<UsuarioVista> {
    const base = this.vista(usuario);
    // El nombre de su rol bajo su nombre en el menú («Asesor comercial», «Profesional»), no «Equipo».
    const rolNegocio = usuario.rol === 'user'
      ? ((await this.db.query<{ codigo: string }>(
          `SELECT r.codigo FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = $1 ORDER BY r.codigo LIMIT 1`,
          [usuario.id],
        )).rows[0]?.codigo ?? null)
      : null;
    return {
      ...base,
      rolNegocio,
      // La foto va solo en la vista de la sesión (la de quien entra), no en
      // los listados de usuarios: es lo que pinta el avatar del sidebar.
      foto: usuario.foto ?? null,
      permisos: await permisosEfectivos(this.db, usuario.id, FabricaRol.desde(usuario.rol)),
      // su rol solo consulta; el panel esconde lo que escribe.
      soloLectura: await esDeSoloLectura(this.db, usuario.id),
      // La contraseña la puso otra persona: el panel pide cambiarla antes de abrir nada.
      debeCambiarContrasena: usuario.debe_cambiar_contrasena === true,
    };
  }

  private vista(
    usuario: Pick<FilaUsuario, 'id' | 'nombre_completo' | 'email' | 'rol' | 'cuenta_id' | 'estado'> & {
      nombre_corto?: string | null;
      rol_negocio?: string | null;
      segundo_factor_activo?: boolean;
    },
  ): UsuarioVista {
    return {
      id: usuario.id,
      nombreCompleto: usuario.nombre_completo,
      // Con qué nombre saluda el panel. Puede no venir en consultas que no lo
      // piden; ahí se deja nulo y el panel cae al primer nombre del completo.
      nombreCorto: usuario.nombre_corto ?? null,
      email: usuario.email,
      rol: usuario.rol,
      cuentaId: usuario.cuenta_id,
      estado: usuario.estado,
      permisos: FabricaRol.desde(usuario.rol).codigos(),
      // Solo en la lista de Usuarios y en el alta; en la sesión no hace falta.
      ...(usuario.rol_negocio !== undefined ? { rolNegocio: usuario.rol_negocio } : {}),
      // solo en la lista de Usuarios (ofrece restablecer la verificación en dos pasos).
      ...(usuario.segundo_factor_activo !== undefined ? { segundoFactorActivo: usuario.segundo_factor_activo === true } : {}),
    };
  }

  private async cuentaDe(id: string | null): Promise<CuentaVista | null> {
    if (!id) return null;
    const consulta = await this.db.query<{ id: string; nombre: string; zona_horaria: string; estado: 'activa' | 'archivada' }>(
      `SELECT id, nombre, zona_horaria, estado FROM cuentas WHERE id = $1`,
      [id],
    );
    const fila = consulta.rows[0];
    if (!fila) return null;
    return { id: fila.id, nombre: fila.nombre, zonaHoraria: fila.zona_horaria, estado: fila.estado };
  }

  private async porId(id: string): Promise<FilaUsuario | null> {
    const consulta = await this.db.query<FilaUsuario>(
      `SELECT id, nombre_completo, nombre_corto, email, password_hash, rol, cuenta_id, estado, fallas_login, bloqueado_hasta, foto, debe_cambiar_contrasena FROM usuarios WHERE id = $1`,
      [id],
    );
    return consulta.rows[0] ?? null;
  }

  private leerRefresh(cuerpo: unknown): string {
    const origen = this.objeto(cuerpo);
    if (typeof origen.refreshToken !== 'string' || origen.refreshToken.length < 20) {
      throw new ErrorValidacion('Tu sesión venció. Vuelve a entrar.', [{ campo: 'refreshToken', mensaje: 'Campo obligatorio.' }]);
    }
    return origen.refreshToken;
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
    }
    return cuerpo as Record<string, unknown>;
  }
}
