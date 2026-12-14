import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  BuscarRespuestasIaEntrada,
  CorreccionIaVista,
  EstadoCorreccionIa,
  FiltroMarcaRespuestaIa,
  FiltroPersonaRespuestaIa,
  InformeCorreccionesIa,
  InformeCorreccionesIaCsv,
  ListaCorreccionesIa,
  MarcaRespuestaIaVista,
  MarcarRespuestaIaEntrada,
  PaginaRespuestasIa,
  RespuestasConversacionIa,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';
import { urlChatwoot } from '../../../core/shared/utilidades/chatwoot';

/** Filtros de la lista tal como los manda el panel; vacíos se omiten y el backend pone los suyos. */
export interface FiltrosRespuestasIa {
  desde?: string;
  hasta?: string;
  bandeja?: number | null;
  conversacion?: number | null;
  persona?: FiltroPersonaRespuestaIa;
  marca?: FiltroMarcaRespuestaIa;
  /**
   * Nombre o teléfono. Nunca va en la URL: con él la lista se pide
   * por `POST /respuestas-ia/busqueda`. Vive solo en memoria del panel.
   */
  cliente?: string;
}

/** Rango del informe mensual (`AAAA-MM`) y bandeja; vacíos, los pone el backend. */
export interface ConsultaInformeIa {
  desde?: string;
  hasta?: string;
  bandeja?: number | null;
}

/**
 * `/api/respuestas-ia` desde el panel. Los permisos los
 * exige el backend en cada ruta; el panel solo esconde lo que no se puede.
 */
@Injectable({ providedIn: 'root' })
export class RespuestasIaService {
  private api = inject(ApiService);

  /** La lista por `GET`: sin el cliente, aunque venga en los filtros (iría en la URL). */
  listar(filtros: FiltrosRespuestasIa, cursor: string | null = null): Observable<PaginaRespuestasIa> {
    const { desde, hasta, bandeja, conversacion, persona, marca } = filtros;
    return this.api.get<PaginaRespuestasIa>('respuestas-ia', { desde, hasta, bandeja, conversacion, persona, marca, cursor });
  }

  /** La misma lista solo de un cliente (nombre o teléfono), con el término en el cuerpo. */
  buscar(filtros: FiltrosRespuestasIa & { cliente: string }, cursor: string | null = null): Observable<PaginaRespuestasIa> {
    const cuerpo: BuscarRespuestasIaEntrada = { ...filtros, cursor };
    return this.api.post<PaginaRespuestasIa>('respuestas-ia/busqueda', cuerpo);
  }

  /** Informe mensual de correcciones: por mes del negocio, bandeja y categoría. */
  informe(consulta: ConsultaInformeIa): Observable<InformeCorreccionesIa> {
    return this.api.get<InformeCorreccionesIa>('respuestas-ia/informe', { ...consulta });
  }

  /** El mismo informe en CSV, sin textos ni datos personales. Cada descarga queda en la auditoría. */
  informeCsv(consulta: ConsultaInformeIa, separador: ',' | ';'): Observable<InformeCorreccionesIaCsv> {
    return this.api.get<InformeCorreccionesIaCsv>('respuestas-ia/informe/csv', { ...consulta, separador });
  }

  /** El CSV ya trae el BOM que necesita Excel: se descarga tal cual. */
  descargarCsv(nombre: string, csv: string): void {
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = nombre;
    enlace.click();
    URL.revokeObjectURL(url);
  }

  conversacion(conversacion: number): Observable<RespuestasConversacionIa> {
    return this.api.get<RespuestasConversacionIa>(`respuestas-ia/conversaciones/${encodeURIComponent(String(conversacion))}`);
  }

  /** Una marca por respuesta: volver a marcar la sustituye. */
  marcar(mensajeId: number, entrada: MarcarRespuestaIaEntrada): Observable<MarcaRespuestaIaVista> {
    return this.api.put<MarcaRespuestaIaVista>(`respuestas-ia/${encodeURIComponent(String(mensajeId))}/marca`, entrada);
  }

  correcciones(estado: EstadoCorreccionIa): Observable<ListaCorreccionesIa> {
    return this.api.get<ListaCorreccionesIa>('respuestas-ia/correcciones', { estado });
  }

  atender(id: string): Observable<CorreccionIaVista> {
    return this.api.post<CorreccionIaVista>(`respuestas-ia/correcciones/${encodeURIComponent(id)}/atender`);
  }

  /** Enlace a la conversación en Chatwoot, o `null` si no se puede armar. */
  enlace(cuentaChatwoot: string | null, conversacion: number): string | null {
    const base = urlChatwoot();
    if (!base || !cuentaChatwoot) return null;
    return `${base}/app/accounts/${cuentaChatwoot}/conversations/${conversacion}`;
  }
}
