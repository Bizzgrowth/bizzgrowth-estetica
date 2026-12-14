import { Component, input } from '@angular/core';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import type { MetricasCampana } from './metricas-campanas.service';
import { ZONA } from '../../../core/shared/utilidades/formato';

/**
 * E-P5M: la tarjeta de métricas de una campaña, dentro
 * de su ficha. Solo lectura. Cada número va con su fórmula escrita al lado; lo
 * que no se puede medir dice «Sin dato» y por qué (nunca un cero inventado).
 */
@Component({
  selector: 'app-metricas-campana',
  standalone: true,
  imports: [IconoComponent],
  templateUrl: './metricas-campana.component.html',
  styleUrl: './metricas-campana.component.scss',
})
export class MetricasCampanaComponent {
  readonly metricas = input.required<MetricasCampana>();

  /** la base de la tasa (sin los que Meta no entregó); un servidor anterior no la manda: los enviados. */
  base(m: MetricasCampana): number {
    return m.alcanzados ?? m.enviados;
  }

  /** «66,7 %». */
  porcentaje(valor: number): string {
    return `${valor.toLocaleString('es-CO', { maximumFractionDigits: 1 })} %`;
  }

  /** «80.000 COP». */
  pesos(valor: number): string {
    return `${valor.toLocaleString('es-CO', { maximumFractionDigits: 0 })} COP`;
  }

  fecha(iso: string | null): string {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric', timeZone: ZONA });
  }
}
