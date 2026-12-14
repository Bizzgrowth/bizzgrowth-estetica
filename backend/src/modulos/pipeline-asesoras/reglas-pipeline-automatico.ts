import { instanteEnZona } from '../../nucleo/zona';
import { ETIQUETAS_AGENDA_IA, type PasoAgenda } from '../../comun/contratos';
import { diaBogota, type ConversacionDerivada } from '../crm/conversaciones-derivadas';

/**
 * Las reglas del pipeline automático (frente PIPELINE-AUTO; decisiones del
 * responsable). Funciones puras: sin base, sin red, sin reloj
 * (la hora entra como argumento). El motor que las aplica es
 * `pipeline-automatico.ts`.
 *
 * Decisiones del equipo (no se tocan sin otra decisión):
 *  1. «Todas las conversaciones activas»: toda conversación no resuelta de
 *     `CHATWOOT_BANDEJAS_CRM` con un lead sin convertir entra al pipeline.
 *  2. «Solo si avanza claro»: lo que movió una persona no se toca, salvo una
 *     cita o una reserva de la IA confirmada (→ Asesoría) o una cita
 *     asistida o un pago validado (→ Logrado con éxito). Nunca se saca a nadie
 *     de ASesoría PROMO, asesorías més ni Ventas Perdidos.
 *  3. El paso de la agenda lo publica el agente (`paso_agenda`).
 *
 * Opciones por defecto del análisis, aplicadas y POR CONFIRMAR con el
 * responsable (cada una lleva «por confirmar» donde se aplica):
 *  - Ventas Perdidos solo con una baja vigente.
 *  - Seguimiento llamada, ASesoría PROMO y asesorías més, solo a mano.
 *  - Pendiente seguimiento diario: entra si el último mensaje público es de la
 *    negocio, el cliente lleva 24 h o más sin escribir y la conversación no
 *    está resuelta; se evalúa una vez al día a las 07:00 del negocio; sale
 *    cuando el cliente vuelve a escribir.
 *  - Conversación resuelta: la tarjeta se congela. Pero quien NO tiene tarjeta
 *    entra en la primera etapa (General), aunque esté resuelta: decisión 1 del
 * responsable, «Toda conversación entra a la primera etapa»
 * (nadie queda «Sin pipeline» en la ficha). [ (b): resuelta
 *    sin tarjeta → General, sin mirar sus señales; opción por defecto que
 * modifica la de («la conversación resuelta congela la tarjeta»: ni
 *    entraba ni se movía). Decide el equipo.]
 *  - El embudo: Asesoría, enviar a Asesoría perdida y Logrado por citas y
 *    reservas; pago sin confirmar por `paso_agenda=pago`, la intención
 *    `envia_comprobante` o un pago por validar; pendiente datos por
 *    `paso_agenda` en `dia_hora` o `datos`; potencial por `paso_agenda=interes`,
 *    las etiquetas `agendar-asesoria`, `ia-agendando` o `agenda-asesora`
 * o las intenciones `quiere_agendar` o `disponibilidad`; `consulta-negocio` no deja pasar de potencial (salvo
 *    pago sin confirmar); General, lo demás.
 *
 * Correcciones de la auditoría independiente («apto con
 * correcciones»): (el tope de `consulta-negocio` no baja «pago sin
 * confirmar») (la baja, después de los avances claros) (salir del
 * seguimiento cuenta un día antes de la entrada).
 *
 * Las reglas van por id de etapa (`pipeline_etapa_auto`, migración 057), no por
 * nombre: las etapas se renombran.
 */

/** Los códigos de `pipeline_etapa_auto.regla` (la CHECK de la 057 lleva la misma lista). */
export const REGLAS_ETAPA = [
  'general',
  'seguimiento_diario',
  'potencial',
  'pendiente_datos',
  'pago_sin_confirmar',
  'asesoria',
  'asesoria_perdida',
  'logrado',
  'ventas_perdidos',
  'manual',
  'manual_sin_salida',
] as const;
export type ReglaEtapa = (typeof REGLAS_ETAPA)[number];

/** Las reglas a las que el motor puede llevar a alguien. `manual` y `manual_sin_salida`, nunca. */
export type ReglaDestino = Exclude<ReglaEtapa, 'manual' | 'manual_sin_salida'>;

export function esReglaEtapa(valor: unknown): valor is ReglaEtapa {
  return typeof valor === 'string' && (REGLAS_ETAPA as readonly string[]).includes(valor);
}

/** De estas etapas el motor nunca saca a nadie, lo haya puesto quien lo haya puesto (decisión 2). */
export const SIN_SALIDA: ReadonlySet<ReglaEtapa> = new Set<ReglaEtapa>(['manual_sin_salida', 'ventas_perdidos']);

/** Las que solo activan hechos del CRM (baja, citas, reservas, pagos): sacan a alguien del seguimiento diario. */
const DEL_CRM: ReadonlySet<ReglaDestino> = new Set<ReglaDestino>(['ventas_perdidos', 'logrado', 'asesoria', 'asesoria_perdida']);

/** El avance claro que sí mueve lo que movió una persona (decisión 2). */
const AVANCE_CLARO: ReadonlySet<ReglaDestino> = new Set<ReglaDestino>(['asesoria', 'logrado']);

/**
 * POR CONFIRMAR: `consulta-negocio` no deja pasar de potencial lo que sale de la conversación, salvo «pago sin
 * confirmar» (auditoría PIPELINE-AUTO,: un pago no se baja de etapa por una consulta especializada).
 */
export const ETIQUETAS_TOPE_POTENCIAL: readonly string[] = ['consulta-negocio'];
/**
 * las etiquetas de la agenda que dejan a la persona en potencial (si nada más la lleva más lejos).
 * La reserva confirmada por la IA la lleva a Asesoría por `SenalesCrm.reservaIa`, como la confirmada por una persona.
 */
export const ETIQUETAS_AGENDAR: readonly string[] = [ETIQUETAS_AGENDA_IA.agendada, ETIQUETAS_AGENDA_IA.agendando, ETIQUETAS_AGENDA_IA.asesora];
/**
 * la etiqueta con la que una asesora marca en Chatwoot que la persona ya quedó con su cita (la del
 * aviso a Meta, `meta-capi/reglas-meta-capi.ts`). Es un hecho, como una reserva confirmada: lleva a la
 * etapa «Asesoría» (la de la regla `asesoria`). Antes no movía la tarjeta (84 veces en 30 días en producción, medido
 * ningún movimiento automático a Asesoría en ese tiempo).
 */
export const ETIQUETA_CITA_AGENDADA = 'cita-agendada';
const INTENCIONES_POTENCIAL: readonly string[] = ['quiere_agendar', 'disponibilidad'];
const INTENCION_COMPROBANTE = 'envia_comprobante';

/** POR CONFIRMAR: desde qué etapas se entra al seguimiento diario (las de antes de la cita). */
const SEGUIMIENTO_DESDE: ReadonlySet<ReglaEtapa> = new Set<ReglaEtapa>(['general', 'potencial', 'pendiente_datos', 'pago_sin_confirmar']);

/** Orden del embudo de lo que sale de la conversación (para el tope de potencial). */
const ORDEN_CONVERSACION: Record<'general' | 'potencial' | 'pendiente_datos' | 'pago_sin_confirmar', number> = {
  general: 0,
  potencial: 1,
  pendiente_datos: 2,
  pago_sin_confirmar: 3,
};

export const DIA_MS = 86_400_000;

/** Lo que el motor lee de la conversación (la foto del sincronizador). Sin texto del cliente. */
export interface SenalesConversacion {
  /** `open`, `pending`, `snoozed` o `resolved` (Chatwoot). */
  estado: string;
  etiquetas: readonly string[];
  /** Las del clasificador sobre los mensajes del cliente (acumuladas en la conversación). */
  intenciones: readonly string[];
  pasoAgenda: PasoAgenda | null;
  /** ms epoch. */
  creadaEn: number;
  ultimoEntrante: number | null;
  ultimoNegocio: number | null;
}

/** Las señales de una conversación de la foto del sincronizador (sin texto). Tolera una foto anterior a estos campos. */
export function senalesDe(c: ConversacionDerivada): SenalesConversacion {
  return {
    estado: c.estado,
    etiquetas: c.etiquetas ?? [],
    intenciones: c.intenciones ?? [],
    pasoAgenda: c.pasoAgenda ?? null,
    creadaEn: c.creadaEn,
    ultimoEntrante: c.ultimoEntrante ?? null,
    ultimoNegocio: c.ultimoNegocio ?? null,
  };
}

/**
 * Lo que el motor lee del CRM de la persona. `cita` y `reservaIa`: el estado
 * de la más reciente. Hoy un lead sin convertir no puede tener citas ni pagos
 * (`citas.cliente_id` y `pagos.cliente_id` son NOT NULL y un lead que se
 * convierte sale del pipeline), así que el motor los pasa vacíos; las reglas
 * ya los saben leer.
 */
export interface SenalesCrm {
  bajaVigente: boolean;
  reservaIa: 'apartada' | 'confirmada' | 'rechazada' | 'liberada' | 'escalada' | null;
  cita: 'propuesta' | 'confirmada_local' | 'asistio' | 'no_asistio' | 'cancelada' | 'liberada' | null;
  citaAsistida: boolean;
  pagoValidado: boolean;
  pagoPorValidar: boolean;
}

export const SIN_SENALES_CRM: SenalesCrm = { bajaVigente: false, reservaIa: null, cita: null, citaAsistida: false, pagoValidado: false, pagoPorValidar: false };

/** A dónde iría la persona y por qué (`motivo`: un código corto, va al historial como `regla.motivo`). */
export interface Objetivo {
  regla: ReglaDestino;
  motivo: string;
}

/** Lo que dice la conversación, sin el tope de las etiquetas. */
function deLaConversacion(c: SenalesConversacion): Objetivo & { regla: keyof typeof ORDEN_CONVERSACION } {
  if (c.pasoAgenda === 'pago') return { regla: 'pago_sin_confirmar', motivo: 'paso_pago' };
  if (c.intenciones.includes(INTENCION_COMPROBANTE)) return { regla: 'pago_sin_confirmar', motivo: 'comprobante' };
  // POR CONFIRMAR: `cita` sin una cita o reserva confirmada en el CRM sigue pendiente de datos (la asesora confirma).
  if (c.pasoAgenda === 'dia_hora' || c.pasoAgenda === 'datos' || c.pasoAgenda === 'cita') return { regla: 'pendiente_datos', motivo: `paso_${c.pasoAgenda}` };
  if (c.pasoAgenda === 'interes') return { regla: 'potencial', motivo: 'paso_interes' };
  if (c.etiquetas.some(e => ETIQUETAS_AGENDAR.includes(e))) return { regla: 'potencial', motivo: 'etiqueta_agendar' };
  if (c.intenciones.some(i => INTENCIONES_POTENCIAL.includes(i))) return { regla: 'potencial', motivo: 'intencion_agendar' };
  return { regla: 'general', motivo: 'sin_senal' };
}

/**
 * La etapa del embudo que corresponde hoy a la persona. Primero los hechos del
 * CRM (baja, cita asistida o pago validado, cita o reserva confirmada, cita o
 * reserva perdida, pago por validar); después lo que dice la conversación, con
 * el tope de potencial de `consulta-negocio`.
 */
export function objetivoDe(c: SenalesConversacion, crm: SenalesCrm): Objetivo {
  // Auditoría PIPELINE-AUTO: los avances claros van antes que la baja (quien se dio de baja de las campañas y
  // asistió, pagó o tiene la cita confirmada no es una venta perdida).
  if (crm.citaAsistida) return { regla: 'logrado', motivo: 'cita_asistida' };
  if (crm.pagoValidado) return { regla: 'logrado', motivo: 'pago_validado' };
  if (crm.cita === 'confirmada_local') return { regla: 'asesoria', motivo: 'cita_confirmada' };
  if (crm.reservaIa === 'confirmada') return { regla: 'asesoria', motivo: 'reserva_confirmada' };
  // POR CONFIRMAR: Ventas Perdidos solo con una baja vigente.
  if (crm.bajaVigente) return { regla: 'ventas_perdidos', motivo: 'baja_vigente' };
  // POR CONFIRMAR: qué cuenta como asesoría perdida (no asistió, cancelada o liberada; la reserva de la IA liberada).
  if (crm.cita === 'no_asistio' || crm.cita === 'cancelada' || crm.cita === 'liberada') return { regla: 'asesoria_perdida', motivo: `cita_${crm.cita}` };
  if (crm.reservaIa === 'liberada') return { regla: 'asesoria_perdida', motivo: 'reserva_liberada' };
  // la etiqueta `cita-agendada` la pone una persona del equipo: cuenta como cita.
  if (c.etiquetas.includes(ETIQUETA_CITA_AGENDADA)) return { regla: 'asesoria', motivo: 'etiqueta_cita_agendada' };
  if (crm.pagoPorValidar) return { regla: 'pago_sin_confirmar', motivo: 'pago_por_validar' };
  const objetivo = deLaConversacion(c);
  const tope = c.etiquetas.some(e => ETIQUETAS_TOPE_POTENCIAL.includes(e));
  // el tope no baja «pago sin confirmar».
  if (tope && objetivo.regla !== 'pago_sin_confirmar' && ORDEN_CONVERSACION[objetivo.regla] > ORDEN_CONVERSACION.potencial) {
    return { regla: 'potencial', motivo: 'tope_etiqueta' };
  }
  return objetivo;
}

/** Dónde está hoy la persona en el pipeline automático. */
export interface PosicionVista {
  etapaId: string;
  /** La regla de esa etapa; una etapa sin fila en `pipeline_etapa_auto` cuenta como `manual`. */
  regla: ReglaEtapa;
  fijada: boolean;
  /** ms epoch. */
  movidoEn: number;
}

export type Decision =
  | { mover: true; etapaId: string; regla: ReglaDestino; motivo: string; tipo: 'entrada' | 'embudo' | 'avance_claro' | 'sale_seguimiento' }
  | { mover: false; razon: 'resuelta' | 'sin_etapa' | 'igual' | 'sin_salida' | 'fijada' | 'en_seguimiento' };

/**
 * Qué hacer con una persona en la vuelta de cada minuto. `destinos`: la etapa
 * de cada regla en el pipeline (por id).
 */
export function decidir(
  actual: PosicionVista | null,
  c: SenalesConversacion,
  crm: SenalesCrm,
  destinos: ReadonlyMap<ReglaDestino, string>,
): Decision {
  // POR CONFIRMAR: una conversación resuelta congela la tarjeta (no se mueve). Decisión 1: si no tiene
  // tarjeta, entra en la primera etapa (General), sin mirar sus señales: nadie queda sin pipeline.
  // [ (b): resuelta sin tarjeta → General; opción por defecto que modifica. Decide el equipo.]
  if (c.estado === 'resolved') {
    // una cita (reserva confirmada, cita confirmada o asistida, pago validado o la etiqueta `cita-agendada`) es un
    // avance claro aunque la conversación ya esté resuelta: quien agenda suele resolver enseguida, y sin moverla a
    // «Asesoría» no se disparaba «Marcar como cliente».
    if (actual) {
      const avance = objetivoDe(c, crm);
      const destino = destinos.get(avance.regla);
      const claro = AVANCE_CLARO.has(avance.regla) && !(avance.regla === 'asesoria' && actual.regla === 'logrado');
      if (claro && destino !== undefined && destino !== actual.etapaId && !SIN_SALIDA.has(actual.regla)) {
        return { mover: true, etapaId: destino, regla: avance.regla, motivo: avance.motivo, tipo: 'avance_claro' };
      }
      return { mover: false, razon: 'resuelta' };
    }
    const general = destinos.get('general');
    if (general === undefined) return { mover: false, razon: 'sin_etapa' };
    return { mover: true, etapaId: general, regla: 'general', motivo: 'resuelta_sin_etapa', tipo: 'entrada' };
  }
  const objetivo = objetivoDe(c, crm);
  const etapaId = destinos.get(objetivo.regla);
  if (etapaId === undefined) return { mover: false, razon: 'sin_etapa' };
  const mover = (tipo: 'entrada' | 'embudo' | 'avance_claro' | 'sale_seguimiento'): Decision => ({ mover: true, etapaId, regla: objetivo.regla, motivo: objetivo.motivo, tipo });
  if (!actual) return mover('entrada');
  if (actual.etapaId === etapaId) return { mover: false, razon: 'igual' };
  if (SIN_SALIDA.has(actual.regla)) return { mover: false, razon: 'sin_salida' };
  if (actual.fijada) {
    // Un avance claro, nunca hacia atrás: de Logrado no se vuelve a Asesoría.
    const avanza = AVANCE_CLARO.has(objetivo.regla) && !(objetivo.regla === 'asesoria' && actual.regla === 'logrado');
    return avanza ? mover('avance_claro') : { mover: false, razon: 'fijada' };
  }
  if (actual.regla === 'seguimiento_diario') {
    // Sale cuando el cliente vuelve a escribir, o si un hecho del CRM la lleva a otra etapa.
    // Auditoría PIPELINE-AUTO: cuenta lo que escribió desde un día antes de entrar (al entrar llevaba 24 h o más
    // callada, así que un mensaje de ese margen es posterior al corte que la metió).
    const volvio = c.ultimoEntrante !== null && c.ultimoEntrante > actual.movidoEn - DIA_MS;
    return volvio || DEL_CRM.has(objetivo.regla) ? mover('sale_seguimiento') : { mover: false, razon: 'en_seguimiento' };
  }
  return mover('embudo');
}

/**
 * POR CONFIRMAR: el corte del seguimiento diario, las 07:00 de la zona del negocio
 * del día de `ahora`, y ese día (AAAA-MM-DD).
 */
export function corteSeguimiento(ahora: number): { dia: string; corte: number } {
  const dia = diaBogota(ahora);
  return { dia, corte: instanteEnZona(dia, '07:00').getTime() };
}

/**
 * ¿Pasa al seguimiento diario en la evaluación del día (`corte`, las 07:00)?
 * Solo una tarjeta automática (lo que movió una persona no se toca), de una
 * etapa de antes de la cita, con la conversación sin resolver, el último
 * mensaje público del negocio y el cliente 24 h o más sin escribir antes
 * del corte. Si nunca escribió, cuenta desde que se creó la conversación.
 * Con el corte fijo del día, repetir la evaluación (un reinicio de la API) da
 * lo mismo.
 */
export function entraEnSeguimiento(actual: PosicionVista | null, c: SenalesConversacion, corte: number): boolean {
  if (!actual || actual.fijada || c.estado === 'resolved') return false;
  if (!SEGUIMIENTO_DESDE.has(actual.regla)) return false;
  if (c.ultimoNegocio === null) return false;
  if (c.ultimoEntrante !== null && c.ultimoEntrante >= c.ultimoNegocio) return false;
  return (c.ultimoEntrante ?? c.creadaEn) <= corte - DIA_MS;
}
