import { Injectable, InjectionToken, inject } from '@angular/core';
import { Observable, defer, switchMap, throwError } from 'rxjs';
import type { MarcaRespuestaIaVista, MarcarRespuestaIaEntrada } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../core/shared/services/api.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { urlChatwoot } from '../../core/shared/utilidades/chatwoot';
import { SinSesion, renovarParaPagina, origenDe, tokenPorVencer } from '../../core/shared/utilidades/paginas-chatwoot';
import { lecturaSinVelo } from '../chatwoot-pipeline/lectura-sin-velo';
import type { RespuestasIaChatwoot } from './respuestas-ia-chatwoot';

/**
 * Dónde vive la página: el origen exacto de la bandeja de Chatwoot que la
 * enmarca, la ventana padre y, fuera de un iframe, `?conversacion=<n>`. Es un
 * token para que las pruebas puedan fijarlo (Karma ya corre dentro de un
 * iframe). Igual que `ENTORNO_CHATWOOT_PIPELINE`.
 */
export interface EntornoChatwootRespuestasIa {
  origen: string | null;
  padre: Pick<Window, 'postMessage'> | null;
  conversacionDirecta: number | null;
}

export const ENTORNO_CHATWOOT_RESPUESTAS_IA = new InjectionToken<EntornoChatwootRespuestasIa>('ENTORNO_CHATWOOT_RESPUESTAS_IA', {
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
 * `/api/respuestas-ia/chatwoot` desde la Dashboard App «Respuestas de la IA»
 *.
 *
 * Mismo patrón que el pipeline (`chatwoot-pipeline.service.ts`): la sesión es la del CRM en
 * `localStorage`; si el token está por vencer se renueva antes de pedir, y si
 * la API rechaza la renovación es `SinSesion` (la página dice «inicia sesión» en vez de
 * navegar a `/entrar` dentro de Chatwoot).
 *
 * Solo viajan el número de la conversación, el de la respuesta, la categoría
 * y qué debía decir: la conversación la comprueba el servidor contra Chatwoot
 * y la cuenta.
 */
@Injectable({ providedIn: 'root' })
export class ChatwootRespuestasIaService {
  private api = inject(ApiService);
  private sesion = inject(SesionService);
  private leerSinVelo = lecturaSinVelo();

  /** `enFondo`: el refresco automático de la página, sin el velo global de carga. */
  vista(conversacion: number, enFondo = false): Observable<RespuestasIaChatwoot> {
    const ruta = 'respuestas-ia/chatwoot';
    return this.conSesion(() =>
      enFondo ? this.leerSinVelo<RespuestasIaChatwoot>(ruta, { conversacion }) : this.api.get<RespuestasIaChatwoot>(ruta, { conversacion }),
    );
  }

  /** Una marca por respuesta: volver a marcar la sustituye (la misma marca que el panel). */
  marcar(mensajeId: number, entrada: MarcarRespuestaIaEntrada): Observable<MarcaRespuestaIaVista> {
    const cuerpo: MarcarRespuestaIaEntrada = {
      conversacion: entrada.conversacion,
      categoria: entrada.categoria,
      comentario: entrada.comentario,
    };
    return this.conSesion(() =>
      this.api.put<MarcaRespuestaIaVista>(`respuestas-ia/chatwoot/${encodeURIComponent(String(mensajeId))}/marca`, cuerpo),
    );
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
