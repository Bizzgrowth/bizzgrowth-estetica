import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { EjecutadosDiaVista } from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

export type EstadoOrden = 'borrador' | 'emitida' | 'ejecutada' | 'anulada';

export interface ItemOrdenVista {
  id: string;
  servicioId: string;
  descripcion: string;
  cantidad: number;
  /** Ausente para quien no puede ver valores: no llega del servidor. */
  precioUnitarioCop?: number;
  subtotalCop?: number;
  ejecutado: boolean;
  ejecutadoEn: string | null;
}

export interface OrdenVista {
  id: string;
  numero: number;
  clienteId: string;
  profesionalId: string | null;
  estado: EstadoOrden;
  emitidaEn: string | null;
  notas: string | null;
  items: ItemOrdenVista[];
  totalCop?: number;
  ejecutadoCop?: number;
  /** Lo que falta por hacer (total menos lo ejecutado). */
  pendienteCop?: number;
  /** Pagos unidos a la orden y validados. */
  pagadoCop?: number;
  /** Pagos unidos a la orden que esperan validación. */
  porValidarCop?: number;
  /** Lo que falta por pagar (total menos lo pagado, nunca negativo). */
  saldoCop?: number;
  /** Lo pagado de más: a favor del cliente. */
  aFavorCop?: number;
  /** de una demostración (`es_demo`): se marca «Demostración». */
  esDemo?: boolean;
  creadoEn: string;
}

export interface CarteraVista {
  /** Por cliente: lo que falta por hacer y lo que falta por pagar en sus órdenes emitidas. */
  items: { clienteId: string; ordenes: number; pendienteCop: number; saldoCop: number }[];
  totalPendienteCop: number;
  totalSaldoCop: number;
}

/**
 * Órdenes de servicio (P2).
 *
 * Quien tiene Órdenes la usa entera, importes incluidos. El profesional no
 * tiene el módulo: no ve valores.
 */
@Injectable({ providedIn: 'root' })
export class OrdenesService {
  private api = inject(ApiService);

  listar(
    estado?: string,
    limite?: number,
    cursor?: string,
  ): Observable<{ items: OrdenVista[]; siguienteCursor: string | null }> {
    return this.api.get<{ items: OrdenVista[]; siguienteCursor: string | null }>('ordenes', {
      estado,
      limite,
      cursor,
    });
  }

  obtener(id: string): Observable<OrdenVista> {
    return this.api.get<OrdenVista>(`ordenes/${id}`);
  }

  /** Borra una orden en borrador (la API rechaza una emitida). */
  borrar(id: string): Observable<{ borrada: true }> {
    return this.api.delete<{ borrada: true }>(`ordenes/${id}`);
  }

  crear(datos: {
    clienteId: string;
    profesionalId?: string | null;
    notas?: string | null;
    items: { servicioId: string; cantidad: number }[];
  }): Observable<OrdenVista> {
    return this.api.post<OrdenVista>('ordenes', datos);
  }

  /** Congela los precios del catálogo en la orden. */
  emitir(id: string): Observable<OrdenVista> {
    return this.api.post<OrdenVista>(`ordenes/${id}/emitir`);
  }

  marcarEjecutado(ordenId: string, itemId: string): Observable<OrdenVista> {
    return this.api.post<OrdenVista>(`ordenes/${ordenId}/items/${itemId}/ejecutar`);
  }

  desmarcar(ordenId: string, itemId: string): Observable<OrdenVista> {
    return this.api.post<OrdenVista>(`ordenes/${ordenId}/items/${itemId}/desmarcar`);
  }

  /** Cartera por valor pendiente: a quién hay que llamar primero. */
  cartera(): Observable<CarteraVista> {
    return this.api.get<CarteraVista>('ordenes/cartera');
  }

  /**
   * Ítems ejecutados de un día con responsable y valor aplicado, para que
   * gerencia lo cruce con lo pagado.
   */
  ejecutados(dia: string): Observable<EjecutadosDiaVista> {
    return this.api.get<EjecutadosDiaVista>('ordenes/ejecutados', { dia });
  }

  /**
   * El mismo listado en CSV; el servidor deja la descarga en auditoría. `;`
   * es el separador que suele esperar Excel en español [VERIFICAR].
   */
  exportarEjecutados(dia: string, separador: ',' | ';' = ','): Observable<{ nombre: string; csv: string }> {
    return this.api.get<{ nombre: string; csv: string }>('ordenes/ejecutados/csv', { dia, separador });
  }
}
