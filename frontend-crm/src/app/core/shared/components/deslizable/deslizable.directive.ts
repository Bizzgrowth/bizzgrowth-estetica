import { DestroyRef, Directive, ElementRef, afterNextRender, computed, inject, signal } from '@angular/core';

/** Ancho del degradado del borde: lo que asoma de la pestaña siguiente se desvanece en este tramo. */
const BORDE = '2.5rem';

/**
 * Una franja que se desliza de lado (pestañas en una pantalla angosta): cuando hay más contenido a un lado, ese borde
 * se desvanece, así se nota que se puede deslizar. Expone `hayAntes`/`hayDespues` y `desplazar()` para que quien la usa
 * ponga flechas. La franja necesita su propio `overflow-x: auto`.
 *
 * Con el teclado, cada elemento enfocado queda entero a la vista, fuera del degradado (`scroll-padding-inline`).
 */
@Directive({
  selector: '[appDeslizable]',
  standalone: true,
  exportAs: 'deslizable',
  host: {
    class: 'deslizable',
    '[class.deslizable--antes]': 'hayAntes()',
    '[class.deslizable--despues]': 'hayDespues()',
    '[style.mask-image]': 'mascara()',
    '[style.-webkit-mask-image]': 'mascara()',
    '[style.scroll-padding-inline]': 'hayAntes() || hayDespues() ? borde : null',
    '(scroll)': 'medir()',
    '(focusin)': 'alEnfocar($event)',
  },
})
export class DeslizableDirective {
  private readonly raiz = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly borde = BORDE;

  /** Hay contenido escondido a la izquierda. */
  readonly hayAntes = signal(false);
  /** Hay contenido escondido a la derecha. */
  readonly hayDespues = signal(false);

  readonly mascara = computed(() => {
    const antes = this.hayAntes();
    const despues = this.hayDespues();
    if (!antes && !despues) return null;
    const inicio = antes ? `transparent 0, #000 ${BORDE}` : '#000 0';
    const fin = despues ? `#000 calc(100% - ${BORDE}), transparent 100%` : '#000 100%';
    return `linear-gradient(to right, ${inicio}, ${fin})`;
  });

  constructor() {
    const destruir = inject(DestroyRef);
    afterNextRender(() => {
      this.medir();
      if (typeof ResizeObserver === 'undefined') return;
      // El ancho de la franja (ventana, menú lateral) y el de su contenido (pestañas que llegan con los permisos).
      const tamano = new ResizeObserver(() => this.medir());
      const observarHijos = (): void => {
        tamano.disconnect();
        tamano.observe(this.raiz);
        for (const hijo of Array.from(this.raiz.children)) tamano.observe(hijo);
      };
      observarHijos();
      const hijos = new MutationObserver(() => {
        observarHijos();
        this.medir();
      });
      hijos.observe(this.raiz, { childList: true });
      destruir.onDestroy(() => {
        tamano.disconnect();
        hijos.disconnect();
      });
    });
  }

  /** Vuelve a mirar si sobra contenido a cada lado (un píxel de margen por el redondeo del zoom). */
  medir(): void {
    const { scrollLeft, scrollWidth, clientWidth } = this.raiz;
    this.hayAntes.set(scrollLeft > 1);
    this.hayDespues.set(scrollLeft + clientWidth < scrollWidth - 1);
  }

  /** Lo que recibe el foco (con «Tab» o con las flechas) queda entero a la vista, fuera del degradado y de las flechas. */
  alEnfocar(evento: FocusEvent): void {
    const elemento = evento.target as HTMLElement | null;
    if (!elemento || elemento === this.raiz || this.raiz.scrollWidth <= this.raiz.clientWidth) return;
    const franja = this.raiz.getBoundingClientRect();
    const caja = elemento.getBoundingClientRect();
    const margen = parseFloat(getComputedStyle(document.documentElement).fontSize || '16') * 2.5;
    if (caja.left < franja.left + margen) this.raiz.scrollLeft -= franja.left + margen - caja.left;
    else if (caja.right > franja.right - margen) this.raiz.scrollLeft += caja.right - (franja.right - margen);
    this.medir();
  }

  /** Desliza casi un ancho de la franja hacia un lado (-1 izquierda, 1 derecha). */
  desplazar(sentido: -1 | 1): void {
    this.raiz.scrollBy({ left: sentido * this.raiz.clientWidth * 0.7, behavior: 'smooth' });
  }
}
