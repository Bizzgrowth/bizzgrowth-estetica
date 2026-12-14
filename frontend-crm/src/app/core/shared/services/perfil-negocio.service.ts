import { HttpClient } from '@angular/common/http';
import { computed, Injectable, signal } from '@angular/core';
import { TranslateLoader, type TranslationObject } from '@ngx-translate/core';
import { TranslateHttpLoader } from '@ngx-translate/http-loader';
import { catchError, forkJoin, map, of, type Observable } from 'rxjs';

/**
 * Perfil de negocio (`public/assets/negocio.json`): adapta el panel a un rubro sin tocar el código del producto.
 *
 * - `ocultar`: rutas del menú que no se muestran (p. ej. `"/panel/inventario"`). La ruta sigue existiendo y su
 *   permiso se respeta igual; solo sale del menú.
 * - `menu`: rótulo del menú por ruta (`{ "/panel/documentos": "Consentimientos y documentos" }`).
 * - `traducciones`: claves de `i18n/es.json` que se reemplazan al cargar (`{ "PANEL.CLIENTES": "Clientas" }`). Como
 *   el menú, la miga y los títulos de las pantallas usan esas claves, el cambio se ve en todos a la vez.
 * - `marca`: nombre, subtítulo y logotipo (ruta a una imagen en `assets/`) que el menú lateral muestra en lugar
 *   del logotipo del producto. También pasa a ser el título de la pestaña del navegador.
 *
 * El archivo del repositorio va vacío (el producto tal cual). Cada despliegue copia el suyo encima, por ejemplo
 * `negocio.estetica.json` → `negocio.json`. Si falta o no se puede leer, el panel sigue como siempre.
 */
export interface PerfilNegocio {
  ocultar?: string[];
  menu?: Record<string, string>;
  traducciones?: Record<string, string>;
  marca?: MarcaNegocio;
  avatares?: 'dibujo' | 'iniciales';
}

/** Marca propia del negocio en el menú lateral. Sin ella se ve el logotipo del producto. */
export interface MarcaNegocio {
  nombre: string;
  subtitulo?: string;
  logo?: string;
  /** Letra del isotipo cuadrado (con el degradado del acento). Gana a `logo`: así el isotipo sigue al acento. */
  monograma?: string;
}

@Injectable({ providedIn: 'root' })
export class PerfilNegocioService {
  readonly perfil = signal<PerfilNegocio>({});

  /** La marca del negocio, solo si trae nombre. */
  readonly marca = computed<MarcaNegocio | undefined>(() => {
    const marca = this.perfil().marca;
    return marca && typeof marca.nombre === 'string' && marca.nombre.trim() ? marca : undefined;
  });

  /** Sin foto, mostrar iniciales en lugar del avatar dibujado. */
  readonly avataresConIniciales = computed(() => this.perfil().avatares === 'iniciales');

  /** La ruta del menú está oculta para este negocio. */
  oculta(ruta: string): boolean {
    return (this.perfil().ocultar ?? []).includes(ruta);
  }

  /** Rótulo del menú propio del negocio para esa ruta, o `undefined` si usa el de siempre. */
  rotulo(ruta: string): string | undefined {
    return this.perfil().menu?.[ruta];
  }
}

/** Pone `valor` en la clave con puntos (`PANEL.CLIENTES`) de un objeto de traducciones, sin mutar el original. */
function conClave(base: TranslationObject, clave: string, valor: string): TranslationObject {
  const [cabeza, ...resto] = clave.split('.');
  if (!cabeza) return base;
  if (resto.length === 0) return { ...base, [cabeza]: valor };
  const hijo = base[cabeza];
  const objeto = hijo && typeof hijo === 'object' && !Array.isArray(hijo) ? (hijo as TranslationObject) : {};
  return { ...base, [cabeza]: conClave(objeto, resto.join('.'), valor) };
}

/**
 * Cargador de traducciones: el `es.json` de siempre con las `traducciones` del perfil de negocio encima. De paso deja
 * el perfil en `PerfilNegocioService`, así el menú lo tiene cuando se pinta (las traducciones cargan al arrancar).
 */
export class CargadorTraduccionesNegocio implements TranslateLoader {
  private readonly base: TranslateHttpLoader;

  constructor(
    private readonly http: HttpClient,
    private readonly perfil: PerfilNegocioService,
  ) {
    this.base = new TranslateHttpLoader(http, './assets/i18n/', '.json');
  }

  getTranslation(idioma: string): Observable<TranslationObject> {
    const perfil$ = this.http.get<PerfilNegocio>('./assets/negocio.json').pipe(catchError(() => of<PerfilNegocio>({})));
    return forkJoin([this.base.getTranslation(idioma), perfil$]).pipe(
      map(([textos, perfil]) => {
        const seguro = perfil && typeof perfil === 'object' ? perfil : {};
        this.perfil.perfil.set(seguro);
        const nombre = this.perfil.marca()?.nombre;
        if (nombre && typeof document !== 'undefined') document.title = nombre;
        return Object.entries(seguro.traducciones ?? {}).reduce(
          (acumulado, [clave, valor]) => (typeof valor === 'string' ? conClave(acumulado, clave, valor) : acumulado),
          textos as TranslationObject,
        );
      }),
    );
  }
}
