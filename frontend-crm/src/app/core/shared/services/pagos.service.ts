import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { OrdenConSaldo, ReservaEsperandoAbono, ResumenPagos } from '@bizzgrowth-crm/contratos';
import { environment } from '../../../../environments/environment';
import { ApiService } from './api.service';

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
  /** La orden a la que se abona (null: sin orden) y su número. */
  ordenId: string | null;
  ordenNumero: number | null;
  /** La reserva de la IA que abona: al validar el pago, queda confirmada. */
  reservaIaId?: string | null;
  concepto: string;
  montoCop: number;
  estado: EstadoPago;
  enlacePago: string | null;
  validadoPor: string | null;
  validadoEn: string | null;
  motivoRechazo: string | null;
  comprobantes: number;
  /** de una demostración (`es_demo`): se marca «Demostración». */
  esDemo?: boolean;
  creadoEn: string;
}

/** Un comprobante del pago, sin el archivo. `disponible`: el archivo está guardado en el CRM y se puede abrir. */
export interface ComprobantePago {
  id: string;
  nombreArchivo: string;
  tipoMime: string;
  tamanoBytes: number | null;
  disponible: boolean;
  deMercadoPago: boolean;
  subidoPor: string | null;
  subidoEn: string;
}

export interface ListaPagos {
  items: PagoVista[];
  siguienteCursor: string | null;
}

/**
 * Pagos y anticipos (P2).
 *
 * Validar es una acción aparte y con permiso propio porque es el acto humano
 * que reserva el cupo: el panel no puede ofrecer ningún
 * atajo que la salte.
 */
@Injectable({ providedIn: 'root' })
export class PagosService {
  private api = inject(ApiService);
  private http = inject(HttpClient);

  listar(estado?: string, limite?: number, cursor?: string): Observable<ListaPagos> {
    return this.api.get<ListaPagos>('pagos', { estado, limite, cursor });
  }

  /** Las cifras de arriba: por validar, esperando pago, cobrado hoy y este mes. */
  resumen(): Observable<ResumenPagos> {
    return this.api.get<ResumenPagos>('pagos/resumen');
  }

  /** Las órdenes emitidas del cliente con su saldo, para abonar el cobro a una. */
  ordenesDeCliente(clienteId: string): Observable<OrdenConSaldo[]> {
    return this.api.get<OrdenConSaldo[]>(`pagos/ordenes-de-cliente/${encodeURIComponent(clienteId)}`, undefined, { sinVelo: true });
  }

  /** Las reservas de la IA del cliente que esperan su abono: al validar el pago unido, la reserva queda confirmada. */
  reservasEsperandoAbono(clienteId: string): Observable<ReservaEsperandoAbono[]> {
    return this.api.get<ReservaEsperandoAbono[]>(`pagos/reservas-de-cliente/${encodeURIComponent(clienteId)}`, undefined, { sinVelo: true });
  }

  /** Une el pago a una orden de la misma cliente, o lo desune con `null`. */
  unirOrden(id: string, ordenId: string | null): Observable<PagoVista> {
    return this.api.put<PagoVista>(`pagos/${id}/orden`, { ordenId });
  }

  obtener(id: string): Observable<PagoVista> {
    return this.api.get<PagoVista>(`pagos/${id}`);
  }

  crear(datos: {
    clienteId: string;
    concepto: string;
    montoCop: number;
    citaId?: string | null;
    ordenId?: string | null;
    reservaIaId?: string | null;
  }): Observable<PagoVista> {
    return this.api.post<PagoVista>('pagos', datos);
  }

  /** Sube el comprobante y manda el pago a la cola de validación. */
  registrarComprobante(
    id: string,
    datos: { nombreArchivo: string; tipoMime: string; contenidoBase64: string },
  ): Observable<PagoVista & { aviso?: string | null }> {
    return this.api.post<PagoVista & { aviso?: string | null }>(`pagos/${id}/comprobante`, datos);
  }

  /** Los comprobantes del pago, del más reciente al más antiguo (sin el archivo). */
  comprobantes(id: string): Observable<ComprobantePago[]> {
    return this.api.get<ComprobantePago[]>(`pagos/${id}/comprobantes`, undefined, { sinVelo: true });
  }

  /** El archivo del comprobante como `Blob`, con la sesión del CRM. Cada apertura queda en la auditoría. */
  archivoComprobante(id: string, comprobanteId: string): Observable<Blob> {
    return this.http.get(`${environment.apiUrl}pagos/${encodeURIComponent(id)}/comprobantes/${encodeURIComponent(comprobanteId)}/archivo`, {
      responseType: 'blob',
    });
  }

  /** Único camino a validado: queda registrado quién lo aprobó. */
  validar(id: string, aceptarExcedente = false): Observable<PagoVista> {
    return this.api.post<PagoVista>(`pagos/${id}/validar`, aceptarExcedente ? { aceptarExcedente } : undefined);
  }

  rechazar(id: string, motivo: string): Observable<PagoVista> {
    return this.api.post<PagoVista>(`pagos/${id}/rechazar`, { motivo });
  }
}
