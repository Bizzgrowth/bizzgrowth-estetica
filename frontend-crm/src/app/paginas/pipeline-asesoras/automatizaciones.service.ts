import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  AlcanceReglaVista,
  CampanasParaReglasVista,
  ClaveInterruptorAutomatizacion,
  ColocacionEtapaVista,
  EntradaDisparador,
  EntradaLeadsVista,
  HistorialAutomatizacionesVista,
  InterruptorAutomatizacionVista,
  SimulacionReglaVista,
  TipoPersonaPipeline,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../core/shared/services/api.service';

/**
 * Automatizaciones del pipeline para quien no es técnica: encenderlas, la colocación automática de cada etapa,
 * «Probar con una persona» y el historial de una persona. Los permisos los exige el backend en cada ruta.
 */
@Injectable({ providedIn: 'root' })
export class AutomatizacionesService {
  private api = inject(ApiService);

  interruptores(): Observable<InterruptorAutomatizacionVista[]> {
    return this.api.get<InterruptorAutomatizacionVista[]>('pipeline-asesoras/automatizaciones/interruptores');
  }

  cambiarInterruptor(clave: ClaveInterruptorAutomatizacion, encendido: boolean): Observable<InterruptorAutomatizacionVista[]> {
    return this.api.put<InterruptorAutomatizacionVista[]>(`pipeline-asesoras/automatizaciones/interruptores/${encodeURIComponent(clave)}`, { encendido });
  }

  /** Dónde entran los leads nuevos (pipeline y etapa), por qué no entran si es el caso, y las opciones. */
  entradaLeads(): Observable<EntradaLeadsVista> {
    return this.api.get<EntradaLeadsVista>('pipeline-asesoras/automatizaciones/entrada-leads');
  }

  fijarEntradaLeads(pipelineId: string, etapaId: string): Observable<EntradaLeadsVista> {
    return this.api.put<EntradaLeadsVista>('pipeline-asesoras/automatizaciones/entrada-leads', { pipelineId, etapaId });
  }

  colocacion(pipelineId: string): Observable<ColocacionEtapaVista[]> {
    return this.api.get<ColocacionEtapaVista[]>(`pipeline-asesoras/automatizaciones/colocacion/${encodeURIComponent(pipelineId)}`);
  }

  /** Las campañas aprobadas con las que una regla puede mandar un WhatsApp, y si el envío está encendido. */
  campanas(): Observable<CampanasParaReglasVista> {
    return this.api.get<CampanasParaReglasVista>('pipeline-asesoras/automatizaciones/campanas');
  }

  simular(regla: EntradaDisparador, persona: { tipo: TipoPersonaPipeline; id: string }): Observable<SimulacionReglaVista> {
    return this.api.post<SimulacionReglaVista>('pipeline-asesoras/automatizaciones/simular', { regla, persona });
  }

  /** Una regla de fecha u hora: a cuántas personas tocaría hoy y cuándo es la próxima vez. No guarda nada. */
  alcance(regla: EntradaDisparador): Observable<AlcanceReglaVista> {
    return this.api.post<AlcanceReglaVista>('pipeline-asesoras/automatizaciones/alcance', { regla });
  }

  historial(tipo: TipoPersonaPipeline, id: string): Observable<HistorialAutomatizacionesVista> {
    return this.api.get<HistorialAutomatizacionesVista>('pipeline-asesoras/automatizaciones/historial', { tipo, id });
  }
}
