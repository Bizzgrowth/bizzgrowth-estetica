import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { IconoComponent, NombreIcono } from '../icono/icono.component';

/**
 * Estado vacío con ilustración de trazo y, cuando aplica, la acción que saca al
 * usuario del vacío. Sirve para tres casos distintos, que no deben confundirse:
 * no hay nada todavía, la búsqueda no encontró nada, o algo falló.
 */
@Component({
  selector: 'app-estado-vacio',
  standalone: true,
  imports: [IconoComponent, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="vacio" [class.vacio--error]="variante === 'error'">
      <span class="vacio__ilustracion">
        <app-icono [nombre]="icono" [tamanoIcono]="34" />
      </span>
      <p class="vacio__titulo">{{ titulo }}</p>
      @if (descripcion) {
        <p class="vacio__descripcion">{{ descripcion }}</p>
      }
      @if (textoAccion) {
        <button matButton="filled" type="button" (click)="accion.emit()">
          {{ textoAccion }}
        </button>
      }
    </div>
  `,
  styles: [
    `
      .vacio {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: var(--crm-e3);
        padding: var(--crm-e7) var(--crm-e4);
        text-align: center;
      }
      .vacio__ilustracion {
        display: grid;
        place-items: center;
        width: 4.5rem;
        height: 4.5rem;
        border-radius: 50%;
        background-color: var(--crm-acento-suave);
        color: var(--crm-acento);
        margin-bottom: var(--crm-e1);
      }
      .vacio--error .vacio__ilustracion {
        background-color: var(--crm-error-fondo);
        color: var(--crm-error);
      }
      .vacio__titulo {
        margin: 0;
        font-size: 1rem;
        font-weight: 600;
        color: var(--crm-texto);
      }
      .vacio__descripcion {
        margin: 0;
        max-width: 26rem;
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--crm-texto-suave);
      }
    `,
  ],
})
export class EstadoVacioComponent {
  @Input() icono: NombreIcono = 'sin-datos';
  @Input({ required: true }) titulo = '';
  @Input() descripcion = '';
  @Input() textoAccion = '';
  @Input() variante: 'normal' | 'error' = 'normal';

  @Output() accion = new EventEmitter<void>();
}
