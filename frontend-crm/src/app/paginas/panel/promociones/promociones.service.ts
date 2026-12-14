import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { ConfiguracionPromociones, EntradaPromocion, ListaPromociones, PromocionVista } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * `/api/promociones` (módulo «Promociones»). Ver pide `promociones:ver`; la configuración, crear, editar,
 * el interruptor y borrar, `promociones:administrar` (Gestión del negocio y Supervisión). Sin el permiso, 403.
 */
@Injectable({ providedIn: 'root' })
export class PromocionesService {
  private api = inject(ApiService);

  listar(): Observable<ListaPromociones> {
    return this.api.get<ListaPromociones>('promociones');
  }

  configuracion(): Observable<ConfiguracionPromociones> {
    return this.api.get<ConfiguracionPromociones>('promociones/configuracion');
  }

  crear(entrada: EntradaPromocion): Observable<PromocionVista> {
    return this.api.post<PromocionVista>('promociones', entrada);
  }

  editar(id: string, entrada: EntradaPromocion): Observable<PromocionVista> {
    return this.api.patch<PromocionVista>(`promociones/${id}`, entrada);
  }

  interruptor(id: string, habilitada: boolean): Observable<PromocionVista> {
    return this.api.put<PromocionVista>(`promociones/${id}/habilitada`, { habilitada });
  }

  /** la borra (la guardia pide `promociones:administrar`; queda en la auditoría). */
  borrar(id: string): Observable<{ id: string; borrada: true }> {
    return this.api.delete<{ id: string; borrada: true }>(`promociones/${id}`);
  }
}
