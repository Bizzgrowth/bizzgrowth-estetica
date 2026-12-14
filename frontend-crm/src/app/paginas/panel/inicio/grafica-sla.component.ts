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
import type { Chart, ChartConfiguration } from 'chart.js';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { FabricaGraficas, TOOLTIP_OSCURO, leerColor } from './fabrica-graficas';
import { conUnidad, numero, tramosSla, type ClaveSla, type TonoSla } from './metricas';

/** Token de cada tono y su valor de respaldo si el token no se pudiera leer. */
const COLOR_TONO: Readonly<Record<TonoSla, { token: string; respaldo: string }>> = {
  error: { token: '--crm-error', respaldo: '#C2410C' },
  aviso: { token: '--crm-aviso', respaldo: '#C9A46A' },
  exito: { token: '--crm-exito', respaldo: '#B0577A' },
};

/**
 * Leads por atender según el SLA de primera respuesta: una barra partida en
 * vencidos (rojo), por vencer (ámbar) y a tiempo (verde). Debajo, cada estado
 * con su ícono, su nombre y su número: el color nunca va solo, y esa lista es
 * lo que lee el lector de pantalla.
 */
@Component({
  selector: 'app-grafica-sla',
  standalone: true,
  imports: [IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="sla__titular">
      <span class="sla__cifra crm-cifra">{{ numero(urgentes()) }}</span>
      {{ urgentes() === 1 ? 'lead pide respuesta ya' : 'leads piden respuesta ya' }}
    </p>
    <div class="sla__barra">
      <canvas #lienzo aria-hidden="true"></canvas>
    </div>
    <ul class="sla__leyenda" aria-label="Leads por tiempo de respuesta">
      @for (tramo of tramos(); track tramo.clave) {
        <li class="sla__estado" [attr.data-tono]="tramo.tono" [attr.data-sla]="tramo.clave">
          <app-icono class="sla__icono" [nombre]="tramo.icono" [tamanoIcono]="16" />
          <span>{{ tramo.etiqueta }}</span>
          <strong class="crm-cifra">{{ numero(tramo.total) }}</strong>
        </li>
      }
    </ul>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      .sla__titular {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: var(--crm-e2);
        margin: 0 0 var(--crm-e3);
        font-size: 0.875rem;
        color: var(--crm-texto-suave);
      }
      .sla__cifra {
        font-size: 2rem;
        font-weight: 700;
        line-height: 1;
        color: var(--crm-texto-titulo);
      }
      /* Chart.js toma el tamaño de este contenedor: una sola barra a lo ancho. */
      .sla__barra {
        position: relative;
        height: 1rem;
      }
      .sla__leyenda {
        display: flex;
        flex-wrap: wrap;
        gap: var(--crm-e2) var(--crm-e5);
        margin: var(--crm-e4) 0 0;
        padding: 0;
        list-style: none;
      }
      .sla__estado {
        display: inline-flex;
        align-items: center;
        gap: var(--crm-e2);
        font-size: 0.875rem;
        color: var(--crm-texto);
      }
      .sla__estado strong {
        color: var(--crm-texto-titulo);
      }
      [data-tono='error'] .sla__icono {
        color: var(--crm-error);
      }
      [data-tono='aviso'] .sla__icono {
        color: var(--crm-aviso);
      }
      [data-tono='exito'] .sla__icono {
        color: var(--crm-exito);
      }
    `,
  ],
})
export class GraficaSlaComponent implements AfterViewInit, OnDestroy {
  readonly sla = input.required<Readonly<Record<ClaveSla, number>>>();

  readonly tramos = computed(() => tramosSla(this.sla()));
  /** Los que piden respuesta ya: vencidos y por vencer. */
  readonly urgentes = computed(() => this.sla().vencidos + this.sla().porVencer);

  readonly numero = numero;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly lienzo = viewChild.required<ElementRef<HTMLCanvasElement>>('lienzo');
  private readonly fabrica = inject(FabricaGraficas);
  private grafica: Chart<'bar'> | null = null;

  constructor() {
    effect(() => {
      const tramos = this.tramos();
      const grafica = this.grafica;
      if (!grafica) return;
      grafica.data.datasets.forEach((conjunto, indice) => {
        conjunto.data = [tramos[indice]?.proporcion ?? 0];
      });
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
    const anfitrion = this.host.nativeElement;
    const separador = leerColor(anfitrion, '--crm-superficie', '#FFFFFF');
    return {
      type: 'bar',
      data: {
        labels: ['Tiempo de respuesta'],
        // Cada estado es un tramo de la misma barra, en % del total.
        datasets: this.tramos().map(tramo => ({
          label: tramo.etiqueta,
          data: [tramo.proporcion],
          backgroundColor: leerColor(anfitrion, COLOR_TONO[tramo.tono].token, COLOR_TONO[tramo.tono].respaldo),
          borderColor: separador,
          borderWidth: { left: 1, right: 1, top: 0, bottom: 0 },
          borderSkipped: false,
          borderRadius: 4,
          barPercentage: 1,
          categoryPercentage: 1,
        })),
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        animation: this.fabrica.movimientoReducido() ? false : { duration: 400 },
        layout: { padding: 0 },
        interaction: { mode: 'nearest', axis: 'x', intersect: true },
        scales: {
          x: { stacked: true, display: false, min: 0, max: 100 },
          y: { stacked: true, display: false },
        },
        plugins: {
          tooltip: {
            ...TOOLTIP_OSCURO,
            callbacks: {
              title: () => '',
              label: elemento => {
                const tramo = this.tramos()[elemento.datasetIndex];
                return tramo ? `${tramo.etiqueta}: ${conUnidad(tramo.total, 'lead', 'leads')}` : '';
              },
            },
          },
        },
      },
    };
  }
}
