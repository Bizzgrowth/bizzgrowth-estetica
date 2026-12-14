import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  DoCheck,
  ElementRef,
  OnDestroy,
  OnInit,
  booleanAttribute,
  computed,
  contentChildren,
  effect,
  forwardRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  afterNextRender,
  Injector,
  viewChild,
} from '@angular/core';
import { ControlValueAccessor, NgControl, Validators } from '@angular/forms';
import { OpcionSelectorComponent } from './opcion-selector.component';
import { OpcionDelSelector, SELECTOR_PADRE, SelectorPadre, normalizarBusqueda } from './selector.token';

/** Desde cuántas opciones aparece el buscador cuando `buscable` está en «auto». */
export const OPCIONES_PARA_BUSCAR = 8;

/** Aire entre el campo y la lista, y con el borde de la ventana (en rem: se pasa a px al posicionar). */
const SEPARACION_REM = 0.25;
const BORDE_VENTANA_REM = 0.5;
/** Alto máximo de la lista y ancho máximo cuando las opciones son más largas que el campo. */
const ALTO_MAXIMO_REM = 20;
const ANCHO_MAXIMO_REM = 36;

let siguienteId = 0;

type Comparador = (a: unknown, b: unknown) => boolean;

/**
 * Desplegable del panel. Sustituye al `<select>` nativo, que cada navegador pinta a su manera y que abre una lista
 * del ancho de su texto, no del campo.
 *
 * Se escribe como un `<select>`, con `app-opcion` dentro:
 *
 * ```html
 * <app-selector id="rol" [(ngModel)]="rol">            <!-- o formControlName, o [valor] + (cambio) -->
 *   <app-opcion value="">Todos</app-opcion>
 *   @for (r of roles; track r.id) { <app-opcion [value]="r.id">{{ r.nombre }}</app-opcion> }
 * </app-selector>
 * ```
 *
 * - Teclado como el nativo: flechas, Inicio/Fin, Re Pág/Av Pág, Intro o espacio para elegir, Esc para cerrar y
 *   escribir para saltar a la opción que empieza así. Con más de 8 opciones aparece un buscador (sin tildes).
 * - Accesible: `role="combobox"` + `listbox`, `aria-expanded`, `aria-activedescendant`; el `<label for>` apunta al
 *   botón (el `id` pasa del elemento al botón).
 * - La lista mide al menos lo que el campo y se pinta en la capa superior del navegador (popover), así que no la
 *   cortan las tarjetas ni los paneles con `overflow`. Dentro de una `.campo__caja` toma el ancho de la caja.
 * - `disabled`, `required` y `error` (el error también se enciende solo si el control del formulario es inválido y
 *   ya se tocó).
 */
@Component({
  selector: 'app-selector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './selector.component.html',
  styleUrl: './selector.component.scss',
  providers: [{ provide: SELECTOR_PADRE, useExisting: forwardRef(() => SelectorComponent) }],
  host: {
    class: 'selector',
    '[class.selector--en-caja]': 'enCaja()',
    '[class.selector--compacto]': 'compacto()',
    '[class.selector--abierto]': 'abierto()',
    '[class.selector--deshabilitado]': 'estaDeshabilitado()',
    '[class.selector--error]': 'conError()',
    // El id y los aria-* que se escriben en <app-selector> son del botón: se quitan del elemento para no duplicarlos.
    '[attr.id]': 'null',
    '[attr.aria-label]': 'null',
    '[attr.aria-labelledby]': 'null',
    '[attr.aria-describedby]': 'null',
    '(focusout)': 'alSalirFoco($event)',
  },
})
export class SelectorComponent implements SelectorPadre, ControlValueAccessor, OnInit, AfterViewInit, DoCheck, OnDestroy {
  private readonly host: HTMLElement = inject(ElementRef<HTMLElement>).nativeElement;
  private readonly control = inject(NgControl, { self: true, optional: true });
  private readonly inyector = inject(Injector);

  readonly id = input<string | null | undefined>(undefined);
  readonly ariaLabel = input<string | null | undefined>(undefined, { alias: 'aria-label' });
  readonly ariaLabelledby = input<string | null | undefined>(undefined, { alias: 'aria-labelledby' });
  readonly ariaDescribedby = input<string | null | undefined>(undefined, { alias: 'aria-describedby' });
  /** Texto del campo cuando el valor no corresponde a ninguna opción. */
  readonly placeholder = input<string>('');
  readonly disabled = input(false, { transform: booleanAttribute });
  readonly required = input(false, { transform: booleanAttribute });
  readonly error = input(false, { transform: booleanAttribute });
  /** Más bajo (el alto compacto del panel): barras de filtros, celdas de tabla, tarjetas. */
  readonly compacto = input(false, { transform: booleanAttribute });
  /** `true` siempre, `false` nunca, `'auto'` (por defecto) con más de 8 opciones. */
  readonly buscable = input<boolean | 'auto', boolean | 'auto' | ''>('auto', {
    transform: (valor) => (valor === '' ? true : valor),
  });
  /** Comparador para valores con tipo (`[valor]` en las opciones), como el `compareWith` de Angular. */
  readonly comparar = input<Comparador | null>(null);
  /** Nombre del campo para un `<form>` que se lee con `FormData` (como el `name` del select nativo). */
  readonly name = input<string | null | undefined>(undefined);
  /** Valor que pone la pantalla, para usarlo sin formularios: `[valor]="x()" (cambio)="…"` o `[(valor)]`. */
  readonly valor = input<unknown>(undefined);
  // `any` a propósito: con opciones `value` sale un texto (como el `change` del nativo) y con `[valor]` sale el valor
  // con su tipo; la pantalla lo recibe ya con el tipo de su manejador.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly valorChange = output<any>();
  /** Sale solo cuando la persona elige otra opción (no cuando el formulario escribe el valor). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly cambio = output<any>();

  /**
   * Valor vigente: el que pone la pantalla (`[valor]` o el formulario) o, después, el que elige la persona. Como en
   * el nativo, lo elegido se queda aunque la pantalla no lo recoja, hasta que la pantalla ponga otro valor.
   */
  private readonly actual = linkedSignal<unknown>(() => this.valor());

  private readonly opciones = contentChildren(OpcionSelectorComponent, { descendants: true });
  private readonly disparador = viewChild.required<ElementRef<HTMLButtonElement>>('disparador');
  private readonly capa = viewChild.required<ElementRef<HTMLElement>>('capa');
  private readonly buscador = viewChild<ElementRef<HTMLInputElement>>('buscador');

  protected readonly numero = siguienteId++;
  protected readonly idLista = `crm-selector-${this.numero}-lista`;
  protected readonly idDisparador = computed(() => this.id() || `crm-selector-${this.numero}`);

  readonly abierto = signal(false);
  protected readonly enCaja = signal(false);
  protected readonly filtro = signal('');
  private readonly deshabilitadoPorFormulario = signal(false);
  private readonly errorDelFormulario = signal(false);
  /** `required` sin elegir al enviar un formulario sin `novalidate` (ver `escucharFormulario`). */
  private readonly faltaElegir = signal(false);
  private readonly activaInterna = signal<OpcionDelSelector | null>(null);

  readonly activa = this.activaInterna.asReadonly();
  readonly filtroNormalizado = computed(() => normalizarBusqueda(this.filtro()));
  readonly seleccionada = computed<OpcionDelSelector | null>(() => {
    const valor = this.actual();
    const comparar = this.comparar();
    const opciones = this.opciones();
    const encontrada = opciones.find((opcion) => opcion.coincideCon(valor, comparar));
    if (encontrada) {
      return encontrada;
    }
    // Sin formulario y sin valor, el nativo muestra la primera opción que se puede elegir (y la envía con el form).
    return valor === undefined && !this.control ? (opciones.find((opcion) => !opcion.deshabilitada()) ?? null) : null;
  });
  protected readonly etiqueta = computed(() => this.seleccionada()?.texto() ?? '');
  /** Sin elegir: el texto va en gris (sin opción, una opción deshabilitada o la vacía de un campo obligatorio). */
  protected readonly esVacio = computed(() => {
    const opcion = this.seleccionada();
    return !opcion || opcion.deshabilitada() || (opcion.valorTexto() === '' && this.esObligatorio());
  });
  protected readonly visibles = computed(() => this.opciones().filter((opcion) => !opcion.oculta()));
  protected readonly hayOpciones = computed(() => this.opciones().length > 0);
  protected readonly conBuscador = computed(() => {
    const buscable = this.buscable();
    return buscable === true || (buscable === 'auto' && this.opciones().length > OPCIONES_PARA_BUSCAR);
  });
  private esObligatorio(): boolean {
    return this.required() || !!this.control?.control?.hasValidator(Validators.required);
  }
  readonly estaDeshabilitado = computed(() => this.disabled() || this.deshabilitadoPorFormulario());
  readonly conError = computed(() => this.error() || this.errorDelFormulario() || this.faltaElegir());

  private alCambiar: (valor: unknown) => void = () => undefined;
  private alTocar: () => void = () => undefined;
  private caja: HTMLElement | null = null;
  private letras = '';
  private temporizadorLetras: ReturnType<typeof setTimeout> | null = null;
  private cuadroPendiente = 0;
  private readonly quitarEscuchas: Array<() => void> = [];

  constructor() {
    if (this.control) {
      this.control.valueAccessor = this;
    }
    // La opción resaltada siempre a la vista dentro de la lista.
    effect(() => {
      const activa = this.activaInterna();
      if (activa && untracked(this.abierto)) {
        activa.elemento.scrollIntoView?.({ block: 'nearest' });
      }
    });
  }

  ngOnInit(): void {
    this.detectarCaja();
  }

  ngAfterViewInit(): void {
    this.detectarCaja();
    // Si el campo vive dentro de un bloque que se inserta después (un @if), el padre aparece en el primer render.
    afterNextRender(
      () => {
        this.detectarCaja();
        this.escucharFormulario();
      },
      { injector: this.inyector },
    );
  }

  /**
   * Lo que el select nativo hacía con su `<form>` sin que la pantalla lo pidiera:
   * - `form.reset()` lo devolvía a su opción inicial (aquí, al valor que pone la pantalla);
   * - con `required` y sin elegir, el navegador no dejaba enviar (salvo `novalidate`, que Angular pone en los
   *   formularios de las pantallas con FormsModule): aquí tampoco, y el campo queda marcado.
   */
  private escucharFormulario(): void {
    const formulario = this.host.closest('form');
    if (!formulario || this.control) {
      return;
    }
    const alReiniciar = () => {
      this.actual.set(untracked(this.valor));
      this.faltaElegir.set(false);
    };
    // En captura: corre antes que el (submit) de la pantalla, como la validación nativa.
    // Solo los envíos del navegador (botón, Intro, `requestSubmit`): un `dispatchEvent('submit')` nunca pasó por la
    // validación nativa, y así sigue.
    const alEnviar = (evento: Event) => {
      if (evento.isTrusted && this.required() && !formulario.noValidate && !this.estaDeshabilitado() && this.value === '') {
        evento.preventDefault();
        evento.stopImmediatePropagation();
        this.faltaElegir.set(true);
        this.focus();
      }
    };
    formulario.addEventListener('reset', alReiniciar);
    formulario.addEventListener('submit', alEnviar, true);
    this.quitarEscuchas.push(() => {
      formulario.removeEventListener('reset', alReiniciar);
      formulario.removeEventListener('submit', alEnviar, true);
    });
  }

  /**
   * Dentro de una `.campo__caja` (icono + campo) el selector no lleva borde propio, la lista toma el ancho de la
   * caja y un clic en cualquier punto de la caja la abre, como antes con el select estirado sobre la caja entera.
   */
  private detectarCaja(): void {
    const padre = this.host.parentElement;
    if (this.caja || !padre?.classList.contains('campo__caja')) {
      return;
    }
    this.caja = padre;
    this.enCaja.set(true);
    const alClicCaja = (evento: MouseEvent) => {
      if (!this.host.contains(evento.target as Node)) {
        this.disparador().nativeElement.focus();
        this.abrir();
      }
    };
    padre.addEventListener('click', alClicCaja);
    this.quitarEscuchas.push(() => padre.removeEventListener('click', alClicCaja));
  }

  ngDoCheck(): void {
    const control = this.control;
    this.errorDelFormulario.set(!!control && !!control.invalid && !!control.touched);
  }

  ngOnDestroy(): void {
    this.cerrar(false);
    this.quitarEscuchas.forEach((quitar) => quitar());
    if (this.temporizadorLetras) {
      clearTimeout(this.temporizadorLetras);
    }
  }

  // ── ControlValueAccessor ───────────────────────────────────────

  writeValue(valor: unknown): void {
    this.actual.set(valor);
  }

  registerOnChange(fn: (valor: unknown) => void): void {
    this.alCambiar = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.alTocar = fn;
  }

  setDisabledState(deshabilitado: boolean): void {
    this.deshabilitadoPorFormulario.set(deshabilitado);
    if (deshabilitado) {
      this.cerrar(false);
    }
  }

  // ── API pública ────────────────────────────────────────────────

  /** El valor en texto, como `select.value` (para quien lea el selector con una referencia `#x`). */
  get value(): string {
    return this.seleccionada()?.valorTexto() ?? '';
  }

  focus(): void {
    this.disparador().nativeElement.focus();
  }

  abrir(filtroInicial = ''): void {
    if (this.estaDeshabilitado() || this.abierto()) {
      return;
    }
    this.filtro.set(filtroInicial);
    this.abierto.set(true);
    const capa = this.capa().nativeElement;
    try {
      capa.showPopover();
    } catch {
      // Sin popover (navegador antiguo): la capa se muestra con posición fija en la capa de las listas desplegables.
      capa.classList.add('selector__capa--abierta');
    }
    const seleccionada = this.seleccionada();
    this.activaInterna.set(
      filtroInicial === '' && seleccionada && !seleccionada.deshabilitada() ? seleccionada : this.primeraHabilitada(),
    );
    this.posicionar();
    this.activaInterna()?.elemento.scrollIntoView?.({ block: 'nearest' });
    this.escucharMientrasAbierto();
    const buscador = this.buscador()?.nativeElement;
    if (this.conBuscador() && buscador) {
      buscador.value = filtroInicial;
      buscador.focus();
    }
  }

  cerrar(devolverFoco = true): void {
    if (!this.abierto()) {
      return;
    }
    this.abierto.set(false);
    this.filtro.set('');
    this.activaInterna.set(null);
    const capa = this.capa().nativeElement;
    try {
      capa.hidePopover();
    } catch {
      // ya estaba oculta o no hay popover
    }
    capa.classList.remove('selector__capa--abierta');
    this.dejarDeEscuchar();
    if (devolverFoco) {
      this.disparador().nativeElement.focus();
    }
  }

  // ── SelectorPadre (lo llaman las opciones) ─────────────────────

  elegir(opcion: OpcionDelSelector): void {
    if (opcion.deshabilitada() || this.estaDeshabilitado()) {
      return;
    }
    const cambia = this.seleccionada() !== opcion;
    this.cerrar(true);
    if (cambia) {
      const nuevo = opcion.valorEmitido();
      this.actual.set(nuevo);
      this.faltaElegir.set(false);
      this.alCambiar(nuevo);
      this.valorChange.emit(nuevo);
      this.cambio.emit(nuevo);
    }
  }

  resaltar(opcion: OpcionDelSelector): void {
    this.activaInterna.set(opcion);
  }

  // ── Eventos de la plantilla ────────────────────────────────────

  protected alternar(): void {
    if (this.abierto()) {
      this.cerrar(true);
    } else {
      this.abrir();
    }
  }

  protected teclaEnDisparador(evento: KeyboardEvent): void {
    if (!this.abierto()) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(evento.key)) {
        evento.preventDefault();
        this.abrir();
        return;
      }
      if (this.esLetra(evento)) {
        evento.preventDefault();
        if (this.conBuscador()) {
          this.abrir(evento.key);
        } else {
          this.abrir();
          this.saltarPorLetra(evento.key);
        }
      }
      return;
    }
    if (evento.key === ' ') {
      evento.preventDefault();
      this.elegirActiva();
      return;
    }
    if (this.esLetra(evento)) {
      evento.preventDefault();
      this.saltarPorLetra(evento.key);
      return;
    }
    this.navegar(evento, true);
  }

  protected teclaEnBuscador(evento: KeyboardEvent): void {
    this.navegar(evento, false);
  }

  protected alBuscar(evento: Event): void {
    this.filtro.set((evento.target as HTMLInputElement).value);
    this.activaInterna.set(this.primeraHabilitada());
    // La lista cambia de alto al filtrar: se recoloca (sobre todo si se abrió hacia arriba).
    this.programarPosicion();
  }

  protected alSalirFoco(evento: FocusEvent): void {
    const destino = evento.relatedTarget as Node | null;
    if (destino && this.host.contains(destino)) {
      return;
    }
    if (this.abierto()) {
      this.cerrar(false);
    }
    this.alTocar();
  }

  // ── Interno ────────────────────────────────────────────────────

  private navegar(evento: KeyboardEvent, enDisparador: boolean): void {
    switch (evento.key) {
      case 'ArrowDown':
        evento.preventDefault();
        this.mover(1);
        break;
      case 'ArrowUp':
        evento.preventDefault();
        this.mover(-1);
        break;
      case 'PageDown':
        evento.preventDefault();
        this.mover(10);
        break;
      case 'PageUp':
        evento.preventDefault();
        this.mover(-10);
        break;
      case 'Home':
        if (enDisparador) {
          evento.preventDefault();
          this.activaInterna.set(this.primeraHabilitada());
        }
        break;
      case 'End':
        if (enDisparador) {
          evento.preventDefault();
          this.activaInterna.set(this.ultimaHabilitada());
        }
        break;
      case 'Enter':
        evento.preventDefault();
        this.elegirActiva();
        break;
      case 'Escape':
        evento.preventDefault();
        evento.stopPropagation(); // que no cierre también el diálogo donde está el campo
        this.cerrar(true);
        break;
      case 'Tab':
        this.cerrar(false);
        break;
    }
  }

  private elegirActiva(): void {
    const activa = this.activaInterna();
    if (activa) {
      this.elegir(activa);
    } else {
      this.cerrar(true);
    }
  }

  private habilitadas(): OpcionDelSelector[] {
    return this.visibles().filter((opcion) => !opcion.deshabilitada());
  }

  private primeraHabilitada(): OpcionDelSelector | null {
    return this.habilitadas()[0] ?? null;
  }

  private ultimaHabilitada(): OpcionDelSelector | null {
    const lista = this.habilitadas();
    return lista[lista.length - 1] ?? null;
  }

  private mover(pasos: number): void {
    const lista = this.habilitadas();
    if (lista.length === 0) {
      return;
    }
    const actual = this.activaInterna();
    const indice = actual ? lista.indexOf(actual) : -1;
    const destino = indice === -1 ? (pasos > 0 ? 0 : lista.length - 1) : indice + pasos;
    this.activaInterna.set(lista[Math.max(0, Math.min(lista.length - 1, destino))]);
  }

  private esLetra(evento: KeyboardEvent): boolean {
    return evento.key.length === 1 && evento.key !== ' ' && !evento.ctrlKey && !evento.metaKey && !evento.altKey;
  }

  /** Escribir salta a la siguiente opción que empieza con lo escrito (como el nativo). */
  private saltarPorLetra(letra: string): void {
    if (this.temporizadorLetras) {
      clearTimeout(this.temporizadorLetras);
    }
    this.letras += normalizarBusqueda(letra);
    this.temporizadorLetras = setTimeout(() => (this.letras = ''), 600);
    const lista = this.habilitadas();
    const actual = this.activaInterna();
    const inicio = actual ? lista.indexOf(actual) : -1;
    // Repetir la misma letra recorre las opciones que empiezan por ella.
    const repetida = this.letras.length > 1 && [...this.letras].every((c) => c === this.letras[0]);
    const buscado = repetida ? this.letras[0] : this.letras;
    const desde = repetida || this.letras.length === 1 ? inicio + 1 : Math.max(inicio, 0);
    for (let i = 0; i < lista.length; i++) {
      const opcion = lista[(desde + i) % lista.length];
      if (normalizarBusqueda(opcion.texto()).startsWith(buscado)) {
        this.activaInterna.set(opcion);
        return;
      }
    }
  }

  private escucharMientrasAbierto(): void {
    const alPresionar = (evento: PointerEvent) => {
      if (!this.host.contains(evento.target as Node) && !(this.caja?.contains(evento.target as Node) ?? false)) {
        this.cerrar(false);
      }
    };
    const alDesplazar = (evento: Event) => {
      if (!this.capa().nativeElement.contains(evento.target as Node)) {
        this.programarPosicion();
      }
    };
    const alRedimensionar = () => this.programarPosicion();
    document.addEventListener('pointerdown', alPresionar, true);
    window.addEventListener('scroll', alDesplazar, true);
    window.addEventListener('resize', alRedimensionar);
    this.dejarDeEscuchar = () => {
      document.removeEventListener('pointerdown', alPresionar, true);
      window.removeEventListener('scroll', alDesplazar, true);
      window.removeEventListener('resize', alRedimensionar);
      if (this.cuadroPendiente) {
        cancelAnimationFrame(this.cuadroPendiente);
        this.cuadroPendiente = 0;
      }
      this.dejarDeEscuchar = () => undefined;
    };
  }

  private dejarDeEscuchar: () => void = () => undefined;

  private programarPosicion(): void {
    if (this.cuadroPendiente) {
      return;
    }
    this.cuadroPendiente = requestAnimationFrame(() => {
      this.cuadroPendiente = 0;
      if (this.abierto()) {
        this.posicionar();
      }
    });
  }

  /**
   * Coloca la lista pegada al campo (o a su caja): debajo si cabe, si no arriba, nunca fuera de la ventana. Mide al
   * menos lo que el campo; si las opciones son más largas crece hasta un máximo y luego salta de línea.
   */
  private posicionar(): void {
    const capa = this.capa().nativeElement;
    const origen = (this.caja ?? this.disparador().nativeElement).getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const separacion = SEPARACION_REM * rem;
    const borde = BORDE_VENTANA_REM * rem;
    const anchoVentana = document.documentElement.clientWidth || window.innerWidth;
    const altoVentana = window.innerHeight;

    const anchoMaximo = Math.max(origen.width, Math.min(anchoVentana - 2 * borde, ANCHO_MAXIMO_REM * rem));
    capa.style.minWidth = `${Math.min(origen.width, anchoVentana - 2 * borde)}px`;
    capa.style.maxWidth = `${anchoMaximo}px`;

    const espacioAbajo = altoVentana - origen.bottom - separacion - borde;
    const espacioArriba = origen.top - separacion - borde;
    capa.style.maxHeight = 'none';
    const altoNatural = Math.min(capa.scrollHeight, ALTO_MAXIMO_REM * rem);
    const haciaAbajo = espacioAbajo >= altoNatural || espacioAbajo >= espacioArriba;
    const espacio = Math.max(haciaAbajo ? espacioAbajo : espacioArriba, 6 * rem);
    capa.style.maxHeight = `${Math.min(espacio, ALTO_MAXIMO_REM * rem)}px`;
    if (haciaAbajo) {
      capa.style.top = `${origen.bottom + separacion}px`;
      capa.style.bottom = 'auto';
    } else {
      capa.style.top = 'auto';
      capa.style.bottom = `${altoVentana - origen.top + separacion}px`;
    }
    capa.classList.toggle('selector__capa--arriba', !haciaAbajo);

    const ancho = capa.offsetWidth;
    const izquierda = Math.max(borde, Math.min(origen.left, anchoVentana - ancho - borde));
    capa.style.left = `${izquierda}px`;
  }
}
