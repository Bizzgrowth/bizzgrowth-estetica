import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

/**
 * Restablecimiento de contraseña de un solo uso.
 *
 * El enlace caduca, sirve una vez y al usarlo cierra todas las sesiones de esa
 * persona: si alguien había entrado con la contraseña anterior, deja de estar
 * dentro.
 */
@Injectable({ providedIn: 'root' })
export class RestablecerService {
  private api = inject(ApiService);

  /** Lo pide quien administra, para otra persona del equipo. */
  generar(usuarioId: string): Observable<{ token: string; expiraEn: string; usuario: string }> {
    return this.api.post<{ token: string; expiraEn: string; usuario: string }>(
      `restablecer/usuarios/${usuarioId}`,
      {},
    );
  }

  /** Comprueba el enlace sin gastarlo. */
  verificar(token: string): Observable<{ valido: boolean; usuario: string | null }> {
    return this.api.get<{ valido: boolean; usuario: string | null }>('restablecer/verificar', {
      token,
    });
  }

  consumir(token: string, contrasena: string): Observable<{ restablecida: true }> {
    return this.api.post<{ restablecida: true }>('restablecer', { token, contrasena });
  }
}
