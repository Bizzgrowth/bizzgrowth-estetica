import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type { CitaVista, Lista, ClienteVista, ResultadoAnonimizar, VistaPreviaAnonimizar } from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/** Campos que acepta el backend al crear o editar un cliente. */
export interface ClienteFormulario {
  nombres: string;
  primerApellido: string;
  segundoApellido: string | null;
  tipoDocumento: string | null;
  documento: string | null;
  telefono: string;
  email: string | null;
  fechaNacimiento: string | null;
  sexoGenero: string | null;
  direccion: string | null;
  canalOrigen: string;
  notasComerciales: string | null;
  modoComunicacion: string;
  estado: string;
}

/**
 * Clientes. La búsqueda por teléfono o cédula la resuelve el backend por HMAC
 * (la PII está cifrada en BD), así que basta con enviar el texto tal cual.
 */
@Injectable({ providedIn: 'root' })
export class ClientesService {
  private api = inject(ApiService);

  /** Una página de clientes; la siguiente se pide con el `siguienteCursor` de esta (QA 24-nov #25). */
  listar(q?: string, limite?: number, cursor?: string): Observable<Lista<ClienteVista>> {
    return this.api.get<Lista<ClienteVista>>('clientes', { q, limite, cursor });
  }

  /** `sinVelo`: para completar un nombre en una lista sin tapar la pantalla. */
  obtener(id: string, opciones: { sinVelo?: boolean } = {}): Observable<ClienteVista> {
    return this.api.get<ClienteVista>(`clientes/${id}`, undefined, opciones);
  }

  /** Las citas de un cliente, para su ficha (`GET /clientes/:id/citas`, con el permiso de Clientes). */
  citas(id: string): Observable<Lista<CitaVista>> {
    return this.api.get<Lista<CitaVista>>(`clientes/${id}/citas`);
  }

  crear(cliente: Partial<ClienteFormulario>): Observable<ClienteVista> {
    return this.api.post<ClienteVista>('clientes', cliente);
  }

  actualizar(id: string, cliente: Partial<ClienteFormulario>): Observable<ClienteVista> {
    return this.api.patch<ClienteVista>(`clientes/${id}`, cliente);
  }

  eliminar(id: string): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`clientes/${id}`);
  }

  /** «Anonimizar»: qué se conserva, qué se borra y qué lo impide, antes de confirmar (`cliente:anonimizar`). */
  anonimizacion(id: string): Observable<VistaPreviaAnonimizar> {
    return this.api.get<VistaPreviaAnonimizar>(`clientes/${id}/anonimizacion`);
  }

  /** Irreversible. `confirmacion` es la palabra que escribió la persona. */
  anonimizar(id: string, motivo: string, confirmacion: string): Observable<ResultadoAnonimizar> {
    return this.api.post<ResultadoAnonimizar>(`clientes/${id}/anonimizar`, { motivo, confirmacion });
  }

  /** Vuelve a intentar borrar en Chatwoot los contactos que quedaron pendientes. */
  reintentarChatwoot(id: string): Observable<ResultadoAnonimizar> {
    return this.api.post<ResultadoAnonimizar>(`clientes/${id}/anonimizar/chatwoot`, {});
  }
}
