import { avisoDatos, DATOS_NEGOCIO } from '../motor/negocio';
import { quitarFrasesConMarcador } from '../llm/verificar-salida';
import { restaurar, seudonimizar } from '../llm/seudonimizar';
import { createHash } from 'node:crypto';
import { textoParaHablar } from './hablado';
import { normalizarClasificador, tratamientosEn, tratamientosEnOrden } from '../conocimiento/clasificar';

/**
 * Notas de voz: qué turnos van
 * también con nota de voz y qué texto se le manda a ElevenLabs. Todo puro: se
 * prueba sin red.
 *
 * Privacidad: hacia ElevenLabs TTS va SOLO el texto de la respuesta del
 * agente, sin el nombre del cliente ni ningún dato personal. Lo que redacta
 * el modelo llega aquí antes de restaurar sus marcadores (ver
 * `Redaccion.voz`); lo que responde el motor, ya con el nombre puesto por el
 * tono, se vuelve a seudonimizar con los nombres conocidos. En los dos casos
 * `textoParaVoz` quita el nombre, toda frase con otro dato personal, el aviso
 * de datos, los enlaces y los emojis.
 */

/** Más de esto no se manda a TTS (una explicación larga cabe de sobra; más es un error o un abuso). */
export const VOZ_MAX_CARACTERES = 1_500;
/** Tope de WhatsApp para un audio, y de lo que se descarga de Chatwoot para transcribir. */
export const VOZ_MAX_BYTES = 16 * 1024 * 1024;
/** Una nota de voz del cliente más larga que esto no se transcribe (se trata como hoy). */
export const STT_MAX_SEGUNDOS = 600;

/**
 * Por qué un turno va con nota de voz. Decisión D-A1 (EVAL-REV, «solo si el cliente manda audio»): ya no
 * le toca por la cuenta (antes `cada_n`, una de cada AGENTE_VOZ_CADA respuestas,.1). `audio_cliente`: el mensaje
 * (o la ráfaga) que responde el turno trae una nota de voz del cliente; `pedido`: ella pidió un audio (C-07). R3
 * además, solo si la respuesta explica algo (`contenidoDe`). AGENTE_VOZ_CADA sigue siendo el tope de
 * la voz sintética (`Voz.notaDelTurno`).
 */
export type RazonVoz = 'audio_cliente' | 'pedido' | 'azar';

/**
 * Propuesta (audio natural): la voz «al azar» para quien ESCRIBE se quitó (revisión de
 * conversaciones reales: notas de voz a quien escribía, sin el texto). Queda `azar` solo para quien mandó una nota de voz:
 * una respuesta conversacional que no explica nada puede ir en voz con `probabilidadAudio`.
 */
/** El turno lleva voz por el azar (a una nota de voz del cliente, sin explicación): también abre el audio de la biblioteca. */
export const FLAG_VOZ_AZAR = 'voz:azar';

/**
 * El turno responde a una nota de voz del cliente, ya transcrita (en el mensaje o en la ráfaga). Lo pone CasosTurno
 * (`trabajo.transcrito`); D-A1: es lo único, además de pedirlo, que abre la voz. Sin la STT encendida
 * (AGENTE_VOZ_TRANSCRIPCION=encendido; en producción lo está desde, medido) la nota de voz no se transcribe y
 * este flag no aparece: solo texto.
 */
export const FLAG_NOTA_DE_VOZ = 'nota_de_voz_transcrita';

/** Lo que mira `razonDeVoz` de la decisión del turno. */
export interface TurnoParaVoz {
  respuesta: string | null;
  escalar: boolean;
  motivo: string | null;
  flags: readonly string[];
  /** El consentimiento que registra este turno, si lo cambia. */
  consentimiento?: string | null;
  /** El consentimiento después del turno. */
  siguienteConsentimiento?: string | null;
}

/**
 * Motivos sin nota de voz: riesgo vital y emergencia (solo ayuda, por
 * escrito), lo que tiene que ver con sus datos («no acepto», revocar, una
 * menor de edad), los fallos del agente y los avisos que no son respuestas
 * (adjunto, corte).
 */
const MOTIVOS_SIN_VOZ = new Set([
  'riesgo_vital',
  'urgencia_grave',
  'revocacion_datos',
  'solicitud_datos',
  'adjunto_sin_texto',
  'contenido_inapropiado',
  // el texto neutro del filtro de contenido sexual, solo por escrito.
  'contenido_sexual',
  'pausa',
  'incierto',
  'fallido',
  'envio_rechazado',
]);
const FLAGS_SIN_VOZ = new Set([
  'riesgo_vital',
  'urgencia_grave',
  'solicitud_datos',
  'consentimiento_rechazado',
  'consentimiento_revocado',
  'consentimiento_dudoso',
  'tambien_datos',
  'adjunto_sin_texto',
  // la produce `CasosTurno.vozDelTurno` cuando la voz quitaría fechas u horas (`fueraDeLaVoz`).
  'datos_agenda',
  // C3 (EVAL-REV): lo que el negocio no atiende (FLAG_FUERA_DE_ALCANCE), su texto fijo solo por escrito.
  'fuera_de_alcance',
  // (F4): «no me mandes audios» / «no me carga el audio» en el turno: tampoco el audio de la biblioteca.
  'voz:no',
]);

/**
 * la guarda de los turnos de la Agenda. Lo que decide o recuerda la agenda (horarios ofrecidos,
 * el cupo apartado, la cita confirmada, los datos que pide o resume) va solo por escrito: la voz no puede decir fechas ni
 * datos (`textoParaVoz` quita esas frases) y el cliente recibía «Tengo estos espacios…: ¿Cuál prefieres?» sin horarios.
 */
export const FLAG_DATOS_AGENDA = 'datos_agenda';
function esDeLaAgenda(flag: string): boolean {
  return flag === FLAG_DATOS_AGENDA || flag === 'agenda_completa' || flag.startsWith('agenda_ia:') || flag.startsWith('agenda_pregunta:');
}

/**
 * ¿Va este turno también con nota de voz? Decisión D-A1 (EVAL-REV; antes, «de cada tres
 * mensajes un audio»): solo si el cliente mandó una nota de voz en lo que responde este turno (FLAG_NOTA_DE_VOZ) o
 * pidió un audio (`forzar`). Si escribe, la respuesta es texto. Lo que nunca lleva voz (paso a personas, riesgo vital,
 * urgencia, sus datos, «no acepto», menor de edad, adjunto, guardas, fallos) tampoco la lleva entonces. La posición de
 * la respuesta ya no cuenta (se quitó `posicion` y su consulta). `null`: solo texto.
 */
export function razonDeVoz(turno: TurnoParaVoz, opciones: { forzar?: boolean; azar?: () => number; probabilidadAudio?: number } = {}): RazonVoz | null {
  if (!turno.respuesta || turno.escalar) return null;
  if (turno.consentimiento === 'rechazado' || turno.siguienteConsentimiento === 'rechazado') return null;
  if (!audioPermitido(turno)) return null;
  // (juez a ciegas: 9 de 17 notas de voz inoportunas): la voz solo cuando la respuesta
  // explica un servicio, la asesoría o cómo llegar, y pasa de VOZ_MIN_CARACTERES_CONTENIDO. Nunca en
  // preguntas cortas, saludos, despedidas ni frases de relleno.
  const conContenido = contenidoDe(turno.respuesta).conVoz;
  // (C-07): si pidió un audio, voz siempre (con contenido).
  if (opciones.forzar) return conContenido ? 'pedido' : null;
  const azar = opciones.azar;
  const sale = (p: number): boolean => (azar ? azar() * 100 < p : false);
  // (propuesta): si mandó una nota de voz, la voz es más probable (`probabilidadAudio`, 100 si no se da: D-A1 de antes).
  // El azar se inyecta (`azar`: 0 ≤ x < 1) y solo se consulta cuando todo lo demás ya lo permite: las pruebas lo fijan.
  if (turno.flags.includes(FLAG_NOTA_DE_VOZ)) {
    const p = opciones.probabilidadAudio ?? 100;
    // si ella mandó un audio, la respuesta va en audio como hasta hoy (D-A1); el precio y las listas fuera de
    // la voz son para la voz al azar (`esParaHablar`). Ampliarlo a este caso es un.
    if (conContenido) return p >= 100 || sale(p) ? 'audio_cliente' : null;
    return azar && p > 0 && esParaHablar(turno.respuesta) && sale(p) ? 'azar' : null;
  }
  // revisión de conversaciones reales: con la voz al azar de (AGENTE_VOZ_PROBABILIDAD, 50 % por
  // defecto) unas 70 respuestas a clientes que ESCRIBÍAN salieron como nota de voz (y, por C-06, sin el texto). Quien
  // escribe recibe texto, siempre: la voz es solo para quien mandó una nota de voz (arriba) o la pidió (`forzar`).
  return null;
}

/**
 * ¿puede llevar audio (voz sintética o de la biblioteca) un turno con este motivo y estos flags?
 * Lo que nunca lleva voz: riesgo vital, urgencia, sus datos, «no acepto», menor de edad, adjunto, guardas,
 * fallos y avisos que no son respuestas. Lo usan `razonDeVoz` y la biblioteca de audios al enviar.
 */
export function audioPermitido(turno: Pick<TurnoParaVoz, 'motivo' | 'flags'>): boolean {
  if (turno.motivo && MOTIVOS_SIN_VOZ.has(turno.motivo)) return false;
  return !turno.flags.some((f) => FLAGS_SIN_VOZ.has(f) || f.startsWith('guarda_') || esDeLaAgenda(f));
}

/** Lo que nunca se dice en un audio aunque sea texto corrido: confirmaciones de cita, traspasos a una persona. */
const CONFIRMACION_O_TRASPASO =
  /\b(?:cita|asesor[ií]a)\s+(?:ha\s+(?:sido|quedado)|queda|qued[oó]|est[aá])\s+(?:agendad|confirmad|program)|\b(?:qued[oó]|quedas|quedar[aá])\s+agendad|\bte\s+(?:paso|conecto|comunico|transfiero)\s+con\b|\b(?:una|la|nuestra|un|el)\s+(?:asesora?|persona|equipo)\s+(?:te\s+)?(?:escribe|contacta|confirma|comunica|atender[aá]|llamar[aá]|va\s+a)/i;
/** Un dato para copiar: correo, teléfono, cuenta o documento (7 dígitos seguidos o más). */
const DATO_PARA_COPIAR = /@[\w-]+\.|\b\d[\d\s.-]{6,}\d\b/;
/** Largo (sin enlaces ni el aviso de datos) de lo que merece un audio: ni una frase suelta ni un muro de texto. ESTIMACIÓN. */
export const VOZ_AZAR_MIN_CARACTERES = 90;
export const VOZ_AZAR_MAX_CARACTERES = 900;

/**
 * Propuesta: ¿tiene sentido decir esta respuesta en voz? Sí si es texto corrido, conversacional o explicativo, de un
 * largo razonable. No: listas (varias líneas con viñeta o número), horarios y días con números, fechas u horas exactas,
 * datos para copiar (enlaces, correos, teléfonos, montos varios), confirmaciones, traspasos ni el primer mensaje con el
 * aviso de datos. Pura, sobre el texto que leeríal cliente.
 */
export function esParaHablar(respuesta: string | null | undefined): boolean {
  const t = (respuesta ?? '').normalize('NFC');
  if (!t.trim() || t.includes(avisoDatos())) return false;
  if (/https?:\/\/|www\./i.test(t) || DATO_PARA_COPIAR.test(t)) return false;
  if ((t.match(/^[ 	]*(?:[-•*·]|\d{1,2}[.)])[ 	]+/gmu) ?? []).length >= 2) return false;
  const largo = t.replace(/\s+/g, ' ').trim().length;
  if (largo < VOZ_AZAR_MIN_CARACTERES || largo > VOZ_AZAR_MAX_CARACTERES) return false;
  const n = t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (FECHA_U_HORA.test(n) || CONFIRMACION_O_TRASPASO.test(n)) return false;
  if (/\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b[^.]*\d|\d[^.]*\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/.test(n)) return false;
  // Horarios de atención («de lunes a viernes de 8 a 5»): para leerse, no para escucharse.
  if (/\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)s?\b (?:a|y|al|hasta) (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)/.test(n) || /\bde \d{1,2} (?:a|hasta) \d{1,2}\b/.test(n)) return false;
  // (24 de las 38 conversaciones con voz del 22 y la usaron para el precio, los cupos o una lista): un
  // precio no va en audio, aunque sea uno solo.
  if (paraLeer(t) || (n.match(/\d/g) ?? []).length > 12) return false;
  // Casi todo preguntas: no hay nada que decir (el relleno ya lo cubre `contenidoDe` para las otras razones).
  const frases = t.split(/(?<=[.!?…])\s+/u).filter(Boolean);
  return frases.some((f) => !/\?\s*$/.test(f) && (f.match(/\p{L}/gu) ?? []).length >= 25);
}

/**
 * («la voz no para listas, cupos ni precios»): lo que se lee y no se
 * escucha: un monto en pesos o una lista (dos líneas o más con viñeta o número). Los cupos (fechas y horas) ya van solo por
 * escrito (`datos_agenda`, `fueraDeLaVoz`); en la voz al azar tampoco (`esParaHablar`). Pura.
 */
export function paraLeer(respuesta: string | null | undefined): boolean {
  const t = (respuesta ?? '').normalize('NFC');
  const n = t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (/\$\s?\d|\b\d{1,3}(?:\.\d{3})+\s*(?:pesos|cop)?\b|\b\d{2,3}\s?mil\s+pesos\b/.test(n)) return true;
  return (t.match(/^[ \t]*(?:[-•*·]|\d{1,2}[.)])[ \t]+/gmu) ?? []).length >= 2;
}

// ───────────────────── voz solo con contenido ─────────────────────

/**
 * Lo mínimo que tiene que explicar una respuesta (sin saludo, preguntas, relleno ni despedida) para llevar
 * nota de voz. ESTIMACIÓN: separa en la reproducción las explicaciones (Plan total, plan avanzado,
 * plan trimestral, la asesoría, la dirección y el horario: 130 a 600 caracteres) del relleno que el juez marcó
 * («¿En qué te puedo ayudar?», «¡Gracias! ¿Qué día te queda mejor?»).
 */
export const VOZ_MIN_CARACTERES_CONTENIDO = 120;
/**
 * Parte de un texto ya enviado que, si se repite, quita la nota de voz (pares de palabras seguidas del texto
 * que también están en un mensaje anterior). ESTIMACIÓN, como el 0,9 de para los textos.
 */
export const VOZ_UMBRAL_REPETICION = 0.8;

/** Lo que explica una respuesta, sin lo que no se dice en una nota de voz. */
export interface ContenidoDeRespuesta {
  /** Las frases que explican algo (sin saludo, preguntas, relleno, despedida, enlaces ni aviso de datos). */
  explicacion: string;
  /**
   * Lo que explican, en orden (lo primero manda): llaves de la biblioteca (`TEMAS_BIBLIOTECA`) y, después,
   * otros servicios del clasificador (`manchas`, `surcos-nasogenianos`…).
   */
  temas: string[];
  /** Lleva voz: explica algo y pasa de `VOZ_MIN_CARACTERES_CONTENIDO`. */
  conVoz: boolean;
  /** cada frase que explica algo, por separado (para las huellas de `huellasDeExplicacion`). */
  frases: string[];
}

/** Arranques de frase que no explican nada (saludo, cortesía, muletilla); se quitan y se mira lo que queda. */
const ARRANQUES_DE_RELLENO: readonly RegExp[] = [
  /^hola(\s+de\s+nuevo)?\b[\s!,.:]*/i,
  /^buen[oa]s?\s+(d[ií]as|tardes|noches)\b[\s!,.:]*/i,
  /^bienvenid[ao]s?(\s+(nuevamente|de\s+nuevo))?(\s+a\s+[^.!?\n,]*)?[\s!,.:]*/i,
  // AGN (punto 7): la bienvenida neutra («Te damos la bienvenida a …») tampoco explica nada.
  /^te\s+damos\s+la\s+bienvenida(\s+a\s+[^.!?\n,]*)?[\s!,.:]*/i,
  /^soy\s+(el|la|tu)\s+asistente\b[^.!?\n]*[.!]?\s*/i,
  /^(es\s+)?un\s+(gran\s+|enorme\s+)?gusto\b[^.!?\n]*[.!]?\s*/i,
  /^(con\s+)?(mucho|much[ií]simo)\s+gusto\b[\s!,.:]*/i,
  /^con\s+gusto\b[\s!,.:]*/i,
  /^(claro(\s+que\s+s[ií])?|perfecto|listo|entiendo|entendido|de\s+acuerdo|genial|excelente|muy\s+bien|vale|okey|ok|dale|s[ií])\b[\s!,.:]*/i,
  /^(muchas\s+)?gracias(\s+a\s+ti)?(\s+por\s+[^.!?\n,]*)?[\s!,.:]*/i,
  /^qu[eé]\s+(bueno|lindo|gusto|alegr[ií]a|ch[eé]vere|bien)\b[^.!?\n]*[.!]?\s*/i,
  /^te\s+cuento(\s+un\s+poco\s+m[aá]s)?\b[\s:,.]*/i,
  /^te\s+(ayudo|explico|comento)(\s+yo)?\b[\s:,.]*/i,
  /^(mira|bueno)\b[\s,:]+/i,
];
/** Lo que, después de quitar los arranques, sigue sin explicar nada: despedidas, ofrecimientos y peticiones. */
const FRASES_DE_RELLENO: readonly RegExp[] = [
  /^quedo\s+(muy\s+|s[uú]per\s+)?(atent[ao]|pendiente)/i,
  /^que\s+tengas\b/i,
  /^(feliz|lindo|excelente|buen)\s+(d[ií]a|tarde|noche|fin\s+de\s+semana)/i,
  /^te\s+dejo\s+la\s+invitaci[oó]n/i,
  /^(estoy|estamos|seguimos)\s+(aqu[ií]\s+)?(atent[ao]s?|para\s+(ayudarte|servirte|lo\s+que))/i,
  /^(cualquier|si\s+tienes\s+(alguna|otra|m[aá]s))\s+(otra\s+)?(duda|pregunta|inquietud|cosa)/i,
  /^(si\s+(quieres|deseas|prefieres|aun\s+as[ií]|a[uú]n\s+as[ií])|cuando\s+(quieras|desees|gustes))\b/i,
  /^(puedo|te\s+puedo|podemos)\s+(darte|ayudarte|contarte|explicarte|agendar)/i,
  /^(para\s+no\s+darte|dime|d[ií]game|cu[eé]ntame|ind[ií]came|env[ií]ame|comp[aá]rteme|escr[ií]beme|av[ií]same|conf[ií]rmame)\b/i,
  /^(el|nuestro)\s+equipo\s+te\s+(escribe|contacta|confirma|comunica)/i,
  /^ya\s+te\s+(comunico|paso)/i,
];
/** Lo que explica la asesoría (y no solo la nombra: «¿Te ayudo a agendar tu asesoría?» no explica nada). */
// los verbos con frontera de palabra (antes «valora» casaba con la propia «asesoria» y bastaba
// «el profesional … en la asesoría» para contar como explicación); admiten plural e infinitivo («definen», «indicar»).
const EXPLICA_ASESORIA =
  /(profesional|medic[oa]|dermatolog[oa])\b.*\b(revisa|evalua|valora|define|disena|examina|analiza|indica|determina|arma|recomienda)(n|mos|r)?\b|\b(revisa|evalua|valora|define|disena|examina|analiza)\b.*\b(profesional)|\bse\s+abona|\babonable|\bredimible|(cuesta|costo|valor|vale)\b[^.]*\d|\d[^.]*(pesos|cop)\b|\bdura\b|\bminutos\b|\bprimer\s+paso\b|\bsiguiente\s+paso\b/;
/** Cómo llegar y cuándo atienden (la dirección del negocio sale de DATOS_NEGOCIO, su único dueño). */
const UBICACION = (() => {
  const [, via] = /(\d+)\s*#/.exec(DATOS_NEGOCIO.direccion) ?? [];
  return new RegExp(String.raw`\b(calle|cl|cll)\.?\s*${via ?? '125'}\b|\bestamos\s+ubicad[oa]s\b|\bbarrio\s+santa\s+barbara|\bparqueadero|\bcomo\s+llegar|\bestamos\s+en\s+la\s+(calle|cl)\b|\batendemos\s+(de|los)\b|\bhorario\s+de\s+atencion`);
})();

/**
 * Temas de la biblioteca de audios (llave → nombre). Son también los temas del contenido: un audio aprobado se
 * envía cuando la respuesta explica su tema (`temaDeBiblioteca`). «plan mensual» es el servicio mensual (el plan mensual CO2
 * es otro servicio: no entra).
 */
export const TEMAS_BIBLIOTECA = {
  asesoria: 'Asesoría y cómo funciona',
  'total-face': 'Plan total',
  'plan premium': 'Plan premium',
  'plan avanzado': 'Plan avanzado',
  'acido-base': 'Plan base',
  'plan trimestral': 'Plan trimestral',
  'plan mensual': 'Servicio mensual',
  limpieza: 'Limpieza facial profunda',
  'plan especial': 'Plan especial en plan base',
  hilos: 'Plan completo',
  ubicacion: 'Ubicación y horario',
} as const;
export type TemaBiblioteca = keyof typeof TEMAS_BIBLIOTECA;

/** Cómo se reconoce cada tema en una frase (texto normalizado por `normalizarClasificador`). */
const PATRON_TEMA: Record<Exclude<TemaBiblioteca, 'asesoria' | 'ubicacion'>, RegExp> = {
  'total-face': /total ?face|plan total|full ?face|tal face|armonizacion facial|diseno facial/,
  'plan premium': /plan premium|bruxismo|masetero/,
  'plan avanzado': /plan avanzado/,
  'acido-base': /plan base/,
  'plan trimestral': /plan trimestral/,
  'plan mensual': /plan mensual|servicio mensual|depilar/,
  limpieza: /limpieza (facial|profunda)|hidrolimpieza/,
  'plan especial': /plan especial|\bprp\b/,
  hilos: /\bhilos?\b(?!\s+dental)|plan completo/,
};
/** Tratamientos del clasificador que son un tema de la biblioteca (no cuentan como «otro servicio»). */
const TRATAMIENTOS_DE_LA_BIBLIOTECA = new Set([
  'total-face', 'plan-premium-estandar', 'plan-premium-maseteros', 'plan avanzado', 'acido-base', 'plan-trimestral-plan-mensual',
  'servicio mensual-plan-mensual', 'limpieza-facial-profunda', 'plan-especial-rico-en-plan-base',
]);

/** Las frases del texto, sin aviso de datos, enlaces, emojis ni énfasis. */
function frasesDe(texto: string): string[] {
  const limpio = texto
    .normalize('NFC')
    .replace(avisoDatos(), '')
    .replace(/\s*(?:https?:\/\/|www\.)\S+/gi, '')
    // en el estilo del agente el emoji hace de punto («… en tu asesoría 🌸 ¿Te ayudo…?»,
    // «Gracias por contarme 🌸 El plan avanzado…»): corta la frase. Con un espacio, la explicación se fundía con la pregunta
    // (y se descartaba entera) o con el «Gracias por…» de delante (y se la comía el relleno). textoParaVoz hace lo mismo.
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]+/gu, '\n')
    .replace(/\*\*|__/g, '')
    .replace(/^[ \t]*(?:[-•*·]|\d{1,2}[.)])[ \t]+/gmu, '');
  return limpio.split(/\n+|(?<=[.!?…])\s+(?=[¡¿"«(]?\p{Lu})/u).map((f) => f.trim()).filter(Boolean);
}

/** Lo que una frase explica, o vacío si es saludo, pregunta, relleno o despedida. */
function parteQueExplica(frase: string): string {
  if (/\?\s*$/.test(frase) || frase.startsWith('¿')) return '';
  let f = frase.replace(/^[¡!\s]+/, '');
  for (let antes = ''; antes !== f; ) {
    antes = f;
    for (const arranque of ARRANQUES_DE_RELLENO) f = f.replace(arranque, '').replace(/^[¡!\s]+/, '');
  }
  if (FRASES_DE_RELLENO.some((rx) => rx.test(f))) return '';
  return (f.match(/\p{L}/gu) ?? []).length >= 12 ? f : '';
}

/** Palabras que mira la ventana de `posicionDeTratamiento` (la expresión más larga del clasificador tiene 4). */
const VENTANA_TRATAMIENTO = 5;

/**
 * dónde (en caracteres de `n`, ya normalizado) empieza la primera mención del servicio
 * `id` del clasificador: la primera palabra en la que una ventana corta lo reconoce al terminar, y dentro de ella la
 * palabra más cercana desde la que se sigue reconociendo. `Infinity` si solo sale de la frase entera (una regla de
 * conjunto del clasificador).
 */
function posicionDeTratamiento(n: string, id: string): number {
  const palabras = n.split(' ');
  const reconoce = (desde: number, hasta: number) => tratamientosEn(palabras.slice(desde, hasta + 1).join(' ')).includes(id);
  for (let fin = 0; fin < palabras.length; fin++) {
    const desde = Math.max(0, fin - VENTANA_TRATAMIENTO + 1);
    if (!reconoce(desde, fin)) continue;
    let inicio = fin;
    while (inicio > desde && !reconoce(inicio, fin)) inicio -= 1;
    return palabras.slice(0, inicio).reduce((s, p) => s + p.length + 1, 0);
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * Los temas de una frase que explica algo, en el orden en que la frase los nombra: los de la biblioteca y los otros
 * tratamientos del clasificador. antes los otros iban siempre detrás, y «Te comparto la
 * información de alfavit; en la asesoría el profesional…» elegía el audio de la asesoría.
 */
function temasDeFrase(frase: string): string[] {
  const n = normalizarClasificador(frase);
  const hallados: { tema: string; en: number }[] = [];
  for (const [tema, rx] of Object.entries(PATRON_TEMA)) {
    const en = n.search(rx);
    if (en >= 0) hallados.push({ tema, en });
  }
  const asesoria = n.indexOf('asesoria');
  if (asesoria >= 0 && EXPLICA_ASESORIA.test(n)) hallados.push({ tema: 'asesoria', en: asesoria });
  const ubicacion = n.search(UBICACION);
  if (ubicacion >= 0) hallados.push({ tema: 'ubicacion', en: ubicacion });
  for (const otro of tratamientosEnOrden(frase).filter((t) => !TRATAMIENTOS_DE_LA_BIBLIOTECA.has(t))) {
    hallados.push({ tema: otro, en: posicionDeTratamiento(n, otro) });
  }
  // Orden estable: a igual posición, primero el de la biblioteca (se añadieron antes).
  return hallados.sort((a, b) => a.en - b.en).map((h) => h.tema);
}

/**
 * lo que explica una respuesta, para decidir si lleva voz y qué audio de la biblioteca
 * le corresponde. Pura y por código: quita el aviso de datos, los enlaces, las preguntas, los saludos, el
 * relleno y las despedidas; lo que queda se mide y se mira qué explica (un servicio, la asesoría o cómo
 * llegar). Sin nada de eso, o por debajo de `VOZ_MIN_CARACTERES_CONTENIDO`, no lleva voz.
 */
export function contenidoDe(texto: string | null | undefined): ContenidoDeRespuesta {
  const partes = frasesDe(texto ?? '').map(parteQueExplica).filter(Boolean);
  const temas = [...new Set(partes.flatMap(temasDeFrase))];
  const explicacion = partes.join(' ');
  return { explicacion, temas, conVoz: temas.length > 0 && explicacion.length >= VOZ_MIN_CARACTERES_CONTENIDO, frases: partes };
}

/**
 * el tema de la biblioteca que explica la respuesta, o `null`. Es el PRIMER tema que explica (si lo
 * primero es otro servicio, ninguno) y la respuesta tiene que llevar voz por su contenido (`conVoz`).
 */
export function temaDeBiblioteca(texto: string | null | undefined): TemaBiblioteca | null {
  const c = contenidoDe(texto);
  const primero = c.temas[0];
  return c.conVoz && primero && primero in TEMAS_BIBLIOTECA ? (primero as TemaBiblioteca) : null;
}

/** Pares de palabras seguidas (normalizadas, sin marcadores de seudonimización). */
function paresDePalabras(texto: string): Set<string> {
  const palabras = normalizarClasificador(texto).replace(/\bx[a-z]+x\b/g, ' ').replace(/[.$%]/g, ' ').split(/\s+/).filter((p) => p.length > 1);
  const pares = new Set<string>();
  for (let i = 0; i + 1 < palabras.length; i++) pares.add(`${palabras[i]} ${palabras[i + 1]}`);
  return pares;
}

/**
 * prefijo del flag con las huellas de lo que explicó la respuesta de un turno
 * (`explica:<h1>.<h2>…`, 8 hexadecimales por frase). Lo anota `Voz.notaDelTurno` en cada turno con respuesta mientras
 * la voz o la biblioteca están encendidas: las respuestas del MOTOR no entran en el historial del modelo, y sin esto
 * dos «¿dónde quedan?» daban dos notas de voz iguales. Solo huellas, nunca el texto (la base no guarda mensajes).
 */
export const PREFIJO_EXPLICA = 'explica:';

/** Una frase normalizada para su huella (sin tildes, mayúsculas, puntuación ni marcadores de seudonimización). */
function normalParaHuella(frase: string): string {
  return normalizarClasificador(frase).replace(/\bx[a-z]+x\b/g, ' ').replace(/[.$%]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** La huella de cada frase que explica algo (8 hexadecimales del sha256 de la frase normalizada) y su largo. */
export function huellasDeExplicacion(texto: string | null | undefined): { huella: string; largo: number }[] {
  return contenidoDe(texto)
    .frases.map(normalParaHuella)
    .filter(Boolean)
    .map((f) => ({ huella: createHash('sha256').update(f).digest('hex').slice(0, 8), largo: f.length }));
}

/**
 * El flag `explica:…` de una respuesta, o `null` si no explica ningún tema (un servicio, la asesoría o cómo
 * llegar): lo que no explica nada nunca lleva audio, y su huella no hace falta (el aviso de un adjunto, el relleno).
 */
export function flagDeExplicacion(texto: string | null | undefined): string | null {
  if (contenidoDe(texto).temas.length === 0) return null;
  const huellas = [...new Set(huellasDeExplicacion(texto).map((h) => h.huella))];
  return huellas.length ? `${PREFIJO_EXPLICA}${huellas.join('.')}` : null;
}

/** Las huellas que llevan unos flags `explica:…`. */
export function huellasDeFlags(flags: readonly string[]): Set<string> {
  return new Set(flags.filter((f) => f.startsWith(PREFIJO_EXPLICA)).flatMap((f) => f.slice(PREFIJO_EXPLICA.length).split('.')).filter((h) => /^[0-9a-f]{8}$/.test(h)));
}

/**
 * ¿repite `texto` lo que ya se explicó en la conversación (`vistas`, huellas de turnos enviados)?
 * Sí si al menos `VOZ_UMBRAL_REPETICION` de lo que explica (medido en caracteres) son frases que ya se dijeron igual.
 */
export function repiteExplicacion(texto: string, vistas: ReadonlySet<string>): boolean {
  const huellas = huellasDeExplicacion(texto);
  const total = huellas.reduce((s, h) => s + h.largo, 0);
  if (total === 0 || vistas.size === 0) return false;
  return huellas.filter((h) => vistas.has(h.huella)).reduce((s, h) => s + h.largo, 0) / total >= VOZ_UMBRAL_REPETICION;
}

/**
 * ¿repite `texto` algo que ya se le envió en la conversación (`anteriores`)? Se compara lo que
 * explica (sin saludo ni relleno; si no explica nada, el texto entero): si al menos `VOZ_UMBRAL_REPETICION` de
 * sus pares de palabras ya estaban en un mismo mensaje anterior, es una repetición y no lleva audio.
 */
export function repiteTexto(texto: string, anteriores: readonly string[]): boolean {
  const propio = paresDePalabras(contenidoDe(texto).explicacion || texto);
  if (propio.size === 0) return false;
  return anteriores.some((anterior) => {
    const otro = paresDePalabras(anterior);
    let comunes = 0;
    for (const par of propio) if (otro.has(par)) comunes += 1;
    return comunes / propio.size >= VOZ_UMBRAL_REPETICION;
  });
}

/**
 * (medido en producción): la dirección del negocio escrita como la escriben el modelo y el cerebro
 * («Calle 1 # 2-3», «Cl 125 #17-21», «Cll 125 No. 17 - 21», «calle 125 N° 17-21»…). Antes solo se protegía
 * tal cual DATOS_NEGOCIO.direccion: con otra forma, la seudonimización la tomaba por una dirección personal y la
 * frase entera desaparecía de la nota de voz («Estamos ubicados en…» → solo «¿Te ayudo a agendar tu
 * asesoría?»). SOLO con el número exacto del negocio (sale de DATOS_NEGOCIO.direccion, su único dueño): otra
 * dirección («Calle 80 # 10-20», «Calle 125 # 17-22») sigue siendo personal y se quita.
 */
function direccionDelNegocio(): RegExp {
  const [, via, placa, casa] = /(\d+)\s*#\s*(\d+)\s*-\s*(\d+)/.exec(DATOS_NEGOCIO.direccion) ?? [];
  if (!via || !placa || !casa) return new RegExp(escapar(DATOS_NEGOCIO.direccion), 'gi');
  return new RegExp(String.raw`\b(?:calle|cll|cl)\.?\s*${via}\s*(?:#|n[oº°]\.?|n[uú]mero)\s*${placa}\s*(?:-|\s)\s*${casa}(?!\d)(?!\s*,?\s*(?:sur|norte|este|oeste|apto|apartamento|apt|interior|int|torre|casa|bloque|piso|oficina|of|local)\b)`, 'giu');
}
/** Cómo se lee en voz: «Calle 125 número 17-21».: la dirección publicada en «Datos del negocio», en caliente. */
function direccionEnVoz(): string {
  return DATOS_NEGOCIO.direccion.replace(/,.*$/, '').replace(/^Cl\.\s*/i, 'Calle ').replace(/#\s*/, 'número ').replace(/\s*-\s*/, '-');
}

/** Datos públicos del negocio que no son del cliente (se protegen de la seudonimización).: en caliente. */
const PUBLICOS = (): readonly { patron: RegExp; voz: string }[] => [
  { patron: direccionDelNegocio(), voz: direccionEnVoz() },
  { patron: new RegExp(escapar(DATOS_NEGOCIO.nombre), 'gi'), voz: DATOS_NEGOCIO.nombre },
  // la seudonimización tomaba «Soy» (de «Soy el asistente virtual…») por un nombre y «conjunto de
  // servicios…» por un conjunto residencial (una dirección): la voz decía «¡Hola! el asistente virtual…» y se saltaba la
  // explicación del Plan total, que salía aparte por escrito (texto y audio a la vez).
  { patron: /\b[Ss]oy\s+(?:el|la|tu)\s+asistente\s+virtual\b/gu, voz: '' },
  { patron: /\bconjunto\s+de\s+(?:servicios|tratamientos|t[eé]cnicas|productos|inyectables)\b/giu, voz: '' },
];

/**
 * El texto que se le manda a ElevenLabs TTS a partir de una respuesta para la
 * cliente. Sin el aviso de datos (lleva un enlace y ya va por escrito), sin
 * enlaces ni emojis, sin el nombre del cliente (ni ninguno de `nombres`) y
 * sin ninguna frase con otro dato personal (teléfono, correo, documento,
 * fecha, dirección que no sea la del negocio). Los pesos se leen como pesos.
 * Vacío si no queda nada que decir.
 */
export function textoParaVoz(texto: string, nombres: readonly (string | null | undefined)[]): string {
  let t = texto.normalize('NFC').replace(avisoDatos(), '');
  // A11b: las viñetas fuera ANTES de quitar frases con datos (quitarFrasesConMarcador une las líneas con espacios).
  t = t.replace(/^[ \t]*(?:[-•*·]|\d{1,2}[.)])[ \t]+/gmu, '');
  t = t.replace(/\s*(?:https?:\/\/|www\.)\S+/gi, '');
  // Un emoji entre dos frases («Avanzada ✨ Será…») deja un punto: la voz hace la pausa.
  t = t.replace(/(?<=\p{L})[ \t]*[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]+[ \t]+(?=\p{Lu})/gu, '. ');
  t = t.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu, '');
  // «Estimado/a» (tono formal) no se puede leer en voz alta; el negocio habla en femenino («bienvenida»).
  t = t.replace(/\bEstimado\/a\b/g, 'Estimada');
  // Lo público del negocio, apartado con marcas sin letras: la seudonimización no lo toca.
  const apartados: string[] = [];
  for (const { patron, voz } of PUBLICOS()) {
    t = t.replace(patron, (encontrado) => {
      apartados.push(voz === '' ? encontrado : voz);
      return `§${apartados.length - 1}§`;
    });
  }
  const validos = nombres.filter((n): n is string => typeof n === 'string' && n.trim().length > 0);
  // [NOMBRE] fuera con su coma (restaurar sin nombre); una frase con cualquier otro marcador, fuera entera.
  t = quitarFrasesConMarcador(restaurar(seudonimizar(t, validos).texto, {}));
  t = t.replace(/§(\d+)§/g, (_m, i: string) => apartados[Number(i)] ?? '');
  t = t.replace(/\$\s?(\d{1,3})\.000(?!\.?\d)/g, '$1 mil pesos').replace(/\$\s?(\d{1,3}(?:\.\d{3})+|\d+)/g, '$1 pesos').replace(/\b(\d{1,2}):00\s?a\.\s?m\.(?=\s+\p{Lu})/gu, '$1 de la mañana.').replace(/\b([1-6]):00\s?p\.\s?m\.(?=\s+\p{Lu})/gu, '$1 de la tarde.').replace(/\b(\d{1,2}):00\s?a\.\s?m\./g, '$1 de la mañana').replace(/\b([1-6]):00\s?p\.\s?m\./g, '$1 de la tarde').replace(/\b(\d{1,2}):30\b/g, '$1 y media');
  t = t.replace(/\*\*|__/g, '').replace(/^#+\s/gm, '');
  return t
    .split('\n')
    // (E22): el modelo escribe opciones una por línea; la voz no lee «guion» ni «uno punto».
    .map((l) => l.replace(/^\s*(?:[-•*·]|\d{1,2}[.)])\s+/u, '').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([.,;:!?])/g, '$1').replace(/^[\s,;:.]+/, '').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function escapar(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * ¿Es un OGG con Opus mono? Es lo que WhatsApp exige a una nota de voz. Mira
 * la cabecera del contenedor (`OggS`) y la del flujo Opus (`OpusHead`, cuyo
 * byte 9 es el número de canales).
 */
export function esOggOpusMono(audio: Uint8Array): boolean {
  const b = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
  if (b.length < 47 || b.toString('latin1', 0, 4) !== 'OggS') return false;
  const i = b.indexOf('OpusHead', 0, 'latin1');
  if (i < 0 || i > 512 || i + 9 >= b.length) return false;
  return b[i + 9] === 1;
}

/**
 * Duración de un OGG/Opus en segundos: la posición del último paquete
 * (granule position de la última página) entre 48.000 (Opus siempre cuenta a
 * 48 kHz). `null` si no es un OGG legible.
 */
export function duracionOggSegundos(audio: Uint8Array): number | null {
  const b = Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength);
  if (b.length < 27 || b.toString('latin1', 0, 4) !== 'OggS') return null;
  let i = b.lastIndexOf('OggS', b.length - 27, 'latin1');
  while (i > 0 && b[i + 4] !== 0) i = b.lastIndexOf('OggS', i - 1, 'latin1');
  if (i < 0 || i + 14 > b.length) return null;
  const granulo = b.readBigInt64LE(i + 6);
  if (granulo <= 0n) return null;
  return Number(granulo) / 48_000;
}

/**
 * Segundos de audio que se cuentan contra el tope de STT antes de mandarlo:
 * la duración real si es un OGG; si no, una estimación por lo alto (16 kbit/s,
 * menos que cualquier formato de voz habitual: cuenta de más, nunca de menos).
 */
export function segundosEstimados(audio: Uint8Array): number {
  const real = duracionOggSegundos(audio);
  return Math.max(1, Math.ceil(real ?? audio.byteLength / 2_000));
}

// ───────────────────── C-06 y C-07 de A-AND ─────────────────────

/**
 * C-07: se respeta «no me mandes audios» (sin voz en esa conversación) y «mándame
 * un audio» (la siguiente respuesta con contenido va en voz). Flags del turno: `voz:no` y `voz:si`.
 */
export const FLAG_VOZ_NO = 'voz:no';
export const FLAG_VOZ_SI = 'voz:si';
/** El turno lleva la voz porque el cliente la pidió (CasosTurno salta la cuenta de AGENTE_VOZ_CADA). */
export const FLAG_VOZ_FORZADA = 'voz_forzada';
export { preferenciaDeAudio, soloPreferenciaDeAudio } from '../motor/preferencia-audio';

/**
 * La preferencia de la conversación desde sus turnos (del más nuevo al más viejo): un `voz:no` sin un `voz:si` después
 * es «no»; un `voz:si` sin una nota de voz enviada después es «sí» (pendiente); si no, `null`. Pura.
 */
export function preferenciaDeLaConversacion(filas: readonly { flags: readonly string[] | null }[], pasoVozEnviada = 'voz_enviada'): 'no' | 'si' | null {
  let salioVoz = false;
  for (const fila of filas) {
    const flags = fila.flags ?? [];
    if (flags.includes(FLAG_VOZ_NO)) return 'no';
    if (flags.includes(FLAG_VOZ_SI)) return salioVoz ? null : 'si';
    if (flags.includes(pasoVozEnviada)) salioVoz = true;
  }
  return null;
}

/**
 * C-06: cuando sale la nota de voz, va solo el audio; lo que no puede ir en audio (un enlace, el aviso de
 * datos) sigue en texto. Las frases de la respuesta con un enlace, en su orden, o `null` si no hay ninguna. Pura.
 */
export function textoFueraDelAudio(respuesta: string): string | null {
  const conEnlace = respuesta
    .split(/\n{2,}/)
    .flatMap((parrafo) => parrafo.split(/(?<=[.!?…])\s+(?=\S)/u))
    .map((f) => f.trim())
    .filter((f) => /https?:\/\/\S+/.test(f) || f.includes(avisoDatos()));
  return conEnlace.length ? [...new Set(conEnlace)].join('\n\n') : null;
}

// ─────────────────────: lo que la nota de voz no dice ─────────────────────

/**
 * (F1): la respuesta salió como nota de voz y, además, en texto completo (la voz quitó frases con datos). Flag del
 * turno, puesto al decidir: `CasosTurno.ejecutar` envía el texto detrás del audio. Sin este flag, solo el audio (C-06).
 */
export const FLAG_VOZ_CON_TEXTO = 'voz:con_texto';

/** Una fecha o una hora: lo esencial de una oferta de horarios o del resumen de una cita (sobre el texto sin tildes). */
const FECHA_U_HORA =
  /\b\d{1,2}:\d{2}\b|\b\d{1,2}\s?(?:a|p)\.?\s?m\b|\b\d{1,2}\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b|\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo)\s+\d{1,2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/;

/** Minúsculas, sin tildes y sin signos: para ver si una frase está dentro de lo que dice la voz. */
function comparable(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
/** Los pares de palabras seguidas de un texto `comparable` (o su única palabra). */
function trozos(texto: string): string[] {
  const p = texto.split(' ').filter(Boolean);
  return p.length < 2 ? p : p.slice(1).map((x, i) => `${p[i]} ${x}`);
}
/** Parte de los pares de palabras de una frase que tiene que estar en el audio para darla por dicha. ESTIMACIÓN. */
const VOZ_PARTE_DICHA = 0.6;

/** Las frases de una respuesta como las lee el cliente (por líneas y por punto seguido de mayúscula), sin enlaces ni el aviso de datos. */
function frasesDeLaRespuesta(texto: string): string[] {
  return texto
    .normalize('NFC')
    .replace(avisoDatos(), '\n')
    .replace(/\s*(?:https?:\/\/|www\.)\S+/gi, '')
    .split(/\n+|(?<=[.!?…])\s+(?=[¡¿"«(]?\p{Lu})/u)
    .map((f) => f.trim())
    .filter(Boolean);
}

/**
 *: desde C-06 la respuesta a una nota de voz sale SOLO en audio, y
 * `textoParaVoz` quita toda frase con un dato (fechas, horas, teléfonos, correos, documentos) sin que nada la mande por
 * escrito. Las frases de `texto` (la respuesta que leeríal cliente) que no están en `voz` (lo que dirá el audio) y
 * tenían algo que decir (no solo el nombre del cliente o un emoji), y si alguna lleva una fecha o una hora
 * (`esencial`: horarios ofrecidos, resumen de la cita). Las frases con un enlace o el aviso de datos no cuentan: ya salen
 * por escrito (`textoFueraDelAudio`). Pura.
 */
export function fueraDeLaVoz(texto: string, voz: string, nombres: readonly (string | null | undefined)[]): { frases: string[]; esencial: boolean } {
  const dicho = new Set(trozos(comparable(voz)));
  const palabrasDeNombres = new Set(
    nombres.flatMap((n) => (typeof n === 'string' ? comparable(n).split(' ') : [])).filter((p) => p.length > 1),
  );
  const frases = frasesDeLaRespuesta(texto).filter((frase) => {
    // La frase sola, como la diría la voz: si casi todos sus pares de palabras están en el audio, se dijo (la voz retoca
    // poco dentro de una frase: «Cl.» → «Calle», el barrio). Una frase quitada entera da vacío y no se dijo.
    // la voz va reescrita para hablarse (números en palabras, muletilla): la frase se compara tal como la diría la
    // voz sintética o, sin reescribir, como la deja `textoParaVoz`; basta que una de las dos forme parte del audio.
    const sola = textoParaVoz(frase, nombres);
    for (const propios of [trozos(comparable(textoParaHablar(sola))), trozos(comparable(sola))]) {
      if (propios.length && propios.filter((p) => dicho.has(p)).length / propios.length >= VOZ_PARTE_DICHA) return false;
    }
    const resto = comparable(frase).split(' ').filter((p) => p && !palabrasDeNombres.has(p));
    return resto.length >= 2 || resto.some((p) => /\d/.test(p));
  });
  return { frases, esencial: frases.some((f) => FECHA_U_HORA.test(f.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase())) };
}

/**
 * (F2) (F4): el texto de una respuesta del historial del modelo (seudonimizado) para reenviarlo por escrito:
 * con `nombre` en el marcador del nombre (sin él, el marcador se va con su coma) y sin las frases con otro marcador. Una
 * respuesta que empieza por el nombre («[NOMBRE], estamos en…») también vale (antes, IA28 la daba por vacía). `null` si
 * no queda nada. Pura.
 */
export function textoParaReenviar(seudonimizado: string | null | undefined, nombre: string | null = null): string | null {
  // Una entrada que empieza por un marcador que no es el nombre («[nota de voz]», lo omitido) no es un texto que reenviar.
  if (!seudonimizado || /^\[(?!NOMBRE\])/i.test(seudonimizado.trim())) return null;
  return quitarFrasesConMarcador(restaurar(seudonimizado, nombre ? { '[NOMBRE]': nombre } : {})).trim() || null;
}
