import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  AjustesEnvioDocumento,
  CambioAjustesEnvioDocumento,
  CambioDocumento,
  ConversacionesPersonaVista,
  EnvioChatDocumento,
  EnvioDocumentoVista,
  ListaEnviosDocumento,
  Lista,
  ClienteVista,
  PaginaLeads,
  CatalogoDocumental,
  CriticidadVencimiento,
  DetalleVencimiento,
  DocumentoVista,
  EstadoAsistenteDocumental,
  LecturaAsistenteVista,
  ListaDocumentos,
  ListaVencimientos,
  MatrizDocumental,
  PreguntaDocumental,
  ProgresoLecturaTexto,
  RespuestaAsistenteDocumental,
  ResultadoAlarmasDocumentales,
  ResultadoBorrarDocumento,
  ResultadoBusquedaDocumental,
  ResultadoPedirLectura,
  TipoPersonaDocumento,
  VencimientoVista,
} from '@bizzgrowth-crm/contratos';
import { environment } from '../../../../environments/environment';
import { ApiService, type Parametros } from './api.service';

/** Lo que el formulario de carga manda (además del archivo). */
export interface DatosCargaDocumento {
  categoria: string;
  titulo: string;
  descripcion?: string | null;
  fechaExpedicion?: string | null;
  fechaVencimiento?: string | null;
  referenciaExterna?: string | null;
  personas?: ({ tipo: Exclude<TipoPersonaDocumento, 'cliente'>; nombre: string } | { personaId: string })[];
  vencimiento?: {
    responsables: string[];
    criticidad?: CriticidadVencimiento | null;
    escalamientoUsuarioId?: string | null;
  } | null;
}

/**
 * Gestión documental (P7; frente E-P7) desde el panel: las rutas de
 * `contratos/src/documental.ts`, tal cual.
 *
 * El backend exige el permiso de cada ruta y, además, la categoría del
 * documento (matriz rol ↔ categoría) y deja en el log cada apertura, descarga,
 * búsqueda sensible y denegación. El panel solo esconde lo que no se puede.
 * La carga va en `multipart/form-data` (campo `archivo`, 10 MB) y la descarga
 * llega como `Blob` con la sesión del CRM (un enlace directo no llevaría el
 * token).
 */
@Injectable({ providedIn: 'root' })
export class DocumentalService {
  private api = inject(ApiService);
  private http = inject(HttpClient);

  catalogo(): Observable<CatalogoDocumental> {
    return this.api.get<CatalogoDocumental>('documentos/catalogo');
  }

  listar(filtros: Parametros = {}): Observable<ListaDocumentos> {
    return this.api.get<ListaDocumentos>('documentos', filtros);
  }

  buscar(q: string, filtros: Parametros = {}): Observable<ResultadoBusquedaDocumental> {
    return this.api.get<ResultadoBusquedaDocumental>('documentos/buscar', { ...filtros, q });
  }

  vencimientos(filtros: Parametros = {}): Observable<ListaVencimientos> {
    return this.api.get<ListaVencimientos>('documentos/vencimientos', filtros);
  }

  vencimiento(id: string): Observable<DetalleVencimiento> {
    return this.api.get<DetalleVencimiento>(`documentos/vencimientos/${encodeURIComponent(id)}`);
  }

  /** El check: «en trámite» o «resuelto», con nota opcional. */
  confirmar(id: string, estado: 'en_tramite' | 'resuelto', nota?: string | null): Observable<DetalleVencimiento> {
    return this.api.post<DetalleVencimiento>(`documentos/vencimientos/${encodeURIComponent(id)}/confirmar`, {
      estado,
      ...(nota ? { nota } : {}),
    });
  }

  /** Cambia los responsables (mínimo dos) y el siguiente nivel de un vencimiento abierto. */
  asignarResponsables(id: string, responsables: string[], escalamientoUsuarioId: string | null): Observable<VencimientoVista> {
    return this.api.put<VencimientoVista>(`documentos/vencimientos/${encodeURIComponent(id)}/responsables`, { responsables, escalamientoUsuarioId });
  }

  /** Carga un documento. `personas` y `vencimiento` viajan como JSON dentro del formulario. */
  cargar(datos: DatosCargaDocumento, archivo: File | null): Observable<DocumentoVista> {
    const formulario = new FormData();
    for (const [clave, valor] of Object.entries(datos)) {
      if (valor === undefined || valor === null || valor === '') continue;
      formulario.append(clave, typeof valor === 'string' ? valor : JSON.stringify(valor));
    }
    if (archivo) formulario.append('archivo', archivo, archivo.name);
    return this.api.post<DocumentoVista>('documentos', formulario);
  }

  /** El archivo como `Blob`, con la sesión del CRM. La descarga queda en el log. */
  descargar(id: string): Observable<Blob> {
    return this.http.get(`${environment.apiUrl}documentos/${encodeURIComponent(id)}/archivo`, { responseType: 'blob' });
  }

  /** Corrige título, descripción, fechas o referencia. Queda en Auditoría. */
  editar(id: string, cambio: CambioDocumento): Observable<DocumentoVista> {
    return this.api.patch<DocumentoVista>(`documentos/${encodeURIComponent(id)}`, cambio);
  }

  /** Borra el documento o, si su categoría se conserva por ley, lo anula. Queda en Auditoría. */
  borrar(id: string): Observable<ResultadoBorrarDocumento> {
    return this.api.delete<ResultadoBorrarDocumento>(`documentos/${encodeURIComponent(id)}`);
  }

  /** Corre ya las alarmas de la cuenta (prueba de aceptación). Idempotente en el día. */
  ejecutarAlarmas(): Observable<ResultadoAlarmasDocumentales> {
    return this.api.post<ResultadoAlarmasDocumentales>('documentos/alarmas/ejecutar');
  }

  /** Cómo va la lectura del texto de los PDF y Word de la cuenta. */
  progresoTexto(): Observable<ProgresoLecturaTexto> {
    return this.api.get<ProgresoLecturaTexto>('documentos/texto');
  }

  /** «Leer el texto de los documentos ya subidos»: los pone en la cola del servidor. */
  leerTexto(): Observable<ResultadoPedirLectura> {
    return this.api.post<ResultadoPedirLectura>('documentos/texto/leer');
  }

  matriz(): Observable<MatrizDocumental> {
    return this.api.get<MatrizDocumental>('documentos/matriz');
  }

  fijarMatriz(asignaciones: { rol: string; categoria: string }[]): Observable<MatrizDocumental> {
    return this.api.put<MatrizDocumental>('documentos/matriz', { asignaciones });
  }

  /** «Lo que lee el asistente»: si se lee el texto de los archivos de cada categoría. */
  lecturaAsistente(): Observable<LecturaAsistenteVista> {
    return this.api.get<LecturaAsistenteVista>('documentos/lectura-asistente');
  }

  /** Enciende o apaga la lectura de una categoría sensible. Solo Dirección (403 para los demás). */
  cambiarLecturaAsistente(codigo: string, lee: boolean): Observable<LecturaAsistenteVista> {
    return this.api.put<LecturaAsistenteVista>(`documentos/lectura-asistente/${encodeURIComponent(codigo)}`, { lee });
  }

  /** La ficha de un documento. Abrirla queda en el log («ver»); sin acceso a su categoría, 403. */
  documento(id: string): Observable<DocumentoVista> {
    return this.api.get<DocumentoVista>(`documentos/${encodeURIComponent(id)}`);
  }

  /** «Enviar por chat»: horas, aperturas, texto y qué categorías se envían. */
  ajustesEnvio(): Observable<AjustesEnvioDocumento> {
    return this.api.get<AjustesEnvioDocumento>('documentos/envio/ajustes');
  }

  /** Cambia la configuración del envío por chat (`documento:administrar`). Queda en Auditoría. */
  cambiarAjustesEnvio(cambio: CambioAjustesEnvioDocumento): Observable<AjustesEnvioDocumento> {
    return this.api.put<AjustesEnvioDocumento>('documentos/envio/ajustes', cambio);
  }

  /** Envía el documento a esa conversación de Chatwoot de esa persona con un enlace que vence. */
  enviarPorChat(
    id: string,
    persona: { tipo: 'lead' | 'cliente'; id: string },
    conversacionId: number,
    texto: string | null,
  ): Observable<EnvioDocumentoVista> {
    return this.api.post<EnvioDocumentoVista>(`documentos/${encodeURIComponent(id)}/enviar`, {
      persona: { tipo: persona.tipo, id: persona.id },
      conversacionId,
      ...(texto ? { texto } : {}),
    });
  }

  /** Los enlaces con los que se envió el documento. */
  envios(id: string): Observable<ListaEnviosDocumento> {
    return this.api.get<ListaEnviosDocumento>(`documentos/${encodeURIComponent(id)}/envios`);
  }

  /** «Anular enlace»: deja de abrirse en el momento. */
  anularEnlace(envioId: string): Observable<EnvioDocumentoVista> {
    return this.api.post<EnvioDocumentoVista>(`documentos/envios/${encodeURIComponent(envioId)}/anular`);
  }

  /** «La IA lo puede enviar» y cuándo (`documento:administrar`). */
  cambiarIa(id: string, ia: boolean, iaCuando: string | null): Observable<EnvioChatDocumento> {
    return this.api.put<EnvioChatDocumento>(`documentos/${encodeURIComponent(id)}/ia`, { ia, iaCuando });
  }

  /** Para elegir a quién enviar: leads que coinciden con la búsqueda (nombre o teléfono). */
  buscarLeads(q: string): Observable<PaginaLeads> {
    return this.api.get<PaginaLeads>('conversaciones/leads', { pagina: 1, porPagina: 6, q });
  }

  /** Para elegir a quién enviar: clientes que coinciden con la búsqueda. */
  buscarClientes(q: string): Observable<Lista<ClienteVista>> {
    return this.api.get<Lista<ClienteVista>>('clientes', { q, limite: 6 });
  }

  /** Las conversaciones de Chatwoot de una persona, la más reciente primero. */
  conversacionesDe(tipo: 'lead' | 'cliente', id: string): Observable<ConversacionesPersonaVista> {
    return this.api.get<ConversacionesPersonaVista>(`conversaciones/${tipo === 'lead' ? 'leads' : 'clientes'}/${encodeURIComponent(id)}`);
  }

  /** ¿Está encendido «Preguntar a la IA»? (Inteligencia artificial › Asistente de documentos). */
  estadoAsistente(): Observable<EstadoAsistenteDocumental> {
    return this.api.get<EstadoAsistenteDocumental>('documentos/asistente');
  }

  /** Una pregunta al asistente de documentos: responde solo con los documentos que el rol puede ver, con sus citas. */
  preguntar(pregunta: PreguntaDocumental): Observable<RespuestaAsistenteDocumental> {
    return this.api.post<RespuestaAsistenteDocumental>('documentos/asistente', pregunta);
  }
}
