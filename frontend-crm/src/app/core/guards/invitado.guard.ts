import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { catchError, map, of } from 'rxjs';
import { SesionService } from '../shared/services/sesion.service';
import { sesionRechazada } from './auth.guard';

/**
 * Impide volver al login teniendo la sesión abierta.
 *
 * Sin esto, escribir `/entrar` en la barra de direcciones —o darle a atrás—
 * mostraba el formulario otra vez aunque la sesión siguiera viva, y daba la
 * impresión de que el CRM había cerrado la sesión solo.
 *
 * Igual que `authGuard`, si hay token pero todavía no se cargó el usuario se
 * rehidrata antes de decidir: así una recarga no manda a nadie al login por el
 * simple hecho de que el usuario aún no estuviera en memoria.
 */
export const invitadoGuard: CanActivateFn = () => {
  const sesion = inject(SesionService);
  const router = inject(Router);

  if (!sesion.token()) return true;
  if (sesion.autenticado()) return router.parseUrl('/panel');

  return sesion.recuperarSesion().pipe(
    map(() => router.parseUrl('/panel')),
    // Token caducado o inválido: se limpia y se deja entrar al login, que es
    // justo lo que la persona quería hacer. Si el servidor no contestó, se
    // deja entrar al login sin borrar la sesión: las otras pestañas la usan.
    catchError((error: unknown) => {
      if (sesionRechazada(error)) sesion.limpiar();
      return of(true as const);
    }),
  );
};
