import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  CampanaVista,
  EstadoAgenteVista,
  IntegracionVista,
  Lista,
  ProgramarCampanaEntrada,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from './api.service';

/** Alcance del corte del agente. */
export type AlcanceCorte = 'cuenta' | 'canal' | 'plataforma';

/**
 * lo que responde el servidor al pulsar «Enviar campaña» (`casos-campanas.ts`, `InicioEnvioCampana`): la campaña
 * queda en marcha y sale sola, en segundo plano. Antes, cada «Enviar lote» mandaba un lote dentro de la petición.
 */
export interface InicioEnvioCampana {
  pendientes: number;
  porMinuto: number | null;
  topeDiario: number;
  /** Por qué no empieza ya (fuera del horario permitido), o `null`. */
  espera: string | null;
}

/**
 * Supervisión (P8) y remarketing (P5).
 *
 * Cortar el agente exige el código del segundo factor **en el momento**: no
 * basta con que la sesión se abriera con MFA hace horas.
 */
@Injectable({ providedIn: 'root' })
export class SupervisionService {
  private api = inject(ApiService);

  integraciones(): Observable<Lista<IntegracionVista>> {
    return this.api.get<Lista<IntegracionVista>>('ejecutivo/integraciones');
  }

  estadoAgente(): Observable<EstadoAgenteVista> {
    return this.api.get<EstadoAgenteVista>('agente/estado');
  }

  cortar(datos: {
    alcance: AlcanceCorte;
    canal?: string | null;
    motivo: string;
    esSimulacro: boolean;
    codigo: string;
  }): Observable<{ duracionMs: number; dentroDelObjetivo: boolean; trabajosDescartados: number }> {
    return this.api.post<{
      duracionMs: number;
      dentroDelObjetivo: boolean;
      trabajosDescartados: number;
    }>('agente/cortar', { ...datos, confirmo: true });
  }

  reanudar(corteId: string, motivo: string, codigo: string): Observable<{ reanudado: true }> {
    return this.api.post<{ reanudado: true }>(`agente/cortes/${corteId}/reanudar`, {
      motivo,
      codigo,
    });
  }

  campanas(estado?: string): Observable<Lista<CampanaVista>> {
    return this.api.get<Lista<CampanaVista>>('campanas', { estado });
  }

  crearCampana(datos: {
    nombre: string;
    segmento: string;
    mensaje: string;
  }): Observable<CampanaVista> {
    return this.api.post<CampanaVista>('campanas', datos);
  }

  /** la lista, con las archivadas si se piden. */
  campanasArchivadas(): Observable<Lista<CampanaVista>> {
    return this.api.get<Lista<CampanaVista>>('campanas', { archivadas: '1' });
  }

  /** editar un borrador. */
  editarCampana(id: string, datos: Record<string, unknown>): Observable<CampanaVista> {
    return this.api.patch<CampanaVista>(`campanas/${encodeURIComponent(id)}`, datos);
  }

  /** copia en borrador. */
  duplicarCampana(id: string): Observable<CampanaVista> {
    return this.api.post<CampanaVista>(`campanas/${encodeURIComponent(id)}/duplicar`, {});
  }

  /** ocultar de la lista (o volver a mostrar). */
  archivarCampana(id: string, archivar: boolean): Observable<CampanaVista> {
    return this.api.post<CampanaVista>(`campanas/${encodeURIComponent(id)}/archivar`, { archivar });
  }

  /** borrar; con envíos o aprobada hay que confirmar. */
  eliminarCampana(id: string, confirmar: boolean): Observable<{ eliminado: true }> {
    return this.api.delete<{ eliminado: true }>(`campanas/${encodeURIComponent(id)}${confirmar ? '?confirmar=1' : ''}`);
  }

  /** Calcula el alcance antes de aprobar: aprobar a ciegas no es aprobar. */
  prepararCampana(id: string): Observable<{
    destinatarios: number;
    excluidosPorControl: number;
    /** Todos los excluidos, por cualquier motivo. */
    excluidos: number;
    estado: string;
  }> {
    return this.api.post<{ destinatarios: number; excluidosPorControl: number; excluidos: number; estado: string }>(
      `campanas/${id}/preparar`,
      {},
    );
  }

  /**
   * Quien la escribió no puede aprobarla.: si el texto tiene avisos de
   * contenido, `avisoRevisado` es la casilla «Lo revisé, apruebo el texto así».
   */
  aprobarCampana(id: string, aprobar: boolean, motivo?: string, avisoRevisado = false): Observable<CampanaVista> {
    return this.api.post<CampanaVista>(`campanas/${id}/aprobar`, avisoRevisado ? { aprobar, motivo, avisoRevisado } : { aprobar, motivo });
  }

  /** pone en marcha el envío completo; sale solo, al ritmo y con el tope diario configurados. */
  iniciarEnvioCampana(id: string): Observable<InicioEnvioCampana> {
    return this.api.post<InicioEnvioCampana>(`campanas/${encodeURIComponent(id)}/iniciar-envio`, {});
  }

  /** Programa el envío (o cambia la fecha): día `AAAA-MM-DD` y hora `HH:MM`, en hora local. */
  programarCampana(id: string, datos: ProgramarCampanaEntrada): Observable<CampanaVista> {
    return this.api.post<CampanaVista>(`campanas/${encodeURIComponent(id)}/programar`, datos);
  }

  /** Cancela la programación antes de su hora. */
  cancelarProgramacionCampana(id: string): Observable<CampanaVista> {
    return this.api.post<CampanaVista>(`campanas/${encodeURIComponent(id)}/cancelar-programacion`, {});
  }
}
