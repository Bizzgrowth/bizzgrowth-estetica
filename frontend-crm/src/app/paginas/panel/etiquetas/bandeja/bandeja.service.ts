import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { EntradaBandeja, EstadoBandeja } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../../core/shared/services/api.service';

/**
 * `/api/bandeja-asesoras`: la bandeja de las asesoras de Chatwoot. Las dos rutas piden `etiqueta:administrar`
 * (el mismo permiso de «Etiquetas de Chatwoot»); sin él, 403.
 */
@Injectable({ providedIn: 'root' })
export class BandejaService {
  private api = inject(ApiService);

  leer(): Observable<EstadoBandeja> {
    return this.api.get<EstadoBandeja>('bandeja-asesoras');
  }

  guardar(entrada: EntradaBandeja): Observable<EstadoBandeja> {
    return this.api.put<EstadoBandeja>('bandeja-asesoras', entrada);
  }
}
