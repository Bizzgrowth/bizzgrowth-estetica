import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * E-P5M: las métricas de una campaña como las da el
 * servidor (`backend/src/modulos/supervision/campanas-metricas.ts`,
 * `MetricasCampana`). Copia del tipo del servidor, como `envio-campanas.service.ts`:
 * no está en `@bizzgrowth-crm/contratos` para no tocar archivos compartidos.
 */
export interface MetricasCampana {
  campanaId: string;
  nombre: string;
  estado: string;
  publico: string;
  ventana: { primerEnvio: string | null; ultimoEnvio: string | null; hasta: string | null; abierta: boolean };
  /** Los que salieron (Chatwoot los aceptó), lleguen o no. */
  enviados: number;
  /** enviados menos los que Meta no entregó (la base de la tasa). Opcional: un servidor anterior no lo manda. */
  alcanzados?: number;
  /**
   * si le llegaron a la persona. `valor`: entregados más leídos. Un servidor anterior manda solo
   * `{ valor: null, motivo }`: por eso lo demás es opcional.
   */
  entregados: {
    valor: number | null;
    motivo: string | null;
    leidos?: number;
    noEntregados?: number;
    sinConfirmar?: number;
    porMotivo?: { codigo: string | null; motivo: string; total: number }[];
    formula?: string;
  };
  respuestas: { valor: number | null; motivo: string | null };
  agendaron: number;
  reactivacion: { valor: number | null; reactivados: number | null; motivo: string | null; cotaInferior: number | null; formula: string };
  citasReagendadas: { valor: number; formula: string };
  ingreso: { valorCop: number; pagos: number; formula: string };
  // sin `costo` ni `roi`.
}

/** El reporte por campaña (`GET /api/metricas-campanas`). */
export interface ReporteMetricasCampanas {
  /**: mediciones de desempeño, no garantías de resultados. */
  aviso: string;
  /** La regla de atribución (ventana y último contacto). */
  regla: string;
  ventanaDias: number;
  ventanaPropuesta: boolean;
  respuestasRegistradas: boolean;
  avisos: string[];
  generadoEn: string;
  items: MetricasCampana[];
}

/** `/api/metricas-campanas` (panel:ejecutivo). Solo lectura. */
@Injectable({ providedIn: 'root' })
export class MetricasCampanasService {
  private api = inject(ApiService);

  reporte(): Observable<ReporteMetricasCampanas> {
    return this.api.get<ReporteMetricasCampanas>('metricas-campanas');
  }
}
