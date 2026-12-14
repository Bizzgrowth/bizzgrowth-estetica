import { computed, linkedSignal, signal, type Signal, type WritableSignal } from '@angular/core';
import { normalizarBusqueda } from '../selector/selector.token';

/** Filas por página de todas las listas del panel (QA 24-nov: listas de 4 000 a 27 000 px sin paginar). */
export const FILAS_POR_PAGINA = 25;

export interface ListaPaginada<T> {
  /** Lo que se escribe en el buscador (`<app-buscador [(valor)]="lista.busqueda">`). */
  readonly busqueda: WritableSignal<string>;
  /** Página actual, desde 1. Vuelve a 1 cuando cambia la búsqueda o la lista se queda corta. */
  readonly pagina: WritableSignal<number>;
  readonly porPagina: number;
  /** Todas las filas que pasan la búsqueda. */
  readonly filtrados: Signal<readonly T[]>;
  /** Las filas de la página actual: lo que se pinta. */
  readonly visibles: Signal<readonly T[]>;
  /** Cuántas filas pasan la búsqueda (para `<app-paginacion [total]>`). */
  readonly total: Signal<number>;
}

/**
 * Búsqueda y paginación en el navegador para una lista que ya llegó entera (etiquetas, plantillas, leads sin dueño…).
 * Una sola implementación para todo el panel: cada pantalla dice de dónde salen las filas y qué texto se busca en
 * cada una; la búsqueda ignora mayúsculas y tildes (la misma regla que el desplegable del panel).
 *
 * ```ts
 * readonly lista = listaPaginada(() => this.items(), e => [e.titulo, e.descripcion]);
 * ```
 * ```html
 * <app-buscador etiqueta="Buscar" [(valor)]="lista.busqueda" />
 * @for (e of lista.visibles(); track e.id) { … }
 * <app-paginacion [total]="lista.total()" [porPagina]="lista.porPagina" [(pagina)]="lista.pagina" />
 * ```
 *
 * Para una lista que el servidor pagina (Clientes), se usa solo `<app-paginacion>` en modo cursor.
 */
export function listaPaginada<T>(
  fuente: () => readonly T[],
  textoDe: (fila: T) => ReadonlyArray<string | null | undefined> | string | null | undefined,
  porPagina = FILAS_POR_PAGINA,
): ListaPaginada<T> {
  const busqueda = signal('');
  const todas = computed(fuente);
  const filtrados = computed(() => {
    const q = normalizarBusqueda(busqueda());
    const filas = todas();
    if (!q) return filas;
    return filas.filter(fila => {
      const texto = textoDe(fila);
      const partes = Array.isArray(texto) ? texto : [texto];
      return partes.some(p => (p ? normalizarBusqueda(String(p)).includes(q) : false));
    });
  });
  const total = computed(() => filtrados().length);
  // Página 1 al cambiar la búsqueda; si la lista encoge (se borró una fila), se queda en la última que existe.
  const pagina = linkedSignal<{ q: string; total: number }, number>({
    source: () => ({ q: busqueda(), total: total() }),
    computation: (actual, previo) => {
      if (!previo || previo.source.q !== actual.q) return 1;
      const ultima = Math.max(1, Math.ceil(actual.total / porPagina));
      return Math.min(previo.value, ultima);
    },
  });
  const visibles = computed(() => {
    const inicio = (pagina() - 1) * porPagina;
    return filtrados().slice(inicio, inicio + porPagina);
  });
  return { busqueda, pagina, porPagina, filtrados, visibles, total };
}
