import { ChangeDetectionStrategy, Component, Input, computed, signal } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { inject } from '@angular/core';

/** Nombres de icono disponibles en el CRM. */
export type NombreIcono =
  | 'inicio'
  | 'clientes'
  | 'leads'
  | 'agenda'
  | 'conversaciones'
  | 'servicios'
  | 'usuarios'
  | 'cuentas'
  | 'auditoria'
  | 'ajustes'
  | 'buscar'
  | 'mas'
  | 'editar'
  | 'eliminar'
  | 'cerrar'
  | 'volver'
  | 'adelante'
  | 'atras'
  | 'salir'
  | 'filtro'
  | 'menu'
  | 'descargar'
  | 'subir'
  | 'refrescar'
  | 'marca'
  | 'alerta'
  | 'exito'
  | 'informacion'
  | 'reloj'
  | 'telefono'
  | 'documento'
  | 'bot'
  | 'persona'
  | 'escalar'
  | 'sin-datos'
  | 'sin-resultados'
  | 'error'
  | 'pipeline'
  | 'temperatura'
  | 'arrastrar'
  | 'plegar-panel'
  | 'expandir-panel'
  | 'externo'
  | 'etiqueta'
  | 'correo'
  | 'candado'
  | 'ojo'
  | 'ojo-cerrado'
  | 'opciones'
  | 'conexiones'
  | 'copiar'
  | 'caja'
  | 'tareas'
  | 'confirmar'
  | 'pasar'
  | 'seguimiento'
  | 'orden'
  | 'pago'
  | 'campana'
  | 'promocion'
  | 'grafica'
  | 'escudo'
  | 'reparto'
  | 'reglas'
  | 'carpeta';

/**
 * Trazos de cada icono. Se dibujan sobre una rejilla de 24, con trazo de 1.75 y
 * extremos redondeados para que el conjunto se lea como una sola familia.
 * `currentColor` hereda el color del texto: un icono nunca trae color propio.
 */
const TRAZOS: Record<NombreIcono, string> = {
  inicio: '<path d="M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4v-5h-6v5H5a1 1 0 0 1-1-1z"/>',
  clientes:
    '<circle cx="12" cy="8" r="3.25"/><path d="M5.5 19.5a6.5 6.5 0 0 1 13 0"/>',
  leads:
    '<path d="M4 6h16M4 12h10M4 18h6"/><path d="M17.5 14.5 20 17l-2.5 2.5"/>',
  agenda:
    '<rect x="3.75" y="5" width="16.5" height="15" rx="2"/><path d="M8 3.5v3M16 3.5v3M3.75 10h16.5"/>',
  conversaciones:
    '<path d="M20 12.5a7 7 0 0 1-7 7H7l-3 2.5v-4.2A7 7 0 0 1 9.5 5h3.5a7 7 0 0 1 7 7z"/>',
  servicios:
    '<path d="M12 4.5v15M4.5 12h15"/><circle cx="12" cy="12" r="8"/>',
  usuarios:
    '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><path d="M16 6.2a3 3 0 0 1 0 5.6M17.5 19a5.6 5.6 0 0 0-2-4.3"/>',
  cuentas:
    '<path d="M4 20V9.5L12 4l8 5.5V20"/><path d="M4 20h16M9.5 20v-5h5v5"/>',
  auditoria:
    '<path d="M6 3.5h8.5L19 8v12.5H6z"/><path d="M14 3.5V8h5M9 12.5h6M9 16h4"/>',
  ajustes:
    '<circle cx="12" cy="12" r="3"/><path d="M12 3v2.2M12 18.8V21M21 12h-2.2M5.2 12H3M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6M18.4 18.4l-1.6-1.6M7.2 7.2 5.6 5.6"/>',
  buscar: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>',
  mas: '<path d="M12 5v14M5 12h14"/>',
  editar: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m14.5 5.5 4 4"/>',
  eliminar:
    '<path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l1 13h9l1-13"/><path d="M10.5 11v5M13.5 11v5"/>',
  cerrar: '<path d="m6 6 12 12M18 6 6 18"/>',
  volver: '<path d="M20 12H4"/><path d="m10 6-6 6 6 6"/>',
  adelante: '<path d="m9 5 7 7-7 7"/>',
  atras: '<path d="m15 5-7 7 7 7"/>',
  salir: '<path d="M14.5 4.5H6a1.5 1.5 0 0 0-1.5 1.5v12A1.5 1.5 0 0 0 6 19.5h8.5"/><path d="M17 8.5 20.5 12 17 15.5M20.5 12H10"/>',
  filtro: '<path d="M4 6h16l-6.2 7.3V19l-3.6-2v-3.7z"/>',
  // Abrir el menú en el celular: tres rayas.
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  descargar: '<path d="M12 4v10"/><path d="m8 10.5 4 4 4-4"/><path d="M5 19h14"/>',
  subir: '<path d="M12 15V5"/><path d="m8 8.5 4-4 4 4"/><path d="M5 19h14"/>',
  refrescar:
    '<path d="M19 12a7 7 0 1 1-2.2-5.1"/><path d="M19.5 4v4h-4"/>',
  marca: '<path d="M15 8h9a16 16 0 0 1 0 32h-9" transform="scale(0.5)"/>',
  alerta: '<path d="M12 4.5 21 20H3z"/><path d="M12 10v4.2M12 17.2v.1"/>',
  exito: '<circle cx="12" cy="12" r="8"/><path d="m8.5 12.2 2.4 2.4 4.6-4.8"/>',
  informacion: '<circle cx="12" cy="12" r="8"/><path d="M12 11v5.2M12 8v.1"/>',
  reloj: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
  telefono:
    '<path d="M7 3.8 9.2 8 7.4 9.9a12 12 0 0 0 4.7 4.7L14 12.8l4.2 2.2v3.4a1.6 1.6 0 0 1-1.8 1.6A15.5 15.5 0 0 1 3.8 6.6 1.6 1.6 0 0 1 5.4 4.8z"/>',
  documento:
    '<path d="M6.5 3.5h7L18 8v12.5H6.5z"/><path d="M13 3.5V8h5"/>',
  bot: '<rect x="4.5" y="8" width="15" height="11" rx="2.5"/><path d="M12 4.2V8M8.8 13v1.6M15.2 13v1.6"/><circle cx="12" cy="3.6" r="1.1"/>',
  persona: '<circle cx="12" cy="8" r="3.25"/><path d="M5.5 19.5a6.5 6.5 0 0 1 13 0"/>',
  escalar: '<path d="M12 19.5V5"/><path d="m6.5 10.5 5.5-5.5 5.5 5.5"/>',
  'sin-datos':
    '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M3.5 10h17M8.5 18.5v-8.5"/>',
  'sin-resultados':
    '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m14.8 14.8 4.7 4.7"/><path d="m8.5 8.5 4 4M12.5 8.5l-4 4"/>',
  error: '<circle cx="12" cy="12" r="8"/><path d="m9 9 6 6M15 9l-6 6"/>',
  // Embudo: las tres columnas del pipeline, de más ancha a más estrecha.
  pipeline: '<path d="M4 6h16l-6 7v6l-4-2.2V13z"/>',
  // Termómetro: la temperatura del lead, sin recurrir a un emoji de fuego.
  temperatura:
    '<path d="M10 14.2V6a2 2 0 0 1 4 0v8.2"/><circle cx="12" cy="17" r="3.2"/><path d="M16.5 7h2.5M16.5 10.5h2"/>',
  // Asa de arrastre: dos columnas de puntos, el gesto universal de mover.
  arrastrar:
    '<circle cx="9.5" cy="6.5" r="1.1"/><circle cx="14.5" cy="6.5" r="1.1"/><circle cx="9.5" cy="12" r="1.1"/><circle cx="14.5" cy="12" r="1.1"/><circle cx="9.5" cy="17.5" r="1.1"/><circle cx="14.5" cy="17.5" r="1.1"/>',
  // Plegar el panel lateral: el marco de la pantalla con la columna del menú
  // marcada y una flecha que indica hacia dónde se va. Un chevron suelto no
  // decía qué se pliega —podía ser un grupo, la página o el navegador—; esto
  // dibuja el propio panel.
  'plegar-panel':
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.5 4.5v15"/><path d="m16.5 9.5-2.5 2.5 2.5 2.5"/>',
  'expandir-panel':
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.5 4.5v15"/><path d="m13.5 9.5 2.5 2.5-2.5 2.5"/>',
  // Flecha que sale de una caja: el enlace abre otra aplicación en otra pestaña.
  externo: '<path d="M14 4.5h5.5V10M19.5 4.5 11 13"/><path d="M18 14v4.5a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1H10"/>',
  // Etiqueta colgante con su ojal: el catálogo de etiquetas de Chatwoot.
  etiqueta: '<path d="M4.5 4.5h7l8 8-7 7-8-8z"/><circle cx="8.5" cy="8.5" r="1.2"/>',
  // Sobre: campo de correo.
  correo: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4.5 7.5 7.5 5.5 7.5-5.5"/>',
  // Candado: campo de contraseña.
  candado:
    '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5M12 14.5v2"/>',
  // Ojo abierto / tachado: mostrar u ocultar lo que se escribe en la contraseña.
  ojo: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  'ojo-cerrado':
    '<path d="M10.6 5.6c.5-.1.9-.1 1.4-.1 6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.6 3.4M6.2 7.4A15.5 15.5 0 0 0 2.5 12s3.5 6.5 9.5 6.5c1.6 0 3-.4 4.3-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M4 4l16 16"/>',
  // Tres puntos: el menú «⋯» con las opciones de algo (un pipeline, una etapa del tablero).
  opciones: '<circle cx="5.5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18.5" cy="12" r="1.4"/>',
  // «Conexiones», un enchufe.
  conexiones: '<path d="M9 3.5v4M15 3.5v4"/><path d="M7 7.5h10v3a5 5 0 0 1-10 0z"/><path d="M12 15.5v5"/>',
  // Dos hojas superpuestas: copiar al portapapeles (QA #17; antes se usaba el de documento).
  copiar:
    '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  // «Inventario»: una caja.
  caja: '<path d="M4 8 12 4l8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>',
  // «Para hoy»: una lista con sus marcas de hecho.
  tareas: '<path d="M10 6.5h10M10 12h10M10 17.5h10"/><path d="m4 6.5 1.4 1.4L8 5.3M4 12l1.4 1.4L8 10.8M4 17.5l1.4 1.4L8 16.3"/>',
  // «Confirmaciones»: el calendario con una marca.
  confirmar:
    '<rect x="3.75" y="5" width="16.5" height="15" rx="2"/><path d="M8 3.5v3M16 3.5v3M3.75 10h16.5"/><path d="m9 14.8 2 2 4-4"/>',
  // «Pasar»: una ficha con la flecha hacia otro lugar.
  pasar: '<rect x="3.5" y="5" width="10" height="14" rx="1.5"/><path d="M6.5 9h4M6.5 12.5h4"/><path d="M15.5 12h5"/><path d="m18 9 3 3-3 3"/>',
  // «Seguimiento»: la flecha que vuelve, el cliente después del servicio.
  seguimiento: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>',
  // «Órdenes»: el portapapeles con los ítems.
  orden: '<rect x="5.5" y="4.5" width="13" height="16" rx="1.5"/><path d="M9.5 3.5h5v2.5h-5z"/><path d="M8.5 10.5h7M8.5 14h7M8.5 17.5h4"/>',
  // «Pagos»: un billete.
  pago: '<rect x="3" y="6.5" width="18" height="11" rx="1.5"/><circle cx="12" cy="12" r="2.5"/><path d="M6.5 10v4M17.5 10v4"/>',
  // «Campañas»: un megáfono.
  campana:
    '<path d="M4 10v4a1 1 0 0 0 1 1h2.5L15 19V5L7.5 9H5a1 1 0 0 0-1 1z"/><path d="M8 15v3.5a1 1 0 0 0 1 1h1.5M18 9.5a3.5 3.5 0 0 1 0 5"/>',
  // «Promociones»: el signo de porcentaje en un círculo.
  promocion: '<circle cx="12" cy="12" r="8"/><path d="m9 15 6-6"/><circle cx="9.5" cy="9.5" r="1"/><circle cx="14.5" cy="14.5" r="1"/>',
  // «Supervisión»: una gráfica que sube.
  grafica: '<path d="M4 4.5v15.5h16"/><path d="m7.5 15 3.5-4 3 2.5 5-6"/>',
  // «Auditoría»: el escudo con su marca.
  escudo: '<path d="M12 3.5 19 6v5.5c0 4.3-3 7.6-7 9-4-1.4-7-4.7-7-9V6z"/><path d="m9 12 2 2 4-4"/>',
  // «Asignación y calificación»: un camino que se reparte en dos.
  reparto: '<path d="M4 12h5l4-5.5h7M9 12l4 5.5h7"/><path d="m18 4.5 2 2-2 2M18 15.5l2 2-2 2"/>',
  // «Reglas»: los controles deslizantes de una configuración.
  reglas:
    '<path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="17" r="2"/>',
  // «Reglas de documentos»: la carpeta de las categorías.
  carpeta: '<path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
};

/**
 * Icono SVG del CRM. La interfaz no usa emojis ni fuentes de icono externas:
 * todo el trazo vive en el proyecto y hereda el color del texto, para que un
 * mismo icono sirva en un botón, en un estado o sobre el azul de la marca.
 */
@Component({
  selector: 'app-icono',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span class="icono" [style.width.px]="tamano()" [style.height.px]="tamano()" [innerHTML]="svg()"></span>`,
  styles: [
    `
      /* el anfitrión era «inline» y su caja se apoyaba en la línea base del texto de al lado, con el hueco
         de los descendentes debajo: en un botón el icono quedaba 1–3 px más arriba que el texto. Como caja flexible
         sin interlineado mide exactamente lo que el icono y se centra con el resto de la fila. */
      :host {
        display: inline-flex;
        flex: none;
        line-height: 0;
        vertical-align: middle;
      }
      .icono {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
      }
      .icono ::ng-deep svg {
        width: 100%;
        height: 100%;
        display: block;
      }
    `,
  ],
})
export class IconoComponent {
  private sanitizador = inject(DomSanitizer);

  private readonly nombreIcono = signal<NombreIcono>('informacion');
  private readonly tamanoPx = signal(20);

  /** Nombre del icono a dibujar. */
  @Input({ required: true })
  set nombre(valor: NombreIcono) {
    this.nombreIcono.set(valor);
  }

  /** Lado del icono en píxeles (cuadrado). */
  @Input()
  set tamanoIcono(valor: number) {
    this.tamanoPx.set(valor);
  }

  readonly tamano = computed(() => this.tamanoPx());

  readonly svg = computed<SafeHtml>(() => {
    const trazo = TRAZOS[this.nombreIcono()];
    // El contenido es una constante del propio módulo, nunca entrada del
    // usuario: por eso se marca como confiable para poder inyectarlo inline.
    return this.sanitizador.bypassSecurityTrustHtml(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"
         stroke="currentColor" stroke-width="1.75" stroke-linecap="round"
         stroke-linejoin="round" aria-hidden="true" focusable="false">${trazo}</svg>`,
    );
  });
}
