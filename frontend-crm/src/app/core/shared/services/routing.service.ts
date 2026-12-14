import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  ContextoEscalamiento,
  FilaMatrizRouting,
  Lista,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/**
 * Routing de leads por especialidad y escalamiento.
 *
 * La matriz la edita el negocio en la ficha de cada servicio (pestaña «Profesionales») y en la de cada
 * profesional (Agenda): quién atiende qué es una decisión negocio, no una constante del código.
 */
@Injectable({ providedIn: 'root' })
export class RoutingService {
  private api = inject(ApiService);

  matriz(): Observable<Lista<FilaMatrizRouting>> {
    return this.api.get<Lista<FilaMatrizRouting>>('routing/matriz');
  }

  /** Una lista vacía deja el servicio sin cobertura, y eso se ve. */
  asignar(
    servicioId: string,
    profesionales: string[],
  ): Observable<Lista<FilaMatrizRouting>> {
    return this.api.post<Lista<FilaMatrizRouting>>('routing/matriz', {
      servicioId,
      profesionales,
    });
  }

  /** «Solo con la profesional Valeria»: manda sobre la matriz. */
  fijarPreferencia(
    leadId: string,
    datos: { profesionalId?: string | null; servicioId?: string | null },
  ): Observable<{ profesionalAsignadoId: string | null }> {
    return this.api.patch<{ profesionalAsignadoId: string | null }>(
      `routing/leads/${leadId}/preferencia`,
      datos,
    );
  }

  escalar(leadId: string): Observable<ContextoEscalamiento> {
    return this.api.post<ContextoEscalamiento>(`routing/leads/${leadId}/escalar`, {});
  }

  notificaciones(): Observable<Lista<ContextoEscalamiento>> {
    return this.api.get<Lista<ContextoEscalamiento>>('routing/notificaciones');
  }
}
