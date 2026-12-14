import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  buscarPorReferencia,
  crearPreferencia,
  estadoDeLaReferencia,
  mensajeMercadoPago,
  obtenerPago,
  probarMercadoPago,
  type PagoMercadoPago,
} from '../../integraciones/mercadopago/cliente';
import { PagosSimulados } from '../../integraciones/mocks';
import type { EnlacePago, EstadoPagoExterno, ProveedorPagos, SolicitudPago } from '../../integraciones/puertos';
import type { EstadoIntegracion } from '../supervision/sondas-integraciones';
import { AlmacenConectores, type FilaConector } from '../conectores-servicios/almacen-conectores';
import { claveAvisosCifrada, estadoMercadoPago, OPCIONES_MERCADO_PAGO, type OpcionesConectorMercadoPago } from './conector-mercadopago';

/** Cuánto vive un enlace de pago real (el simulado, lo mismo). */
export const VIGENCIA_ENLACE_MS = 24 * 3_600_000;

/** Cómo está la pasarela en este momento, según la fila de «Conexiones». */
export type ModoPasarela =
  | { modo: 'simulado'; fila: FilaConector | null }
  | { modo: 'incompleto'; fila: FilaConector; faltan: string[] }
  | { modo: 'real'; fila: FilaConector; token: string; claveAvisos: string };

/** Lo que el semáforo de integraciones enseña de Mercado Pago. */
export interface EstadoSemaforoPasarela {
  estado: EstadoIntegracion;
  detalle: string;
  ms: number | null;
  aviso?: string | null;
}

/**
 * La pasarela de pagos del CRM (puerto `ProveedorPagos`), conmutable desde «Conexiones»:
 *
 * - **Apagada o sin datos**: delega en `PagosSimulados`, como siempre (enlaces de prueba; no se cobra nada).
 * - **Encendida pero incompleta** (falta un dato o una prueba buena): no inventa enlaces. `crearEnlace` falla y
 *   `CasosPagos` registra el cobro sin enlace (se cobra por transferencia, como hoy).
 * - **Conectada**: crea la preferencia real en Mercado Pago y consulta el estado por la referencia del CRM.
 *
 * Que Mercado Pago diga «aprobado» no confirma nada: el aviso solo lleva el pago a la cola de validación (ver
 * `ReceptorAvisosMercadoPago`). Se lee la fila en cada llamada: encender o apagar en el panel vale al instante.
 */
@Injectable()
export class PagosMercadoPago implements ProveedorPagos {
  readonly nombre = 'mercadopago';
  private readonly registro = new Logger('MercadoPago');

  constructor(
    @Inject(AlmacenConectores) private readonly almacen: Pick<AlmacenConectores, 'leer' | 'secreto' | 'descifrarAparte' | 'anotarUso'>,
    @Inject(PagosSimulados) private readonly simulada: PagosSimulados,
    @Inject(OPCIONES_MERCADO_PAGO) private readonly opciones: OpcionesConectorMercadoPago,
  ) {}

  async modo(): Promise<ModoPasarela> {
    const fila = await this.almacen.leer('mercadopago');
    const { estado, faltan } = estadoMercadoPago(fila);
    if (!fila || estado === 'pendiente' || estado === 'apagado') return { modo: 'simulado', fila };
    const token = this.almacen.secreto(fila);
    const claveAvisos = this.almacen.descifrarAparte(claveAvisosCifrada(fila));
    if (estado !== 'conectado' || !token || !claveAvisos) {
      return { modo: 'incompleto', fila, faltan: faltan.length ? faltan : ['Volver a guardar los datos (no se pudieron leer)'] };
    }
    return { modo: 'real', fila, token, claveAvisos };
  }

  async disponible(): Promise<boolean> {
    const m = await this.modo();
    if (m.modo === 'simulado') return this.simulada.disponible();
    return m.modo === 'real';
  }

  async crearEnlace(solicitud: SolicitudPago): Promise<EnlacePago> {
    const m = await this.modo();
    if (m.modo === 'simulado') return this.simulada.crearEnlace(solicitud);
    if (m.modo === 'incompleto') throw new Error(`Mercado Pago está encendido, pero falta: ${m.faltan.join(', ').toLowerCase()}.`);
    const expira = new Date(Date.now() + VIGENCIA_ENLACE_MS);
    try {
      const preferencia = await crearPreferencia(
        m.token,
        { referencia: solicitud.referencia, titulo: solicitud.descripcion, montoCop: solicitud.montoCop, expiraEn: expira },
        this.opciones.http ?? {},
      );
      await this.anotarUso(true, 'El último enlace de pago se creó bien.');
      return { idExterno: preferencia.id, url: preferencia.url, expiraEn: expira.toISOString() };
    } catch (error) {
      await this.anotarUso(false, `No se pudo crear un enlace de pago: ${mensajeMercadoPago(error)}`);
      throw error;
    }
  }

  /**
   * El estado del cobro con esa referencia (el id del pago en el CRM). Simulada, lo que diga el simulador (que acepta
   * también el id que devolvió `crearEnlace`). Real, el mejor estado de los pagos de esa referencia.
   */
  async consultarEstado(referencia: string): Promise<EstadoPagoExterno> {
    const m = await this.modo();
    if (m.modo === 'simulado') return this.simulada.consultarEstado(referencia);
    if (m.modo === 'incompleto') throw new Error('Mercado Pago está encendido, pero no está listo para consultar.');
    return estadoDeLaReferencia(await buscarPorReferencia(m.token, referencia, 90, this.opciones.http ?? {}));
  }

  /** Un pago de Mercado Pago por su número. Solo con la pasarela conectada (lo usa el receptor de avisos). */
  async consultarPago(token: string, id: string): Promise<PagoMercadoPago> {
    return obtenerPago(token, id, this.opciones.http ?? {});
  }

  /** Anota el último uso real en la fila (la ve el negocio). Un fallo al anotar no rompe el cobro. */
  async anotarUso(ok: boolean, detalle: string): Promise<void> {
    try {
      await this.almacen.anotarUso('mercadopago', ok, detalle);
    } catch (error) {
      this.registro.warn(`No se pudo anotar el uso de Mercado Pago: ${(error as Error).message}`);
    }
  }

  /**
   * Para el semáforo de integraciones: sin conectar o apagada no se llama a nada; conectada, una búsqueda de un día
   * por una referencia que no existe (solo lee), con el tiempo máximo de las sondas.
   */
  async estadoSemaforo(tiempoMs: number): Promise<EstadoSemaforoPasarela> {
    const m = await this.modo();
    if (m.modo === 'simulado') {
      return m.fila && estadoMercadoPago(m.fila).estado === 'apagado'
        ? { estado: 'apagado', detalle: 'Apagada en «Conexiones»: los enlaces de pago son de prueba y no cobran nada de verdad.', ms: null }
        : { estado: 'simulado', detalle: 'Sin conectar: los enlaces de pago son de prueba y no cobran nada de verdad.', ms: null };
    }
    if (m.modo === 'incompleto') {
      return { estado: 'sin_configurar', detalle: `Encendida, pero falta: ${m.faltan.join(', ').toLowerCase()}. Los cobros nuevos quedan sin enlace.`, ms: null };
    }
    const inicio = Date.now();
    const r = await probarMercadoPago(m.token, { ...(this.opciones.http ?? {}), tiempoMs });
    const ms = Date.now() - inicio;
    const aviso = m.fila.usoOk === false && m.fila.usoDetalle ? m.fila.usoDetalle : null;
    return r.ok
      ? { estado: 'ok', detalle: 'Conectada: los enlaces de pago son reales. Un pago aprobado espera la revisión de una persona.', ms, aviso }
      : { estado: 'error', detalle: r.mensaje, ms, aviso };
  }
}
