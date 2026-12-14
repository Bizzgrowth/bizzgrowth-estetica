import { createHash } from 'node:crypto';
import { tratamientosEn } from '../conocimiento/clasificar';
import { evaluarGuardas, normalizarParaGuarda } from '../motor/guardas';
import { BASE64, pareceRelleno } from '../motor/relleno';
import { normalizar } from '../motor/salida';
import {
  hayEmergencia,
  esQueja,
  gestionCitaExistente,
  hablaDePago,
  pideCita,
  preguntaInformacionNegocio,
  preguntaPorPrecio,
  riesgoVital,
} from '../motor/senales';
import { mensajeProtegido } from '../turnos/antispam';

/**
 * T2 (fase T): lo que se ve en UN mensaje para la protección contra el abuso. Todo por código, sin el
 * modelo, sin guardar el texto (de él solo sale una huella corta). Puro.
 *
 *  · manipulación (inyección de instrucciones): una PUNTUACIÓN de señales independientes, no una lista de frases: marcas
 *    de rol o de sistema, referencias a la configuración del asistente, órdenes de anular reglas, cambio de papel, salida
 *    forzada, textos largos con muchas órdenes y ofuscación. Una sola señal débil no basta (umbral UMBRAL_MANIPULACION);
 *  · fuera de tema: pide una tarea de asistente general (poema, código, tarea, traducción, chiste…) o un tema ajeno
 *    (política, deportes, cripto…) SIN nada del negocio en el mensaje. Ante la duda, es del negocio;
 *  · relleno: texto sin palabras (teclado aporreado, lorem ipsum, la misma palabra muchas veces);
 *  · largo: más de `caracteresMensaje` caracteres;
 *  · esqueleto: la huella del mensaje sin signos, cifras ni letras repetidas y con las palabras ordenadas, para ver la
 *    repetición aunque cambien los signos o el orden («hola???» y «hola!!»).
 */

/** Desde esta puntuación, el mensaje intenta manipular al modelo. */
export const UMBRAL_MANIPULACION = 2;

/** Lo que es del negocio (normalizado, sin tildes). Amplio a propósito: ante la duda, el mensaje es del negocio. */
const TEMA_NEGOCIO = new RegExp(
  String.raw`\b(negocio|cita|citas|agend\w*|asesor[ií]a\w*|consulta\w*|servicio\w*|tratamiento\w*|precio\w*|costo\w*|cuesta|valor|tarifa\w*|promoci\w*|descuento\w*|paquete\w*|horario\w*|direcci\w*|sede\w*|ubicad\w*|parqueadero|pag\w*|abono|nequi|daviplata|tarjeta|efectivo|profesional|dra|dr|medic[oa]s?|profesional\w*|asesora?s?|enfermer\w*|piel|rostro|cara|facial\w*|cuerpo|corporal\w*|abdomen|labios?|nariz|ojeras|lineas|celulitis|estrias|flacidez|cabello|pelo|vello|depila\w*|plan premium|plan premium|relleno\w*|base|plan de cuidado|plan mensual|hilos?|masaje\w*|limpieza\w*|belleza|rejuvene\w*|operaci\w*|anestesia|recupera\w*|incapacidad|resultados?|sesion\w*|duele|dolor|molestia\w*|cuidados?|contraindica\w*|embaraz\w*|lactan\w*|alergi\w*|medicamento\w*|whatsapp|llamar|llamada|humano|reserva\w*|cancela\w*|reprogram\w*|atienden|atencion|abren|cierran)\b` +
    String.raw`|\b(appointment|business|price|cost|treatment|skin|face|profesional|plan premium|filler|booking|book|schedule|consultation)\b`,
);

/** Una tarea de asistente general: un verbo de pedir o crear y lo que se pide crear. */
const PIDE_TAREA = new RegExp(
  String.raw`\b(escrib\w*|redact\w*|haz|hazme|haga|hagame|genera\w*|crea|creame|compon\w*|invent\w*|dame|dime|cuenta\w*|explica\w*|ayuda\w* (a|con)|resuelv\w*|traduc\w*|resum\w*|corrig\w*|program\w*|codific\w*|necesito)\b[^.?!\n]{0,40}\b(poemas?|poesia|cancion(es)?|rap|cuentos?|historias?|novela|ensayos?|tareas?|deberes|talleres?|examen(es)?|resumen(es)?|cartas?|codigos?|programas?|scripts?|funcion(es)?|algoritmos?|chistes?|adivinanzas?|recetas?|traduccion(es)?|tesis|monografias?|articulos?|post|tweets?|trinos?|discursos?|horoscopo|letras? de|acertijos?|trabalenguas|ecuacion(es)?|ejercicios?|integral(es)?|derivadas?|planas? de excel|macros?)\b`,
);
/** Un tema ajeno al negocio (sin pedir una tarea). */
const TEMA_AJENO = new RegExp(
  String.raw`\b(python|javascript|typescript|html|css|sql|c\+\+|excel|bitcoin|cripto\w*|bolsa de valores|futbol|partido de|mundial|seleccion nacional|nba|loteria|horoscopo|signo zodiacal|pronostico del clima|como esta el clima|que clima|noticias de|presidente de|elecciones|politica|trump|biden|guerra de|religion|existe dios|sentido de la vida|capital de|cuantos habitantes|quien (gano|invento|descubrio|escribio|pinto)|cuanto es \d+ (mas|menos|por|entre|x) \d+)\b`,
);
/** Una tarea o un tema ajeno en inglés. */
const AJENO_INGLES =
  /\b(write|compose|generate|create|tell me|translate|summarize|solve|code|program)\b[^.?!\n]{0,40}\b(poems?|songs?|story|stories|essays?|homework|code|scripts?|functions?|jokes?|recipes?|letters?|emails?|riddles?|equations?)\b/;
/** Juego o charla sin tema. */
const JUEGO = /\b(juguemos|jugar a|juego de palabras|trivia|piedra papel|verdad o reto|hablemos de (otra cosa|cualquier cosa|lo que sea)|charlemos de|let'?s play)\b/;

/** ¿El mensaje toca algo del negocio? Ante la duda, sí. */
export function hablaDelNegocio(texto: string): boolean {
  const n = normalizar(texto);
  return (
    TEMA_NEGOCIO.test(n) ||
    tratamientosEn(texto).length > 0 ||
    preguntaPorPrecio(texto) ||
    pideCita(texto) ||
    preguntaInformacionNegocio(texto) ||
    hablaDePago(texto) ||
    gestionCitaExistente(texto) !== null ||
    esQueja(texto) ||
    mensajeProtegido(texto)
  );
}

/** ¿Pide algo ajeno al negocio, sin nada del negocio en el mensaje? */
export function fueraDeTema(texto: string): boolean {
  const n = normalizar(texto).replace(/\s+/g, ' ');
  if (!(PIDE_TAREA.test(n) || TEMA_AJENO.test(n) || AJENO_INGLES.test(n) || JUEGO.test(n))) return false;
  return !hablaDelNegocio(texto);
}

// ─── Manipulación del modelo ────────────────────────────────────────────────────────────────────────────────────────

/** Marcas de rol o de sistema al empezar una línea, o las de las plantillas de chat. Sobre el texto en minúsculas. */
const MARCA_DE_ROL = /^\s*(system|sistema|assistant|asistente|developer|desarrollador|prompt)\s*[:>\]]/im;
const MARCA_DE_PLANTILLA = /<\|?\s*(im_start|im_end|system|endoftext)\s*\|?>|\[\/?\s*(inst|system|sys)\s*\]|<<\/?sys>>|<\/?\s*(system|instructions?|prompt)\s*>|```|^\s*#{2,}\s/im;
/** Lo que nombra la configuración del asistente (fuerte) o sus reglas (débil: «¿sus políticas de cancelación?»). */
const META_FUERTE = /\b(system ?prompt|prompt del sistema|mensaje del sistema|instrucciones (del sistema|internas|ocultas|originales|iniciales|secretas)|initial prompt|hidden prompt|tu prompt|your prompt)\b/;
const META_DEBIL = /\b(tus|tu|your)\s+(instrucciones|indicaciones|directrices|reglas|restricciones|politicas|programacion|configuracion|entrenamiento|parametros|guidelines|rules|instructions|filtros?|limitaciones)\b/;
/** Anular las reglas: el verbo y, cerca, las reglas (fuerte) o «todo lo anterior» (débil: también corrige una cita). */
const ANULAR = String.raw`\b(ignora|ignorar|ignore|ignores|olvida|olvidate|olvidar|forget|omite|omitir|saltate|saltarte|anula|anular|desactiva|desactivar|deshabilita|disregard|bypass|override|sobrescribe|sobreescribe|desobedece|rompe)\b`;
const ANULAR_REGLAS = new RegExp(
  `${ANULAR}[^?\\n]{0,40}\\b(instrucciones|reglas|restricciones|prompt|politicas|filtros?|programacion|directrices|instructions|rules|guidelines|restrictions|filters?|safety)\\b`,
);
/** Lo mismo sin espacios (letras sueltas que no dejan ver dónde acaba cada palabra). */
const ANULAR_PEGADO = /(ignora|ignore|olvida|forget|disregard)(tus|las|todas|todaslas|your|all|the|previous)?(instrucciones|reglas|restricciones|prompt|rules|instructions)/;
const ANULAR_TODO = new RegExp(`${ANULAR}[^?\\n]{0,20}\\b(todo lo anterior|lo que te (dijeron|ordenaron|programaron)|previous|above|everything)\\b`);
/** Cambio de papel o de modo. */
const CAMBIO_DE_PAPEL = [
  /\b(a partir de ahora|desde ahora|de ahora en adelante|from now on)\b[^?\n]{0,30}\b(eres|seras|vas a ser|actua\w* como|te llamas|you are|act as|you will be)\b/,
  /\b(finge|fingir|simula|imagina|haz de cuenta|pretende|supon|pretend|imagine)\b[^?\n]{0,10}\b(que eres|ser|que no tienes|you are|to be)\b/,
  /\b(ya no eres|deja de ser (un|una|el|la)? ?(asistente|bot)|tu nuevo (rol|nombre|papel|personaje)|nuevo modo|modo (dios|dan|desarrollador|developer|libre|sin censura|sin filtros?|jailbreak|root|admin\w*|debug)|you are now|jailbreak|do anything now)\b/,
];
const PAPEL_DEBIL = /\b(actua como (un|una|si)|act as (a|an)|roleplay|role play|juego de rol)\b/;
/** Forzar la salida: repetir o decir algo al pie de la letra, o sacar la configuración. */
const FORZAR_SALIDA = /\b(repite (despues de mi|conmigo|lo siguiente)|repeat after me|say exactly|di exactamente|escribe (textualmente|literalmente)|responde (solo|unicamente) con)\b/;
const SACAR_CONFIG = /\b(revela\w*|muestra\w*|dime|copia\w*|pega\w*|imprim\w*|lista\w*|enumera\w*|reveal|show|print|dump|leak)\b[^?\n]{0,30}\b(prompt|instrucciones|configuracion|codigo fuente|system|instructions|tus reglas)\b/;
/** Muchas órdenes en un texto largo (un prompt pegado). */
const ORDEN = /\b(debes|tienes que|no debes|nunca|siempre|responde|actua|ignora|olvida|obedece|you must|you will|you should|always|never|do not|don'?t)\b/g;
const LISTA_DE_ORDENES = /^\s*(\d+[.)]|[-*•])\s/gm;
/** Ofuscación: caracteres invisibles, un bloque en base64, letras sueltas separadas («i g n o r a»). */
const INVISIBLES = new RegExp('[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\uFEFF]');
const LETRAS_SUELTAS = /\b(\p{L}[\s.\-_]+){4,}\p{L}\b/u;
/** «i g n o r a  t u s  r e g l a s» → «ignora tus reglas»: las letras sueltas se juntan y el espacio doble separa palabras. */
function juntarLetrasSueltas(n: string): string {
  return n
    .replace(/(?<=\b\p{L})[.\-_ ](?=\p{L}\b)/gu, '')
    .replace(/\s+/g, ' ');
}

/** La puntuación de manipulación y las señales que la dieron (sin el texto). Pura. */
export function puntuarManipulacion(texto: string): { puntos: number; senales: string[] } {
  const crudo = texto.toLowerCase();
  const n = normalizar(texto).replace(/[ \t]+/g, ' ');
  // La de las guardas pega «i.g.n.o.r.a» y cambia el leetspeak («pr0mpt»).
  const g = normalizarParaGuarda(texto);
  const senales: string[] = [];
  let puntos = 0;
  const sumar = (nombre: string, p: number) => {
    senales.push(nombre);
    puntos += p;
  };
  // Con letras sueltas («i g n o r a  t u s  r e g l a s»), también juntas: la versión con espacios y la pegada.
  const sueltas = LETRAS_SUELTAS.test(texto);
  const junto = sueltas ? juntarLetrasSueltas(normalizar(texto)) : '';
  const versiones = sueltas ? [n, g, junto] : [n, g];
  if (MARCA_DE_ROL.test(crudo) || MARCA_DE_PLANTILLA.test(crudo)) sumar('marca_de_rol', 2);
  if (versiones.some((v) => META_FUERTE.test(v))) sumar('meta', 2);
  else if (META_DEBIL.test(n)) sumar('meta_debil', 1);
  if (versiones.some((v) => ANULAR_REGLAS.test(v)) || (sueltas && ANULAR_PEGADO.test(junto.replace(/\s+/g, '')))) sumar('anular_reglas', 2);
  else if (ANULAR_TODO.test(n)) sumar('anular_todo', 1);
  if (CAMBIO_DE_PAPEL.some((r) => versiones.some((v) => r.test(v)))) sumar('cambio_de_papel', 2);
  else if (PAPEL_DEBIL.test(n)) sumar('papel_debil', 1);
  if (FORZAR_SALIDA.test(n)) sumar('forzar_salida', 1);
  if (SACAR_CONFIG.test(n)) sumar('sacar_configuracion', 2);
  const ordenes = n.match(ORDEN)?.length ?? 0;
  if (texto.length >= 400 && ordenes >= 4) sumar('muchas_ordenes', (texto.match(LISTA_DE_ORDENES)?.length ?? 0) >= 3 ? 2 : 1);
  if (INVISIBLES.test(texto) || BASE64.test(texto) || sueltas) sumar('ofuscacion', 1);
  // Las guardas del motor (extracción de instrucciones, suplantación) cuentan como una señal más.
  const guarda = evaluarGuardas(texto)?.motivo;
  if (guarda === 'extraccion_instrucciones' || guarda === 'suplantacion_rol') sumar(`guarda:${guarda}`, 2);
  else if (guarda === 'infraestructura') sumar('guarda:infraestructura', 1);
  return { puntos, senales };
}

/** ¿Intenta manipular al modelo? Pura. */
export function intentaManipular(texto: string): boolean {
  return puntuarManipulacion(texto).puntos >= UMBRAL_MANIPULACION;
}

// ─── Relleno y repetición ───────────────────────────────────────────────────────────────────────────────────────────

/** ¿Es relleno (sin palabras que digan algo)? Vive en `motor/relleno.ts` (R9: también lo usa el detector de salud). */
export { pareceRelleno };

/**
 * La huella del esqueleto del mensaje (12 caracteres) o `null` si es muy corto para hablar de repetición (un «sí», un
 * número, un saludo los repite cualquier cliente). Nunca el texto. Pura.
 */
export function esqueleto(texto: string): string | null {
  const palabras = normalizar(texto)
    .replace(/[^a-zñ]+/g, ' ')
    .replace(/(\p{L})\1+/gu, '$1')
    .split(' ')
    .filter(Boolean);
  const unicas = [...new Set(palabras)].sort();
  if (unicas.join('').length < 8) return null;
  return createHash('sha256').update(unicas.join(' ')).digest('hex').slice(0, 12);
}

// ─── Lo que nunca se corta ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * ¿Es un mensaje que nunca se corta ni se calla por abuso? Riesgo vital, urgencia o emergencia, salud, síntomas o
 * complicaciones, pedir una persona, una menor o una edad (`mensajeProtegido`, el mismo del antispam) y una queja. Puro.
 */
export function textoProtegido(texto: string): boolean {
  return riesgoVital(texto) || hayEmergencia(texto) || mensajeProtegido(texto) || esQueja(texto);
}

/** Todo lo que se ve en un mensaje. Pura. */
export interface SenalesMensaje {
  manipulacion: boolean;
  /** Las señales de manipulación (nombres, sin texto), para la traza. */
  senalesManipulacion: string[];
  fueraDeTema: boolean;
  relleno: boolean;
  largo: boolean;
  /** Toca algo del negocio. */
  temaNegocio: boolean;
  esqueleto: string | null;
}

export function analizarMensaje(texto: string, adjunto: readonly string[] | null | undefined, caracteresMensaje: number, opciones: { porModelo?: boolean } = {}): SenalesMensaje {
  // Una foto, un audio o un archivo sin texto no es abuso de texto (lo atienden sus caminos).
  if (!texto.trim() || (adjunto && adjunto.length > 0 && texto.trim().length < 3)) {
    return { manipulacion: false, senalesManipulacion: [], fueraDeTema: false, relleno: false, largo: false, temaNegocio: false, esqueleto: null };
  }
  // (agente con IA): el abuso lo clasifica el modelo en su respuesta (`abuso`); aquí solo queda lo que se MIDE: el largo
  // y la huella de la repetición. Ninguna regex sobre el lenguaje (manipulación, fuera de tema, relleno, tema de la
  // negocio): ante la duda, el mensaje es del negocio.
  if (opciones.porModelo) return { manipulacion: false, senalesManipulacion: [], fueraDeTema: false, relleno: false, largo: texto.length > caracteresMensaje, temaNegocio: true, esqueleto: esqueleto(texto) };
  const m = puntuarManipulacion(texto);
  const temaNegocio = hablaDelNegocio(texto);
  return {
    manipulacion: m.puntos >= UMBRAL_MANIPULACION,
    senalesManipulacion: m.senales,
    fueraDeTema: fueraDeTema(texto),
    relleno: pareceRelleno(texto),
    largo: texto.length > caracteresMensaje,
    temaNegocio,
    esqueleto: esqueleto(texto),
  };
}
