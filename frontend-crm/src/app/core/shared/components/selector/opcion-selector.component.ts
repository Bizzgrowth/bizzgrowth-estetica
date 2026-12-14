import {
  AfterContentChecked,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  booleanAttribute,
  computed,
  contentChildren,
  inject,
  input,
  signal,
} from '@angular/core';
import { OpcionDelSelector, SELECTOR_PADRE, normalizarBusqueda } from './selector.token';

/** Marca de «no se pasó `valor`»: así se distingue de `[valor]="null"`, que sí es un valor. */
const SIN_VALOR = Symbol('sin-valor');

let siguienteId = 0;

/**
 * Una opción de `app-selector`. Se escribe igual que un `<option>`:
 *
 * - `value="x"` o `[value]="x"`: valor de texto, como en el `<option>` nativo (un número llega como «3»);
 * - `[valor]="x"`: valor con su tipo (número, objeto, `null`), como el `[ngValue]` de Angular;
 * - sin ninguno de los dos, el valor es el texto de la opción (igual que en el nativo);
 * - `disabled` la deja a la vista pero sin poder elegirla.
 *
 * El texto visible es el contenido: se usa en la lista, en el campo cerrado y en la búsqueda.
 */
@Component({
  selector: 'app-opcion',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="opcion__texto"><ng-content /></span>
    <svg class="opcion__marca" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  `,
  styleUrl: './opcion-selector.component.scss',
  host: {
    role: 'option',
    class: 'opcion',
    '[id]': 'id',
    '[attr.aria-selected]': 'marcada()',
    '[attr.aria-disabled]': 'deshabilitada() || null',
    '[attr.data-valor]': 'valorTexto()',
    '[class.opcion--activa]': 'activa()',
    '[class.opcion--marcada]': 'marcada()',
    '[class.opcion--deshabilitada]': 'deshabilitada()',
    '[hidden]': 'oculta()',
    '(mousedown)': '$event.preventDefault()',
    '(click)': 'alElegir()',
    '(pointermove)': 'alPasar()',
  },
})
export class OpcionSelectorComponent implements OpcionDelSelector, AfterContentChecked {
  private readonly padre = inject(SELECTOR_PADRE);
  readonly elemento: HTMLElement = inject(ElementRef<HTMLElement>).nativeElement;
  readonly id = `crm-opcion-${siguienteId++}`;

  /** Valor de texto, con la misma regla que el `<option value>` nativo. */
  readonly value = input<string | number | boolean | null | undefined>(undefined);
  /** Valor con tipo (el `[ngValue]` de Angular). */
  readonly valor = input<unknown>(SIN_VALOR);
  readonly disabled = input(false, { transform: booleanAttribute });

  /** Texto visible; se relee tras cada revisión del padre (ver `ngAfterContentChecked`). */
  readonly texto = signal('');

  readonly deshabilitada = computed(() => this.disabled());
  readonly activa = computed(() => this.padre.activa() === this);
  readonly marcada = computed(() => this.padre.seleccionada() === this);
  readonly oculta = computed(() => {
    const filtro = this.padre.filtroNormalizado();
    return filtro !== '' && !normalizarBusqueda(this.texto()).includes(filtro);
  });

  /** El valor en texto: lo que el nativo pondría en `option.value`. */
  readonly valorTexto = computed(() => {
    const tipado = this.valor();
    if (tipado !== SIN_VALOR) {
      return tipado === null || tipado === undefined || typeof tipado === 'object' ? '' : String(tipado);
    }
    const crudo = this.value();
    if (crudo === undefined) {
      return this.texto();
    }
    return crudo === null ? '' : String(crudo);
  });

  // El texto lo pinta la vista del padre (interpolaciones, `translate`…) antes de que corran estos ganchos, así
  // que aquí ya está al día. Leerlo es barato y evita depender de un observador asíncrono.
  ngAfterContentChecked(): void {
    const actual = (this.elemento.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (actual !== this.texto()) {
      this.texto.set(actual);
    }
  }

  valorEmitido(): unknown {
    const tipado = this.valor();
    return tipado === SIN_VALOR ? this.valorTexto() : tipado;
  }

  coincideCon(valor: unknown, comparar: ((a: unknown, b: unknown) => boolean) | null): boolean {
    const tipado = this.valor();
    if (tipado !== SIN_VALOR) {
      return comparar ? comparar(tipado, valor) : Object.is(tipado, valor);
    }
    // Como el nativo: el formulario puede traer un número y la opción tiene su texto. Un valor vacío
    // (null/undefined) se muestra en la opción vacía («Todos», «Elige…») en vez de dejar el campo en blanco.
    const comoTexto = valor === null || valor === undefined ? '' : String(valor);
    return comoTexto === this.valorTexto();
  }

  protected alElegir(): void {
    if (!this.deshabilitada()) {
      this.padre.elegir(this);
    }
  }

  protected alPasar(): void {
    if (!this.deshabilitada() && !this.activa()) {
      this.padre.resaltar(this);
    }
  }
}

/**
 * Grupo de opciones con rótulo (el `<optgroup>` nativo). Se oculta solo si la búsqueda deja sus opciones vacías.
 */
@Component({
  selector: 'app-grupo-opciones',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="grupo__rotulo" [id]="id + '-rotulo'" aria-hidden="true">{{ etiqueta() }}</span>
    <ng-content />
  `,
  styleUrl: './opcion-selector.component.scss',
  host: {
    role: 'group',
    class: 'grupo',
    '[attr.aria-label]': 'etiqueta()',
    '[hidden]': 'vacio()',
  },
})
export class GrupoOpcionesComponent {
  readonly id = `crm-grupo-${siguienteId++}`;
  readonly etiqueta = input('', { alias: 'label' });
  private readonly opciones = contentChildren(OpcionSelectorComponent, { descendants: true });
  protected readonly vacio = computed(() => this.opciones().every((opcion) => opcion.oculta()));
}
