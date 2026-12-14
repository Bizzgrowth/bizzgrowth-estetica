import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { base, type Base } from './base-negocio';
import { motivosTemaSensible } from '../llm/indicacion-negocio';
import { serviciosEnTexto } from './nombres-servicios';

/**
 * R9 (verificación en vivo): «¿qué cuidados debo tener después del plan premium?», «¿puedo hacer
 * ejercicio al otro día?» o «¿cuánto dura la recuperación del plan trimestral?» recibían «los define el profesional»
 * aunque la base del negocio los publica (`recuperacion` de la ficha; `reposo` de «Plan trimestral y plan avanzado»). El
 * modelo no los ve (son indicaciones de cuidado: `paraElModelo` las quita y la verificación de su salida las rechaza,
 * ), así que el agente no podía darlos. Desde R9 los da el CÓDIGO, tal cual los publicó el negocio, nunca el modelo:
 *  · solo lo confirmado por el negocio (`informacion_general_sin_confirmar` en falso) y sin enlaces ni cifras de dinero;
 *  · solo cuidados de actividad (ejercicio, sol, sauna, dieta, maquillaje, acostarse, licor): nada que diga cómo
 *    evoluciona un síntoma ni que lo normalice («la inflamación baja en 3 días», N1), un medicamento, una dosis, el
 *    embarazo o un signo de alarma. Eso lo sigue respondiendo una persona;
 *  · solo como respuesta a una pregunta general de cuidados de un servicio (lo que le pasa a ella después de uno que
 *    ya se hizo es salud y pasa al área especializada, ReglaNegocio, antes que esto);
 *  · siempre con «el profesional te confirma las indicaciones para tu caso».
 * Pura salvo la lectura de la base (en caché).
 */
export interface CuidadosPublicados {
  /** El nombre de la ficha («Plan premium (tercio superior)»). */
  ficha: string;
  /** Cómo se nombra en la frase («el plan premium»). */
  nombre: string;
  /** El texto publicado, tal cual. */
  texto: string;
}

const CLAVES_OTROS = ['recuperacion', 'reposo', 'cuidados'];
/** Lo que NUNCA se dice aunque esté publicado: la evolución o la normalización de un síntoma, medicamentos, dosis. */
const NO_SE_DICE = new Set(['dosis_con_unidad', 'medicamento', 'tomar', 'normalizar_alerta', 'evolucion_alerta', 'tranquilizar', 'embarazo_lactancia', 'signos_de_alarma']);
const ENLACE = /https?:\/\/|www\.|bit\.ly/i;
const DINERO = /\$\s*\d|\b\d{1,3}(?:\.\d{3})+\b|\b\d+ mil\b/;

/** «Plan premium (tercio superior)» → «el plan premium»; «Plan trimestral y plan avanzado» → «el plan trimestral y el plan avanzado». */
function nombreEnFrase(ficha: string): string {
  const sin = ficha.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  const partes = sin.split(/\s+y\s+/);
  return partes
    .map((p) => {
      // R11: un nombre de marca con otra palabra en mayúscula inicial («Plan total») no se toca («el plan total»).
      const marca = p.split(/\s+/).slice(1).some((w) => /^\p{Lu}\p{Ll}/u.test(w));
      const minuscula = /^[A-ZÁÉÍÓÚÑ][a-záéíóúñ]/.test(p) && !/^[A-Z]{2,}/.test(p) && !marca ? p.charAt(0).toLowerCase() + p.slice(1) : p;
      const primera = minuscula.split(' ')[0] ?? '';
      const articulo = /as$/i.test(primera) ? 'las' : /os$/i.test(primera) ? 'los' : /(?:a|ón|ión|dad|sis)$/i.test(primera) ? 'la' : 'el';
      return `${articulo} ${minuscula}`;
    })
    .join(' y ');
}

function textoPublicado(b: Base, ficha: string): string | null {
  const f = b.servicios.find((p) => p.nombre === ficha);
  const valido = (v: string | undefined | null) =>
    v && !ENLACE.test(v) && !DINERO.test(v) && !motivosTemaSensible(v).some((m) => NO_SE_DICE.has(m)) ? v.trim() : null;
  if (f) {
    const dato = (f as unknown as Record<string, { valor?: string; informacion_general_sin_confirmar?: boolean } | undefined>)['recuperacion'];
    if (!dato?.valor || dato.informacion_general_sin_confirmar) return null;
    return valido(dato.valor);
  }
  const otro = b.otros_servicios.find((p) => p.nombre === ficha);
  if (!otro) return null;
  for (const clave of CLAVES_OTROS) {
    const v = valido(otro.datos[clave]);
    // «reposo: No requiere; …» se dice con su tema: «Reposo: no requiere; …».
    if (v) return clave === 'recuperacion' ? v : `${clave.charAt(0).toUpperCase()}${clave.slice(1)}: ${v.charAt(0).toLowerCase()}${v.slice(1)}`;
  }
  return null;
}

/**
 * Los cuidados publicados del primer servicio que nombra `texto` o, si no nombra ninguno, del interés de la
 * conversación (`interes`, el slug del flag `interes:`). `null` si ninguno tiene cuidados confirmados. Pura (salvo la base).
 */
export function cuidadosPublicados(texto: string, interes?: string | null, b: Base | null = base()): CuidadosPublicados | null {
  if (!b) return null;
  const delMensaje = serviciosEnTexto(texto);
  const candidatos = delMensaje.length ? delMensaje : interes ? fichasDelInteres(interes) : [];
  for (const ficha of candidatos) {
    const publicado = textoPublicado(b, ficha);
    if (publicado) return { ficha, nombre: nombreEnFrase(ficha), texto: /[.!]$/.test(publicado) ? publicado : `${publicado}.` };
  }
  return null;
}

/**
 * R11 (encontrado al probar AB09): el interés de la conversación es el slug de un servicio de la web
 * (`conocimiento/tratamientos.json`, flag `interes:`), no el nombre de una ficha de la base. Leído como texto,
 * «plan-facial-con-plan-mensual-co2» nombraba primero el Plan total («plan facial» es un sinónimo suyo) y
 * a «¿puedo hacer ejercicio al otro día?» tras los cuidados del plan mensual CO2 le respondía los del Plan total. Se buscan las
 * fichas en sus sinónimos (como lo nombra el cliente) y después en su nombre; sin el archivo o sin el slug, en el slug.
 */
function fichasDelInteres(interes: string): string[] {
  const t = tratamientosWeb().get(interes);
  const textos = t ? [...t.sinonimos, t.nombre] : [interes.replace(/-/g, ' ')];
  return [...new Set(textos.flatMap((x) => serviciosEnTexto(x)))];
}

let cacheWeb: Map<string, { nombre: string; sinonimos: string[] }> | null = null;
function tratamientosWeb(): Map<string, { nombre: string; sinonimos: string[] }> {
  if (cacheWeb) return cacheWeb;
  cacheWeb = new Map();
  const ruta = [join(process.cwd(), 'conocimiento', 'tratamientos.json'), join(__dirname, '..', '..', 'conocimiento', 'tratamientos.json')].find((r) => existsSync(r));
  try {
    const datos = ruta ? (JSON.parse(readFileSync(ruta, 'utf8')) as { tratamientos?: { slug?: string; nombre?: string; sinonimos?: string[] }[] }) : null;
    for (const t of datos?.tratamientos ?? []) if (t.slug && t.nombre) cacheWeb.set(t.slug, { nombre: t.nombre, sinonimos: t.sinonimos ?? [] });
  } catch {
    // Sin el archivo legible, el slug como texto (como antes).
  }
  return cacheWeb;
}

// ─── R11b (N04 T2): la pregunta por un cuidado concreto ──────────────────────────────────────────────────────────────
//
// Verificación en vivo (conv. 475): tras los cuidados del plan premium, «¿y puedo hacer ejercicio al otro día?» recibió otra vez
// el texto entero. Lo que preguntó tiene respuesta publicada («nada de ejercicio, piscina, turco ni sauna por 48 horas»):
// se le dice ese cuidado, con «No» delante si lo que pregunta cae dentro del plazo. Lo demás (una actividad que el negocio
// no publica, varias a la vez, una frase con un síntoma) lo responde el modelo con los cuidados como material.

/** Una actividad por la que se pregunta: cómo la nombra ella (`pregunta`) y cómo la nombra lo publicado (`publicado`). Normalizado. */
interface Actividad {
  id: string;
  pregunta: RegExp;
  publicado: RegExp;
}
const ACTIVIDADES: readonly Actividad[] = [
  { id: 'ejercicio', pregunta: /\b(?:ejer[cs]i[cs]io\w*|deportes?|gimna[cs]io|gym|entrenar|entreno|actividad fisica)\b/, publicado: /\b(?:ejercicio|deporte|esfuerzos?|actividad fisica)\b/ },
  { id: 'sol', pregunta: /\b(?:asolear\w*|sol|playa|broncear\w*)\b/, publicado: /\b(?:sol|asolear\w*)\b/ },
  { id: 'piscina', pregunta: /\b(?:piscina|nadar)\b/, publicado: /\bpiscina\b/ },
  { id: 'sauna', pregunta: /\b(?:sauna|turco)\b/, publicado: /\b(?:sauna|turco)\b/ },
  { id: 'licor', pregunta: /\b(?:licor|alcohol|tragos?|cervezas?|vino)\b/, publicado: /\b(?:licor|alcohol)\b/ },
  { id: 'cafe', pregunta: /\b(?:cafe|cafeina)\b/, publicado: /\bcafe(?:ina)?\b/ },
  { id: 'maquillaje', pregunta: /\bmaquill\w*/, publicado: /\bmaquill\w*/ },
  { id: 'acostarse', pregunta: /\b(?:acostarme|acostarse|recostarme)\b/, publicado: /\bacostar\w*/ },
  { id: 'masaje', pregunta: /\bmasaj\w*/, publicado: /\bmasaj\w*/ },
  { id: 'trabajar', pregunta: /\b(?:trabajar|trabajo|labores)\b/, publicado: /\b(?:incapacidad|labores|vida normal|actividades normales)\b/ },
];
/** Lo que describe un síntoma: un trozo así nunca sale como respuesta concreta (N1: ni su evolución ni normalizarlo). */
const SINTOMA = /\b(?:inflama\w*|hincha\w*|descamaci\w*|costras?|enrojec\w*|rojez\w*|morad\w*|moreton\w*|hematoma\w*|dolor\w*|molestias?|ardor|picazon|sangr\w*)\b/;
const NUMERO: Record<string, number> = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, quince: 15 };
const horasDeUnidad = (u: string): number => (u.startsWith('hora') ? 1 : u.startsWith('dia') ? 24 : u.startsWith('semana') ? 168 : 720);
const CANTIDAD = String.raw`(\d+|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|quince)`;
const UNIDAD = String.raw`(horas?|dias?|semanas?|mes|meses)`;

/** Sin tildes y en minúsculas (como `normalizar` del motor). */
function sinTildes(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Cuándo quiere hacerlo, en horas desdel servicio («al otro día» 24, «el mismo día» 0…); `null` si no lo dice. Normalizado. */
function horasPreguntadas(t: string): number | null {
  if (/\bpasado manana\b/.test(t)) return 48;
  // «mañana» es el día siguiente; «en la mañana» o «por la mañana», no.
  if (/\b(?:al otro dia|al dia siguiente|el dia siguiente)\b/.test(t) || /(?<!\bla )\bmanana\b/.test(t)) return 24;
  if (/\b(?:el mismo dia|ese mismo dia|ese dia|hoy|hoy mismo|enseguida|inmediatamente|apenas (?:salga|termine)|saliendo)\b/.test(t)) return 0;
  const m = new RegExp(String.raw`\b(?:a los|a las|en|despues de|luego de|pasad[oa]s?|tras)\s+(?:(?:unos|unas)\s+)?${CANTIDAD}\s+${UNIDAD}\b`).exec(t);
  if (m) return (NUMERO[m[1]!] ?? Number(m[1])) * horasDeUnidad(m[2]!);
  if (/\b(?:a la|en una|despues de una|luego de una|tras una) semana\b/.test(t)) return 168;
  if (/\b(?:al|en un|despues de un|luego de un) mes\b/.test(t)) return 720;
  return null;
}

/** El primer plazo de un texto normalizado: dónde empieza y acaba, y sus horas (las menores, en «4 a 5 horas»). */
function primerPlazo(t: string): { inicio: number; fin: number; horas: number } | null {
  const m = new RegExp(String.raw`\b(\d+)(?: a (\d+))? ${UNIDAD}\b|\b(?:la primera|una) semana\b|\b(?:el primer|un) mes\b`).exec(t);
  if (!m) return null;
  const horas = m[1] ? Number(m[1]) * horasDeUnidad(m[3]!) : /semana/.test(m[0]) ? 168 : 720;
  return { inicio: m.index, fin: m.index + m[0].length, horas };
}

/** Las palabras que pueden ir entre la actividad y su plazo («ejercicio, piscina, turco ni sauna por 48 horas»). */
const ENLACES_DEL_PLAZO = new Set(['ni', 'y', 'o', 'e', 'por', 'durante', 'las', 'los', 'primeras', 'primeros', 'de', 'la', 'el']);

/**
 * El trozo publicado que responde a la actividad, tal cual, y su plazo si es el de ella. Si el plazo que sigue es de otra
 * cosa («protegerse del sol y descansar 3 meses»: otro verbo en medio), la frase entera y sin plazo. `null` si no la nombra.
 */
function trozoDeLaActividad(clausula: string, publicado: RegExp): { texto: string; horas: number | null } | null {
  const n = [...clausula].map(sinTildes).join('');
  if (n.length !== clausula.length) return publicado.test(sinTildes(clausula)) ? { texto: clausula.trim(), horas: null } : null;
  const k = publicado.exec(n);
  if (!k) return null;
  const tras = k.index + k[0].length;
  const plazo = primerPlazo(n.slice(tras));
  if (plazo) {
    const entre = n.slice(tras, tras + plazo.inicio);
    const palabras = entre.split(/[\s,]+/).filter((w) => w && !ENLACES_DEL_PLAZO.has(w));
    if (!/[(:]/.test(entre) && palabras.length <= 4 && !palabras.some((w) => /(?:ar|er|ir)(?:se|me|te|la|lo)?$/.test(w))) {
      const inicio = n.lastIndexOf(':', k.index) + 1;
      return { texto: clausula.slice(inicio, tras + plazo.fin).trim(), horas: plazo.horas };
    }
  }
  return { texto: clausula.trim(), horas: null };
}

/** Las frases del texto publicado, partidas por «;» y «.» sin cortar un paréntesis. */
function clausulas(texto: string): string[] {
  const partes: string[] = [];
  let actual = '';
  let profundidad = 0;
  for (const ch of texto) {
    if (ch === '(') profundidad += 1;
    if (ch === ')') profundidad = Math.max(0, profundidad - 1);
    if (profundidad === 0 && (ch === ';' || ch === '.')) {
      partes.push(actual);
      actual = '';
    } else actual += ch;
  }
  partes.push(actual);
  return partes.map((p) => p.trim()).filter(Boolean);
}

/**
 * R11b (N04 T2): la respuesta, por código, a la pregunta por UN cuidado concreto («¿puedo hacer ejercicio al otro día?»),
 * con el trozo de los cuidados publicados que lo dice, tal cual: «No. Después del plan premium, el negocio indica:
 * nada de ejercicio, piscina, turco ni sauna por 48 horas.». «No» solo si lo publicado lo prohíbe y lo que pregunta cae
 * dentro del plazo de esa actividad. `null` (lo responde el modelo con los cuidados como material) si pregunta por más de
 * una actividad, si lo publicado no la nombra (o la nombra en más de una frase) o si el trozo habla de un síntoma. No mira
 * si la pregunta es general («¿qué cuidados…?»): eso lo decide la regla. Pura.
 */
export function respuestaCuidadoConcreto(textoNormalizado: string, c: CuidadosPublicados): string | null {
  const preguntadas = ACTIVIDADES.filter((a) => a.pregunta.test(textoNormalizado));
  if (preguntadas.length !== 1) return null;
  const actividad = preguntadas[0]!;
  const trozos = clausulas(c.texto)
    .map((cl) => trozoDeLaActividad(cl, actividad.publicado))
    .filter((x): x is { texto: string; horas: number | null } => x !== null);
  if (trozos.length !== 1) return null;
  const { texto, horas } = trozos[0]!;
  const n = sinTildes(texto);
  if (SINTOMA.test(n) || motivosTemaSensible(texto).some((m) => NO_SE_DICE.has(m))) return null;
  const pregunta = horasPreguntadas(textoNormalizado);
  const prohibe = /^(?:nada de|sin|no)\b/.test(n) || /\bevitar\b/.test(n);
  const no = prohibe && horas !== null && pregunta !== null && pregunta < horas;
  const frase = /^\p{Lu}\p{Ll}/u.test(texto) ? texto.charAt(0).toLowerCase() + texto.slice(1) : texto;
  return `${no ? 'No. ' : ''}Después de ${c.nombre}, el negocio indica: ${frase.replace(/[.\s]+$/, '')}.`;
}
