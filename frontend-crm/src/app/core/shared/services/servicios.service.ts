import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { FichaAgenteEntrada, FichaAgenteVista, FilaMatrizRouting, Lista, ServicioVista } from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

export interface ServicioFormulario {
  /** El panel no lo envía: el backend lo genera al crear y lo conserva al editar. */
  codigo?: string;
  nombre: string;
  categoria: string;
  descripcionPublica: string;
  precioReferenciaCop: number;
  requiereAsesoria: boolean;
  activo: boolean;
}

/**
 * Catálogo de servicios, un solo módulo «Servicios».
 * `GET /servicios` nunca trae precios; `GET /servicios/catalogo` sí, y
 * solo para quien administra el módulo (recepción no los ve). El backend rechaza descripciones públicas
 * con precios embebidos: el precio no sale por ningún canal automático salvo el
 * costo de la asesoría.
 */
@Injectable({ providedIn: 'root' })
export class ServiciosService {
  private api = inject(ApiService);

  listar(): Observable<Lista<ServicioVista>> {
    return this.api.get<Lista<ServicioVista>>('servicios');
  }

  /** El catálogo con sus precios, para quien administra «Servicios». */
  catalogo(): Observable<Lista<ServicioVista>> {
    return this.api.get<Lista<ServicioVista>>('servicios/catalogo');
  }

  crear(servicio: ServicioFormulario): Observable<ServicioVista> {
    return this.api.post<ServicioVista>('servicios', servicio);
  }

  actualizar(id: string, servicio: ServicioFormulario): Observable<ServicioVista> {
    return this.api.patch<ServicioVista>(`servicios/${id}`, servicio);
  }

  /** «Servicio de alto valor»: el interruptor del criterio «ticket» del scoring. Solo quien administra. */
  marcarAltoValor(id: string, altoValor: boolean): Observable<ServicioVista> {
    return this.api.patch<ServicioVista>(`servicios/${id}/alto-valor`, { altoValor });
  }

  /** Renombrar una categoría o unirla con otra: pasa a todos sus servicios. */
  renombrarCategoria(de: string, a: string): Observable<{ cambiados: number; categoria: string }> {
    return this.api.post<{ cambiados: number; categoria: string }>('servicios/categorias/renombrar', { de, a });
  }

  eliminar(id: string): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`servicios/${id}`);
  }

  /** Lo que el agente de IA sabe de este servicio (CATALOGO-AGENTE). */
  verFicha(id: string): Observable<FichaAgenteVista> {
    return this.api.get<FichaAgenteVista>(`catalogo-agente/servicios/${id}/ficha`);
  }

  /** Guardar la ficha (también `precioDecible`) es de quien administra «Servicios». */
  guardarFicha(id: string, ficha: FichaAgenteEntrada): Observable<FichaAgenteVista> {
    return this.api.put<FichaAgenteVista>(`catalogo-agente/servicios/${id}/ficha`, ficha);
  }

  /** Quién atiende el servicio, en su orden (se cambia con `RoutingService.asignar`). */
  profesionales(id: string): Observable<FilaMatrizRouting> {
    return this.api.get<FilaMatrizRouting>(`servicios/${id}/profesionales`);
  }
}
