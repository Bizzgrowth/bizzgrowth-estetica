import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { EntradaInterruptorRed, EntradaReglaPalabraClave, EntradaSimulador, EstadoRedesSociales, PublicacionRed, ResultadoSimulador } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../../core/shared/services/api.service';

/**
 * `/api/redes-sociales`: Instagram y Facebook;: la pantalla «Respuestas y reglas». Todas las rutas piden `conexiones:administrar` (el mismo permiso de la
 * pantalla); sin él, 403. Cada una devuelve el estado completo de la pantalla.
 */
@Injectable({ providedIn: 'root' })
export class RedesSocialesService {
  private api = inject(ApiService);

  leer(): Observable<EstadoRedesSociales> {
    return this.api.get<EstadoRedesSociales>('redes-sociales');
  }

  cambiarInterruptor(entrada: EntradaInterruptorRed): Observable<EstadoRedesSociales> {
    return this.api.put<EstadoRedesSociales>('redes-sociales/interruptores', entrada);
  }

  crearRegla(entrada: EntradaReglaPalabraClave): Observable<EstadoRedesSociales> {
    return this.api.post<EstadoRedesSociales>('redes-sociales/reglas', entrada);
  }

  editarRegla(id: string, entrada: EntradaReglaPalabraClave): Observable<EstadoRedesSociales> {
    return this.api.put<EstadoRedesSociales>(`redes-sociales/reglas/${encodeURIComponent(id)}`, entrada);
  }

  borrarRegla(id: string): Observable<EstadoRedesSociales> {
    return this.api.delete<EstadoRedesSociales>(`redes-sociales/reglas/${encodeURIComponent(id)}`);
  }

  /** encender o apagar una regla sin tocar lo demás. */
  activarRegla(id: string, activa: boolean): Observable<EstadoRedesSociales> {
    return this.api.put<EstadoRedesSociales>(`redes-sociales/reglas/${encodeURIComponent(id)}/activa`, { activa });
  }

  /** una copia apagada de la regla. */
  duplicarRegla(id: string): Observable<EstadoRedesSociales> {
    return this.api.post<EstadoRedesSociales>(`redes-sociales/reglas/${encodeURIComponent(id)}/duplicar`, {});
  }

  /** qué pasaría con un comentario de ejemplo (no envía nada). */
  simular(entrada: EntradaSimulador): Observable<ResultadoSimulador> {
    return this.api.post<ResultadoSimulador>('redes-sociales/simular', entrada);
  }

  /** las publicaciones recientes de una cuenta conectada. */
  publicaciones(cuenta: string): Observable<PublicacionRed[]> {
    return this.api.get<PublicacionRed[]>(`redes-sociales/publicaciones?cuenta=${encodeURIComponent(cuenta)}`);
  }
}
