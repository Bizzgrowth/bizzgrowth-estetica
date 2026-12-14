import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import { Injectable } from '@nestjs/common';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { Contrasena, FabricaRol, type NombreRol } from '../../comun/contratos';
import { HasherContrasena } from '../../nucleo/hasher';
import { invalidarEnlacesPendientes, puedeTomarAccesoDe } from './poder-administrativo';

/** Horas que vive un enlace de restablecimiento. */
const HORAS_VIGENCIA = 2;

/**
 * Restablecimiento de contraseña de un solo uso.
 *
 * Sin esto, recuperar una contraseña olvidada obligaba a que un administrador
 * la fijara a mano, es decir, a que una segunda persona conociera la
 * contraseña de otra aunque fuera un momento.
 *
 * El token se envía una sola vez en la respuesta y **no se guarda**: en la
 * tabla vive únicamente su hash. Si alguien lee la base de datos, no puede
 * usar los enlaces pendientes.
 */
@Injectable()
export class CasosRestablecer {
  constructor(
    private readonly db: BaseDatos,
    private readonly hasher: HasherContrasena,
    private readonly auditor: Auditor,
  ) {}

  /**
   * Genera un enlace para que alguien fije su contraseña.
   *
   * Devuelve el token en claro **una sola vez**. Mientras no haya proveedor de
   * correo, quien administra se lo entrega a la persona por un canal seguro;
   * cuando lo haya, se envía por correo y deja de mostrarse aquí.
   */
  async generar(
    contexto: Contexto,
    usuarioId: string,
  ): Promise<{ token: string; expiraEn: string; usuario: string }> {
    const usuario = await this.db.query<{ id: string; nombre_completo: string; email: string; rol: string }>(
      `SELECT id, nombre_completo, email, rol FROM usuarios WHERE id = $1 AND estado <> 'retirado'`,
      [usuarioId],
    );
    const fila = usuario.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese usuario.');

    // Aislamiento: quien administra una cuenta no genera enlaces de usuarios
    // de otra. Sin esto, un admin de un negocio podría tomar el control de la
    // cuenta de alguien de otro negocio de la plataforma.
    if (contexto.cuentaId !== null) {
      const misma = await this.db.query(
        `SELECT id FROM usuarios WHERE id = $1 AND cuenta_id = $2`,
        [usuarioId, contexto.cuentaId],
      );
      if ((misma.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese usuario.');
    }

    // Generar el enlace de alguien es poder tomar su cuenta si no tiene el
    // segundo factor activo. Para quien tiene poder administrativo —owner o
    // admin de plataforma, o un rol de negocio de `ROLES_ADMINISTRATIVOS`—
    // exige lo mismo que nombrarlo: sin esto, una SUPERVISIÓN o un ADMIN de
    // negocio (con Usuarios, `usuario:leer`) tomaba la
    // cuenta de un colega administrativo, y el admin de plataforma, sin cuenta
    // en el encabezado, la del owner (verificación).
    if (!(await this.puedeRestablecerA(contexto, fila))) {
      throw new ErrorProhibido(
        fila.rol === 'owner'
          ? 'Solo la dirección genera el enlace de otra persona de dirección.'
          : 'Solo quien nombra administradores genera el enlace de alguien con un rol administrativo.',
      );
    }

    // 32 bytes de entropía: suficiente para que no se pueda adivinar ni por
    // fuerza bruta contra el endpoint.
    const token = randomBytes(32).toString('base64url');
    const expira = new Date(Date.now() + HORAS_VIGENCIA * 3_600_000);

    await this.db.transaccion(async cliente => {
      // Emitir uno nuevo invalida los anteriores: dos enlaces válidos a la vez
      // duplican la superficie de ataque sin aportar nada.
      await invalidarEnlacesPendientes(cliente, usuarioId);
      await cliente.query(
        `INSERT INTO restablecimientos (id, usuario_id, token_hash, solicitado_por, expira_en)
         VALUES ($1,$2,$3,$4,$5)`,
        [randomUUID(), usuarioId, this.hash(token), contexto.actor.id, expira],
      );
    });

    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: 'restablecimiento_generado',
      recurso: 'usuario',
      recursoId: usuarioId,
      solicitudId: contexto.solicitudId,
      // El token JAMÁS entra en auditoría: el registro es consultable y
      // exportable, y ahí dentro sería una contraseña en claro.
      despues: { expiraEn: expira.toISOString() },
    });

    return { token, expiraEn: expira.toISOString(), usuario: fila.nombre_completo };
  }

  /**
   * Comprueba si un token sirve, sin consumirlo.
   *
   * Lo usa la pantalla al abrirse, para no pedirle a alguien que escriba una
   * contraseña dos veces y solo entonces decirle que el enlace caducó.
   */
  async verificar(token: unknown): Promise<{ valido: boolean; usuario: string | null }> {
    // Misma vigencia que al consumir, incluida la segunda llave del emisor.
    const fila = await this.buscarVigente(token);
    return { valido: fila !== null, usuario: fila?.nombre_completo ?? null };
  }

  /**
   * Fija la contraseña nueva y consume el enlace.
   *
   * Cierra además todas las sesiones de esa persona: si alguien había entrado
   * con la contraseña anterior, deja de estar dentro. Es el motivo por el que
   * se restablece una contraseña.
   */
  async consumir(cuerpo: unknown, solicitudId: string): Promise<{ restablecida: true }> {
    const datos = this.leer(cuerpo);
    const fila = await this.buscarVigente(datos.token);
    if (!fila) {
      throw new ErrorValidacion('El enlace no es válido o ya caducó.', [
        { campo: 'token', mensaje: 'Pide uno nuevo a quien administra el CRM.' },
      ]);
    }

    const hash = await this.hasher.hash(datos.contrasena);
    await this.db.transaccion(async cliente => {
      // La escribe la propia persona en la pantalla del enlace: ya no es una contraseña puesta por otra persona.
      await cliente.query(`UPDATE usuarios SET password_hash = $2, contrasena_cambiada_en = now(), debe_cambiar_contrasena = false WHERE id = $1`, [
        fila.usuario_id,
        hash,
      ]);
      await cliente.query(`UPDATE restablecimientos SET usado_en = now() WHERE id = $1`, [fila.id]);
      await cliente.query(`DELETE FROM sesiones WHERE usuario_id = $1`, [fila.usuario_id]);
    });

    await this.auditor.registrar({
      cuentaId: fila.cuenta_id,
      // Sin actor: quien lo usa todavía no tiene sesión. El registro queda a
      // nombre del usuario afectado, que es el dato que importa.
      actorId: null,
      accion: 'contrasena_restablecida',
      recurso: 'usuario',
      recursoId: fila.usuario_id,
      solicitudId,
      despues: { sesionesCerradas: true },
    });

    return { restablecida: true };
  }

  /**
   * ¿Puede quien pregunta generar el enlace de este destino? El de alguien con
   * poder administrativo —owner o admin de plataforma, o un rol de negocio de
   * `ROLES_ADMINISTRATIVOS`— exige lo mismo que nombrarlo: sin esto, una
   * SUPERVISIÓN o un ADMIN de negocio (con Usuarios, `usuario:leer`) tomaba la cuenta de un colega administrativo sin
   * segundo factor, y el admin de plataforma la del owner (verificación de
   * ).
   */
  private async puedeRestablecerA(
    quien: Pick<Contexto, 'actor' | 'rol'>,
    destino: { id: string; rol: string },
  ): Promise<boolean> {
    // La misma regla que restablecer la verificación en dos pasos de otra persona: vive en un solo sitio.
    return puedeTomarAccesoDe(this.db, quien, destino);
  }

  /**
   * La regla de `generar`, aplicada al consumir con quien pidió el enlace.
   * Sin emisor (lo pidió la propia persona) no hay nada que comparar.
   */
  private async emisorSigueValiendo(fila: { usuario_id: string; solicitado_por: string | null }): Promise<boolean> {
    if (fila.solicitado_por === null || fila.solicitado_por === fila.usuario_id) return true;
    const consulta = await this.db.query<{ id: string; rol: NombreRol; estado: string; destino_rol: string }>(
      `SELECT e.id, e.rol, e.estado, d.rol AS destino_rol
       FROM usuarios e, usuarios d WHERE e.id = $1 AND d.id = $2`,
      [fila.solicitado_por, fila.usuario_id],
    );
    const emisor = consulta.rows[0];
    if (!emisor || emisor.estado !== 'activo') return false;
    return this.puedeRestablecerA(
      { actor: { id: emisor.id } as Contexto['actor'], rol: FabricaRol.desde(emisor.rol) },
      { id: fila.usuario_id, rol: emisor.destino_rol },
    );
  }

  private async buscarVigente(token: unknown): Promise<{
    id: string;
    usuario_id: string;
    cuenta_id: string | null;
    nombre_completo: string;
    solicitado_por: string | null;
  } | null> {
    if (typeof token !== 'string' || token.length < 20) return null;

    // Se busca por hash y además se compara en tiempo constante: buscar por
    // índice ya evita la fuga por tiempo, pero la comparación explícita deja
    // claro el criterio y protege si mañana cambia la consulta.
    const consulta = await this.db.query<{
      id: string;
      usuario_id: string;
      cuenta_id: string | null;
      nombre_completo: string;
      solicitado_por: string | null;
      token_hash: string;
    }>(
      `SELECT r.id, r.usuario_id, u.cuenta_id, u.nombre_completo, r.solicitado_por, r.token_hash
       FROM restablecimientos r
       JOIN usuarios u ON u.id = r.usuario_id
       WHERE r.token_hash = $1
         AND r.usado_en IS NULL
         AND r.invalidado_en IS NULL
         AND r.expira_en > now()
         AND u.estado <> 'retirado'`,
      [this.hash(token)],
    );
    const fila = consulta.rows[0];
    if (!fila) return null;

    const esperado = Buffer.from(fila.token_hash);
    const recibido = Buffer.from(this.hash(token));
    if (esperado.length !== recibido.length || !timingSafeEqual(esperado, recibido)) return null;

    // Segunda llave: si desde que se emitió la persona se volvió
    // administrativa por un camino que no invalidó el enlace (un cambio hecho
    // fuera de `asignar` o de `actualizar`), quien lo pidió tiene que poder
    // emitirlo HOY. Si no, el enlace se invalida aquí y no vale.
    if (!(await this.emisorSigueValiendo(fila))) {
      await invalidarEnlacesPendientes(this.db, fila.usuario_id);
      return null;
    }
    return fila;
  }

  private leer(cuerpo: unknown): { token: string; contrasena: string } {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [
        { campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' },
      ]);
    }
    const origen = cuerpo as Record<string, unknown>;
    const token = typeof origen.token === 'string' ? origen.token : '';
    const contrasena = typeof origen.contrasena === 'string' ? origen.contrasena : '';
    const detalles: { campo: string; mensaje: string }[] = [];

    if (!token) detalles.push({ campo: 'token', mensaje: 'Falta el enlace.' });
    // Se reutiliza la misma regla que al crear un usuario (`Contrasena`), no
    // una propia: si aquí fuera más laxa, restablecer sería la forma de
    // saltarse la política; si fuera más estricta, alguien podría no poder
    // recuperar una contraseña que su cuenta sí admite.
    if (Contrasena.parse(contrasena) === null) {
      detalles.push({ campo: 'contrasena', mensaje: 'Entre 12 y 200 caracteres.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa los datos.', detalles);
    return { token, contrasena };
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
