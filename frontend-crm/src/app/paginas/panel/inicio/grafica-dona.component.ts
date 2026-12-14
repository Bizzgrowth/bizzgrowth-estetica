import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
  type AfterViewInit,
  type OnDestroy,
} from '@angular/core';
import type { ArcElement, Chart, ChartConfiguration, Plugin } from 'chart.js';
import type { Canal } from '@bizzgrowth-crm/contratos';
import { FabricaGraficas } from './fabrica-graficas';
import { conAlfa, filasCanal, numero, totalCanales } from './metricas';

/** Píxeles que crece hacia fuera el segmento activo; el lienzo deja ese margen. */
const ENGROSE = 6;
/** Separación entre segmentos. */
const SEPARACION = 3;
/** Opacidad de los segmentos que no están activos. */
const ATENUADO = 0.3;

/**
 * Engrosa el segmento activo: le suma radio exterior solo mientras se pinta y
 * lo devuelve después, así no altera ni la animación ni la detección del mouse.
 */
function engrosarActivo(activo: () => number | null): Plugin<'doughnut'> {
  let original: { arco: ArcElement; radio: number } | null = null;
  return {
    id: 'engrosarActivo',
    beforeDatasetDraw(_grafica, argumentos) {
      const indice = activo();
      const elemento = indice === null ? undefined : argumentos.meta.data[indice];
      if (!elemento) return;
      const arco = elemento as unknown as ArcElement;
      original = { arco, radio: arco.outerRadius };
      arco.outerRadius += ENGROSE;
    },
    afterDatasetDraw() {
      if (original) original.arco.outerRadius = original.radio;
      original = null;
    },
  };
}

/**
 * Leads activos por canal: dona con el total en el centro y la leyenda a la
 * derecha (debajo en tarjetas estrechas).
 *
 * Pasar el mouse por un segmento o por su fila de la leyenda, o llegar a la
 * fila con el teclado, hace lo mismo: el segmento crece, los demás se atenúan
 * y el centro muestra ese canal. La leyenda es el equivalente en texto de la
 * gráfica para el lector de pantalla.
 */
@Component({
  selector: 'app-grafica-dona',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="dona">
      <div class="dona__grafica">
        <canvas #lienzo aria-hidden="true"></canvas>
        <div class="dona__centro" aria-hidden="true" data-centro>
          <span class="dona__cifra crm-cifra">{{ centro().valor }}</span>
          <span class="dona__rotulo">{{ centro().rotulo }}</span>
        </div>
      </div>
      <ul class="dona__leyenda" [attr.aria-label]="'Leads activos por canal: ' + numero(total()) + ' en total'">
        @for (fila of filas(); track fila.canal; let indice = $index) {
          <li
            class="dona__fila"
            tabindex="0"
            [attr.data-canal]="fila.canal"
            [class.dona__fila--activa]="activo() === indice"
            [class.dona__fila--atenuada]="activo() !== null && activo() !== indice"
            (mouseenter)="activar(indice)"
            (mouseleave)="activar(null)"
            (focus)="activar(indice)"
            (blur)="activar(null)"
          >
            <span class="dona__punto" [style.background-color]="fila.color" aria-hidden="true"></span>
            <span class="dona__nombre">{{ fila.nombre }}</span>
            <span class="dona__cantidad crm-cifra">{{ numero(fila.cantidad) }}</span>
            <span class="dona__porcentaje crm-cifra">{{ fila.porcentaje }} %</span>
          </li>
        }
      </ul>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
        container-type: inline-size;
      }
      .dona {
        display: grid;
        grid-template-columns: minmax(7rem, 10rem) minmax(0, 1fr);
        align-items: center;
        gap: var(--crm-e4) var(--crm-e5);
      }
      /* Chart.js toma el tamaño de este contenedor: cuadrado y del ancho disponible. */
      .dona__grafica {
        position: relative;
        width: 100%;
        aspect-ratio: 1 / 1;
      }
      .dona__centro {
        position: absolute;
        inset: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        /* con interlineado 1, el trazo de la cifra (1,75rem) bajaba 4 px sobre «leads activos» (detector, 1920 px). */
        gap: var(--crm-e1);
        pointer-events: none;
        text-align: center;
      }
      .dona__cifra {
        font-size: 1.75rem;
        font-weight: 700;
        line-height: 1.2;
        color: var(--crm-texto-titulo);
      }
      .dona__rotulo {
        max-width: 6.5rem;
        font-size: 0.75rem;
        line-height: 1.3;
        color: var(--crm-texto-suave);
      }
      .dona__leyenda {
        display: flex;
        flex-direction: column;
        gap: 0.125rem;
        margin: 0;
        padding: 0;
        list-style: none;
        min-width: 0;
      }
      .dona__fila {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto 3rem;
        align-items: center;
        gap: var(--crm-e2);
        padding: var(--crm-e2) var(--crm-e3);
        border-radius: var(--crm-radio-m);
        font-size: 0.875rem;
        color: var(--crm-texto);
        cursor: default;
        transition:
          background-color var(--crm-transicion),
          opacity var(--crm-transicion);
      }
      .dona__fila--activa {
        background-color: var(--crm-superficie-hover);
      }
      .dona__fila--atenuada {
        opacity: 0.5;
      }
      .dona__fila:focus-visible {
        outline: 2px solid var(--crm-acento);
        outline-offset: 1px;
      }
      .dona__punto {
        width: 0.625rem;
        height: 0.625rem;
        border-radius: 50%;
      }
      .dona__nombre {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .dona__cantidad {
        font-weight: 700;
        color: var(--crm-texto-titulo);
        text-align: right;
      }
      .dona__porcentaje {
        font-size: 0.8125rem;
        color: var(--crm-texto-suave);
        text-align: right;
      }
      /* Solo en una tarjeta muy estrecha la leyenda baja debajo de la dona; si no, al lado (sin alargar la tarjeta). */
      @container (max-width: 21rem) {
        .dona {
          grid-template-columns: minmax(0, 1fr);
        }
        .dona__grafica {
          max-width: 11rem;
          margin-inline: auto;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .dona__fila {
          transition: none;
        }
      }
    `,
  ],
})
export class GraficaDonaComponent implements AfterViewInit, OnDestroy {
  readonly canales = input.required<readonly { canal: Canal; cantidad: number }[]>();

  /** Segmento resaltado (por el mouse o el foco), en el orden de `filas`. */
  readonly activo = signal<number | null>(null);
  readonly filas = computed(() => filasCanal(this.canales()));
  readonly total = computed(() => totalCanales(this.canales()));
  /** Sin nada activo, el total; con un canal activo, el de ese canal. */
  readonly centro = computed(() => {
    const indice = this.activo();
    const fila = indice === null ? undefined : this.filas()[indice];
    if (fila) return { valor: numero(fila.cantidad), rotulo: fila.nombre };
    return { valor: numero(this.total()), rotulo: this.total() === 1 ? 'lead activo' : 'leads activos' };
  });

  readonly numero = numero;

  private readonly lienzo = viewChild.required<ElementRef<HTMLCanvasElement>>('lienzo');
  private readonly fabrica = inject(FabricaGraficas);
  private grafica: Chart<'doughnut'> | null = null;

  constructor() {
    effect(() => {
      const filas = this.filas();
      const grafica = this.grafica;
      if (!grafica) return;
      grafica.data.labels = filas.map(fila => fila.nombre);
      const conjunto = grafica.data.datasets[0];
      if (conjunto) conjunto.data = filas.map(fila => fila.cantidad);
      this.fabrica.actualizar(grafica);
    });
    // Cambia el segmento activo: se repinta sin animar, como respuesta inmediata.
    effect(() => {
      this.activo();
      if (this.grafica) this.fabrica.actualizar(this.grafica, 'none');
    });
  }

  activar(indice: number | null): void {
    this.activo.set(indice);
  }

  ngAfterViewInit(): void {
    this.grafica = this.fabrica.crear(this.lienzo().nativeElement, this.configuracion());
  }

  ngOnDestroy(): void {
    this.grafica?.destroy();
    this.grafica = null;
  }

  /** Color fijo del canal, atenuado si hay otro segmento activo. */
  private colorSegmento(indice: number): string {
    const fila = this.filas()[indice];
    if (!fila) return 'transparent';
    const activo = this.activo();
    return activo !== null && activo !== indice ? conAlfa(fila.color, ATENUADO) : fila.color;
  }

  private configuracion(): ChartConfiguration<'doughnut'> {
    const filas = this.filas();
    return {
      type: 'doughnut',
      data: {
        labels: filas.map(fila => fila.nombre),
        datasets: [
          {
            data: filas.map(fila => fila.cantidad),
            backgroundColor: contexto => this.colorSegmento(contexto.dataIndex),
            hoverBackgroundColor: contexto => this.colorSegmento(contexto.dataIndex),
            borderWidth: 0,
            spacing: SEPARACION,
            hoverOffset: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        animation: this.fabrica.movimientoReducido() ? false : { duration: 400 },
        layout: { padding: ENGROSE },
        // El centro y la leyenda ya dicen el valor: sin tooltip encima.
        plugins: { tooltip: { enabled: false } },
        onHover: (_evento, elementos) => this.activo.set(elementos[0]?.index ?? null),
      },
      plugins: [engrosarActivo(() => this.activo())],
    };
  }
}
