import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { Colas } from '../../nucleo/colas';
import { interruptorDelPanelEncendido } from '../interruptores/estado';
import { ErrorNoEncontrado } from '../../nucleo/errores-http';
import { CasosFichaContacto, ErrorDatosFicha } from '../chatwoot-botones/ficha-contacto';
import { ETIQUETA_CITA_AGENDADA } from '../meta-capi/reglas-meta-capi';
import type { EfectosConfirmarAgendaIa } from './casos-agenda-ia';

/**
 * decisiones 4 y 5 del equipo: lo que hace el CRM cuando la IA confirma una reserva
 * (`CasosAgendaIa.confirmar`). Cada efecto tiene su interruptor en el `.env` del CRM, APAGADO por defecto (solo
 * «encendido» enciende), documentado en `ops/compose/prod/crm.env.example`:
 *
 * - `CRM_AGENDA_IA_CITA_AGENDADA`: pone `cita-agendada` en la conversación de Chatwoot con el token de administración
 *   (`AdministracionChatwoot.cambiarEtiquetas`, que no toca las demás etiquetas aunque otro etiquete a la vez). Es el
 * mismo camino que la acción `etiqueta_chatwoot` del pipeline en: Chatwoot emite `conversation_updated` con la
 *   etiqueta añadida, el receptor (`chatwoot-webhook/receptor-chatwoot.ts`) no mira quién la puso y, con
 *   `CRM_ACCIONES_ETIQUETA` encendido, la bandeja en `CRM_ACCIONES_ETIQUETA_BANDEJAS` y `CRM_META_CAPI` en `prueba` o
 *   `encendido`, encola el `Schedule` a Meta (`encolarCitaAgendada`, un `event_id` por conversación y día). Hace
 * falta porque un movimiento AUTOMÁTICO del pipeline a «Asesoría» no encola acciones: sin esto, la cita
 *   que confirma la IA no enviaría el hash. Si Chatwoot falla, se reintenta en la cola (`agenda-ia:cita-agendada`).
 * - `CRM_AGENDA_IA_LLENAR_FICHA`: encola `agenda-ia:llenar-ficha`, que corre «Llenar con IA» sin sesión
 *   (`CasosFichaContacto.llenarDesdeAgendaIa`: mismas puertas, incluido `CRM_FICHA_LLENAR_IA`; auditoría con
 *   `origen: 'agenda_ia'`; después `datos-minimos`). Llama al modelo (hasta 25 s): por eso va en la cola y no en la
 *   respuesta al agente.
 *
 * Recuperación: los trabajos van a la cola `integrations` con los reintentos de `Colas` (5 intentos, espera
 * exponencial desde 5 s) y una llave por reserva (`jobId`): una confirmación encola cada efecto una vez. Una regla
 * (IA en pausa, nada que llenar, sin persona, apagado) no se reintenta: se registra y se da por hecha.
 * Idempotencia: poner una etiqueta que ya está no cambia nada (ni dispara otro webhook); «Llenar con IA» solo llena lo
 * vacío. Nada de esto escribe datos del cliente en el registro: ids y motivos.
 */
export const INTERRUPTOR_CITA_AGENDADA_AGENDA_IA = 'CRM_AGENDA_IA_CITA_AGENDADA';
export const INTERRUPTOR_LLENAR_FICHA_AGENDA_IA = 'CRM_AGENDA_IA_LLENAR_FICHA';

/** Trabajo que llena los datos de la persona tras confirmar (cola `integrations`). */
export const TRABAJO_LLENAR_FICHA_AGENDA_IA = 'agenda-ia:llenar-ficha';
/** Reintento de `cita-agendada` cuando Chatwoot no respondió al confirmar (cola `integrations`). */
export const TRABAJO_CITA_AGENDADA_AGENDA_IA = 'agenda-ia:cita-agendada';

/** Los dos interruptores: los decide el negocio en Agenda › Lo que agenda la IA (195); las variables frenan. */
export function interruptoresEfectosAgendaIa(entorno: NodeJS.ProcessEnv = process.env): { citaAgendada: boolean; llenarFicha: boolean } {
  return {
    citaAgendada: interruptorDelPanelEncendido('agenda_ia_cita_agendada', entorno),
    llenarFicha: interruptorDelPanelEncendido('agenda_ia_llenar_ficha', entorno),
  };
}

/**
 * La llave del trabajo en BullMQ (`jobId`): una por reserva y efecto. BullMQ no admite «:» en un id propio, así que
 * va con guiones.
 */
export function llaveTrabajoAgendaIa(trabajo: string, reservaId: string): string {
  return `${trabajo.replace(/:/g, '-')}-${reservaId}`;
}

export type ResultadoCitaAgendada = 'apagado' | 'puesta' | 'reintento' | 'fallida';
export type ResultadoLlenarFicha = 'apagado' | 'encolada' | 'no_encolada';

export interface ResultadoEfectosAgendaIa {
  citaAgendada: ResultadoCitaAgendada;
  llenarFicha: ResultadoLlenarFicha;
}

export interface ResultadoTrabajoAgendaIa {
  estado: 'hecho' | 'omitido';
  motivo?: string;
  llenados?: number;
  paraRevisar?: number;
}

const ES_CONVERSACION = /^[0-9]{1,20}$/;
const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function datosDelTrabajo(datos: Record<string, unknown>): { conversacionId: number; reservaId: string } | null {
  const conversacion = String(datos['conversacionId'] ?? '');
  const reservaId = String(datos['reservaId'] ?? '');
  if (!ES_CONVERSACION.test(conversacion) || !ES_UUID.test(reservaId)) return null;
  return { conversacionId: Number(conversacion), reservaId };
}

@Injectable()
export class EfectosConfirmacionAgendaIa implements EfectosConfirmarAgendaIa, OnModuleInit {
  private readonly log = new Logger('AgendaIaEfectos');
  /** El entorno de donde salen los interruptores. Solo las pruebas lo cambian. */
  entorno: NodeJS.ProcessEnv = process.env;

  constructor(
    // Todas opcionales: un módulo de prueba sin Chatwoot, sin colas o sin la ficha monta la agenda igual; AppModule las trae.
    @Optional() @Inject(AdministracionChatwoot) private readonly chatwoot?: Pick<AdministracionChatwoot, 'configurada' | 'cambiarEtiquetas'> | null,
    @Optional() @Inject(Colas) private readonly colas?: Pick<Colas, 'registrar' | 'encolar'> | null,
    @Optional() @Inject(CasosFichaContacto) private readonly ficha?: Pick<CasosFichaContacto, 'llenarDesdeAgendaIa'> | null,
  ) {}

  /** Registra los dos trabajos (los consume el worker). Devuelve si quedaron registrados. */
  onModuleInit(): boolean {
    if (!this.colas) return false;
    this.colas.registrar(TRABAJO_LLENAR_FICHA_AGENDA_IA, datos => this.trabajoLlenarFicha(datos));
    this.colas.registrar(TRABAJO_CITA_AGENDADA_AGENDA_IA, datos => this.trabajoCitaAgendada(datos));
    return true;
  }

  interruptores(): { citaAgendada: boolean; llenarFicha: boolean } {
    return interruptoresEfectosAgendaIa(this.entorno);
  }

  /** Tras una confirmación nueva (nunca en una repetida). Nunca lanza. */
  async alConfirmar(datos: { cuentaId: string; reservaId: string; conversacionId: string }): Promise<ResultadoEfectosAgendaIa> {
    const { citaAgendada, llenarFicha } = this.interruptores();
    const resultado: ResultadoEfectosAgendaIa = { citaAgendada: 'apagado', llenarFicha: 'apagado' };
    const trabajo = { conversacionId: datos.conversacionId, reservaId: datos.reservaId };
    if (citaAgendada) {
      try {
        await this.ponerCitaAgendada(Number(datos.conversacionId));
        resultado.citaAgendada = 'puesta';
      } catch (error) {
        const encolado = await this.encolar(TRABAJO_CITA_AGENDADA_AGENDA_IA, trabajo);
        resultado.citaAgendada = encolado ? 'reintento' : 'fallida';
        this.log.warn(
          `Reserva ${datos.reservaId}: no se pudo poner ${ETIQUETA_CITA_AGENDADA} en la conversación ${datos.conversacionId} (${(error as Error).message.slice(0, 120)}); ${encolado ? 'se reintenta en la cola' : 'sin cola: no se reintenta'}.`,
        );
      }
    }
    if (llenarFicha) {
      resultado.llenarFicha = (await this.encolar(TRABAJO_LLENAR_FICHA_AGENDA_IA, trabajo)) ? 'encolada' : 'no_encolada';
      if (resultado.llenarFicha === 'no_encolada') this.log.warn(`Reserva ${datos.reservaId}: sin cola, no se encoló ${TRABAJO_LLENAR_FICHA_AGENDA_IA}.`);
    }
    this.log.log(`Reserva ${datos.reservaId} confirmada por la IA (conversación ${datos.conversacionId}): ${ETIQUETA_CITA_AGENDADA}=${resultado.citaAgendada} ficha=${resultado.llenarFicha}`);
    return resultado;
  }

  /** El trabajo de reintento de `cita-agendada`. Lanza si Chatwoot sigue fallando (la cola reintenta, hasta 5). */
  async trabajoCitaAgendada(datos: Record<string, unknown>): Promise<ResultadoTrabajoAgendaIa> {
    const leidos = datosDelTrabajo(datos);
    if (!leidos) return { estado: 'omitido', motivo: 'Trabajo sin conversación o reserva válidas.' };
    if (!this.interruptores().citaAgendada) return { estado: 'omitido', motivo: `${INTERRUPTOR_CITA_AGENDADA_AGENDA_IA} apagado.` };
    await this.ponerCitaAgendada(leidos.conversacionId);
    return { estado: 'hecho' };
  }

  /**
   * El trabajo `agenda-ia:llenar-ficha`. Una regla de la ficha (`ErrorDatosFicha`: pausa, nada que llenar, sin
   * persona…) o «apagado» (`ErrorNoEncontrado`) es un resultado, no un fallo: se registra y no se reintenta. Lo demás
   * (el agente o Chatwoot no responden) lanza y la cola reintenta.
   */
  async trabajoLlenarFicha(datos: Record<string, unknown>): Promise<ResultadoTrabajoAgendaIa> {
    const leidos = datosDelTrabajo(datos);
    if (!leidos) return { estado: 'omitido', motivo: 'Trabajo sin conversación o reserva válidas.' };
    if (!this.interruptores().llenarFicha) return { estado: 'omitido', motivo: `${INTERRUPTOR_LLENAR_FICHA_AGENDA_IA} apagado.` };
    if (!this.ficha) return { estado: 'omitido', motivo: 'La ficha de Chatwoot no está registrada en este proceso.' };
    try {
      const r = await this.ficha.llenarDesdeAgendaIa(leidos.conversacionId, leidos.reservaId);
      return { estado: 'hecho', llenados: r.llenados.length, paraRevisar: r.para_revisar.length };
    } catch (error) {
      if (error instanceof ErrorDatosFicha || error instanceof ErrorNoEncontrado) {
        const motivo = (error as Error).message.slice(0, 200);
        this.log.log(`Reserva ${leidos.reservaId}: ${TRABAJO_LLENAR_FICHA_AGENDA_IA} no llenó la ficha de la conversación ${leidos.conversacionId}: ${motivo}`);
        return { estado: 'omitido', motivo };
      }
      throw error;
    }
  }

  private async ponerCitaAgendada(conversacionId: number): Promise<void> {
    if (!this.chatwoot?.configurada()) throw new Error('Chatwoot no está conectado al CRM.');
    await this.chatwoot.cambiarEtiquetas(conversacionId, [], [ETIQUETA_CITA_AGENDADA]);
  }

  private async encolar(trabajo: string, datos: { conversacionId: string; reservaId: string }): Promise<boolean> {
    if (!this.colas) return false;
    try {
      const id = await this.colas.encolar('integrations', trabajo, datos, { idempotencia: llaveTrabajoAgendaIa(trabajo, datos.reservaId) });
      return id !== null;
    } catch (error) {
      this.log.warn(`No se pudo encolar ${trabajo} de la reserva ${datos.reservaId}: ${(error as Error).message.slice(0, 120)}`);
      return false;
    }
  }
}
