import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  AsesoraLeadVista,
  Canal,
  DatosEdicionLead,
  DatosFichaLead,
  EditarLeadEntrada,
  LeadVista,
  Lista,
  ClienteVista,
  PasoAClienteVista,
  ResultadoPasoACliente,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';
import type { ClienteFormulario } from './clientes.service';

export interface LeadFormulario {
  nombre: string;
  telefono: string;
  canal: Canal;
  notas: string | null;
}

/**
 * Leads. Convertir un lead crea (o reutiliza, si el teléfono ya existe) el
 * cliente y marca el lead como convertido: el backend deduplica por HMAC del
 * teléfono, de modo que "convertir" nunca duplica una ficha.
 */
@Injectable({ providedIn: 'root' })
export class LeadsService {
  private api = inject(ApiService);

  listar(): Observable<Lista<LeadVista>> {
    return this.api.get<Lista<LeadVista>>('leads');
  }

  crear(lead: LeadFormulario): Observable<LeadVista> {
    return this.api.post<LeadVista>('leads', lead);
  }

  /**
   * Lo que la asesora ya escribió del lead en la ficha de Chatwoot (ficha v2, columnas de la 056), para precargar la
   * conversión (auditoría F2-8). Va con el permiso de Leads; todo `null` si no escribió nada.
   */
  datosFicha(id: string): Observable<DatosFichaLead> {
    return this.api.get<DatosFichaLead>(`leads/${id}/datos-ficha`);
  }

  /** La ficha se completa al convertir: sin cédula no habrá cita. */
  convertir(id: string, ficha: Partial<ClienteFormulario>): Observable<ClienteVista> {
    return this.api.post<ClienteVista>(`leads/${id}/convertir`, ficha);
  }

  /** qué haría «Pasar a cliente» con los datos que ya tiene el lead (no cambia nada). */
  pasoACliente(id: string): Observable<PasoAClienteVista> {
    return this.api.get<PasoAClienteVista>(`leads/${encodeURIComponent(id)}/paso-a-cliente`);
  }

  /** pasa el lead a cliente sin formulario (crea o une al que ya existe, sin duplicar). */
  pasarACliente(id: string): Observable<ResultadoPasoACliente> {
    return this.api.post<ResultadoPasoACliente>(`leads/${encodeURIComponent(id)}/pasar-a-cliente`, {});
  }

  /** lo que precarga la edición y no viaja en la lista (el correo). */
  datosEdicion(id: string): Observable<DatosEdicionLead> {
    return this.api.get<DatosEdicionLead>(`leads/${encodeURIComponent(id)}/edicion`);
  }

  /** editar el lead; solo los campos que cambian. */
  editar(id: string, entrada: EditarLeadEntrada): Observable<LeadVista> {
    return this.api.patch<LeadVista>(`leads/${encodeURIComponent(id)}`, entrada);
  }

  /** a quién se le puede asignar un lead. */
  asesoras(): Observable<AsesoraLeadVista[]> {
    return this.api.get<AsesoraLeadVista[]>('leads/asesoras');
  }

  /** asignar o quitar la asesora (`null`). Con conversación, se asigna en Chatwoot. */
  asignar(id: string, usuarioId: string | null): Observable<{ leadId: string; asignadoA: { id: string; nombre: string } | null; enChatwoot: boolean }> {
    return this.api.put<{ leadId: string; asignadoA: { id: string; nombre: string } | null; enChatwoot: boolean }>(
      `leads/${encodeURIComponent(id)}/asesora`,
      { usuarioId },
    );
  }

  eliminar(id: string): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`leads/${id}`);
  }
}
