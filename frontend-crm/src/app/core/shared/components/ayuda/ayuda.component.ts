import { FocusMonitor } from '@angular/cdk/a11y';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, inject, input, signal, viewChild } from '@angular/core';
import { MatTooltip, MatTooltipModule, type TooltipPosition } from '@angular/material/tooltip';

/**
 * Ayuda contextual: un «i» pequeño al lado del nombre de un campo o de un
 * grupo de campos, que explica un concepto que no se entiende solo («plazo de
 * respuesta», «Revisor») o una regla que afecta lo que se elige («vacío usa lo
 * del servidor»). Regla del usuario: solo junto a inputs y solo
 * en algunos; nunca en columnas, tablas ni en el dashboard, y nunca en lo
 * obvio (nombre, correo, buscar).
 *
 * Va al lado del `<label>`, no dentro: dentro, el lector de pantalla sumaría
 * «Más información sobre…» al nombre del campo.
 *
 *   <div class="flex flex-center">
 *     <label for="x">Plazo de respuesta</label>
 *     <app-ayuda tema="el plazo de respuesta" texto="…" />
 *   </div>
 *
 * Se apoya en `matTooltip` (posición, overlay que no se corta dentro de
 * diálogos, `aria-describedby` con el texto y cierre con Escape), con el
 * aspecto común de los tooltips del CRM (`styles/settings/_material.scss`).
 * Lo que se añade aquí es lo que `matTooltip` no hace solo:
 * - **Toque:** en una pantalla táctil no hay hover. Tocar el «i» abre el texto
 *   y volver a tocarlo (o tocar fuera) lo cierra.
 * - **Clic con mouse:** siempre muestra; el hover ya lo había abierto y un clic
 *   que lo cerrara parecería un fallo.
 * - **Teclado:** al enfocar con Tab se abre (lo hace `matTooltip`); Enter o
 *   espacio lo alternan y Escape lo cierra sin cerrar el diálogo que lo contiene.
 *   Un foco puesto por código (el `autoFocus` de un diálogo) no lo abre.
 *
 * El botón no tiene texto visible: no cambia el texto del título donde va.
 * Su nombre accesible es «Más información sobre {tema}».
 */
@Component({
  selector: 'app-ayuda',
  standalone: true,
  imports: [MatTooltipModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:pointerdown)': 'tocarFuera($event)',
  },
  template: `
    <button
      #pista="matTooltip"
      type="button"
      class="ayuda__boton"
      data-ayuda
      [attr.aria-label]="etiqueta()"
      [matTooltip]="texto()"
      [matTooltipPosition]="posicion()"
      matTooltipClass="crm-tooltip-ayuda"
      matTooltipTouchGestures="off"
      (click)="alternar($event)"
      (keydown.escape)="cerrarConEscape($event)"
      (mouseenter)="abierto.set(true)"
      (mouseleave)="abierto.set(false)"
    >
      <svg class="ayuda__icono" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
        <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" stroke-width="1.5" />
        <path d="M8 7.25v4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
        <circle cx="8" cy="4.9" r="0.95" fill="currentColor" />
      </svg>
    </button>
  `,
  styleUrl: './ayuda.component.scss',
})
export class AyudaComponent {
  private host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** El texto de ayuda: corto, tuteando y sin jerga. */
  readonly texto = input.required<string>();
  /** De qué se habla, para el nombre del botón: «Más información sobre {tema}». */
  readonly tema = input('');
  readonly posicion = input<TooltipPosition>('above');

  private readonly pista = viewChild.required<MatTooltip>('pista');
  private readonly boton = viewChild.required('pista', { read: ElementRef<HTMLButtonElement> });

  /**
   * Si el texto está abierto, llevado aquí y no leído de `MatTooltip`: su
   * `_isTooltipVisible()` es interno y puede cambiar al actualizar Material.
   * Se actualiza cuando este componente abre o cierra y cuando `matTooltip`
   * lo hace por su cuenta con las mismas reglas: hover del mouse y foco con
   * teclado (se sigue con el mismo `FocusMonitor` que usa él).
   */
  readonly abierto = signal(false);

  constructor() {
    const focos = inject(FocusMonitor);
    const destruir = inject(DestroyRef);
    afterNextRender(() => {
      const boton = this.boton().nativeElement;
      const suscripcion = focos.monitor(boton).subscribe(origen => {
        if (origen === 'keyboard') this.abierto.set(true);
        else if (origen === null) this.abierto.set(false);
      });
      destruir.onDestroy(() => {
        suscripcion.unsubscribe();
        focos.stopMonitoring(boton);
      });
    });
  }

  etiqueta(): string {
    const tema = this.tema().trim();
    return tema ? `Más información sobre ${tema}` : 'Más información';
  }

  /** ¿Se ve el texto ahora? (también para las pruebas). */
  visible(): boolean {
    return this.abierto();
  }

  private abrir(): void {
    this.pista().show(0);
    this.abierto.set(true);
  }

  private cerrar(): void {
    this.pista().hide(0);
    this.abierto.set(false);
  }

  /**
   * Toque o teclado: abre y cierra. Mouse: siempre abre (el hover ya lo había
   * abierto; cerrarlo con el clic parecería un fallo). `pointerType` llega
   * vacío con Enter o espacio, y `mouse` con el ratón.
   */
  alternar(evento: MouseEvent): void {
    const conMouse = (evento as PointerEvent).pointerType === 'mouse';
    if (this.visible() && !conMouse) this.cerrar();
    else this.abrir();
  }

  /** Escape cierra la ayuda y no llega al diálogo de alrededor; si ya estaba cerrada, sigue su camino. */
  cerrarConEscape(evento: Event): void {
    if (!this.visible()) return;
    evento.stopPropagation();
    this.cerrar();
  }

  /** En táctil no hay `mouseleave`: tocar fuera del «i» la cierra. */
  tocarFuera(evento: Event): void {
    if (!this.visible()) return;
    const objetivo = evento.target as Node | null;
    if (objetivo && this.host.nativeElement.contains(objetivo)) return;
    this.cerrar();
  }
}
