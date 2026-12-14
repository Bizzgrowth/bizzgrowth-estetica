import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  CrearPlantillaEntrada,
  ListaPlantillasWhatsapp,
  PlantillaEliminada,
  PlantillaWhatsappVista,
  ResultadoSincronizacionPlantillas,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/** `/api/plantillas-whatsapp`. Lo que va a Meta está detrás de `MEJORAS_PLANTILLAS_META`. */
@Injectable({ providedIn: 'root' })
export class PlantillasWhatsappService {
  private api = inject(ApiService);

  /** `para = 'campana'` trae solo las que pueden salir por la bandeja de campañas (la de su WABA). */
  listar(para?: 'campana'): Observable<ListaPlantillasWhatsapp> {
    return para ? this.api.get<ListaPlantillasWhatsapp>('plantillas-whatsapp', { para }) : this.api.get<ListaPlantillasWhatsapp>('plantillas-whatsapp');
  }

  crear(entrada: CrearPlantillaEntrada): Observable<PlantillaWhatsappVista> {
    return this.api.post<PlantillaWhatsappVista>('plantillas-whatsapp', entrada);
  }

  /** QA: corregir un borrador (lo que ya está en Meta no se edita). */
  editar(id: string, entrada: CrearPlantillaEntrada): Observable<PlantillaWhatsappVista> {
    return this.api.patch<PlantillaWhatsappVista>(`plantillas-whatsapp/${encodeURIComponent(id)}`, entrada);
  }

  /** QA: quitarla de la lista del CRM; si una campaña la usa, el servidor responde 409. */
  eliminar(id: string): Observable<PlantillaEliminada> {
    return this.api.delete<PlantillaEliminada>(`plantillas-whatsapp/${encodeURIComponent(id)}`);
  }

  /** `avisoRevisado` es la casilla «Lo revisé, apruebo el texto así» de una plantilla con avisos. */
  enviarAMeta(id: string, avisoRevisado = false): Observable<PlantillaWhatsappVista> {
    return this.api.post<PlantillaWhatsappVista>(`plantillas-whatsapp/${encodeURIComponent(id)}/enviar-a-meta`, avisoRevisado ? { avisoRevisado } : undefined);
  }

  sincronizar(): Observable<ResultadoSincronizacionPlantillas> {
    return this.api.post<ResultadoSincronizacionPlantillas>('plantillas-whatsapp/sincronizar');
  }
}
