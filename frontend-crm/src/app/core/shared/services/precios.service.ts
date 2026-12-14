import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  EstadoVigencia,
  HistorialPrecioVista,
  ListaPreciosServicio,
  NuevoValorEntrada,
  PrecioEdicion,
  PrecioEntrada,
  PrecioServicioVista,
  ResultadoImportacionPrecios,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/**
 * Precios por cantidad o zona de cada servicio (se editan en «Catálogo y
 * precios», botón «Precios»). Todo exige `servicio:administrar` en el
 * servidor. El agente solo
 * lee las reglas vigentes de los servicios con `precioDecible`
 * (`precios-decibles.ts` en el backend).
 */
@Injectable({ providedIn: 'root' })
export class PreciosService {
  private api = inject(ApiService);

  listar(filtros: { servicioId?: string; estado?: EstadoVigencia | 'todas' } = {}): Observable<ListaPreciosServicio> {
    return this.api.get<ListaPreciosServicio>('precios-servicio', filtros);
  }

  crear(entrada: PrecioEntrada): Observable<PrecioServicioVista> {
    return this.api.post<PrecioServicioVista>('precios-servicio', entrada);
  }

  editar(id: string, entrada: PrecioEdicion): Observable<PrecioServicioVista> {
    return this.api.patch<PrecioServicioVista>(`precios-servicio/${encodeURIComponent(id)}`, entrada);
  }

  nuevoValor(id: string, entrada: NuevoValorEntrada): Observable<{ cerrada: PrecioServicioVista; nueva: PrecioServicioVista }> {
    return this.api.post(`precios-servicio/${encodeURIComponent(id)}/nuevo-valor`, entrada);
  }

  historial(id: string): Observable<{ items: HistorialPrecioVista[] }> {
    return this.api.get<{ items: HistorialPrecioVista[] }>(`precios-servicio/${encodeURIComponent(id)}/historial`);
  }

  importar(csv: string, simular: boolean): Observable<ResultadoImportacionPrecios> {
    return this.api.post<ResultadoImportacionPrecios>('precios-servicio/importar', { csv, simular });
  }
}
