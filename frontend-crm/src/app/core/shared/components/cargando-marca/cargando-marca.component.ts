import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { LogotipoComponent } from '../logotipo/logotipo.component';

/**
 * Carga con la marca.
 *
 * Sustituye al cambio brusco de «pantalla vacía → datos» (pedido del usuario,
 * ). Se usa solo en la PRIMERA carga de una pantalla o de un
 * bloque: al volver a una pantalla ya vista los datos salen de la caché y no
 * se enseña (ver `core/shared/datos/recurso.ts`).
 *
 * - `variante="pagina"` (por defecto): una tarjeta blanca centrada en el área
 *   de contenido con el logo del negocio, una ruedita que gira y el texto
 *   («Cargando…» u otro). El aro con el isotipo dentro, sin texto a la vista,
 * no se entendía como carga (pedido del usuario).
 * - `variante="linea"`: pequeña y sin tarjeta, para el cuerpo de un bloque:
 *   solo la ruedita y el texto en línea.
 *
 * Aparece con un retraso de 180 ms: si los datos llegan antes, no se llega a
 * ver y no hay parpadeo. Con movimiento reducido la ruedita no gira; solo
 * late suave. El logo y la ruedita no se leen: el lector de pantalla anuncia
 * solo el texto.
 */
@Component({
  selector: 'app-cargando-marca',
  standalone: true,
  imports: [LogotipoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'cargando-marca',
    role: 'status',
    'aria-live': 'polite',
    '[class.cargando-marca--linea]': "variante() === 'linea'",
  },
  template: `
    @if (variante() === 'pagina') {
      <div class="cargando-marca__tarjeta">
        <!-- Oculto al lector: el SVG del logotipo lleva su propio nombre y,
             dentro de la región viva, se anunciaría junto a «Cargando…». -->
        <span class="cargando-marca__logo" aria-hidden="true">
          <app-logotipo [tamano]="36" />
        </span>
        <span class="cargando-marca__rueda" aria-hidden="true"></span>
        <span class="cargando-marca__texto" [class.cargando-marca__texto--oculto]="!textoVisible()">{{ texto() }}</span>
      </div>
    } @else {
      <span class="cargando-marca__rueda" aria-hidden="true"></span>
      <span class="cargando-marca__texto" [class.cargando-marca__texto--oculto]="!textoVisible()">{{ texto() }}</span>
    }
  `,
  styles: [
    `
      :host {
        --cargando-rueda: 2.125rem; /* 34 px */
        --cargando-rueda-trazo: 3px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        box-sizing: border-box;
        /* Contiene el texto oculto para lectores, que va en absoluto. */
        position: relative;
        width: 100%;
        /* Ocupa buena parte del área de contenido para que la tarjeta quede
           centrada en ella y no pegada arriba, sin empujar la página a hacer
           scroll en pantallas bajas (1366×768: unos 460 px). */
        min-height: min(60vh, 32rem);
        padding: var(--crm-e4) 0;
        /* Retraso antes de dejarse ver: en cargas rápidas no aparece. */
        animation: cargando-marca-aparecer 200ms ease-out 180ms both;
      }
      :host(.cargando-marca--linea) {
        --cargando-rueda: 1.125rem; /* 18 px */
        --cargando-rueda-trazo: 2px;
        flex-direction: row;
        /* Si el texto no cabe al lado de la ruedita, baja a la línea siguiente centrado. */
        flex-wrap: wrap;
        gap: var(--crm-e2);
        min-height: 6rem;
        padding: var(--crm-e4);
      }
      .cargando-marca__tarjeta {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: var(--crm-e4);
        box-sizing: border-box;
        /* 272 px de ancho; en pantallas muy estrechas cede para no desbordar. */
        width: min(17rem, 100%);
        padding: var(--crm-e6) var(--crm-e5);
        background-color: var(--crm-superficie);
        border: 1px solid var(--crm-borde-suave);
        border-radius: var(--crm-radio-l);
        box-shadow: var(--crm-sombra-l);
        text-align: center;
        /* Entra con un leve ascenso junto con el fundido del anfitrión. Aquí
           el desplazamiento no molesta: dentro no hay nada en sticky ni fixed. */
        animation: cargando-marca-entrar 240ms cubic-bezier(0.2, 0, 0.2, 1) 180ms both;
      }
      .cargando-marca__logo {
        display: inline-flex;
        color: var(--crm-acento);
        /* El sufijo («CRM») en gris y a 12 px: legible sobre blanco y
           sin bajar del tamaño mínimo del panel. El nombre y el isotipo se
           quedan en el azul de marca. */
        --logotipo-sufijo: 0.75rem;
        --logotipo-sufijo-color: var(--crm-texto-suave);
        --logotipo-sufijo-opacidad: 1;
      }
      /* La ruedita: un aro gris claro con un cuarto en el azul de marca. Solo
         CSS, sin librerías ni imágenes. */
      .cargando-marca__rueda {
        flex: none;
        box-sizing: border-box;
        width: var(--cargando-rueda);
        height: var(--cargando-rueda);
        border-radius: 50%;
        border: var(--cargando-rueda-trazo) solid var(--crm-borde);
        border-top-color: var(--crm-acento);
        animation: cargando-marca-girar 800ms linear infinite;
      }
      .cargando-marca__texto {
        font-size: 0.875rem;
        font-weight: 600;
        line-height: 1.4;
        color: var(--crm-texto-suave);
      }
      :host(.cargando-marca--linea) .cargando-marca__texto {
        font-size: 0.8125rem;
      }
      /* Visible solo para lectores de pantalla (con «textoVisible» en false). */
      .cargando-marca__texto--oculto {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        padding: 0;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
        border: 0;
      }
      @keyframes cargando-marca-aparecer {
        from {
          opacity: 0;
        }
        to {
          opacity: 1;
        }
      }
      @keyframes cargando-marca-entrar {
        from {
          transform: translateY(0.375rem) scale(0.98);
        }
        to {
          transform: none;
        }
      }
      @keyframes cargando-marca-girar {
        to {
          transform: rotate(360deg);
        }
      }
      @keyframes cargando-marca-latir {
        from {
          opacity: 1;
        }
        to {
          opacity: 0.4;
        }
      }
      /* Sin giro ni desplazamiento: la tarjeta solo aparece con el fundido y
         la ruedita late despacio, que cambia la opacidad y no mueve nada. */
      @media (prefers-reduced-motion: reduce) {
        .cargando-marca__tarjeta {
          animation: none;
        }
        .cargando-marca__rueda {
          animation: cargando-marca-latir 1.6s ease-in-out infinite alternate;
        }
      }
    `,
  ],
})
export class CargandoMarcaComponent {
  readonly variante = input<'pagina' | 'linea'>('pagina');
  /** Lo que se lee en pantalla y anuncia el lector. */
  readonly texto = input('Cargando…');
  /**
   * Enseña el texto en pantalla (por defecto, sí). Con `false` queda solo
   * para lectores de pantalla. Se conserva para no cambiar la API.
   */
  readonly textoVisible = input(true);
}
