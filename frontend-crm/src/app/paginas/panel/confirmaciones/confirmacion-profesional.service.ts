import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  AvisoAgendaVista,
  FiltroConfirmacionProfesional,
  ListaSolicitudesProfesional,
  ResultadoRespuestaProfesional,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * Confirmación de la cita por el profesional y avisos de agenda a
 * recepción. E-P2E. Todo va con el permiso de la Agenda
 * (`cita:leer`).
 */
@Injectable({ providedIn: 'root' })
export class ConfirmacionProfesionalService {
  private api = inject(ApiService);

  listar(filtro: FiltroConfirmacionProfesional): Observable<ListaSolicitudesProfesional> {
    return this.api.get<ListaSolicitudesProfesional>('confirmaciones/profesional', { filtro });
  }

  confirmar(solicitudId: string, nota?: string): Observable<ResultadoRespuestaProfesional> {
    return this.api.post<ResultadoRespuestaProfesional>(`confirmaciones/profesional/${solicitudId}/confirmar`, nota ? { nota } : {});
  }

  rechazar(solicitudId: string, nota?: string): Observable<ResultadoRespuestaProfesional> {
    return this.api.post<ResultadoRespuestaProfesional>(`confirmaciones/profesional/${solicitudId}/rechazar`, nota ? { nota } : {});
  }

  /** `inicio` en ISO 8601 con zona. */
  proponer(solicitudId: string, inicio: string, nota?: string): Observable<ResultadoRespuestaProfesional> {
    return this.api.post<ResultadoRespuestaProfesional>(`confirmaciones/profesional/${solicitudId}/proponer`, nota ? { inicio, nota } : { inicio });
  }

  /** Avisos de agenda que nadie ha visto. */
  avisos(): Observable<{ items: AvisoAgendaVista[] }> {
    return this.api.get<{ items: AvisoAgendaVista[] }>('agenda/avisos');
  }

  marcarVisto(avisoId: string): Observable<{ visto: true }> {
    return this.api.post<{ visto: true }>(`agenda/avisos/${avisoId}/visto`);
  }
}
