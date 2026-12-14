import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  DisparadorVista,
  EditarDisparadorEntrada,
  EjecucionDisparadorVista,
  EntradaDisparador,
  EstadoAccionPendiente,
  EstadoDisparadoresVista,
  OpcionesDisparadoresVista,
  ProbarDisparadorEntrada,
  ProbarDisparadorResultado,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/** Disparadores por mensaje o por condición. Todo con `pipeline:administrar`: lo exige el backend en cada ruta. */
@Injectable({ providedIn: 'root' })
export class DisparadoresService {
  private api = inject(ApiService);

  estado(): Observable<EstadoDisparadoresVista> {
    return this.api.get<EstadoDisparadoresVista>('pipeline-asesoras/disparadores/estado');
  }

  opciones(): Observable<OpcionesDisparadoresVista> {
    return this.api.get<OpcionesDisparadoresVista>('pipeline-asesoras/disparadores/opciones');
  }

  listar(): Observable<DisparadorVista[]> {
    return this.api.get<DisparadorVista[]>('pipeline-asesoras/disparadores');
  }

  crear(entrada: EntradaDisparador): Observable<DisparadorVista> {
    return this.api.post<DisparadorVista>('pipeline-asesoras/disparadores', entrada);
  }

  editar(id: string, entrada: EditarDisparadorEntrada): Observable<DisparadorVista> {
    return this.api.patch<DisparadorVista>(`pipeline-asesoras/disparadores/${encodeURIComponent(id)}`, entrada);
  }

  /** La regla completa (el editor de reglas). Lo pendiente con la regla anterior se cancela. */
  reemplazar(id: string, entrada: EntradaDisparador): Observable<DisparadorVista> {
    return this.api.put<DisparadorVista>(`pipeline-asesoras/disparadores/${encodeURIComponent(id)}`, entrada);
  }

  borrar(id: string): Observable<{ borrado: true }> {
    return this.api.delete<{ borrado: true }>(`pipeline-asesoras/disparadores/${encodeURIComponent(id)}`);
  }

  probar(entrada: ProbarDisparadorEntrada): Observable<ProbarDisparadorResultado> {
    return this.api.post<ProbarDisparadorResultado>('pipeline-asesoras/disparadores/probar', entrada);
  }

  registro(estado: EstadoAccionPendiente | null, limite = 50): Observable<EjecucionDisparadorVista[]> {
    return this.api.get<EjecucionDisparadorVista[]>('pipeline-asesoras/disparadores/registro', { estado: estado ?? undefined, limite });
  }
}
