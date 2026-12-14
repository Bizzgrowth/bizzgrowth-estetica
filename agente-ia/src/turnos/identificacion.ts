/*
 * ─── S3c · Identificación como asistente virtual en el primer mensaje) ──────────────────────
 *
 *: «Los agentes deberán identificarse ante los usuarios como asistente virtual o sistema de
 * inteligencia artificial de EL CLIENTE». AGN había quitado «asistente virtual» del saludo
 * del primer mensaje (solo lo decía si el cliente lo preguntaba). S3c lo devuelve: el primer mensaje de la conversación
 * lo dice siempre, lo escriba el motor, el modelo del camino actual o el cerebro con herramientas. Si el texto ya lo dice
 * (la respuesta de identidad, la identificación tras una asesora), no se toca.
 * Sandbox (casos 07 y 08): una sola vez por conversación (o al volver tras un tiempo largo; lo decide
 * casos-turno con `identificarse`), con el texto del CRM (`ajustes.textoIdentificacion`) si lo hay y sin emojis en una urgencia.
 */
import { DATOS_NEGOCIO } from '../motor/negocio';
import { normalizar } from '../motor/salida';
import { sinEmojis } from './formato';

/** ¿El texto dice que es un asistente virtual / IA? (la misma que pide la respuesta de identidad). Normalizado. */
export const SE_IDENTIFICA = /\b(asistente virtual|asistente digital|inteligencia artificial|virtual assistant|chatbot|bot)\b|\bsoy (una |un )?ia\b/;

/**
 * Cuando el primer mensaje no empieza con un saludo: una línea propia delante (o detrás, en una urgencia). Es el texto por
 * defecto: si el CRM tiene `ajustes.textoIdentificacion`, va ese (`textoDeIdentificacion`). Sandbox: neutro
 * (sin tú ni usted, sirve con cualquier tono) y sin emoji (también sale en una crisis).
 */
export const LINEA_IDENTIFICACION = `Este chat lo atiende el asistente virtual de ${DATOS_NEGOCIO.nombre}.`;
export const LINEA_IDENTIFICACION_EN = `This chat is answered by the virtual assistant of ${DATOS_NEGOCIO.nombre}.`;

/**
 * (reuniones del 18 y: «Clara, la asistente de…»): con el nombre propio que el negocio puso en
 * Comportamiento, la frase y la línea lo llevan y siguen diciendo que es la asistente virtual. Sin artículo
 * («Soy Clara, asistente virtual…»): sirve con cualquier nombre. Sin nombre, las de siempre. Pura.
 */
export function fraseIdentificacion(nombre: string | null | undefined, idioma: 'es' | 'en' = 'es', negocio: string = DATOS_NEGOCIO.nombre): string {
  const n = nombre?.trim();
  if (!n) return idioma === 'en' ? `I'm the virtual assistant of ${negocio}.` : `Soy el asistente virtual de ${negocio}.`;
  return idioma === 'en' ? `I'm ${n}, the virtual assistant of ${negocio}.` : `Soy ${n}, asistente virtual de ${negocio}.`;
}
/** `negocio`, el nombre de «Datos del negocio» del CRM (sin él, el de siempre). */
export function lineaIdentificacion(nombre: string | null | undefined, idioma: 'es' | 'en' = 'es', negocio: string = DATOS_NEGOCIO.nombre): string {
  const n = nombre?.trim();
  if (!n) return idioma === 'en' ? `This chat is answered by the virtual assistant of ${negocio}.` : `Este chat lo atiende el asistente virtual de ${negocio}.`;
  return idioma === 'en' ? `This chat is answered by ${n}, the virtual assistant of ${negocio}.` : `Este chat lo atiende ${n}, asistente virtual de ${negocio}.`;
}

/**
 * La identificación que publica el negocio en el CRM (`ajustes.textoIdentificacion`; el CRM exige que diga «inteligencia
 * artificial»), o `null` si está vacía. En inglés, siempre la del código (la del CRM está en español). Pura.
 */
export function textoDeIdentificacion(ajustes: { textoIdentificacion?: string | null } | null | undefined, idioma: 'es' | 'en' = 'es'): string | null {
  const t = ajustes?.textoIdentificacion?.trim();
  return t && idioma !== 'en' ? t : null;
}

/** El primer párrafo (o la primera frase) es un saludo: «¡Hola, buenos días! …», «Buenas tardes», «Qué gusto…», «Hello». */
const SALUDO = /^\W*(?:hola|holi|buen[oa]s?|que gusto|bienvenid|te damos la bienvenida|hello|hi|good (?:morning|afternoon|evening))\b/;
/**
 * La primera frase de saludo de un texto de un solo párrafo («¡Hola! 🌸 ¿En qué te ayudo?» → «¡Hola!»). R16 (caso fijo 7 con el
 * modelo real: «…mañana martes 17 de noviembre a las 9:00 a. Soy el asistente virtual… m., para la asesoría…»): termina en
 * un signo que cierra la frase (detrás, una mayúscula, un signo de apertura, un emoji o el final), no en el punto de «a. m.».
 */
const PRIMERA_FRASE = /^(\s*[^\n]*?[.!?])(?=\s+[\p{Lu}¿¡\p{Extended_Pictographic}]|\s*$)/u;
/**
 * Un saludo seguido de coma que sigue en la misma frase («Hola, el masaje relajante vale…», «Buenas tardes, con gusto…»).
 * Antes la identificación iba detrás de toda esa primera frase y quedaba a mitad del párrafo («…para soltar el estrés.
 * Soy Alma, asistente virtual… También hay paquete…»); ahora va pegada al saludo: «Hola, soy Alma, asistente virtual de
 * Serena Spa. El masaje relajante vale…». Sin «¡» delante (su «!» de cierre quedaría suelto).
 */
const SALUDO_CON_COMA = /^(\s*(?:hola|holi|buen[oa]s(?:\s+(?:d[ií]as|tardes|noches))?|hello|hi)(?:[ ,]+buen[oa]s(?:\s+(?:d[ií]as|tardes|noches))?)?)\s*,\s+(?=\S)/iu;
/** La primera letra en mayúscula (tras signos de apertura o un emoji). Pura. */
const conMayuscula = (t: string) => t.replace(/^([^\p{L}\p{N}]*)(\p{L})/u, (_, antes: string, letra: string) => `${antes}${letra.toUpperCase()}`);

export function seIdentifica(texto: string): boolean {
  return SE_IDENTIFICA.test(normalizar(texto));
}

/**
 * El texto con la identificación de asistente virtual, salvo que ya la tenga. Con un saludo al principio, la
 * frase va detrás de él (en su mismo párrafo); si no, una línea propia delante. `urgente` (riesgo vital, urgencia
 * médica): la línea va DETRÁS, para que la ayuda sea lo primero que lee. Pura.
 */
export function conIdentificacion(texto: string, opciones: { idioma?: 'es' | 'en'; urgente?: boolean; delCrm?: string | null; nombre?: string | null; negocio?: string } = {}): string {
  if (!texto.trim() || seIdentifica(texto)) return texto;
  const en = opciones.idioma === 'en';
  const crm = en ? null : opciones.delCrm?.trim() || null;
  // con el nombre de la asistente (Comportamiento), si el negocio no escribió su propio texto de identificación.
  const linea = crm ?? lineaIdentificacion(opciones.nombre, en ? 'en' : 'es', opciones.negocio);
  // Sandbox (casos 07 y 08): en una crisis o una urgencia, ningún emoji (tampoco en el texto del CRM).
  if (opciones.urgente) return `${texto.trimEnd()}\n\n${sinEmojis(linea)}`;
  const frase = crm ?? fraseIdentificacion(opciones.nombre, en ? 'en' : 'es', opciones.negocio);
  const corte = texto.indexOf('\n\n');
  const primero = corte >= 0 ? texto.slice(0, corte) : texto;
  if (SALUDO.test(normalizar(primero))) {
    const conComa = crm ? null : SALUDO_CON_COMA.exec(primero);
    if (conComa) {
      const presentacion = en ? frase : frase.replace(/^Soy /, 'soy ');
      return `${conComa[1]!.trimStart()}, ${presentacion} ${conMayuscula(primero.slice(conComa[0].length))}${corte >= 0 ? texto.slice(corte) : ''}`;
    }
    if (corte >= 0) return `${primero.trimEnd()} ${frase}${texto.slice(corte)}`;
    const m = PRIMERA_FRASE.exec(texto);
    if (m && m[1]!.trim().length < texto.trim().length) return `${m[1]!.trimEnd()} ${frase}${texto.slice(m[1]!.length)}`;
    return `${texto.trimEnd()} ${frase}`;
  }
  return `${linea}\n\n${texto}`;
}

/*
 * R9 (C15, C24, AB11: «¡Buenas noches! ¿Cómo vas? Soy el asistente virtual… / Gracias por escribirnos a Negocio Ejemplo… /
 * Gracias por contarme 🌸 / Como se trata de una persona menor de edad…»): el saludo del primer mensaje delante de un texto
 * fijo que ya empieza agradeciendo («Gracias por contarme») apilaba tres saludos. Se queda el saludo de la franja, la
 * identificación y el texto fijo entero; sobran la bienvenida del negocio («Gracias por escribirnos…», «Te damos la
 * bienvenida…») y la pregunta de cortesía («¿Cómo vas?», «¿Cómo estás?», «Espero que estés muy bien.»), que además suena
 * fuera de lugar ante una menor, un síntoma o el embarazo. Sin «Gracias por contarme» en el cuerpo, igual. Pura.
 */
const BIENVENIDA_DE_LA_NEGOCIO =
  /[ \t]*(?:Gracias por (?:escribirnos|comunicarte con|contactarnos)|Te damos la bienvenida|Qué gusto saludarte desde|Bienvenid[oa] a) [^.!?\n]*Negocio Ejemplo[^.!?\n]*[.!]?/u;
const GRACIAS_POR_CONTARME = /(?:^|\n)[ \t]*Gracias por contarme\b/u;
const CORTESIA = /[ \t]*(?:¿Cómo vas\?|¿Cómo estás\?|Espero que estés muy bien\.)/u;
export function sinSaludoApilado(texto: string): string {
  const m = GRACIAS_POR_CONTARME.exec(texto);
  if (!m) return texto;
  const antes = texto.slice(0, m.index);
  if (!BIENVENIDA_DE_LA_NEGOCIO.test(antes)) return texto;
  const limpio = antes.replace(BIENVENIDA_DE_LA_NEGOCIO, '').replace(CORTESIA, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return `${limpio}${texto.slice(m.index)}`.replace(/\n{3,}/g, '\n\n');
}

/** La marca del turno cuyo primer mensaje recibió la identificación por código. */
export const FLAG_IDENTIFICACION = 'identificacion_art15';
/** La misma marca, puesta por el agente con IA (cerebro con herramientas). */
export const FLAG_IDENTIFICACION_CEREBRO = 'cerebro:identificacion';

/**
 * La decisión del primer mensaje con la identificación (motor, camino del modelo o cerebro): riesgo vital y urgencia
 * médica con la línea DETRÁS. Sin respuesta o si no es el primer mensaje, igual. Pura.
 */
export function conIdentificacionDelPrimero<D extends { respuesta: string | null; motivo: string | null; flags: string[] }>(d: D, primero: boolean, idioma: 'es' | 'en' = 'es', delCrm: string | null = null, nombre: string | null = null, negocio?: string): D {
  if (!primero || !d.respuesta) return d;
  const urgente = d.motivo === 'riesgo_vital' || d.motivo === 'urgencia_grave' || d.flags.includes('riesgo_vital') || d.flags.includes('urgencia_grave');
  const respuesta = conIdentificacion(sinSaludoApilado(d.respuesta), { idioma, urgente, delCrm, nombre, ...(negocio ? { negocio } : {}) });
  // si el texto ya decía que es el asistente virtual, también queda la marca; sin ella, el mensaje siguiente se
  // volvía a identificar («Soy el asistente virtual con inteligencia artificial…» en el segundo o el tercer mensaje).
  if (respuesta === d.respuesta) return seIdentifica(respuesta) && !d.flags.includes(FLAG_IDENTIFICACION) ? { ...d, flags: [...d.flags, FLAG_IDENTIFICACION] } : d;
  return { ...d, respuesta, flags: [...d.flags, FLAG_IDENTIFICACION] };
}
