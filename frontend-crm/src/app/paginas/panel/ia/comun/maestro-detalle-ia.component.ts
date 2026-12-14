import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  TemplateRef,
  contentChild,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { MatDialog, type MatDialogRef } from '@angular/material/dialog';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';

/** Por debajo de este ancho (del propio bloque, en rem) la lista ocupa todo y el detalle se abre encima. */
const ANCHO_LADO_A_LADO_REM = 44;

/**
 * Lista + detalle de una sección de la IA (protocolos, datos para agendar, conocimiento…).
 *
 * - Con espacio: la lista a la izquierda, con su propio desplazamiento, y el detalle a la derecha, pegado arriba y
 *   siempre a la vista. Elegir otro elemento nunca obliga a subir ni a bajar.
 * - Angosto (celular): la lista ocupa todo y el detalle se abre encima, con «Volver», por el servicio común de
 *   diálogos (misma escala de capas y foco atrapado que el resto del panel).
 *
 * La sección pone su lista como contenido y el detalle en `<ng-template #detalleIa>`; `abierto` dice si hay algo
 * elegido y `cerrar` avisa cuando la persona vuelve a la lista.
 */
@Component({
  selector: 'app-maestro-detalle-ia',
  standalone: true,
  imports: [NgTemplateOutlet, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './maestro-detalle-ia.scss',
  host: { '[class.ia-md--angosto]': 'angosto()' },
  template: `
    <div class="ia-md" [class.ia-md--abierto]="abierto()">
      <div class="ia-md__maestro" data-maestro-ia>
        <ng-content />
      </div>
      @if (!angosto()) {
        <div class="ia-md__detalle" data-detalle-ia>
          @if (abierto() && detalle(); as plantilla) {
            <ng-container [ngTemplateOutlet]="plantilla" />
          } @else {
            <div class="crm-tarjeta ia-md__vacio" data-detalle-vacio>
              <p>{{ textoVacio() }}</p>
            </div>
          }
        </div>
      }
    </div>

    <ng-template #capa>
      <div class="ia-md-capa" data-capa-detalle-ia>
        <div class="ia-md-capa__barra">
          <button type="button" class="ia-md-capa__volver" data-volver (click)="volver()">
            <app-icono nombre="volver" [tamanoIcono]="16" /> Volver
          </button>
        </div>
        <div class="ia-md-capa__cuerpo">
          @if (detalle(); as plantilla) {
            <ng-container [ngTemplateOutlet]="plantilla" />
          }
        </div>
      </div>
    </ng-template>
  `,
})
export class MaestroDetalleIaComponent {
  private readonly dialogo = inject(MatDialog);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Hay un elemento elegido (o uno nuevo en edición). */
  readonly abierto = input(false);
  /** Lo que se lee a la derecha mientras no hay nada elegido. */
  readonly textoVacio = input('Elige un elemento de la lista para verlo o cambiarlo.');
  /** La persona volvió a la lista (botón «Volver», Escape o clic fuera de la capa). */
  readonly cerrar = output<void>();

  readonly detalle = contentChild<TemplateRef<unknown>>('detalleIa');
  private readonly capa = viewChild.required<TemplateRef<unknown>>('capa');

  /** El bloque no tiene ancho para la lista y el detalle lado a lado. */
  readonly angosto = signal(false);
  private referencia: MatDialogRef<unknown> | null = null;

  constructor() {
    const observador = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.medir());
    observador?.observe(this.host.nativeElement);
    this.medir();
    inject(DestroyRef).onDestroy(() => {
      observador?.disconnect();
      this.referencia?.close();
    });

    // En angosto, el detalle abierto va encima; al cerrarlo (o al ganar ancho) se quita la capa.
    effect(() => {
      const enCapa = this.angosto() && this.abierto();
      untracked(() => (enCapa ? this.abrirCapa() : this.cerrarCapa()));
    });
  }

  volver(): void {
    this.cerrarCapa();
    this.cerrar.emit();
  }

  private medir(): void {
    const ancho = this.host.nativeElement.getBoundingClientRect().width;
    if (ancho === 0) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    this.angosto.set(ancho < ANCHO_LADO_A_LADO_REM * rem);
  }

  private abrirCapa(): void {
    if (this.referencia) return;
    const referencia = this.dialogo.open(this.capa(), {
      panelClass: ['crm-panel-lateral', 'ia-md-dialogo'],
      position: { right: '0', top: '0' },
      width: '100vw',
      maxWidth: '100vw',
      height: '100%',
      autoFocus: 'first-tabbable',
      restoreFocus: true,
      ariaLabel: 'Detalle',
    });
    this.referencia = referencia;
    referencia.afterClosed().subscribe(() => {
      if (this.referencia !== referencia) return;
      this.referencia = null;
      // Cerrada con Escape o clic fuera: vuelve a la lista.
      if (this.abierto()) this.cerrar.emit();
    });
  }

  private cerrarCapa(): void {
    const referencia = this.referencia;
    this.referencia = null;
    referencia?.close();
  }
}
