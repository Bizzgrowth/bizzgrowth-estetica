import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  CrearEtapaEntrada,
  CrearPipelineEntrada,
  EditarEtapaEntrada,
  EditarPipelineEntrada,
  EliminacionPipelineVista,
  MoverPersonaEntrada,
  PaginaColumnaTablero,
  PipelineEliminadoVista,
  PipelineVista,
  ResultadoMovimiento,
  TableroPipeline,
  UbicacionPersonaPipelineVista,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../core/shared/services/api.service';

/**
 * `/api/pipeline-asesoras` desde el panel. Los permisos
 * los exige el backend en cada ruta; el panel solo esconde lo que no se puede.
 */
@Injectable({ providedIn: 'root' })
export class PipelineAsesorasService {
  private api = inject(ApiService);

  listar(): Observable<PipelineVista[]> {
    return this.api.get<PipelineVista[]>('pipeline-asesoras/pipelines');
  }

  /** `linea`: solo quien escribió por esa línea de WhatsApp (el filtro lo hace el servidor). */
  tablero(pipelineId: string, limite?: number, linea?: string): Observable<TableroPipeline> {
    return this.api.get<TableroPipeline>(`pipeline-asesoras/pipelines/${encodeURIComponent(pipelineId)}/tablero`, { limite, ...(linea ? { linea } : {}) });
  }

  /** «Ver más» de una columna: las personas de la etapa desde la n.º `desde`. */
  columna(pipelineId: string, etapaId: string, desde: number, limite: number, linea?: string): Observable<PaginaColumnaTablero> {
    return this.api.get<PaginaColumnaTablero>(
      `pipeline-asesoras/pipelines/${encodeURIComponent(pipelineId)}/etapas/${encodeURIComponent(etapaId)}/personas`,
      { desde, limite, ...(linea ? { linea } : {}) },
    );
  }

  /** desde la ficha, dónde está la persona y a qué pipelines se la puede llevar. */
  ubicacion(tipo: 'lead' | 'cliente', id: string): Observable<UbicacionPersonaPipelineVista> {
    return this.api.get<UbicacionPersonaPipelineVista>('pipeline-asesoras/persona', { tipo, id });
  }

  mover(pipelineId: string, entrada: MoverPersonaEntrada): Observable<ResultadoMovimiento> {
    return this.api.post<ResultadoMovimiento>(`pipeline-asesoras/pipelines/${encodeURIComponent(pipelineId)}/mover`, entrada);
  }

  /**
   * Con `entrada.etapas`, el pipeline y sus etapas se crean en una sola
   * transacción, en ese orden (el modal de crear). Si una etapa falla, no se
   * crea nada y el 422 dice cuál (`campo: etapas[i].nombre`). Sin `etapas`,
   * nace vacío, como siempre.
   */
  crearPipeline(entrada: CrearPipelineEntrada): Observable<PipelineVista> {
    return this.api.post<PipelineVista>('pipeline-asesoras/pipelines', entrada);
  }

  editarPipeline(pipelineId: string, entrada: EditarPipelineEntrada): Observable<PipelineVista> {
    return this.api.patch<PipelineVista>(`pipeline-asesoras/pipelines/${encodeURIComponent(pipelineId)}`, entrada);
  }

  /** lo que pasaría al eliminarlo (etapas, personas, si algo lo impide y a qué pipelines pasan sus personas). */
  eliminacion(pipelineId: string): Observable<EliminacionPipelineVista> {
    return this.api.get<EliminacionPipelineVista>(`pipeline-asesoras/pipelines/${encodeURIComponent(pipelineId)}/eliminacion`);
  }

  /** `confirmacion` es el nombre escrito; `destino`, la etapa de otro pipeline (obligatoria si tiene personas). */
  eliminarPipeline(pipelineId: string, confirmacion: string, destino: string | null): Observable<PipelineEliminadoVista> {
    const consulta = `?confirmacion=${encodeURIComponent(confirmacion)}${destino ? `&destino=${encodeURIComponent(destino)}` : ''}`;
    return this.api.delete<PipelineEliminadoVista>(`pipeline-asesoras/pipelines/${encodeURIComponent(pipelineId)}${consulta}`);
  }

  crearEtapa(pipelineId: string, entrada: CrearEtapaEntrada): Observable<PipelineVista> {
    return this.api.post<PipelineVista>(`pipeline-asesoras/pipelines/${encodeURIComponent(pipelineId)}/etapas`, entrada);
  }

  editarEtapa(etapaId: string, entrada: EditarEtapaEntrada): Observable<PipelineVista> {
    return this.api.patch<PipelineVista>(`pipeline-asesoras/etapas/${encodeURIComponent(etapaId)}`, entrada);
  }

  ordenarEtapas(pipelineId: string, etapas: string[]): Observable<PipelineVista> {
    return this.api.put<PipelineVista>(`pipeline-asesoras/pipelines/${encodeURIComponent(pipelineId)}/orden-etapas`, { etapas });
  }

  /** `destino`: obligatorio si la etapa tiene personas (el backend responde 422 si falta). */
  borrarEtapa(etapaId: string, destino: string | null): Observable<PipelineVista> {
    const consulta = destino ? `?destino=${encodeURIComponent(destino)}` : '';
    return this.api.delete<PipelineVista>(`pipeline-asesoras/etapas/${encodeURIComponent(etapaId)}${consulta}`);
  }
}
