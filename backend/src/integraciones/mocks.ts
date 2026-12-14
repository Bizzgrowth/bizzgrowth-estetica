import { randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import type {
  EnlacePago,
  EstadoPagoExterno,
  MensajeEnviado,
  MensajeSaliente,
  ProveedorMensajeria,
  ProveedorPagos,
  SolicitudPago,
} from './puertos';

/**
 * Conectores de prueba de las integraciones externas.
 *
 * No son marcadores de posición vacíos: respetan los contratos, guardan estado
 * en memoria y **se pueden apagar** para ensayar la degradación. Eso permite
 * construir y verificar todo el ciclo del CRM —agendar, cobrar, confirmar—
 * antes de que el cliente entregue una sola credencial, y comprobar que el
 * sistema se comporta bien cuando un tercero no responde, que es el escenario
 * que de verdad duele en producción.
 *
 * Cada uno registra lo que haría, para que quede rastro en el log de la
 * operación simulada.
 */

/** Base común: permite simular caídas del proveedor. */
abstract class ConectorSimulado {
  protected caido = false;
  /** Apaga o enciende el proveedor simulado, para ensayar la degradación. */
  simularCaida(caido: boolean): void {
    this.caido = caido;
  }
  async disponible(): Promise<boolean> {
    return Promise.resolve(!this.caido);
  }
  protected exigirDisponible(nombre: string): void {
    if (this.caido) throw new Error(`${nombre} no está disponible`);
  }
}

/**
 * Mensajería simulada (WhatsApp vía Chatwoot, I10).
 *
 * Guarda lo enviado para poder comprobar en las pruebas qué se habría mandado
 * y con qué plantilla.
 */
@Injectable()
export class MensajeriaSimulada extends ConectorSimulado implements ProveedorMensajeria {
  readonly nombre = 'whatsapp-simulado';
  private readonly log = new Logger('MensajeriaSimulada');
  private readonly enviados: (MensajeSaliente & { idExterno: string })[] = [];

  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    this.exigirDisponible('WhatsApp');
    const idExterno = `wamid.${randomUUID().slice(0, 12)}`;
    this.enviados.push({ ...mensaje, idExterno });
    this.log.log(`Mensaje simulado a ${mensaje.destinatario}: ${mensaje.texto.slice(0, 60)}`);
    return Promise.resolve({ idExterno, estado: 'enviado' });
  }

  /** Lo enviado hasta ahora. Solo para pruebas y para la bandeja local. */
  historial(): readonly (MensajeSaliente & { idExterno: string })[] {
    return this.enviados;
  }
}

/**
 * Pasarela simulada (Mercado Pago, I5).
 *
 * Emite un enlace y deja el pago en `pendiente`. Que pase a `aprobado` no
 * confirma nada por sí solo: el CRM sigue exigiendo validación humana
 *.
 */
@Injectable()
export class PagosSimulados extends ConectorSimulado implements ProveedorPagos {
  readonly nombre = 'mercadopago-simulado';
  private readonly log = new Logger('PagosSimulados');
  private readonly pagos = new Map<string, EstadoPagoExterno>();
  /** Referencia del CRM → id del enlace simulado, para consultar por cualquiera de los dos. */
  private readonly porReferencia = new Map<string, string>();

  async crearEnlace(solicitud: SolicitudPago): Promise<EnlacePago> {
    this.exigirDisponible('Mercado Pago');
    const idExterno = `MP-${randomUUID().slice(0, 10)}`;
    this.pagos.set(idExterno, 'pendiente');
    this.porReferencia.set(solicitud.referencia, idExterno);
    this.log.log(`Enlace simulado ${idExterno} por ${solicitud.montoCop} COP`);
    return Promise.resolve({
      idExterno,
      url: `https://sandbox.local/pagar/${idExterno}`,
      expiraEn: new Date(Date.now() + 24 * 3_600_000).toISOString(),
    });
  }

  /** Acepta la referencia del CRM (como el puerto) o el id que devolvió `crearEnlace`. */
  async consultarEstado(referencia: string): Promise<EstadoPagoExterno> {
    this.exigirDisponible('Mercado Pago');
    const idExterno = this.porReferencia.get(referencia) ?? referencia;
    return Promise.resolve(this.pagos.get(idExterno) ?? 'pendiente');
  }

  /** Simula que el cliente pagó, para poder ensayar la cola de validación. */
  simularPago(idExterno: string, estado: EstadoPagoExterno = 'aprobado'): void {
    this.pagos.set(this.porReferencia.get(idExterno) ?? idExterno, estado);
  }
}
