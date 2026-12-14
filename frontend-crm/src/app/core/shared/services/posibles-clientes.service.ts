import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  EstadoPosibleCliente,
  ListaPosiblesClientes,
  ResultadoDescartePosibleCliente,
  ResultadoPasoACliente,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/**
 * «Clientes › Posibles clientes»: quienes por lo escrito en Chatwoot parecen clientes. Nada se
 * convierte solo: una persona pulsa «Pasar a cliente» (la lógica única) o «Descartar».
 */
@Injectable({ providedIn: 'root' })
export class PosiblesClientesService {
  private api = inject(ApiService);

  listar(estado: EstadoPosibleCliente = 'propuesto'): Observable<ListaPosiblesClientes> {
    return this.api.get<ListaPosiblesClientes>('posibles-clientes', { estado });
  }

  pasar(id: string): Observable<ResultadoPasoACliente> {
    return this.api.post<ResultadoPasoACliente>(`posibles-clientes/${encodeURIComponent(id)}/pasar`, {});
  }

  descartar(id: string): Observable<ResultadoDescartePosibleCliente> {
    return this.api.post<ResultadoDescartePosibleCliente>(`posibles-clientes/${encodeURIComponent(id)}/descartar`, {});
  }
}
