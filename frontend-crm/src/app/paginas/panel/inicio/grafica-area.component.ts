import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  input,
  viewChild,
  type AfterViewInit,
  type OnDestroy,
} from '@angular/core';
import type { Chart, ChartConfiguration, Plugin } from 'chart.js';
import type { PuntoSerieLeadsDashboard } from '@bizzgrowth-crm/contratos';
import { CUADRICULA, FabricaGraficas, TEXTO_EJE, TOOLTIP_CLARO, colorAcento, conAlfa } from './fabrica-graficas';
import { conUnidad, fechaConDia, fechaCorta } from './metricas';

/** Línea vertical en el día bajo el mouse, detrás del tooltip. */
const lineaVertical: Plugin<'line'> = {
  id: 'lineaVertical',
  afterDatasetsDraw(grafica) {
    const activo = grafica.getActiveElements()[0];
    if (!activo) return;
    const { ctx, chartArea } = grafica;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(activo.element.x, chartArea.top);
    ctx.lineTo(activo.element.x, chartArea.bottom);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(46, 49, 64, 0.25)';
    ctx.stroke();
    ctx.restore();
  },
};

/**
 * Leads que entraron por día, como área. Con `mini` es la línea pequeña de la
 * tarjeta «Leads nuevos»: sin ejes ni tooltip, solo la forma del periodo.
 *
 * El lienzo no se lee en voz alta: el lector de pantalla recibe la misma
 * serie en una tabla oculta (en `mini`, la cifra de la tarjeta ya lo dice).
 */
@Component({
  selector: 'app-grafica-area',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lienzo" [class.lienzo--mini]="mini()">
      <canvas #lienzo aria-hidden="true"></canvas>
    </div>
    @if (!mini()) {
      <!-- La tabla va dentro de un div oculto: una tabla no encoge a
           1 px y, en 360 px, ensanchaba el contenido del panel a 460 px. -->
      <div class="visualmente-oculto">
        <table>
          <caption>Leads que entraron por día</caption>
          <thead>
            <tr>
              <th scope="col">Día</th>
              <th scope="col">Leads</th>
            </tr>
          </thead>
          <tbody>
            @for (punto of serie(); track punto.fecha) {
              <tr>
                <th scope="row">{{ dia(punto.fecha) }}</th>
                <td>{{ punto.leads }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      /* Chart.js toma el tamaño de este contenedor: sigue el ancho de la tarjeta. */
      .lienzo {
        position: relative;
        height: 13rem;
      }
      .lienzo--mini {
        height: 2.75rem;
      }
    `,
  ],
})
export class GraficaAreaComponent implements AfterViewInit, OnDestroy {
  readonly serie = input.required<readonly PuntoSerieLeadsDashboard[]>();
  readonly mini = input(false);

  private readonly lienzo = viewChild.required<ElementRef<HTMLCanvasElement>>('lienzo');
  private readonly fabrica = inject(FabricaGraficas);
  private grafica: Chart<'line'> | null = null;

  readonly dia = fechaConDia;

  constructor() {
    // Datos nuevos (refresco de la API): se cambian en la gráfica que ya hay.
    effect(() => {
      const serie = this.serie();
      const grafica = this.grafica;
      if (!grafica) return;
      grafica.data.labels = serie.map(punto => fechaCorta(punto.fecha));
      const conjunto = grafica.data.datasets[0];
      if (conjunto) conjunto.data = serie.map(punto => punto.leads);
      this.fabrica.actualizar(grafica);
    });
  }

  ngAfterViewInit(): void {
    this.grafica = this.fabrica.crear(this.lienzo().nativeElement, this.configuracion());
  }

  ngOnDestroy(): void {
    this.grafica?.destroy();
    this.grafica = null;
  }

  private configuracion(): ChartConfiguration<'line'> {
    const serie = this.serie();
    const mini = this.mini();
    return {
      type: 'line',
      data: {
        labels: serie.map(punto => fechaCorta(punto.fecha)),
        datasets: [
          {
            data: serie.map(punto => punto.leads),
            borderColor: colorAcento(),
            borderWidth: 2,
            backgroundColor: conAlfa(colorAcento(), 0.12),
            fill: 'origin',
            tension: 0.3,
            pointRadius: 0,
            pointHitRadius: 12,
            pointHoverRadius: mini ? 0 : 5,
            pointHoverBackgroundColor: colorAcento(),
            pointHoverBorderColor: '#FFFFFF',
            pointHoverBorderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: this.fabrica.movimientoReducido() ? false : { duration: 400 },
        // La mini no reacciona al mouse: es solo la forma del periodo.
        events: mini ? [] : ['mousemove', 'mouseout', 'touchstart', 'touchmove'],
        interaction: { mode: 'index', intersect: false },
        layout: { padding: mini ? 2 : { top: 8 } },
        scales: mini
          ? { x: { display: false }, y: { display: false, beginAtZero: true } }
          : {
              x: {
                grid: { display: false },
                border: { display: false },
                ticks: { color: TEXTO_EJE, maxRotation: 0, autoSkip: true, maxTicksLimit: 7 },
              },
              y: {
                beginAtZero: true,
                grid: { color: CUADRICULA, drawTicks: false },
                border: { display: false },
                ticks: { color: TEXTO_EJE, maxTicksLimit: 3, precision: 0, padding: 8 },
              },
            },
        plugins: {
          tooltip: {
            ...TOOLTIP_CLARO,
            enabled: !mini,
            callbacks: {
              title: elementos => {
                const indice = elementos[0]?.dataIndex;
                const punto = indice === undefined ? undefined : this.serie()[indice];
                return punto ? fechaConDia(punto.fecha) : '';
              },
              label: elemento => conUnidad(elemento.parsed.y ?? 0, 'lead', 'leads'),
            },
          },
        },
      },
      plugins: mini ? [] : [lineaVertical],
    };
  }
}
