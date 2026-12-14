import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { LIMITES_IA, type FranjaIa } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { NOMBRE_DIA } from '../vistas-ia';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Problema de una franja, o null si está bien (mismas reglas que el validador del contrato). */
export function problemaFranja(f: FranjaIa): string | null {
  if (!HORA.test(f.desde) || !HORA.test(f.hasta)) return 'Escribe las dos horas.';
  if (f.hasta <= f.desde) return '«Hasta» debe ser después de «desde».';
  return null;
}

/**
 * Franjas por día y hora del negocio (horario de un responsable o atención del
 * agente por franjas). De 1 a 21, con «hasta» después de «desde».
 */
@Component({
  selector: 'app-franjas-ia',
  // El `id` es del campo de dentro: si quedara también en la etiqueta del componente habría dos
  // elementos con el mismo id y el `<label for>` apuntaría al equivocado.
  host: { '[attr.id]': 'null' },
  standalone: true,
  imports: [SELECTOR_CRM, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './comun-ia.scss',
  template: `
    <div class="campo">
      <span class="campo__etiqueta" [id]="id() + '-titulo'">{{ etiqueta() }}</span>
      @if (franjas().length === 0) {
        <p class="ia-suave" data-sin-franjas>Sin franjas todavía.</p>
      } @else {
        <ul class="ia-lista ia-franjas" [attr.aria-labelledby]="id() + '-titulo'">
          @for (f of franjas(); track $index; let i = $index) {
            <!-- F7: cada control en su caja, todos del mismo alto y alineados en columnas; en angosto, el día arriba y las horas debajo. -->
            <li class="ia-fila ia-franja" [attr.data-franja]="i">
              <label class="ia-oculto" [for]="id() + '-dia-' + i">Día</label>
              <span class="campo__caja ia-franja__dia">
                <app-selector [valor]="f.dia" class="campo__input" [id]="id() + '-dia-' + i" [disabled]="soloLectura()" (cambio)="cambiar(i, { dia: +$event })">
                  @for (nombre of dias; track $index; let d = $index) {
                    <app-opcion [value]="d">{{ nombre }}</app-opcion>
                  }
                </app-selector>
              </span>
              <label class="ia-oculto" [for]="id() + '-desde-' + i">Desde</label>
              <span class="campo__caja ia-franja__hora">
                <input class="campo__input" type="time" [id]="id() + '-desde-' + i" [value]="f.desde" [readOnly]="soloLectura()" (change)="cambiar(i, { desde: $any($event.target).value })" />
              </span>
              <span aria-hidden="true">a</span>
              <label class="ia-oculto" [for]="id() + '-hasta-' + i">Hasta</label>
              <span class="campo__caja ia-franja__hora">
                <input class="campo__input" type="time" [id]="id() + '-hasta-' + i" [value]="f.hasta" [readOnly]="soloLectura()" (change)="cambiar(i, { hasta: $any($event.target).value })" />
              </span>
              @if (!soloLectura()) {
                <button type="button" class="ia-icono-boton" [attr.aria-label]="'Quitar la franja ' + (i + 1)" (click)="quitar(i)">
                  <app-icono nombre="eliminar" [tamanoIcono]="16" />
                </button>
              }
            </li>
            @if (problemas()[i]; as p) {
              <li class="campo__error" role="alert" [attr.data-error-franja]="i">{{ p }}</li>
            }
          }
        </ul>
      }
      @if (!soloLectura()) {
        <div>
          <button type="button" class="ia-boton ia-boton--suave" data-agregar-franja [disabled]="franjas().length >= maximo" (click)="agregar()">
            <app-icono nombre="mas" [tamanoIcono]="14" /> Agregar franja
          </button>
        </div>
      }
    </div>
  `,
})
export class FranjasIaComponent {
  readonly id = input.required<string>();
  readonly etiqueta = input('Franjas');
  readonly franjas = input<FranjaIa[]>([]);
  readonly soloLectura = input(false);
  readonly cambio = output<FranjaIa[]>();

  readonly dias = NOMBRE_DIA;
  readonly maximo = LIMITES_IA.franjas.max;
  readonly problemas = computed(() => this.franjas().map(problemaFranja));

  cambiar(indice: number, parte: Partial<FranjaIa>): void {
    this.cambio.emit(this.franjas().map((f, i) => (i === indice ? { ...f, ...parte } : f)));
  }

  quitar(indice: number): void {
    this.cambio.emit(this.franjas().filter((_f, i) => i !== indice));
  }

  agregar(): void {
    const ultima = this.franjas().at(-1);
    const dia = ultima ? (ultima.dia + 1) % 7 : 1;
    this.cambio.emit([...this.franjas(), { dia, desde: ultima?.desde ?? '08:00', hasta: ultima?.hasta ?? '18:00' }]);
  }
}
