import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';

const FORMATO = new Intl.NumberFormat('es-CO');

/**
 * Texto largo para el modelo (identidad, cómo asesorar, qué hace un
 * servicio…), con lo que pidió el equipo: cuántos caracteres quedan.
 *
 * Vacío = «el agente usa su texto por defecto». Por eso, con
 * el campo vacío se enseña ese texto como guía, plegado, y el botón «Partir
 * del valor por defecto» lo copia para editarlo. Rellenarlo
 * solo no: lo fijaría, y un cambio futuro del agente ya no llegaría.
 */
@Component({
  selector: 'app-campo-texto-ia',
  // El `id` es del campo de dentro: si quedara también en la etiqueta del componente habría dos
  // elementos con el mismo id y el `<label for>` apuntaría al equivocado.
  host: { '[attr.id]': 'null' },
  standalone: true,
  imports: [AyudaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./comun-ia.scss', './campo-texto-ia.scss'],
  template: `
    <div class="campo" [class.campo--error]="!!mensajeError()">
      <div class="campo__fila">
        <div class="ia-etiqueta">
          <label class="campo__etiqueta" [for]="id()">{{ etiqueta() }}</label>
          @if (ayuda()) {
            <app-ayuda [tema]="etiqueta()" [texto]="ayuda()" />
          }
        </div>
        @if (max() > 0 && !soloLectura()) {
          <span
            class="campo__contador"
            [class.campo__contador--poco]="quedan() >= 0 && quedan() <= max() * 0.1"
            [class.campo__contador--pasado]="quedan() < 0"
            [attr.data-contador]="id()"
          >{{ textoContador() }}</span>
        }
      </div>
      <div class="campo__caja" [class.campo__caja--area]="multilinea()">
        @if (multilinea()) {
          <textarea
            class="campo__input"
            [id]="id()"
            [rows]="filas()"
            [value]="valor() ?? ''"
            [readOnly]="soloLectura()"
            [attr.placeholder]="placeholder() || null"
            [attr.aria-invalid]="!!mensajeError()"
            [attr.aria-describedby]="id() + '-pista'"
            (input)="escribir($event)"
          ></textarea>
        } @else {
          <input
            class="campo__input"
            type="text"
            [id]="id()"
            [value]="valor() ?? ''"
            [readOnly]="soloLectura()"
            [attr.placeholder]="placeholder() || null"
            [attr.aria-invalid]="!!mensajeError()"
            [attr.aria-describedby]="id() + '-pista'"
            (input)="escribir($event)"
          />
        }
      </div>
      <div [id]="id() + '-pista'">
        @if (mensajeError(); as m) {
          <p class="campo__error" role="alert" [attr.data-error]="id()">{{ m }}</p>
        } @else if (pista()) {
          <p class="campo__pista">{{ pista() }}</p>
        }
      </div>
      @if (vacio() && porDefecto()) {
        <!-- Una línea: vacío usa el texto de siempre, que se puede ver y copiar para editarlo. -->
        <div class="ia-defecto" [attr.data-defecto]="id()">
          <details class="ia-defecto__ver">
            <summary><span class="ia-defecto__nota">Vacío: usa el texto de siempre.</span> <span class="ia-enlace">Verlo</span></summary>
            <p class="ia-defecto__texto">{{ porDefecto() }}</p>
          </details>
          @if (!soloLectura()) {
            <button type="button" class="ia-enlace ia-defecto__partir" [attr.data-partir]="id()" (click)="cambio.emit(porDefecto() ?? '')">
              Escribir sobre él
            </button>
          }
        </div>
      }
    </div>
  `,
})
export class CampoTextoIaComponent {
  readonly id = input.required<string>();
  readonly etiqueta = input.required<string>();
  readonly valor = input<string | null>(null);
  readonly porDefecto = input<string | null>(null);
  readonly ayuda = input('');
  readonly pista = input('');
  readonly placeholder = input('');
  readonly min = input(0);
  readonly max = input(0);
  readonly filas = input(6);
  readonly multilinea = input(true);
  readonly soloLectura = input(false);
  /** Error que viene de fuera (validador del contrato o del servidor). */
  readonly error = input<string | null>(null);

  readonly cambio = output<string>();

  readonly largo = computed(() => (this.valor() ?? '').trim().length);
  readonly vacio = computed(() => this.largo() === 0);
  readonly quedan = computed(() => this.max() - (this.valor() ?? '').length);

  readonly textoContador = computed(() => {
    const quedan = this.quedan();
    if (quedan < 0) return `Te pasaste por ${FORMATO.format(-quedan)}`;
    return `Quedan ${FORMATO.format(quedan)} de ${FORMATO.format(this.max())}`;
  });

  /** Lo que se ve bajo el campo: el error de fuera, o el mínimo y el máximo si no se cumplen. */
  readonly mensajeError = computed(() => {
    const externo = this.error();
    if (externo) return externo;
    if (this.soloLectura()) return null;
    // Sin `max` (0) no hay tope: «Cuándo pasa a una persona» salía en rojo con «Máximo 0 caracteres».
    if (this.max() > 0 && this.quedan() < 0) return `Máximo ${FORMATO.format(this.max())} caracteres.`;
    const largo = this.largo();
    if (largo > 0 && largo < this.min()) return `Escribe al menos ${this.min()} caracteres (llevas ${largo}), o déjalo vacío para usar el valor por defecto.`;
    return null;
  });

  escribir(evento: Event): void {
    this.cambio.emit((evento.target as HTMLTextAreaElement | HTMLInputElement).value);
  }
}
