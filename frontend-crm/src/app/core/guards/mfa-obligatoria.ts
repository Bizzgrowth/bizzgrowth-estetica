import { HttpErrorResponse } from '@angular/common/http';
import type { Router } from '@angular/router';

/**
 * CONTRATO MFA obligatoria para los roles
 * administrativos.
 *
 * Con `CRM_MFA_OBLIGATORIA=encendido` en la API, quien tiene la MFA obligatoria
 * (owner, admin, ADMIN, SUPERVISOR, AUDITORIA) y no la tiene activa solo puede
 * usar su perfil y activarla: cualquier otra ruta responde 403 con el código
 * `mfa_requerida` (backend/src/nucleo/guardia.ts). El panel no adivina quién
 * está restringido: reacciona a esa respuesta, la única fuente de verdad, y
 * lleva a la persona a la pantalla guiada de activación.
 *
 * No es un `canActivate` de ruta a propósito: la restricción la decide la API
 * en cada petición, y la primera petición de cualquier pantalla ya la delata.
 */

/** Código del cuerpo de error de la API (contratos/src/errores.ts). */
export const CODIGO_MFA_REQUERIDA = 'mfa_requerida';

/**
 * pantalla guiada para activar el código de seguridad, fuera del panel (sin menú ni pantallas que pidan datos).
 * Antes era «Mi cuenta» (`/panel/ajustes`), que sigue teniendo la misma sección.
 */
export const RUTA_ENROLAR_MFA = '/activar-codigo';

/** ¿Es la respuesta de la API que exige activar la MFA? */
export function esMfaRequerida(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse) || error.status !== 403) return false;
  const cuerpo: unknown = error.error;
  return (
    typeof cuerpo === 'object' &&
    cuerpo !== null &&
    (cuerpo as { codigo?: unknown }).codigo === CODIGO_MFA_REQUERIDA
  );
}

/**
 * Lleva a la pantalla de activación si la persona no está ya allí. Desde ella
 * no navega: volver a navegar a la misma pantalla la recargaría en bucle.
 */
export function llevarAEnrolarMfa(router: Pick<Router, 'url' | 'navigateByUrl'>): void {
  const actual = router.url.split(/[?#]/)[0];
  if (actual === RUTA_ENROLAR_MFA) return;
  void router.navigateByUrl(RUTA_ENROLAR_MFA);
}
