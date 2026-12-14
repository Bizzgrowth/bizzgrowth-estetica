import { Injectable, inject } from '@angular/core';
import { Observable, defer, switchMap, throwError } from 'rxjs';
import { ApiService } from '../../../core/shared/services/api.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SinSesion, renovarParaPagina, tokenPorVencer } from '../../../core/shared/utilidades/paginas-chatwoot';
import { lecturaSinVelo } from '../../chatwoot-pipeline/lectura-sin-velo';
import type { ProveedorClave, ResultadoProbar, SolicitarClaveEntrada, SolicitudClave, VistaClaves } from './claves';

/**
 * `/api/claves-api`, para la página del panel y para la
 * Dashboard App de Chatwoot.
 *
 * Mismo patrón de sesión que la Ficha CRM y «Respuestas de la IA»: si el token
 * está por vencer se renueva antes de pedir, y si la API rechaza la renovación es
 * `SinSesion` (dentro de Chatwoot la página dice «inicia sesión» en vez de
 * navegar a `/entrar`).
 *
 * `solicitar` manda la clave una sola vez. El servicio no la guarda en ningún
 * sitio y la respuesta no la trae: solo sus 4 últimos caracteres.
 */
@Injectable({ providedIn: 'root' })
export class ClavesApiService {
  private api = inject(ApiService);
  private sesion = inject(SesionService);
  private leerSinVelo = lecturaSinVelo();

  /** `enFondo`: el refresco automático de la página, sin el velo global de carga. */
  vista(enFondo = false): Observable<VistaClaves> {
    return this.conSesion(() => (enFondo ? this.leerSinVelo<VistaClaves>('claves-api') : this.api.get<VistaClaves>('claves-api')));
  }

  solicitar(entrada: SolicitarClaveEntrada): Observable<{ solicitud: SolicitudClave }> {
    return this.conSesion(() =>
      this.api.post<{ solicitud: SolicitudClave }>('claves-api/solicitudes', {
        proveedor: entrada.proveedor,
        clave: entrada.clave,
        codigo: entrada.codigo,
      }),
    );
  }

  /**
   * «Probar»: con `clave`, la pegada en el formulario (no se guarda); sin ella, la que ya está puesta. La clave va una
   * sola vez y no vuelve.
   */
  probar(proveedor: ProveedorClave, clave?: string): Observable<ResultadoProbar> {
    return this.conSesion(() => this.api.post<ResultadoProbar>('claves-api/probar', clave ? { proveedor, clave } : { proveedor }));
  }

  /** «Avisarme cuando baje de X USD» de un proveedor; `null` quita el aviso. */
  guardarUmbral(proveedor: ProveedorClave, valor: number | null): Observable<unknown> {
    return this.conSesion(() => this.api.put<unknown>(`claves-api/proveedores/${proveedor}/umbral`, { valor }));
  }

  private conSesion<T>(pedir: () => Observable<T>): Observable<T> {
    return defer(() => {
      if (!this.sesion.token()) return throwError(() => new SinSesion());
      if (!tokenPorVencer(this.sesion.token())) return pedir();
      if (!this.sesion.refresco()) return throwError(() => new SinSesion());
      return renovarParaPagina(this.sesion).pipe(
        switchMap(() => pedir()),
      );
    });
  }
}
