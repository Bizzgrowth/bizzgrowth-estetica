import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { EstadoUsuario, NombreRol, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

export interface UsuarioFormulario {
  nombreCompleto: string;
  email: string;
  contrasena: string;
  rol: NombreRol;
  cuentaId: string | null;
  /** El único rol de negocio de una persona del equipo; vacío para Dirección y Administración. */
  roles: string[];
}

/**
 * Usuarios del CRM. El backend protege la jerarquía: un admin solo gestiona
 * usuarios de rol `user`, nadie cambia su propio rol y siempre debe quedar al
 * menos un owner activo.
 */
@Injectable({ providedIn: 'root' })
export class UsuariosService {
  private api = inject(ApiService);

  listar(): Observable<{ items: UsuarioVista[] }> {
    return this.api.get<{ items: UsuarioVista[] }>('usuarios');
  }

  crear(usuario: UsuarioFormulario): Observable<UsuarioVista> {
    return this.api.post<UsuarioVista>('usuarios', usuario);
  }

  actualizar(
    id: string,
    cambios: Partial<{ nombreCompleto: string; rol: NombreRol; estado: EstadoUsuario }>,
  ): Observable<UsuarioVista> {
    return this.api.patch<UsuarioVista>(`usuarios/${id}`, cambios);
  }

  eliminar(id: string): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`usuarios/${id}`);
  }

  /** Roles de negocio que tiene una persona y sus permisos efectivos. */
  rolesDe(usuarioId: string): Observable<{ roles: string[]; permisos?: string[] }> {
    return this.api.get<{ roles: string[]; permisos?: string[] }>(`roles/usuario/${usuarioId}`);
  }

  /**
   * Cambia el rol de una persona del equipo: exactamente uno, que sustituye al
   * que tenía. Dos o más, 422.
   */
  asignarRol(usuarioId: string, codigo: string): Observable<{ roles: string[] }> {
    return this.api.post<{ roles: string[] }>(`roles/usuario/${usuarioId}`, { roles: [codigo] });
  }

  /** Nombre del propio usuario en sesión (`PATCH /api/sesion/perfil`). */
  actualizarPerfil(nombreCompleto: string): Observable<UsuarioVista> {
    return this.api.patch<UsuarioVista>('sesion/perfil', { nombreCompleto });
  }
}
