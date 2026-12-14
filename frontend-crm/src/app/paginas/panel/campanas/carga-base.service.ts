import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { CargaBaseVista, IniciarCargaBaseEntrada, OpcionesCargaBase, ResumenCargaBase } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * «Cargar base a Chatwoot»: `/api/carga-base/**`. Los permisos los exige el backend (`campana:leer` para ver;
 * `campana:administrar` para revisar, ponerla en marcha, pausarla, reanudarla y cancelarla); el panel solo esconde lo que no se puede.
 */
@Injectable({ providedIn: 'root' })
export class CargaBaseService {
  private api = inject(ApiService);

  opciones(): Observable<OpcionesCargaBase> {
    return this.api.get<OpcionesCargaBase>('carga-base/opciones');
  }

  /** Revisa la lista (el texto del CSV, o del Excel ya leído en el navegador) sin guardar nada. */
  revisar(contenido: string, bandeja: string): Observable<ResumenCargaBase> {
    return this.api.post<ResumenCargaBase>('carga-base/revisar', { contenido, bandeja });
  }

  iniciar(entrada: IniciarCargaBaseEntrada): Observable<CargaBaseVista> {
    return this.api.post<CargaBaseVista>('carga-base', entrada);
  }

  listar(): Observable<{ items: CargaBaseVista[] }> {
    return this.api.get<{ items: CargaBaseVista[] }>('carga-base');
  }

  accion(id: string, accion: 'pausar' | 'reanudar' | 'cancelar'): Observable<CargaBaseVista> {
    return this.api.post<CargaBaseVista>(`carga-base/${encodeURIComponent(id)}/${accion}`, {});
  }
}
