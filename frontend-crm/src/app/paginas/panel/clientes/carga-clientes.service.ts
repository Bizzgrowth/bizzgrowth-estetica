import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { CargaClientesVista, IniciarCargaClientesEntrada, ResumenCargaClientes } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * «Cargar clientes»: `/api/carga-clientes/**`. Todo con el nivel de administración de Clientes
 * (`cliente:eliminar`); el backend lo exige y el panel solo esconde el botón.
 */
@Injectable({ providedIn: 'root' })
export class CargaClientesService {
  private api = inject(ApiService);

  /** Revisa el archivo (el texto del CSV, o del Excel ya leído en el navegador) sin guardar nada. */
  revisar(contenido: string): Observable<ResumenCargaClientes> {
    return this.api.post<ResumenCargaClientes>('carga-clientes/revisar', { contenido });
  }

  iniciar(entrada: IniciarCargaClientesEntrada): Observable<CargaClientesVista> {
    return this.api.post<CargaClientesVista>('carga-clientes', entrada);
  }

  listar(): Observable<CargaClientesVista[]> {
    return this.api.get<CargaClientesVista[]>('carga-clientes');
  }

  detalle(id: string): Observable<CargaClientesVista> {
    return this.api.get<CargaClientesVista>(`carga-clientes/${encodeURIComponent(id)}`);
  }

  cancelar(id: string): Observable<CargaClientesVista> {
    return this.api.post<CargaClientesVista>(`carga-clientes/${encodeURIComponent(id)}/cancelar`, {});
  }
}
