import { Injectable, computed, effect, inject, signal, untracked, type WritableSignal } from '@angular/core';
import { AsyncSubject, defer, finalize, take, type Observable, type Subscription } from 'rxjs';
import { esErrorApi } from '../services/api.service';
import { SesionService } from '../services/sesion.service';

/** Mensaje cuando el error no viene del backend (red caída, CORS, etc.). */
const MENSAJE_SIN_CONEXION = 'Revisa la conexión e inténtalo de nuevo.';

/**
 * Tope de entradas en memoria. Las claves con filtros o páginas (`leads:lista?p=7`)
 * crecen sin límite si nadie las poda; se descartan primero las que ninguna
 * pantalla está mirando y que llevan más tiempo sin pedirse.
 */
const MAX_ENTRADAS = 60;

/** Techo del backoff tras errores seguidos: nunca más de 10 minutos. */
const MAX_ESPERA_MS = 10 * 60_000;

/** Separación entre los refrescos de recursos distintos, para no pedir todo a la vez. */
const ESCALON_MS = 600;
const ESCALONES = 8;

/**
 * Lo que la caché guarda de una clave. Los campos que la vista lee son
 * signals para que todas las pantallas que miran la misma clave se enteren
 * a la vez de la respuesta, sin volver a pedirla.
 */
export interface EntradaDatos<T> {
  readonly datos: WritableSignal<T | null>;
  /** Hay datos (aunque `T` admita `null`, esto dice si llegó respuesta). */
  readonly hay: WritableSignal<boolean>;
  readonly enVuelo: WritableSignal<boolean>;
  readonly error: WritableSignal<string | null>;
  /** El último intento respondió 404 (no existe o no está entre lo que esta persona puede ver). */
  readonly noEncontrado: WritableSignal<boolean>;
  /** Cuándo llegó la última respuesta buena (ms), o `null` si nunca. */
  readonly obtenidoEn: WritableSignal<number | null>;
  /** Errores seguidos: alargan la espera del siguiente intento (backoff). */
  fallos: number;
  /** Alguien escribió y esto ya no vale, aunque sea reciente. */
  invalidada: boolean;
  /** Recursos vivos mirando esta clave; cada uno deja aquí cómo refrescarse. */
  readonly observadores: Set<() => void>;
  /** Fin de la petición en curso; lo comparten todos los que la pidieron. */
  fin: AsyncSubject<void> | null;
  peticion: Subscription | null;
  /** Para podar: la última vez que alguien la pidió o la miró. */
  usadaEn: number;
}

/**
 * Caché en memoria de las lecturas del panel.
 *
 * - **Solo memoria.** Son datos de clientes: nada va a `localStorage`,
 *   `sessionStorage` ni IndexedDB. Recargar la página la borra.
 * - **Por usuario y cuenta.** Cada clave lleva delante el usuario y la cuenta
 *   activa, así un owner que cambia de cuenta no ve un instante los datos de
 *   la anterior. Al cerrar sesión se vacía entera; al cambiar de persona o
 *   de cuenta se borra lo que no es de la nueva.
 * - **Una petición por clave.** Si ya hay una en vuelo, quien llega se suma a
 *   ella (deduplicación) y tampoco se lanza un refresco encima de otro.
 *
 * Las pantallas no la usan directamente: usan `recurso()` (ver `recurso.ts`),
 * y `invalidar()` tras escribir.
 */
@Injectable({ providedIn: 'root' })
export class AlmacenDatos {
  private readonly sesion = inject(SesionService);
  private readonly entradas = new Map<string, EntradaDatos<unknown>>();

  /** Sube al vaciar: obliga a los recursos vivos a buscar su entrada otra vez. */
  private readonly generacion = signal(0);

  private turnos = 0;

  private enCargaPropia = false;

  /**
   * Verdadero solo mientras se suscribe una petición de este mecanismo.
   *
   * Pensado para el `SpinnerInterceptor`: las pantallas que usan `recurso()`
   * ya enseñan su propia carga (y el refresco de fondo no debe enseñar
   * ninguna), así que el velo global sobra. La suscripción a `HttpClient`
   * recorre los interceptores de forma síncrona, por eso basta con marcarla
   * alrededor del `subscribe`.
   */
  get cargandoPorSuCuenta(): boolean {
    return this.enCargaPropia;
  }

  /**
   * Usuario y cuenta activos. La cuenta sale del signal y, si aún no se ha
   * rellenado (owner/admin tras recargar), de la que se guardó al elegirla.
   */
  private readonly ambito = computed(() => {
    const usuario = this.sesion.usuario()?.id ?? '';
    const cuenta = this.sesion.cuentaActiva()?.id ?? this.sesion.cuentaId() ?? '';
    return `${usuario}|${cuenta}`;
  });

  constructor() {
    // Cerrar sesión borra todo; entrar con otra persona o cambiar de cuenta
    // borra lo que no es de la nueva. Se descarta solo lo ajeno (y no todo)
    // para que no importe si este efecto corre antes o después del de una
    // pantalla que ya se enganchó a la clave de la cuenta nueva.
    effect(() => {
      const ambito = this.sesion.usuario() === null ? null : this.ambito();
      untracked(() => this.descartarAjenas(ambito));
    });
  }

  /**
   * Clave interna (`usuario|cuenta#clave`) o `null` sin sesión: sin usuario no
   * se pide ni se guarda nada. Es reactiva a la sesión y al vaciado.
   */
  claveCompleta(clave: string): string | null {
    this.generacion();
    if (this.sesion.usuario() === null) return null;
    return `${this.ambito()}#${clave}`;
  }

  /** Devuelve la entrada de la clave, creándola vacía si no existe. */
  entrada<T>(claveCompleta: string): EntradaDatos<T> {
    let entrada = this.entradas.get(claveCompleta) as EntradaDatos<T> | undefined;
    if (!entrada) {
      this.podar();
      entrada = {
        datos: signal<T | null>(null),
        hay: signal(false),
        enVuelo: signal(false),
        error: signal<string | null>(null),
        noEncontrado: signal(false),
        obtenidoEn: signal<number | null>(null),
        fallos: 0,
        invalidada: false,
        observadores: new Set(),
        fin: null,
        peticion: null,
        usadaEn: Date.now(),
      };
      this.entradas.set(claveCompleta, entrada as EntradaDatos<unknown>);
    }
    entrada.usadaEn = Date.now();
    return entrada;
  }

  /**
   * Pide los datos de la entrada, salvo que ya haya una petición en vuelo: en
   * ese caso devuelve la misma. Así no hay dos peticiones iguales a la vez ni
   * un refresco que se monte sobre otro.
   *
   * Devuelve un aviso que se emite cuando la petición termina, bien o mal,
   * para que el recurso programe la siguiente. Se toma solo el primer valor:
   * el cargador es una lectura HTTP, que emite una vez.
   */
  pedir<T>(entrada: EntradaDatos<T>, cargador: () => Observable<T>): Observable<void> {
    if (entrada.fin) return entrada.fin;

    const fin = new AsyncSubject<void>();
    entrada.fin = fin;
    entrada.usadaEn = Date.now();
    entrada.invalidada = false;
    entrada.enVuelo.set(true);
    // Sin datos, el error anterior se quita para que vuelva a verse la carga.
    // Con datos se deja hasta que haya respuesta: si no, el aviso parpadearía.
    if (!entrada.hay()) entrada.error.set(null);

    this.enCargaPropia = true;
    try {
      // `defer`: un cargador que lanza al construirse llega como error y no
      // deja la entrada colgada en «en vuelo».
      entrada.peticion = defer(cargador)
        .pipe(
          take(1),
          finalize(() => {
            entrada.enVuelo.set(false);
            entrada.peticion = null;
            entrada.fin = null;
            fin.next();
            fin.complete();
          }),
        )
        .subscribe({
          next: datos => {
            entrada.datos.set(datos);
            entrada.hay.set(true);
            entrada.error.set(null);
            entrada.noEncontrado.set(false);
            entrada.obtenidoEn.set(Date.now());
            entrada.fallos = 0;
          },
          error: (error: unknown) => {
            entrada.fallos += 1;
            entrada.error.set(esErrorApi(error) ? error.mensaje : MENSAJE_SIN_CONEXION);
            entrada.noEncontrado.set(esErrorApi(error) && error.estado === 404);
          },
        });
    } finally {
      this.enCargaPropia = false;
    }
    return fin;
  }

  /**
   * ¿Hay que volver a pedirla? Sí si nunca llegó, si alguien la invalidó o si
   * tiene más de `frescuraMs`.
   */
  vieja(entrada: EntradaDatos<unknown>, frescuraMs: number): boolean {
    const obtenido = entrada.obtenidoEn();
    return entrada.invalidada || obtenido === null || Date.now() - obtenido >= frescuraMs;
  }

  /**
   * Cuánto esperar hasta el siguiente refresco: el intervalo normal, o el
   * doble por cada error seguido (60 s, 2 min, 4 min…) hasta 10 minutos.
   */
  espera(entrada: EntradaDatos<unknown>, intervaloMs: number): number {
    if (entrada.fallos === 0) return intervaloMs;
    return Math.min(intervaloMs * 2 ** entrada.fallos, Math.max(MAX_ESPERA_MS, intervaloMs));
  }

  /** Desfase fijo de cada recurso nuevo, para que sus refrescos no coincidan. */
  siguienteDesfase(): number {
    const turno = this.turnos % ESCALONES;
    this.turnos += 1;
    return turno * ESCALON_MS;
  }

  /**
   * Marca como viejas las claves de la cuenta activa que empiezan por alguno
   * de los prefijos, y refresca ya las que alguna pantalla está mirando.
   *
   * Se llama tras crear, editar o eliminar. Un prefijo casa con la clave
   * igual o con las que siguen tras `:` — `invalidar('leads')` alcanza
   * `leads:lista` y `leads:detalle:42`, pero no `leads-sla`.
   */
  invalidar(...prefijos: string[]): void {
    if (this.sesion.usuario() === null) return;
    const ambito = `${this.ambito()}#`;
    for (const [claveCompleta, entrada] of this.entradas) {
      if (!claveCompleta.startsWith(ambito)) continue;
      const clave = claveCompleta.slice(ambito.length);
      if (!prefijos.some(prefijo => clave === prefijo || clave.startsWith(`${prefijo}:`))) continue;
      entrada.invalidada = true;
      // Copia: un observador puede soltarse mientras se recorre.
      [...entrada.observadores].forEach(refrescar => refrescar());
    }
  }

  /**
   * Borra todo y corta las peticiones en vuelo. Las pantallas vivas vuelven a
   * buscar su entrada (y la piden de nuevo). La sesión ya vacía sola al
   * cerrarse o cambiar de cuenta; esto es para un caso explícito.
   */
  vaciar(): void {
    this.descartarAjenas(null);
    this.generacion.update(valor => valor + 1);
  }

  /** Borra las entradas que no son de `ambito` (todas si es `null`) y corta sus peticiones. */
  private descartarAjenas(ambito: string | null): void {
    const prefijo = ambito === null ? null : `${ambito}#`;
    const cortar: (Subscription | null)[] = [];
    for (const [clave, entrada] of [...this.entradas]) {
      if (prefijo !== null && clave.startsWith(prefijo)) continue;
      this.entradas.delete(clave);
      cortar.push(entrada.peticion);
    }
    cortar.forEach(peticion => peticion?.unsubscribe());
  }

  /** Entradas guardadas; solo para pruebas y diagnóstico. */
  get tamano(): number {
    return this.entradas.size;
  }

  private podar(): void {
    if (this.entradas.size < MAX_ENTRADAS) return;
    const libres = [...this.entradas.entries()]
      .filter(([, entrada]) => entrada.observadores.size === 0 && entrada.fin === null)
      .sort(([, a], [, b]) => a.usadaEn - b.usadaEn);
    const sobran = this.entradas.size - MAX_ENTRADAS + 1;
    libres.slice(0, sobran).forEach(([clave]) => this.entradas.delete(clave));
  }
}
