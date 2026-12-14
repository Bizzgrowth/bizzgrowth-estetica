import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  BloqueoAgendaIa,
  CalendarioAgendaIa,
  CambioAjustesAgendaIa,
  AvisoProfesionalesSinHorarioAgendaIa,
  CambioHistorialAgendaIa,
  CambioHorarioAgendaIa,
  DecisionReservaAgendaIa,
  EstadoReservaAgendaIa,
  HorarioDiaAgendaIa,
  NuevoBloqueoAgendaIa,
  PeticionReglaServicioAgendaIa,
  ReglaServicioAgendaIa,
  ReservaAgendaIa,
  VistaAjustesAgendaIa,
} from '@bizzgrowth-crm/contratos';
import { RUTAS_REGLAS_SERVICIO_AGENDA_IA } from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

export type DecisionReservaIa = 'confirmar' | 'rechazar' | 'liberar';

/**
 * Agenda propia de la IA desde el panel: las rutas de
 * `/api/agenda-ia` de `contratos/src/agenda-ia.ts`, tal cual. Ver y decidir
 * una reserva es «Agenda de la IA» (`agenda-ia:ver`); cambiar una regla,
 * «Reglas de la agenda de la IA» (`agenda-ia:administrar`). Los permisos los
 * exige el servidor.
 */
@Injectable({ providedIn: 'root' })
export class AgendaIaService {
  private api = inject(ApiService);

  ajustes(): Observable<VistaAjustesAgendaIa> {
    return this.api.get<VistaAjustesAgendaIa>('agenda-ia/ajustes');
  }

  /** Interruptor general, cupo, margen, franja u horizonte: solo lo que cambia. */
  cambiarAjustes(cambio: CambioAjustesAgendaIa): Observable<VistaAjustesAgendaIa> {
    return this.api.patch<VistaAjustesAgendaIa>('agenda-ia/ajustes', cambio);
  }

  cambiarHorario(diaSemana: number, cambio: CambioHorarioAgendaIa): Observable<HorarioDiaAgendaIa> {
    return this.api.put<HorarioDiaAgendaIa>(`agenda-ia/horario/${diaSemana}`, cambio);
  }

  calendario(desde: string, dias: number): Observable<CalendarioAgendaIa> {
    return this.api.get<CalendarioAgendaIa>('agenda-ia/calendario', { desde, dias });
  }

  /** Bloqueos de hoy en adelante: días off, festivos locales, cierres, vacaciones y franjas. */
  bloqueos(): Observable<BloqueoAgendaIa[]> {
    return this.api.get<BloqueoAgendaIa[]>('agenda-ia/bloqueos');
  }

  bloquear(nuevo: NuevoBloqueoAgendaIa): Observable<BloqueoAgendaIa> {
    return this.api.post<BloqueoAgendaIa>('agenda-ia/bloqueos', nuevo);
  }

  desbloquear(id: string): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`agenda-ia/bloqueos/${encodeURIComponent(id)}`);
  }

  reservas(estado?: EstadoReservaAgendaIa): Observable<ReservaAgendaIa[]> {
    return this.api.get<ReservaAgendaIa[]>('agenda-ia/reservas', { estado });
  }

  decidir(id: string, decision: DecisionReservaIa, nota?: string): Observable<ReservaAgendaIa> {
    const cuerpo: DecisionReservaAgendaIa = nota ? { nota } : {};
    return this.api.post<ReservaAgendaIa>(`agenda-ia/reservas/${encodeURIComponent(id)}/${decision}`, cuerpo);
  }

  /** profesionales sin horario cargado y servicios que se quedarían sin cupos (con la opción en No). */
  profesionalesSinHorario(): Observable<AvisoProfesionalesSinHorarioAgendaIa> {
    return this.api.get<AvisoProfesionalesSinHorarioAgendaIa>('agenda-ia/profesionales-sin-horario');
  }

  /** los servicios activos con su regla de la agenda (días, horas, duración y profesionales), si la tienen. */
  reglasServicio(): Observable<ReglaServicioAgendaIa[]> {
    return this.api.get<ReglaServicioAgendaIa[]>(`agenda-ia/${RUTAS_REGLAS_SERVICIO_AGENDA_IA.lista}`);
  }

  /** guarda la regla de un servicio (una que no limita nada se quita). */
  guardarReglaServicio(servicioId: string, regla: PeticionReglaServicioAgendaIa): Observable<ReglaServicioAgendaIa> {
    return this.api.put<ReglaServicioAgendaIa>(`agenda-ia/${RUTAS_REGLAS_SERVICIO_AGENDA_IA.regla(encodeURIComponent(servicioId))}`, regla);
  }

  /** quita la regla: el servicio se agenda como los demás. */
  quitarReglaServicio(servicioId: string): Observable<ReglaServicioAgendaIa> {
    return this.api.delete<ReglaServicioAgendaIa>(`agenda-ia/${RUTAS_REGLAS_SERVICIO_AGENDA_IA.regla(encodeURIComponent(servicioId))}`);
  }

  historial(alcance: 'reglas' | 'todo' = 'reglas'): Observable<CambioHistorialAgendaIa[]> {
    return this.api.get<CambioHistorialAgendaIa[]>('agenda-ia/historial', { alcance });
  }
}
