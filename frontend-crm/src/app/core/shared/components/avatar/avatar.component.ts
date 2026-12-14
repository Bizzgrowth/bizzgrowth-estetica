import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Input,
  OnDestroy,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { gaze } from 'blobatar/gaze';
import { _parts } from 'blobatar/internal';
import { PerfilNegocioService } from '../../services/perfil-negocio.service';

/** Cuánto se desplazan los ojos, en unidades del viewBox. La librería recomienda 1,5–4. */
const RECORRIDO_MIRADA = 3;

/** Lo que devuelve `_parts`: las piezas del avatar ya listas para animar. */
interface PiezasAvatar {
  /** Clases del motor para el grupo raíz (`mo-root`, `mo-always`…). */
  cls: string;
  /** Fondo opcional. */
  bg: { d: string; fill: string } | null;
  /** Marcado interno, con las capas `mo-breathe`, `mo-bob`, `mo-eyes`. */
  inner: string;
  /** Tiempos de esta persona: cuándo parpadea, cada cuánto mira, hacia dónde. */
  vars: Record<string, string>;
}

/**
 * Avatar de una persona, generado a partir de su nombre, o su foto si subió
 * una (`foto`, migración 066).
 *
 * Usa `blobatar` (MIT, sin dependencias): **el dibujo se genera aquí, en el
 * navegador**, no se pide a ningún servicio. Eso es lo que permite usarlo en
 * este producto: mandar nombres de usuarias a un tercero para que devuelva una
 * imagen sería una transferencia de datos personales, y esto no sale del equipo.
 *
 * Es determinista: el mismo nombre da siempre el mismo avatar —y los mismos
 * tiempos de parpadeo—, así que cada persona se reconoce de un vistazo.
 *
 * **Por qué `_parts` y no `blobatar()`.** La función pública devuelve un SVG
 * plano, sin las capas que necesita `motion.css`; las capas las monta el
 * renderer que usan los adaptadores de React y Vue, y para Angular no hay
 * adaptador. `_parts` es ese mismo renderer, y es exactamente lo que llama el
 * componente de React por dentro: devuelve el marcado interno con
 * `mo-breathe` / `mo-bob` / `mo-eyes`, las clases de la raíz y las variables de
 * tiempo. Aquí solo se envuelve en el `<svg>`, que es lo que React hace en JSX.
 */
@Component({
  selector: 'app-avatar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (mostrarFoto()) {
      <!-- Foto que subió la persona (066). [src] normal: el sanitizador de
           Angular ya admite data:image/…, no hace falta saltárselo. Si no
           carga, se cae al avatar generado. -->
      <img
        class="avatar avatar--foto"
        [src]="urlFoto()"
        [attr.width]="tamano"
        [attr.height]="tamano"
        [style.width.px]="tamano"
        [style.height.px]="tamano"
        alt=""
        aria-hidden="true"
        decoding="async"
        (error)="fotoFallida.set(true)"
      />
    } @else if (piezas(); as p) {
      <svg
        #lienzo
        class="avatar"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 100 100"
        [attr.width]="tamano"
        [attr.height]="tamano"
        [style]="estilo()"
        aria-hidden="true"
      >
        <title>{{ nombre }}</title>
        @if (p.bg; as fondo) {
          <path [attr.d]="fondo.d" [attr.fill]="fondo.fill" />
        }
        <g [attr.class]="p.cls" [innerHTML]="interior()"></g>
      </svg>
    } @else {
      <span
        class="avatar avatar--iniciales"
        [style.width.px]="tamano"
        [style.height.px]="tamano"
        [style.font-size.px]="tamano * 0.4"
        aria-hidden="true"
      >
        {{ iniciales() }}
      </span>
    }
  `,
  styles: [
    `
      /*
       * El recorte va en el elemento HTML que envuelve el dibujo, no solo en el
       * <svg>: las capas «respira» y «se mece» de blobatar mueven el dibujo con
       * transform, y el recorte con border-radius del <svg> raíz no es fiable
       * en todos los navegadores (en «Mi cuenta», a 96 px, se salía del
       * círculo). Aquí queda siempre dentro, con foto o sin ella y a cualquier
       * tamaño (34 px del menú, 44 px del desplegable, 96 px del perfil).
       * line-height: 0 quita el hueco de línea bajo un elemento en línea.
       */
      :host {
        display: inline-block;
        flex: none;
        vertical-align: middle;
        line-height: 0;
        border-radius: 50%;
        overflow: hidden;
      }

      .avatar {
        display: block;
        flex: none;
        border-radius: 50%;
        overflow: hidden;
      }

      .avatar--foto {
        object-fit: cover;
        background-color: var(--crm-acento-suave);
      }

      .avatar--iniciales {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background-color: var(--crm-acento-suave);
        color: var(--crm-acento-fuerte);
        font-weight: 700;
        /* El host pone line-height: 0; las iniciales sí necesitan su línea. */
        line-height: 1;
        user-select: none;
      }
    `,
  ],
})
export class AvatarComponent implements OnDestroy {
  private sanitizador = inject(DomSanitizer);
  private readonly perfilNegocio = inject(PerfilNegocioService);

  private readonly semilla = signal('');
  private readonly modo = signal<'hover' | 'always'>('hover');
  private readonly sigueCursor = signal(false);
  /** Foto que subió la persona; vacía o nula = avatar generado. */
  protected readonly urlFoto = signal<string | null>(null);
  /** La foto no cargó (dañada o cortada): se muestra el generado. */
  protected readonly fotoFallida = signal(false);
  protected readonly mostrarFoto = computed(() => !!this.urlFoto() && !this.fotoFallida());
  private readonly lienzo = viewChild<ElementRef<SVGSVGElement>>('lienzo');

  /** Nombre de la persona. Es lo único que decide el dibujo. */
  @Input()
  set nombre(valor: string) {
    this.semilla.set((valor ?? '').trim());
  }
  get nombre(): string {
    return this.semilla();
  }

  /**
   * Foto de perfil (data URL de la API, migración 066). Si viene, se muestra
   * en vez del dibujo; si es `null` o no carga, vuelve el avatar generado.
   */
  @Input()
  set foto(valor: string | null | undefined) {
    this.urlFoto.set(valor || null);
    this.fotoFallida.set(false);
  }

  /** Lado en píxeles. */
  @Input() tamano = 36;

  /**
   * Cuándo se mueve.
   *
   * `hover` es el modo para listas: se anima solo el que tiene el cursor
   * encima. Veinte figuras moviéndose a la vez son ruido, y además son veinte
   * animaciones vivas. `always` se reserva para el avatar único de la
   * cabecera, donde ese argumento no aplica.
   */
  @Input()
  set animar(valor: 'hover' | 'always') {
    this.modo.set(valor);
  }

  /** Si los ojos siguen al cursor. */
  @Input()
  set mirada(valor: boolean) {
    this.sigueCursor.set(valor);
  }

  private soltarMirada: (() => void) | null = null;

  constructor() {
    effect(() => {
      // Se reengancha cada vez que cambian las piezas: al regenerarse el SVG,
      // el driver anterior apuntaría a un nodo que ya no existe.
      this.piezas();
      const svg = this.lienzo()?.nativeElement;
      this.soltarMirada?.();
      this.soltarMirada = null;
      if (!this.sigueCursor() || !svg) return;

      // Se espera un fotograma antes de enganchar. Este componente puede vivir
      // dentro de un `mat-menu`, que monta su contenido al abrirse: si el
      // driver se construye mientras el SVG todavía está fuera del documento,
      // arranca midiendo un elemento sin caja y no vuelve a intentarlo, así que
      // los ojos se quedan quietos sin que nada falle.
      const id = requestAnimationFrame(() => {
        if (!svg.isConnected) return;
        try {
          // `target: 'pointer'` hay que decirlo: construir el driver arma la
          // capa pero no la apunta a nada.
          const driver = gaze(svg, { target: 'pointer' });
          this.soltarMirada = () => driver.stop();
        } catch {
          // El seguimiento del cursor es lo más prescindible de todo esto.
          this.soltarMirada = null;
        }
      });
      this.soltarMirada = () => cancelAnimationFrame(id);
    });
  }

  ngOnDestroy(): void {
    this.soltarMirada?.();
  }

  readonly piezas = computed<PiezasAvatar | null>(() => {
    const nombre = this.semilla();
    if (!nombre || this.perfilNegocio.avataresConIniciales()) return null;
    try {
      return _parts(nombre, { animate: this.modo() }) as PiezasAvatar;
    } catch {
      // Un avatar es decoración: si falla, se cae a las iniciales y la
      // cabecera sigue funcionando.
      return null;
    }
  });

  /** El marcado interno viene de la librería, no de ninguna entrada de usuario. */
  readonly interior = computed<SafeHtml>(() =>
    this.sanitizador.bypassSecurityTrustHtml(this.piezas()?.inner ?? ''),
  );

  /**
   * Variables de tiempo y, si procede, el recorrido de la mirada.
   *
   * `--mo-track-travel` va aquí, en el propio `<svg>`, porque es de donde los
   * ojos lo heredan; sin él la capa está armada pero no se mueve.
   */
  readonly estilo = computed(() => {
    const vars = this.piezas()?.vars ?? {};
    const sigue = this.sigueCursor();

    const partes = Object.entries(vars).map(([clave, valor]) => {
      // Con el seguimiento activo, las cuatro variables de la mirada pasan a
      // su forma `seed`. `gaze.css` calcula `--mo-look-x` a partir de
      // `--mo-look-seed-x` y de cuánto manda el cursor; si se escribe
      // `--mo-look-x` directamente se pisa ese cálculo y los ojos se quedan
      // quietos aunque el driver esté corriendo.
      const mirada = sigue && /^--mo-look-(x|y|mx|my)$/.test(clave);
      return `${mirada ? clave.replace('--mo-look-', '--mo-look-seed-') : clave}:${valor}`;
    });

    // El recorrido es lo que activa la capa: `--mo-track-travel` nace en 0 px,
    // así que sin esto el avatar está armado pero no sigue a nada.
    if (sigue) partes.push(`--mo-track-travel:${RECORRIDO_MIRADA}px`);
    return partes.join(';');
  });

  /** Respaldo cuando no hay nombre o el generador falla. */
  readonly iniciales = computed(() => {
    const partes = this.semilla().split(/\s+/).filter(Boolean);
    const primera = partes[0]?.charAt(0) ?? '';
    const segunda = partes.length > 1 ? (partes[partes.length - 1]?.charAt(0) ?? '') : '';
    return (primera + segunda).toUpperCase();
  });
}
