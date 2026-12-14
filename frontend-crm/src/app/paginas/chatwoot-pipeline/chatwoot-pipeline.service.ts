import { Injectable, InjectionToken, inject } from '@angular/core';
import { Observable, defer, switchMap, throwError } from 'rxjs';
import type { MoverChatwootEntrada, PipelineChatwootVista, ResultadoMovimiento } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../core/shared/services/api.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { urlChatwoot } from '../../core/shared/utilidades/chatwoot';
import { SinSesion, renovarParaPagina, origenDe, tokenPorVencer } from '../../core/shared/utilidades/paginas-chatwoot';
import { lecturaSinVelo } from './lectura-sin-velo';

/**
 * Dónde vive la página: el origen exacto de la bandeja de Chatwoot que la
 * enmarca, la ventana padre y, fuera de un iframe, `?conversacion=<n>`. Es un
 * token para que las pruebas puedan fijarlo (Karma ya corre dentro de un iframe).
 */
export interface EntornoChatwootPipeline {
  origen: string | null;
  padre: Pick<Window, 'postMessage'> | null;
  conversacionDirecta: number | null;
}

export const ENTORNO_CHATWOOT_PIPELINE = new InjectionToken<EntornoChatwootPipeline>('ENTORNO_CHATWOOT_PIPELINE', {
  providedIn: 'root',
  factory: () => {
    const enIframe = globalThis.parent !== undefined && globalThis.parent !== globalThis.window;
    const directa = Number(new URLSearchParams(globalThis.location?.search ?? '').get('conversacion'));
    return {
      origen: origenDe(urlChatwoot()),
      padre: enIframe ? globalThis.parent : null,
      conversacionDirecta: !enIframe && Number.isInteger(directa) && directa > 0 ? directa : null,
    };
  },
});

/**
 * `/api/pipeline-asesoras/chatwoot` desde la Dashboard App «Pipeline asesoras».
 *
 * Mismo patrón que tenía la Ficha CRM (quitada): la sesión
 * es la del CRM en `localStorage`; si el token está por vencer se renueva antes
 * de pedir, y si la API rechaza la renovación es `SinSesion` (la página dice «inicia
 * sesión» en vez de navegar a `/entrar` dentro de Chatwoot).
 */
@Injectable({ providedIn: 'root' })
export class ChatwootPipelineService {
  private api = inject(ApiService);
  private sesion = inject(SesionService);
  private leerSinVelo = lecturaSinVelo();

  /** `enFondo`: el refresco automático de la página, sin el velo global de carga. */
  vista(conversacion: number, enFondo = false): Observable<PipelineChatwootVista> {
    const ruta = 'pipeline-asesoras/chatwoot';
    return this.conSesion(() =>
      enFondo ? this.leerSinVelo<PipelineChatwootVista>(ruta, { conversacion }) : this.api.get<PipelineChatwootVista>(ruta, { conversacion }),
    );
  }

  /** Solo número de conversación, pipeline y etapas: la persona la resuelve el servidor. */
  mover(entrada: MoverChatwootEntrada): Observable<ResultadoMovimiento> {
    const cuerpo: MoverChatwootEntrada = {
      conversacion: entrada.conversacion,
      pipelineId: entrada.pipelineId,
      etapaId: entrada.etapaId,
      desdeEtapaId: entrada.desdeEtapaId ?? null,
    };
    return this.conSesion(() => this.api.post<ResultadoMovimiento>('pipeline-asesoras/chatwoot/mover', cuerpo));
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
