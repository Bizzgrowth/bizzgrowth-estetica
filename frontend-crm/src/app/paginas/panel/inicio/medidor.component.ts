import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

let siguiente = 0;

/**
 * Medidor semicircular (referencia de diseño): un arco de fondo y otro del acento hasta el porcentaje, con la cifra
 * grande al centro. Es SVG puro: no necesita Chart.js. La cifra y el texto los lee el lector de pantalla.
 */
@Component({
  selector: 'app-medidor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="medidor" role="img" [attr.aria-label]="porcentaje() + ' % ' + rotulo()">
      <svg viewBox="0 0 200 112" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient [attr.id]="idDegradado" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="var(--crm-acento)" />
            <stop offset="100%" stop-color="var(--crm-acento-marca)" />
          </linearGradient>
        </defs>
        <path class="medidor__pista" d="M 16 100 A 84 84 0 0 1 184 100" pathLength="100" />
        @if (porcentaje() > 0) {
          <path
            class="medidor__arco"
            d="M 16 100 A 84 84 0 0 1 184 100"
            pathLength="100"
            [attr.stroke]="'url(#' + idDegradado + ')'"
            [attr.stroke-dasharray]="porcentaje() + ' 100'"
          />
        }
      </svg>
      <div class="medidor__centro">
        <span class="medidor__valor crm-cifra" data-medidor>{{ porcentaje() }}<small>%</small></span>
        <span class="medidor__rotulo">{{ rotulo() }}</span>
      </div>
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .medidor {
        position: relative;
        max-width: 15rem;
        margin: 0 auto;
      }
      svg {
        display: block;
        width: 100%;
        height: auto;
      }
      .medidor__pista,
      .medidor__arco {
        fill: none;
        stroke-width: 16;
        stroke-linecap: round;
      }
      .medidor__pista {
        stroke: var(--crm-acento-suave);
      }
      .medidor__arco {
        transition: stroke-dasharray 700ms cubic-bezier(0.2, 0, 0.2, 1);
      }
      .medidor__centro {
        position: absolute;
        left: 0;
        right: 0;
        bottom: 0;
        display: flex;
        flex-direction: column;
        align-items: center;
      }
      .medidor__valor {
        font-size: 2.125rem;
        font-weight: 700;
        line-height: 1;
        letter-spacing: -0.02em;
        color: var(--crm-texto-titulo);
      }
      .medidor__valor small {
        font-size: 1.125rem;
        font-weight: 600;
        margin-left: 0.125rem;
      }
      .medidor__rotulo {
        margin-top: 0.25rem;
        font-size: 0.75rem;
        color: var(--crm-texto-tenue);
      }
      @media (prefers-reduced-motion: reduce) {
        .medidor__arco {
          transition: none;
        }
      }
    `,
  ],
})
export class MedidorComponent {
  /** De 0 a 100. */
  readonly valor = input.required<number>();
  readonly rotulo = input('');

  readonly porcentaje = computed(() => Math.round(Math.max(0, Math.min(100, this.valor()))));
  readonly idDegradado = `medidor-degradado-${++siguiente}`;
}
