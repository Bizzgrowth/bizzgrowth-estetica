import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  CsatPendienteVista,
  Lista,
  ProtocoloEdicion,
  ProtocolosVista,
  ProtocoloVista,
  TareaProtocoloVista,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/**
 * Ciclo del cliente (P4): protocolos, seguimiento y CSAT.
 *
 * El sistema no interpreta síntomas ni fotos: escalar pasa la tarea a una
 * persona.
 */
@Injectable({ providedIn: 'root' })
export class ProtocolosService {
  private api = inject(ApiService);

  /** Los protocolos vigentes y los servicios del catálogo a los que se puede enganchar uno. */
  protocolos(): Observable<ProtocolosVista> {
    return this.api.get<ProtocolosVista>('protocolos');
  }

  /** El negocio edita un protocolo. Si cambian los pasos nace una versión nueva y lo ya iniciado no se mueve. */
  guardar(protocoloId: string, edicion: ProtocoloEdicion): Observable<ProtocoloVista> {
    return this.api.patch<ProtocoloVista>(`protocolos/${protocoloId}`, edicion);
  }

  /** «Confirmar»: el negocio da por buenos los pasos; no cambia la versión. Solo Gestión del negocio. */
  /** un protocolo nuevo, con los mismos datos que editar (solo Gestión del negocio, como la API). */
  crear(edicion: ProtocoloEdicion): Observable<ProtocoloVista> {
    return this.api.post<ProtocoloVista>('protocolos', edicion);
  }

  /** deja de abrirse con los servicios nuevos; quien ya lo empezó sigue con su calendario. */
  borrar(protocoloId: string): Observable<{ borrado: true }> {
    return this.api.delete<{ borrado: true }>(`protocolos/${protocoloId}`);
  }

  confirmar(protocoloId: string): Observable<ProtocoloVista> {
    return this.api.post<ProtocoloVista>(`protocolos/${protocoloId}/confirmar`, {});
  }

  agenda(hasta?: string): Observable<Lista<TareaProtocoloVista>> {
    return this.api.get<Lista<TareaProtocoloVista>>('protocolos/agenda', { hasta });
  }

  completar(tareaId: string, estado: 'cumplida' | 'respondida' = 'cumplida'): Observable<{ estado: string }> {
    return this.api.post<{ estado: string }>(`protocolos/tareas/${tareaId}/completar`, { estado });
  }

  /** Pasa la tarea a una persona. El motivo es obligatorio. */
  escalar(tareaId: string, motivo: string): Observable<{ escalada: true }> {
    return this.api.post<{ escalada: true }>(`protocolos/tareas/${tareaId}/escalar`, { motivo });
  }

  /** ¿Se le puede escribir por motivo comercial?. */
  contactoComercial(clienteId: string): Observable<{ permitido: boolean; motivo: string }> {
    return this.api.get<{ permitido: boolean; motivo: string }>(
      `protocolos/clientes/${clienteId}/contacto-comercial`,
    );
  }

  csatPendientes(): Observable<Lista<CsatPendienteVista>> {
    return this.api.get<Lista<CsatPendienteVista>>('protocolos/csat/pendientes');
  }

  /** «Ya la llamé»: la encuesta baja sale de «Esperan una llamada». */
  marcarCsatAtendida(id: string, nota: string | null = null): Observable<{ atendida: true }> {
    return this.api.post<{ atendida: true }>(`protocolos/csat/${encodeURIComponent(id)}/atendida`, nota ? { nota } : {});
  }
}
