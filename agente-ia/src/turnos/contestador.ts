import { normalizar } from '../motor/salida';
import { huella, PREFIJO_HUELLA } from './antispam';

/**
 * Contestadores automáticos (revisión de conversaciones reales). En una conversación la IA le respondió
 * durante días a los mensajes automáticos del bot de una empresa de telefonía: el bot mandaba cada 30 minutos «Si nos
 * escribes para consultas… haz clic aquí 👉» y «Un placer poder ayudarte. ¡Hasta pronto! 👋», y la IA contestaba cada uno
 * («¡Hasta pronto!», «No pude abrir la foto…»): más de 40 respuestas. El antispam no lo veía: sus ventanas son de
 * minutos y esos textos tienen contenido.
 *
 * Señales, cada una débil por sí sola (un cliente de verdad puede tener una):
 *  - `frase`: la forma de escribir de un bot de empresa: menús («marca 1», «responde con…», «selecciona una opción»),
 *    «mensaje automático», «haz clic aquí», despedidas y saludos de servicio al cliente («un placer poder ayudarte»,
 *    «gracias por comunicarte con…», «en breve un asesor…»);
 *  - `repetido`: el mismo texto con contenido que ya mandó antes en las últimas 24 h;
 *  - `rapido`: un texto largo que llega a los pocos segundos de la respuesta de la IA (más rápido de lo que se escribe).
 *
 * Es un contestador si suma al menos DOS señales (en este mensaje y en los de las últimas 24 h) y al menos una es `frase`:
 * un cliente que escribe tres mensajes seguidos, o que repite el texto del anuncio, no lo es. Entonces la IA deja de
 * responder en esa conversación (una sola nota privada para el equipo, la primera vez) durante VENTANA_CONTESTADOR_H.
 * Lo urgente nunca llega aquí (quien llama lo deja pasar antes). Todo puro: se prueba sin base de datos.
 */

/** Marca de un turno cuyo mensaje tuvo una señal de contestador: `contestador:frase`, `contestador:repetido`, `contestador:rapido`. */
export const PREFIJO_SENAL_CONTESTADOR = 'contestador:';
/** Marca (y motivo) del turno omitido porque la conversación es con un contestador automático. */
export const MOTIVO_CONTESTADOR = 'contestador_automatico';
/** Motivo del primer turno omitido: `procesarTurno` deja la nota para el equipo (una sola vez). */
export const MOTIVO_CONTESTADOR_NUEVO = 'contestador_automatico_detectado';
/** Horas que se miran hacia atrás (y que dura el silencio una vez detectado). */
export const VENTANA_CONTESTADOR_H = 24;
/** Un texto que llega a esto o menos de la respuesta de la IA, y con al menos CARACTERES_RAPIDO, no lo escribió una persona. ESTIMACIÓN. */
export const SEGUNDOS_RAPIDO = 4;
export const CARACTERES_RAPIDO = 40;
/** Un texto repetido cuenta solo si dice algo (no «hola», «ok», «gracias»: esos los mira el antispam). */
const CARACTERES_REPETIDO = 25;

export type SenalContestador = 'frase' | 'repetido' | 'rapido';

/** La nota privada para el equipo, la primera vez. Texto llano. */
export const NOTA_CONTESTADOR =
  'IA: dejé de responder en esta conversación porque los mensajes parecen de un contestador automático (otra empresa, menús o mensajes repetidos). Si es una persona, respóndele desde aquí.';

/**
 * Frases de bot de empresa, sobre el texto sin tildes y en minúsculas. Cada una es algo que un cliente no le escribe a
 * el negocio: le habla un servicio al cliente.
 */
const FRASES_DE_BOT: readonly RegExp[] = [
  /\bmensaje (?:es )?automatic/,
  /\brespuesta automatica\b/,
  /\bno (?:respondas|responda|contestes|conteste) (?:a )?este mensaje\b/,
  /\b(?:marca|marque|digita|digite|presiona|presione|oprime|oprima|pulsa|pulse|teclea|escribe|responde|responda)(?: el)?(?: numero| la opcion| opcion)? \d{1,2}\b/,
  /\bresponde(?:r)? con (?:el numero|la opcion|un numero|\d|si o no)/,
  /\b(?:selecciona|elige|escoge|seleccione|elija) (?:una|la) opcion\b/,
  /\bmenu principal\b/,
  /\b(?:haz|has|da|de|dale|hacer) (?:clic|click) (?:aqui|en el (?:siguiente )?enlace|en este enlace)\b/,
  /\bun placer (?:poder )?(?:ayudarte|ayudarle|atenderte|atenderle)\b/,
  /\bgracias por (?:comunicarte|comunicarse|contactarnos|contactarte|escribirnos|preferirnos) (?:con|a)\b/,
  /\bgracias por (?:comunicarte|comunicarse|contactarnos|escribirnos)\b.*\b(?:te|le) (?:atenderemos|responderemos|contactaremos)\b/,
  /\ben (?:breve|unos minutos|un momento) (?:uno de )?(?:nuestros|un) (?:asesores|asesor|agentes|agente)\b/,
  /\bnuestro horario de atencion es\b/,
  /\bsoy (?:el|tu|su) (?:asistente|agente) virtual de\b(?!.*negocio ejemplo)/,
  /\bencuesta de satisfaccion\b|\bcalifica (?:nuestra|la) atencion\b/,
  /\bnumero de (?:radicado|ticket|caso)\b/,
];

/** ¿Escribe como un bot de empresa? Pura. */
export function fraseDeContestador(texto: string): boolean {
  const n = normalizar(texto).replace(/\s+/g, ' ');
  return FRASES_DE_BOT.some((r) => r.test(n));
}

/** Lo que se sabe de un turno anterior de la conversación (del más nuevo al más viejo), por sus marcas. */
export interface TurnoParaContestador {
  flags: readonly string[];
  /** Horas desde que llegó. */
  haceH: number;
}

export interface MensajeParaContestador {
  texto: string;
  /** Segundos entre la última respuesta enviada por la IA y la llegada de este mensaje (`null` si no se sabe). */
  segundosTrasRespuesta: number | null;
}

/** Las señales de contestador de un mensaje, sin mirar la historia salvo para `repetido`. Pura. */
export function senalesDelMensaje(m: MensajeParaContestador, anteriores: readonly TurnoParaContestador[]): SenalContestador[] {
  const senales: SenalContestador[] = [];
  const limpio = m.texto.replace(/\s+/g, ' ').trim();
  if (!limpio) return senales;
  if (fraseDeContestador(limpio)) senales.push('frase');
  const marca = `${PREFIJO_HUELLA}${huella(limpio)}`;
  if (limpio.length >= CARACTERES_REPETIDO && anteriores.some((t) => t.haceH <= VENTANA_CONTESTADOR_H && t.flags.includes(marca))) senales.push('repetido');
  if (m.segundosTrasRespuesta !== null && m.segundosTrasRespuesta >= 0 && m.segundosTrasRespuesta <= SEGUNDOS_RAPIDO && limpio.length >= CARACTERES_RAPIDO) {
    senales.push('rapido');
  }
  return senales;
}

export interface VeredictoContestador {
  /** `null`: se responde como siempre. Si no, el motivo de omitir el turno. */
  omitir: typeof MOTIVO_CONTESTADOR | typeof MOTIVO_CONTESTADOR_NUEVO | null;
  /** Las marcas que lleva este turno (sus señales y, si se omite, MOTIVO_CONTESTADOR). */
  marcas: string[];
}

/**
 * Decide si este mensaje es de un contestador automático. `anteriores`: los turnos de la conversación (del más nuevo al
 * más viejo; se miran los de las últimas VENTANA_CONTESTADOR_H horas). `protegido`: el mensaje pide una persona, habla de
 * salud, de una urgencia, de una menor o de una edad (`mensajeProtegido`): sin ninguna señal propia, se responde aunque la
 * conversación ya estuviera marcada (escribe una persona). Pura.
 */
export function decidirContestador(m: MensajeParaContestador, anteriores: readonly TurnoParaContestador[], protegido = false): VeredictoContestador {
  const recientes = anteriores.filter((t) => t.haceH <= VENTANA_CONTESTADOR_H);
  const propias = senalesDelMensaje(m, recientes);
  const marcas = propias.map((s) => `${PREFIJO_SENAL_CONTESTADOR}${s}`);
  const yaDetectado = recientes.some((t) => t.flags.includes(MOTIVO_CONTESTADOR));
  if (yaDetectado) {
    if (protegido && propias.length === 0) return { omitir: null, marcas };
    return { omitir: MOTIVO_CONTESTADOR, marcas: [...marcas, MOTIVO_CONTESTADOR] };
  }
  if (propias.length === 0 || protegido) return { omitir: null, marcas };
  // Las señales de antes: una por turno que tuvo alguna (y si alguna fue una frase de bot).
  const conSenal = recientes.filter((t) => t.flags.some((f) => f.startsWith(PREFIJO_SENAL_CONTESTADOR)));
  const fraseAntes = conSenal.some((t) => t.flags.includes(`${PREFIJO_SENAL_CONTESTADOR}frase`));
  const total = propias.length + conSenal.length;
  const conFrase = propias.includes('frase') || fraseAntes;
  if (total >= 2 && conFrase) return { omitir: MOTIVO_CONTESTADOR_NUEVO, marcas: [...marcas, MOTIVO_CONTESTADOR] };
  return { omitir: null, marcas };
}
