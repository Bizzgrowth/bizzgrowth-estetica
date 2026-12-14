import { createHash } from 'node:crypto';
import { normalizar } from '../motor/salida';
import { esUrgente, hablaDeTemaSensible, pidePersona } from '../motor/senales';

/**
 * (sandbox, conversación 15): el cliente mandó «a» muchas veces seguidas y la IA respondió a cada
 * una («Quedo atenta», «Te leo», «Aquí sigo»…): 17 respuestas y 17 llamadas al modelo en un minuto. En producción
 * serían 17 mensajes de WhatsApp y tokens del tope diario. Por código, sin el modelo:
 *  1. ruido («a», «.», emojis, «jajaja»): se responde solo al primero; los siguientes se omiten hasta que llegue un
 *     mensaje con contenido (un mensaje con contenido repetido sigue su camino: la agenda tiene su propio tope);
 *  2. velocidad: con LIMITE_RESPUESTAS respuestas en VENTANA_VELOCIDAD_MIN minutos, se omite hasta que baje.
 * El riesgo vital nunca se omite (lo decide quien llama, antes de esto).
 * : 3. repetido: el mismo texto con contenido REPETICIONES_RUIDO veces seguidas en
 * VENTANA_RUIDO_MIN minutos (por su huella, que antes se guardaba y nunca se comparaba) es ruido, salvo que la agenda esté
 * pidiendo algo.
 * R4 (del verificador): el punto 3 vale solo para lo que no tiene contenido (`sinContenido`: un saludo
 * solo, emojis, basura); y lo protegido (`mensajeProtegido`: pide una persona, salud o dolor, urgencia o edad)
 * nunca se omite.
 */

/** Marca del turno que respondió a un ruido o a un repetido. */
export const FLAG_SPAM_RUIDO = 'spam:ruido';
/** (F-10): el turno se omitió por repetir REPETICIONES_RUIDO veces seguidas el mismo texto con contenido. */
export const FLAG_SPAM_REPETIDO = 'spam:repetido';
/** Prefijo de la huella del texto (hash corto, nunca el texto: protección de datos, minimización). */
export const PREFIJO_HUELLA = 'huella:';
export const MOTIVO_SPAM_RUIDO = 'spam_ruido';
export const MOTIVO_SPAM_VELOCIDAD = 'spam_velocidad';
export const LIMITE_RESPUESTAS = 8;
export const VENTANA_VELOCIDAD_MIN = 3;
/** Un ruido repetido después de este tiempo sin escribir se vuelve a responder (quizá volvió de verdad). */
export const VENTANA_RUIDO_MIN = 10;

/**
 * ¿Es ruido? Sin adjunto y, sin espacios ni signos, con menos de 3 letras o cifras («a», «ok» no: es corto pero dice
 * algo; «.», «??», «😊😊», «aaaa», «jajaja» sí). Un «sí», «no», «ok» o un número de opción son respuestas: no son ruido.
 */
export function esRuido(texto: string, adjunto?: readonly string[] | null): boolean {
  if (adjunto && adjunto.length > 0) return false;
  const t = normalizar(texto).replace(/[^a-z0-9ñ]+/g, '');
  if (RESPUESTA_CORTA.has(t) || /^\d{1,2}$/.test(t)) return false;
  if (t.length === 0) return true;
  if (t.length < 3) return true;
  // Una sola letra o sílaba repetida («aaaa», «jajaja», «kkkk», «xdxd»).
  return /^(.{1,2})\1+$/.test(t);
}
const RESPUESTA_CORTA = new Set(['si', 'no', 'ok', 'va', 'ya', 'sii', 'noo', 'dale', 'bien', 'gracias', 'listo', 'vale']);

/**
 * R4 (del verificador independiente): un saludo solo, sin nada más («hola», «holaaa», «buenas tardes»,
 * «hola buenas noches», «hi»). Repetido es ruido; cualquier otra palabra lo convierte en un mensaje con contenido.
 */
const SALUDO_SOLO =
  /^(?:(?:hola+|holi+s?|ola+|buenas+|buen(?:os)? dias?|buenas (?:tardes|noches)|que tal|hey+|hi+|hello+|saludos)\s*)+$/;

/**
 * R4 (H10): ¿es un mensaje SIN contenido (ruido, un saludo solo o solo emojis/signos)? Solo estos se callan por repetirse
 * (REPETICIONES_RUIDO). Pura.
 */
export function sinContenido(texto: string, adjunto?: readonly string[] | null): boolean {
  if (adjunto && adjunto.length > 0) return false;
  if (esRuido(texto)) return true;
  const t = normalizar(texto).replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 0 && SALUDO_SOLO.test(t);
}

/** R4 (H10): menciona una edad («tengo 17», «34 años», «mi edad»): la agenda la necesita. */
const MENCIONA_EDAD = /\btengo \d{1,3}\b|\b\d{1,3} (?:anos|anitos|abriles)\b|\bedad\b/;

/**
 * R4 (H10, alta prioridad para el cliente): lo que NUNCA se omite por el antispam, aunque se repita o llegue rápido: pide
 * una persona, habla de su salud o de dolor, es urgente, menciona una edad. Pura.
 */
export function mensajeProtegido(texto: string): boolean {
  return pidePersona(texto) || hablaDeTemaSensible(texto) || esUrgente(texto) || MENCIONA_EDAD.test(normalizar(texto));
}

/** La huella del texto normalizado (8 caracteres), para saber si repite el mensaje anterior sin guardarlo. */
export function huella(texto: string): string {
  return createHash('sha256').update(normalizar(texto).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 8);
}

export interface TurnoReciente {
  estado: string;
  flags: readonly string[];
  /** Minutos desde que llegó. */
  haceMin: number;
}

/**
 * (F-10 de -r1/flujo.md): con este número de mensajes seguidos con la MISMA huella (este y los
 * anteriores), dentro de VENTANA_RUIDO_MIN, el texto con contenido se trata como ruido («hola» ×6 se respondía ×6: la
 * huella se guardaba y nunca se comparaba). El tercero ya no se responde.
 */
export const REPETICIONES_RUIDO = 3;

/**
 * (F-10): la agenda está pidiendo algo en el último turno respondido (datos, la confirmación, la franja…). Entonces un
 * mensaje repetido no es ruido: es la respuesta que se le pidió (B1: «sí, soy mayor de edad» ×3 lo pasa la agenda a
 * una asesora en vez de entrar en bucle; callarlo aquí lo impedía). Por las marcas de ese turno, sin leer su texto.
 */
const MARCAS_AGENDA_PIDE = ['agenda_ia:pide_datos', 'agenda_ia:pide_confirmar', 'agenda_ia:agendando', 'agenda_en_curso', 'agenda_pregunta:'];
function agendaPideAlgo(turno: TurnoReciente | undefined): boolean {
  return Boolean(turno?.flags.some((f) => MARCAS_AGENDA_PIDE.some((m) => f === m || f.startsWith(m.endsWith(':') ? m : `${m}=`))));
}

/** Opciones de `decidirSpam` que solo sabe quien llama. */
export interface OpcionesSpam {
  /** Riesgo vital o urgencia: nunca se omite (quien llama ya no llama con ella; esto es la red). */
  urgente?: boolean;
  /** La agenda está pidiendo datos (si quien llama lo sabe mejor que las marcas del turno anterior). */
  agendaPideDatos?: boolean;
}

/**
 * Decide si se omite este turno. `recientes`: los turnos anteriores de la conversación, del más nuevo al más viejo.
 * Devuelve el motivo de omitirlo o `null`, y las marcas que lleva el turno si sigue. Pura.
 */
export function decidirSpam(
  texto: string,
  adjunto: readonly string[] | null | undefined,
  recientes: readonly TurnoReciente[],
  opciones: OpcionesSpam = {},
): { omitir: string | null; marcas: string[] } {
  const marcaHuella = `${PREFIJO_HUELLA}${huella(texto)}`;
  if (opciones.urgente) return { omitir: null, marcas: [marcaHuella] };
  // R4 (H10): pedir una persona, hablar de dolor o de salud, una urgencia o una edad nunca se omite (ni por
  // repetición ni por velocidad): un «quiero hablar con una persona» ×3 o un «tengo 17» ×3 se callaban en silencio.
  if (mensajeProtegido(texto)) return { omitir: null, marcas: [marcaHuella] };
  // (F-10): el mismo texto con contenido, REPETICIONES_RUIDO veces seguidas (este y los anteriores, sin otro mensaje
  // en medio) dentro de VENTANA_RUIDO_MIN, es ruido. Salvo que la agenda esté pidiendo algo (B1: lo pasa ella a una
  // asesora) y salvo un adjunto (una foto repetida no es un texto repetido).
  const ultimoRespondido = recientes.find((t) => t.estado !== 'omitido');
  const pideAgenda = opciones.agendaPideDatos === true || agendaPideAlgo(ultimoRespondido);
  let seguidas = 1;
  for (const t of recientes) {
    if (t.haceMin > VENTANA_RUIDO_MIN || !t.flags.includes(marcaHuella)) break;
    seguidas += 1;
  }
  // R4 (H10): solo lo que no tiene contenido (saludos solos, emojis, basura); una pregunta o un dato repetidos siguen su camino.
  const repetido = sinContenido(texto, adjunto) && !pideAgenda && seguidas >= REPETICIONES_RUIDO;
  if (repetido) return { omitir: MOTIVO_SPAM_RUIDO, marcas: [marcaHuella, FLAG_SPAM_RUIDO, FLAG_SPAM_REPETIDO] };
  // Solo el ruido de verdad. Un mensaje con contenido repetido menos veces sigue su camino.
  const ruido = esRuido(texto, adjunto);
  const marcas = [marcaHuella, ...(ruido ? [FLAG_SPAM_RUIDO] : [])];
  if (ruido) {
    // El último que se respondió (no omitido), dentro de la ventana, también era ruido: este ya no se responde.
    if (ultimoRespondido && ultimoRespondido.haceMin <= VENTANA_RUIDO_MIN && ultimoRespondido.flags.includes(FLAG_SPAM_RUIDO)) {
      return { omitir: MOTIVO_SPAM_RUIDO, marcas };
    }
  }
  // Velocidad: un mensaje con contenido distinto solo se calla con el doble del límite (alguien que escribe rápido y de
  // verdad no se queda sin respuesta: sandbox, conversación 16, «me llamo maria, quiero agendar…» tras el ruido).
  const respondidas = recientes.filter((t) => (t.estado === 'enviado' || t.estado === 'escalado') && t.haceMin <= VENTANA_VELOCIDAD_MIN).length;
  if (respondidas >= (ruido ? LIMITE_RESPUESTAS : LIMITE_RESPUESTAS * 2)) return { omitir: MOTIVO_SPAM_VELOCIDAD, marcas };
  return { omitir: null, marcas };
}
