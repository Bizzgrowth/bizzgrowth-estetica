import { Injectable, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import type {
  CambioAvisosPlataforma,
  CambioCopiaExterna,
  GrupoAvisos,
  ResultadoPruebaCopiaExterna,
  ServicioConector,
  VistaAvisosPlataforma,
  VistaConectorGoogleAds,
  VistaCopiaExterna,
  VistaVozElevenlabs,
} from '@bizzgrowth-crm/contratos';
import { ApiService, type OpcionesPeticion } from '../../../core/shared/services/api.service';

/**
 * Sin el velo global de carga: cada fila de «Conexiones» ya dice «Cargando…», «Probando…» o «Guardando…»,
 * y el velo dejaba toda la página sin clics mientras un proveedor tardaba en responder.
 */
const SIN_VELO: OpcionesPeticion = { sinVelo: true };

/** Los conectores con ruta en `/api/conectores/…` . La copia externa va aparte. */
export type ServicioConRuta = Exclude<ServicioConector, 'copia_externa'>;

const RUTA: Readonly<Record<ServicioConRuta, string>> = {
  mercadopago: 'conectores/mercadopago',
  google_ads: 'conectores/google-ads',
};

/**
 * Los conectores de servicios de «Conexiones»: Mercado Pago y Google Ads (leer la fila, guardar solo lo que cambió y
 * «Probar conexión»), y la copia externa en Google Cloud (`/api/conexiones/copia-externa`). La API exige el
 * permiso en cada ruta; el panel solo esconde lo que no se puede. Ninguna respuesta trae un secreto. También los avisos
 * de la plataforma (`/api/conexiones/avisos-plataforma`, migración 162): los correos que reciben los avisos del monitoreo.
 */
@Injectable({ providedIn: 'root' })
export class ConectoresService {
  private api = inject(ApiService);

  vista<T>(servicio: ServicioConRuta): Observable<T> {
    return this.api.get<T>(RUTA[servicio], undefined, SIN_VELO);
  }

  guardar<T>(servicio: ServicioConRuta, cuerpo: object): Observable<T> {
    return this.api.put<T>(RUTA[servicio], cuerpo, SIN_VELO);
  }

  probar<T>(servicio: ServicioConRuta): Observable<T> {
    return this.api.post<T>(`${RUTA[servicio]}/probar`, undefined, SIN_VELO);
  }

  /** Google Ads: «Enviar a Google Ads» de una línea de WhatsApp. Responde la vista del conector. */
  lineaGoogleAds(bandejaId: number, activo: boolean): Observable<VistaConectorGoogleAds> {
    return this.api.put<VistaConectorGoogleAds>(`conectores/google-ads/lineas/${bandejaId}`, { activo }, SIN_VELO);
  }

  // ── Saldo de la voz: «Avisarme cuando baje de X» ──

  vistaElevenlabs(): Observable<VistaVozElevenlabs> {
    return this.api.get<VistaVozElevenlabs>('conectores/elevenlabs', undefined, SIN_VELO);
  }

  /** Guarda el umbral (null lo quita). Responde la vista del conector ya guardada. */
  guardarUmbral<T>(servicio: 'elevenlabs', valor: number | null): Observable<T> {
    return this.api.put<T>(`conectores/${servicio}/umbral`, { valor }, SIN_VELO);
  }

  // ── Copia externa ──

  vistaCopiaExterna(): Observable<VistaCopiaExterna> {
    return this.api.get<VistaCopiaExterna>('conexiones/copia-externa', undefined, SIN_VELO);
  }

  guardarCopiaExterna(cambio: CambioCopiaExterna): Observable<VistaCopiaExterna> {
    return this.api.put<VistaCopiaExterna>('conexiones/copia-externa', cambio, SIN_VELO);
  }

  probarCopiaExterna(): Observable<ResultadoPruebaCopiaExterna> {
    return this.api.post<ResultadoPruebaCopiaExterna>('conexiones/copia-externa/probar', undefined, SIN_VELO);
  }

  // ── Avisos de la plataforma (162) y de marketing (168): la misma forma, cada una en su ruta ──

  vistaAvisosPlataforma(grupo: GrupoAvisos = 'plataforma'): Observable<VistaAvisosPlataforma> {
    return this.api.get<VistaAvisosPlataforma>(`conexiones/avisos-${grupo}`, undefined, SIN_VELO);
  }

  guardarAvisosPlataforma(cambio: CambioAvisosPlataforma, grupo: GrupoAvisos = 'plataforma'): Observable<VistaAvisosPlataforma> {
    return this.api.put<VistaAvisosPlataforma>(`conexiones/avisos-${grupo}`, cambio, SIN_VELO);
  }
}
