import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { EventoAuditoriaVista } from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/**
 * Auditoría. El resumen del Dashboard sale solo de `GET /api/panel/metricas`
 * (`MetricasDashboardService`). Los ajustes de cuenta y de plataforma ya no
 * tienen pantalla en el panel (Mi cuenta); sus rutas del backend
 * siguen. El corte del agente está en Indicadores (`cortar-agente`).
 */
@Injectable({ providedIn: 'root' })
export class AjustesService {
  private api = inject(ApiService);

  /**
   * Auditoría append-only: solo lectura, nunca se edita ni se borra.
   *
   * `desde` y `hasta` son días del negocio (AAAA-MM-DD), los dos incluidos; el
   * servidor devuelve los 200 eventos más recientes dentro del rango. Un
   * extremo vacío no se envía.
   */
  auditoria(
    filtro: { cuentaId?: string; desde?: string | null; hasta?: string | null; tipo?: 'cambios' | 'consultas' | null } = {},
  ): Observable<{ items: EventoAuditoriaVista[] }> {
    return this.api.get<{ items: EventoAuditoriaVista[] }>('auditoria', {
      cuentaId: filtro.cuentaId,
      desde: filtro.desde,
      hasta: filtro.hasta,
      tipo: filtro.tipo,
    });
  }

  /**
   * «Descargar CSV»: deja la descarga en la auditoría (quién, cuántas filas y con qué filtros). El archivo se arma solo
   * si esto responde bien: una descarga que no quedó registrada no sale.
   */
  registrarDescargaAuditoria(datos: {
    filas: number;
    desde: string | null;
    hasta: string | null;
    recurso: string | null;
    conBusqueda: boolean;
  }): Observable<{ registrada: true }> {
    return this.api.post<{ registrada: true }>('auditoria/descargas', datos);
  }
}
