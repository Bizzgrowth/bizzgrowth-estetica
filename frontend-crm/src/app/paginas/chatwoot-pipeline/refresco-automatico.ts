import { DestroyRef, inject } from '@angular/core';
import { AtencionPagina } from '../../core/shared/datos/atencion-pagina.service';
import { FRESCURA_MS, INTERVALO_MS } from '../../core/shared/datos/recurso';

/** Techo de la espera tras errores seguidos: el mismo de la caché (`almacen-datos.service.ts`). */
const MAX_ESPERA_MS = 10 * 60_000;

export interface OpcionesRefrescoAutomatico {
  /**
   * Mientras devuelva `true` no se refresca y se espera otro intervalo: p. ej.
   * con un formulario abierto, para no mover lo que la persona está editando.
   */
  pausar?: () => boolean;
  intervaloMs?: number;
}

/** Lo que la página le dice al refresco de cada carga suya. */
export interface RefrescoAutomatico {
  /** Empieza una carga: se cancela el refresco pendiente para no lanzar uno encima. */
  empezo(): void;
  /** Terminó la carga: se programa la siguiente, más tarde si falló (60 s, 2 min, 4 min… hasta 10 min). */
  termino(bien: boolean): void;
  /** No hay nada que refrescar (p. ej. sin sesión): se para hasta la próxima carga. */
  detener(): void;
}

/**
 * Refresco automático para las páginas que se abren dentro de Chatwoot y para
 * las piezas que también viven allí (pipeline, respuestas y prompt de la IA,
 * servicios y claves).
 *
 * ¿Por qué no `recurso()`? Dentro del iframe de Chatwoot no hay `authGuard`:
 * la página habla con la API con el token de `localStorage` y
 * `SesionService.usuario()` sigue en `null`. La caché (`AlmacenDatos`) no pide
 * ni guarda nada sin usuario, porque cada clave lleva delante el usuario y la
 * cuenta; así que `recurso()` ahí se quedaría vacío. Esto aplica las mismas
 * reglas sin caché: cada 60 s solo con la pestaña visible, nada con un
 * diálogo abierto, nunca una carga encima de otra, espera doble tras cada
 * error y, al volver a la pestaña, se pide si lo que hay ya no es reciente.
 *
 * Se crea en un inicializador de campo (contexto de inyección); al destruirse
 * la página deja de sondear sola.
 */
export function refrescoAutomatico(refrescar: () => void, opciones: OpcionesRefrescoAutomatico = {}): RefrescoAutomatico {
  const atencion = inject(AtencionPagina);
  const intervalo = opciones.intervaloMs ?? INTERVALO_MS;
  const pausar = opciones.pausar ?? (() => false);

  let temporizador: ReturnType<typeof setTimeout> | null = null;
  /** Hay algo a la vista que refrescar. */
  let activo = false;
  let enCurso = false;
  let fallos = 0;
  let ultimaBuena = 0;
  let destruido = false;

  const cancelar = (): void => {
    if (temporizador !== null) clearTimeout(temporizador);
    temporizador = null;
  };

  const programar = (): void => {
    cancelar();
    if (destruido || !activo || enCurso || intervalo <= 0) return;
    const espera = fallos === 0 ? intervalo : Math.min(intervalo * 2 ** fallos, Math.max(MAX_ESPERA_MS, intervalo));
    temporizador = setTimeout(alVencer, espera);
  };

  const alVencer = (): void => {
    temporizador = null;
    // Pestaña oculta: no se pide ni se reprograma; al volver se pide.
    if (!atencion.visible()) return;
    if (atencion.dialogoAbierto() || pausar()) {
      programar();
      return;
    }
    refrescar();
  };

  const alVolver = atencion.alVolver.subscribe(() => {
    if (!activo || enCurso) return;
    // Tras un error se respeta la espera: volver a la pestaña no reintenta.
    const puede = fallos === 0 && !atencion.dialogoAbierto() && !pausar();
    if (puede && Date.now() - ultimaBuena >= FRESCURA_MS) refrescar();
    else programar();
  });

  inject(DestroyRef).onDestroy(() => {
    alVolver.unsubscribe();
    destruido = true;
    activo = false;
    cancelar();
  });

  return {
    empezo: () => {
      enCurso = true;
      cancelar();
    },
    termino: bien => {
      enCurso = false;
      activo = true;
      if (bien) {
        fallos = 0;
        ultimaBuena = Date.now();
      } else {
        fallos += 1;
      }
      programar();
    },
    detener: () => {
      enCurso = false;
      activo = false;
      cancelar();
    },
  };
}
