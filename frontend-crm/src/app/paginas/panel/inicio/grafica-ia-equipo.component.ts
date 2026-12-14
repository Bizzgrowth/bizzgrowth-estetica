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
import type { Chart, ChartConfiguration, Plugin, ScriptableContext } from 'chart.js';
import { CUADRICULA, FabricaGraficas, GRIS_SERIE, TEXTO_EJE, TEXTO_TITULO, TOOLTIP_CLARO, colorAcento, conAlfa } from './fabrica-graficas';
import type { PuntoIaEquipo } from './inicio-datos';
import { conUnidad, fechaConDia, fechaCorta } from './metricas';

/** Índice del día con más citas (IA + equipo); el último si empatan. -1 si la serie está vacía o en cero. */
export function indicePico(serie: readonly PuntoIaEquipo[]): number {
  let pico = -1;
  let maximo = 0;
  serie.forEach((punto, i) => {
    const total = punto.ia + punto.equipo;
    if (total > 0 && total >= maximo) {
      maximo = total;
      pico = i;
    }
  });
  return pico;
}

/**
 * Citas por día, las que agendó el agente de IA frente a las del equipo (referencia de diseño): la IA en el acento
 * con un degradado bajo la línea, el equipo en gris continuo. Curvas suaves (monótonas: no pasan de cero ni del
 * máximo). El día con más actividad queda marcado con un punto, una guía punteada y una tarjeta blanca; al pasar el
 * mouse, la guía y el tooltip siguen al cursor.
 *
 * Como en las demás gráficas, el lector de pantalla recibe la misma serie en una tabla oculta.
 */
@Component({
  selector: 'app-grafica-ia-equipo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="leyenda" aria-hidden="true">
      <li><span class="leyenda__marca leyenda__marca--ia"></span>Agente IA</li>
      <li><span class="leyenda__marca leyenda__marca--equipo"></span>Equipo</li>
    </ul>
    <div class="lienzo">
      <canvas #lienzo aria-hidden="true"></canvas>
    </div>
    <div class="visualmente-oculto">
      <table>
        <caption>Citas agendadas por día: agente de IA y equipo</caption>
        <thead>
          <tr>
            <th scope="col">Día</th>
            <th scope="col">Agente IA</th>
            <th scope="col">Equipo</th>
          </tr>
        </thead>
        <tbody>
          @for (punto of serie(); track punto.fecha) {
            <tr>
              <th scope="row">{{ dia(punto.fecha) }}</th>
              <td>{{ punto.ia }}</td>
              <td>{{ punto.equipo }}</td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      .leyenda {
        display: flex;
        gap: 1rem;
        margin: 0 0 0.5rem;
        padding: 0;
        list-style: none;
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--crm-texto-tenue);
      }
      .leyenda li {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
      }
      .leyenda__marca {
        width: 0.75rem;
        height: 0.25rem;
        border-radius: 999px;
      }
      .leyenda__marca--ia {
        background-color: var(--crm-acento-marca);
      }
      .leyenda__marca--equipo {
        background-color: #a9adba;
      }
      .lienzo {
        position: relative;
        height: 17rem;
      }
    `,
  ],
})
export class GraficaIaEquipoComponent implements AfterViewInit, OnDestroy {
  readonly serie = input.required<readonly PuntoIaEquipo[]>();

  private readonly lienzo = viewChild.required<ElementRef<HTMLCanvasElement>>('lienzo');
  private readonly fabrica = inject(FabricaGraficas);
  private grafica: Chart<'line'> | null = null;

  readonly dia = fechaConDia;

  constructor() {
    effect(() => {
      const serie = this.serie();
      const grafica = this.grafica;
      if (!grafica) return;
      grafica.data.labels = serie.map(punto => fechaCorta(punto.fecha));
      const [ia, equipo] = grafica.data.datasets;
      if (ia) ia.data = serie.map(punto => punto.ia);
      if (equipo) equipo.data = serie.map(punto => punto.equipo);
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
    const acento = colorAcento();
    // Degradado bajo la línea de la IA: del acento suave arriba a transparente abajo.
    const degradado = (contexto: ScriptableContext<'line'>) => {
      const { ctx, chartArea } = contexto.chart;
      if (!chartArea) return conAlfa(acento, 0.12);
      const relleno = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
      relleno.addColorStop(0, conAlfa(acento, 0.28));
      relleno.addColorStop(1, conAlfa(acento, 0));
      return relleno;
    };
    const comun = {
      tension: 0.4,
      cubicInterpolationMode: 'monotone' as const,
      pointRadius: 0,
      pointHitRadius: 12,
      pointHoverRadius: 5,
      pointHoverBorderColor: '#FFFFFF',
      pointHoverBorderWidth: 2,
    };
    return {
      type: 'line',
      data: {
        labels: serie.map(punto => fechaCorta(punto.fecha)),
        datasets: [
          {
            ...comun,
            label: 'Agente IA',
            data: serie.map(punto => punto.ia),
            borderColor: acento,
            borderWidth: 2.5,
            backgroundColor: degradado,
            fill: 'origin',
            pointHoverBackgroundColor: acento,
          },
          {
            ...comun,
            label: 'Equipo',
            data: serie.map(punto => punto.equipo),
            borderColor: GRIS_SERIE,
            borderWidth: 2,
            backgroundColor: 'transparent',
            fill: false,
            pointHoverBackgroundColor: GRIS_SERIE,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: this.fabrica.movimientoReducido() ? false : { duration: 400 },
        events: ['mousemove', 'mouseout', 'touchstart', 'touchmove'],
        interaction: { mode: 'index', intersect: false },
        layout: { padding: { top: 8 } },
        scales: {
          x: {
            grid: { display: false },
            border: { display: false },
            ticks: { color: TEXTO_EJE, maxRotation: 0, autoSkip: true, maxTicksLimit: 7 },
          },
          y: {
            beginAtZero: true,
            grid: { color: CUADRICULA, drawTicks: false },
            border: { display: false },
            ticks: { color: TEXTO_EJE, maxTicksLimit: 4, precision: 0, padding: 8 },
          },
        },
        plugins: {
          tooltip: {
            ...TOOLTIP_CLARO,
            displayColors: true,
            usePointStyle: true,
            boxWidth: 8,
            boxHeight: 8,
            callbacks: {
              title: elementos => {
                const indice = elementos[0]?.dataIndex;
                const punto = indice === undefined ? undefined : this.serie()[indice];
                return punto ? fechaConDia(punto.fecha) : '';
              },
              label: elemento => `${elemento.dataset.label}: ${conUnidad(elemento.parsed.y ?? 0, 'cita', 'citas')}`,
              labelColor: elemento => {
                const color = elemento.datasetIndex === 0 ? acento : GRIS_SERIE;
                return { borderColor: color, backgroundColor: color, borderRadius: 4 };
              },
            },
          },
        },
      },
      plugins: [this.marcaPico(acento)],
    };
  }

  /**
   * Guía vertical punteada y punto sobre la línea de la IA en el día con más actividad (o en el día bajo el cursor),
   * y, sin cursor encima, una tarjeta blanca con las cifras de ese día.
   */
  private marcaPico(acento: string): Plugin<'line'> {
    return {
      id: 'marcaPico',
      afterDatasetsDraw: grafica => {
        const activos = grafica.tooltip?.getActiveElements() ?? [];
        const indice = activos[0]?.index ?? indicePico(this.serie());
        const punto = grafica.getDatasetMeta(0).data[indice];
        const { ctx, chartArea } = grafica;
        if (!punto || !chartArea) return;
        const x = punto.x;
        const y = punto.y;
        ctx.save();
        ctx.setLineDash([3, 4]);
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = conAlfa(acento, 0.55);
        ctx.beginPath();
        ctx.moveTo(x, chartArea.top);
        ctx.lineTo(x, chartArea.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = conAlfa(acento, 0.18);
        ctx.beginPath();
        ctx.arc(x, y, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = acento;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(x, y, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        if (activos.length === 0) this.tarjeta(grafica, indice, x, y);
        ctx.restore();
      },
    };
  }

  /** Tarjeta blanca sobre el pico: el día y sus cifras, como el tooltip pero fija. */
  private tarjeta(grafica: Chart<'line'>, indice: number, x: number, y: number): void {
    const dato = this.serie()[indice];
    if (!dato) return;
    const { ctx, chartArea } = grafica;
    const titulo = fechaConDia(dato.fecha);
    const linea = `IA ${dato.ia} · Equipo ${dato.equipo}`;
    ctx.font = "600 12px 'Inter', sans-serif";
    const anchoTitulo = ctx.measureText(titulo).width;
    ctx.font = "500 12px 'Inter', sans-serif";
    const ancho = Math.max(anchoTitulo, ctx.measureText(linea).width) + 24;
    const alto = 46;
    let izquierda = x - ancho / 2;
    izquierda = Math.max(chartArea.left, Math.min(izquierda, chartArea.right - ancho));
    const arriba = y - alto - 16 >= chartArea.top - 4 ? y - alto - 16 : y + 16;
    ctx.shadowColor = 'rgba(46, 49, 64, 0.14)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.roundRect(izquierda, arriba, ancho, alto, 12);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = 'rgba(46, 49, 64, 0.10)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.textBaseline = 'top';
    ctx.fillStyle = TEXTO_TITULO;
    ctx.font = "600 12px 'Inter', sans-serif";
    ctx.fillText(titulo, izquierda + 12, arriba + 9);
    ctx.fillStyle = '#4A4E5C';
    ctx.font = "500 12px 'Inter', sans-serif";
    ctx.fillText(linea, izquierda + 12, arriba + 26);
  }
}
