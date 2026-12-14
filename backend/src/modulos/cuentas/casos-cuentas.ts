import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { IA_POR_DEFECTO, type CuentaVista } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { sembrarReglasAgente } from '../../chatbot/sembrar-reglas';
import { sembrarProtocolos } from '../protocolos/sembrar-protocolos';
import { sembrarScoring } from '../scoring/criterios-iniciales';

const TEXTO_IA = 'Soy el asistente virtual con inteligencia artificial de esta cuenta.';

@Injectable()
export class CasosCuentas {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  async listar(): Promise<{ items: CuentaVista[] }> {
    const consulta = await this.db.query<FilaCuenta>(`${SELECT_CUENTA} ORDER BY c.nombre`);
    return { items: consulta.rows.map((fila) => this.vista(fila)) };
  }

  async crear(contexto: Contexto, cuerpo: unknown): Promise<CuentaVista> {
    this.soloOwner(contexto);
    const nombre = this.nombre(cuerpo);
    const datos = this.datosSede(cuerpo);
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO cuentas (id, nombre, nit, ciudad, departamento, email_contacto, codigo_registro, notas)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        nombre,
        datos.nit,
        datos.ciudad,
        datos.departamento,
        datos.emailContacto,
        datos.codigoRegistro,
        datos.notas,
      ],
    );
    await this.db.query(
      `INSERT INTO ajustes_cuenta (cuenta_id, texto_identificacion, costo_asesoria_cop) VALUES ($1,$2,0)`,
      [id, TEXTO_IA],
    );
    // Scoring de arranque. Sin esto, una cuenta nueva queda sin criterios y
    // todos sus leads salen empatados en «tibio»: el negocio no priorizaría
    // nada hasta que alguien lo configurara a mano.
    await sembrarScoring(this.db, id);
    // Protocolos de arranque. Quedan sin confirmar hasta que la
    // negocio entregue sus protocolos escritos.
    await sembrarProtocolos(this.db, id);
    // Reglas y anti-jailbreak del agente. Sin esto una cuenta nueva arrancaría
    // con el asistente sin ninguna guarda configurada, que es justo lo que no
    // puede pasar.
    await sembrarReglasAgente(this.db, id);
    await this.auditor.registrar({
      cuentaId: id,
      actorId: contexto.actor.id,
      accion: 'cuenta_creada',
      recurso: 'cuenta',
      recursoId: id,
      solicitudId: contexto.solicitudId,
    });
    return this.unaCuenta(id);
  }

  /**
   * Edita el negocio: el nombre y sus datos de sede.
   *
   * Se llama «renombrar» por compatibilidad con la ruta, pero ya no solo
   * renombra. Cada campo omitido se deja como estaba; mandar cadena vacía es
   * lo que lo borra.
   */
  async renombrar(contexto: Contexto, id: string, cuerpo: unknown): Promise<CuentaVista> {
    const actual = await this.unaCuenta(id);
    const origen = this.objeto(cuerpo);
    const nombre = origen.nombre === undefined ? actual.nombre : this.nombre(cuerpo);
    const datos = this.datosSede(cuerpo, actual);

    const resultado = await this.db.query<{ id: string }>(
      `UPDATE cuentas
       SET nombre = $2, nit = $3, ciudad = $4, departamento = $5,
           email_contacto = $6, codigo_registro = $7, notas = $8
       WHERE id = $1
       RETURNING id`,
      [
        id,
        nombre,
        datos.nit,
        datos.ciudad,
        datos.departamento,
        datos.emailContacto,
        datos.codigoRegistro,
        datos.notas,
      ],
    );
    const fila = resultado.rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    await this.auditor.registrar({
      cuentaId: id,
      actorId: contexto.actor.id,
      accion: 'cuenta_editada',
      recurso: 'cuenta',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { nombre: actual.nombre, ciudad: actual.ciudad },
      despues: { nombre, ciudad: datos.ciudad },
    });
    return this.unaCuenta(fila.id);
  }

  private async unaCuenta(id: string): Promise<CuentaVista> {
    const consulta = await this.db.query<FilaCuenta>(`${SELECT_CUENTA} WHERE c.id = $1`, [id]);
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    return this.vista(fila);
  }

  async fijarEstado(contexto: Contexto, id: string, estado: 'activa' | 'archivada'): Promise<CuentaVista> {
    this.soloOwner(contexto);
    const resultado = await this.db.query<{ id: string }>(
      `UPDATE cuentas SET estado = $2 WHERE id = $1 RETURNING id`,
      [id, estado],
    );
    const fila = resultado.rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    await this.auditor.registrar({
      cuentaId: id,
      actorId: contexto.actor.id,
      accion: estado === 'archivada' ? 'cuenta_archivada' : 'cuenta_reactivada',
      recurso: 'cuenta',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { estado },
    });
    return this.unaCuenta(fila.id);
  }

  async eliminar(contexto: Contexto, id: string): Promise<{ eliminado: true }> {
    this.soloOwner(contexto);
    const existe = await this.db.query(`SELECT id FROM cuentas WHERE id = $1`, [id]);
    if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado();
    await this.db.transaccion(async (cliente) => {
      await cliente.query(`DELETE FROM citas WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM disponibilidad WHERE cuenta_id = $1`, [id]);
      await cliente.query(`UPDATE clientes SET profesional_preferido_id = NULL WHERE cuenta_id = $1`, [id]);
      // El orden importa: cada bloque apunta al siguiente por clave foránea.
      // Protocolos y CSAT cuelgan de clientes; el scoring, de leads. Sin este
      // orden el borrado de la cuenta falla a mitad.
      //
      // Esta lista se amplía cada vez que se añade una tabla con `cuenta_id`.
      // Cuando se olvidó, el borrado empezó a fallar con un 500, y el 500 no dice cuál falta: hay que leer el log.
      await cliente.query(`DELETE FROM versiones_agente WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM configuracion_agente WHERE cuenta_id = $1`, [id]);
      // Reglas y guardas del agente. Las bloqueadas tienen un trigger que
      // impide borrarlas una a una, así que aquí se desbloquean primero: al
      // eliminar la cuenta entera ya no hay contrato que sostener. Sin esto el
      // borrado falla a mitad con un 500 que no dice en qué tabla fue.
      await cliente.query(`UPDATE reglas_agente SET bloqueada = false WHERE cuenta_id = $1`, [id]);
      await cliente.query(`UPDATE guardas_agente SET bloqueada = false WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM reglas_agente WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM guardas_agente WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM cortes_agente WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM canales_pausados WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM envios_campana WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM campanas WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM matriz_routing WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM avisos_sla WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM notificaciones_escalamiento WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM excepciones_acoso WHERE cuenta_id = $1`, [id]);
      await cliente.query(
        `DELETE FROM restablecimientos WHERE usuario_id IN (SELECT id FROM usuarios WHERE cuenta_id = $1)`,
        [id],
      );
      await cliente.query(`DELETE FROM encuestas_csat WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM tareas_protocolo WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM instancias_protocolo WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM hitos_protocolo WHERE protocolo_id IN (SELECT id FROM protocolos WHERE cuenta_id = $1)`, [id]);
      await cliente.query(`DELETE FROM protocolos WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM reclasificaciones_lead WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM lead_scores WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM criterios_scoring WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM umbrales_scoring WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM leads WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM clientes WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM profesionales WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM servicios WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM ajustes_cuenta WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM sesiones WHERE usuario_id IN (SELECT id FROM usuarios WHERE cuenta_id = $1)`, [id]);
      await cliente.query(`DELETE FROM usuarios WHERE cuenta_id = $1`, [id]);
      await cliente.query(`DELETE FROM cuentas WHERE id = $1`, [id]);
    });
    await this.auditor.registrar({
      cuentaId: null,
      actorId: contexto.actor.id,
      accion: 'cuenta_eliminada',
      recurso: 'cuenta',
      recursoId: id,
      solicitudId: contexto.solicitudId,
    });
    return { eliminado: true };
  }

  /**
   * Crear, archivar, reactivar y eliminar un negocio es decisión de la
   * dirección de la plataforma: exige el rol de plataforma `owner`, no un
   * permiso. La guardia ya lo filtra (`PERMISOS_DE_PLATAFORMA`); esto es la
   * segunda llave, para que un fallo en la guardia o una ruta nueva mal
   * decorada no deje a nadie más borrar una cuenta entera.
   */
  private soloOwner(contexto: Contexto): void {
    if (contexto.actor.rol !== 'owner') {
      throw new ErrorProhibido('Solo la dirección de la plataforma crea, archiva o elimina negocios.');
    }
  }

  private nombre(cuerpo: unknown): string {
    const origen = this.objeto(cuerpo);
    const nombre = typeof origen.nombre === 'string' ? origen.nombre.trim() : '';
    if (nombre.length < 3 || nombre.length > 200) {
      throw new ErrorValidacion('Revisa los datos del negocio.', [{ campo: 'nombre', mensaje: 'Entre 3 y 200 caracteres.' }]);
    }
    return nombre;
  }

  /**
   * Datos de la sede que vienen en el cuerpo.
   *
   * Un campo ausente conserva lo que hubiera (`actual`); una cadena vacía lo
   * borra. Sin esa distinción, editar solo la ciudad borraría el resto.
   */
  private datosSede(cuerpo: unknown, actual?: CuentaVista): DatosSede {
    const origen = this.objeto(cuerpo);
    const leer = (campo: string, previo: string | null | undefined, maximo: number): string | null => {
      if (origen[campo] === undefined) return previo ?? null;
      const texto = typeof origen[campo] === 'string' ? (origen[campo] as string).trim() : '';
      if (texto.length === 0) return null;
      if (texto.length > maximo) {
        throw new ErrorValidacion('Revisa el negocio.', [
          { campo, mensaje: `Máximo ${maximo} caracteres.` },
        ]);
      }
      return texto;
    };

    const nit = leer('nit', actual?.nit, 20);
    // El NIT colombiano SÍ lleva dígito de verificación —la cédula no—, así
    // que se acepta «900123456-7» y también sin guion, pero no letras.
    if (nit !== null && !/^\d{6,12}(-\d)?$/.test(nit)) {
      throw new ErrorValidacion('Revisa el NIT.', [
        { campo: 'nit', mensaje: 'Usa solo números, con el dígito de verificación al final: 900123456-7.' },
      ]);
    }

    const emailContacto = leer('emailContacto', actual?.emailContacto, 200);
    if (emailContacto !== null && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailContacto)) {
      throw new ErrorValidacion('Revisa el correo.', [
        { campo: 'emailContacto', mensaje: 'No parece una dirección válida.' },
      ]);
    }

    return {
      nit,
      ciudad: leer('ciudad', actual?.ciudad, 80),
      departamento: leer('departamento', actual?.departamento, 80),
      emailContacto,
      codigoRegistro: leer('codigoRegistro', actual?.codigoRegistro, 40),
      notas: leer('notas', actual?.notas, 2000),
    };
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return {};
    return cuerpo as Record<string, unknown>;
  }

  private vista(fila: FilaCuenta): CuentaVista {
    return {
      id: fila.id,
      nombre: fila.nombre,
      zonaHoraria: fila.zona_horaria,
      estado: fila.estado,
      nit: fila.nit,
      ciudad: fila.ciudad,
      departamento: fila.departamento,
      // un solo dueño. La dirección y el teléfono son los PUBLICADOS en «Inteligencia artificial › Datos de la
      // negocio» (los que dice la IA y van en la confirmación de cita); sin publicar, la dirección de siempre.
      direccion: fila.direccion ?? IA_POR_DEFECTO.negocio.direccion,
      telefono: fila.telefono,
      emailContacto: fila.email_contacto,
      codigoRegistro: fila.codigo_registro,
      notas: fila.notas,
    };
  }
}

/** Columnas del negocio, en un solo sitio para que no se descuadren. */
/**
 * la dirección y el teléfono no se leen de `cuentas` (sus columnas quedan sin uso): son los de «Datos de la
 * negocio» publicados (`ia_configuracion`), el único sitio donde se editan.
 */
const SELECT_CUENTA = `SELECT c.id, c.nombre, c.zona_horaria, c.estado, c.nit, c.ciudad, c.departamento,
                              ic.contenido->'negocio'->>'direccion' AS direccion, ic.contenido->'negocio'->>'telefono' AS telefono,
                              c.email_contacto, c.codigo_registro, c.notas
                       FROM cuentas c
                       LEFT JOIN ia_configuracion ic ON ic.cuenta_id = c.id AND ic.estado = 'publicada'`;

interface FilaCuenta {
  id: string;
  nombre: string;
  zona_horaria: string;
  estado: 'activa' | 'archivada';
  nit: string | null;
  ciudad: string | null;
  departamento: string | null;
  direccion: string | null;
  telefono: string | null;
  email_contacto: string | null;
  codigo_registro: string | null;
  notas: string | null;
}

interface DatosSede {
  nit: string | null;
  ciudad: string | null;
  departamento: string | null;
  emailContacto: string | null;
  codigoRegistro: string | null;
  notas: string | null;
}
