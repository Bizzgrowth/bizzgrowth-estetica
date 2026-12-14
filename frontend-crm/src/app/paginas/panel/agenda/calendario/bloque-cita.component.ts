import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, output } from '@angular/core';
import { MatTooltipModule } from '@angular/material/tooltip';
import { estadoVisualCita, type CitaCalendario } from '@bizzgrowth-crm/contratos';
import { ETIQUETA_ESTADO_VISUAL, ETIQUETA_TIPO_CITA, horaCortaNegocio, nombreClienteVisible } from './geometria';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';

/** Duración hasta la que todo el bloque va en una sola línea: en 30 minutos (29 px) no caben tres. */
export const MINUTOS_UNA_LINEA = 30;

/**
 * Una cita en el calendario de la agenda.
 *
 * Es un botón que llena el contenedor que le da la rejilla (top y alto los
 * pone ella). El color dice el tipo (fondo claro y franja izquierda de 4 px)
 * y la forma dice el estado, calculado con `estadoVisualCita` porque «sin
 * llegar» depende del reloj y no se guarda:
 * - por confirmar: borde punteado;
 * - confirmada: sin marcas;
 * - en atención: punto verde y sombra suave;
 * - atendida: atenuada, con un check;
 * - sin llegar y no asistió: borde y rótulo en rojo.
 *
 * En la vista Día el estado va escrito en una etiqueta; en la Semana, donde
 * la columna es estrecha, solo un punto de color y el detalle en la ayuda.
 * El color nunca es la única pista: el estado también va en el aria-label.
 */
@Component({
  selector: 'app-bloque-cita',
  standalone: true,
  imports: [NgTemplateOutlet, MatTooltipModule, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      type="button"
      [class]="clases()"
      [attr.aria-label]="etiquetaAccesible()"
      [matTooltip]="detalle()"
      matTooltipShowDelay="300"
      matTooltipPosition="above"
      (click)="abrir.emit(cita())"
    >
      @if (modo() === 'semana') {
        <span class="bloque__punto" aria-hidden="true"></span>
      } @else if (estado() === 'en_atencion') {
        <span class="bloque__activo" aria-hidden="true"></span>
      }
      @if (corta()) {
        <span class="bloque__renglon bloque__renglon--unico" aria-hidden="true">
          <span class="bloque__hora crm-cifra">{{ rango() }}</span>
          <ng-container *ngTemplateOutlet="nombre" />
          <span class="bloque__tipo">{{ tipo() }}</span>
          @if (modo() === 'dia') {
            <span class="bloque__etiqueta">{{ etiquetaEstado() }}</span>
          }
        </span>
      } @else {
        <span class="bloque__renglon" aria-hidden="true">
          <span class="bloque__hora crm-cifra">{{ rango() }}</span>
          @if (modo() === 'dia') {
            <span class="bloque__etiqueta">{{ etiquetaEstado() }}</span>
          }
        </span>
        <span class="bloque__renglon" aria-hidden="true">
          <ng-container *ngTemplateOutlet="nombre" />
        </span>
        <span class="bloque__renglon" aria-hidden="true">
          <span class="bloque__tipo">{{ tipo() }}</span>
        </span>
      }
    </button>

    <ng-template #nombre>
      @if (estado() === 'atendida') {
        <svg class="bloque__check" viewBox="0 0 16 16" width="12" height="12" focusable="false">
          <path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      }
      @if (cita().notaBloqueo) {
        <app-icono class="bloque__revisar" nombre="alerta" [tamanoIcono]="12" />
      }
      <strong class="bloque__cliente">{{ cliente() }}</strong>
    </ng-template>
  `,
  styles: [
    `
      :host {
        display: block;
        height: 100%;
        min-width: 0;
        /* El ancho del bloque decide qué cabe: con varias columnas, primero el nombre. */
        container-type: inline-size;
      }
      .bloque {
        /* Cada tipo pone su fondo y su franja; el estado cambia el borde. */
        --fondo: var(--crm-cita-asesoria-fondo, #eef4ff);
        --franja: var(--crm-cita-asesoria-franja, #3b82f6);
        --estado: var(--crm-acento, #3b82f6);
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 0.0625rem;
        box-sizing: border-box;
        width: 100%;
        height: 100%;
        margin: 0;
        padding: 0.125rem 0.375rem 0.125rem 0.4375rem;
        overflow: hidden;
        border: 1px solid transparent;
        border-left: 4px solid var(--franja);
        border-radius: 6px;
        background-color: var(--fondo);
        color: var(--crm-agenda-texto, #2e3140);
        font: inherit;
        font-size: 0.75rem;
        line-height: 1.3;
        text-align: left;
        cursor: pointer;
        transition: box-shadow var(--crm-transicion, 180ms ease);
      }
      .bloque:hover {
        box-shadow: var(--crm-sombra-m);
      }
      .bloque:focus-visible {
        outline: 2px solid var(--crm-acento, #3b82f6);
        outline-offset: 1px;
      }

      /* Tipos: los colores que dio el usuario. */
      .bloque--servicio {
        --fondo: var(--crm-cita-servicio-fondo, #eef4ff);
        --franja: var(--crm-cita-servicio-franja, #3b82f6);
      }
      .bloque--control {
        --fondo: var(--crm-cita-control-fondo, #e8f7f9);
        --franja: var(--crm-cita-control-franja, #6b6f7e);
      }

      /* Estados. La franja izquierda sigue diciendo el tipo; el estado va en los otros tres bordes. */
      .bloque--por_confirmar {
        /* Por confirmar: fondo ámbar pastel, borde punteado y la etiqueta en ámbar hondo (contraste AA). */
        --fondo: var(--crm-tono-ambar-fondo);
        --estado: var(--crm-agenda-por-confirmar, #8e5400);
        color: var(--crm-texto);
        border-top: 1px dashed var(--estado);
        border-right: 1px dashed var(--estado);
        border-bottom: 1px dashed var(--estado);
      }
      /* Se dejó dentro de un bloqueo de su profesional: un contorno de aviso hasta que alguien la gestione. */
      .bloque--revisar {
        outline: 0.125rem solid var(--crm-aviso);
        outline-offset: -0.125rem;
      }
      .bloque__revisar {
        display: inline-flex;
        flex: none;
        color: var(--crm-aviso);
      }
      .bloque--en_atencion {
        --estado: var(--crm-agenda-en-atencion, #2f6fd6);
        box-shadow: 0 2px 8px color-mix(in srgb, var(--crm-acento-marca) 22%, transparent);
      }
      .bloque--atendida {
        --estado: var(--crm-neutro, #6b6f7e);
        opacity: 0.6;
      }
      .bloque--sin_llegar,
      .bloque--no_asistio {
        --estado: var(--crm-agenda-sin-llegar, #8e5400);
        border-top: 1px solid var(--estado);
        border-right: 1px solid var(--estado);
        border-bottom: 1px solid var(--estado);
      }

      .bloque__renglon {
        display: flex;
        align-items: center;
        gap: 0.25rem;
        min-width: 0;
        white-space: nowrap;
      }
      .bloque__renglon--unico {
        height: 100%;
      }
      .bloque__hora {
        flex: none;
        color: var(--crm-agenda-texto-suave, #6b6f7e);
      }
      .bloque__cliente {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        font-size: 0.8125rem;
        font-weight: 700;
      }
      .bloque__tipo {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        color: var(--crm-agenda-texto-suave, #6b6f7e);
      }
      .bloque__check {
        flex: none;
        color: var(--crm-agenda-en-atencion, #2f6fd6);
      }
      /* Etiqueta del estado (vista Día): texto en el color del estado sobre blanco. */
      .bloque__etiqueta {
        flex: none;
        margin-left: auto;
        padding: 0 0.3125rem;
        border-radius: 999px;
        background-color: rgba(255, 255, 255, 0.85);
        color: var(--estado);
        font-size: 0.75rem;
        font-weight: 600;
        line-height: 1.4;
      }
      .bloque--confirmada .bloque__etiqueta {
        color: var(--crm-agenda-texto-suave, #6b6f7e);
      }
      /* Punto del estado (vista Semana) y punto de «en atención» (vista Día). */
      .bloque__punto,
      .bloque__activo {
        position: absolute;
        top: 0.25rem;
        right: 0.25rem;
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 50%;
        background-color: var(--estado);
        box-shadow: 0 0 0 2px var(--fondo);
      }
      .bloque__activo {
        background-color: var(--crm-agenda-en-atencion, #2f6fd6);
      }
      .bloque--semana {
        padding-right: 0.875rem;
      }
      /* La recién agendada: un anillo del color de la marca que late dos veces. */
      .bloque--resaltada {
        outline: 0.1875rem solid var(--crm-acento, #3b82f6);
        outline-offset: 0.0625rem;
        animation: latido 0.9s ease-in-out 2;
      }
      @keyframes latido {
        50% {
          outline-offset: 0.25rem;
        }
      }
      /* En una sola línea manda el nombre: el tipo ya lo dice el color (y la leyenda); con poco ancho, también el
         estado pasa a la ayuda (el borde punteado sigue diciendo «por confirmar»). */
      @container (max-width: 24rem) {
        .bloque__renglon--unico .bloque__tipo {
          display: none;
        }
      }
      @container (max-width: 17rem) {
        .bloque__renglon--unico .bloque__etiqueta {
          display: none;
        }
      }
      @container (max-width: 8rem) {
        .bloque__renglon--unico .bloque__hora {
          display: none;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .bloque {
          transition: none;
        }
        .bloque--resaltada {
          animation: none;
        }
      }
    `,
  ],
})
export class BloqueCitaComponent {
  readonly cita = input.required<CitaCalendario>();
  readonly modo = input<'dia' | 'semana'>('dia');
  /** Reloj de la página: de él depende «sin llegar». Lo pasa la rejilla para que todas las citas usen el mismo. */
  readonly ahora = input<Date>(new Date());
  /** La cita recién agendada: un borde que se nota unos segundos y la rejilla la trae a la vista. */
  readonly resaltada = input(false);

  readonly abrir = output<CitaCalendario>();

  private readonly elemento = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    effect(() => {
      if (!this.resaltada()) return;
      // Después de pintarse: la rejilla puede estar desplazada a otra hora.
      queueMicrotask(() => this.elemento.nativeElement.scrollIntoView?.({ block: 'center', behavior: 'smooth' }));
    });
  }

  readonly estado = computed(() => estadoVisualCita(this.cita(), this.ahora()));
  readonly etiquetaEstado = computed(() => ETIQUETA_ESTADO_VISUAL[this.estado()]);
  readonly tipo = computed(() => ETIQUETA_TIPO_CITA[this.cita().tipo] ?? this.cita().tipo);

  readonly duracionMinutos = computed(() => (Date.parse(this.cita().fin) - Date.parse(this.cita().inicio)) / 60_000);
  readonly corta = computed(() => this.duracionMinutos() <= MINUTOS_UNA_LINEA);

  /** «9:00–9:30» en hora del negocio; corto porque el bloque es estrecho. */
  readonly rango = computed(() => `${horaCortaNegocio(this.cita().inicio)}–${horaCortaNegocio(this.cita().fin)}`);

  readonly clases = computed(
    () =>
      `bloque bloque--${this.cita().tipo} bloque--${this.estado()} bloque--${this.modo()}${this.corta() ? ' bloque--corta' : ''}${this.cita().notaBloqueo ? ' bloque--revisar' : ''}${this.resaltada() ? ' bloque--resaltada' : ''}`,
  );

  /** El nombre, o «Cliente» si la API no lo manda (sin `cliente:leer` sobre ella). */
  readonly cliente = computed(() => nombreClienteVisible(this.cita()));

  readonly etiquetaAccesible = computed(
    () => `${this.rango()}, ${this.cliente()}, ${this.tipo()}, ${this.etiquetaEstado()}${this.cita().notaBloqueo ? `, ${this.cita().notaBloqueo}` : ''}`,
  );

  /** Todo lo de la cita en una línea, para la ayuda al pasar el ratón (el bloque puede no tener espacio para todo). */
  readonly detalle = computed(() => {
    const partes = [this.rango(), this.cliente(), this.tipo(), this.etiquetaEstado()];
    const revisar = this.cita().notaBloqueo;
    if (revisar) partes.push(revisar);
    const motivo = this.cita().motivo?.trim();
    if (motivo) partes.push(motivo);
    return partes.join(' · ');
  });
}

