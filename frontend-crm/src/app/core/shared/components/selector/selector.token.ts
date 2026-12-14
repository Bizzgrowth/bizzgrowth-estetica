import { InjectionToken, Signal } from '@angular/core';

/**
 * Lo que una opción necesita saber del selector que la contiene. Va en un token
 * aparte para que `app-opcion` no importe al selector (y el selector a la
 * opción): sin el token los dos archivos se importarían en círculo.
 */
export interface SelectorPadre {
  /** Opción resaltada con el teclado o el ratón. */
  readonly activa: Signal<OpcionDelSelector | null>;
  /** Opción que corresponde al valor actual. */
  readonly seleccionada: Signal<OpcionDelSelector | null>;
  /** Texto de búsqueda ya normalizado (sin tildes, en minúsculas). */
  readonly filtroNormalizado: Signal<string>;
  elegir(opcion: OpcionDelSelector): void;
  resaltar(opcion: OpcionDelSelector): void;
}

export interface OpcionDelSelector {
  readonly id: string;
  readonly elemento: HTMLElement;
  /** Texto visible de la opción (lo que se lee en la lista y en el campo). */
  readonly texto: Signal<string>;
  readonly deshabilitada: Signal<boolean>;
  readonly oculta: Signal<boolean>;
  /** El valor en texto, como el `option.value` nativo. */
  readonly valorTexto: Signal<string>;
  /** Valor tal como sale del selector al elegirla. */
  valorEmitido(): unknown;
  /** Si el valor que llega del formulario corresponde a esta opción. */
  coincideCon(valor: unknown, comparar: ((a: unknown, b: unknown) => boolean) | null): boolean;
}

export const SELECTOR_PADRE = new InjectionToken<SelectorPadre>('SELECTOR_PADRE');

/** Minúsculas y sin tildes, para que «medellin» encuentre «Medellín». */
export function normalizarBusqueda(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}
