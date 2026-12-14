import { Injectable, inject } from '@angular/core';
import { Observable, catchError, defer, map, of, switchMap, throwError } from 'rxjs';
import type { OpcionesSegmentacion, SegmentoCampanaVista, UsuarioVista, VistaPreviaSegmento } from '@bizzgrowth-crm/contratos';
import { esErrorApi } from '../../core/shared/services/api.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { SinSesion, renovarParaPagina, tokenPorVencer } from '../../core/shared/utilidades/paginas-chatwoot';
import { SegmentacionCampanasService } from '../panel/campanas/segmentacion-campanas.service';

/**
 * Sesión y lecturas de la Dashboard App «Campañas» (F-CW-CAMP).
 *
 * Mismo patrón que las otras pestañas de Chatwoot (
 * `chatwoot-respuestas-ia.service.ts`, `claves.service.ts`): la sesión es la
 * del CRM en `localStorage`; si el token está por vencer se renueva antes de
 * pedir, y si la API rechaza la renovación es `SinSesion` (la página dice «inicia
 * sesión» en una pestaña aparte, en vez de navegar a `/entrar` dentro de
 * Chatwoot).
 *
 * `usuario()` deja cargado el usuario con sus permisos antes de pintar nada:
 * las pantallas de campañas y plantillas del panel, que la pestaña reutiliza
 * tal cual, deciden con ellos qué botones enseñan. Las rutas son las del CRM
 * de siempre (`SegmentacionCampanasService`); aquí no hay reglas de campañas.
 */
@Injectable({ providedIn: 'root' })
export class ChatwootCampanasService {
  private sesion = inject(SesionService);
  private segmentacion = inject(SegmentacionCampanasService);

  /** El usuario del CRM, con la sesión al día. `SinSesion` si no hay o la API rechazó la renovación. */
  usuario(): Observable<UsuarioVista> {
    return defer(() => {
      if (!this.sesion.token()) return throwError(() => new SinSesion());
      if (tokenPorVencer(this.sesion.token())) {
        if (!this.sesion.refresco()) return throwError(() => new SinSesion());
        // Al renovar, la sesión guarda el usuario que devolvió el CRM.
        return renovarParaPagina(this.sesion).pipe(
          switchMap(() => {
            const usuario = this.sesion.usuario();
            return usuario ? of(usuario) : this.sesion.recuperarSesion().pipe(map(r => r.usuario));
          }),
        );
      }
      const cargado = this.sesion.usuario();
      if (cargado) return of(cargado);
      return this.sesion.recuperarSesion().pipe(
        map(r => r.usuario),
        catchError((error: unknown) => throwError(() => (esNoAutorizado(error) ? new SinSesion() : error))),
      );
    });
  }

  segmentos(): Observable<{ items: SegmentoCampanaVista[] }> {
    return this.conSesion(() => this.segmentacion.segmentos());
  }

  opciones(): Observable<OpcionesSegmentacion> {
    return this.conSesion(() => this.segmentacion.opciones());
  }

  /** Conteo y muestra de un segmento guardado, con las exclusiones por defecto (permiso de Campañas). */
  alcance(segmentoId: string): Observable<VistaPreviaSegmento> {
    return this.conSesion(() => this.segmentacion.vistaPrevia({ segmentoId }));
  }

  private conSesion<T>(pedir: () => Observable<T>): Observable<T> {
    return this.usuario().pipe(switchMap(() => pedir()));
  }
}

/** Un 401 del servidor, como lo deja `ApiService` o como llega crudo de `HttpClient`. */
function esNoAutorizado(error: unknown): boolean {
  if (esErrorApi(error)) return error.estado === 401;
  return typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 401;
}
