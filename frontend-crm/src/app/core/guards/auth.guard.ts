import { HttpErrorResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { Observable, catchError, map, of, switchMap, throwError, timer } from 'rxjs';
import { retry } from 'rxjs/operators';
import { SesionService } from '../shared/services/sesion.service';
import { destinoSegunContrasena } from './contrasena-por-cambiar';
import { ToastService } from '../shared/services/toast.service';
import { CuentasService } from '../shared/services/cuentas.service';

/** Reintentos de `GET /api/sesion/yo` cuando el servidor está ocupado o no responde. */
export const REINTENTOS_SESION = 4;
/** Espera tope entre reintentos, aunque el servidor pida más con `Retry-After`. */
const ESPERA_MAXIMA_MS = 15_000;

/**
 * Solo un 401 o un 403 dicen que la sesión no vale: cualquier otra cosa (429 «demasiadas peticiones», un 5xx, la red
 * caída) es pasajera y no debe sacar a la persona al login (QA: con ráfagas de navegación llegaba un 429 a
 * `/api/sesion/yo` y el panel pasaba al login sin aviso).
 */
export function sesionRechazada(error: unknown): boolean {
  return error instanceof HttpErrorResponse && (error.status === 401 || error.status === 403);
}

/** Cuánto esperar antes del intento `intento` (1, 2…): lo que pide `Retry-After` o 1 s, 2 s, 4 s… con tope. */
export function esperaReintento(error: unknown, intento: number): number {
  const pedido = error instanceof HttpErrorResponse ? Number(error.headers?.get('Retry-After')) : NaN;
  const base = Number.isFinite(pedido) && pedido > 0 ? pedido * 1000 : 1000 * 2 ** (intento - 1);
  return Math.min(base, ESPERA_MAXIMA_MS);
}

/**
 * Exige sesión del CRM. Si hay token pero aún no se ha cargado el usuario
 * (recarga de página), rehidrata desde `GET /api/sesion/yo` antes de dejar
 * entrar: así los permisos y la cuenta activa están disponibles en el panel.
 *
 * Si el servidor está ocupado (429) o falla de paso, reintenta con espera y avisa; solo un 401/403 cierra la sesión.
 *
 * Quien entró con la contraseña que le puso otra persona va primero a cambiarla (`destinoSegunContrasena`).
 */
export const authGuard: CanActivateFn = (_ruta, estado) => {
  const sesion = inject(SesionService);
  const router = inject(Router);
  const toast = inject(ToastService);
  const cuentas = inject(CuentasService);
  const segunContrasena = () => destinoSegunContrasena(sesion.usuario?.()?.debeCambiarContrasena === true, estado?.url ?? '', router);

  if (!sesion.token()) return router.parseUrl('/entrar');
  if (sesion.autenticado()) return segunContrasena();

  let avisado = false;
  return sesion.recuperarSesion().pipe(
    retry({
      count: REINTENTOS_SESION,
      delay: (error: unknown, intento: number): Observable<unknown> => {
        if (sesionRechazada(error)) return throwError(() => error);
        if (!avisado) {
          avisado = true;
          toast.show('El servidor está ocupado. Reintentando en unos segundos…', 'warning', 5000);
        }
        return timer(esperaReintento(error, intento));
      },
    }),
    // Owner y admin trabajan sobre un negocio que se elige al entrar (`X-Cuenta-Id`). Si el navegador la perdió (datos
    // del sitio borrados, otra pestaña que cerró la sesión), se vuelve a fijar la última usada o la primera activa;
    // sin esto, cada bloque del panel decía «Elige un negocio».
    switchMap(() => {
      if (sesion.cuentaId() || !sesion.puede('cuenta:leer')) return of(undefined);
      return cuentas.listar().pipe(
        map(({ items }) => {
          const activas = items.filter(item => item.estado === 'activa');
          const cuenta = activas.find(item => item.id === sesion.ultimaCuentaId()) ?? activas[0];
          if (cuenta) sesion.fijarCuenta(cuenta);
        }),
        catchError(() => of(undefined)),
      );
    }),
    map(() => segunContrasena()),
    catchError((error: unknown) => {
      if (sesionRechazada(error)) {
        sesion.limpiar();
        return of(router.parseUrl('/entrar'));
      }
      // Sigue sin responder: la sesión se conserva (no se borra el token) y se pide recargar en un momento.
      toast.show('No pudimos conectar con el servidor. Recarga la página en un momento.', 'error', 8000, true);
      return of(false as const);
    }),
  );
};
