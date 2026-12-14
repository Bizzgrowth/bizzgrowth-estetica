import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { CuentaVista } from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/**
 * Datos de un negocio.
 *
 * Solo el nombre es obligatorio. El resto se completa cuando se tenga: pedirlo
 * todo en el alta hace que alguien invente un NIT para poder continuar, y un
 * dato inventado es peor que uno vacío.
 */
export interface DatosNegocio {
  nombre: string;
  /** Con dígito de verificación: el NIT sí lo lleva, la cédula no. */
  nit?: string;
  ciudad?: string;
  departamento?: string;
  emailContacto?: string;
  /** Registro o licencia del negocio, si aplica. */
  codigoRegistro?: string;
  notas?: string;
  zonaHoraria?: string;
}

/**
 * Cuentas. Administración interna: la operación real es una sola negocio, pero el
 * backend es multi-cuenta y owner/admin eligen sobre cuál operan (`X-Cuenta-Id`).
 * Una cuenta archivada solo admite lectura.
 */
@Injectable({ providedIn: 'root' })
export class CuentasService {
  private api = inject(ApiService);

  listar(): Observable<{ items: CuentaVista[] }> {
    return this.api.get<{ items: CuentaVista[] }>('cuentas');
  }

  crear(datos: DatosNegocio): Observable<CuentaVista> {
    return this.api.post<CuentaVista>('cuentas', datos);
  }

  /**
   * Edita el negocio. Un campo omitido se deja como estaba; una cadena vacía
   * lo borra, que es lo que espera quien limpia una casilla del formulario.
   */
  actualizar(id: string, datos: Partial<DatosNegocio>): Observable<CuentaVista> {
    return this.api.patch<CuentaVista>(`cuentas/${id}`, datos);
  }

  /** @deprecated Usa `actualizar`, que además de renombrar guarda la dirección. */
  renombrar(id: string, nombre: string): Observable<CuentaVista> {
    return this.api.patch<CuentaVista>(`cuentas/${id}`, { nombre });
  }

  archivar(id: string): Observable<CuentaVista> {
    return this.api.post<CuentaVista>(`cuentas/${id}/archivar`);
  }

  reactivar(id: string): Observable<CuentaVista> {
    return this.api.post<CuentaVista>(`cuentas/${id}/reactivar`);
  }

  eliminar(id: string): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`cuentas/${id}`);
  }
}
