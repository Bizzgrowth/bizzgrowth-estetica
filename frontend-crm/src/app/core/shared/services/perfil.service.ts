import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

export interface Perfil {
  id: string;
  nombreCompleto: string;
  nombreCorto: string | null;
  email: string;
  telefono: string | null;
  cargo: string | null;
  rol: string;
  /** Desde cuándo es la misma contraseña; `null` si nunca se cambió. */
  contrasenaCambiadaEn: string | null;
  /** La puso otra persona al crear la cuenta: hay que cambiarla. */
  debeCambiarContrasena: boolean;
  ultimoLogin: string | null;
  /**
   * Foto de perfil como data URL (`data:image/webp;base64,…`); `null` para el
   * avatar generado. Migración 066.
   */
  foto: string | null;
}

/**
 * Perfil de quien está usando el CRM.
 *
 * Todo cuelga de la sesión: no hay forma de pedir ni de tocar el perfil de
 * otra persona desde aquí. Eso es administrar usuarios, que es otra pantalla.
 */
@Injectable({ providedIn: 'root' })
export class PerfilService {
  private api = inject(ApiService);

  obtener(): Observable<Perfil> {
    return this.api.get<Perfil>('perfil');
  }

  actualizar(datos: {
    nombreCompleto?: string;
    nombreCorto?: string | null;
    telefono?: string | null;
    cargo?: string | null;
  }): Observable<Perfil> {
    return this.api.patch<Perfil>('perfil', datos);
  }

  /**
   * Cambia la contraseña. Exige la actual aunque haya sesión abierta, y al
   * volver correcta cierra todas las sesiones: hay que entrar de nuevo.
   */
  cambiarContrasena(contrasenaActual: string, contrasenaNueva: string): Observable<{ cambiada: true }> {
    return this.api.post<{ cambiada: true }>('perfil/contrasena', {
      contrasenaActual,
      contrasenaNueva,
    });
  }

  /**
   * Pone o cambia la foto de perfil. Llega ya recortada y reducida en el
   * navegador (`recortarFoto`, tras ajustarla al círculo); el servidor
   * admite WEBP, JPEG o PNG en base64 hasta 200 KB y responde 422 en el campo `foto` si no cumple.
   */
  cambiarFoto(foto: string): Observable<Perfil> {
    return this.api.post<Perfil>('perfil/foto', { foto });
  }

  /** Quita la foto: vuelve el avatar generado. */
  quitarFoto(): Observable<Perfil> {
    return this.api.delete<Perfil>('perfil/foto');
  }
}
