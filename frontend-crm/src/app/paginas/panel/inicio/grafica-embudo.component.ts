import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  viewChild,
  type AfterViewInit,
  type OnDestroy,
} from '@angular/core';
import type { Chart, ChartConfiguration, Plugin } from 'chart.js';
import type { EtapaEmbudoDashboardVista } from '@bizzgrowth-crm/contratos';
import { FabricaGraficas, TEXTO_EJE, TEXTO_TITULO, TOOLTIP_CLARO, colorAcento, colorAcentoFuerte } from './fabrica-graficas';
import { filasEmbudo, numero, textoPasoEmbudo } from './metricas';

/**
 * QA #26: en el celular el eje de la gráfica corta el nombre largo por la izquierda («…ición agendada»). Un
 * nombre de más de 12 letras se parte en dos líneas por la palabra (Chart.js pinta un arreglo como varias líneas).
 */
export function partirEtiqueta(nombre: string, ancho = 12): string | string[] {
  if (nombre.length <= ancho) return nombre;
  const palabras = nombre.split(' ');
  const lineas: string[] = [];
  for (const palabra of palabras) {
    const ultima = lineas[lineas.length - 1];
    if (ultima !== undefined && `${ultima} ${palabra}`.length <= ancho) lineas[lineas.length - 1] = `${ultima} ${palabra}`;
    else lineas.push(palabra);
  }
  return lineas.length > 1 ? lineas : nombre;
}

/** La cantidad de cada etapa al final de su barra: el número se ve sin pasar el mouse. */
const valoresAlFinal: Plugin<'bar'> = {
  id: 'valoresAlFinal',
  afterDatasetsDraw(grafica) {
    const valores = grafica.data.datasets[0]?.data ?? [];
    const { ctx } = grafica;
    ctx.save();
    ctx.font = "700 12px 'Open Sans', sans-serif";
    ctx.fillStyle = TEXTO_TITULO;
    ctx.textBaseline = 'middle';
    grafica.getDatasetMeta(0).data.forEach((barra, indice) => {
      const valor = valores[indice];
      if (typeof valor === 'number') ctx.fillText(numero(valor), barra.x + 6, barra.y);
    });
    ctx.restore();
  },
};

/**
 * Embudo de conversión: los leads que entraron en el periodo y hasta qué etapa
 * llegaron. Todas las etapas cuentan la misma cohorte, así que el paso entre
 * una y la siguiente («Pasaron 18 de 24») sí es un porcentaje real.
 */
@Component({
  selector: 'app-grafica-embudo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lienzo">
      <canvas #lienzo aria-hidden="true"></canvas>
    </div>
    <!-- Dentro de un div oculto: una tabla no encoge a 1 px. -->
    <div class="visualmente-oculto">
      <table>
        <caption>Embudo de conversión de los leads del periodo</caption>
        <thead>
          <tr>
            <th scope="col">Etapa</th>
            <th scope="col">Leads</th>
            <th scope="col">Paso desde la etapa anterior</th>
          </tr>
        </thead>
        <tbody>
          @for (fila of filas(); track fila.etapa) {
            <tr>
              <th scope="row">{{ fila.nombre }}</th>
              <td>{{ fila.cantidad }}</td>
              <td>{{ texto(fila) }}</td>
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
      .lienzo {
        position: relative;
        height: 14rem;
      }
    `,
  ],
})
export class GraficaEmbudoComponent implements AfterViewInit, OnDestroy {
  readonly etapas = input.required<readonly EtapaEmbudoDashboardVista[]>();

  readonly filas = computed(() => filasEmbudo(this.etapas()));
  readonly texto = textoPasoEmbudo;

  private readonly lienzo = viewChild.required<ElementRef<HTMLCanvasElement>>('lienzo');
  private readonly fabrica = inject(FabricaGraficas);
  private grafica: Chart<'bar'> | null = null;

  constructor() {
    effect(() => {
      const filas = this.filas();
      const grafica = this.grafica;
      if (!grafica) return;
      grafica.data.labels = filas.map(fila => partirEtiqueta(fila.nombre));
      const conjunto = grafica.data.datasets[0];
      if (conjunto) conjunto.data = filas.map(fila => fila.cantidad);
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

  private configuracion(): ChartConfiguration<'bar'> {
    const filas = this.filas();
    return {
      type: 'bar',
      data: {
        labels: filas.map(fila => partirEtiqueta(fila.nombre)),
        datasets: [
          {
            data: filas.map(fila => fila.cantidad),
            backgroundColor: colorAcento(),
            hoverBackgroundColor: colorAcentoFuerte(),
            borderRadius: 6,
            borderSkipped: false,
            maxBarThickness: 26,
            categoryPercentage: 0.8,
            barPercentage: 0.9,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        animation: this.fabrica.movimientoReducido() ? false : { duration: 400 },
        // Sitio para la cifra al final de la barra más larga.
        layout: { padding: { right: 40 } },
        interaction: { mode: 'index', axis: 'y', intersect: false },
        scales: {
          x: { display: false, beginAtZero: true },
          y: { grid: { display: false }, border: { display: false }, ticks: { color: TEXTO_EJE } },
        },
        plugins: {
          tooltip: {
            ...TOOLTIP_CLARO,
            callbacks: {
              title: elementos => {
                const indice = elementos[0]?.dataIndex;
                return indice === undefined ? '' : (this.filas()[indice]?.nombre ?? '');
              },
              label: elemento => {
                const fila = this.filas()[elemento.dataIndex];
                return fila ? textoPasoEmbudo(fila) : '';
              },
            },
          },
        },
      },
      plugins: [valoresAlFinal],
    };
  }
}
