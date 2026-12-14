import { ChangeDetectionStrategy, Component, Input } from '@angular/core';

/**
 * Logotipo del CRM: isotipo (tres barras ascendentes sobre baldosa azul de la marca) y, opcional,
 * el nombre. Va inline como SVG para que herede el color del contexto y no
 * dependa de ninguna descarga externa.
 *
 * El texto se ajusta desde fuera con variables CSS (heredan a través del
 * encapsulamiento): --logotipo-espacio, --logotipo-nombre, --logotipo-sufijo,
 * --logotipo-sufijo-color y --logotipo-sufijo-opacidad. Sin ellas se ve como
 * siempre (sidebar y restablecer).
 */
@Component({
  selector: 'app-logotipo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="logotipo" [class.logotipo--compacto]="!conTexto" [class.logotipo--propio]="!!nombre">
      @if (monograma) {
        <span
          class="logotipo__marca logotipo__monograma"
          [style.width.px]="tamano"
          [style.height.px]="tamano"
          [style.font-size.px]="tamano * 0.46"
          role="img"
          [attr.aria-label]="nombre ?? ''"
          >{{ monograma }}</span
        >
      } @else if (logo) {
        <img
          class="logotipo__marca"
          [src]="logo"
          [width]="tamano"
          [height]="tamano"
          [style.width.px]="tamano"
          [style.height.px]="tamano"
          [attr.alt]="nombre ?? ''"
        />
      } @else {
      <svg
        class="logotipo__marca"
        [style.width.px]="tamano"
        [style.height.px]="tamano"
        viewBox="0 0 48 48"
        role="img"
        aria-label="Bizzgrowth CRM"
      >
        <rect width="48" height="48" rx="12" fill="currentColor" class="logotipo__baldosa" />
        <rect x="11" y="26" width="7" height="11" rx="2.5" fill="#ffffff" fill-opacity="0.7" />
        <rect x="20.5" y="19" width="7" height="18" rx="2.5" fill="#ffffff" fill-opacity="0.85" />
        <rect x="30" y="11" width="7" height="26" rx="2.5" fill="#ffffff" />
      </svg>
      }
      @if (conTexto) {
        <span class="logotipo__texto">
          <span class="logotipo__nombre">{{ nombre ?? 'Bizzgrowth' }}</span>
          <span class="logotipo__sufijo">{{ nombre ? (subtitulo ?? '') : 'CRM' }}</span>
        </span>
      }
    </span>
  `,
  styles: [
    `
      .logotipo {
        display: inline-flex;
        align-items: center;
        gap: var(--logotipo-espacio, 0.625rem);
        color: inherit;
      }
      .logotipo__marca {
        flex: none;
      }
      .logotipo__baldosa {
        color: var(--crm-acento);
      }
      /* Isotipo cuadrado con la letra del negocio sobre el degradado del acento (referencia de diseño). */
      .logotipo__monograma {
        display: inline-grid;
        place-items: center;
        border-radius: 28%;
        background: var(--crm-acento-degradado);
        box-shadow: var(--crm-boton-sombra);
        color: #ffffff;
        font-weight: 700;
        line-height: 1;
        letter-spacing: -0.02em;
      }
      .logotipo__texto {
        display: flex;
        flex-direction: column;
        line-height: 1.15;
        min-width: 0;
      }
      .logotipo__nombre {
        font-size: var(--logotipo-nombre, 0.9375rem);
        font-weight: 700;
        letter-spacing: 0.01em;
        white-space: nowrap;
      }
      .logotipo__sufijo {
        font-size: var(--logotipo-sufijo, 0.6875rem);
        font-weight: 600;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--logotipo-sufijo-color, inherit);
        opacity: var(--logotipo-sufijo-opacidad, 0.72);
        white-space: nowrap;
      }
      .logotipo--propio img.logotipo__marca {
        border-radius: 50%;
      }
      .logotipo--propio .logotipo__nombre {
        white-space: normal;
        letter-spacing: 0;
      }
      .logotipo--propio .logotipo__sufijo {
        font-weight: 500;
        letter-spacing: 0;
        text-transform: none;
      }
    `,
  ],
})
export class LogotipoComponent {
  /** Lado del isotipo en píxeles. */
  @Input() tamano = 32;
  /** Muestra el nombre junto al isotipo (se oculta en el sidebar plegado). */
  @Input() conTexto = true;
  /** Nombre del negocio (perfil de negocio). Sin él, el del producto. */
  @Input() nombre?: string;
  /** Línea bajo el nombre del negocio. */
  @Input() subtitulo?: string;
  /** Imagen del logotipo del negocio; sin ella, el isotipo del producto. */
  @Input() logo?: string;
  /** Letra del isotipo cuadrado; gana a `logo`. */
  @Input() monograma?: string;
}
