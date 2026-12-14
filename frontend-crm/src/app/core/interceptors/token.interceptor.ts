import { HttpErrorResponse, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, switchMap, throwError } from 'rxjs';
import { SesionPerdida, SesionService } from '../shared/services/sesion.service';
import { environment } from '../../../environments/environment';
import { esMfaRequerida, llevarAEnrolarMfa } from '../guards/mfa-obligatoria';
import { esContrasenaPorCambiar, llevarACambiarContrasena } from '../guards/contrasena-por-cambiar';
import { marcaDispositivo } from '../shared/utilidades/dispositivo';

/** Endpoints de sesión que no deben reintentarse: su 401 es definitivo. */
function esRutaDeSesion(url: string): boolean {
  return (
    url.includes('/sesion/refresco') || url.includes('/sesion/cerrar') || url.endsWith('/sesion')
  );
}

function conCredenciales(
  peticion: HttpRequest<unknown>,
  token: string | null,
  cuentaId: string | null,
): HttpRequest<unknown> {
  // la marca aleatoria de este navegador, para el historial de accesos (también en el login).
  const headers: Record<string, string> = { 'X-Dispositivo': marcaDispositivo() };
  if (token) headers.Authorization = `Bearer ${token}`;
  // El backend exige la cuenta a owner/admin (su token trae cuentaId null); a
  // un `user` le ignora el header salvo que intente operar otra cuenta.
  if (cuentaId) headers['X-Cuenta-Id'] = cuentaId;
  // `no-store`: el navegador nunca usa ni guarda en su caché lo de la API. Una redirección guardada de cuando el servidor
  // se reiniciaba dejaba peticiones sin salir nunca (el panel quedaba en «Elige un negocio» o «No pudimos cargar»).
  return peticion.clone({ setHeaders: headers, cache: 'no-store' });
}

/**
 * Añade credenciales del CRM a cada petición al backend propio y renueva el token cuando expira:
 *
 * - **401**: si otra pestaña ya renovó (el token guardado cambió), se repite con el suyo; si no, se renueva
 *   (`SesionService.renovar`, que reintenta si el servidor no responde) y se repite la petición.
 * - Solo si la API rechaza la renovación (`SesionPerdida`) se vuelve a la pantalla de entrada. Si la renovación no
 *   logró hablar con el servidor, ese fallo llega a la pantalla y la sesión queda guardada.
 * - Las demás peticiones no se reintentan aquí: cada pantalla muestra su error y deja reintentar.
 */
export const tokenInterceptor: HttpInterceptorFn = (peticion, siguiente) => {
  const sesion = inject(SesionService);
  const router = inject(Router);

  // Las traducciones y demás estáticos no llevan credenciales.
  if (!peticion.url.startsWith(environment.apiUrl)) return siguiente(peticion);

  const tokenUsado = sesion.token();
  const enviar = (token: string | null) => siguiente(conCredenciales(peticion, token, sesion.cuentaId()));

  return enviar(tokenUsado).pipe(
    catchError((error: unknown) => {
      // CONTRATO rol administrativo sin MFA → «Mi cuenta» para activarla.
      if (esMfaRequerida(error)) {
        llevarAEnrolarMfa(router);
        return throwError(() => error);
      }
      // La contraseña la puso otra persona: hasta cambiarla, la API solo deja usar el perfil.
      if (esContrasenaPorCambiar(error)) {
        llevarACambiarContrasena(router);
        return throwError(() => error);
      }
      const es401 = error instanceof HttpErrorResponse && error.status === 401;
      if (!es401 || esRutaDeSesion(peticion.url) || !sesion.refresco()) {
        return throwError(() => error);
      }
      // Otra pestaña renovó mientras esta petición iba con el token anterior: se repite con el nuevo.
      const tokenActual = sesion.token();
      if (tokenActual && tokenActual !== tokenUsado) return enviar(tokenActual);
      return sesion.renovar().pipe(
        catchError((fallo: unknown) => {
          if (fallo instanceof SesionPerdida) {
            void router.navigate(['/entrar']);
            return throwError(() => error);
          }
          return throwError(() => fallo);
        }),
        switchMap(token => enviar(token)),
      );
    }),
  );
};
