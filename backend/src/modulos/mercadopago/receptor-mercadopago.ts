import { createHash, randomUUID } from 'crypto';
import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ErrorFirmaMercadoPago, mensajeMercadoPago, verificarFirmaMercadoPago, type PagoMercadoPago } from '../../integraciones/mercadopago/cliente';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { ErrorNoAutenticado } from '../../nucleo/errores-http';
import { PagosMercadoPago } from './pagos-mercadopago';

/** Cuántos avisos ya aplicados se recuerdan para contestar un reenvío sin volver a tocar la base. */
const MAXIMO_VISTOS = 2000;

export interface AvisoMercadoPago {
  xSignature: string | undefined;
  xRequestId: string | undefined;
  /** `data.id` de la dirección del aviso, tal cual llegó (es lo que va firmado). */
  dataId: string | undefined;
  /** `type` (o `topic`) de la dirección del aviso, si vino. */
  tipoConsulta: string | undefined;
  /** El cuerpo crudo; solo se lee `type` si la dirección no lo trae. */
  cuerpoCrudo: string | undefined;
}

export interface ResultadoAvisoMercadoPago {
  recibido: true;
  aplicado: boolean;
  duplicado: boolean;
  motivo?: string;
}

interface FilaPagoAviso {
  id: string;
  cuenta_id: string;
  estado: string;
  monto_cop: number;
  mp_payment_id: string | null;
}

/** La ruta del comprobante que deja un pago aprobado de Mercado Pago (una por pago: es la llave de idempotencia). */
export const rutaComprobanteMercadoPago = (idPago: string): string => `mercadopago:pago/${idPago}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Los avisos (webhooks) de Mercado Pago: `POST /api/webhooks/mercadopago`.
 *
 * 1. Sin la pasarela conectada en «Conexiones», se rechaza todo (401): no hay clave con qué verificar.
 * 2. La firma `x-signature` se verifica con la clave secreta de los avisos (manifiesto con `data.id`, `x-request-id` y
 *    `ts`, ±5 min). Lo que no se pueda verificar se rechaza, nunca se procesa «por si acaso».
 * 3. Solo cuentan los avisos de pagos (`payment`). El resto se contesta 200 sin hacer nada, para que no se reenvíe.
 * 4. El pago se **lee en Mercado Pago** por su número: el cuerpo del aviso no decide nada. Si Mercado Pago no responde,
 *    se contesta 503 y Mercado Pago lo vuelve a enviar.
 * 5. Se aplica con idempotencia (ver `aplicar`). Un pago aprobado deja un comprobante y pasa a la cola de validación:
 * **nunca** a `validado_humano`, que solo pone una persona.
 */
@Injectable()
export class ReceptorAvisosMercadoPago {
  private readonly registro = new Logger('AvisosMercadoPago');
  private readonly vistos = new Set<string>();

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query' | 'transaccion'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(PagosMercadoPago) private readonly pasarela: Pick<PagosMercadoPago, 'modo' | 'consultarPago' | 'anotarUso'>,
  ) {}

  async recibir(aviso: AvisoMercadoPago, ahora: Date = new Date()): Promise<ResultadoAvisoMercadoPago> {
    const m = await this.pasarela.modo();
    if (m.modo !== 'real') throw new ErrorNoAutenticado('Los avisos de Mercado Pago no están conectados en este CRM.');
    try {
      verificarFirmaMercadoPago({ xSignature: aviso.xSignature, xRequestId: aviso.xRequestId, dataId: aviso.dataId }, m.claveAvisos, ahora);
    } catch (error) {
      const motivo = error instanceof ErrorFirmaMercadoPago ? error.motivo : 'desconocido';
      this.registro.warn(`aviso rechazado: firma ${motivo} (request-id ${aviso.xRequestId ?? '-'})`);
      throw new ErrorNoAutenticado('La firma del aviso de Mercado Pago no es válida.');
    }

    // Desde aquí el aviso es auténtico. Lo que no se usa se contesta 200 para que Mercado Pago no lo reenvíe.
    const tipo = aviso.tipoConsulta ?? tipoDelCuerpo(aviso.cuerpoCrudo);
    if (tipo !== 'payment') return { recibido: true, aplicado: false, duplicado: false, motivo: 'aviso que no es de un pago' };
    const id = (aviso.dataId ?? '').trim();
    if (!/^\d{1,30}$/u.test(id)) return { recibido: true, aplicado: false, duplicado: false, motivo: 'sin número de pago' };

    let pago: PagoMercadoPago;
    try {
      pago = await this.pasarela.consultarPago(m.token, id);
    } catch (error) {
      const texto = mensajeMercadoPago(error);
      await this.pasarela.anotarUso(false, `Llegó un aviso de pago, pero no se pudo leer el pago: ${texto}`);
      // 503: Mercado Pago reintenta (cada 15 minutos, ver LEEME).
      throw new ServiceUnavailableException('No se pudo leer el pago en Mercado Pago. Se reintentará.');
    }

    const llave = `${pago.id}:${pago.estadoOriginal}`;
    if (this.vistos.has(llave)) return { recibido: true, aplicado: false, duplicado: true };
    const resultado = await this.aplicar(pago);
    if (resultado.aplicado || resultado.duplicado) this.recordar(llave);
    await this.pasarela.anotarUso(true, 'El último aviso de pago llegó y se verificó bien.');
    return resultado;
  }

  /**
   * Aplica un pago leído de Mercado Pago al pago del CRM de su referencia, dentro de una transacción con el pago
   * bloqueado. Idempotente:
   * - Aprobado y por el mismo valor en pesos: guarda el número del pago, deja UN comprobante (su ruta es la llave) y,
   *   si el pago estaba `iniciado`, lo pasa a `pago_pendiente_validacion`. Repetido, no cambia nada.
   * - Aprobado por otro valor u otra moneda: no lo pasa a la cola; queda en la auditoría para revisarlo.
   * - Otro pago aprobado para una referencia que ya tiene uno: cobro doble; no cambia nada y queda en la auditoría.
   * - Rechazado o en curso: solo la auditoría (la persona puede volver a intentar con el mismo enlace).
   * - Devuelto o contracargo: solo la auditoría; registrar el reintegro lo decide una persona.
   */
  async aplicar(pago: PagoMercadoPago): Promise<ResultadoAvisoMercadoPago> {
    const referencia = pago.referencia ?? '';
    if (!UUID.test(referencia)) return { recibido: true, aplicado: false, duplicado: false, motivo: 'pago sin referencia del CRM' };

    const salida = await this.db.transaccion(async cliente => {
      const r = await cliente.query<FilaPagoAviso>(
        `SELECT id, cuenta_id, estado, monto_cop, mp_payment_id FROM pagos WHERE id = $1 FOR UPDATE`,
        [referencia],
      );
      const fila = r.rows[0];
      if (!fila) return { resultado: { recibido: true as const, aplicado: false, duplicado: false, motivo: 'referencia desconocida' }, auditoria: null };
      const base = { mpPago: pago.id, mpEstado: pago.estadoOriginal, montoMp: pago.monto, moneda: pago.moneda };

      if (pago.estado !== 'aprobado') {
        const accion = pago.estado === 'reintegrado' ? 'pago_mp_reintegrado' : pago.estado === 'rechazado' ? 'pago_mp_rechazado' : 'pago_mp_en_curso';
        return { resultado: { recibido: true as const, aplicado: true, duplicado: false }, auditoria: { fila, accion, antes: { estado: fila.estado }, despues: base } };
      }
      if (fila.mp_payment_id && fila.mp_payment_id !== pago.id) {
        return {
          resultado: { recibido: true as const, aplicado: false, duplicado: false, motivo: 'la referencia ya tiene otro pago aprobado' },
          auditoria: { fila, accion: 'pago_mp_doble', antes: { estado: fila.estado, mpPago: fila.mp_payment_id }, despues: base },
        };
      }
      if (pago.moneda !== 'COP' || pago.monto !== fila.monto_cop) {
        return {
          resultado: { recibido: true as const, aplicado: false, duplicado: false, motivo: 'el valor no coincide con el del cobro' },
          auditoria: { fila, accion: 'pago_mp_valor_distinto', antes: { estado: fila.estado, montoCop: fila.monto_cop }, despues: base },
        };
      }
      const ruta = rutaComprobanteMercadoPago(pago.id);
      const ya = await cliente.query(`SELECT 1 FROM comprobantes WHERE pago_id = $1 AND ruta_almacenamiento = $2`, [fila.id, ruta]);
      if ((ya.rowCount ?? 0) > 0) return { resultado: { recibido: true as const, aplicado: false, duplicado: true }, auditoria: null };

      await cliente.query(`UPDATE pagos SET mp_payment_id = $2 WHERE id = $1`, [fila.id, pago.id]);
      await cliente.query(
        `INSERT INTO comprobantes (id, pago_id, nombre_archivo, tipo_mime, hash_contenido, ruta_almacenamiento, subido_por)
         VALUES ($1, $2, $3, 'application/json', $4, $5, NULL)`,
        [randomUUID(), fila.id, `Mercado Pago, pago ${pago.id}`, createHash('sha256').update(ruta).digest('hex'), ruta],
      );
      const nuevo = fila.estado === 'iniciado' ? 'pago_pendiente_validacion' : fila.estado;
      if (nuevo !== fila.estado) await cliente.query(`UPDATE pagos SET estado = $2 WHERE id = $1 AND estado = 'iniciado'`, [fila.id, nuevo]);
      return {
        resultado: { recibido: true as const, aplicado: true, duplicado: false },
        auditoria: { fila, accion: 'pago_mp_aprobado', antes: { estado: fila.estado }, despues: { ...base, estado: nuevo } },
      };
    });

    if (salida.auditoria) {
      const { fila, accion, antes, despues } = salida.auditoria;
      await this.auditor.registrar({
        cuentaId: fila.cuenta_id,
        actorId: null,
        accion,
        recurso: 'pago',
        recursoId: fila.id,
        antes,
        despues,
        solicitudId: randomUUID(),
      });
    }
    return salida.resultado;
  }

  /** Conjunto acotado: al llenarse se olvida el más antiguo. */
  private recordar(llave: string): void {
    this.vistos.add(llave);
    if (this.vistos.size > MAXIMO_VISTOS) {
      const masAntiguo = this.vistos.values().next().value;
      if (masAntiguo !== undefined) this.vistos.delete(masAntiguo);
    }
  }
}

function tipoDelCuerpo(cuerpoCrudo: string | undefined): string | undefined {
  if (!cuerpoCrudo) return undefined;
  try {
    const sobre = JSON.parse(cuerpoCrudo) as { type?: unknown; topic?: unknown } | null;
    const tipo = sobre?.type ?? sobre?.topic;
    return typeof tipo === 'string' ? tipo : undefined;
  } catch {
    return undefined;
  }
}
