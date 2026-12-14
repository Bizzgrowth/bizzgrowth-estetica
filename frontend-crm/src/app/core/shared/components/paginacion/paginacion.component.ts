import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { IconoComponent } from '../icono/icono.component';

/**
 * Pie de paginación de las listas del panel (QA 24-nov). Dos modos:
 *
 * - **Con total** (la lista llegó entera y se pagina en el navegador, `listaPaginada`): «1–25 de 200» y
 *   Anterior/Siguiente.
 * - **Por cursor** (el servidor pagina, p. ej. Clientes): sin `total`, con `hayMas`; muestra «Página 2».
 *
 * No se pinta si todo cabe en una página.
 */
@Component({
  selector: 'app-paginacion',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, IconoComponent],
  template: `
    @if (visible()) {
      <nav class="paginacion" [attr.aria-label]="etiqueta()" data-paginacion>
        <p class="paginacion__estado crm-cifra" aria-live="polite">{{ estado() }}</p>
        <div class="paginacion__botones">
          <button
            matButton="outlined"
            type="button"
            data-pagina-anterior
            [disabled]="pagina() <= 1 || cargando()"
            (click)="pagina.set(pagina() - 1)"
          >
            <span class="paginacion__boton"><app-icono nombre="atras" [tamanoIcono]="16" />Anterior</span>
          </button>
          <button
            matButton="outlined"
            type="button"
            data-pagina-siguiente
            [disabled]="!haySiguiente() || cargando()"
            (click)="pagina.set(pagina() + 1)"
          >
            <span class="paginacion__boton">Siguiente<app-icono nombre="adelante" [tamanoIcono]="16" /></span>
          </button>
        </div>
      </nav>
    }
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .paginacion {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--crm-e2) var(--crm-e3);
        padding: var(--crm-e3) var(--crm-e4);
        border-top: 1px solid var(--crm-borde-suave);
        background-color: var(--crm-superficie-tenue);
      }
      .paginacion__estado {
        margin: 0;
        min-width: 0;
        font-size: 0.8125rem;
        color: var(--crm-texto-tenue);
      }
      .paginacion__botones {
        display: flex;
        flex-wrap: wrap;
        gap: var(--crm-e2);
      }
      .paginacion__boton {
        display: inline-flex;
        align-items: center;
        gap: var(--crm-e1);
      }
    `,
  ],
})
export class PaginacionComponent {
  /** Página actual, desde 1 (`[(pagina)]`). */
  readonly pagina = model(1);
  /** Total de filas; `null` en modo cursor. */
  readonly total = input<number | null>(null);
  readonly porPagina = input(25);
  /** Modo cursor: el servidor dijo que hay más. */
  readonly hayMas = input(false);
  readonly cargando = input(false);
  /** Qué se cuenta, en plural («clientes», «plantillas»). */
  readonly nombre = input('filas');
  readonly etiqueta = input('Paginación');

  protected readonly paginas = computed(() => {
    const t = this.total();
    return t === null ? null : Math.max(1, Math.ceil(t / this.porPagina()));
  });

  protected readonly haySiguiente = computed(() => {
    const p = this.paginas();
    return p === null ? this.hayMas() : this.pagina() < p;
  });

  protected readonly visible = computed(() => this.pagina() > 1 || this.haySiguiente());

  protected readonly estado = computed(() => {
    const t = this.total();
    if (t === null) return `Página ${this.pagina()}`;
    const desde = (this.pagina() - 1) * this.porPagina() + 1;
    const hasta = Math.min(t, this.pagina() * this.porPagina());
    return `${desde}–${hasta} de ${t} ${this.nombre()}`;
  });
}
