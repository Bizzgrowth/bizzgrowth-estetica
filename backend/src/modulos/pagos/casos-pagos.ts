import { ZONA_HORARIA } from '../../nucleo/zona';
import { createHash, randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import {
  ErrorNoEncontrado,
  ErrorReglaNegocio,
  ErrorValidacion,
} from '../../nucleo/errores-http';
import { PROVEEDOR_PAGOS, type ProveedorPagos } from '../../integraciones/puertos';
import {
  esIdValido,
  pdfCompleto,
  tipoComprobanteReal,
  validarComprobante,
  validarMotivoRechazo,
  validarNuevoPago,
  validarUnionOrden,
  type EntradaPago,
  type OrdenConSaldo,
  type ReservaEsperandoAbono,
  type ResumenPagos,
  type TipoComprobante,
} from '../../comun/contratos';
import { armarPagina, condicionCursor, decodificarCursor } from '../cursor';
import { cifrarArchivo, descifrarArchivo } from '../documental/reglas-documental';
import { exigirCuenta, limiteDe } from '../exigir';

export type EstadoPago =
  | 'iniciado'
  | 'pago_pendiente_validacion'
  | 'validado_humano'
  | 'rechazado'
  | 'reintegrado';

export interface PagoVista {
  id: string;
  clienteId: string;
  citaId: string | null;
  /** La orden a la que se abona (null: sin orden) y su número legible. */
  ordenId: string | null;
  ordenNumero: number | null;
  /** La reserva de la IA que abona (192): al validar el pago, queda confirmada. */
  reservaIaId: string | null;
  concepto: string;
  montoCop: number;
  estado: EstadoPago;
  enlacePago: string | null;
  validadoPor: string | null;
  validadoEn: string | null;
  motivoRechazo: string | null;
  comprobantes: number;
  /** un pago de la demostración de M4 (`es_demo`); el panel lo marca «Demostración». */
  esDemo: boolean;
  creadoEn: string;
}

/** Un comprobante de un pago, para quien lo valida. `disponible`: el archivo está guardado en el CRM y se puede abrir. */
export interface ComprobanteVista {
  id: string;
  nombreArchivo: string;
  tipoMime: string;
  tamanoBytes: number | null;
  disponible: boolean;
  /** Mercado Pago: el comprobante es el aviso de la pasarela, sin archivo. */
  deMercadoPago: boolean;
  subidoPor: string | null;
  subidoEn: string;
}

/** Ruta del comprobante guardado en el CRM: la pone el servidor, nunca el cliente. */
/** Pesos colombianos para un mensaje: «$1.250.000». */
const pesosTexto = (valor: number): string => `$${valor.toLocaleString('es-CO')}`;

export const rutaComprobanteCrm = (comprobanteId: string): string => `crm:comprobante/${comprobanteId}`;

/** La respuesta de subir un comprobante: el pago y, si el mismo archivo ya estaba en otro pago, el aviso. */
export interface PagoConAviso extends PagoVista {
  aviso: string | null;
}

interface FilaPago {
  id: string;
  cliente_id: string;
  cita_id: string | null;
  orden_id: string | null;
  orden_numero: number | null;
  reserva_ia_id: string | null;
  concepto: string;
  monto_cop: number;
  estado: EstadoPago;
  enlace_pago: string | null;
  validado_por: string | null;
  validado_en: Date | null;
  motivo_rechazo: string | null;
  comprobantes: string;
  creado_en: Date;
  es_demo: boolean;
}

/**
 * Pagos y anticipos.
 *
 * La regla que gobierna todo este módulo: **ningún pago reserva un cupo sin
 * que una persona lo valide**. Que la pasarela diga
 * «aprobado» solo mueve el pago a la cola de validación; quien decide es
 * alguien del negocio, y su nombre queda registrado.
 *
 * Por eso no existe —ni debe existir— ningún camino que lleve a
 * `validado_humano` sin pasar por `validar()`, que exige un actor.
 */
@Injectable()
export class CasosPagos {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    @Inject(PROVEEDOR_PAGOS) private readonly pasarela: ProveedorPagos,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'cifradoClave'>,
  ) {}

  async listar(
    contexto: Contexto,
    estado?: unknown,
    limite?: unknown,
    cursorCrudo?: unknown,
  ): Promise<{ items: PagoVista[]; siguienteCursor: string | null }> {
    const cuentaId = exigirCuenta(contexto);
    const tope = limiteDe(limite);
    const cursor = decodificarCursor(cursorCrudo);
    const condicion = condicionCursor(cursor, 1, 'p');

    const filtroEstado = typeof estado === 'string' && estado !== '' ? estado : null;
    const parametros: unknown[] = [cuentaId, ...condicion.parametros];
    let filtro = '';
    if (filtroEstado) {
      parametros.push(filtroEstado);
      filtro = ` AND p.estado = $${parametros.length}`;
    }

    const consulta = await this.db.query<FilaPago>(
      `SELECT p.id, p.cliente_id, p.cita_id, p.orden_id, o.numero AS orden_numero, p.reserva_ia_id, p.concepto, p.monto_cop, p.estado,
              p.enlace_pago, p.validado_por, p.validado_en, p.motivo_rechazo, p.creado_en, p.es_demo,
              (SELECT count(*) FROM comprobantes c WHERE c.pago_id = p.id)::text AS comprobantes
       FROM pagos p
       LEFT JOIN ordenes_servicio o ON o.id = p.orden_id
       WHERE p.cuenta_id = $1 AND NOT p.es_demo${condicion.sql}${filtro}
       ORDER BY p.creado_en DESC, p.id DESC LIMIT ${tope + 1}`,
      parametros,
    );
    const { pagina, siguienteCursor } = armarPagina(consulta.rows, tope);
    return { items: pagina.map(fila => this.vista(fila)), siguienteCursor };
  }

  /**
   * Crea el cobro y pide el enlace a la pasarela.
   *
   * Si la pasarela no responde, el pago se crea igual sin enlace: el negocio
   * cobra a diario por transferencia y no puede quedarse sin registrar un
   * cobro porque un tercero esté caído.
   */
  async crear(contexto: Contexto, cuerpo: unknown): Promise<PagoVista> {
    const cuentaId = exigirCuenta(contexto);
    const datos = this.leerNuevo(cuerpo);

    const cliente = await this.db.query(
      `SELECT id FROM clientes WHERE id = $1 AND cuenta_id = $2`,
      [datos.clienteId, cuentaId],
    );
    if ((cliente.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese cliente.');
    // La cita, si viene, también tiene que ser de esta cuenta: la llave
    // foránea sola admite la cita de cualquier institución.
    if (datos.citaId) {
      const cita = await this.db.query(`SELECT id FROM citas WHERE id = $1 AND cuenta_id = $2`, [datos.citaId, cuentaId]);
      if ((cita.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos esa cita.');
    }
    if (datos.ordenId) await this.ordenAbonable(cuentaId, datos.clienteId, datos.ordenId);
    if (datos.reservaIaId) await this.reservaQueEsperaAbono(cuentaId, datos.clienteId, datos.reservaIaId);

    const id = randomUUID();
    let enlace: string | null = null;
    let preferencia: string | null = null;
    try {
      const creado = await this.pasarela.crearEnlace({
        pagoId: id,
        montoCop: datos.montoCop,
        descripcion: datos.concepto,
        referencia: id,
      });
      enlace = creado.url;
      preferencia = creado.idExterno;
    } catch {
      // Degradación deliberada: sin enlace, el cobro se gestiona por
      // transferencia y el comprobante se sube a mano. El estado no cambia.
      enlace = null;
    }

    await this.db.query(
      `INSERT INTO pagos (id, cuenta_id, cliente_id, cita_id, orden_id, concepto, monto_cop, estado, mp_preference_id, enlace_pago, reserva_ia_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'iniciado',$8,$9,$10)`,
      [id, cuentaId, datos.clienteId, datos.citaId, datos.ordenId, datos.concepto, datos.montoCop, preferencia, enlace, datos.reservaIaId],
    );

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'pago_creado',
      recurso: 'pago',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { montoCop: datos.montoCop, concepto: datos.concepto, conEnlace: enlace !== null, ordenId: datos.ordenId, reservaIaId: datos.reservaIaId },
    });
    return this.obtener(contexto, id);
  }

  /**
   * Registra un comprobante y manda el pago a la cola de validación.
   *
   * El archivo tiene que ser de verdad una foto (JPG, PNG, WEBP) o un PDF, por sus bytes y no por lo que diga el
   * navegador, y pesar hasta 5 MB. El archivo se guarda cifrado (como los de Documentos) para que quien valida lo
   * abra desde el pago; la ruta la pone el servidor, nunca el cliente. Si el mismo archivo ya está en otro pago de la
   * negocio, el comprobante se registra igual y la respuesta trae un aviso para quien valida: suele ser un intento
   * de pagar dos citas con un solo comprobante.
   *
   * Aquí termina lo automático. El pago queda esperando a una persona.
   */
  async registrarComprobante(contexto: Contexto, pagoId: string, cuerpo: unknown): Promise<PagoConAviso> {
    const cuentaId = exigirCuenta(contexto);
    const pago = await this.filaEnCuenta(cuentaId, pagoId);
    if (pago.estado === 'validado_humano') {
      throw new ErrorReglaNegocio('Ese pago ya fue validado.');
    }
    const datos = this.leerComprobante(cuerpo);
    const repetidos = pago.es_demo ? [] : await this.pagosConMismoComprobante(cuentaId, pagoId, [datos.hash, datos.hashTexto]);

    const comprobanteId = randomUUID();
    const cifrado = cifrarArchivo(this.configuracion.cifradoClave, comprobanteId, datos.bytes);
    await this.db.transaccion(async clienteBd => {
      await clienteBd.query(
        `INSERT INTO comprobantes (id, pago_id, nombre_archivo, tipo_mime, hash_contenido, ruta_almacenamiento, subido_por, contenido, tamano_bytes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [comprobanteId, pagoId, datos.nombreArchivo, datos.tipoMime, datos.hash, rutaComprobanteCrm(comprobanteId), contexto.actor.id, cifrado, datos.bytes.length],
      );
      await clienteBd.query(
        `UPDATE pagos SET estado = 'pago_pendiente_validacion' WHERE id = $1 AND estado <> 'validado_humano'`,
        [pagoId],
      );
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'comprobante_registrado',
      recurso: 'pago',
      recursoId: pagoId,
      solicitudId: contexto.solicitudId,
      antes: { estado: pago.estado },
      despues: {
        estado: 'pago_pendiente_validacion',
        comprobanteId,
        hash: datos.hash,
        ...(repetidos.length ? { mismoComprobanteEn: repetidos } : {}),
      },
    });
    const aviso = repetidos.length
      ? repetidos.length === 1
        ? 'Este mismo comprobante ya está en otro pago. Revísalo antes de validar.'
        : `Este mismo comprobante ya está en otros ${repetidos.length} pagos. Revísalo antes de validar.`
      : null;
    return { ...(await this.obtener(contexto, pagoId)), aviso };
  }

  /**
   * Otros pagos del negocio (no de demostración) que ya tienen un comprobante con esta huella. Se busca también la
   * huella del texto en base64, que es la que se guardaba antes de comprobar el archivo por sus bytes.
   */
  private async pagosConMismoComprobante(cuentaId: string, pagoId: string, huellas: string[]): Promise<string[]> {
    const filas = await this.db.query<{ pago_id: string }>(
      `SELECT DISTINCT c.pago_id FROM comprobantes c JOIN pagos p ON p.id = c.pago_id
        WHERE p.cuenta_id = $1 AND c.hash_contenido = ANY($2::text[]) AND c.pago_id <> $3 AND NOT p.es_demo
        ORDER BY c.pago_id LIMIT 20`,
      [cuentaId, huellas, pagoId],
    );
    return filas.rows.map(f => f.pago_id);
  }

  /** Los comprobantes de un pago, del más reciente al más antiguo, para quien lo valida. Sin el contenido. */
  async comprobantes(contexto: Contexto, pagoId: string): Promise<ComprobanteVista[]> {
    const cuentaId = exigirCuenta(contexto);
    await this.filaEnCuenta(cuentaId, pagoId);
    const filas = await this.db.query<{
      id: string;
      nombre_archivo: string;
      tipo_mime: string;
      tamano_bytes: number | null;
      disponible: boolean;
      ruta_almacenamiento: string | null;
      subido_por: string | null;
      creado_en: Date;
    }>(
      `SELECT c.id, c.nombre_archivo, c.tipo_mime, c.tamano_bytes, c.contenido IS NOT NULL AS disponible,
              c.ruta_almacenamiento, u.nombre_completo AS subido_por, c.creado_en
         FROM comprobantes c LEFT JOIN usuarios u ON u.id = c.subido_por
        WHERE c.pago_id = $1 ORDER BY c.creado_en DESC, c.id DESC`,
      [pagoId],
    );
    return filas.rows.map(f => ({
      id: f.id,
      nombreArchivo: f.nombre_archivo,
      tipoMime: f.tipo_mime,
      tamanoBytes: f.tamano_bytes,
      disponible: f.disponible === true,
      deMercadoPago: (f.ruta_almacenamiento ?? '').startsWith('mercadopago:'),
      subidoPor: f.subido_por,
      subidoEn: f.creado_en.toISOString(),
    }));
  }

  /**
   * El archivo de un comprobante, descifrado, para verlo antes de validar. Cada apertura queda en la auditoría. Un
   * comprobante sin archivo guardado (los de antes de guardarlos y los de Mercado Pago) responde 404 con el porqué.
   */
  async archivoComprobante(
    contexto: Contexto,
    pagoId: string,
    comprobanteId: string,
  ): Promise<{ nombre: string; tipoMime: TipoComprobante; contenido: Buffer }> {
    const cuentaId = exigirCuenta(contexto);
    await this.filaEnCuenta(cuentaId, pagoId);
    if (!esIdValido(comprobanteId)) throw new ErrorNoEncontrado('No encontramos ese comprobante.');
    const fila = (
      await this.db.query<{ nombre_archivo: string; tipo_mime: TipoComprobante; contenido: Buffer | Uint8Array | null }>(
        `SELECT nombre_archivo, tipo_mime, contenido FROM comprobantes WHERE id = $1 AND pago_id = $2`,
        [comprobanteId, pagoId],
      )
    ).rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese comprobante.');
    if (!fila.contenido) {
      throw new ErrorNoEncontrado('Este comprobante no tiene archivo guardado en el CRM. Búscalo en la conversación del cliente.');
    }
    const contenido = descifrarArchivo(this.configuracion.cifradoClave, comprobanteId, Buffer.from(fila.contenido));
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'comprobante_abierto',
      recurso: 'pago',
      recursoId: pagoId,
      solicitudId: contexto.solicitudId,
      despues: { comprobanteId },
    });
    return { nombre: fila.nombre_archivo, tipoMime: fila.tipo_mime, contenido };
  }

  /**
   * Validación humana: el único camino a `validado_humano`.
   *
   * Exige un actor porque la base lo exige (`pago_validado_exige_persona`) y
   * porque es el punto del contrato en el que alguien se hace responsable de
   * que el dinero entró. Ninguna automatización puede llegar hasta aquí.
   */
  async validar(contexto: Contexto, pagoId: string, cuerpo?: unknown): Promise<PagoVista> {
    const cuentaId = exigirCuenta(contexto);
    const pago = await this.filaEnCuenta(cuentaId, pagoId);

    if (pago.estado === 'validado_humano') throw new ErrorReglaNegocio('Ese pago ya fue validado.');
    if (pago.estado === 'rechazado') throw new ErrorReglaNegocio('Ese pago está rechazado.');
    // Sin comprobante no hay nada que validar: se estaría aprobando a ciegas.
    const comprobantes = await this.db.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM comprobantes WHERE pago_id = $1`,
      [pagoId],
    );
    if (Number(comprobantes.rows[0]?.total ?? 0) === 0) {
      throw new ErrorReglaNegocio('No hay comprobante que validar. Regístralo antes de aprobar el pago.');
    }
    // Unido a una orden: validar más que su saldo deja dinero a favor del cliente, y eso se confirma a sabiendas.
    let aFavorCop = 0;
    if (pago.orden_id) {
      const saldo = await this.saldoOrden(pago.orden_id);
      aFavorCop = Math.max(pago.monto_cop - saldo, 0);
      const acepta = !!cuerpo && typeof cuerpo === 'object' && (cuerpo as Record<string, unknown>)['aceptarExcedente'] === true;
      if (aFavorCop > 0 && !acepta) {
        throw new ErrorReglaNegocio(
          `Este pago supera el saldo de la orden N.º ${pago.orden_numero}: quedarían ${pesosTexto(aFavorCop)} a favor del cliente. Confírmalo para validarlo.`,
        );
      }
    }

    // 192: si abona una reserva de la IA que lo esperaba, la reserva queda confirmada en la misma transacción. Lo decide
    // la persona que valida el pago: nunca la pasarela ni la IA.
    const reservaConfirmada = await this.db.transaccion(async clienteBd => {
      await clienteBd.query(
        `UPDATE pagos SET estado = 'validado_humano', validado_por = $2, validado_en = now(), motivo_rechazo = NULL
         WHERE id = $1`,
        [pagoId, contexto.actor.id],
      );
      if (!pago.reserva_ia_id) return null;
      const confirmada = await clienteBd.query<{ id: string }>(
        `UPDATE agenda_ia_reservas
            SET abono_estado = 'recibido',
                estado = CASE WHEN estado = 'apartada' THEN 'confirmada' ELSE estado END,
                decidida_por = CASE WHEN estado = 'apartada' THEN $3::uuid ELSE decidida_por END,
                decidida_en = CASE WHEN estado = 'apartada' THEN now() ELSE decidida_en END,
                actualizado_en = now()
          WHERE id = $1 AND cuenta_id = $2 AND abono_estado = 'pendiente' AND estado IN ('apartada', 'confirmada')
          RETURNING id`,
        [pago.reserva_ia_id, cuentaId, contexto.actor.id],
      );
      return confirmada.rows[0]?.id ?? null;
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'pago_validado',
      recurso: 'pago',
      recursoId: pagoId,
      solicitudId: contexto.solicitudId,
      antes: { estado: pago.estado },
      despues: { estado: 'validado_humano', montoCop: pago.monto_cop, ordenId: pago.orden_id, aFavorCop, reservaIaId: pago.reserva_ia_id },
    });
    if (reservaConfirmada) {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'agenda_ia_reserva_confirmada',
        recurso: 'agenda_ia_reserva',
        recursoId: reservaConfirmada,
        solicitudId: contexto.solicitudId,
        antes: { estado: 'apartada', abonoEstado: 'pendiente' },
        despues: { estado: 'confirmada', abonoEstado: 'recibido', origen: 'abono_validado', pagoId },
      });
    }
    return this.obtener(contexto, pagoId);
  }

  async rechazar(contexto: Contexto, pagoId: string, cuerpo: unknown): Promise<PagoVista> {
    const cuentaId = exigirCuenta(contexto);
    const pago = await this.filaEnCuenta(cuentaId, pagoId);
    if (pago.estado === 'validado_humano') {
      throw new ErrorReglaNegocio('Ese pago ya fue validado. Registra un reintegro si corresponde.');
    }
    const motivo = this.leerMotivo(cuerpo);

    await this.db.query(
      `UPDATE pagos SET estado = 'rechazado', motivo_rechazo = $2 WHERE id = $1`,
      [pagoId, motivo],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'pago_rechazado',
      recurso: 'pago',
      recursoId: pagoId,
      solicitudId: contexto.solicitudId,
      antes: { estado: pago.estado },
      despues: { estado: 'rechazado', motivo },
    });
    return this.obtener(contexto, pagoId);
  }

  /**
   * Une el pago a una orden del mismo cliente (`ordenId`) o lo desune (`ordenId: null`). Sirve para los pagos
   * registrados sin orden. Un pago ya validado también se puede unir: su monto baja el saldo de la orden desde ese
   * momento. Queda en la auditoría con la orden de antes y la de después.
   */
  async unirOrden(contexto: Contexto, pagoId: string, cuerpo: unknown): Promise<PagoVista> {
    const cuentaId = exigirCuenta(contexto);
    const pago = await this.filaEnCuenta(cuentaId, pagoId);
    const v = validarUnionOrden(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa la orden.', v.detalles);
    const { ordenId } = v.valor;
    if (ordenId === pago.orden_id) return this.vista(pago);
    if (pago.estado === 'rechazado' && ordenId) throw new ErrorReglaNegocio('Ese pago está rechazado: no se abona a ninguna orden.');
    if (ordenId) await this.ordenAbonable(cuentaId, pago.cliente_id, ordenId);
    await this.db.query(`UPDATE pagos SET orden_id = $2 WHERE id = $1`, [pagoId, ordenId]);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: ordenId ? 'pago_unido_orden' : 'pago_desunido_orden',
      recurso: 'pago',
      recursoId: pagoId,
      solicitudId: contexto.solicitudId,
      antes: { ordenId: pago.orden_id },
      despues: { ordenId, estado: pago.estado, montoCop: pago.monto_cop },
    });
    return this.obtener(contexto, pagoId);
  }

  /** Las órdenes emitidas o ejecutadas de un cliente, con lo pagado, lo que espera validación y el saldo. */
  /**
   * 192: las reservas de la IA de este cliente que esperan su abono (por su ficha o por el lead de su mismo teléfono),
   * para unir el pago que lo cubre. Las que ya tienen un pago sin rechazar unido no salen.
   */
  async reservasEsperandoAbono(contexto: Contexto, clienteId: string): Promise<ReservaEsperandoAbono[]> {
    const cuentaId = exigirCuenta(contexto);
    if (!esIdValido(clienteId)) throw new ErrorNoEncontrado('No encontramos ese cliente.');
    const filas = await this.db.query<{ id: string; inicio: Date; servicio: string | null; abono_cop: number }>(
      `SELECT r.id, r.inicio, r.servicio, r.abono_cop
         FROM agenda_ia_reservas r
        WHERE r.cuenta_id = $1 AND r.abono_estado = 'pendiente' AND r.estado IN ('apartada', 'confirmada') AND r.inicio > now()
          AND (r.cliente_id = $2 OR r.lead_id IN (
                SELECT l.id FROM leads l JOIN clientes p ON p.telefono_hash = l.telefono_hash AND p.cuenta_id = l.cuenta_id
                 WHERE p.id = $2 AND l.cuenta_id = $1))
          AND NOT EXISTS (SELECT 1 FROM pagos pg WHERE pg.reserva_ia_id = r.id AND pg.estado <> 'rechazado')
        ORDER BY r.inicio
        LIMIT 20`,
      [cuentaId, clienteId],
    );
    return filas.rows.map(f => ({ id: f.id, inicio: new Date(f.inicio).toISOString(), servicio: f.servicio, abonoCop: Number(f.abono_cop) }));
  }

  /** La reserva que se quiere abonar: de esta cuenta, esperando su abono y de este cliente (o de un lead aún sin ficha). */
  private async reservaQueEsperaAbono(cuentaId: string, clienteId: string, reservaId: string): Promise<void> {
    const fila = (
      await this.db.query<{ cliente_id: string | null; abono_estado: string | null; estado: string }>(
        `SELECT cliente_id, abono_estado, estado FROM agenda_ia_reservas WHERE id = $1 AND cuenta_id = $2`,
        [reservaId, cuentaId],
      )
    ).rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa reserva.');
    if (fila.cliente_id && fila.cliente_id !== clienteId) throw new ErrorReglaNegocio('Esa reserva es de otro cliente.');
    if (fila.abono_estado !== 'pendiente' || !['apartada', 'confirmada'].includes(fila.estado)) {
      throw new ErrorReglaNegocio('Esa reserva ya no espera un abono.');
    }
  }

  async ordenesDeCliente(contexto: Contexto, clienteId: string): Promise<OrdenConSaldo[]> {
    const cuentaId = exigirCuenta(contexto);
    if (!esIdValido(clienteId)) throw new ErrorNoEncontrado('No encontramos ese cliente.');
    const consulta = await this.db.query<{ id: string; numero: number; total: string; pagado: string; por_validar: string }>(
      `SELECT o.id, o.numero,
              coalesce((SELECT sum(i.cantidad * coalesce(i.precio_unitario_cop, 0)) FROM items_orden i WHERE i.orden_id = o.id), 0)::text AS total,
              coalesce((SELECT sum(p.monto_cop) FROM pagos p WHERE p.orden_id = o.id AND p.estado = 'validado_humano'), 0)::text AS pagado,
              coalesce((SELECT sum(p.monto_cop) FROM pagos p WHERE p.orden_id = o.id AND p.estado = 'pago_pendiente_validacion'), 0)::text AS por_validar
       FROM ordenes_servicio o
       WHERE o.cuenta_id = $1 AND o.cliente_id = $2 AND o.estado IN ('emitida', 'ejecutada')
       ORDER BY o.creado_en DESC
       LIMIT 50`,
      [cuentaId, clienteId],
    );
    return consulta.rows.map(fila => {
      const total = Number(fila.total);
      const pagado = Number(fila.pagado);
      return {
        id: fila.id,
        numero: Number(fila.numero),
        totalCop: total,
        pagadoCop: pagado,
        porValidarCop: Number(fila.por_validar),
        saldoCop: Math.max(total - pagado, 0),
      };
    });
  }

  /**
   * Las cifras de arriba de «Pagos»: lo que espera validación, lo que espera el pago, lo rechazado, lo validado, y lo
   * cobrado hoy y este mes (validado por una persona, por la fecha de validación en la hora del negocio). Sin las demostraciones.
   */
  async resumen(contexto: Contexto): Promise<ResumenPagos> {
    const cuentaId = exigirCuenta(contexto);
    const hoy = `(validado_en AT TIME ZONE '${ZONA_HORARIA}')::date = (now() AT TIME ZONE '${ZONA_HORARIA}')::date`;
    const mes = `date_trunc('month', validado_en AT TIME ZONE '${ZONA_HORARIA}') = date_trunc('month', now() AT TIME ZONE '${ZONA_HORARIA}')`;
    const consulta = await this.db.query<Record<string, string>>(
      `SELECT count(*) FILTER (WHERE estado = 'pago_pendiente_validacion')::text AS por_validar_n,
              coalesce(sum(monto_cop) FILTER (WHERE estado = 'pago_pendiente_validacion'), 0)::text AS por_validar,
              count(*) FILTER (WHERE estado = 'iniciado')::text AS esperando_n,
              coalesce(sum(monto_cop) FILTER (WHERE estado = 'iniciado'), 0)::text AS esperando,
              count(*) FILTER (WHERE estado = 'rechazado')::text AS rechazados_n,
              coalesce(sum(monto_cop) FILTER (WHERE estado = 'rechazado'), 0)::text AS rechazados,
              count(*)::text AS todos_n,
              coalesce(sum(monto_cop), 0)::text AS todos,
              count(*) FILTER (WHERE estado = 'validado_humano')::text AS validados_n,
              coalesce(sum(monto_cop) FILTER (WHERE estado = 'validado_humano'), 0)::text AS validados,
              count(*) FILTER (WHERE estado = 'validado_humano' AND ${hoy})::text AS hoy_n,
              coalesce(sum(monto_cop) FILTER (WHERE estado = 'validado_humano' AND ${hoy}), 0)::text AS hoy,
              count(*) FILTER (WHERE estado = 'validado_humano' AND ${mes})::text AS mes_n,
              coalesce(sum(monto_cop) FILTER (WHERE estado = 'validado_humano' AND ${mes}), 0)::text AS mes
       FROM pagos WHERE cuenta_id = $1 AND NOT es_demo`,
      [cuentaId],
    );
    const f = consulta.rows[0] ?? {};
    const total = (n: string, m: string) => ({ cantidad: Number(f[n] ?? 0), montoCop: Number(f[m] ?? 0) });
    return {
      porValidar: total('por_validar_n', 'por_validar'),
      esperandoPago: total('esperando_n', 'esperando'),
      rechazados: total('rechazados_n', 'rechazados'),
      validados: total('validados_n', 'validados'),
      todos: total('todos_n', 'todos'),
      cobradoHoy: total('hoy_n', 'hoy'),
      cobradoMes: total('mes_n', 'mes'),
    };
  }

  /** La orden se puede abonar: es de esta cuenta y de este cliente, y está emitida o ejecutada. */
  private async ordenAbonable(cuentaId: string, clienteId: string, ordenId: string): Promise<void> {
    const orden = await this.db.query<{ cliente_id: string; estado: string }>(
      `SELECT cliente_id, estado FROM ordenes_servicio WHERE id = $1 AND cuenta_id = $2`,
      [ordenId, cuentaId],
    );
    const fila = orden.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa orden.');
    if (fila.cliente_id !== clienteId) throw new ErrorReglaNegocio('Esa orden es de otro cliente.');
    if (fila.estado !== 'emitida' && fila.estado !== 'ejecutada') {
      throw new ErrorReglaNegocio('Solo se abona a una orden emitida. Emite la orden primero.');
    }
  }

  /** Lo que falta por cobrar de una orden: su total menos los pagos validados unidos a ella (nunca negativo). */
  private async saldoOrden(ordenId: string): Promise<number> {
    const consulta = await this.db.query<{ total: string; pagado: string }>(
      `SELECT coalesce((SELECT sum(i.cantidad * coalesce(i.precio_unitario_cop, 0)) FROM items_orden i WHERE i.orden_id = $1), 0)::text AS total,
              coalesce((SELECT sum(p.monto_cop) FROM pagos p WHERE p.orden_id = $1 AND p.estado = 'validado_humano'), 0)::text AS pagado`,
      [ordenId],
    );
    const fila = consulta.rows[0];
    return Math.max(Number(fila?.total ?? 0) - Number(fila?.pagado ?? 0), 0);
  }

  async obtener(contexto: Contexto, pagoId: string): Promise<PagoVista> {
    const cuentaId = exigirCuenta(contexto);
    const fila = await this.filaEnCuenta(cuentaId, pagoId);
    return this.vista(fila);
  }

  private async filaEnCuenta(cuentaId: string, pagoId: string): Promise<FilaPago> {
    // Un id sin forma de UUID no existe: se responde 404 sin preguntarle a la base (que fallaría al convertirlo).
    if (!esIdValido(pagoId)) throw new ErrorNoEncontrado('No encontramos ese pago.');
    const consulta = await this.db.query<FilaPago>(
      `SELECT p.id, p.cliente_id, p.cita_id, p.orden_id, o.numero AS orden_numero, p.reserva_ia_id, p.concepto, p.monto_cop, p.estado,
              p.enlace_pago, p.validado_por, p.validado_en, p.motivo_rechazo, p.creado_en, p.es_demo,
              (SELECT count(*) FROM comprobantes c WHERE c.pago_id = p.id)::text AS comprobantes
       FROM pagos p
       LEFT JOIN ordenes_servicio o ON o.id = p.orden_id
       WHERE p.id = $1 AND p.cuenta_id = $2`,
      [pagoId, cuentaId],
    );
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese pago.');
    return fila;
  }

  private vista(fila: FilaPago): PagoVista {
    return {
      id: fila.id,
      clienteId: fila.cliente_id,
      citaId: fila.cita_id,
      ordenId: fila.orden_id,
      ordenNumero: fila.orden_numero === null || fila.orden_numero === undefined ? null : Number(fila.orden_numero),
      reservaIaId: fila.reserva_ia_id ?? null,
      concepto: fila.concepto,
      montoCop: fila.monto_cop,
      estado: fila.estado,
      enlacePago: fila.enlace_pago,
      validadoPor: fila.validado_por,
      validadoEn: fila.validado_en ? fila.validado_en.toISOString() : null,
      motivoRechazo: fila.motivo_rechazo,
      comprobantes: Number(fila.comprobantes),
      esDemo: fila.es_demo === true,
      creadoEn: fila.creado_en.toISOString(),
    };
  }

  private leerNuevo(cuerpo: unknown): EntradaPago {
    const v = validarNuevoPago(cuerpo);
    if (!v.valor) throw new ErrorValidacion('Revisa el pago.', v.detalles);
    return v.valor;
  }

  /** Comprueba el comprobante: forma y tamaño (contrato) y tipo real por sus bytes. La huella es del archivo, no del texto. */
  private leerComprobante(cuerpo: unknown): { nombreArchivo: string; tipoMime: TipoComprobante; bytes: Buffer; hash: string; hashTexto: string } {
    const v = validarComprobante(cuerpo);
    // Con un solo problema, el mensaje lo nombra: el panel muestra el mensaje, no los detalles.
    if (!v.valor) throw new ErrorValidacion(v.detalles.length === 1 ? v.detalles[0]!.mensaje : 'Revisa el comprobante.', v.detalles);
    const bytes = Buffer.from(v.valor.contenidoBase64, 'base64');
    const tipoReal = tipoComprobanteReal(bytes);
    if (!tipoReal) {
      throw new ErrorValidacion('Revisa el comprobante.', [
        { campo: 'contenidoBase64', mensaje: 'El archivo no es una imagen JPG, PNG, WEBP ni un PDF.' },
      ]);
    }
    if (tipoReal === 'application/pdf' && !pdfCompleto(bytes)) {
      const mensaje = 'El PDF está dañado o incompleto. Descárgalo otra vez y vuelve a adjuntarlo.';
      throw new ErrorValidacion(mensaje, [{ campo: 'contenidoBase64', mensaje }]);
    }
    // Se guarda el tipo que dicen los bytes: un PNG con extensión .jpg sigue siendo un PNG.
    const hash = createHash('sha256').update(bytes).digest('hex');
    const hashTexto = createHash('sha256').update(v.valor.contenidoBase64).digest('hex');
    return { nombreArchivo: v.valor.nombreArchivo, tipoMime: tipoReal, bytes, hash, hashTexto };
  }

  private leerMotivo(cuerpo: unknown): string {
    const v = validarMotivoRechazo(cuerpo);
    if (v.valor === null) throw new ErrorValidacion('Indica el motivo del rechazo.', v.detalles);
    return v.valor;
  }
}
