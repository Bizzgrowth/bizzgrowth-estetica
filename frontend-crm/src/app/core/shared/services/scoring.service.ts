import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  ColumnaKanban,
  ConfiguracionScoringVista,
  KanbanLeads,
  NivelLead,
  PanelLeadsVista,
  SenalNegocioEntrada,
  SimulacionTemperaturaVista,
  TarjetaLead,
  UmbralesScoring,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/** Lo que devuelven `GET` y `PATCH scoring/criterios`: criterios (también los apagados), cortes y quién los cambió. */
export type ConfiguracionScoring = ConfiguracionScoringVista;

/** Lo que se guarda en «Reglas de prioridad» (y lo que se simula antes de guardar). */
export interface CambiosScoring {
  pesos: { codigo: string; peso: number; activo?: boolean }[];
  umbrales?: UmbralesScoring;
}

/**
 * Scoring de leads (P3).
 *
 * No hay método para descartar un lead, y no es un olvido: el score ordena la
 * atención y nunca excluye a nadie. Mover una tarjeta a mano exige
 * justificación porque contradice al motor y queda auditado.
 */
@Injectable({ providedIn: 'root' })
export class ScoringService {
  private api = inject(ApiService);

  /**
   * Tablero por temperatura: total y primeras tarjetas de cada columna. Los
   * leads perdidos solo llegan con `incluirPerdidos` («Mostrar perdidos»).
   */
  kanban(opciones: { incluirPerdidos?: boolean } = {}): Observable<KanbanLeads> {
    return this.api.get<KanbanLeads>('scoring/kanban', { incluirPerdidos: opciones.incluirPerdidos ? 'true' : null });
  }

  /** «Ver más» de una columna: las siguientes tarjetas después del cursor, con el total real. */
  columna(nivel: NivelLead, cursor: string | null, opciones: { incluirPerdidos?: boolean } = {}): Observable<ColumnaKanban> {
    return this.api.get<ColumnaKanban>('scoring/kanban', {
      nivel,
      cursor,
      incluirPerdidos: opciones.incluirPerdidos ? 'true' : null,
    });
  }

  criterios(): Observable<ConfiguracionScoring> {
    return this.api.get<ConfiguracionScoring>('scoring/criterios');
  }

  configurar(cambios: CambiosScoring): Observable<ConfiguracionScoring> {
    return this.api.patch<ConfiguracionScoring>('scoring/criterios', cambios);
  }

  /**
   * Cómo quedarían los leads con estas reglas, sin guardarlas ni tocar Chatwoot (`POST scoring/simular`). Sin
   * `cambios`, con las guardadas.
   */
  simular(cambios?: CambiosScoring): Observable<SimulacionTemperaturaVista> {
    return this.api.post<SimulacionTemperaturaVista>('scoring/simular', cambios ?? {});
  }

  /** Señal propia del negocio: palabras que suben la prioridad, con su peso. */
  crearSenal(senal: SenalNegocioEntrada): Observable<ConfiguracionScoring> {
    return this.api.post<ConfiguracionScoring>('scoring/senales', senal);
  }

  eliminarSenal(codigo: string): Observable<ConfiguracionScoring> {
    return this.api.delete<ConfiguracionScoring>(`scoring/senales/${encodeURIComponent(codigo)}`);
  }

  reclasificar(leadId: string, nivel: NivelLead, justificacion: string): Observable<TarjetaLead> {
    return this.api.post<TarjetaLead>(`scoring/leads/${leadId}/reclasificar`, {
      nivel,
      justificacion,
    });
  }

  /** la temperatura puesta a mano vuelve a ser automática (como «Volver a automático» de Chatwoot). */
  volverAAutomatica(leadId: string): Observable<TarjetaLead> {
    return this.api.post<TarjetaLead>(`scoring/leads/${leadId}/temperatura-automatica`, {});
  }

  /** Detiene el reloj del SLA de primera respuesta. */
  marcarRespondido(leadId: string): Observable<{ registrada: true }> {
    return this.api.post<{ registrada: true }>(`scoring/leads/${leadId}/respondido`, {});
  }

  /**
   * E-P3L: panel de leads por temperatura, antigüedad
   * y estado de SLA. Solo lectura. `asesora` es un id o `sin-asignar`.
   */
  panelLeads(filtros: { asesora?: string | null; equipo?: string | null; limite?: number } = {}): Observable<PanelLeadsVista> {
    return this.api.get<PanelLeadsVista>('scoring/panel-leads', { asesora: filtros.asesora, equipo: filtros.equipo, limite: filtros.limite });
  }
}
