import { Injectable, inject } from '@angular/core';
import { ToastService } from './toast.service';
import { esErrorApi } from './api.service';

/**
 * Notificaciones del panel. Unifica cómo se avisa al usuario para que el
 * mensaje de un error sea siempre el del backend (`{codigo, mensaje}`) y no
 * un texto inventado en la pantalla.
 */
@Injectable({ providedIn: 'root' })
export class NotificadorService {
  private toast = inject(ToastService);

  exito(mensaje: string): void {
    this.toast.show(mensaje, 'success', 4000);
  }

  aviso(mensaje: string): void {
    this.toast.show(mensaje, 'warning', 5000, true);
  }

  /**
   * Muestra el error tal como lo explicó el backend. `respaldo` solo se usa
   * cuando la petición ni siquiera llegó a responder.
   */
  error(fallo: unknown, respaldo = 'No pudimos completar la acción. Vuelve a intentarlo en un momento.'): void {
    const mensaje = esErrorApi(fallo) ? fallo.mensaje : respaldo;
    this.toast.show(mensaje, 'error', 6000, true);
  }
}
