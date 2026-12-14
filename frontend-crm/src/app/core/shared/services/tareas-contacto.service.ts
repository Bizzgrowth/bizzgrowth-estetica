import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  CambioTareaContactoEntrada,
  ParaHoyVista,
  ResponsableTareaVista,
  SeguimientoContactoVista,
  TareaContactoVista,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';
import type { SujetoGestion } from './interacciones.service';

export interface TareaFormulario {
  titulo: string;
  fecha: string;
  hora: string | null;
  /** `null`: sin responsable (la ve todo el equipo). Sin el campo: quien la crea, si es del equipo. */
  responsableId?: string | null;
}

/** Tareas con fecha por lead o cliente, y la lista «Para hoy». */
@Injectable({ providedIn: 'root' })
export class TareasContactoService {
  private api = inject(ApiService);

  dePersona(sujeto: SujetoGestion, id: string): Observable<SeguimientoContactoVista> {
    return this.api.get<SeguimientoContactoVista>(`${sujeto}/${id}/tareas`);
  }

  crear(sujeto: SujetoGestion, id: string, tarea: TareaFormulario): Observable<TareaContactoVista> {
    return this.api.post<TareaContactoVista>(`${sujeto}/${id}/tareas`, tarea);
  }

  /** Va por el módulo de la persona de la tarea: la de un lead con Leads y la de un cliente con Clientes. */
  cambiar(tarea: Pick<TareaContactoVista, 'id' | 'persona'>, cambio: CambioTareaContactoEntrada): Observable<TareaContactoVista> {
    const sujeto: SujetoGestion = tarea.persona.tipo === 'lead' ? 'leads' : 'clientes';
    return this.api.patch<TareaContactoVista>(`${sujeto}/${tarea.persona.id}/tareas/${tarea.id}`, cambio);
  }

  paraHoy(alcance: 'mias' | 'todas'): Observable<ParaHoyVista> {
    return this.api.get<ParaHoyVista>('tareas-contacto/para-hoy', { alcance });
  }

  responsables(): Observable<ResponsableTareaVista[]> {
    return this.api.get<ResponsableTareaVista[]>('tareas-contacto/responsables');
  }
}
