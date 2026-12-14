import type { NivelLead, Umbrales } from './motor-scoring';

/**
 * Temperatura de un lead por señales concretas.
 *
 * El puntaje ordena la atención dentro de cada columna, pero ya no decide solo la columna: con los criterios de recencia
 * y de WhatsApp, cualquier lead de hoy que contestó una vez pasaba de 40 puntos y quedaba «tibio» sin haber pedido nada.
 * Estas reglas se pueden comprobar con la conversación en la mano:
 *
 *  - CALIENTE: pidió cita o cupo (o ya dio día y hora), dio datos para agendar, o preguntó por pago o abono.
 *  - TIBIO: servicio concreto Y alguna intención (fecha o tiempo aproximado, duda seria, datos parciales) o,
 *    al menos, siguió la conversación (`minMensajesTibio` mensajes del cliente).
 *  - FRÍO: curiosidad: solo saludó, preguntó el precio una vez, no dio un servicio, no respondió nunca.
 *  - DECAIMIENTO: si el negocio le respondió y ella no volvió a escribir en `diasEnfriarCaliente` días baja un escalón
 *    (caliente → tibio) y en `diasEnfriarTibio` días baja otro (tibio → frío). Si el negocio aún no le ha respondido,
 *    no se enfría: está esperando ella.
 *
 * Los números (días y mensajes) los configura el negocio en «Reglas de prioridad»; esta función solo los aplica. Es pura:
 * recibe señales ya derivadas y no toca la base. El vocabulario (qué es una «duda seria») es parte del idioma y vive en
 * `crm/senales-whatsapp-scoring.ts`, igual que `SENALES_INTENCION` en el motor.
 */
export interface ReglasTemperatura {
  /** `false` = la temperatura sale solo del puntaje y los umbrales (como antes). */
  porSenales: boolean;
  diasEnfriarCaliente: number;
  diasEnfriarTibio: number;
  minMensajesTibio: number;
}

/** Valores con los que arranca toda cuenta: los mismos de la migración 156 (los guarda `umbrales_scoring`). */
export const REGLAS_TEMPERATURA_POR_DEFECTO: ReglasTemperatura = {
  porSenales: true,
  diasEnfriarCaliente: 3,
  diasEnfriarTibio: 7,
  minMensajesTibio: 3,
};

export interface SenalesTemperatura {
  /** Hay un servicio identificado: el del lead, el del texto o el que nombró el cliente en WhatsApp. */
  servicioConcreto: boolean;
  /** El texto del lead (nombre y notas) habla de agendar, fechas o urgencia. */
  intencionEnTexto: boolean;
  /** `null` = el lead no tiene ninguna conversación de WhatsApp. */
  whatsapp: {
    mensajesCliente: number;
    pidioCita: boolean;
    pagoOAbono: boolean;
    datosParciales: boolean;
    intencionTibia: boolean;
    ultimoMensajeCliente: number | null;
    ultimaRespuestaNegocio: number | null;
  } | null;
}

export type MotivoTemperatura =
  | 'pidio_cita'
  | 'pago_o_abono'
  | 'servicio_con_intencion'
  | 'sin_respuesta'
  | 'sin_servicio'
  | 'sin_intencion'
  | 'sin_conversacion'
  | 'enfriada_por_silencio';

export interface ResultadoTemperatura {
  nivel: NivelLead;
  motivo: MotivoTemperatura;
}

const MS_DIA = 86_400_000;
const ESCALON_ABAJO: Record<NivelLead, NivelLead> = { caliente: 'tibio', tibio: 'frio', frio: 'frio' };

export function temperaturaPorSenales(senales: SenalesTemperatura, ahora: number, reglas: ReglasTemperatura): ResultadoTemperatura {
  const w = senales.whatsapp;
  let resultado: ResultadoTemperatura;
  if (!w) {
    resultado = senales.servicioConcreto && senales.intencionEnTexto
      ? { nivel: 'tibio', motivo: 'servicio_con_intencion' }
      : { nivel: 'frio', motivo: 'sin_conversacion' };
  } else if (w.pidioCita) {
    resultado = { nivel: 'caliente', motivo: 'pidio_cita' };
  } else if (w.pagoOAbono) {
    resultado = { nivel: 'caliente', motivo: 'pago_o_abono' };
  } else if (w.mensajesCliente <= 0) {
    resultado = { nivel: 'frio', motivo: 'sin_respuesta' };
  } else if (!senales.servicioConcreto) {
    resultado = { nivel: 'frio', motivo: 'sin_servicio' };
  } else if (w.intencionTibia || w.datosParciales || senales.intencionEnTexto || w.mensajesCliente >= reglas.minMensajesTibio) {
    resultado = { nivel: 'tibio', motivo: 'servicio_con_intencion' };
  } else {
    resultado = { nivel: 'frio', motivo: 'sin_intencion' };
  }

  // Decaimiento: solo si el negocio ya le respondió y ella dejó de escribir.
  if (w && w.ultimoMensajeCliente !== null && w.ultimaRespuestaNegocio !== null && w.ultimaRespuestaNegocio > w.ultimoMensajeCliente) {
    const dias = Math.max(0, ahora - w.ultimoMensajeCliente) / MS_DIA;
    let nivel = resultado.nivel;
    if (nivel === 'caliente' && dias > reglas.diasEnfriarCaliente) nivel = ESCALON_ABAJO[nivel];
    if (nivel === 'tibio' && dias > reglas.diasEnfriarTibio) nivel = ESCALON_ABAJO[nivel];
    if (nivel !== resultado.nivel) resultado = { nivel, motivo: 'enfriada_por_silencio' };
  }
  return resultado;
}

/**
 * Deja el puntaje dentro del tramo de su temperatura (caliente: desde el umbral de caliente; tibio: entre los dos; frío:
 * por debajo del de tibio). Así el puntaje guardado y la temperatura nunca se contradicen, y las consultas que derivan la
 * temperatura del puntaje (`soltarTemperaturaPorCambioDeEtapa`, `soltarNivel`) dan lo mismo. Idempotente.
 */
export function puntajeEnSuTramo(score: number, nivel: NivelLead, umbrales: Umbrales): number {
  if (nivel === 'caliente') return Math.min(100, Math.max(score, umbrales.umbralCaliente));
  if (nivel === 'tibio') return Math.min(umbrales.umbralCaliente - 1, Math.max(score, umbrales.umbralTibio));
  return Math.max(0, Math.min(score, umbrales.umbralTibio - 1));
}

/** Frase corta, en español llano, de por qué quedó en esa temperatura (la ficha y la auditoría la pueden mostrar). */
export const TEXTO_MOTIVO_TEMPERATURA: Record<MotivoTemperatura, string> = {
  pidio_cita: 'Pidió cita o dio datos para agendar',
  pago_o_abono: 'Preguntó por el pago o el abono',
  servicio_con_intencion: 'Tiene un servicio y quiere avanzar',
  sin_respuesta: 'Todavía no ha respondido',
  sin_servicio: 'Aún no dice qué servicio le interesa',
  sin_intencion: 'Solo curiosea: no hay fecha ni datos',
  sin_conversacion: 'Sin conversación ni señal de interés',
  enfriada_por_silencio: 'Dejó de responder',
};
