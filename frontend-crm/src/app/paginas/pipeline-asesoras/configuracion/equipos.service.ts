import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  AccesoPipelineVista,
  AccionEtapaVista,
  AccionPendienteVista,
  AsesorasChatwootVista,
  CandidatoEquipoVista,
  CrearAccionEtapaEntrada,
  CrearEquipoEntrada,
  EditarAccionEtapaEntrada,
  EditarEquipoEntrada,
  EquipoVista,
  EstadoAccionPendiente,
  EstadoAccionesPipelineVista,
  PipelineVista,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * Equipos, acceso por equipo y acciones de las etapas del pipeline (
 * CIERRE). Todo con `pipeline:administrar`: lo exige el backend en
 * cada ruta; el panel no decide qué ve cada asesora (lo decide el servidor).
 */
@Injectable({ providedIn: 'root' })
export class EquiposPipelineService {
  private api = inject(ApiService);

  /** Con `pipeline:administrar`, el backend devuelve todos (también los desactivados). */
  pipelines(): Observable<PipelineVista[]> {
    return this.api.get<PipelineVista[]>('pipeline-asesoras/pipelines');
  }

  equipos(): Observable<EquipoVista[]> {
    return this.api.get<EquipoVista[]>('pipeline-asesoras/equipos');
  }

  candidatos(): Observable<CandidatoEquipoVista[]> {
    return this.api.get<CandidatoEquipoVista[]>('pipeline-asesoras/equipos-candidatos');
  }

  crearEquipo(entrada: CrearEquipoEntrada): Observable<EquipoVista> {
    return this.api.post<EquipoVista>('pipeline-asesoras/equipos', entrada);
  }

  editarEquipo(equipoId: string, entrada: EditarEquipoEntrada): Observable<EquipoVista> {
    return this.api.patch<EquipoVista>(`pipeline-asesoras/equipos/${encodeURIComponent(equipoId)}`, entrada);
  }

  fijarMiembros(equipoId: string, usuarios: string[]): Observable<EquipoVista> {
    return this.api.put<EquipoVista>(`pipeline-asesoras/equipos/${encodeURIComponent(equipoId)}/miembros`, { usuarios });
  }

  acceso(): Observable<AccesoPipelineVista[]> {
    return this.api.get<AccesoPipelineVista[]>('pipeline-asesoras/acceso');
  }

  fijarAcceso(pipelineId: string, equipos: string[]): Observable<AccesoPipelineVista> {
    return this.api.put<AccesoPipelineVista>(`pipeline-asesoras/pipelines/${encodeURIComponent(pipelineId)}/equipos`, { equipos });
  }

  estadoAcciones(): Observable<EstadoAccionesPipelineVista> {
    return this.api.get<EstadoAccionesPipelineVista>('pipeline-asesoras/acciones/estado');
  }

  acciones(pipelineId: string): Observable<AccionEtapaVista[]> {
    return this.api.get<AccionEtapaVista[]>('pipeline-asesoras/acciones', { pipeline: pipelineId });
  }

  crearAccion(etapaId: string, entrada: CrearAccionEtapaEntrada): Observable<AccionEtapaVista> {
    return this.api.post<AccionEtapaVista>(`pipeline-asesoras/etapas/${encodeURIComponent(etapaId)}/acciones`, entrada);
  }

  editarAccion(accionId: string, entrada: EditarAccionEtapaEntrada): Observable<AccionEtapaVista> {
    return this.api.patch<AccionEtapaVista>(`pipeline-asesoras/acciones/${encodeURIComponent(accionId)}`, entrada);
  }

  borrarAccion(accionId: string): Observable<{ borrada: true }> {
    return this.api.delete<{ borrada: true }>(`pipeline-asesoras/acciones/${encodeURIComponent(accionId)}`);
  }

  /** usuarios del CRM, usuarios de Chatwoot y quién es quién. */
  asesorasChatwoot(): Observable<AsesorasChatwootVista> {
    return this.api.get<AsesorasChatwootVista>('pipeline-asesoras/asesoras-chatwoot');
  }

  /** `null` desvincula. */
  vincularAsesora(usuarioId: string, chatwootUserId: number | null): Observable<{ usuarioId: string; chatwootUserId: number | null }> {
    return this.api.put<{ usuarioId: string; chatwootUserId: number | null }>(
      `pipeline-asesoras/asesoras-chatwoot/${encodeURIComponent(usuarioId)}`,
      { chatwootUserId },
    );
  }

  registro(estado: EstadoAccionPendiente | null, limite = 50): Observable<AccionPendienteVista[]> {
    return this.api.get<AccionPendienteVista[]>('pipeline-asesoras/acciones/registro', { estado: estado ?? undefined, limite });
  }
}
