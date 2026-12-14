import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { colorVisibleProfesional } from '../../../paginas/panel/agenda/color-profesional';
import type {
  CalendarioAgenda,
  CitasAfectadasBloqueo,
  CitaVista,
  DecisionCitaEnBloqueo,
  DisponibilidadVista,
  ProfesionalAgenda,
  ProfesionalesAgenda,
  ProfesionalVista,
  EntradaValidacionCita,
  EstadoCita,
  Lista,
  ReprogramarCita,
  ResultadoCitaEnBloqueo,
  ResultadoValidacionCita,
  PeticionProfesionalAgenda,
  ResumenAgenda,
  TipoBloqueoProfesional,
  TipoCita,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/**
 * Una regla de bloqueo de un profesional, sin expandir: lo que devuelve
 * `GET/POST /agenda/bloqueos` (`BloqueoProfesionalVista` de
 * `backend/src/modulos/agenda/casos-calendario.ts`). No está en
 * `@bizzgrowth-crm/contratos` todavía; si se mueve allí, este tipo se borra.
 */
export interface BloqueoProfesional {
  id: string;
  profesionalId: string;
  clase: 'puntual' | 'semanal';
  /** Puntual: instantes ISO. Semanal: null. */
  inicio: string | null;
  fin: string | null;
  /** Semanal: 0 domingo … 6 sábado y horas HH:MM del negocio. Puntual: null. */
  diaSemana: number | null;
  horaInicio: string | null;
  horaFin: string | null;
  tipo: TipoBloqueoProfesional;
  motivo: string | null;
  creadoEn: string;
}

/** Cuerpo para crear un bloqueo: puntual (inicio y fin) o semanal (día y horas), nunca los dos. */
export type NuevoBloqueo =
  | { profesionalId: string; tipo: TipoBloqueoProfesional; motivo?: string | null; inicio: string; fin: string }
  | {
      profesionalId: string;
      tipo: TipoBloqueoProfesional;
      motivo?: string | null;
      diaSemana: number;
      horaInicio: string;
      horaFin: string;
    };

export interface CitaFormulario {
  clienteId: string;
  profesionalId: string;
  tipo: TipoCita;
  motivo: string;
  inicio: string;
  fin: string;
}

/**
 * Duraciones que se ofrecen de entrada, por ser las más frecuentes.
 *
 * No son las únicas: el backend acepta cualquier múltiplo de 5 entre 10 y 240
 * minutos, porque un láser de 45 o una sesión larga de 90 son servicios
 * reales y agendarlos «de 60» hacía que la agenda mintiera sobre la ocupación.
 */

/** Tope de duración que aplica el backend; se repite aquí para validar antes de pedir. */
export const DURACION_MAXIMA = 240;

/**
 * Agenda: profesionales, citas, el calendario Día/Semana y los bloqueos. Lo
 * que se puede agendar lo decide el backend (`agenda/citas/validar`): a mano
 * solo se impide agendar a un profesional que ya está ocupado (las citas ya
 * tomadas); la jornada y los bloqueos se muestran pero no impiden agendar.
 */
@Injectable({ providedIn: 'root' })
export class AgendaService {
  private api = inject(ApiService);

  profesionales(): Observable<Lista<ProfesionalVista>> {
    return this.api.get<Lista<ProfesionalVista>>('profesionales');
  }

  crearProfesional(datos: {
    usuarioId: string;
    nombreVisible: string;
    registroProfesional?: string | null;
    especialidades?: string[];
    esReferente?: boolean;
  }): Observable<ProfesionalVista> {
    return this.api.post<ProfesionalVista>('profesionales', datos);
  }

  agregarDisponibilidad(datos: {
    profesionalId: string;
    diaSemana: number;
    horaInicio: string;
    horaFin: string;
    tipo?: DisponibilidadVista['tipo'];
  }): Observable<DisponibilidadVista> {
    return this.api.post<DisponibilidadVista>('profesionales/disponibilidad', datos);
  }

  /** los profesionales del negocio, con o sin usuario del CRM, y si quien pregunta puede administrarlos. */
  profesionalesAgenda(): Observable<ProfesionalesAgenda> {
    return this.api.get<ProfesionalesAgenda>('agenda/profesionales').pipe(
      map(r => ({ ...r, items: r.items.map(p => ({ ...p, color: colorVisibleProfesional(p.color) })) })),
    );
  }

  crearProfesionalAgenda(datos: PeticionProfesionalAgenda): Observable<ProfesionalAgenda> {
    return this.api.post<ProfesionalAgenda>('agenda/profesionales', datos);
  }

  /** Editar, desactivar (`activo: false`) o reactivar. */
  editarProfesionalAgenda(id: string, datos: PeticionProfesionalAgenda): Observable<ProfesionalAgenda> {
    return this.api.patch<ProfesionalAgenda>(`agenda/profesionales/${encodeURIComponent(id)}`, datos);
  }

  /** Solo sin citas (la API responde 422 si tiene). */
  borrarProfesionalAgenda(id: string): Observable<{ borrado: true }> {
    return this.api.delete<{ borrado: true }>(`agenda/profesionales/${encodeURIComponent(id)}`);
  }

  /** la jornada de un profesional (habitual, maratones y eventualidades). */
  jornada(profesionalId: string): Observable<Lista<DisponibilidadVista>> {
    return this.api.get<Lista<DisponibilidadVista>>(`profesionales/${encodeURIComponent(profesionalId)}/disponibilidad`);
  }

  /** reemplaza la jornada habitual de la semana (vacía: sin horario cargado) y su «llenar el día desde» (`null`: sin orden). */
  guardarJornada(
    profesionalId: string,
    dias: { diaSemana: number; horaInicio: string; horaFin: string }[],
    llenarDesde: string | null,
  ): Observable<Lista<DisponibilidadVista>> {
    return this.api.put<Lista<DisponibilidadVista>>(`profesionales/${encodeURIComponent(profesionalId)}/jornada`, { dias, llenarDesde });
  }

  citas(desde?: string, hasta?: string): Observable<Lista<CitaVista>> {
    return this.api.get<Lista<CitaVista>>('agenda/citas', { desde, hasta });
  }

  crearCita(cita: CitaFormulario): Observable<CitaVista> {
    return this.api.post<CitaVista>('agenda/citas', cita);
  }

  /** Solo transiciones válidas de la máquina de estados del backend. */
  transicionar(id: string, estado: EstadoCita): Observable<CitaVista> {
    return this.api.post<CitaVista>(`agenda/citas/${id}/transicion`, { estado });
  }

  eliminarCita(id: string): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`agenda/citas/${id}`);
  }

  //**** Calendario Día/Semana (AGENDA-CALENDARIO) ****//

  /**
   * Todo lo que pinta el calendario en una sola respuesta. `desde` y `hasta`
   * en AAAA-MM-DD, ambos incluidos, máximo 14 días. Con ámbito «propios» el
   * backend devuelve solo la columna de quien pregunta.
   */
  calendario(desde: string, hasta: string, profesionalId?: string | null): Observable<CalendarioAgenda> {
    return this.api.get<CalendarioAgenda>('agenda/calendario', { desde, hasta, profesionalId: profesionalId ?? undefined }).pipe(
      map(r => ({ ...r, profesionales: r.profesionales.map(p => ({ ...p, color: colorVisibleProfesional(p.color) })) })),
    );
  }

  /**
   * Cuántas citas hay cada día, para las vistas Mes y Año. `desde` y `hasta`
   * en AAAA-MM-DD, ambos incluidos, máximo `DIAS_MAXIMOS_RESUMEN_AGENDA`
   * (366). Mismas reglas que `calendario`: con ámbito «propios» solo cuenta lo
   * suyo, y pedir otro `profesionalId` responde 403.
   */
  resumen(desde: string, hasta: string, profesionalId?: string | null): Observable<ResumenAgenda> {
    return this.api.get<ResumenAgenda>('agenda/resumen', { desde, hasta, profesionalId: profesionalId ?? undefined });
  }

  /** ¿Cabe la cita? Solo comprueba: no crea ni mueve nada. */
  validarCita(entrada: EntradaValidacionCita): Observable<ResultadoValidacionCita> {
    return this.api.post<ResultadoValidacionCita>('agenda/citas/validar', entrada);
  }

  /** Mueve la cita a otra hora y, si se pide, a otro profesional. */
  reprogramarCita(id: string, cambio: ReprogramarCita): Observable<CitaVista> {
    return this.api.patch<CitaVista>(`agenda/citas/${id}`, cambio);
  }

  /** La atención terminó: en el calendario la cita pasa de «En atención» a «Atendida». */
  cerrarAtencion(id: string): Observable<{ citaId: string; atencionCerradaEn: string }> {
    return this.api.post<{ citaId: string; atencionCerradaEn: string }>(`agenda/citas/${id}/cerrar-atencion`);
  }

  /** Reglas de bloqueo sin expandir, de un profesional o de todos los que se pueden ver. */
  bloqueos(profesionalId?: string | null): Observable<Lista<BloqueoProfesional>> {
    return this.api.get<Lista<BloqueoProfesional>>('agenda/bloqueos', { profesionalId: profesionalId ?? undefined });
  }

  /** Con el permiso `routing:leer` (el servidor lo exige). */
  crearBloqueo(bloqueo: NuevoBloqueo): Observable<BloqueoProfesional> {
    return this.api.post<BloqueoProfesional>('agenda/bloqueos', bloqueo);
  }

  eliminarBloqueo(id: string): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`agenda/bloqueos/${id}`);
  }

  /** Antes de guardar un bloqueo: las citas que caen en él y quién las puede atender a esa hora. No guarda nada. */
  citasAfectadas(bloqueo: NuevoBloqueo): Observable<CitasAfectadasBloqueo> {
    return this.api.post<CitasAfectadasBloqueo>('agenda/bloqueos/citas-afectadas', bloqueo);
  }

  /** Qué hacer con una cita que cae en un bloqueo: pasarla, moverla o dejarla marcada (y, si se pide, avisar al cliente). */
  decidirCitaEnBloqueo(citaId: string, decision: DecisionCitaEnBloqueo): Observable<ResultadoCitaEnBloqueo> {
    return this.api.post<ResultadoCitaEnBloqueo>(`agenda/bloqueos/citas/${citaId}`, decision);
  }
}
