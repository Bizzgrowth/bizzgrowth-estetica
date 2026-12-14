import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

export interface AvisoVista {
  id: string;
  citaId: string;
  tipo: 'confirmacion' | 'cambio' | 'recordatorio_1' | 'recordatorio_2' | 'recordatorio_3';
  canal: string;
  estado: string;
  enviadoEn: string | null;
  respondidoEn: string | null;
}

/** Un recordatorio de la cita: el que salió o cuándo saldría (`GET agenda/citas/:id/recordatorios`). */
export interface RecordatorioProgramado {
  tipo: 'recordatorio_1' | 'recordatorio_2' | 'recordatorio_3';
  horasAntes: number;
  programadoPara: string;
  estado: 'programado' | 'enviado' | 'omitido' | 'fallido' | 'respondido';
  motivo?: string;
}

export interface RecordatoriosDeCita {
  /** Los recordatorios por WhatsApp están apagados en el negocio. */
  apagado: boolean;
  items: RecordatorioProgramado[];
}

export interface CitaPendiente {
  citaId: string;
  inicio: string;
  motivo: string;
  intentos: number;
}

/**
 * Confirmaciones de citas y check-in.
 *
 * La llegada la marca una persona, no el sistema: de ahí sale la estadística
 * de no-shows que mira la gerencia.
 */
@Injectable({ providedIn: 'root' })
export class ConfirmacionesService {
  private api = inject(ApiService);

  /**
   * Citas próximas que nadie ha confirmado todavía. `recordatoriosEncendidos`: si los recordatorios salen por WhatsApp
   * (opcional: un backend anterior no lo manda).
   */
  pendientes(): Observable<{ items: CitaPendiente[]; recordatoriosEncendidos?: boolean }> {
    return this.api.get<{ items: CitaPendiente[]; recordatoriosEncendidos?: boolean }>('confirmaciones/pendientes');
  }

  /** Avisos enviados a propósito de una cita. */
  historial(citaId: string): Observable<{ items: AvisoVista[] }> {
    return this.api.get<{ items: AvisoVista[] }>(`confirmaciones/cita/${citaId}`);
  }

  /** Recordatorios de una cita: los enviados y cuándo saldrían los demás. */
  recordatorios(citaId: string): Observable<RecordatoriosDeCita> {
    return this.api.get<RecordatoriosDeCita>(`agenda/citas/${citaId}/recordatorios`);
  }

  confirmar(citaId: string, via: 'panel' | 'whatsapp' | 'voz' | 'recepcion'): Observable<{ confirmada: true }> {
    return this.api.post<{ confirmada: true }>(`confirmaciones/cita/${citaId}/confirmar`, { via });
  }

  registrarLlegada(citaId: string): Observable<{ estado: string }> {
    return this.api.post<{ estado: string }>(`confirmaciones/cita/${citaId}/llego`);
  }

  registrarNoAsistio(citaId: string): Observable<{ estado: string }> {
    return this.api.post<{ estado: string }>(`confirmaciones/cita/${citaId}/no-llego`);
  }

  /** Dispara ahora la ronda de recordatorios de la propia cuenta. */
  procesar(): Observable<{ avisados: number; liberadas: number }> {
    return this.api.post<{ avisados: number; liberadas: number }>('confirmaciones/procesar');
  }
}
