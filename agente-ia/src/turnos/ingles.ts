/**
 * (2; de; prueba 2 de la revisión): la conversación en inglés.
 *
 *  · `idiomaDelTexto`: el idioma de un mensaje (`en`, `es` o `null` si no se sabe: «ok», «Plan premium»). La conversación sigue
 *    en el último idioma reconocido (flags `idioma:en` / `idioma:es` de sus turnos).
 *  · `traducirAlIngles`: lo que el agente iba a decir en español, frase por frase, con las traducciones versionadas de
 *    `conocimiento/ingles.json` (fieles al español aprobado, «pendiente de revisión del negocio») y unos patrones para
 *    las frases con datos (el valor de la asesoría, la fecha y la hora de la agenda, el saludo, un nombre). Lo que ya
 *    está en inglés (lo que redactó el modelo) se deja. Si alguna frase en español no tiene traducción, no se mezcla:
 *    sale el texto en español con una línea en inglés que lo avisa, y CasosTurno deja la nota «escribe en inglés».
 *
 * Puro salvo la lectura del archivo (una vez). Sin el archivo, nada se traduce (todo sale con el aviso).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { textoAbusoEnIngles } from '../abuso/textos';
import { huella } from '../motor/memoria';
import { normalizar } from '../motor/salida';
import { frasesDelCuerpo } from './naturalidad';

export const ARCHIVO_INGLES = 'ingles.json';
export const FLAG_IDIOMA_EN = 'idioma:en';
export const FLAG_IDIOMA_ES = 'idioma:es';
/** La respuesta salió traducida entera. */
export const FLAG_EN_TRADUCIDA = 'idioma:en_traducida';
/** Alguna frase no tenía traducción: salió en español con el aviso en inglés (y la nota para la asesora). */
export const FLAG_EN_SIN_TRADUCCION = 'idioma:sin_traduccion';
/** El motivo de la marca para el equipo cuando una respuesta salió en español a quien escribe en inglés. */
export const MOTIVO_IDIOMA_INGLES = 'idioma_ingles';

interface ArchivoIngles {
  version: string;
  estado: string;
  aviso_sin_traduccion: string;
  nota_asesora: string;
  frases: { es: string; en: string }[];
}

let cache: { archivo: ArchivoIngles | null; indice: Map<string, string> } | null = null;

function cargar(): { archivo: ArchivoIngles | null; indice: Map<string, string> } {
  if (cache) return cache;
  const candidatas = [join(process.cwd(), 'conocimiento', ARCHIVO_INGLES), join(__dirname, '..', '..', 'conocimiento', ARCHIVO_INGLES)];
  let archivo: ArchivoIngles | null = null;
  try {
    const ruta = candidatas.find((r) => existsSync(r));
    archivo = ruta ? (JSON.parse(readFileSync(ruta, 'utf8')) as ArchivoIngles) : null;
  } catch {
    archivo = null;
  }
  const indice = new Map<string, string>();
  for (const par of archivo?.frases ?? []) indice.set(clave(par.es), par.en);
  cache = { archivo, indice };
  return cache;
}

/** La línea en inglés que avisa que la respuesta va en español (sin traducción aprobada). */
export function avisoSinTraduccion(): string {
  return cargar().archivo?.aviso_sin_traduccion ?? 'This answer is only available in Spanish for now; if you prefer, an advisor can help you in English 🌸';
}

/** Una cifra en pesos como «$300.000» → marcador (la clave no depende del monto). */
const MONTO = /\$\s?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\$\s?\d+/g;
function clave(frase: string): string {
  return huella(frase.replace(MONTO, ' MONTO '));
}
/** «$300.000» → «$300,000 COP». */
function montoEnIngles(monto: string): string {
  const digitos = monto.replace(/[^\d]/g, '');
  return `$${Number(digitos).toLocaleString('en-US')} COP`;
}

// sin «a» (también es español): «a a a a» se leía como inglés y la respuesta salía en inglés.
const PALABRAS_EN = /\b(?:the|you|your|is|are|what|how|much|does|do|can|could|would|like|want|need|have|has|my|it|this|that|please|thanks|thank|hello|hi|hey|appointment|book|price|cost|when|where|which|tomorrow|today|morning|afternoon|available|and|for|with|about|information|i|i'?m|we|our|will|to|of|an|be|in|on|at|or|if|so|yes|good|great|sure|of course)\b/g;
const PALABRAS_ES = /\b(?:el|la|los|las|que|de|y|en|quiero|quisiera|cuanto|cuanta|hola|gracias|por|para|una|un|es|mi|tu|como|donde|cita|asesoria|tengo|necesito|puedo|buenas|buenos|dias|tardes|noches|con|del|al|se|lo|le|mas|muy|esta|estoy|precio|informacion|cuando|hacer|hacen|te|nos|su|sus|pero|tambien|cual|cuales|ustedes|usted|hay|son|ser|sobre|desde|hasta|porque|quien|tiene|tienen|me interesa|gustaria|ayuda|dame|cuesta|vale)\b/g;
const FUERTES_EN = /\b(?:hello|hi|hey|thanks|thank you|please|appointment|how much|what|would|could|want|i'?m|i am|good morning|good afternoon|good evening)\b/;

/** El idioma de un mensaje del cliente: `en`, `es` o `null` si no se puede saber (pocas palabras o mezcla). Pura. */
export function idiomaDelTexto(texto: string): 'en' | 'es' | null {
  const t = normalizar(texto).replace(/[^a-z0-9ñ' ]+/g, ' ');
  const en = (t.match(PALABRAS_EN) ?? []).length;
  const es = (t.match(PALABRAS_ES) ?? []).length;
  if (en >= 2 && en > es * 1.5) return 'en';
  if (en >= 1 && es === 0 && FUERTES_EN.test(t)) return 'en';
  if (es >= 1 && es >= en) return 'es';
  return null;
}

/** ¿Parece español esta frase de la respuesta? (Para saber si quedó sin traducir.) */
function pareceEspanol(frase: string): boolean {
  const t = normalizar(frase).replace(/[^a-z0-9ñ' ]+/g, ' ');
  const es = (t.match(PALABRAS_ES) ?? []).length + (/[¿¡ñ]/.test(frase) ? 1 : 0);
  const en = (t.match(PALABRAS_EN) ?? []).length;
  return es >= 1 && es >= en;
}

const DIAS_EN: Readonly<Record<string, string>> = { domingo: 'Sunday', lunes: 'Monday', martes: 'Tuesday', miercoles: 'Wednesday', jueves: 'Thursday', viernes: 'Friday', sabado: 'Saturday' };
const MESES_EN: Readonly<Record<string, string>> = { enero: 'January', febrero: 'February', marzo: 'March', abril: 'April', mayo: 'May', junio: 'June', julio: 'July', agosto: 'August', septiembre: 'September', octubre: 'October', noviembre: 'November', diciembre: 'December' };

/** «el martes 3 de noviembre» / «hoy» / «mañana» → «Tuesday, November 3» / «today» / «tomorrow». */
function diaEnIngles(dia: string): string | null {
  const n = normalizar(dia).trim().replace(/^(?:el|del|de) /, '');
  if (n === 'hoy') return 'today';
  if (n === 'manana') return 'tomorrow';
  const m = /^(domingo|lunes|martes|miercoles|jueves|viernes|sabado) (\d{1,2}) de (\w+)$/.exec(n);
  if (m && DIAS_EN[m[1]!] && MESES_EN[m[3]!]) return `${DIAS_EN[m[1]!]}, ${MESES_EN[m[3]!]} ${m[2]}`;
  return null;
}
/** «a las 9:00 a. m.» / «a la 1:00 p. m.» → «at 9:00 a.m.». */
function horaEnIngles(hora: string): string | null {
  const m = /(\d{1,2}:\d{2}) ([ap])\. m\./.exec(hora);
  return m ? `at ${m[1]} ${m[2]}.m.` : null;
}
const FRANJA_SALUDO: Readonly<Record<string, string>> = { 'buenos dias': 'Good morning', 'buenas tardes': 'Good afternoon', 'buenas noches': 'Good evening' };
const NO_SE_REALIZA_EN: Readonly<Record<string, string>> = {
  'ese servicio': 'that service',
};
const ALTERNATIVAS_EN: Readonly<Record<string, string>> = {};

/** Las frases con datos (patrones). `null` si no es ninguna. */
function porPatron(frase: string): string | null {
  const f = frase.trim();
  const n = normalizar(f);
  let m: RegExpExecArray | null;
  // Saludo con la franja: «¡Buenos días!», «¡Hola, buenas tardes!», «¡Buenas noches, Ana!».
  if ((m = /^¡?(hola, )?(buenos dias|buenas tardes|buenas noches)(?:, ([^!]+))?!$/.exec(n))) {
    const base = FRANJA_SALUDO[m[2]!]!;
    const nombre = /,\s*([^!]+)!$/.exec(f)?.[1];
    if (m[3] && nombre) return `${base}, ${nombre}!`;
    return m[1] ? `Hello, ${base.toLowerCase()}!` : `${base}!`;
  }
  if ((m = /^¡mucho gusto, ([^!]+)!$/i.exec(f))) return `Nice to meet you, ${m[1]}!`;
  if (/^¿como estas\?$/.test(n)) return 'How are you?';
  if ((m = /^bienvenid[oa] a (.+)\.$/i.exec(f))) return `Welcome to ${m[1]}.`;
  // La agenda de la IA: «- El martes 3 de noviembre a las 9:00 a. m.».
  if ((m = /^-\s+(.+?) (a las?|a la) (\d{1,2}:\d{2} [ap]\. m\.)$/.exec(f))) {
    const dia = diaEnIngles(m[1]!);
    const hora = horaEnIngles(m[3]!);
    if (dia && hora) return `- ${dia.charAt(0).toUpperCase()}${dia.slice(1)} ${hora}`;
  }
  // «Te aparto el cupo del martes 3 de noviembre a las 9:00 a. m. 🌸».
  if ((m = /^Te aparto el cupo (del? .+?) (a las?|a la) (\d{1,2}:\d{2} [ap]\. m\.)\s*(🌸)?$/u.exec(f))) {
    const dia = diaEnIngles(m[1]!);
    const hora = horaEnIngles(m[3]!);
    if (dia && hora) return `I'm reserving the slot for ${dia} ${hora} for you 🌸`;
  }
  // R9 (C04, fase B: «¡Gracias! Tu espacio del sábado 21… queda separado» en una conversación en inglés, con el aviso «only
  // available in Spanish»): el cierre de la cita que confirma una asesora (`textoSinConfirmar`, agenda-ia.ts).
  if ((m = /^(?:¡Gracias! )?Tu espacio (del? .+?) (a las?|a la) (\d{1,2}:\d{2} [ap]\. m\.) queda separado\s*(🌸)?$/u.exec(f))) {
    const dia = diaEnIngles(m[1]!);
    const hora = horaEnIngles(m[3]!);
    if (dia && hora) return `${f.startsWith('¡Gracias!') ? 'Thank you! ' : ''}Your slot on ${dia} ${hora} is held for you 🌸`;
  }
  if (/^la cita queda pendiente de confirmacion del negocio\.?$/.test(n)) return 'Your appointment is pending confirmation by the business.';
  if (/^¡gracias!$/.test(n)) return 'Thank you!';
  // el traspaso fuera del horario de atención (`textoCuandoEscribe`, horario.ts).
  if ((m = /^El equipo atiende el chat (.+?) desde (las? \d{1,2}:\d{2} [ap]\. m\.)$/iu.exec(f))) {
    const semana = /^el (domingo|lunes|martes|miercoles|jueves|viernes|sabado)$/.exec(normalizar(m[1]!))?.[1];
    const dia = semana ? `on ${DIAS_EN[semana]}` : diaEnIngles(m[1]!);
    const hora = horaEnIngles(m[2]!);
    if (dia && hora) return `Our team answers the chat ${dia} from ${hora.replace(/^at /, '')}`;
  }
  // C-10: «El 25 de diciembre es festivo …», «Hoy es festivo …».
  if ((m = /^(.+?) es festivo y no atendemos \(domingos y festivos cerramos\)\s*(🌸)?$/u.exec(f))) {
    const dia = diaEnIngles(m[1]!);
    if (dia) return `${dia.charAt(0).toUpperCase()}${dia.slice(1)} is a holiday and we're closed (we're closed on Sundays and holidays) 🌸`;
  }
  if ((m = /^(.+?) no tengo espacios disponibles(?: en la (manana|tarde))?\.$/.exec(n))) {
    const dia = diaEnIngles(m[1]!);
    if (dia) return `I don't have any slots available ${dia === 'today' || dia === 'tomorrow' ? dia : `on ${dia}`}${m[2] ? ` in the ${m[2] === 'manana' ? 'morning' : 'afternoon'}` : ''}.`;
  }
  if (/^atendemos de lunes a viernes de 8:00 a\. m\. a 6:00 p\. m\. y los sabados de 8:00 a\. m\. a 2:00 p\. m\.$/.test(n)) {
    return "We're open Monday to Friday from 8:00 a.m. to 6:00 p.m. and Saturdays from 8:00 a.m. to 2:00 p.m.";
  }
  // C-03: «Te comento que en nuestro negocio no realizamos …» y la vez siguiente «Como te comenté, …».
  if ((m = /^te comento que en nuestro negocio no realizamos (.+?)\s*$/.exec(n.replace(/[🌸]/gu, '').trim()))) {
    const nombre = NO_SE_REALIZA_EN[m[1]!.trim()];
    if (nombre) return `I'd like to let you know that we don't perform ${nombre} at our business 🌸`;
  }
  if ((m = /^como te comente, en nuestro negocio no realizamos (.+?), asi que no lo puedo agendar\s*$/.exec(n.replace(/[🌸]/gu, '').trim()))) {
    const nombre = NO_SE_REALIZA_EN[m[1]!.trim()];
    if (nombre) return `As I mentioned, we don't perform ${nombre} at our business, so I can't book it 🌸`;
  }
  const alternativa = ALTERNATIVAS_EN[n.replace(/[🌸]/gu, '').trim()];
  if (alternativa) return alternativa;
  return null;
}

/** Una frase al inglés, o `null` si es español sin traducción. Lo que ya está en inglés (o no tiene letras) se deja. */
function traducirFrase(frase: string, indice: ReadonlyMap<string, string>): string | null {
  const lista = /^(\s*[-•*·]\s+)(.*)$/.exec(frase);
  if (lista && !/^-\s+.+ (a las?|a la) \d/.test(frase)) {
    const resto = traducirFrase(lista[2]!, indice);
    return resto === null ? null : `${lista[1]}${resto}`;
  }
  const exacta = indice.get(clave(frase));
  if (exacta !== undefined) {
    const monto = frase.match(MONTO)?.[0];
    return monto ? exacta.replace(/\{monto\}/g, montoEnIngles(monto)) : exacta;
  }
  const patron = porPatron(frase);
  if (patron !== null) return patron;
  if (!/\p{L}{2,}/u.test(frase)) return frase;
  return pareceEspanol(frase) ? null : frase;
}

/**
 * Lo que el agente iba a decir, en inglés: párrafo a párrafo y frase a frase. `completo: false` si alguna frase en
 * español no tiene traducción: entonces `texto` es el español original con el aviso en inglés debajo. Pura.
 */
export function traducirAlIngles(texto: string): { texto: string; completo: boolean } {
  // Fase T (operación): los textos fijos de la protección contra el abuso tienen su versión en inglés (abuso/textos.ts).
  const abuso = textoAbusoEnIngles(texto);
  if (abuso !== null) return { texto: abuso, completo: true };
  const { indice } = cargar();
  let completo = true;
  const parrafos = texto.replace(/\r\n?/g, '\n').split(/\n{2,}/).map((parrafo) =>
    parrafo
      .split('\n')
      .map((linea) => {
        const frases = frasesDelCuerpo(linea);
        const traducidas = frases.map((f) => traducirFrase(f, indice));
        if (traducidas.some((t) => t === null)) completo = false;
        return traducidas.map((t, i) => t ?? frases[i]).join(' ');
      })
      .join('\n'),
  );
  if (!completo) return { texto: `${texto}\n\n${avisoSinTraduccion()}`, completo: false };
  return { texto: parrafos.join('\n\n'), completo: true };
}

/**
 * El idioma de la conversación desde sus turnos (del más nuevo al más viejo): el último `idioma:en` / `idioma:es`, o
 * `null`. Pura.
 */
export function idiomaDeLaConversacion(filas: readonly { flags: readonly string[] | null }[]): 'en' | 'es' | null {
  for (const fila of filas) {
    const flags = fila.flags ?? [];
    if (flags.includes(FLAG_IDIOMA_EN)) return 'en';
    if (flags.includes(FLAG_IDIOMA_ES)) return 'es';
  }
  return null;
}
