import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type { MetricasDashboard, PeriodoDashboard } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * Cifras y gráficas del Dashboard en una sola respuesta
 * (`GET /api/panel/metricas?dias=7|14|30`). Cada sección llega en `null` si el
 * rol no tiene el permiso de la API que la alimentaba antes; el formato es el
 * de `contratos/src/metricas-dashboard.ts`.
 */
@Injectable({ providedIn: 'root' })
export class MetricasDashboardService {
  private readonly api = inject(ApiService);

  metricas(dias: PeriodoDashboard): Observable<MetricasDashboard> {
    return this.api.get<MetricasDashboard>('panel/metricas', { dias });
  }
}
