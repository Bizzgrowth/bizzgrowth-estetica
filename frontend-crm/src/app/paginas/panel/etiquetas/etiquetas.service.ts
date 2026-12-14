import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { EdicionEtiqueta, EntradaEtiqueta, EtiquetaEliminada, EtiquetaVista, ListaEtiquetas, UsosEtiqueta } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * `/api/etiquetas`: el catálogo de etiquetas de Chatwoot. Todas las rutas piden
 * `etiqueta:administrar`; sin él, 403. Eliminar manda el nombre exacto en `confirmar`: sin él, el servidor responde
 * 409 con los usos y no borra nada.
 */
@Injectable({ providedIn: 'root' })
export class EtiquetasService {
  private api = inject(ApiService);

  listar(): Observable<ListaEtiquetas> {
    return this.api.get<ListaEtiquetas>('etiquetas');
  }

  crear(entrada: EntradaEtiqueta): Observable<EtiquetaVista> {
    return this.api.post<EtiquetaVista>('etiquetas', entrada);
  }

  /** qué significa (descripción) y el color; el nombre no cambia. */
  actualizar(id: number, edicion: EdicionEtiqueta): Observable<EtiquetaVista> {
    return this.api.patch<EtiquetaVista>(`etiquetas/${id}`, edicion);
  }

  usos(id: number): Observable<UsosEtiqueta> {
    return this.api.get<UsosEtiqueta>(`etiquetas/${id}/usos`);
  }

  eliminar(id: number, confirmar: string): Observable<EtiquetaEliminada> {
    return this.api.delete<EtiquetaEliminada>(`etiquetas/${id}?confirmar=${encodeURIComponent(confirmar)}`);
  }
}
