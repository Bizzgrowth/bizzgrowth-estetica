import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  CampanaVistaAmpliada,
  CrearCampanaEntrada,
  EtapasExcluidasVista,
  GuardarListaEntrada,
  GuardarSegmentoEntrada,
  ListaGuardada,
  LeadElegible,
  OpcionesSegmentacion,
  ResumenListaCampana,
  SegmentoCampanaVista,
  VistaPreviaSegmento,
  VistaPreviaSegmentoEntrada,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/**
 * Segmentos de las campañas y etapas excluidas desde el panel:
 * `/api/segmentacion-campanas/**` y el `POST /api/campanas` con los campos
 * nuevos. Los permisos los exige el backend; el panel solo esconde lo que no
 * se puede.
 */
@Injectable({ providedIn: 'root' })
export class SegmentacionCampanasService {
  private api = inject(ApiService);

  opciones(): Observable<OpcionesSegmentacion> {
    return this.api.get<OpcionesSegmentacion>('segmentacion-campanas/opciones');
  }

  leads(buscar?: string): Observable<{ items: LeadElegible[]; limite: number }> {
    return this.api.get<{ items: LeadElegible[]; limite: number }>('segmentacion-campanas/leads', { buscar });
  }

  segmentos(): Observable<{ items: SegmentoCampanaVista[] }> {
    return this.api.get<{ items: SegmentoCampanaVista[] }>('segmentacion-campanas/segmentos');
  }

  guardarSegmento(entrada: GuardarSegmentoEntrada): Observable<SegmentoCampanaVista> {
    return this.api.post<SegmentoCampanaVista>('segmentacion-campanas/segmentos', entrada);
  }

  /** revisa la lista (texto del CSV, o del Excel ya leído) sin guardar nada. */
  revisarLista(contenido: string): Observable<ResumenListaCampana> {
    return this.api.post<ResumenListaCampana>('segmentacion-campanas/lista/revisar', { contenido });
  }

  /** guarda la lista como segmento y crea como leads los números que no estaban. */
  guardarLista(entrada: GuardarListaEntrada): Observable<ListaGuardada> {
    return this.api.post<ListaGuardada>('segmentacion-campanas/lista', entrada);
  }

  /** Conteo y muestra sin guardar: una definición o un segmento guardado. */
  vistaPrevia(entrada: VistaPreviaSegmentoEntrada | { segmentoId: string; etapasExcluidas?: string[] }): Observable<VistaPreviaSegmento> {
    return this.api.post<VistaPreviaSegmento>('segmentacion-campanas/vista-previa', entrada);
  }

  etapasExcluidas(campanaId: string): Observable<EtapasExcluidasVista> {
    return this.api.get<EtapasExcluidasVista>(`segmentacion-campanas/campanas/${encodeURIComponent(campanaId)}/etapas-excluidas`);
  }

  cambiarEtapasExcluidas(campanaId: string, cuerpo: { etapaIds: string[] } | { porDefecto: true }): Observable<EtapasExcluidasVista> {
    return this.api.put<EtapasExcluidasVista>(`segmentacion-campanas/campanas/${encodeURIComponent(campanaId)}/etapas-excluidas`, cuerpo);
  }

  crearCampana(entrada: CrearCampanaEntrada): Observable<CampanaVistaAmpliada> {
    return this.api.post<CampanaVistaAmpliada>('campanas', entrada);
  }
}
