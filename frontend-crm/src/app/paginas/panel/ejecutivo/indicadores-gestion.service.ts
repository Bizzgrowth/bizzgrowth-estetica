import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { AjustesIndicadores, AjustesIndicadoresVista, IndicadoresGestionVista, PeriodoIndicadores } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/** `GET /api/ejecutivo/indicadores-gestion` y `GET|PUT …/ajustes` (`panel:ejecutivo`, como la página). */
@Injectable({ providedIn: 'root' })
export class IndicadoresGestionService {
  private api = inject(ApiService);

  leer(dias: PeriodoIndicadores): Observable<IndicadoresGestionVista> {
    return this.api.get<IndicadoresGestionVista>('ejecutivo/indicadores-gestion', { dias: String(dias) });
  }

  ajustes(): Observable<AjustesIndicadoresVista> {
    return this.api.get<AjustesIndicadoresVista>('ejecutivo/indicadores-gestion/ajustes');
  }

  guardarAjustes(cambio: AjustesIndicadores): Observable<AjustesIndicadoresVista> {
    return this.api.put<AjustesIndicadoresVista>('ejecutivo/indicadores-gestion/ajustes', cambio);
  }
}
