import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  AccionEtiquetaPendienteVista,
  CrearReglaEtiquetaEntrada,
  EditarReglaEtiquetaEntrada,
  EstadoAccionPendiente,
  EstadoAccionesEtiquetaVista,
  ReglaEtiquetaVista,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * Reglas «al añadirse la etiqueta X en Chatwoot…». Todo con
 * `pipeline:administrar`: lo exige el backend en cada ruta. El receptor del
 * webhook de Chatwoot no se llama desde aquí: lo llama Chatwoot, firmado.
 */
@Injectable({ providedIn: 'root' })
export class AccionesEtiquetaService {
  private api = inject(ApiService);

  estado(): Observable<EstadoAccionesEtiquetaVista> {
    return this.api.get<EstadoAccionesEtiquetaVista>('pipeline-asesoras/etiquetas/estado');
  }

  reglas(): Observable<ReglaEtiquetaVista[]> {
    return this.api.get<ReglaEtiquetaVista[]>('pipeline-asesoras/etiquetas/reglas');
  }

  crearRegla(entrada: CrearReglaEtiquetaEntrada): Observable<ReglaEtiquetaVista> {
    return this.api.post<ReglaEtiquetaVista>('pipeline-asesoras/etiquetas/reglas', entrada);
  }

  editarRegla(reglaId: string, entrada: EditarReglaEtiquetaEntrada): Observable<ReglaEtiquetaVista> {
    return this.api.patch<ReglaEtiquetaVista>(`pipeline-asesoras/etiquetas/reglas/${encodeURIComponent(reglaId)}`, entrada);
  }

  borrarRegla(reglaId: string): Observable<{ borrada: true }> {
    return this.api.delete<{ borrada: true }>(`pipeline-asesoras/etiquetas/reglas/${encodeURIComponent(reglaId)}`);
  }

  registro(estado: EstadoAccionPendiente | null, limite = 50): Observable<AccionEtiquetaPendienteVista[]> {
    return this.api.get<AccionEtiquetaPendienteVista[]>('pipeline-asesoras/etiquetas/registro', { estado: estado ?? undefined, limite });
  }
}
