import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import {
  RUTA_TIPO_ELEMENTO_IA,
  type CambioIa,
  type ClaveSeccionIa,
  type DatosElementoIa,
  type EstadoConfiguracionIa,
  type CambioPreguntaSinRespuesta,
  type EstadoConocimientoIa,
  type EstadoPreguntaSinRespuesta,
  type EstadoSolicitudDatos,
  type BeneficiarioIa,
  type FichaIa,
  type TipoPersonaFichaIa,
  type ListaPreguntasSinRespuestaIa,
  type ArchivoMaterialAgente,
  type CambioMaterialAgente,
  type ListaMaterialAgente,
  type EntradaRespuestaRapida,
  type EstadoSincronizacionRespuestas,
  type ListaRespuestasRapidas,
  type PlanRespuestasRapidas,
  type RespuestaRapidaVista,
  type MaterialAgenteVista,
  type NuevoMaterialAgente,
  type PreguntaSinRespuestaVista,
  type RespuestaProbar,
  type RespuestaTrazasPanelIa,
  type RespuestaVistaPrevia,
  type ResumenIa,
  type SeccionesIa,
  type SolicitudDatosVista,
  type TemaConocimientoIa,
  type TipoElementoIa,
  type TipoSolicitudDatos,
  type TrazaTurno,
  type DestinosChatwootIa,
  type AsesoriaIa,
  type VersionIaResumen,
  type VistaListaIa,
  type VistaSeccionIa,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';
import type {
  EventoHistorialIa,
  HorariosNegocioIa,
  ListaConocimientoIa,
  ListaSolicitudesDatosIa,
  ReglaIa,
  TemaConocimientoEntradaIa,
  VersionIaDetalle,
} from './vistas-ia';

export interface FiltroConocimiento {
  estado?: EstadoConocimientoIa | '';
  categoria?: string;
  q?: string;
}

export interface FiltroSolicitudes {
  estado?: EstadoSolicitudDatos | '';
  tipo?: TipoSolicitudDatos | '';
  vencidas?: boolean;
  cursor?: string | null;
}

export interface CuerpoElemento<T extends TipoElementoIa> {
  valor: DatosElementoIa[T];
  activo: boolean;
  orden: number;
  revision: number;
}

/**
 * Todo lo que el panel le pide al backend del módulo IA. Es una clase abstracta para poder cambiar la implementación: la de
 * HTTP en la aplicación e `IaFalso` (en memoria) en las pruebas y en las
 * capturas, mientras el backend no publique sus rutas. Quién la implementa lo
 * decide `ia-proveedor.ts`, en la ruta de la categoría.
 */
export abstract class IaApi {
  abstract resumen(): Observable<ResumenIa>;

  abstract seccion<K extends ClaveSeccionIa>(clave: K, estado?: EstadoConfiguracionIa): Observable<VistaSeccionIa<K>>;
  abstract guardarSeccion<K extends ClaveSeccionIa>(clave: K, valor: SeccionesIa[K] | null, revision: number): Observable<VistaSeccionIa<K>>;

  abstract lista<T extends TipoElementoIa>(tipo: T, estado?: EstadoConfiguracionIa): Observable<VistaListaIa<T>>;
  // Las tres escrituras de una lista responden la lista entera, con la revisión nueva (backend 4722cdcb).
  abstract guardarElemento<T extends TipoElementoIa>(tipo: T, clave: string, cuerpo: CuerpoElemento<T>): Observable<VistaListaIa<T>>;
  abstract borrarElemento<T extends TipoElementoIa>(tipo: T, clave: string, revision: number): Observable<VistaListaIa<T>>;
  abstract ordenarLista<T extends TipoElementoIa>(tipo: T, claves: string[], revision: number): Observable<VistaListaIa<T>>;

  abstract diferencias(): Observable<{ cambios: CambioIa[] }>;
  abstract publicar(revision: number, nota: string | null): Observable<{ version: number; publicadaEn: string }>;
  abstract descartar(revision: number): Observable<unknown>;
  abstract versiones(): Observable<{ items: VersionIaResumen[] }>;
  abstract version(numero: number): Observable<VersionIaDetalle>;
  abstract restaurar(numero: number, revision: number): Observable<unknown>;
  abstract historial(): Observable<{ items: EventoHistorialIa[] }>;

  abstract reglas(): Observable<{ reglas: ReglaIa[] }>;
  abstract crearRegla(texto: string): Observable<ReglaIa>;
  abstract editarRegla(id: string, cambios: Partial<Pick<ReglaIa, 'texto' | 'orden' | 'activa'>>): Observable<ReglaIa>;
  abstract borrarRegla(id: string): Observable<unknown>;

  abstract horarios(): Observable<HorariosNegocioIa>;

  abstract conocimiento(filtro: FiltroConocimiento): Observable<ListaConocimientoIa>;
  abstract crearTema(entrada: TemaConocimientoEntradaIa): Observable<TemaConocimientoIa>;
  abstract editarTema(id: string, cambios: Partial<TemaConocimientoEntradaIa> & { version: number }): Observable<TemaConocimientoIa>;

  abstract asesoria(): Observable<AsesoriaIa>;
  abstract guardarAsesoria(valor: AsesoriaIa): Observable<AsesoriaIa>;
  /** equipos y personas de Chatwoot para «Responsables». */
  abstract destinosChatwoot(): Observable<DestinosChatwootIa>;

  abstract ficha(tipo: TipoPersonaFichaIa, id: string): Observable<FichaIa>;
  /** Las beneficiarios de una conversación, para ver su ficha. */
  abstract beneficiarios(conversacion: string): Observable<{ beneficiarios: BeneficiarioIa[] }>;

  abstract solicitudes(filtro: FiltroSolicitudes): Observable<ListaSolicitudesDatosIa<SolicitudDatosVista>>;
  abstract cambiarSolicitud(id: string, estado: EstadoSolicitudDatos, notaCierre: string | null): Observable<unknown>;

  abstract preguntasSinRespuesta(estado: EstadoPreguntaSinRespuesta | ''): Observable<ListaPreguntasSinRespuestaIa>;
  abstract cambiarPregunta(id: string, cambio: CambioPreguntaSinRespuesta): Observable<PreguntaSinRespuestaVista>;

  /** «Material para enviar» (lo que las asesoras mandaban; por confirmar y apagado al cargarlo). */
  abstract material(): Observable<ListaMaterialAgente>;
  abstract cambiarMaterial(id: string, cambio: CambioMaterialAgente): Observable<MaterialAgenteVista>;
  abstract archivoMaterial(id: string): Observable<ArchivoMaterialAgente>;
  abstract crearMaterial(nuevo: NuevoMaterialAgente): Observable<MaterialAgenteVista>;
  abstract borrarMaterial(id: string): Observable<unknown>;

  /** Respuestas rápidas de Chatwoot (184): se editan aquí y el CRM las mantiene al día en Chatwoot. */
  abstract respuestasRapidas(): Observable<ListaRespuestasRapidas>;
  abstract planRespuestasRapidas(): Observable<PlanRespuestasRapidas>;
  abstract interruptorRespuestasRapidas(activa: boolean): Observable<EstadoSincronizacionRespuestas>;
  abstract actualizarRespuestasRapidas(): Observable<EstadoSincronizacionRespuestas>;
  abstract crearRespuestaRapida(entrada: EntradaRespuestaRapida): Observable<RespuestaRapidaVista>;
  abstract editarRespuestaRapida(id: string, entrada: Partial<EntradaRespuestaRapida>): Observable<RespuestaRapidaVista>;
  abstract reemplazarRespuestaRapida(id: string): Observable<RespuestaRapidaVista>;
  abstract eliminarRespuestaRapida(id: string): Observable<unknown>;

  abstract vistaPrevia(cuerpo: {
    estado: EstadoConfiguracionIa;
    ejemplo: { mensaje: string } | null;
    chatwootConversacionId: string | null;
  }): Observable<RespuestaVistaPrevia>;
  abstract trazas(conversacion: string, antesDe?: string | null): Observable<RespuestaTrazasPanelIa>;
  abstract traza(turnoId: string): Observable<TrazaTurno>;
  abstract probar(cuerpo: { sesionId: string | null; estado: EstadoConfiguracionIa; mensaje: string; reiniciar: boolean }): Observable<RespuestaProbar>;
  abstract cerrarPrueba(sesionId: string): Observable<unknown>;
}

const ruta = (tipo: TipoElementoIa): string => RUTA_TIPO_ELEMENTO_IA[tipo];

/** Implementación real contra el backend del CRM. */
@Injectable({ providedIn: 'root' })
export class IaHttp extends IaApi {
  private api = inject(ApiService);

  resumen(): Observable<ResumenIa> {
    return this.api.get('ia');
  }

  seccion<K extends ClaveSeccionIa>(clave: K, estado: EstadoConfiguracionIa = 'borrador'): Observable<VistaSeccionIa<K>> {
    return this.api.get(`ia/secciones/${clave}`, { estado });
  }

  guardarSeccion<K extends ClaveSeccionIa>(clave: K, valor: SeccionesIa[K] | null, revision: number): Observable<VistaSeccionIa<K>> {
    return this.api.patch(`ia/secciones/${clave}`, { valor, revision });
  }

  lista<T extends TipoElementoIa>(tipo: T, estado: EstadoConfiguracionIa = 'borrador'): Observable<VistaListaIa<T>> {
    return this.api.get(`ia/listas/${ruta(tipo)}`, { estado });
  }

  guardarElemento<T extends TipoElementoIa>(tipo: T, clave: string, cuerpo: CuerpoElemento<T>): Observable<VistaListaIa<T>> {
    return this.api.put(`ia/listas/${ruta(tipo)}/${encodeURIComponent(clave)}`, cuerpo);
  }

  borrarElemento<T extends TipoElementoIa>(tipo: T, clave: string, revision: number): Observable<VistaListaIa<T>> {
    return this.api.delete(`ia/listas/${ruta(tipo)}/${encodeURIComponent(clave)}?revision=${revision}`);
  }

  ordenarLista<T extends TipoElementoIa>(tipo: T, claves: string[], revision: number): Observable<VistaListaIa<T>> {
    return this.api.put(`ia/listas/${ruta(tipo)}/orden`, { claves, revision });
  }

  diferencias(): Observable<{ cambios: CambioIa[] }> {
    return this.api.get('ia/diferencias');
  }

  publicar(revision: number, nota: string | null): Observable<{ version: number; publicadaEn: string }> {
    return this.api.post('ia/publicar', { revision, nota });
  }

  descartar(revision: number): Observable<unknown> {
    return this.api.post('ia/descartar', { revision });
  }

  versiones(): Observable<{ items: VersionIaResumen[] }> {
    return this.api.get('ia/versiones', { limite: 50 });
  }

  version(numero: number): Observable<VersionIaDetalle> {
    return this.api.get(`ia/versiones/${numero}`);
  }

  restaurar(numero: number, revision: number): Observable<unknown> {
    return this.api.post(`ia/versiones/${numero}/restaurar`, { revision });
  }

  historial(): Observable<{ items: EventoHistorialIa[] }> {
    // 300: las consultas y pruebas que también registra la auditoría no salen en la lista (historial-texto.ts).
    return this.api.get('ia/historial', { limite: 300 });
  }

  reglas(): Observable<{ reglas: ReglaIa[] }> {
    return this.api.get('ia/reglas');
  }

  crearRegla(texto: string): Observable<ReglaIa> {
    return this.api.post('ia/reglas', { texto });
  }

  editarRegla(id: string, cambios: Partial<Pick<ReglaIa, 'texto' | 'orden' | 'activa'>>): Observable<ReglaIa> {
    return this.api.patch(`ia/reglas/${encodeURIComponent(id)}`, cambios);
  }

  borrarRegla(id: string): Observable<unknown> {
    return this.api.delete(`ia/reglas/${encodeURIComponent(id)}`);
  }

  horarios(): Observable<HorariosNegocioIa> {
    return this.api.get('ia/horarios');
  }

  conocimiento(filtro: FiltroConocimiento): Observable<ListaConocimientoIa> {
    return this.api.get('ia/conocimiento', { estado: filtro.estado, categoria: filtro.categoria, q: filtro.q });
  }

  crearTema(entrada: TemaConocimientoEntradaIa): Observable<TemaConocimientoIa> {
    return this.api.post('ia/conocimiento', entrada);
  }

  editarTema(id: string, cambios: Partial<TemaConocimientoEntradaIa> & { version: number }): Observable<TemaConocimientoIa> {
    return this.api.patch(`ia/conocimiento/${encodeURIComponent(id)}`, cambios);
  }

  asesoria(): Observable<AsesoriaIa> {
    return this.api.get('ia/asesoria');
  }

  guardarAsesoria(valor: AsesoriaIa): Observable<AsesoriaIa> {
    return this.api.patch('ia/asesoria', valor);
  }

  destinosChatwoot(): Observable<DestinosChatwootIa> {
    return this.api.get('ia/chatwoot-destinos');
  }

  ficha(tipo: TipoPersonaFichaIa, id: string): Observable<FichaIa> {
    return this.api.get(`ia/fichas/${tipo}/${encodeURIComponent(id)}`);
  }

  beneficiarios(conversacion: string): Observable<{ beneficiarios: BeneficiarioIa[] }> {
    return this.api.get('ia/beneficiarios', { chatwootConversacionId: conversacion });
  }

  solicitudes(filtro: FiltroSolicitudes): Observable<ListaSolicitudesDatosIa<SolicitudDatosVista>> {
    return this.api.get('ia/solicitudes-datos', {
      estado: filtro.estado,
      tipo: filtro.tipo,
      vencidas: filtro.vencidas ? true : undefined,
      cursor: filtro.cursor,
    });
  }

  cambiarSolicitud(id: string, estado: EstadoSolicitudDatos, notaCierre: string | null): Observable<unknown> {
    return this.api.patch(`ia/solicitudes-datos/${encodeURIComponent(id)}`, { estado, notaCierre });
  }

  preguntasSinRespuesta(estado: EstadoPreguntaSinRespuesta | ''): Observable<ListaPreguntasSinRespuestaIa> {
    return this.api.get('ia/preguntas-sin-respuesta', { estado: estado || undefined });
  }

  cambiarPregunta(id: string, cambio: CambioPreguntaSinRespuesta): Observable<PreguntaSinRespuestaVista> {
    return this.api.patch(`ia/preguntas-sin-respuesta/${encodeURIComponent(id)}`, cambio);
  }

  material(): Observable<ListaMaterialAgente> {
    return this.api.get('catalogo-agente/material');
  }

  cambiarMaterial(id: string, cambio: CambioMaterialAgente): Observable<MaterialAgenteVista> {
    return this.api.patch(`catalogo-agente/material/${encodeURIComponent(id)}`, cambio);
  }

  archivoMaterial(id: string): Observable<ArchivoMaterialAgente> {
    return this.api.get(`catalogo-agente/material/${encodeURIComponent(id)}/archivo`);
  }

  crearMaterial(nuevo: NuevoMaterialAgente): Observable<MaterialAgenteVista> {
    return this.api.post('catalogo-agente/material', nuevo);
  }

  borrarMaterial(id: string): Observable<unknown> {
    return this.api.delete(`catalogo-agente/material/${encodeURIComponent(id)}`);
  }

  respuestasRapidas(): Observable<ListaRespuestasRapidas> {
    return this.api.get('ia/respuestas-rapidas');
  }

  planRespuestasRapidas(): Observable<PlanRespuestasRapidas> {
    return this.api.get('ia/respuestas-rapidas/plan');
  }

  interruptorRespuestasRapidas(activa: boolean): Observable<EstadoSincronizacionRespuestas> {
    return this.api.put('ia/respuestas-rapidas/sincronizacion', { activa });
  }

  actualizarRespuestasRapidas(): Observable<EstadoSincronizacionRespuestas> {
    return this.api.post('ia/respuestas-rapidas/sincronizacion/ahora', {});
  }

  crearRespuestaRapida(entrada: EntradaRespuestaRapida): Observable<RespuestaRapidaVista> {
    return this.api.post('ia/respuestas-rapidas', entrada);
  }

  editarRespuestaRapida(id: string, entrada: Partial<EntradaRespuestaRapida>): Observable<RespuestaRapidaVista> {
    return this.api.patch(`ia/respuestas-rapidas/${encodeURIComponent(id)}`, entrada);
  }

  reemplazarRespuestaRapida(id: string): Observable<RespuestaRapidaVista> {
    return this.api.post(`ia/respuestas-rapidas/${encodeURIComponent(id)}/reemplazar-chatwoot`, {});
  }

  eliminarRespuestaRapida(id: string): Observable<unknown> {
    return this.api.delete(`ia/respuestas-rapidas/${encodeURIComponent(id)}`);
  }

  vistaPrevia(cuerpo: { estado: EstadoConfiguracionIa; ejemplo: { mensaje: string } | null; chatwootConversacionId: string | null }): Observable<RespuestaVistaPrevia> {
    return this.api.post('ia/vista-previa', cuerpo);
  }

  trazas(conversacion: string, antesDe?: string | null): Observable<RespuestaTrazasPanelIa> {
    return this.api.get('ia/trazas', { chatwootConversacionId: conversacion, limite: 50, antesDe });
  }

  traza(turnoId: string): Observable<TrazaTurno> {
    return this.api.get(`ia/trazas/${encodeURIComponent(turnoId)}`);
  }

  probar(cuerpo: { sesionId: string | null; estado: EstadoConfiguracionIa; mensaje: string; reiniciar: boolean }): Observable<RespuestaProbar> {
    return this.api.post('ia/probar', cuerpo);
  }

  cerrarPrueba(sesionId: string): Observable<unknown> {
    return this.api.delete(`ia/probar/${encodeURIComponent(sesionId)}`);
  }
}
