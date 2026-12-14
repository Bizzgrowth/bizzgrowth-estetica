import { createHash, randomBytes, randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { diaEnBogota, diasHasta } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import {
  mfaExigidaAhora,
  mfaExigidaDesde,
  mfaObligadaAhora,
  mfaObligatoriaPara,
  reglaMfaObligatoria,
  rolPlataformaExigeMfa,
  situacionMfa,
} from '../../nucleo/guardia';
import {
  ErrorNoAutenticado,
  ErrorNoEncontrado,
  ErrorProhibido,
  ErrorReglaNegocio,
  ErrorValidacion,
} from '../../nucleo/errores-http';
import {
  generarCodigosRecuperacion,
  generarSecretoBase32,
  uriOtpauth,
  verificarCodigo,
} from '../../nucleo/totp';
import { puedeTomarAccesoDe } from './poder-administrativo';

/** Minutos que vive el ticket del segundo paso del login. */
const MINUTOS_DESAFIO = 5;
/** Intentos de código por desafío antes de invalidarlo. */
const INTENTOS_MAXIMOS = 5;

const EMISOR = 'Negocio Ejemplo';

/**
 * días que un equipo recordado no vuelve a pedir el código al entrar (como «Confiar en este dispositivo durante
 * 30 días» del proyecto Inmobiliaria). La contraseña se pide siempre.
 */
export const DIAS_EQUIPO_RECORDADO = 30;
/** Equipos recordados por persona como mucho: al pasar, se olvidan los más viejos. */
const EQUIPOS_MAXIMOS = 10;
/** Tokens de equipo que acepta un login (los que guarda ese navegador, uno por persona que entró en él). */
const TOKENS_POR_LOGIN = 10;

/**
 * un código de recuperación escrito como venga («abcde fghjk», «ABCDE-FGHJK», «abcdefghjk») queda como se
 * guardó (`ABCDE-FGHJK`, `generarCodigosRecuperacion`). Lo que no tiene 10 letras o números se deja en mayúsculas.
 */
export function normalizarCodigoRecuperacion(texto: string): string {
  const limpio = texto.toUpperCase().replace(/[^0-9A-Z]/gu, '');
  return limpio.length === 10 ? `${limpio.slice(0, 5)}-${limpio.slice(5)}` : texto.trim().toUpperCase();
}

/** Lo que resuelve el segundo paso del login. */
export interface DesafioResuelto {
  usuarioId: string;
  /** `app`: código de la aplicación; `recuperacion`: uno de los códigos de recuperación (queda gastado). */
  via: 'app' | 'recuperacion';
  /** Códigos de recuperación sin usar que le quedan (para avisar al entrar con uno). */
  codigosRestantes: number;
}

export interface EstadoMfa {
  estado: 'inactivo' | 'pendiente' | 'activo';
  /** El rol obliga a tener segundo factor (acceso al kill switch). */
  obligatorio: boolean;
  codigosDisponibles: number;
  /**
   * ya le rige (piso del servidor vigente
   * o el día de su política del panel llegó) y no la tiene activa. La guardia
   * solo deja el perfil y el enrolamiento.
   */
  accesoRestringido: boolean;
  /**
   * día (AAAA-MM-DD) desde el que se le exigirá, si está
   * programado (política del panel o `CRM_MFA_OBLIGATORIA_DESDE`) y todavía no
   * llegó; si no, null. Con esto el panel avisa desde ya a quien no la activó.
   */
  exigidaDesde: string | null;
  /**
   * días que faltan (zona del negocio) hasta `exigidaDesde`, para el aviso «Faltan N días»; null si no hay día programado.
   * Lo cuenta la API, no el reloj del equipo.
   */
  diasParaExigir: number | null;
  /**
   * 2.3 /: esta persona puede apagar o volver a encender el agente sin código porque no tiene el segundo factor
   * activo, es administradora (rol ADMIN, u owner/admin de la plataforma) y la MFA todavía no es obligatoria. Queda en
   * la auditoría del corte (`segundoFactor: 'sin_mfa_transitorio'`). El día que la MFA sea obligatoria, deja de valer.
   */
  corteSinCodigo: boolean;
  /**
   * equipos recordados vigentes («Recordar este equipo» al entrar). En ellos no se pide el código al entrar
   * durante {@link DIAS_EQUIPO_RECORDADO} días; para el corte del agente, sí, siempre.
   */
  equiposRecordados: number;
}

/** Cómo se comprobó el segundo factor de un corte o una reanudación del agente (va a la auditoría). */
export type FactorCorte = 'codigo' | 'sin_mfa_transitorio';

export interface InicioMfa {
  secreto: string;
  uri: string;
}

interface FilaMfa {
  usuario_id: string;
  secreto_cifrado: string;
  estado: 'pendiente' | 'activo';
  ultimo_paso: string | null;
}

/**
 * Segundo factor del acceso al CRM (ADR-009).
 *
 * Opcional para todos mientras no se exija. Se exige de dos maneras, ninguna encendida de fábrica:
 * - la política que Dirección enciende en «Usuarios» (roles y día; `politica_mfa`, `CasosPoliticaMfa`);
 * - el piso del servidor, solo si quien opera el servidor lo pone a propósito: `CRM_MFA_OBLIGATORIA=encendido` o
 *   `CRM_MFA_OBLIGATORIA_DESDE=AAAA-MM-DD`, para owner, admin y los roles con `roles.exige_mfa`.
 * A quien le rige y no lo tiene activo, la guardia solo le deja su perfil y la activación (403 `mfa_requerida`), y
 * no puede desactivar el suyo. Sin ninguna de las dos, «obligatorio» es falso y cada quien lo activa o lo desactiva.
 */
@Injectable()
export class CasosMfa {
  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
  ) {}

  /**
   * Obligación real: el piso de siempre (rol de plataforma o un rol de negocio con `roles.exige_mfa`) o, su rol
   * marcado en la política del panel encendida (también antes de su día: en el periodo de aviso tampoco se desactiva).
   */
  private async esObligatorio(contexto: Contexto): Promise<boolean> {
    const situacion = await situacionMfa(this.db, contexto.actor.id, contexto.actor.rol);
    return mfaObligatoriaPara(situacion, reglaMfaObligatoria(process.env));
  }


  /** ¿ya le rige el código (piso del servidor vigente o el día de su política llegó), lo tenga o no? */
  private async leRige(contexto: Contexto): Promise<boolean> {
    return mfaObligadaAhora(await situacionMfa(this.db, contexto.actor.id, contexto.actor.rol), reglaMfaObligatoria(process.env));
  }

  async estado(contexto: Contexto): Promise<EstadoMfa> {
    const fila = await this.porUsuario(contexto.actor.id);
    const codigos = await this.db.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM mfa_codigos_recuperacion WHERE usuario_id = $1 AND usado_en IS NULL`,
      [contexto.actor.id],
    );
    const situacion = await situacionMfa(this.db, contexto.actor.id, contexto.actor.rol);
    const equipos = await this.db.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM mfa_dispositivos_confiables WHERE usuario_id = $1 AND expira_en > now()`,
      [contexto.actor.id],
    );
    const regla = reglaMfaObligatoria(process.env);
    const obligatorio = mfaObligatoriaPara(situacion, regla);
    const rige = mfaObligadaAhora(situacion, regla);
    const exigidaDesde = mfaExigidaDesde(situacion, regla);
    return {
      estado: fila ? fila.estado : 'inactivo',
      obligatorio,
      codigosDisponibles: Number(codigos.rows[0]?.total ?? 0),
      accesoRestringido: mfaExigidaAhora(situacion, regla),
      exigidaDesde,
      diasParaExigir: exigidaDesde ? diasHasta(exigidaDesde, diaEnBogota()) : null,
      corteSinCodigo: fila?.estado !== 'activo' && !rige && (await this.administraCorte(contexto)),
      equiposRecordados: fila?.estado === 'activo' ? Number(equipos.rows[0]?.total ?? 0) : 0,
    };
  }

  /** 2.3 /: owner o admin de la plataforma, o el rol de negocio ADMIN («Gestión del negocio»). */
  private async administraCorte(contexto: Contexto): Promise<boolean> {
    if (rolPlataformaExigeMfa(contexto.actor.rol)) return true;
    const consulta = await this.db.query<{ existe: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id
         WHERE ur.usuario_id = $1 AND r.codigo = 'ADMIN'
       ) AS existe`,
      [contexto.actor.id],
    );
    return consulta.rows[0]?.existe === true;
  }

  /**
   * 2.3 /: el segundo factor del corte del agente (y de volver a encenderlo). Quien tiene la MFA
   * activa da su código, como siempre. Sin MFA activa, y solo mientras la MFA no sea obligatoria
   * (`CRM_MFA_OBLIGATORIA` / `CRM_MFA_OBLIGATORIA_DESDE`), una administradora puede hacerlo sin código:
   * nadie tenía la MFA activa (0 de 7 obligadas) y el corte desde el CRM no lo podía usar nadie. El caso de uso lo
   * deja en la auditoría. Cualquier otro rol sin MFA activa recibe el mismo error de antes.
   */
  async segundoFactorParaCorte(contexto: Contexto, codigo: unknown): Promise<FactorCorte> {
    const fila = await this.porUsuario(contexto.actor.id);
    if (fila?.estado === 'activo') {
      await this.exigirSegundoFactor(contexto, codigo);
      return 'codigo';
    }
    if (!(await this.leRige(contexto)) && (await this.administraCorte(contexto))) {
      return 'sin_mfa_transitorio';
    }
    throw new ErrorReglaNegocio(
      'Necesitas el código de seguridad activo para esto. Actívalo en «Mi cuenta». Mientras tanto, también puedes apagar la IA desde Chatwoot.',
    );
  }

  /**
   * Primer paso de la activación: emite un secreto y el URI del QR. Queda en
   * estado `pendiente`, así que el login todavía no lo exige: solo cuenta
   * cuando el usuario demuestra que su aplicación genera códigos válidos.
   */
  async iniciar(contexto: Contexto): Promise<InicioMfa> {
    const actual = await this.porUsuario(contexto.actor.id);
    if (actual?.estado === 'activo') {
      throw new ErrorReglaNegocio('El código de seguridad ya está activo. Desactívalo antes de volver a configurarlo.');
    }
    const secreto = generarSecretoBase32();
    await this.db.query(
      `INSERT INTO mfa_totp (usuario_id, secreto_cifrado, estado, ultimo_paso, confirmado_en)
       VALUES ($1, $2, 'pendiente', NULL, NULL)
       ON CONFLICT (usuario_id) DO UPDATE
       SET secreto_cifrado = EXCLUDED.secreto_cifrado, estado = 'pendiente', ultimo_paso = NULL, confirmado_en = NULL`,
      [contexto.actor.id, this.cifrador.cifrar(secreto)],
    );
    return { secreto, uri: uriOtpauth(secreto, contexto.actor.email, EMISOR) };
  }

  /**
   * Segundo paso: confirma con un código y entrega los códigos de recuperación.
   * Se muestran una sola vez porque en la base solo queda su hash.
   */
  async confirmar(contexto: Contexto, cuerpo: unknown): Promise<{ codigosRecuperacion: string[] }> {
    const codigo = this.leerCodigo(cuerpo);
    const fila = await this.porUsuario(contexto.actor.id);
    if (!fila) throw new ErrorNoEncontrado('Primero genera el código QR.');
    const secreto = this.cifrador.descifrar(fila.secreto_cifrado);
    const paso = verificarCodigo(secreto, codigo);
    if (paso === null) {
      throw new ErrorValidacion('El código no es válido.', [
        { campo: 'codigo', mensaje: 'Revisa el código de tu aplicación.' },
      ]);
    }

    const codigos = generarCodigosRecuperacion();
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `UPDATE mfa_totp SET estado = 'activo', ultimo_paso = $2, confirmado_en = now() WHERE usuario_id = $1`,
        [contexto.actor.id, String(paso)],
      );
      // Al reconfigurar se invalidan los códigos anteriores: los de papel que
      // alguien guardó de una configuración vieja dejan de servir.
      await cliente.query(`DELETE FROM mfa_codigos_recuperacion WHERE usuario_id = $1`, [contexto.actor.id]);
      // un teléfono nuevo deja sin valor los equipos recordados con el anterior.
      await cliente.query(`DELETE FROM mfa_dispositivos_confiables WHERE usuario_id = $1`, [contexto.actor.id]);
      for (const crudo of codigos) {
        await cliente.query(
          `INSERT INTO mfa_codigos_recuperacion (id, usuario_id, codigo_hash) VALUES ($1, $2, $3)`,
          [randomUUID(), contexto.actor.id, this.hash(crudo)],
        );
      }
    });

    await this.auditor.registrar({
      cuentaId: contexto.actor.cuentaId,
      actorId: contexto.actor.id,
      accion: 'mfa_activado',
      recurso: 'usuario',
      recursoId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
    });
    return { codigosRecuperacion: codigos };
  }

  /**
   * Desactivar exige un código vigente: quien tome una sesión abierta no puede
   * quitar el segundo factor sin tener también el teléfono. A los roles que lo
   * tienen obligatorio no se les permite.
   */
  async desactivar(contexto: Contexto, cuerpo: unknown): Promise<{ desactivado: true }> {
    if (await this.esObligatorio(contexto)) {
      throw new ErrorReglaNegocio(
        'Tu rol exige el código de seguridad: no se puede desactivar. Si cambiaste de celular, pide a quien administra los usuarios que te lo restablezca.',
      );
    }
    const codigo = this.leerCodigo(cuerpo);
    const fila = await this.porUsuario(contexto.actor.id);
    if (!fila || fila.estado !== 'activo') throw new ErrorNoEncontrado('No tienes el código de seguridad activo.');
    const secreto = this.cifrador.descifrar(fila.secreto_cifrado);
    if (verificarCodigo(secreto, codigo) === null) {
      throw new ErrorValidacion('El código no es válido.', [
        { campo: 'codigo', mensaje: 'Revisa el código de tu aplicación.' },
      ]);
    }
    await this.db.transaccion(async cliente => {
      await cliente.query(`DELETE FROM mfa_codigos_recuperacion WHERE usuario_id = $1`, [contexto.actor.id]);
      await cliente.query(`DELETE FROM mfa_dispositivos_confiables WHERE usuario_id = $1`, [contexto.actor.id]);
      await cliente.query(`DELETE FROM mfa_totp WHERE usuario_id = $1`, [contexto.actor.id]);
    });
    await this.auditor.registrar({
      cuentaId: contexto.actor.cuentaId,
      actorId: contexto.actor.id,
      accion: 'mfa_desactivado',
      recurso: 'usuario',
      recursoId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
    });
    return { desactivado: true };
  }

  /**
   * códigos de recuperación nuevos (como «Nuevos códigos de recuperación» de Inmobiliaria). Pide un código
   * vigente de la aplicación, no uno de recuperación: quien solo tenga el papel no puede rehacerlos. Los anteriores
   * dejan de servir. Se muestran una sola vez.
   */
  async regenerarCodigos(contexto: Contexto, cuerpo: unknown): Promise<{ codigosRecuperacion: string[] }> {
    const codigo = this.leerCodigo(cuerpo);
    const fila = await this.porUsuario(contexto.actor.id);
    if (!fila || fila.estado !== 'activo') throw new ErrorNoEncontrado('No tienes el código de seguridad activo.');
    if (verificarCodigo(this.cifrador.descifrar(fila.secreto_cifrado), codigo) === null) {
      throw new ErrorValidacion('El código no es válido.', [
        { campo: 'codigo', mensaje: 'Revisa el código de tu aplicación.' },
      ]);
    }
    const codigos = generarCodigosRecuperacion();
    await this.db.transaccion(async cliente => {
      await cliente.query(`DELETE FROM mfa_codigos_recuperacion WHERE usuario_id = $1`, [contexto.actor.id]);
      for (const crudo of codigos) {
        await cliente.query(
          `INSERT INTO mfa_codigos_recuperacion (id, usuario_id, codigo_hash) VALUES ($1, $2, $3)`,
          [randomUUID(), contexto.actor.id, this.hash(crudo)],
        );
      }
    });
    await this.auditor.registrar({
      cuentaId: contexto.actor.cuentaId,
      actorId: contexto.actor.id,
      accion: 'mfa_codigos_regenerados',
      recurso: 'usuario',
      recursoId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
      despues: { codigos: codigos.length },
    });
    return { codigosRecuperacion: codigos };
  }

  /** «Olvidar los equipos recordados»: en todos vuelve a pedirse el código al entrar. */
  async olvidarEquipos(contexto: Contexto): Promise<{ olvidados: number }> {
    const borrados = await this.db.query(`DELETE FROM mfa_dispositivos_confiables WHERE usuario_id = $1`, [contexto.actor.id]);
    const olvidados = borrados.rowCount ?? 0;
    await this.auditor.registrar({
      cuentaId: contexto.actor.cuentaId,
      actorId: contexto.actor.id,
      accion: 'mfa_equipos_olvidados',
      recurso: 'usuario',
      recursoId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
      despues: { equipos: olvidados },
    });
    return { olvidados };
  }

  /**
   * un administrador restablece la verificación en dos pasos de otra persona (perdió o cambió el celular y no
   * tiene sus códigos), para que el negocio no dependa de soporte. Borra su configuración, sus códigos, sus equipos
   * recordados y sus pasos de login a medio hacer; la persona la vuelve a activar desde «Mi cuenta» (si su rol la exige
   * y ya es obligatoria, el CRM solo la deja hacer eso hasta activarla). Sus sesiones abiertas siguen: no cambia su
   * contraseña.
   *
   * Reglas (las mismas que el enlace para restablecer la contraseña, `puedeTomarAccesoDe`): no a uno mismo (eso es
   * «Desactivar» en «Mi cuenta»); una persona del equipo que administra (rol de negocio ADMIN) solo a personas del
   * equipo de su negocio; la de Dirección solo quien nombra a Dirección, y la de alguien administrativo solo quien
   * nombra administradores. Si quien restablece tiene su propia verificación activa, da su código en el momento.
   * Motivo obligatorio. Todo queda en la auditoría (`mfa_restablecido`).
   *
   * no cambia esa regla. Tras restablecerla, la persona no tiene MFA activa: si es administradora y la
   * MFA todavía no es obligatoria, corta sin código (como hoy, auditado); el día que sea obligatoria, primero la activa.
   */
  async restablecerDe(
    contexto: Contexto,
    usuarioId: string,
    cuerpo: unknown,
  ): Promise<{ restablecida: true; persona: string }> {
    const origen = this.objeto(cuerpo);
    const motivo = typeof origen.motivo === 'string' ? origen.motivo.trim() : '';
    if (motivo.length < 5 || motivo.length > 300) {
      throw new ErrorValidacion('Escribe el motivo.', [
        { campo: 'motivo', mensaje: 'Entre 5 y 300 caracteres, por ejemplo «Cambió de celular».' },
      ]);
    }
    if (usuarioId === contexto.actor.id) {
      throw new ErrorReglaNegocio('El tuyo se cambia en «Mi cuenta».');
    }
    const destino = await this.db.query<{ id: string; nombre_completo: string; rol: string; cuenta_id: string | null }>(
      `SELECT id, nombre_completo, rol, cuenta_id FROM usuarios WHERE id = $1 AND estado <> 'retirado'`,
      [usuarioId],
    );
    const fila = destino.rows[0];
    // Aislamiento: una persona del equipo solo ve (y restablece) al equipo de su propio negocio, como en Usuarios.
    const fueraDeAlcance =
      contexto.actor.rol === 'user' && (fila?.rol !== 'user' || fila.cuenta_id !== contexto.actor.cuentaId);
    if (!fila || fueraDeAlcance) throw new ErrorNoEncontrado('No encontramos ese usuario.');
    if (!(await puedeTomarAccesoDe(this.db, contexto, fila))) {
      throw new ErrorProhibido(
        fila.rol === 'owner'
          ? 'Solo la dirección restablece la verificación de otra persona de dirección.'
          : 'Solo quien nombra administradores restablece la verificación de alguien con un rol administrativo.',
      );
    }
    const mfaDestino = await this.porUsuario(usuarioId);
    if (!mfaDestino) throw new ErrorReglaNegocio('Esa persona no tiene el código de seguridad activo.');

    // Quien restablece y tiene su verificación activa da su código en el momento, como en el corte del agente.
    const propia = await this.porUsuario(contexto.actor.id);
    const factor: 'codigo' | 'sin_mfa' = propia?.estado === 'activo' ? 'codigo' : 'sin_mfa';
    if (factor === 'codigo') await this.exigirSegundoFactor(contexto, origen.codigo);

    const borrado = await this.borrarVerificacion(usuarioId);
    await this.auditor.registrar({
      cuentaId: fila.cuenta_id ?? contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: 'mfa_restablecido',
      recurso: 'usuario',
      recursoId: usuarioId,
      solicitudId: contexto.solicitudId,
      antes: { estado: mfaDestino.estado },
      despues: { motivo, segundoFactor: factor, codigosBorrados: borrado.codigos, equiposOlvidados: borrado.equipos },
    });
    return { restablecida: true, persona: fila.nombre_completo };
  }

  /**
   * El último recurso de soporte, para cuando nadie del negocio puede restablecerlo desde «Usuarios» (por ejemplo, la
   * única persona de Dirección perdió el celular y sus códigos de respaldo). Lo corre quien opera el servidor con el
   * correo de la persona y el motivo (`soporte-restablecer-codigo.ts`); hace lo mismo que «Restablecer» en Usuarios y
   * deja la misma auditoría (`mfa_restablecido`, sin persona que lo hiciera y con `segundoFactor: 'soporte'`). Al
   * entrar, la persona lo vuelve a activar si se le exige.
   */
  async restablecerPorSoporte(correo: string, motivo: string, solicitudId: string): Promise<{ restablecida: true; persona: string }> {
    const limpio = motivo.trim();
    if (limpio.length < 5 || limpio.length > 300) throw new ErrorValidacion('Escribe el motivo.', [{ campo: 'motivo', mensaje: 'Entre 5 y 300 caracteres.' }]);
    // Dirección y Administración no son de un negocio: el registro va al primer negocio activa, para que se vea en
    // su Auditoría › Accesos.
    const destino = await this.db.query<{ id: string; nombre_completo: string; cuenta_id: string | null }>(
      `SELECT u.id, u.nombre_completo,
              coalesce(u.cuenta_id, (SELECT c.id FROM cuentas c WHERE c.estado = 'activa' ORDER BY c.creado_en LIMIT 1)) AS cuenta_id
         FROM usuarios u WHERE lower(u.email) = lower($1) AND u.estado <> 'retirado'`,
      [correo.trim()],
    );
    const fila = destino.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese usuario.');
    const mfaDestino = await this.porUsuario(fila.id);
    if (!mfaDestino) throw new ErrorReglaNegocio('Esa persona no tiene el código de seguridad activo.');
    const borrado = await this.borrarVerificacion(fila.id);
    await this.auditor.registrar({
      cuentaId: fila.cuenta_id,
      actorId: null,
      accion: 'mfa_restablecido',
      recurso: 'usuario',
      recursoId: fila.id,
      solicitudId,
      antes: { estado: mfaDestino.estado },
      despues: { motivo: limpio, segundoFactor: 'soporte', codigosBorrados: borrado.codigos, equiposOlvidados: borrado.equipos },
    });
    return { restablecida: true, persona: fila.nombre_completo };
  }

  /** Borra la verificación de una persona: su clave, sus códigos de respaldo, sus equipos recordados y sus pasos de login a medio hacer. */
  private async borrarVerificacion(usuarioId: string): Promise<{ codigos: number; equipos: number }> {
    return this.db.transaccion(async cliente => {
      const codigos = await cliente.query(`DELETE FROM mfa_codigos_recuperacion WHERE usuario_id = $1`, [usuarioId]);
      const equipos = await cliente.query(`DELETE FROM mfa_dispositivos_confiables WHERE usuario_id = $1`, [usuarioId]);
      await cliente.query(`UPDATE mfa_desafios SET consumido = true WHERE usuario_id = $1 AND NOT consumido`, [usuarioId]);
      await cliente.query(`DELETE FROM mfa_totp WHERE usuario_id = $1`, [usuarioId]);
      return { codigos: codigos.rowCount ?? 0, equipos: equipos.rowCount ?? 0 };
    });
  }

  /**
   * Reconfirma el segundo factor para una acción crítica.
   *
   * No basta con que la sesión se abriera con MFA hace horas: el kill switch
   * apaga la operación, así que se pide el código **en el momento**. Es la
   * diferencia entre «alguien entró con tu cuenta esta mañana» y «tú estás
   * aquí ahora».
   *
   * No se comprueba el anti-replay por paso de tiempo a propósito: en una
   * emergencia puede hacer falta cortar y volver a cortar dentro de la misma
   * ventana de 30 segundos, y bloquear eso sería peor que el riesgo que evita.
   */
  async exigirSegundoFactor(contexto: Contexto, codigo: unknown): Promise<void> {
    const fila = await this.porUsuario(contexto.actor.id);
    if (!fila || fila.estado !== 'activo') {
      throw new ErrorReglaNegocio(
        'Necesitas el código de seguridad activo para esto. Actívalo en «Mi cuenta».',
      );
    }
    const texto = typeof codigo === 'string' ? codigo.replace(/\s+/gu, '') : '';
    if (!/^\d{6}$/u.test(texto)) {
      throw new ErrorValidacion('Escribe el código de seguridad.', [
        { campo: 'codigo', mensaje: 'Seis dígitos de tu aplicación.' },
      ]);
    }
    const secreto = this.cifrador.descifrar(fila.secreto_cifrado);
    if (verificarCodigo(secreto, texto) === null) {
      throw new ErrorValidacion('El código no es válido.', [
        { campo: 'codigo', mensaje: 'Revisa el código de tu aplicación.' },
      ]);
    }
  }

  //*********************************************//
  //**** Segundo paso del inicio de sesión   ****//
  //*********************************************//

  /** ¿El usuario tiene que presentar un segundo factor para entrar? */
  async exigido(usuarioId: string): Promise<boolean> {
    const fila = await this.porUsuario(usuarioId);
    return fila?.estado === 'activo';
  }

  /** Ticket de un solo uso que se canjea por la sesión al dar el código. */
  async emitirDesafio(usuarioId: string): Promise<{ ticket: string; expiraEn: number }> {
    const crudo = randomUUID() + randomUUID();
    const expira = new Date(Date.now() + MINUTOS_DESAFIO * 60_000);
    await this.db.query(
      `INSERT INTO mfa_desafios (id, usuario_id, ticket_hash, expira_en) VALUES ($1, $2, $3, $4)`,
      [randomUUID(), usuarioId, this.hash(crudo), expira],
    );
    return { ticket: crudo, expiraEn: Math.floor(expira.getTime() / 1000) };
  }

  /**
   * Canjea ticket + código por el identificador del usuario. Acepta tanto un
   * código de la aplicación como uno de recuperación, que se marca usado.
   */
  async resolverDesafio(cuerpo: unknown): Promise<DesafioResuelto> {
    const origen = this.objeto(cuerpo);
    const ticket = typeof origen.ticket === 'string' ? origen.ticket : '';
    const codigo = typeof origen.codigo === 'string' ? origen.codigo.trim() : '';
    if (!ticket || !codigo) {
      throw new ErrorValidacion('Falta el código.', [{ campo: 'codigo', mensaje: 'Campo obligatorio.' }]);
    }

    const consulta = await this.db.query<{ id: string; usuario_id: string; intentos: number }>(
      `SELECT id, usuario_id, intentos FROM mfa_desafios
       WHERE ticket_hash = $1 AND NOT consumido AND expira_en > now()`,
      [this.hash(ticket)],
    );
    const desafio = consulta.rows[0];
    if (!desafio) throw new ErrorNoAutenticado('La verificación expiró. Vuelve a entrar.');
    if (desafio.intentos >= INTENTOS_MAXIMOS) {
      await this.db.query(`UPDATE mfa_desafios SET consumido = true WHERE id = $1`, [desafio.id]);
      throw new ErrorNoAutenticado('Demasiados intentos. Vuelve a entrar.');
    }

    const fila = await this.porUsuario(desafio.usuario_id);
    if (!fila || fila.estado !== 'activo') throw new ErrorNoAutenticado();

    const secreto = this.cifrador.descifrar(fila.secreto_cifrado);
    const paso = verificarCodigo(secreto, codigo);
    if (paso !== null) {
      // Un código ya usado no vale otra vez dentro de su ventana de 30 s.
      if (fila.ultimo_paso !== null && Number(fila.ultimo_paso) >= paso) {
        await this.sumarIntento(desafio.id);
        throw new ErrorNoAutenticado('Ese código ya se usó. Espera al siguiente.');
      }
      await this.db.transaccion(async cliente => {
        await cliente.query(`UPDATE mfa_totp SET ultimo_paso = $2 WHERE usuario_id = $1`, [
          desafio.usuario_id,
          String(paso),
        ]);
        await cliente.query(`UPDATE mfa_desafios SET consumido = true WHERE id = $1`, [desafio.id]);
      });
      return { usuarioId: desafio.usuario_id, via: 'app', codigosRestantes: await this.codigosSinUsar(desafio.usuario_id) };
    }

    // Segunda vía: código de recuperación de un solo uso (con o sin guion, en mayúsculas o minúsculas).
    const recuperacion = await this.db.query<{ id: string }>(
      `SELECT id FROM mfa_codigos_recuperacion
       WHERE usuario_id = $1 AND codigo_hash = $2 AND usado_en IS NULL`,
      [desafio.usuario_id, this.hash(normalizarCodigoRecuperacion(codigo))],
    );
    const usado = recuperacion.rows[0];
    if (usado) {
      await this.db.transaccion(async cliente => {
        await cliente.query(`UPDATE mfa_codigos_recuperacion SET usado_en = now() WHERE id = $1`, [usado.id]);
        await cliente.query(`UPDATE mfa_desafios SET consumido = true WHERE id = $1`, [desafio.id]);
      });
      return { usuarioId: desafio.usuario_id, via: 'recuperacion', codigosRestantes: await this.codigosSinUsar(desafio.usuario_id) };
    }

    await this.sumarIntento(desafio.id);
    throw new ErrorNoAutenticado('El código no es válido.');
  }

  /**
   * «Recordar este equipo». Devuelve el token que guarda el navegador (en la base solo queda su hash) y cuándo
   * caduca. Como mucho {@link EQUIPOS_MAXIMOS} por persona: al pasar, se olvidan los más viejos.
   */
  async recordarEquipo(usuarioId: string): Promise<{ token: string; expiraEn: string }> {
    const token = randomBytes(32).toString('base64url');
    const expira = new Date(Date.now() + DIAS_EQUIPO_RECORDADO * 86_400_000);
    await this.db.transaccion(async cliente => {
      await cliente.query(`DELETE FROM mfa_dispositivos_confiables WHERE usuario_id = $1 AND expira_en <= now()`, [usuarioId]);
      await cliente.query(
        `INSERT INTO mfa_dispositivos_confiables (id, usuario_id, token_hash, expira_en) VALUES ($1, $2, $3, $4)`,
        [randomUUID(), usuarioId, this.hash(token), expira],
      );
      await cliente.query(
        `DELETE FROM mfa_dispositivos_confiables WHERE usuario_id = $1 AND id NOT IN (
           SELECT id FROM mfa_dispositivos_confiables WHERE usuario_id = $1 ORDER BY creado_en DESC, id LIMIT $2
         )`,
        [usuarioId, EQUIPOS_MAXIMOS],
      );
    });
    return { token, expiraEn: expira.toISOString() };
  }

  /**
   * ¿alguno de los tokens que manda este navegador es un equipo recordado vigente de esta persona? Solo sirve
   * para entrar (el login lo llama con la contraseña ya comprobada); nunca para el corte del agente, para desactivar
   * la verificación ni para restablecer la de otra persona: ahí se pide el código en el momento.
   */
  async equipoRecordado(usuarioId: string, tokens: unknown): Promise<boolean> {
    if (!Array.isArray(tokens)) return false;
    const hashes = tokens
      .filter((t): t is string => typeof t === 'string' && t.length >= 20 && t.length <= 200)
      .slice(0, TOKENS_POR_LOGIN)
      .map(t => this.hash(t));
    if (hashes.length === 0) return false;
    const usado = await this.db.query<{ id: string }>(
      `UPDATE mfa_dispositivos_confiables SET ultimo_uso_en = now()
       WHERE usuario_id = $1 AND token_hash = ANY($2::text[]) AND expira_en > now()
       RETURNING id`,
      [usuarioId, hashes],
    );
    return (usado.rowCount ?? 0) > 0;
  }

  private async codigosSinUsar(usuarioId: string): Promise<number> {
    const r = await this.db.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM mfa_codigos_recuperacion WHERE usuario_id = $1 AND usado_en IS NULL`,
      [usuarioId],
    );
    return Number(r.rows[0]?.total ?? 0);
  }

  private async sumarIntento(desafioId: string): Promise<void> {
    await this.db.query(`UPDATE mfa_desafios SET intentos = intentos + 1 WHERE id = $1`, [desafioId]);
  }

  private async porUsuario(usuarioId: string): Promise<FilaMfa | null> {
    const consulta = await this.db.query<FilaMfa>(
      `SELECT usuario_id, secreto_cifrado, estado, ultimo_paso::text FROM mfa_totp WHERE usuario_id = $1`,
      [usuarioId],
    );
    return consulta.rows[0] ?? null;
  }

  private hash(valor: string): string {
    return createHash('sha256').update(valor).digest('hex');
  }

  private leerCodigo(cuerpo: unknown): string {
    const origen = this.objeto(cuerpo);
    const codigo = typeof origen.codigo === 'string' ? origen.codigo.trim() : '';
    if (!codigo) {
      throw new ErrorValidacion('Falta el código.', [{ campo: 'codigo', mensaje: 'Campo obligatorio.' }]);
    }
    return codigo;
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [
        { campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' },
      ]);
    }
    return cuerpo as Record<string, unknown>;
  }
}
