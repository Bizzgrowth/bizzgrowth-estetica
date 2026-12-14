import { Directive, ElementRef, afterNextRender, inject } from '@angular/core';

/** Lo mismo que `--crm-transicion`: el resto del panel se mueve a este ritmo. */
const DURACION_MS = 180;
const CURVA = 'cubic-bezier(0.2, 0, 0.2, 1)';

/**
 * Fundido corto de entrada. Lo usan el contenido de una pantalla al llegar sus
 * datos y el área central al cambiar de sección, para que el cambio no sea un
 * corte seco.
 *
 * Solo opacidad: un desplazamiento crearía un bloque contenedor que descoloca
 * lo que vaya en `position: sticky` o `fixed` dentro. Con movimiento reducido
 * no se anima.
 */
export function animarEntrada(elemento: HTMLElement): void {
  if (typeof elemento.animate !== 'function') return;
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  elemento.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DURACION_MS, easing: CURVA });
}

/**
 * `<div appAparecer>`: el elemento entra con un fundido cuando se crea.
 *
 * Va con la API de animaciones del navegador y no con una clase CSS porque
 * los estilos de cada componente están encapsulados: así sirve en cualquier
 * pantalla sin tocar los estilos globales.
 */
@Directive({
  selector: '[appAparecer]',
  standalone: true,
})
export class AparecerDirective {
  constructor() {
    const elemento = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // Tras pintar el elemento por primera vez, antes de que el navegador lo
    // muestre: así no se ve un fotograma a opacidad completa.
    afterNextRender(() => animarEntrada(elemento));
  }
}
