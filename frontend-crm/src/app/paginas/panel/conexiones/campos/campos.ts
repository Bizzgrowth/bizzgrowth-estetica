import { ChangeDetectionStrategy, Component, effect, input, model, output, signal, untracked } from '@angular/core';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';

/**
 * los campos comunes de los conectores de «Conexiones». Un solo lugar para cada patrón:
 *  · `app-campo-secreto`: una clave SOLO de escritura. Guardada, se ve «Guardada ••••1234» con «Cambiar»; al cambiarla,
 *    la caja nace vacía y «Cancelar» la deja como estaba. Nunca se muestra lo guardado.
 *  · `app-campo-codigo`: el código del segundo factor (6 dígitos), que se pide al cambiar una clave o un destino.
 *  · `app-interruptor`: el interruptor de encender, para la cabecera de la fila, con la razón corta si no se puede.
 *  · `app-selector-segmentado`: una elección entre pocas opciones (los modos de un conector), en botones juntos.
 * Todos usan los campos del CRM (`leads/_campo.scss`) y los tokens del panel; sin anchos fijos.
 */

let siguiente = 0;
const nuevoId = (prefijo: string) => `${prefijo}-${++siguiente}`;

@Component({
  selector: 'app-campo-secreto',
  standalone: true,
  imports: [AyudaComponent, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './campos.scss',
  template: `
    <div class="campo" [class.campo--error]="!!error()">
      <div class="campo__cabeza">
        <label class="campo__etiqueta" [id]="id() + '-etiqueta'" [attr.for]="guardada() && !cambiando() ? null : id()">{{ etiqueta() }}</label>
        @if (ayuda()) {
          <app-ayuda [tema]="etiqueta().toLowerCase()" [texto]="ayuda()" />
        }
      </div>
      @if (guardada() && !cambiando()) {
        <div class="campo__caja cs-guardada" role="group" [attr.aria-labelledby]="id() + '-etiqueta'" data-prueba="cs-guardada">
          <app-icono class="campo__icono" nombre="candado" [tamanoIcono]="16" />
          <span class="cs-texto" data-prueba="cs-texto">{{ textoGuardada() }}</span>
          @if (!deshabilitado()) {
            <button type="button" class="cs-boton" data-prueba="cs-cambiar" (click)="cambiar()">Cambiar</button>
          }
        </div>
      } @else {
        <div class="campo__caja">
          <input
            class="campo__control"
            data-prueba="cs-valor"
            type="password"
            autocomplete="new-password"
            spellcheck="false"
            [id]="id()"
            [attr.data-campo]="campo() || null"
            [placeholder]="placeholder()"
            [disabled]="deshabilitado()"
            [value]="valor()"
            (input)="valor.set($any($event.target).value)"
          />
          @if (guardada()) {
            <button type="button" class="cs-boton" data-prueba="cs-cancelar" (click)="cancelar()">Cancelar</button>
          }
        </div>
      }
      @if (error()) {
        <p class="campo__error">{{ error() }}</p>
      } @else if (pista()) {
        <p class="campo__pista">{{ pista() }}</p>
      }
    </div>
  `,
})
export class CampoSecretoComponent {
  readonly id = input.required<string>();
  readonly etiqueta = input.required<string>();
  /** Para las pruebas: `data-campo` del control. */
  readonly campo = input('');
  readonly guardada = input(false);
  /** Los 4 últimos caracteres de lo guardado. */
  readonly huella = input<string | null>(null);
  /** «Guardada» o «Guardado» (el token, el archivo). */
  readonly genero = input<'a' | 'o'>('a');
  readonly ayuda = input('');
  readonly placeholder = input('');
  readonly pista = input('');
  readonly error = input('');
  readonly deshabilitado = input(false);
  readonly valor = model('');

  readonly cambiando = signal(false);

  constructor() {
    // Al guardar (cambia la huella o deja de estar guardada) vuelve a «Guardada ••••1234».
    effect(() => {
      this.guardada();
      this.huella();
      untracked(() => this.cambiando.set(false));
    });
  }

  textoGuardada(): string {
    const h = this.huella();
    return `Guardad${this.genero()}${h ? ` ••••${h}` : ''}`;
  }

  cambiar(): void {
    this.valor.set('');
    this.cambiando.set(true);
  }

  cancelar(): void {
    this.valor.set('');
    this.cambiando.set(false);
  }
}

@Component({
  selector: 'app-campo-codigo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './campos.scss',
  template: `
    <div class="campo">
      <div class="campo__cabeza">
        <label class="campo__etiqueta" [for]="id">Código de seguridad</label>
      </div>
      <div class="campo__caja">
        <input
          class="campo__control"
          data-campo="codigo-seguridad"
          data-prueba="codigo-seguridad"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="6"
          [id]="id"
          [value]="valor()"
          (input)="valor.set($any($event.target).value)"
        />
      </div>
      <p class="campo__pista">Los 6 dígitos de tu aplicación de códigos. Se pide al cambiar una clave.</p>
    </div>
  `,
})
export class CampoCodigoComponent {
  readonly valor = model('');
  readonly id = nuevoId('codigo');
}

@Component({
  selector: 'app-interruptor',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './campos.scss',
  template: `
    <span class="int">
      <span class="int__texto" [id]="id + '-t'">{{ encendido() ? textoSi() : textoNo() }}</span>
      <button
        type="button"
        role="switch"
        class="int__boton"
        data-prueba="interruptor"
        [attr.aria-checked]="encendido()"
        [attr.aria-labelledby]="id + '-t'"
        [attr.aria-label]="etiqueta() || null"
        [attr.aria-describedby]="razon() ? id + '-r' : null"
        [disabled]="deshabilitado()"
        (click)="cambiar.emit(!encendido())"
      >
        <span class="int__perilla" aria-hidden="true"></span>
      </button>
      @if (razon()) {
        <span class="int__razon" [id]="id + '-r'" data-prueba="interruptor-razon">{{ razon() }}</span>
      }
    </span>
  `,
})
export class InterruptorComponent {
  readonly encendido = input(false);
  readonly deshabilitado = input(false);
  readonly textoSi = input('Encendida');
  readonly textoNo = input('Apagada');
  /** Por qué no se puede encender todavía (corto). */
  readonly razon = input('');
  readonly etiqueta = input('');
  readonly cambiar = output<boolean>();
  readonly id = nuevoId('interruptor');
}

export interface OpcionSegmentada<T extends string> {
  valor: T;
  nombre: string;
}

@Component({
  selector: 'app-selector-segmentado',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './campos.scss',
  template: `
    <div class="seg" role="radiogroup" [attr.aria-label]="etiqueta()" (keydown)="teclado($event)">
      @for (o of opciones(); track o.valor) {
        <button
          type="button"
          role="radio"
          class="seg__opcion"
          data-prueba="seg-opcion"
          [attr.data-valor]="o.valor"
          [class.seg__opcion--activa]="o.valor === valor()"
          [attr.aria-checked]="o.valor === valor()"
          [attr.tabindex]="o.valor === valor() ? 0 : -1"
          [disabled]="deshabilitado()"
          (click)="elegir(o.valor)"
        >
          {{ o.nombre }}
        </button>
      }
    </div>
  `,
})
export class SelectorSegmentadoComponent {
  readonly opciones = input.required<readonly OpcionSegmentada<string>[]>();
  readonly valor = input<string | null>(null);
  readonly etiqueta = input('');
  readonly deshabilitado = input(false);
  readonly cambiar = output<string>();

  elegir(valor: string): void {
    if (!this.deshabilitado() && valor !== this.valor()) this.cambiar.emit(valor);
  }

  /** Flechas: pasan a la opción de al lado (como un grupo de radios). */
  teclado(evento: KeyboardEvent): void {
    const paso = evento.key === 'ArrowRight' || evento.key === 'ArrowDown' ? 1 : evento.key === 'ArrowLeft' || evento.key === 'ArrowUp' ? -1 : 0;
    if (!paso) return;
    evento.preventDefault();
    const lista = this.opciones();
    const i = Math.max(0, lista.findIndex(o => o.valor === this.valor()));
    const otra = lista[(i + paso + lista.length) % lista.length];
    if (otra) this.elegir(otra.valor);
  }
}
