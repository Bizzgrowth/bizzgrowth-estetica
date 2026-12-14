import { HttpErrorResponse } from '@angular/common/http';
import type { Router, UrlTree } from '@angular/router';

/**
 * La contraseña que puso otra persona (Gestión, al crear la cuenta) sirve solo para entrar y cambiarla.
 *
 * El servidor lo aplica: mientras la cuenta tenga la marca, cualquier ruta que no sea el perfil propio responde 403 con
 * el código `contrasena_por_cambiar` (backend/src/nucleo/guardia.ts). El panel lo sabe por la sesión
 * (`usuario.debeCambiarContrasena`): la guarda de sesión lleva a esta pantalla antes de cualquier otra, y si una
 * petición recibe ese 403 (la marca llegó con la sesión ya abierta), el interceptor también.
 */
export const CODIGO_CONTRASENA_POR_CAMBIAR = 'contrasena_por_cambiar';

/** Pantalla propia, fuera del panel y sin menú, como «Activar el código de seguridad». */
export const RUTA_CAMBIAR_CONTRASENA = '/cambiar-contrasena';

/** ¿Es la respuesta de la API que exige cambiar la contraseña? */
export function esContrasenaPorCambiar(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse) || error.status !== 403) return false;
  const cuerpo: unknown = error.error;
  return typeof cuerpo === 'object' && cuerpo !== null && (cuerpo as { codigo?: unknown }).codigo === CODIGO_CONTRASENA_POR_CAMBIAR;
}

/** Lleva a la pantalla de cambiar la contraseña si la persona no está ya allí (navegar a la misma la recargaría en bucle). */
export function llevarACambiarContrasena(router: Pick<Router, 'url' | 'navigateByUrl'>): void {
  if (router.url.split(/[?#]/)[0] === RUTA_CAMBIAR_CONTRASENA) return;
  void router.navigateByUrl(RUTA_CAMBIAR_CONTRASENA);
}

/**
 * Para la guarda de sesión: con la marca, cualquier pantalla que no sea la de cambiarla lleva a ella; sin la marca, esa
 * pantalla no tiene nada que hacer y lleva al panel.
 */
export function destinoSegunContrasena(
  debeCambiar: boolean,
  url: string,
  router: Pick<Router, 'parseUrl'>,
): true | UrlTree {
  const enLaPantalla = url.split(/[?#]/)[0] === RUTA_CAMBIAR_CONTRASENA;
  if (debeCambiar && !enLaPantalla) return router.parseUrl(RUTA_CAMBIAR_CONTRASENA);
  if (!debeCambiar && enLaPantalla) return router.parseUrl('/panel');
  return true;
}
