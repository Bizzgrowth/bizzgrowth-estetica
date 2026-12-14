import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { InteraccionVista, Lista, ResultadoInteraccion, TipoInteraccion } from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/** De quién es la gestión: la ruta del backend lo decide, no el cuerpo. */
export type SujetoGestion = 'clientes' | 'leads';

export interface GestionFormulario {
  tipo: TipoInteraccion;
  resultado: ResultadoInteraccion;
  nota: string | null;
  /** Cita a la que se refiere la llamada; se cuenta en esa cita y no libera el cupo. */
  citaId?: string | null;
  /** Con «volver a llamar»: el día (AAAA-MM-DD) de la tarea de llamar. */
  volverEl?: string | null;
}

/**
 * Gestiones manuales del contact center: las llamadas que hoy
 * se anotan en un Docs «seguimiento» quedan en la ficha de la persona.
 */
@Injectable({ providedIn: 'root' })
export class InteraccionesService {
  private api = inject(ApiService);

  listar(sujeto: SujetoGestion, id: string): Observable<Lista<InteraccionVista>> {
    return this.api.get<Lista<InteraccionVista>>(`${sujeto}/${id}/interacciones`);
  }

  registrar(sujeto: SujetoGestion, id: string, gestion: GestionFormulario): Observable<InteraccionVista> {
    return this.api.post<InteraccionVista>(`${sujeto}/${id}/interacciones`, gestion);
  }
}
