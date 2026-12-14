import { ETIQUETAS_AGENDA_IA, type PasoAgenda } from '../../comun/contratos';
import type { EtapaEmbudoScoring } from '../scoring/motor-scoring';
import {
  type ConversacionDerivada,
  etapaDe,
  masAvanzada,
  respondeDe,
  tratamientoDe,
} from './conversaciones-derivadas';

/**
 * Puente entre lo que deriva el sincronizador de Chatwoot (frente A) y lo que
 * necesitan el scoring y la asignación (frente, P).
 *
 * Son funciones puras: reciben las conversaciones ya derivadas y lo que hace
 * falta del catálogo, y no tocan la base ni la red. Así se pueden probar
 * igual que `conversaciones-derivadas.ts`.
 */

/** Intenciones del clasificador que cuentan como «pidió agendar o precio». */
const INTENCIONES_AGENDAR_O_PRECIO = [
  'quiere_agendar',
  'disponibilidad',
  'elige_horario',
  'envia_datos',
  'precio_servicio',
  'precio_asesoria',
  'como_pagar',
  'que_incluye_asesoria',
];

/**
 * EVAL-ANDRES, cambio 6: lo que el agente de IA ya marcó en
 * la conversación también cuenta como «pidió agendar o precio», aunque el
 * clasificador de texto no lo haya visto (en la #866 el cliente dijo
 * «Valorarme», «si» y «mañana»: el agente puso `agendar-asesoria` y
 * `paso_agenda`, y el criterio aportaba 0).
 *
 * - Etiquetas: las que el agente pone por los motivos de agendar y de precio
 *   (`etiquetaDeMotivo` en `agente-ia/src/turnos/decidir.ts`).
 * - `paso_agenda`: desde `dia_hora` (ya dio día y hora) en adelante. `interes`
 *   no cuenta: también lo publica cuando solo pregunta por un tratamiento
 *   (`PASOS_AGENDA` en `contratos/src/pipeline-asesoras.ts`).
 */
// también `ia-agendando` (la IA está agendando) y `agenda-asesora` (sigue una asesora).
const ETIQUETAS_AGENDAR_O_PRECIO: readonly string[] = [ETIQUETAS_AGENDA_IA.agendada, ETIQUETAS_AGENDA_IA.agendando, ETIQUETAS_AGENDA_IA.asesora, 'precio'];
const PASOS_AGENDA_QUE_CUENTAN: readonly PasoAgenda[] = ['dia_hora', 'datos', 'pago', 'cita'];

/** ¿Esta conversación muestra que el cliente pidió agendar o el precio? Por el clasificador o por lo que marcó el agente. */
export function pidioAgendarOPrecioEn(
  c: Pick<ConversacionDerivada, 'intenciones' | 'etiquetas'> & { pasoAgenda?: PasoAgenda | null },
): boolean {
  if (c.intenciones.some(i => INTENCIONES_AGENDAR_O_PRECIO.includes(i))) return true;
  if (c.etiquetas.some(e => ETIQUETAS_AGENDAR_O_PRECIO.includes(e.trim().toLowerCase()))) return true;
  return !!c.pasoAgenda && PASOS_AGENDA_QUE_CUENTAN.includes(c.pasoAgenda);
}

/** Lo que el scoring necesita de las conversaciones de WhatsApp de un lead. */
export interface SenalesWhatsappLead {
  /** El tratamiento que más nombró (del clasificador), para mapear a un servicio del catálogo. */
  tratamientoId: string | null;
  etapa: EtapaEmbudoScoring;
  mensajesCliente: number;
  /** ms epoch de la última actividad entre todas sus conversaciones (siempre hay al menos una). */
  ultimaActividad: number;
  pidioAgendarOPrecio: boolean;
  tomadaPorAsesora: boolean;
  /** Señales de temperatura: ver `scoring/temperatura-senales.ts`. */
  pidioCita: boolean;
  pagoOAbono: boolean;
  datosParciales: boolean;
  intencionTibia: boolean;
  /** ms epoch del último mensaje del cliente y de la última respuesta del negocio (`null` si no hay). */
  ultimoMensajeCliente: number | null;
  ultimaRespuestaNegocio: number | null;
}

/** Pasos de la agenda que muestran que ya pidió cita (los mismos de `PASOS_AGENDA_QUE_CUENTAN`). */
const ETAPAS_DE_CITA: readonly EtapaEmbudoScoring[] = ['agendar', 'pago', 'cita'];
/** Pagar o abonar: lo que pregunta quien ya piensa en pagar. */
const INTENCIONES_PAGO_O_ABONO = ['como_pagar', 'envia_comprobante', 'pendientes_cotizacion', 'formas_pago', 'que_incluye_asesoria'];
/** Dar el nombre sin más: datos que todavía no alcanzan para agendar. */
const INTENCIONES_DATOS_PARCIALES = ['da_nombre'];
/**
 * Preguntas de quien se está decidiendo (no de quien solo mira): fechas o tiempos, dudas serias, cuidados, cuánto dura.
 * El precio suelto NO está aquí: preguntar solo el precio una vez es curiosidad.
 */
const INTENCIONES_TIBIAS = [
  'objecion_tiempo_viaje', 'objecion_pensarlo', 'objecion_precio', 'promocion_descuento', 'duracion_resultados', 'dolor_seguridad',
  'cuidados_recuperacion', 'quien_atiende', 'mismo_dia_servicio', 'productos_tecnica', 'fuera_de_bogota_virtual', 'pide_llamada',
];

/** Deriva las señales de WhatsApp de un lead a partir de sus conversaciones
 * (ya cruzadas por teléfono: `identidadHash` = `leads.telefono_hash`; a diferencia de
 * `CasosConversaciones`, el scoring NO cruza por `ficha_crm` ni usa la señal del CRM en la etapa).
 * `null` si no tiene ninguna: así el que llama distingue «sin conversación»
 * (los criterios de WhatsApp NO APLICAN, ver `NO_APLICA` en
 * `motor-scoring.ts`) de «conversación sin nada todavía» (aplican y valen 0),
 * y un lead sin WhatsApp queda exactamente como antes de esta integración.
 */
export function senalesWhatsappDeLead(conversaciones: readonly ConversacionDerivada[]): SenalesWhatsappLead | null {
  if (conversaciones.length === 0) return null;

  let etapa: EtapaEmbudoScoring = 'saludo';
  let mensajesCliente = 0;
  let ultimaActividad = -Infinity;
  let pidioAgendarOPrecio = false;
  let tomadaPorAsesora = false;
  let pidioCita = false;
  let pagoOAbono = false;
  let datosParciales = false;
  let intencionTibia = false;
  let ultimoMensajeCliente: number | null = null;
  let ultimaRespuestaNegocio: number | null = null;
  const tratamientos: Record<string, { veces: number; ultima: number }> = {};

  for (const c of conversaciones) {
    etapa = masAvanzada(etapa, etapaDe(c));
    mensajesCliente += c.mensajesCliente;
    ultimaActividad = Math.max(ultimaActividad, c.ultimaActividad);
    if (pidioAgendarOPrecioEn(c)) pidioAgendarOPrecio = true;
    if (ETAPAS_DE_CITA.includes(etapaDe(c)) || (!!c.pasoAgenda && PASOS_AGENDA_QUE_CUENTAN.includes(c.pasoAgenda))) pidioCita = true;
    if (c.intenciones.some(i => INTENCIONES_PAGO_O_ABONO.includes(i))) pagoOAbono = true;
    if (c.intenciones.some(i => INTENCIONES_DATOS_PARCIALES.includes(i))) datosParciales = true;
    if (c.intenciones.some(i => INTENCIONES_TIBIAS.includes(i))) intencionTibia = true;
    if (c.ultimoEntrante !== null) ultimoMensajeCliente = Math.max(ultimoMensajeCliente ?? 0, c.ultimoEntrante);
    if (c.ultimoNegocio !== null) ultimaRespuestaNegocio = Math.max(ultimaRespuestaNegocio ?? 0, c.ultimoNegocio);
    const responde = respondeDe(c);
    if (responde === 'asesora' || responde === 'ambos') tomadaPorAsesora = true;
    for (const [t, v] of Object.entries(c.tratamientos)) {
      const previo = tratamientos[t] ?? { veces: 0, ultima: 0 };
      tratamientos[t] = { veces: previo.veces + v.veces, ultima: Math.max(previo.ultima, v.ultima) };
    }
  }

  return {
    tratamientoId: tratamientoDe(tratamientos),
    etapa,
    mensajesCliente,
    ultimaActividad,
    pidioAgendarOPrecio,
    tomadaPorAsesora,
    pidioCita,
    pagoOAbono,
    datosParciales,
    intencionTibia,
    ultimoMensajeCliente,
    ultimaRespuestaNegocio,
  };
}

/**
 * El servicio del catálogo (de esta cuenta) que corresponde al id de servicio
 * que identificó el clasificador (`corte-de-cabello`), o `null` si no hay
 * servicio activo que lo cubra. Busca por el nombre del servicio (normalizado,
 * sin tildes, con guiones) y no por un id compartido: el catálogo lo
 * administra el negocio desde el panel.
 *
 * Si coincide más de un servicio, no se adivina cuál: se devuelve `null` y el
 * lead queda «sin servicio», visible en la cola de Asignación, en vez de
 * asignar el primero al azar.
 */
export function servicioDelTratamiento(
  tratamientoId: string | null,
  servicios: readonly { id: string; nombre: string }[],
): string | null {
  if (!tratamientoId) return null;
  const normalizar = (t: string) =>
    t
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  const coincidencias = servicios.filter(p => { const n = normalizar(p.nombre); return n === tratamientoId || n.startsWith(`${tratamientoId}-`); });
  return coincidencias.length === 1 ? coincidencias[0]!.id : null;
}
