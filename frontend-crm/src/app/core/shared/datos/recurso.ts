/**
 * Datos de pantalla con caché en memoria y refresco automático.
 *
 * Lo que el usuario ve:
 * - **La primera vez** que abre una pantalla, el logo con el círculo girando
 *   (`<app-cargando-marca />`) hasta que llegan los datos.
 * - **Al volver** a una pantalla ya vista, lo que había, al instante, y se
 *   actualiza por detrás sin parpadeo ni loader.
 * - **Sin botón «Actualizar».** Cada 60 s con la pestaña visible, y al volver
 *   a la pestaña. Con la pestaña oculta o un diálogo abierto no se pide nada.
 *
 * Para no saturar: una sola petición por clave aunque la pidan varias
 * pantallas, ningún refresco encima de otro, recursos escalonados, espera
 * doble tras cada error (60 s, 2 min, 4 min… hasta 10 min) y nada de sondeo
 * cuando la pantalla se destruye. La caché es solo de memoria (son datos de
 * clientes): se borra al recargar, al cerrar sesión y al cambiar de cuenta.
 *
 * ─── Cómo migrar una pantalla (5 pasos) ─────────────────────────────────────
 *
 * 1. **Cada lectura, un `recurso`.** En lugar de `cargando`/`datos` a mano y
 *    `ngOnInit() { this.cargar() }`, declara un campo:
 *      `readonly clientes = recurso('clientes:lista', () => this.api.listar());`
 *    La clave es `<módulo>:<qué>[:<parámetros>]`. Si depende de un filtro o de
 *    una página, pásala como función: `() => 'clientes:lista:' + pagina()`,
 *    y el cargador lee los mismos signals. Si el rol puede no tener permiso,
 *    `{ cuando: () => sesion.puede('cliente:leer') }`. Misma clave = mismos
 *    datos con la misma forma: dos pantallas que comparten clave comparten la
 *    respuesta, así que si un cargador la transforma (`map`), usa otra clave.
 *    Importa `recurso` de aquí y `AlmacenDatos` de `./almacen-datos.service`.
 * 2. **La plantilla lee signals:** `clientes.datos()`, `clientes.error()`,
 *    `clientes.tieneDatos()`. `primeraCarga()` solo es verdadero sin nada en
 *    caché; `actualizando()` es el refresco de fondo y NO debe pintar loader.
 * 3. **Carga de la pantalla:**
 *      `@if (clientes.primeraCarga()) { <app-cargando-marca /> }
 *       @else if (clientes.error() && !clientes.tieneDatos()) { …error con «Reintentar» → clientes.recargar() }
 *       @else { <div appAparecer> …contenido… </div> }`
 *    Para un bloque dentro de la pantalla, `<app-cargando-marca variante="linea" />`.
 *    `CargandoMarcaComponent` y `AparecerDirective` están en
 *    `core/shared/components/cargando-marca/`.
 *    Si el refresco falla con datos a la vista, no los quites: avisa que no se
 *    pudo actualizar y de qué hora son (`actualizadoEn()`), como el Dashboard.
 * 4. **Quita el botón «Actualizar» / «Recalcular»** y su método `cargar()`.
 *    Los «Reintentar» de un error sí se quedan (llaman a `recargar()`). Ojo:
 *    si el botón no solo lee sino que manda al servidor a recalcular (un
 *    POST), quitarlo cambia lo que hace el sistema; eso no se decide aquí.
 * 5. **Tras escribir, invalida.** Al crear, editar o eliminar:
 *      `inject(AlmacenDatos).invalidar('clientes')`
 *    refresca ya las pantallas vivas con claves `clientes` o `clientes:…`
 *    y marca las demás como viejas para cuando se vuelvan a abrir.
 *
 * Referencia completa: `paginas/panel/inicio/` (Dashboard).
 */
import {
  DestroyRef,
  Injector,
  NgZone,
  assertInInjectionContext,
  computed,
  effect,
  inject,
  untracked,
  type Signal,
} from '@angular/core';
import type { Observable, Subscription } from 'rxjs';
import { AlmacenDatos, type EntradaDatos } from './almacen-datos.service';
import { AtencionPagina } from './atencion-pagina.service';

/** Refresco automático por defecto (decisión del usuario). */
export const INTERVALO_MS = 60_000;

/**
 * Por debajo de esto no se vuelve a pedir al reabrir la pantalla ni al volver
 * a la pestaña: ir y venir entre dos pantallas en segundos no debe disparar
 * una petición por cada vuelta.
 */
export const FRESCURA_MS = 5_000;

export interface OpcionesRecurso {
  /**
   * Si devuelve `false` no se pide nada y el recurso queda vacío, sin carga
   * ni error (p. ej. el rol no tiene el permiso que la API exige). Puede ser
   * un signal: al cambiar a `true` se pide.
   */
  cuando?: () => boolean;
  /** Cada cuánto se refresca solo. `0` lo apaga (sigue al volver y al invalidar). */
  intervaloMs?: number;
  /** Para crear el recurso fuera de un contexto de inyección. */
  injector?: Injector;
}

/** Lo que una pantalla lee de un recurso. Todo son signals. */
export interface Recurso<T> {
  /** Lo último que llegó para la clave, o `null` si nada. */
  readonly datos: Signal<T | null>;
  /** Hay respuesta en caché (aunque `T` admita `null`). */
  readonly tieneDatos: Signal<boolean>;
  /** Sin nada en caché y esperando la primera respuesta: es cuando se muestra el loader. */
  readonly primeraCarga: Signal<boolean>;
  /** Refresco de fondo con datos ya a la vista. No pinta loader. */
  readonly actualizando: Signal<boolean>;
  /** Mensaje del último intento fallido; se limpia con la siguiente respuesta buena. */
  readonly error: Signal<string | null>;
  /**
   * El último intento respondió 404: no existe o no está entre lo que esta persona puede ver. No es una caída: la
   * pantalla lo dice así y no ofrece «Reintentar».
   */
  readonly noEncontrado: Signal<boolean>;
  /** Hora de la última respuesta buena. */
  readonly actualizadoEn: Signal<Date | null>;
  /** Pide ya (botón «Reintentar»). Si hay una petición en vuelo, se suma a ella. */
  recargar(): void;
}

/**
 * Declara una lectura con caché. Se llama en un inicializador de campo o en
 * el constructor (contexto de inyección); al destruirse la pantalla deja de
 * sondear sola.
 *
 * @param clave   `<módulo>:<qué>[:<parámetros>]`, o una función si depende de signals.
 * @param cargador La petición (normalmente un método de un servicio que devuelve el `Observable` de `HttpClient`).
 */
export function recurso<T>(
  clave: string | (() => string),
  cargador: () => Observable<T>,
  opciones: OpcionesRecurso = {},
): Recurso<T> {
  if (!opciones.injector) assertInInjectionContext(recurso);
  const injector = opciones.injector ?? inject(Injector);
  const almacen = injector.get(AlmacenDatos);
  const atencion = injector.get(AtencionPagina);
  const intervalo = opciones.intervaloMs ?? INTERVALO_MS;
  const cuando = opciones.cuando ?? (() => true);
  const leerClave = typeof clave === 'string' ? () => clave : clave;
  const desfase = almacen.siguienteDesfase();
  const zona = injector.get(NgZone);

  /**
   * Las esperas del refresco van fuera de la zona de Angular y la petición
   * vuelve a entrar en ella. Con un `setTimeout` de 60 s dentro de la zona,
   * la app nunca queda «estable» (`fixture.whenStable()` se colgaba en las
   * pruebas de cada pantalla migrada) y cada vencimiento repintaba la app
   * entera aunque no hubiera nada que pedir.
   */
  const esperar = (accion: () => void, ms: number): ReturnType<typeof setTimeout> =>
    zona.runOutsideAngular(() => setTimeout(() => zona.run(accion), ms));

  /** La entrada de la caché que toca mirar ahora (cambia con la clave, la sesión o la cuenta). */
  const entrada = computed<EntradaDatos<T> | null>(() => {
    if (!cuando()) return null;
    const completa = almacen.claveCompleta(leerClave());
    return completa ? almacen.entrada<T>(completa) : null;
  });

  let actual: EntradaDatos<T> | null = null;
  let temporizador: ReturnType<typeof setTimeout> | null = null;
  let finPeticion: Subscription | null = null;

  const cancelarTemporizador = (): void => {
    if (temporizador !== null) clearTimeout(temporizador);
    temporizador = null;
  };

  /** Pide ya y, cuando termine (bien o mal), programa el siguiente refresco. */
  const pedir = (): void => {
    const objetivo = actual;
    if (!objetivo) return;
    cancelarTemporizador();
    finPeticion?.unsubscribe();
    finPeticion = almacen.pedir(objetivo, cargador).subscribe(() => {
      if (actual === objetivo) programar();
    });
  };

  /** Siguiente refresco: el intervalo (o el backoff tras errores) más el desfase propio. */
  const programar = (): void => {
    cancelarTemporizador();
    if (!actual || intervalo <= 0) return;
    temporizador = esperar(alVencer, almacen.espera(actual, intervalo) + desfase);
  };

  const alVencer = (): void => {
    temporizador = null;
    // Pestaña oculta: no se pide ni se reprograma; al volver se pide (ver abajo).
    if (!atencion.visible()) return;
    // Con un diálogo abierto se espera otro intervalo en vez de insistir.
    if (atencion.dialogoAbierto()) {
      programar();
      return;
    }
    pedir();
  };

  /**
   * Lo que la caché llama al invalidar esta clave.
   *
   * Si ya hay una lectura en vuelo, salió ANTES de la escritura y trae lo de
   * antes: pedir() devolvería esa misma lectura (dedup) y la pantalla se
   * quedaba con el dato viejo hasta el siguiente refresco (60 s). Se espera a
   * que termine y, si la entrada sigue invalidada, se pide otra.
   */
  const alInvalidar = (): void => {
    if (!atencion.visible() || !actual) return;
    const objetivo = actual;
    const enVuelo = objetivo.fin;
    if (!enVuelo) {
      pedir();
      return;
    }
    enVuelo.subscribe(() => {
      if (actual === objetivo && objetivo.invalidada) pedir();
    });
  };

  const soltar = (): void => {
    cancelarTemporizador();
    finPeticion?.unsubscribe();
    finPeticion = null;
    actual?.observadores.delete(alInvalidar);
    actual = null;
  };

  // Engancha el recurso a su entrada cada vez que esta cambia.
  effect(
    () => {
      const siguiente = entrada();
      untracked(() => {
        if (siguiente === actual) return;
        soltar();
        if (!siguiente) return;
        actual = siguiente;
        siguiente.observadores.add(alInvalidar);
        // Con la pestaña oculta no se pide; al volver, sí (la entrada estará vieja).
        if (atencion.visible() && almacen.vieja(siguiente, FRESCURA_MS)) pedir();
        else programar();
      });
    },
    { injector },
  );

  // Al volver a la pestaña: refresca lo viejo, cada recurso tras su desfase.
  // Tras un error se respeta el backoff: no se reintenta por volver.
  const alVolver = atencion.alVolver.subscribe(() => {
    if (!actual) return;
    cancelarTemporizador();
    temporizador = esperar(() => {
      temporizador = null;
      if (!actual || !atencion.visible()) return;
      const puedePedir = !atencion.dialogoAbierto() && (actual.fallos === 0 || !actual.hay());
      if (puedePedir && almacen.vieja(actual, FRESCURA_MS)) pedir();
      else programar();
    }, desfase);
  });

  injector.get(DestroyRef).onDestroy(() => {
    alVolver.unsubscribe();
    soltar();
  });

  const tieneDatos = computed(() => entrada()?.hay() ?? false);
  const error = computed(() => entrada()?.error() ?? null);

  return {
    datos: computed(() => entrada()?.datos() ?? null),
    tieneDatos,
    primeraCarga: computed(() => entrada() !== null && !tieneDatos() && error() === null),
    actualizando: computed(() => tieneDatos() && (entrada()?.enVuelo() ?? false)),
    error,
    noEncontrado: computed(() => entrada()?.noEncontrado() ?? false),
    actualizadoEn: computed(() => {
      const ms = entrada()?.obtenidoEn() ?? null;
      return ms === null ? null : new Date(ms);
    }),
    recargar: () => {
      // Puede llamarse antes de que el effect enganche la entrada.
      if (!actual) {
        const siguiente = untracked(entrada);
        if (!siguiente) return;
        actual = siguiente;
        siguiente.observadores.add(alInvalidar);
      }
      pedir();
    },
  };
}
