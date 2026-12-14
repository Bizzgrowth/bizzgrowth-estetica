import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { IconoComponent, type NombreIcono } from '../../../core/shared/components/icono/icono.component';
import type { TonoInicio } from './inicio-datos';

/**
 * Cifra principal del Inicio (referencia de diseño): un anillo de progreso del color de la tarjeta con su ícono al
 * centro, el número grande y una línea que dice qué es. El anillo siempre mide algo real (lo dice `textoAnillo`, que
 * es también lo que oye el lector de pantalla); sin proporción, el anillo queda como pista vacía.
 */
@Component({
  selector: 'app-anillo-kpi',
  standalone: true,
  imports: [IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <article class="crm-tarjeta kpi" [attr.data-tono]="tono()" [attr.aria-busy]="cargando()">
      <div
        class="kpi__anillo"
        role="img"
        [attr.aria-label]="textoAnillo() || null"
        [attr.title]="textoAnillo() || null"
      >
        <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false">
          <circle class="kpi__pista" cx="32" cy="32" r="27" />
          @if (porcentaje() !== null) {
            <circle
              class="kpi__arco"
              cx="32"
              cy="32"
              r="27"
              [attr.stroke-dasharray]="arco() + ' ' + circunferencia"
              transform="rotate(-90 32 32)"
            />
          }
        </svg>
        <span class="kpi__icono"><app-icono [nombre]="icono()" [tamanoIcono]="20" /></span>
      </div>
      <div class="kpi__textos">
        @if (cargando()) {
          <span class="crm-skeleton kpi__esqueleto kpi__esqueleto--valor" aria-hidden="true" data-esqueleto></span>
          <span class="crm-skeleton kpi__esqueleto" aria-hidden="true"></span>
        } @else {
          <p class="kpi__valor crm-cifra" data-valor>{{ valor() ?? '—' }}</p>
          <p class="kpi__rotulo">{{ rotulo() }}</p>
          <ng-content />
        }
      </div>
    </article>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      .kpi {
        --tono: var(--crm-tono-azul);
        --tono-fondo: var(--crm-tono-azul-fondo);
        --tono-texto: var(--crm-tono-azul-texto);
        display: flex;
        align-items: center;
        gap: 1rem;
        height: 100%;
        padding: 1.125rem 1.25rem;
        box-sizing: border-box;
      }
      .kpi[data-tono='teal'] { --tono: var(--crm-tono-teal); --tono-fondo: var(--crm-tono-teal-fondo); --tono-texto: var(--crm-tono-teal-texto); }
      .kpi[data-tono='ambar'] { --tono: var(--crm-tono-ambar); --tono-fondo: var(--crm-tono-ambar-fondo); --tono-texto: var(--crm-tono-ambar-texto); }
      .kpi[data-tono='verde'] { --tono: var(--crm-tono-verde); --tono-fondo: var(--crm-tono-verde-fondo); --tono-texto: var(--crm-tono-verde-texto); }
      .kpi[data-tono='morado'] { --tono: var(--crm-tono-morado); --tono-fondo: var(--crm-tono-morado-fondo); --tono-texto: var(--crm-tono-morado-texto); }
      .kpi[data-tono='rosa'] { --tono: var(--crm-tono-rosa); --tono-fondo: var(--crm-tono-rosa-fondo); --tono-texto: var(--crm-tono-rosa-texto); }
      .kpi__anillo {
        position: relative;
        flex: none;
        width: 4rem;
        height: 4rem;
      }
      .kpi__anillo svg {
        width: 100%;
        height: 100%;
        display: block;
      }
      .kpi__pista {
        fill: none;
        stroke: var(--tono-fondo);
        stroke-width: 6;
      }
      .kpi__arco {
        fill: none;
        stroke: var(--tono);
        stroke-width: 6;
        stroke-linecap: round;
        transition: stroke-dasharray 600ms cubic-bezier(0.2, 0, 0.2, 1);
      }
      .kpi__icono {
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        color: var(--tono-texto);
      }
      .kpi__icono app-icono {
        display: grid;
        place-items: center;
        width: 2.25rem;
        height: 2.25rem;
        border-radius: 50%;
        background-color: var(--tono-fondo);
      }
      .kpi__textos {
        min-width: 0;
        flex: 1;
      }
      .kpi__valor {
        margin: 0;
        font-size: 1.875rem;
        font-weight: 700;
        line-height: 1.1;
        letter-spacing: -0.02em;
        color: var(--crm-texto-titulo);
      }
      .kpi__rotulo {
        margin: 0.25rem 0 0;
        font-size: 0.8125rem;
        line-height: 1.35;
        color: var(--crm-texto-tenue);
      }
      .kpi__esqueleto {
        display: block;
        height: 0.875rem;
        width: 80%;
        margin-top: 0.5rem;
      }
      .kpi__esqueleto--valor {
        height: 1.75rem;
        width: 40%;
        margin-top: 0;
      }
      @media (prefers-reduced-motion: reduce) {
        .kpi__arco {
          transition: none;
        }
      }
    `,
  ],
})
export class AnilloKpiComponent {
  readonly tono = input<TonoInicio>('azul');
  readonly icono = input.required<NombreIcono>();
  /** El número ya formateado; `null` = no hay dato (se ve «—»). */
  readonly valor = input<string | null>(null);
  readonly rotulo = input.required<string>();
  /** Proporción que pinta el anillo, de 0 a 100; `null` = sin proporción. */
  readonly porcentaje = input<number | null>(null);
  /** Qué mide el anillo, en palabras («75 % de las citas de hoy ya confirmaron»). */
  readonly textoAnillo = input('');
  readonly cargando = input(false);

  readonly circunferencia = 2 * Math.PI * 27;
  readonly arco = computed(() => {
    const porcentaje = Math.max(0, Math.min(100, this.porcentaje() ?? 0));
    return ((porcentaje / 100) * this.circunferencia).toFixed(2);
  });
}
