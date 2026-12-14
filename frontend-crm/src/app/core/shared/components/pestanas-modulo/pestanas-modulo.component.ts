import { ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, Output, afterNextRender, inject } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { DeslizableDirective } from '../deslizable/deslizable.directive';
import { IconoComponent } from '../icono/icono.component';

/**
 * Una pestaña de un módulo: su pantalla (ruta propia) y su rótulo. Sin `ruta`, es una sección de la misma pantalla:
 * la pestaña es un botón y quien llama dice cuál está abierta (`activa`) y escucha `elegir`.
 */
export interface PestanaModulo {
  ruta?: string;
  texto: string;
  /** Marca de pruebas (`data-pestana`); en las pestañas sin ruta, lo que llega en `elegir`. */
  clave: string;
  /** Un número pequeño junto al rótulo (lo que pide atención en esa pestaña); 0 o vacío, no se pinta. */
  aviso?: number | null;
}

/**
 * Cabecera común de un módulo con pestañas (Agenda, Documentos, Inventario): el título del módulo, las acciones
 * de la pestaña abierta a la derecha (contenido proyectado) y la fila de pestañas. Cada pestaña es su propia pantalla con
 * su ruta, así un enlace guardado abre la pestaña y el menú lateral ilumina el módulo; o, sin ruta, una sección de la
 * misma pantalla (Inventario). Quien llama decide qué pestañas salen (las que su permiso deja ver); con una sola, no se
 * pinta la fila. Con `soloPestanas`, solo la fila: la pantalla ya tiene su propia cabecera.
 *
 * Si las pestañas no caben (celular), la fila se desliza de lado: el borde con más pestañas se desvanece y lleva una
 * flecha para deslizar. Con el teclado, «Tab» o las flechas ← → (e «Inicio» y «Fin») pasan de una a otra y la enfocada
 * queda entera a la vista.
 */
@Component({
  selector: 'app-pestanas-modulo',
  standalone: true,
  imports: [RouterLink, RouterLinkActive, DeslizableDirective, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pestanas-modulo" [class.pestanas-modulo--solo]="soloPestanas">
      @if (!soloPestanas) {
        <div class="pestanas-modulo__cabecera">
          <h1 class="pestanas-modulo__titulo">{{ titulo }}</h1>
          <div class="pestanas-modulo__acciones"><ng-content /></div>
        </div>
      }
      @if (pestanas.length > 1) {
        <div class="pestanas-modulo__franja">
          <nav
            #franja="deslizable"
            appDeslizable
            class="pestanas-modulo__lista"
            [attr.aria-label]="'Partes de ' + titulo"
            data-pestanas-modulo
            (keydown)="moverConTeclado($event)"
          >
            @for (p of pestanas; track p.clave) {
              @if (p.ruta) {
                <a
                  class="pestanas-modulo__opcion"
                  [routerLink]="p.ruta"
                  routerLinkActive="pestanas-modulo__opcion--activa"
                  [routerLinkActiveOptions]="soloRuta"
                  ariaCurrentWhenActive="page"
                  [attr.data-pestana]="p.clave"
                  >{{ p.texto }}
                  @if (p.aviso) {
                    <span class="pestanas-modulo__aviso" data-aviso>{{ p.aviso }}</span>
                  }
                </a>
              } @else {
                <button
                  type="button"
                  class="pestanas-modulo__opcion"
                  [class.pestanas-modulo__opcion--activa]="activa === p.clave"
                  [attr.aria-pressed]="activa === p.clave"
                  [attr.data-pestana]="p.clave"
                  (click)="elegir.emit(p.clave)"
                >
                  {{ p.texto }}
                  @if (p.aviso) {
                    <span class="pestanas-modulo__aviso" data-aviso>{{ p.aviso }}</span>
                  }
                </button>
              }
            }
          </nav>
          <!-- Ayuda para el dedo y el ratón; con el teclado se llega a cada pestaña con «Tab» o con las flechas. -->
          @if (franja.hayAntes()) {
            <button
              type="button"
              class="pestanas-modulo__flecha pestanas-modulo__flecha--antes"
              tabindex="-1"
              aria-hidden="true"
              title="Ver las pestañas anteriores"
              data-pestanas-antes
              (click)="franja.desplazar(-1)"
            >
              <app-icono nombre="atras" [tamanoIcono]="18" />
            </button>
          }
          @if (franja.hayDespues()) {
            <button
              type="button"
              class="pestanas-modulo__flecha pestanas-modulo__flecha--despues"
              tabindex="-1"
              aria-hidden="true"
              title="Ver más pestañas"
              data-pestanas-despues
              (click)="franja.desplazar(1)"
            >
              <app-icono nombre="adelante" [tamanoIcono]="18" />
            </button>
          }
        </div>
      }
      @if (descripcion) {
        <p class="pestanas-modulo__descripcion">{{ descripcion }}</p>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      .pestanas-modulo {
        display: grid;
        gap: var(--crm-e2);
        margin-bottom: var(--crm-e4);
        min-width: 0;
      }
      .pestanas-modulo--solo {
        margin-bottom: 0;
      }
      .pestanas-modulo__cabecera {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--crm-e3);
        min-width: 0;
      }
      .pestanas-modulo__titulo {
        margin: 0;
        font-size: 1.625rem;
        font-weight: 700;
        line-height: 1.2;
        letter-spacing: -0.02em;
        color: var(--crm-texto-titulo);
      }
      .pestanas-modulo__acciones {
        display: flex;
        flex-wrap: wrap;
        gap: var(--crm-e2);
      }
      .pestanas-modulo__acciones:empty {
        display: none;
      }
      /* Pestañas como grupo segmentado sobre una píldora de vidrio (lenguaje de la referencia). */
      .pestanas-modulo__franja {
        position: relative;
        min-width: 0;
        max-width: 100%;
        justify-self: start;
        padding: 0.25rem;
        border-radius: 14px;
        background-color: var(--crm-vidrio-fuerte);
        -webkit-backdrop-filter: var(--crm-vidrio-desenfoque);
        backdrop-filter: var(--crm-vidrio-desenfoque);
        border: 1px solid var(--crm-vidrio-borde);
        box-shadow: var(--crm-sombra-s);
        box-sizing: border-box;
      }
      /* Una sola fila: si no caben (celular), se desliza de lado dentro de su propia franja, nunca se apilan. */
      .pestanas-modulo__lista {
        display: flex;
        flex-wrap: nowrap;
        gap: var(--crm-e1);
        min-width: 0;
        overflow-x: auto;
        overscroll-behavior-x: contain;
        scrollbar-width: none;
      }
      .pestanas-modulo__lista::-webkit-scrollbar {
        display: none;
      }
      /* La flecha sobre el borde que se desvanece: un botón redondo, encima solo de la franja. */
      .pestanas-modulo__flecha {
        position: absolute;
        top: 50%;
        z-index: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        inline-size: 2rem;
        block-size: 2rem;
        padding: 0;
        border: 1px solid var(--crm-borde);
        border-radius: 50%;
        background: var(--crm-superficie);
        color: var(--crm-texto);
        box-shadow: 0 0.125rem 0.375rem rgba(31, 36, 51, 0.12);
        cursor: pointer;
        transform: translateY(-50%);
      }
      .pestanas-modulo__flecha:hover {
        color: var(--crm-acento);
        border-color: var(--crm-acento);
      }
      .pestanas-modulo__flecha--antes {
        inset-inline-start: 0;
      }
      .pestanas-modulo__flecha--despues {
        inset-inline-end: 0;
      }
      .pestanas-modulo__opcion {
        flex: none;
        display: inline-flex;
        align-items: center;
        gap: var(--crm-e1);
        min-height: 2.5rem;
        padding: 0 0.875rem;
        border: 0;
        border-radius: 10px;
        background: none;
        font: inherit;
        cursor: pointer;
        color: var(--crm-texto-suave);
        font-size: 0.875rem;
        font-weight: 600;
        transition:
          background-color var(--crm-transicion),
          color var(--crm-transicion);
        text-decoration: none;
        white-space: nowrap;
      }
      .pestanas-modulo__opcion:hover {
        color: var(--crm-texto-titulo);
        background-color: var(--crm-acento-tenue);
      }
      .pestanas-modulo__opcion:focus-visible {
        outline: 0.125rem solid var(--crm-acento);
        outline-offset: -0.125rem;
      }
      .pestanas-modulo__opcion--activa,
      .pestanas-modulo__opcion--activa:hover {
        color: var(--crm-acento-fuerte);
        background-color: var(--crm-superficie);
        box-shadow: 0 1px 3px rgba(31, 36, 51, 0.08), 0 0 0 1px var(--crm-acento-borde);
      }
      .pestanas-modulo__aviso {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-inline-size: 1.25rem;
        padding: 0 0.375rem;
        border-radius: 999rem;
        background: var(--crm-aviso-fondo);
        color: var(--crm-aviso);
        font-size: 0.75rem;
        font-weight: 700;
        line-height: 1.25rem;
      }
      .pestanas-modulo__descripcion {
        margin: 0;
        max-width: 48rem;
        font-size: 0.875rem;
        line-height: 1.5;
        color: var(--crm-texto-suave);
      }
    `,
  ],
})
export class PestanasModuloComponent {
  @Input({ required: true }) titulo = '';
  @Input() pestanas: readonly PestanaModulo[] = [];
  /** Una frase de para qué sirve la pestaña abierta. */
  @Input() descripcion = '';
  /** Solo la fila de pestañas, sin el título ni las acciones (la pantalla ya tiene su cabecera). */
  @Input() soloPestanas = false;
  /** Pestañas sin ruta: la `clave` de la que está abierta. */
  @Input() activa: string | null = null;
  /** Pestañas sin ruta: la `clave` de la que se tocó. */
  @Output() readonly elegir = new EventEmitter<string>();

  /** Activa por la ruta exacta, sin mirar la consulta (`/panel/agenda/ia?ver=reglas` sigue en su pestaña). */
  readonly soloRuta = { paths: 'exact', queryParams: 'ignored', matrixParams: 'ignored', fragment: 'ignored' } as const;

  /** ← → pasan a la pestaña anterior o siguiente; «Inicio» y «Fin», a la primera y la última. */
  moverConTeclado(evento: KeyboardEvent): void {
    const actual = evento.target as HTMLElement | null;
    const lista = evento.currentTarget as HTMLElement | null;
    if (!actual || !lista || !actual.classList.contains('pestanas-modulo__opcion')) return;
    const opciones = Array.from(lista.querySelectorAll<HTMLElement>('.pestanas-modulo__opcion'));
    const i = opciones.indexOf(actual);
    const destino =
      evento.key === 'ArrowRight' ? opciones[i + 1]
      : evento.key === 'ArrowLeft' ? opciones[i - 1]
      : evento.key === 'Home' ? opciones[0]
      : evento.key === 'End' ? opciones[opciones.length - 1]
      : undefined;
    if (!destino) return;
    evento.preventDefault();
    destino.focus();
  }

  constructor() {
    // En angosto la fila se desliza: la pestaña abierta queda a la vista (y la siguiente asoma, para que se note).
    const raiz = inject<ElementRef<HTMLElement>>(ElementRef);
    afterNextRender(() => {
      // La marca de la pestaña activa llega con la navegación: se espera un instante.
      setTimeout(() => {
        const lista = raiz.nativeElement.querySelector<HTMLElement>('.pestanas-modulo__lista');
        const activa = raiz.nativeElement.querySelector<HTMLElement>('.pestanas-modulo__opcion--activa');
        if (!lista || !activa || lista.scrollWidth <= lista.clientWidth) return;
        const izquierda = activa.getBoundingClientRect().left - lista.getBoundingClientRect().left + lista.scrollLeft;
        lista.scrollLeft = Math.max(0, izquierda - (lista.clientWidth - activa.offsetWidth) / 2);
      }, 50);
    });
  }
}
