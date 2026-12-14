import { DOCUMENT, Injectable, inject } from '@angular/core';
import { Observable, filter, fromEvent, map, share } from 'rxjs';

/**
 * Diálogos modales abiertos: los de Material/CDK llevan `aria-modal="true"` en
 * su contenedor dentro del overlay, y un `<dialog>` nativo abierto lleva `open`.
 * Se mira el DOM y no `MatDialog` para que sirva con cualquier diálogo, también
 * con los que no salen de Material.
 */
const SELECTOR_DIALOGO = '.cdk-overlay-container [aria-modal="true"], dialog[open]';

/**
 * ¿Está alguien mirando la pantalla?
 *
 * El refresco automático solo tiene sentido si hay quien lo vea. Con la pestaña
 * oculta no se pide nada (Page Visibility API) y con un diálogo abierto se
 * espera: refrescar la lista de detrás mientras alguien edita un registro
 * no aporta nada y puede mover lo que está mirando.
 *
 * Va aparte de `recurso()` para que las pruebas puedan sustituirlo por uno
 * falso sin tocar `document`.
 */
@Injectable({ providedIn: 'root' })
export class AtencionPagina {
  private readonly documento = inject(DOCUMENT);

  /**
   * Emite cada vez que la pestaña vuelve a verse. Es una sola escucha del
   * evento para todos los recursos (`share`), no una por pantalla.
   */
  readonly alVolver: Observable<void> = fromEvent(this.documento, 'visibilitychange').pipe(
    filter(() => this.visible()),
    map(() => undefined),
    share(),
  );

  /** La pestaña se ve. `prerender` y `visible` cuentan como vista. */
  visible(): boolean {
    return this.documento.visibilityState !== 'hidden';
  }

  /** Hay un diálogo modal abierto encima del contenido. */
  dialogoAbierto(): boolean {
    return this.documento.querySelector(SELECTOR_DIALOGO) !== null;
  }
}
