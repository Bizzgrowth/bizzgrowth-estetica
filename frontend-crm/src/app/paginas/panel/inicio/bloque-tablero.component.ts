import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent, type NombreIcono } from '../../../core/shared/components/icono/icono.component';
import { horaNegocio } from '../../../core/shared/utilidades/formato';
import type { VistaBloque } from './estado-bloque';
import { MarcaTiempoComponent } from './marca-tiempo.component';
import type { Momento } from './metricas';

let siguienteId = 0;

/**
 * Marco común de los bloques del Dashboard: cabecera con el enlace a la
 * sección donde se actúa, y en el cuerpo la carga, el error o el contenido.
 *
 * Todos los bloques abren igual para que la vista se lea de un vistazo: arriba
 * a la izquierda qué es y de qué momento habla («Últimos N días» o «Ahora»),
 * arriba a la derecha adónde ir para resolverlo.
 *
 * Mientras llega la primera respuesta, bloques grises (esqueleto) del alto del
 * contenido, para que la tarjeta no salte cuando lleguen los datos.
 */
@Component({
  selector: 'app-bloque-tablero',
  standalone: true,
  imports: [RouterLink, AparecerDirective, EstadoVacioComponent, IconoComponent, MarcaTiempoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="crm-tarjeta bloque" [attr.aria-labelledby]="idTitulo" [attr.aria-busy]="estado().primeraCarga()">
      <header class="bloque__cabecera">
        <span class="bloque__icono" aria-hidden="true">
          <app-icono [nombre]="icono()" [tamanoIcono]="18" />
        </span>
        <div class="bloque__textos">
          <div class="bloque__titulo-fila">
            <h2 class="bloque__titulo" [id]="idTitulo">{{ titulo() }}</h2>
            @if (momento(); as cuando) {
              <app-marca-tiempo [momento]="cuando" />
            }
          </div>
          @if (descripcion()) {
            <p class="bloque__descripcion">{{ descripcion() }}</p>
          }
        </div>
        @if (ruta(); as destino) {
          <a class="bloque__enlace" [routerLink]="destino" [queryParams]="consulta()">
            {{ textoRuta() }}
            <app-icono nombre="adelante" [tamanoIcono]="16" />
          </a>
        }
      </header>

      <div class="bloque__cuerpo">
        @if (estado().primeraCarga()) {
          <!-- Solo la primera vez: con datos en caché el bloque sale ya lleno. -->
          <div class="bloque__cargando" aria-hidden="true" data-esqueleto>
            @if (altoGrafica(); as alto) {
              <span class="crm-skeleton bloque__esqueleto" [style.height.rem]="alto"></span>
            } @else {
              @for (fila of filas(); track fila) {
                <span class="crm-skeleton bloque__esqueleto bloque__esqueleto--fila"></span>
              }
            }
          </div>
        } @else if (estado().error() && !estado().tieneDatos()) {
          <app-estado-vacio
            icono="error"
            variante="error"
            titulo="No pudimos cargar este bloque"
            [descripcion]="estado().error() ?? ''"
            textoAccion="Reintentar"
            (accion)="estado().recargar()"
          />
        } @else {
          <div class="bloque__contenido" appAparecer>
            <ng-content />
          </div>
          <!-- Falló el refresco de fondo: lo de arriba sigue siendo lo último
               bueno, y se dice de cuándo es para no leerlo como si fuera de ahora. -->
          @if (estado().error()) {
            <p class="bloque__aviso" role="status">
              <app-icono nombre="error" [tamanoIcono]="16" />
              No pudimos actualizar este bloque. Lo que ves es de las {{ horaDatos() }}.
            </p>
          }
        }
      </div>
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
        min-width: 0;
      }
      .bloque {
        /* el bloque mide su propio ancho (en el Dashboard va a 1, 2 o 3 columnas). */
        container: bloque / inline-size;
        display: flex;
        flex-direction: column;
        height: 100%;
        overflow: hidden;
      }
      .bloque__cabecera {
        display: flex;
        align-items: flex-start;
        gap: var(--crm-e3);
        /* Sin raya bajo la cabecera: en el vidrio, el aire separa (referencia de diseño). */
        padding: 1.125rem 1.25rem 0.375rem;
      }
      .bloque__icono {
        flex: none;
        display: grid;
        place-items: center;
        width: 2rem;
        height: 2rem;
        border-radius: 10px;
        background-color: var(--crm-acento-tenue);
        color: var(--crm-acento);
      }
      .bloque__textos {
        flex: 1;
        min-width: 0;
      }
      .bloque__titulo-fila {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--crm-e1) var(--crm-e2);
      }
      .bloque__titulo {
        margin: 0;
        font-size: 0.9375rem;
        font-weight: 600;
        line-height: 1.3;
        color: var(--crm-texto-titulo);
      }
      .bloque__descripcion {
        margin: 0.125rem 0 0;
        font-size: 0.75rem;
        line-height: 1.4;
        color: var(--crm-texto-tenue);
      }
      .bloque__enlace {
        flex: none;
        display: inline-flex;
        align-items: center;
        gap: var(--crm-e1);
        padding: var(--crm-e1) var(--crm-e2);
        border-radius: var(--crm-radio-s);
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--crm-acento);
        text-decoration: none;
        white-space: nowrap;
        transition: background-color var(--crm-transicion);
      }
      .bloque__enlace:hover {
        background-color: var(--crm-acento-tenue);
      }
      .bloque__enlace:focus-visible {
        outline: 2px solid var(--crm-acento);
        outline-offset: 2px;
      }
      .bloque__cuerpo {
        flex: 1;
        min-width: 0;
      }
      /* Mismo alto aproximado que el contenido, para que el bloque no salte al llegar. */
      .bloque__cargando {
        display: flex;
        flex-direction: column;
        gap: var(--crm-e3);
        padding: var(--crm-e4) var(--crm-e5);
      }
      .bloque__esqueleto {
        display: block;
        border-radius: var(--crm-radio-m);
      }
      .bloque__esqueleto--fila {
        height: 2rem;
      }
      .bloque__aviso {
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
        margin: 0;
        padding: var(--crm-e3) var(--crm-e5);
        border-top: 1px solid var(--crm-borde-suave);
        font-size: 0.8125rem;
        color: var(--crm-aviso);
      }
      /* En un bloque angosto (el celular, o una columna estrecha) el enlace baja a su propia línea para no apretar
         el título; si aun así no cabe en una línea («Ver tiempos de respuesta» en 320 px), se parte en dos en vez
         de salirse del bloque. */
      @container bloque (max-width: 30rem) {
        .bloque__cabecera {
          flex-wrap: wrap;
        }
        /* QA #26: con \`flex: 1\` (base 0) el título y la descripción se apretaban a una palabra por línea al
           lado del enlace en vez de dejarlo bajar: aquí ocupan todo lo que queda junto al icono. */
        .bloque__textos {
          flex: 1 1 calc(100% - 2rem - var(--crm-e3));
        }
        .bloque__enlace {
          --sangria: calc(2rem + var(--crm-e3) - var(--crm-e2));
          margin-inline-start: var(--sangria);
          max-inline-size: calc(100% - var(--sangria));
          white-space: normal;
        }
      }
    `,
  ],
})
export class BloqueTableroComponent {
  readonly titulo = input.required<string>();
  readonly descripcion = input('');
  readonly icono = input<NombreIcono>('sin-datos');
  /** Sección donde se actúa sobre lo que muestra el bloque; sin ruta no hay enlace. */
  readonly ruta = input<string | null>(null);
  /** Parámetros de consulta del enlace (p. ej. la vista de Leads); sin ellos, solo la ruta. */
  readonly consulta = input<Record<string, string> | null>(null);
  readonly textoRuta = input('Ver todo');
  /** «Últimos N días» (número) o «Ahora»; sin valor, el bloque no lleva etiqueta. */
  readonly momento = input<Momento | null>(null);
  readonly estado = input.required<VistaBloque>();
  /** Filas que ocupará el contenido: dan el alto de la carga, para que el bloque no salte. */
  readonly filas = input<number[]>([1, 2, 3]);
  /** Alto (rem) del esqueleto de una gráfica: un solo bloque gris en lugar de filas. */
  readonly altoGrafica = input<number | null>(null);

  /** Hora de los datos a la vista, para el aviso de refresco fallido. */
  readonly horaDatos = computed(() => {
    const fecha = this.estado().actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  });

  /** Id del título, para que el lector de pantalla nombre la región. */
  readonly idTitulo = `bloque-tablero-${++siguienteId}`;
}
