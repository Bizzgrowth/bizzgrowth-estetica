import { Injectable, inject } from '@angular/core';
import { Observable, defer, switchMap, throwError } from 'rxjs';
import { ApiService } from '../../core/shared/services/api.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { SinSesion, renovarParaPagina, tokenPorVencer } from '../../core/shared/utilidades/paginas-chatwoot';
import { lecturaSinVelo } from '../chatwoot-pipeline/lectura-sin-velo';
import type { PromptIaVista } from './prompt-ia';

/**
 * `GET /api/prompt-agente`, desde la Dashboard App «Prompt de
 * la IA» y desde `/panel/prompt-ia`.
 *
 * Mismo patrón que las otras pestañas de Chatwoot (`chatwoot-respuestas-ia.service.ts`):
 * la sesión es la del CRM en `localStorage`; si el token está por vencer se
 * renueva antes de pedir, y si la API rechaza la renovación es `SinSesion` (la página
 * dice «inicia sesión» en vez de navegar a `/entrar` dentro de Chatwoot).
 * Solo lee: no hay nada que mandar. `enFondo` es el refresco automático de
 * la página: va sin el velo global de carga.
 */
@Injectable({ providedIn: 'root' })
export class ChatwootPromptIaService {
  private api = inject(ApiService);
  private sesion = inject(SesionService);
  private leerSinVelo = lecturaSinVelo();

  vista(enFondo = false): Observable<PromptIaVista> {
    return defer(() => {
      if (!this.sesion.token()) return throwError(() => new SinSesion());
      const pedir = () => (enFondo ? this.leerSinVelo<PromptIaVista>('prompt-agente') : this.api.get<PromptIaVista>('prompt-agente'));
      if (!tokenPorVencer(this.sesion.token())) return pedir();
      if (!this.sesion.refresco()) return throwError(() => new SinSesion());
      return renovarParaPagina(this.sesion).pipe(
        switchMap(() => pedir()),
      );
    });
  }
}
