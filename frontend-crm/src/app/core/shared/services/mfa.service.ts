import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { PoliticaMfa, ResumenPoliticaMfa, SesionEmitida } from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

export interface EstadoMfa {
  estado: 'inactivo' | 'pendiente' | 'activo';
  /** El rol obliga a tener segundo factor (acceso al kill switch). */
  obligatorio: boolean;
  codigosDisponibles: number;
  /**
   * CONTRATO la API tiene la MFA obligatoria encendida, el
   * rol la exige y no está activa. Hasta activarla, solo el perfil y esto.
   */
  accesoRestringido: boolean;
  /**
   * día (AAAA-MM-DD) desde el que la API la exigirá
   * (`CRM_MFA_OBLIGATORIA_DESDE`), mientras no llegue; si no, null. Opcional:
   * una API anterior no lo manda y entonces no hay aviso.
   */
  exigidaDesde?: string | null;
  /** días que faltan hasta `exigidaDesde`, contados por la API (el negocio). Opcional: una API anterior no lo manda. */
  diasParaExigir?: number | null;
  /**
   * 2.3 /: puede apagar o volver a encender el asistente sin código (no tiene la MFA activa, es administradora y
   * la MFA todavía no es obligatoria). Opcional: una API anterior no lo manda (entonces se pide el código).
   */
  corteSinCodigo?: boolean;
  /**
   * equipos recordados vigentes (no piden el código al entrar durante 30 días). Opcional: una API anterior no
   * lo manda y entonces no se ofrece «Olvidar los equipos recordados».
   */
  equiposRecordados?: number;
}

export interface InicioMfa {
  secreto: string;
  /** URI otpauth:// con la que se pinta el código QR. */
  uri: string;
}

/**
 * Segundo factor del propio usuario (ADR-009).
 *
 * Cada persona administra el suyo: no hay forma de configurar el de otro. Lo
 * único que se hace sobre el de otra persona es restablecerlo: quien
 * administra Usuarios lo borra y la persona lo vuelve a activar sola.
 */
@Injectable({ providedIn: 'root' })
export class MfaService {
  private api = inject(ApiService);

  estado(): Observable<EstadoMfa> {
    return this.api.get<EstadoMfa>('mfa');
  }

  /** Emite el secreto y el URI del QR; deja el factor en estado pendiente. */
  iniciar(): Observable<InicioMfa> {
    return this.api.post<InicioMfa>('mfa/iniciar');
  }

  /** Confirma con un código y devuelve los códigos de recuperación. */
  confirmar(codigo: string): Observable<{ codigosRecuperacion: string[] }> {
    return this.api.post<{ codigosRecuperacion: string[] }>('mfa/confirmar', { codigo });
  }

  desactivar(codigo: string): Observable<{ desactivado: true }> {
    return this.api.post<{ desactivado: true }>('mfa/desactivar', { codigo });
  }

  /** códigos de recuperación nuevos (con un código de la aplicación); los anteriores dejan de servir. */
  regenerarCodigos(codigo: string): Observable<{ codigosRecuperacion: string[] }> {
    return this.api.post<{ codigosRecuperacion: string[] }>('mfa/codigos', { codigo });
  }

  /** en todos los equipos recordados vuelve a pedirse el código al entrar. */
  olvidarEquipos(): Observable<{ olvidados: number }> {
    return this.api.post<{ olvidados: number }>('mfa/olvidar-equipos');
  }

  /**
   * restablece la verificación de otra persona (perdió el celular). `codigo`, el de quien restablece, si tiene
   * la suya activa.
   */
  restablecerDe(usuarioId: string, motivo: string, codigo?: string): Observable<{ restablecida: true; persona: string }> {
    return this.api.post<{ restablecida: true; persona: string }>(`mfa/usuarios/${usuarioId}/restablecer`, {
      motivo,
      ...(codigo ? { codigo } : {}),
    });
  }

  /** qué roles deben tener el código de seguridad y desde qué día, con cómo va cada rol (solo Dirección). */
  politica(): Observable<ResumenPoliticaMfa> {
    return this.api.get<ResumenPoliticaMfa>('mfa/politica');
  }

  /** guarda la política; la API la valida igual que el panel (`validarPoliticaMfa`). */
  guardarPolitica(politica: PoliticaMfa): Observable<ResumenPoliticaMfa> {
    return this.api.put<ResumenPoliticaMfa>('mfa/politica', politica);
  }

  /** Segundo paso del login: canjea el ticket y el código por la sesión. */
  verificarLogin(ticket: string, codigo: string): Observable<SesionEmitida> {
    return this.api.post<SesionEmitida>('sesion/mfa', { ticket, codigo });
  }
}
