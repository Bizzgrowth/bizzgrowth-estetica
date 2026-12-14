/**
 * ───: lo que la IA ya dijo en la conversación no se repite ─────────────────────────────────
 *
 * Queja del equipo: «lo mal que está respondiendo y repetido el agente, tanto en texto como en voz».
 * Medido en 375 conversaciones reales de las últimas 30 h de la línea del negocio (análisis por script, sin datos de clientes en
 * el repo): de las 121 conversaciones en que la IA respondió
 * dos veces o más, el precio de la asesoría se repitió en 46, que se abona al servicio en 47, el cierre «¿te gustaría
 * agendar…?» en 13, la presentación «soy el asistente virtual…» en 16 y el «no tengo información de esa campaña… lo dejo
 * anotado» volvió en cada turno. El modelo ve el historial, pero el negocio le pide decir el precio «al ofrecer cupos» y
 * nada le decía qué ya estaba dicho.
 *
 * La causa se corrige con MEMORIA de lo ya dicho, sacada cada turno del historial de la conversación (lo que la IA envió),
 * sin guardar nada nuevo:
 *  · `loYaDicho`: qué dijo ya (el precio, que se abona, qué incluye, que no tiene información de algo, su presentación, cuántas
 *    veces ofreció agendar) y sus frases;
 *  · `lineaYaDicho`: la línea del ESTADO que se lo dice al modelo (no lo repitas salvo que ella lo pida);
 *  · `repeticiones`: qué repite una candidata (la comprobación SUAVE del cerebro pide reescribirla una vez);
 *  · `sinRepetir`: la red final, que quita del texto lo repetido que siga (frases enteras o la cola del precio) y nunca lo
 *    deja vacío;
 *  · `sinMuletilla`: las muletillas de relleno al empezar («Buena pregunta.», «Perfecto, eso encaja muy bien…»).
 * La voz sale del texto ya limpio, así que sigue las mismas reglas. Lo que ella pide otra vez («¿cuánto cuesta la
 * asesoría?», «¿me repites?», «¿eres un bot?») sí se responde. Nunca toca una urgencia, una crisis ni el aviso de datos.
 * Todo puro.
 */
import { normalizar } from '../motor/salida';
import { AVISO_DATOS } from '../motor/negocio';

export type ClaveDicha = 'precio' | 'abono' | 'incluye' | 'ofrece_agendar' | 'sin_informacion' | 'presentacion';

/** Lo que la IA ya dijo en la conversación (de sus mensajes enviados). */
export interface YaDicho {
  /** Cuántos mensajes de la IA dijeron cada cosa. */
  veces: Record<ClaveDicha, number>;
  /** Los temas de los que dijo que no tiene información («promocion»), sin las palabras de la fórmula. */
  sinInformacion: string[];
  /** ¿El último mensaje de la IA ofreció agendar? */
  ultimoOfrecioAgendar: boolean;
  /** Los montos que ya dijo (en dígitos: «$300.000» y «300 mil» son «300000»); otro monto no es repetición. */
  montos: Set<string>;
  /** Las frases que ya dijo, como fichas de palabras (para la repetición literal o casi). */
  frases: Set<string>[];
}

/** Lo que ella pide en su mensaje: eso sí se puede volver a decir. */
export interface LoQuePide {
  claves: Set<ClaveDicha>;
  /** Pide que se lo repitan o no entendió: se puede repetir todo. */
  repetir: boolean;
  /** Pide agendar, cupos u horarios. */
  agendar: boolean;
  /** Agradece, se despide, dice que no o que lo piensa. */
  cierra: boolean;
  /** Sus palabras con contenido (para no quitar una frase que responde lo que preguntó). */
  palabras: Set<string>;
  /** Pregunta algo (signo o palabra de pregunta): una frase parecida a una anterior puede ser la respuesta. */
  pregunta: boolean;
  /** Pregunta un precio (de lo que sea): la respuesta no puede quedar sin decir nada del precio. */
  preguntaPrecio: boolean;
}

/** Fin de frase, sin cortar «a. m.», «p. m.» ni «Prof.» (como `turnos/sin-anunciar.ts`). */
const FIN_DE_FRASE = /(?<=[.!?…])(?<!\b[apAP]\.)(?<!\b(?:Dra|Dr|Sra|Sr)\.)\s+(?=[\p{Lu}¿¡\p{Extended_Pictographic}\d"«(])/u;
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu;

const DINERO = /\$\s?\d|\b\d{1,3}(?:\.\d{3})+\b|\b\d{2,3}\s?mil(?:\s+pesos)?\b/;
const ABONO = /\b(?:se\s+abonan?|abonan?\s+al|se\s+descuenta|se\s+toma\s+como\s+abono|abono\s+(?:al|del|a\s+tu)|se\s+te\s+abona|se\s+cruza\s+con|se\s+reconoce\s+(?:en|al))\b/;
const INCLUYE = /\bincluye\b[^.?!]{0,60}\b(?:consulta|profesional|fotos?|fotografias)\b|\bfotos?\s+del\s+antes\b|\bfotografias\s+del\s+antes\b/;
const SIN_INFORMACION =
  /\bno\s+tengo\s+(?:esa\s+|la\s+|mas\s+|ninguna\s+)?(?:informacion|info|datos|detalles)\b|\blo\s+(?:dejo|deje)\s+(?:anotado|registrado|en\s+revision)\b|\blo\s+estoy\s+revisando\b|\bno\s+puedo\s+confirmarte\s+nada\b|\bcondiciones\s+vigentes\s+de\s+la\s+promocion\b/;
const PRESENTACION = /\bsoy\s+(?:el|la|tu)\s+asistente\b|\b(?:asistente\s+virtual|inteligencia\s+artificial)\s+de\b/;
/** Una oferta de agendar (pregunta o «si quieres te comparto los cupos»), no la elección entre horarios ya listados. */
const VERBO_OFERTA =
  /\b(?:si\s+(?:mas\s+adelante\s+)?(?:quieres|deseas|gustas|prefieres|te\s+animas)|cuando\s+(?:quieras|gustes|desees|tengas)|me\s+(?:dices|avisas|escribes)\s+y|te\s+(?:muestro|comparto|doy|busco|aparto|agendo)|aqui\s+te\s+comparto)\b/;
const OBJETO_AGENDA = /\b(?:agend\w*|cupos?|horarios?|apart\w*|reserv\w*|separ\w*)\b/;
/** En una pregunta, «¿te gustaría una asesoría…?» también es la oferta; «¿en qué horario te queda mejor?» no lo es. */
const OBJETO_EN_PREGUNTA = /\b(?:agend\w*|cupos?|horarios?|apart\w*|reserv\w*|separ\w*)\b|\b(?:una|tu|la)\s+asesoria\b/;
const VERBO_EN_PREGUNTA =
  /\b(?:quieres|te\s+gustaria|deseas|te\s+animas|te\s+parece|agendamos|agendarla|agendarlo|miramos|reservamos|separamos|apartamos|te\s+(?:muestro|comparto|paso|doy|aparto|agendo|busco|ayudo))\b/;
const NO_ES_OFERTA = /:\s*$|\bo\s+(?:te|si|agendamos|prefieres)\b|\basesora\b|\bpersona\s+del\s+equipo\b|\bcual\b|\d{1,2}(?::\d{2})?\s*(?:a|p)\.?\s?m\b|\bcuente\b|\bcuento\b|\bexplique\b|\bmas\s+(?:de|del|sobre)\b|\bo\s+prefieres\b/;
/** Una hora de un cupo («8:00 a. m.»): esa frase no se quita entera (a lo más, la cola del precio). */
const CON_HORA = /\b\d{1,2}:\d{2}\b|\b\d{1,2}\s?(?:a|p)\.\s?m\b/;
/** Lo que nunca se quita (seguridad): urgencias, el 123, la Línea 106. */
const SEGURIDAD = /\b123\b|\b106\b|\burgencias?\b|\bemergencia\b/;

/** Lo que pide ella. Sobre texto normalizado. */
const PIDE_PRECIO_ASESORIA = /\b(?:asesoria|consulta|cita|virtual)\b[^.!\n]{0,40}\b(?:cuanto|precio|valor|costo|cuesta|vale|cobran|pago|pagar|gratis|se\s+paga)\b|\b(?:cuanto|precio|valor|costo|cuesta|vale|cobran|tiene\s+costo|gratis)\b[^.!\n]{0,40}\b(?:asesoria|consulta|cita)\b/;
const PIDE_ABONO = /\b(?:se\s+abona|abona|se\s+descuenta|descuenta|se\s+pierde|lo\s+que\s+pague|reembols\w*|devuelve\w*|se\s+puede\s+usar|sirve\s+para\s+el\s+(?:tratamiento|servicio))\b/;
const PIDE_INCLUYE = /\bque\s+incluye\b|\bincluye\b/;
const PIDE_IDENTIDAD = /\b(?:bot|robot|ia|inteligencia\s+artificial|persona\s+real|humano|humana|quien\s+(?:eres|me\s+escribe|habla)|con\s+quien\s+hablo|eres\s+(?:una\s+)?persona|maquina)\b/;
const PIDE_REPETIR = /\b(?:repite\w*|repiteme|otra\s+vez|de\s+nuevo|no\s+(?:te\s+)?entendi|no\s+entiendo|como\s+asi|me\s+explicas|no\s+me\s+quedo\s+claro)\b/;
const PIDE_AGENDAR = /\b(?:agend\w*|cupos?|horarios?|disponib\w*|reserv\w*|apart\w*|separ\w*|que\s+dia|cuando\s+(?:puedo|hay|tienen))\b/;
/** Acepta lo último que se le ofreció («sí», «dale», «me gustaría»): si era agendar, la respuesta muestra los cupos. */
const ACEPTA = /^(?![^?]*\bgracias\b)\W*(?:si|sii+|dale|claro|bueno|de\s+una|me\s+gustaria|quiero|por\s+favor|si\s+por\s+favor|listo|ok(?:ey)?|perfecto)\b/;
const CIERRA = /^\W*(?:ok(?:ey|i)?|vale|listo|bueno|gracias|muchas\s+gracias|mil\s+gracias|perfecto|chao|adios|bendiciones|no\s+(?:gracias|por\s+ahora)|por\s+ahora\s+no|lo\s+(?:voy\s+a\s+)?pens\w*|lo\s+pienso|despues\s+(?:te\s+)?(?:escribo|aviso|miro)|yo\s+(?:te\s+)?(?:aviso|escribo|llamo)|creo\s+que\s+voy\s+a\s+revisar|voy\s+a\s+revisar)\b[^?]{0,40}$/;

/** Palabras que no dicen nada del tema (las de la fórmula «no tengo información… lo dejo anotado» y las comunes). */
const VACIAS = new Set(
  (
    'para como pero porque esta este esto esos esas eses estos estas tengo tienes tiene tenemos informacion info datos detalles confirmada confirmado cargada ' +
    'anotado anotada dejo deje revision revisen revisando revise registrado puedo puede confirmarte confirmar nada campana campanas promocion promociones ' +
    'darte adelantarte adelanto precios condiciones especializadas equipo sobre todo todos hoy asi ahora mismo desde hasta cuando donde quien cual cuales muy mas ' +
    'menos algo alguna alguno ninguna ninguno tambien solo sola entonces mientras puedes quieres quiero gustaria cuento cuentes ofrece ofrecia esa ese aqui alla ' +
    'disponible disponibles momento todavia luego antes despues bien gracias gusto claro favor asesoria servicio servicios profesional ' +
    'prefiero prefieres decirte contarte darle revisar revisarlo revisemos publicada publicado vigente vigentes exacta exacto dicha dicho persona confirma'
  ).split(' '),
);

/** Fichas de palabras con contenido (más de 3 letras, sin las vacías). */
function fichas(texto: string): Set<string> {
  return new Set(
    normalizar(texto)
      .replace(/[^\p{L}\p{N}$ ]+/gu, ' ')
      .split(/\s+/)
      .filter((p) => p.length > 3 && !VACIAS.has(p)),
  );
}
function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let comunes = 0;
  for (const x of a) if (b.has(x)) comunes += 1;
  return comunes / (a.size + b.size - comunes);
}

/** Un emoji hace de punto en el estilo del agente («Con gusto 😊 Cuando quieras…»): corta la frase. */
const FIN_TRAS_EMOJI = /(?<=[\p{Extended_Pictographic}\u{FE0F}])\s+(?=[\p{Lu}¿¡])/u;
/** Las frases de una línea. */
function partir(linea: string): string[] {
  return linea.split(FIN_DE_FRASE).flatMap((f) => f.split(FIN_TRAS_EMOJI));
}
/** Las frases de un texto, por párrafo (sin el aviso de datos). */
function frasesDe(texto: string): string[] {
  return texto
    .replace(AVISO_DATOS, '\n')
    .split(/\n+/)
    .flatMap(partir)
    .map((f) => f.trim())
    .filter(Boolean);
}

/** Los montos de una frase, en dígitos («$300.000» y «300 mil pesos» → «300000»). */
function montosDe(frase: string): string[] {
  const n = normalizar(frase);
  const montos = [...n.matchAll(/\$\s?([\d.]+)|\b(\d{1,3}(?:\.\d{3})+)\b/g)].map((m) => (m[1] ?? m[2] ?? '').replace(/\D/g, ''));
  for (const m of n.matchAll(/\b(\d{2,3})\s?mil\b/g)) montos.push(`${m[1]}000`);
  return montos.filter(Boolean);
}

/** Qué dice una frase (normalizada). */
function clavesDe(frase: string): Set<ClaveDicha> {
  const n = normalizar(frase);
  const claves = new Set<ClaveDicha>();
  if (DINERO.test(n)) claves.add('precio');
  if (ABONO.test(n)) claves.add('abono');
  if (INCLUYE.test(n)) claves.add('incluye');
  if (SIN_INFORMACION.test(n)) claves.add('sin_informacion');
  if (PRESENTACION.test(n)) claves.add('presentacion');
  if (esOfertaDeAgenda(frase)) claves.add('ofrece_agendar');
  return claves;
}

/** ¿La frase le ofrece agendar (o ver cupos) sin que sea la elección entre horarios ya listados? */
export function esOfertaDeAgenda(frase: string): boolean {
  const n = normalizar(frase);
  if (NO_ES_OFERTA.test(n)) return false;
  return /[?¿]/.test(n) ? OBJETO_EN_PREGUNTA.test(n) && VERBO_EN_PREGUNTA.test(n) : VERBO_OFERTA.test(n) && OBJETO_AGENDA.test(n);
}

/** El tema de una frase «no tengo información de X»: sus palabras con contenido, sin las de la fórmula. */
function temaSinInformacion(frase: string): string[] {
  return [...fichas(frase)].filter((p) => !/^\d/.test(p));
}

/**
 * Lo que la IA ya dijo, de sus mensajes anteriores en la conversación (los del historial con `rol: 'assistant'`, del más
 * viejo al más nuevo). Pura.
 */
export function loYaDicho(mensajesDeLaIa: readonly string[]): YaDicho {
  const veces: Record<ClaveDicha, number> = { precio: 0, abono: 0, incluye: 0, ofrece_agendar: 0, sin_informacion: 0, presentacion: 0 };
  const sinInformacion = new Set<string>();
  const montos = new Set<string>();
  const frases: Set<string>[] = [];
  let ultimoOfrecioAgendar = false;
  for (const mensaje of mensajesDeLaIa) {
    const enEste = new Set<ClaveDicha>();
    for (const f of frasesDe(mensaje)) {
      const claves = clavesDe(f);
      for (const c of claves) enEste.add(c);
      if (claves.has('sin_informacion')) for (const t of temaSinInformacion(f)) sinInformacion.add(t);
      for (const m of montosDe(f)) montos.add(m);
      const fi = fichas(f);
      if (fi.size >= 4) frases.push(fi);
    }
    for (const c of enEste) veces[c] += 1;
    ultimoOfrecioAgendar = enEste.has('ofrece_agendar');
  }
  return { veces, sinInformacion: [...sinInformacion], ultimoOfrecioAgendar, montos, frases };
}

/** Lo que pide ella en lo que escribió en este turno. Pura. */
export function loQuePide(mensajeDeElla: string): LoQuePide {
  const n = normalizar(mensajeDeElla);
  const claves = new Set<ClaveDicha>();
  if (PIDE_PRECIO_ASESORIA.test(n)) ['precio', 'abono', 'incluye'].forEach((c) => claves.add(c as ClaveDicha));
  if (PIDE_ABONO.test(n)) claves.add('abono');
  if (PIDE_INCLUYE.test(n)) claves.add('incluye');
  if (PIDE_IDENTIDAD.test(n)) claves.add('presentacion');
  const agendar = PIDE_AGENDAR.test(n) || ACEPTA.test(n.trim());
  if (agendar) claves.add('ofrece_agendar');
  const pregunta = /[?¿]/.test(n) || /\b(?:cuanto|cuantos|cuantas|como|que|donde|cual|cuales|cuando|por\s+que|quien)\b/.test(n);
  const preguntaPrecio = /\b(?:cuanto|precio|precios|valor|costo|cuesta|vale|cobran|tarifa)\b/.test(n);
  return { claves, repetir: PIDE_REPETIR.test(n), agendar, cierra: CIERRA.test(n.trim()), palabras: fichas(mensajeDeElla), pregunta, preguntaPrecio };
}

const NOMBRE_CLAVE: Record<Exclude<ClaveDicha, 'ofrece_agendar' | 'sin_informacion'>, string> = {
  precio: 'el valor de la asesoría',
  abono: 'que se abona al servicio',
  incluye: 'qué incluye la asesoría',
  presentacion: 'que eres la asistente virtual (no te vuelvas a presentar)',
};

/**
 * La línea del ESTADO con lo ya dicho (o `null` si todavía no dijo nada de eso). Va en cada turno: es lo que el modelo no
 * tiene que repetir, aunque una instrucción del negocio diga «al ofrecer cupos, di el precio». Pura.
 */
export function lineaYaDicho(y: YaDicho): string | null {
  const partes: string[] = [];
  for (const c of ['precio', 'abono', 'incluye', 'presentacion'] as const) if (y.veces[c] > 0) partes.push(NOMBRE_CLAVE[c]);
  if (y.veces.sin_informacion > 0) {
    const tema = y.sinInformacion.slice(0, 3).join(' ');
    partes.push(`que no tienes información${tema ? ` de «${tema}»` : ' de algo que preguntó'} (eso ya quedó para el equipo: no lo vuelvas a mencionar)`);
  }
  if (y.veces.ofrece_agendar > 0) {
    partes.push(`que si quiere agendar (${y.veces.ofrece_agendar === 1 ? 'una vez' : `${y.veces.ofrece_agendar} veces`}: no cierres otra vez con esa pregunta ni con «si quieres te comparto los cupos»; si ella quiere, lo dirá)`);
  }
  if (!partes.length) return null;
  return `ya le dijiste en esta conversación: ${partes.join(' · ')}. No lo repitas (ni con otras palabras, al ofrecer cupos o al despedirte), aunque una instrucción diga decirlo; solo si ella lo vuelve a preguntar, en una frase corta. Si vuelve a pedir el precio de un servicio, dile en una frase que lo define el profesional en la asesoría, sin repetir el valor ni las condiciones.`;
}

/**
 * cómo escribir cada mensaje (va en el ESTADO de cada turno, no en el prefijo fijo). Como una asesora por WhatsApp.
 * Rama no-repetir-verde (tope de la petición): solo lo que no dice ya la identidad del prefijo (2 o 3 frases, menos de 600
 * caracteres, una pregunta como mucho al final); las muletillas sin ejemplos (las quita el código, `sinMuletilla`).
 */
export const LINEA_COMO_ESCRIBIR = 'cómo escribir: primero lo que acaba de escribir, corto, de un tema y sin muletillas al empezar; si agradece o se despide, cierra sin ofrecer nada';

/** Lo que una candidata repite de lo ya dicho sin que ella lo pidiera (para la comprobación suave). Pura. */
export function repeticiones(texto: string, y: YaDicho, pide: LoQuePide, opciones: { primerMensaje?: boolean } = {}): ClaveDicha[] {
  if (pide.repetir) return [];
  const nuevas = new Set<ClaveDicha>();
  for (const f of frasesDe(texto)) {
    if (SEGURIDAD.test(normalizar(f))) continue;
    for (const c of clavesDe(f)) if (repetida(c, f, y, pide, opciones)) nuevas.add(c);
  }
  // Preguntó un precio y, sin el de la asesoría, la respuesta no le diría nada del precio: no es repetición (la red final
  // lo deja, `sinRepetir`; sin esto, la corrección pedía quitarlo y ella se quedaba sin la respuesta que pidió).
  if (pide.preguntaPrecio && (nuevas.has('precio') || nuevas.has('abono')) && !sinRepetir(texto, y, pide, opciones).quitado.some((q) => q === 'precio' || q === 'abono')) {
    for (const c of ['precio', 'abono', 'incluye'] as const) nuevas.delete(c);
  }
  return [...nuevas];
}

/** ¿Esta clave de esta frase repite lo ya dicho sin que ella lo pida? */
function repetida(c: ClaveDicha, frase: string, y: YaDicho, pide: LoQuePide, opciones: { primerMensaje?: boolean }): boolean {
  if (pide.repetir) return false;
  if (c === 'presentacion') return !opciones.primerMensaje && y.veces.presentacion > 0 && !pide.claves.has('presentacion');
  if (c === 'ofrece_agendar') return !pide.agendar && (y.ultimoOfrecioAgendar || y.veces.ofrece_agendar >= 2 || (pide.cierra && y.veces.ofrece_agendar > 0));
  if (c === 'sin_informacion') {
    if (y.veces.sin_informacion === 0) return false;
    const tema = temaSinInformacion(frase);
    const mismo = tema.length === 0 || y.sinInformacion.length === 0 || tema.some((t) => y.sinInformacion.includes(t));
    // Si ella vuelve a nombrar ese tema, se le puede contestar (corto: lo dice el ESTADO).
    const loNombra = tema.some((t) => pide.palabras.has(t)) || y.sinInformacion.some((t) => pide.palabras.has(t));
    return mismo && !loNombra;
  }
  // Otro monto (el precioDecible de un servicio) es información nueva: solo se repite un monto ya dicho.
  if (c === 'precio') return !pide.claves.has(c) && montosDe(frase).every((m) => y.montos.has(m));
  return y.veces[c] > 0 && !pide.claves.has(c);
}

/** La cola de una frase que solo agrega el precio de la asesoría («…, que cuesta $300.000 y se abona…»). */
const COLA_DEL_PRECIO = [
  /,\s*(?:que|la\s+cual)\s+(?:cuesta|tiene\s+un\s+(?:valor|costo)\s+de|vale)\s+\$\s?[\d.]+[^.!?\n]*/iu,
  /[;,]\s*(?:y\s+)?(?:la\s+asesor[ií]a\s+)?(?:cuesta|tiene\s+un\s+(?:valor|costo)\s+de|vale)\s+\$\s?[\d.]+[^.!?\n]*/iu,
  /\s*\((?:que\s+)?(?:la\s+asesor[ií]a\s+)?(?:cuesta|vale)\s+\$\s?[\d.]+[^)]*\)/iu,
  /\s*\(\s*\$\s?[\d.]+[^)]*\)/u,
];
/** Las palabras de la fórmula del precio: si una frase no tiene casi nada más, se quita entera. */
const FORMULA_DEL_PRECIO = new Set(
  (
    'asesoria cuesta costo valor vale tiene tienes tambien mismo misma presencial virtual profesional servicio servicios total consulta ' +
    'personalizada fotos fotografias antes despues incluye abona abonan abono descuenta decides decidas continuar sigues seguir sigue hacerte hacer ' +
    'tratamiento terminos condiciones bajo pesos este ese esos asesoria cual unico unica publico publica fijo fija cuento mira claro entonces'
  ).split(' '),
);
function soloElPrecio(frase: string): boolean {
  const resto = normalizar(frase)
    .replace(/\$\s?[\d.]+/g, ' ')
    .replace(/[^\p{L} ]+/gu, ' ')
    .split(/\s+/)
    .filter((p) => p.length > 3 && !FORMULA_DEL_PRECIO.has(p) && !VACIAS.has(p));
  return resto.length < 2;
}

/** Una pregunta corta que solo tiene sentido detrás de una oferta («¿Qué prefieres?», «¿Te gustaría?»). */
const PREGUNTA_HUERFANA = /^¿\s*(?:que|cual)\s+(?:prefieres|te\s+sirve|eliges)\s*\?$|^¿\s*te\s+(?:gustaria|parece|animas)\s*\?$|^¿\s*te\s+(?:los|las|lo|la)\s+\p{L}+\s*\?$/u;

/** Lo que responde a una pregunta de precio sin decir el valor de la asesoría («depende de la zona…», «no tiene precio fijo»). */
const HABLA_DEL_PRECIO = /\b(?:precio|precios|valor|costo|cuesta|vale|depende|cifra|tarifa)\b/;

export interface Limpieza {
  texto: string;
  /** Lo que se quitó (claves, `literal` para una frase repetida tal cual o casi). */
  quitado: string[];
}

/** Palabras con contenido que tiene que tener lo que queda para no ser «nada». */
function conContenido(texto: string): boolean {
  return (texto.replace(EMOJI, '').match(/\p{L}+/gu) ?? []).length >= 4;
}

/**
 * La red final: el texto sin lo que repite de lo ya dicho y ella no pidió. Quita frases enteras (la presentación, el «no
 * tengo información de…» ya dicho, la oferta de agendar ya hecha, el precio o una frase dicha igual) o solo la cola del
 * precio de una frase que dice algo más. Si lo que queda no dice nada, el texto tal cual (nunca vacío). Nunca quita una frase
 * de seguridad (urgencias, 123, 106) ni el aviso de datos. Pura.
 */
export function sinRepetir(texto: string, y: YaDicho, pide: LoQuePide, opciones: { primerMensaje?: boolean } = {}): Limpieza {
  if (pide.repetir || !texto.trim()) return { texto, quitado: [] };
  const quitado = new Set<string>();
  let huerfana = false;
  const parrafos = texto.split(/\n{2,}/).map((parrafo) => {
    if (parrafo.includes(AVISO_DATOS)) return parrafo;
    const lineas = parrafo.split('\n').map((linea) => {
      const quedan: string[] = [];
      for (const f of partir(linea)) {
        const n = normalizar(f);
        if (!f.trim() || SEGURIDAD.test(n)) {
          quedan.push(f);
          continue;
        }
        const claves = clavesDe(f);
        const rep = [...claves].filter((c) => repetida(c, f, y, pide, opciones));
        const deFrase: ClaveDicha[] = ['presentacion', 'sin_informacion', 'ofrece_agendar'];
        if (rep.some((c) => deFrase.includes(c))) {
          rep.forEach((c) => quitado.add(c));
          huerfana = rep.includes('ofrece_agendar');
          continue;
        }
        // «¿Qué prefieres?» o «¿Te gustaría?» detrás de la oferta que se quitó ya no pregunta nada.
        if (huerfana && PREGUNTA_HUERFANA.test(n.trim())) {
          huerfana = false;
          continue;
        }
        huerfana = false;
        const delPrecio = rep.filter((c) => c === 'precio' || c === 'abono' || c === 'incluye');
        if (delPrecio.length) {
          if (soloElPrecio(f) && !CON_HORA.test(n)) {
            delPrecio.forEach((c) => quitado.add(c));
            continue;
          }
          let recortada = f;
          for (const rx of COLA_DEL_PRECIO) recortada = recortada.replace(rx, '');
          if (recortada !== f) {
            // «…8:00 a. m.; cuesta $300.000…» deja «a. m..»: un solo punto al final.
            const sinDoble = recortada.trimEnd().replace(/([.!?…])\s*\.$/u, '$1');
            quedan.push(/[.!?…]$/u.test(sinDoble) ? sinDoble : `${sinDoble}.`);
            delPrecio.forEach((c) => quitado.add(c));
            continue;
          }
        }
        // Una frase dicha igual (o casi) en un mensaje anterior, que no responde a lo que ella escribió ahora.
        const fi = fichas(f);
        const responde = [...fi].filter((p) => pide.palabras.has(p)).length >= 2;
        if (fi.size >= 6 && !responde && !pide.pregunta && !claves.has('ofrece_agendar') && y.frases.some((anterior) => jaccard(fi, anterior) >= 0.75)) {
          quitado.add('literal');
          continue;
        }
        quedan.push(f);
      }
      return quedan.join(' ').trim();
    });
    return lineas.filter(Boolean).join('\n');
  });
  if (!quitado.size) return { texto, quitado: [] };
  const limpio = parrafos
    .map((p) => p.trim())
    .filter((p) => p && !/^[\p{P}\p{S}\s]*$/u.test(p.replace(EMOJI, '')))
    .join('\n\n');
  const sinAviso = limpio.replace(AVISO_DATOS, '');
  // Preguntó un precio y lo que queda no le dice nada del precio: el precio se queda (responde lo que preguntó).
  if (pide.preguntaPrecio && !pide.claves.has('precio') && [...quitado].some((q) => q === 'precio' || q === 'abono') && !HABLA_DEL_PRECIO.test(normalizar(sinAviso))) {
    return sinRepetir(texto, y, { ...pide, claves: new Set([...pide.claves, 'precio', 'abono', 'incluye']) }, opciones);
  }
  if (!conContenido(sinAviso)) return { texto, quitado: [] };
  return { texto: mayusculaInicial(limpio), quitado: [...quitado] };
}

/** Muletillas de relleno al empezar un mensaje (lo que pidió quitar el equipo). */
const MULETILLAS: readonly RegExp[] = [
  /^\s*¡?\s*(?:muy\s+|qu[eé]\s+|excelente\s+)?buena\s+pregunta\s*[.!,:]*\s*/iu,
  /^\s*¡?\s*excelente\s+pregunta\s*[.!,:]*\s*/iu,
  /^\s*¡?\s*(?:perfecto|genial|excelente|claro|listo|s[uú]per)\s*[,!.]*\s*eso\s+encaja\s+(?:muy\s+)?bien[^.!?\n]*[.!]*\s*/iu,
  /^\s*¡?\s*eso\s+encaja\s+(?:muy\s+)?bien[^.!?\n]*[.!]*\s*/iu,
  /^\s*¡?\s*(?:me\s+parece\s+(?:muy\s+)?bien|qu[eé]\s+bien\s+que\s+(?:preguntes|lo\s+preguntes)|me\s+encanta\s+que\s+(?:preguntes|lo\s+preguntes)|gracias\s+por\s+(?:tu\s+pregunta|preguntar))\s*[.!,]+\s*/iu,
  // Una interjección sola en su párrafo («Claro que sí 😊», «¡Perfecto!») delante de lo que de verdad responde.
  /^\s*¡?\s*(?:claro(?:\s+que\s+s[ií])?|perfecto|genial|excelente|s[uú]per|entendido)\s*[.!]*\s*(?:[\p{Extended_Pictographic}\u{FE0F}]\s*)*\n{2,}/iu,
  // «¡Perfecto! Te cuento…»: la exclamación sola delante de otra frase.
  /^\s*¡\s*(?:perfecto|genial|excelente|s[uú]per)\s*!+\s+(?=[\p{Lu}¿¡])/iu,
];

/** El texto sin la muletilla del principio (si después queda algo que decir). Pura. */
export function sinMuletilla(texto: string): Limpieza {
  let t = texto;
  for (const rx of MULETILLAS) t = t.replace(rx, '');
  if (t === texto) return { texto, quitado: [] };
  t = t.replace(/^[\s,;:.!]+/u, '').replace(EMOJI, (e, i: number) => (i === 0 ? '' : e)).trimStart();
  if (!conContenido(t)) return { texto, quitado: [] };
  return { texto: mayusculaInicial(t), quitado: ['muletilla'] };
}

function mayusculaInicial(t: string): string {
  const i = t.search(/\p{L}/u);
  if (i < 0) return t;
  // «¿» o «¡» delante: la letra que sigue.
  return t.slice(0, i) + t[i]!.toLocaleUpperCase('es') + t.slice(i + 1);
}
