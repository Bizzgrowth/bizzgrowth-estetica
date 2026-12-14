import { Injectable } from '@nestjs/common';
import { TelefonoColombia } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { HasherContrasena } from '../../nucleo/hasher';

export interface PerfilVista {
  id: string;
  nombreCompleto: string;
  nombreCorto: string | null;
  email: string;
  telefono: string | null;
  cargo: string | null;
  rol: string;
  /** Desde cuándo es la misma contraseña; `null` si nunca se cambió. */
  contrasenaCambiadaEn: string | null;
  /** La puso otra persona: hay que cambiarla. */
  debeCambiarContrasena: boolean;
  ultimoLogin: string | null;
  /**
   * Foto de perfil como data URL (`data:image/webp;base64,…`), o `null` para
   * usar el avatar generado. Dato personal: no sale de esta base (066).
   */
  foto: string | null;
}

/** Tipos de imagen que se aceptan como foto de perfil. */
type TipoFoto = 'webp' | 'jpeg' | 'png';

/**
 * Tamaño máximo de la foto ya decodificada. El navegador la manda reducida a
 * 256×256 (unos 10–40 KB); el margen cubre un PNG o un navegador sin WEBP.
 * El CHECK `usuarios_foto_valida` de la 066 admite hasta 280.000 caracteres,
 * que es este límite en base64 más el prefijo.
 */
export const FOTO_MAXIMO_BYTES = 200 * 1024;

/** Base64 de `FOTO_MAXIMO_BYTES` más el prefijo más largo: por encima, ni se mira. */
const FOTO_MAXIMO_CARACTERES = Math.ceil(FOTO_MAXIMO_BYTES / 3) * 4 + 'data:image/jpeg;base64,'.length;

const PATRON_FOTO = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * Los primeros bytes de cada formato. Comprobarlos impide guardar cualquier
 * cosa con la etiqueta `data:image/…` delante: lo que se guarda tiene que ser
 * de verdad la imagen que dice ser.
 */
function firmaCoincide(tipo: TipoFoto, bytes: Buffer): boolean {
  if (tipo === 'png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (tipo === 'jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
}

/**
 * Perfil de quien está usando el CRM.
 *
 * Esta pantalla se llamaba «Ajustes» y mezclaba tres cosas que no tienen nada
 * que ver: cómo habla el asistente de IA, reglas de la operación y el segundo
 * factor de la propia persona. Lo del agente se fue a su módulo; aquí queda lo
 * que es de cada uno: sus datos, su contraseña, su segundo factor.
 *
 * Nadie edita el perfil de otro desde aquí: el actor sale del contexto, nunca
 * de la URL. Cambiar los datos de otra persona es administrar usuarios, que es
 * otra pantalla y otro permiso.
 */
@Injectable()
export class CasosPerfil {
  constructor(
    private readonly db: BaseDatos,
    private readonly hasher: HasherContrasena,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
  ) {}

  async obtener(contexto: Contexto): Promise<PerfilVista> {
    return this.leer(contexto.actor.id);
  }

  async actualizar(contexto: Contexto, cuerpo: unknown): Promise<PerfilVista> {
    const origen = this.objeto(cuerpo);
    const actual = await this.leer(contexto.actor.id);

    const nombreCompleto =
      origen.nombreCompleto === undefined
        ? actual.nombreCompleto
        : this.texto(origen.nombreCompleto, 'nombreCompleto', 3, 200);

    const nombreCorto =
      origen.nombreCorto === undefined
        ? actual.nombreCorto
        : this.opcional(origen.nombreCorto, 'nombreCorto', 60);

    const cargo =
      origen.cargo === undefined ? actual.cargo : this.opcional(origen.cargo, 'cargo', 80);

    const telefono =
      origen.telefono === undefined ? actual.telefono : this.telefono(origen.telefono);

    await this.db.query(
      `UPDATE usuarios
       SET nombre_completo = $2, nombre_corto = $3, cargo = $4, telefono_cifrado = $5
       WHERE id = $1`,
      [
        contexto.actor.id,
        nombreCompleto,
        nombreCorto,
        cargo,
        telefono === null ? null : this.cifrador.cifrar(telefono),
      ],
    );

    await this.auditor.registrar({
      cuentaId: contexto.cuentaId ?? null,
      actorId: contexto.actor.id,
      accion: 'perfil_actualizado',
      recurso: 'usuario',
      recursoId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
      // El teléfono no entra en la auditoría ni siquiera cifrado: se deja
      // constancia de que cambió, no de cuál es. El registro es consultable
      // por más gente que la ficha.
      antes: { nombreCompleto: actual.nombreCompleto, cargo: actual.cargo, tieneTelefono: actual.telefono !== null },
      despues: { nombreCompleto, cargo, tieneTelefono: telefono !== null },
    });

    return this.leer(contexto.actor.id);
  }

  /**
   * Pone o cambia la foto de perfil de quien está dentro.
   *
   * La reduce el navegador (cuadrada, 256×256); aquí se comprueba que sea de
   * verdad una imagen WEBP, JPEG o PNG en base64 y que no pase de 200 KB. La
   * auditoría deja constancia de que cambió, nunca de la imagen: es un dato
   * personal y el registro lo consulta más gente que el perfil.
   */
  async cambiarFoto(contexto: Contexto, cuerpo: unknown): Promise<PerfilVista> {
    const foto = this.foto(this.objeto(cuerpo).foto);
    const actual = await this.leer(contexto.actor.id);
    await this.db.query(`UPDATE usuarios SET foto = $2 WHERE id = $1`, [contexto.actor.id, foto]);
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId ?? null,
      actorId: contexto.actor.id,
      accion: 'perfil_foto_cambiada',
      recurso: 'usuario',
      recursoId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
      antes: { tieneFoto: actual.foto !== null },
      despues: { tieneFoto: true },
    });
    return this.leer(contexto.actor.id);
  }

  /** Quita la foto: el panel vuelve al avatar generado. Sin foto, no hace nada. */
  async quitarFoto(contexto: Contexto): Promise<PerfilVista> {
    const actual = await this.leer(contexto.actor.id);
    if (actual.foto === null) return actual;
    await this.db.query(`UPDATE usuarios SET foto = NULL WHERE id = $1`, [contexto.actor.id]);
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId ?? null,
      actorId: contexto.actor.id,
      accion: 'perfil_foto_quitada',
      recurso: 'usuario',
      recursoId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
      antes: { tieneFoto: true },
      despues: { tieneFoto: false },
    });
    return this.leer(contexto.actor.id);
  }

  /**
   * Cambia la contraseña de quien está dentro.
   *
   * Exige la actual aunque haya sesión abierta: un portátil desbloqueado unos
   * minutos no puede bastar para dejar a alguien fuera de su propia cuenta.
   * Y se cierran todas las demás sesiones, porque si la cambió por sospecha de
   * que alguien más entraba, dejarlas vivas no arregla nada.
   */
  async cambiarContrasena(contexto: Contexto, cuerpo: unknown): Promise<{ cambiada: true }> {
    const origen = this.objeto(cuerpo);
    const actual = typeof origen.contrasenaActual === 'string' ? origen.contrasenaActual : '';
    const nueva = typeof origen.contrasenaNueva === 'string' ? origen.contrasenaNueva : '';

    if (nueva.length < 12 || nueva.length > 200) {
      throw new ErrorValidacion('Revisa la contraseña.', [
        { campo: 'contrasenaNueva', mensaje: 'Mínimo 12 caracteres.' },
      ]);
    }
    if (nueva === actual) {
      throw new ErrorValidacion('Revisa la contraseña.', [
        { campo: 'contrasenaNueva', mensaje: 'Tiene que ser distinta de la actual.' },
      ]);
    }

    const fila = await this.db.query<{ password_hash: string }>(
      `SELECT password_hash FROM usuarios WHERE id = $1`,
      [contexto.actor.id],
    );
    const usuario = fila.rows[0];
    if (!usuario) throw new ErrorNoEncontrado();

    const coincide = await this.hasher.coincide(usuario.password_hash, actual);
    if (!coincide) {
      // Regla de negocio y no validación: el dato tiene la forma correcta, lo
      // que falla es que no es la contraseña. Así el panel lo muestra como un
      // aviso y no como un campo mal escrito.
      throw new ErrorReglaNegocio('La contraseña actual no es correcta.');
    }

    await this.db.transaccion(async cliente => {
      await cliente.query(
        `UPDATE usuarios
         SET password_hash = $2, contrasena_cambiada_en = now(), debe_cambiar_contrasena = false
         WHERE id = $1`,
        [contexto.actor.id, await this.hasher.hash(nueva)],
      );
      // Las demás sesiones se caen. La actual también: el panel pedirá entrar
      // de nuevo, que es lo correcto tras cambiar la contraseña.
      await cliente.query(`DELETE FROM sesiones WHERE usuario_id = $1`, [contexto.actor.id]);
    });

    await this.auditor.registrar({
      cuentaId: contexto.cuentaId ?? null,
      actorId: contexto.actor.id,
      accion: 'contrasena_cambiada',
      recurso: 'usuario',
      recursoId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
    });

    return { cambiada: true };
  }

  //*****************************//
  //**** Apoyo               ****//
  //*****************************//

  private async leer(id: string): Promise<PerfilVista> {
    const fila = await this.db.query<{
      id: string;
      nombre_completo: string;
      nombre_corto: string | null;
      email: string;
      telefono_cifrado: string | null;
      cargo: string | null;
      rol: string;
      contrasena_cambiada_en: Date | null;
      debe_cambiar_contrasena: boolean;
      ultimo_login: Date | null;
      foto: string | null;
    }>(
      `SELECT id, nombre_completo, nombre_corto, email, telefono_cifrado, cargo, rol,
              contrasena_cambiada_en, debe_cambiar_contrasena, ultimo_login, foto
       FROM usuarios WHERE id = $1`,
      [id],
    );
    const usuario = fila.rows[0];
    if (!usuario) throw new ErrorNoEncontrado();
    return {
      id: usuario.id,
      nombreCompleto: usuario.nombre_completo,
      nombreCorto: usuario.nombre_corto,
      email: usuario.email,
      telefono: usuario.telefono_cifrado ? this.cifrador.descifrar(usuario.telefono_cifrado) : null,
      cargo: usuario.cargo,
      rol: usuario.rol,
      contrasenaCambiadaEn: usuario.contrasena_cambiada_en?.toISOString() ?? null,
      debeCambiarContrasena: usuario.debe_cambiar_contrasena,
      ultimoLogin: usuario.ultimo_login?.toISOString() ?? null,
      foto: usuario.foto,
    };
  }

  /**
   * Valida la foto: data URL de WEBP, JPEG o PNG, base64 bien formado, como
   * mucho `FOTO_MAXIMO_BYTES` decodificados y con la firma del formato que
   * dice. El mensaje nunca repite el valor recibido.
   */
  private foto(valor: unknown): string {
    const error = (mensaje: string) => new ErrorValidacion('Revisa la foto.', [{ campo: 'foto', mensaje }]);
    if (typeof valor !== 'string' || valor.length === 0) throw error('Falta la foto.');
    // Antes que la expresión regular: un texto enorme no se recorre entero.
    if (valor.length > FOTO_MAXIMO_CARACTERES) throw error('La foto pesa más de 200 KB.');
    const partes = PATRON_FOTO.exec(valor);
    if (!partes) throw error('Solo se aceptan fotos JPG, PNG o WEBP.');
    const tipo = partes[1] as TipoFoto;
    const base64 = partes[2] ?? '';
    // `Buffer.from(…, 'base64')` no se queja de nada: un base64 mal cortado
    // se descubre por la longitud, que tiene que ser múltiplo de 4.
    if (base64.length % 4 !== 0) throw error('La foto llegó dañada. Vuelve a elegirla.');
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length > FOTO_MAXIMO_BYTES) throw error('La foto pesa más de 200 KB.');
    if (!firmaCoincide(tipo, bytes)) throw error('El archivo no es una imagen JPG, PNG o WEBP válida.');
    return valor;
  }

  private texto(valor: unknown, campo: string, minimo: number, maximo: number): string {
    const texto = typeof valor === 'string' ? valor.trim() : '';
    if (texto.length < minimo || texto.length > maximo) {
      throw new ErrorValidacion('Revisa el perfil.', [
        { campo, mensaje: `Entre ${minimo} y ${maximo} caracteres.` },
      ]);
    }
    return texto;
  }

  /** Campo que se puede dejar en blanco: vacío se guarda como `null`. */
  private opcional(valor: unknown, campo: string, maximo: number): string | null {
    const texto = typeof valor === 'string' ? valor.trim() : '';
    if (texto.length === 0) return null;
    if (texto.length > maximo) {
      throw new ErrorValidacion('Revisa el perfil.', [
        { campo, mensaje: `Máximo ${maximo} caracteres.` },
      ]);
    }
    return texto;
  }

  private telefono(valor: unknown): string | null {
    const texto = typeof valor === 'string' ? valor.trim() : '';
    if (texto.length === 0) return null;
    // Mismo validador que el de los clientes: un móvil colombiano en formato
    // internacional. No se acepta «cualquier cosa con números» porque de ahí
    // salen los avisos de guardia que nunca llegan.
    const telefono = TelefonoColombia.parse(texto);
    if (!telefono) {
      throw new ErrorValidacion('Revisa el teléfono.', [
        { campo: 'telefono', mensaje: 'Usa el formato +57 300 000 0000.' },
      ]);
    }
    return telefono.e164;
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return {};
    return cuerpo as Record<string, unknown>;
  }
}
