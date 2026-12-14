import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { textoMomento, type Momento } from './metricas';

/**
 * Etiqueta pequeña de cada tarjeta del Dashboard: «Últimos N días» si la cifra
 * depende del periodo elegido, o «Ahora» (en verde) si es el estado actual y
 * no cambia con el periodo.
 */
@Component({
  selector: 'app-marca-tiempo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="marca" [class.marca--ahora]="ahora()" data-marca>{{ texto() }}</span>`,
  styles: [
    `
      :host {
        display: inline-flex;
        flex: none;
      }
      .marca {
        display: inline-flex;
        align-items: center;
        gap: var(--crm-e1);
        padding: 0.125rem var(--crm-e2);
        border-radius: var(--crm-radio-pildora);
        background-color: var(--crm-fondo-claro);
        font-size: 0.75rem;
        font-weight: 600;
        line-height: 1.4;
        white-space: nowrap;
        color: var(--crm-texto-suave);
      }
      .marca--ahora {
        background-color: var(--crm-exito-fondo);
        color: var(--crm-exito);
      }
      /* El punto de «Ahora» acompaña al texto; el color no es lo único que lo distingue. */
      .marca--ahora::before {
        content: '';
        width: 0.375rem;
        height: 0.375rem;
        border-radius: 50%;
        background-color: currentColor;
      }
    `,
  ],
})
export class MarcaTiempoComponent {
  readonly momento = input.required<Momento>();

  readonly ahora = computed(() => this.momento() === 'ahora');
  readonly texto = computed(() => textoMomento(this.momento()));
}
