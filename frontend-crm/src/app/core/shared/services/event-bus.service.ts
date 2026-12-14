import { Injectable } from '@angular/core';

/** Utilidades de navegación compartidas entre pantallas del panel. */
@Injectable({ providedIn: 'root' })
export class EventBusService {
  scrollToTop(): void {
    const contenedor = document.querySelector('.main-content');
    contenedor?.scrollTo(0, 0);
  }
}
