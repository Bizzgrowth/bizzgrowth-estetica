import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  ArqueoResumen,
  ArqueoVista,
  BodegaVista,
  EntradaAjuste,
  EntradaBodega,
  EntradaConteo,
  EntradaMovimiento,
  EntradaProducto,
  EstadoLote,
  ExistenciaVista,
  MovimientoVista,
  ProductoVista,
  ResumenInventario,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/** Un lote de un producto con sus unidades en todas las bodegas. */
export interface LoteProducto {
  id: string;
  lote: string;
  vence: string | null;
  cantidad: number;
  estado: EstadoLote;
}

/**
 * `/api/inventario` (módulo «Inventario»). Todo pide `inventario:gestionar`; ajustar a mano y aprobar un arqueo,
 * `inventario:aprobar-ajustes`. Sin el permiso, 403.
 */
@Injectable({ providedIn: 'root' })
export class InventarioService {
  private api = inject(ApiService);

  resumen(): Observable<ResumenInventario> {
    return this.api.get<ResumenInventario>('inventario/resumen');
  }

  guardarDiasAviso(diasAvisoVencimiento: number): Observable<{ diasAvisoVencimiento: number }> {
    return this.api.put('inventario/configuracion', { diasAvisoVencimiento });
  }

  productos(filtros: { buscar?: string; tipo?: string; inactivos?: boolean } = {}): Observable<ProductoVista[]> {
    return this.api.get<ProductoVista[]>('inventario/productos', { buscar: filtros.buscar || undefined, tipo: filtros.tipo || undefined, inactivos: filtros.inactivos ? 'si' : undefined });
  }

  /** El producto del código que mandó el lector (error 404 si no existe). */
  porCodigo(codigo: string): Observable<ProductoVista> {
    return this.api.get<ProductoVista>(`inventario/productos/codigo/${encodeURIComponent(codigo)}`, undefined, { sinVelo: true });
  }

  lotes(productoId: string): Observable<LoteProducto[]> {
    return this.api.get<LoteProducto[]>(`inventario/productos/${productoId}/lotes`, undefined, { sinVelo: true });
  }

  crearProducto(entrada: EntradaProducto): Observable<ProductoVista> {
    return this.api.post<ProductoVista>('inventario/productos', entrada);
  }

  editarProducto(id: string, entrada: EntradaProducto): Observable<ProductoVista> {
    return this.api.patch<ProductoVista>(`inventario/productos/${id}`, entrada);
  }

  bodegas(): Observable<BodegaVista[]> {
    return this.api.get<BodegaVista[]>('inventario/bodegas');
  }

  crearBodega(entrada: EntradaBodega): Observable<BodegaVista> {
    return this.api.post<BodegaVista>('inventario/bodegas', entrada);
  }

  editarBodega(id: string, entrada: EntradaBodega): Observable<BodegaVista> {
    return this.api.patch<BodegaVista>(`inventario/bodegas/${id}`, entrada);
  }

  existencias(filtros: { bodegaId?: string; productoId?: string } = {}): Observable<ExistenciaVista[]> {
    return this.api.get<ExistenciaVista[]>('inventario/existencias', { bodegaId: filtros.bodegaId || undefined, productoId: filtros.productoId || undefined });
  }

  movimientos(filtros: { bodegaId?: string; productoId?: string; tipo?: string } = {}): Observable<MovimientoVista[]> {
    return this.api.get<MovimientoVista[]>('inventario/movimientos', { bodegaId: filtros.bodegaId || undefined, productoId: filtros.productoId || undefined, tipo: filtros.tipo || undefined });
  }

  registrar(entrada: EntradaMovimiento): Observable<MovimientoVista> {
    return this.api.post<MovimientoVista>('inventario/movimientos', entrada);
  }

  ajustar(entrada: EntradaAjuste): Observable<MovimientoVista> {
    return this.api.post<MovimientoVista>('inventario/ajustes', entrada);
  }

  arqueos(): Observable<ArqueoResumen[]> {
    return this.api.get<ArqueoResumen[]>('inventario/arqueos');
  }

  abrirArqueo(bodegaId: string): Observable<ArqueoVista> {
    return this.api.post<ArqueoVista>('inventario/arqueos', { bodegaId });
  }

  arqueo(id: string): Observable<ArqueoVista> {
    return this.api.get<ArqueoVista>(`inventario/arqueos/${id}`);
  }

  contar(id: string, conteo: EntradaConteo): Observable<ArqueoVista> {
    return this.api.put<ArqueoVista>(`inventario/arqueos/${id}/conteo`, conteo, { sinVelo: true });
  }

  aprobarArqueo(id: string): Observable<ArqueoVista> {
    return this.api.post<ArqueoVista>(`inventario/arqueos/${id}/aprobar`);
  }

  descartarArqueo(id: string): Observable<ArqueoVista> {
    return this.api.post<ArqueoVista>(`inventario/arqueos/${id}/descartar`);
  }
}
