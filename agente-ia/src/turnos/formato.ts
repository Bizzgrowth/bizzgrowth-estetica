import { avisoDatos } from '../motor/negocio';

/**
 * Formato de los mensajes para WhatsApp (orden del cliente por el
 * responsable del CRM: «que responda claramente… mensajes con saltos de linea
 * y mensajes mas claros»). Puro y determinista: se aplica al texto final que
 * se envía, venga del motor, del modelo o de una plantilla del cerebro, y
 * DESPUÉS de verificarlo (verificarSalida mira el texto entero).
 *
 *  · Párrafos de 1 o 2 frases separados por una línea en blanco. Dos frases
 *    van juntas si entre las dos no pasan de LARGO_PARRAFO caracteres; con 3
 *    frases o más, la pregunta final va sola.
 *  · Listas («1.», «-», «•», «*»): un ítem por línea, pegadas a la frase que
 *    las presenta si termina en «:». Recupera las que llegan en una sola línea
 *    («Opciones: 1. … 2. …», «• … • …», «Opciones: - … - …»).
 *  · Nunca parte dentro de una URL, un correo, un número, una hora, un precio
 *    («$300.000»), unas comillas o un paréntesis, ni tras una abreviatura
 *    («Prof.», «p. ej.», «a. m.», «Cl.»): antes de un dígito o de una minúscula
 *    no hay corte.
 *  · Sin espacios al principio ni al final de las líneas (Chatwoot pasa el
 *    texto por CommonMark: cuatro espacios al inicio serían un bloque de
 *    código) y nunca dos líneas en blanco seguidas.
 *  · El aviso de datos (avisoDatos()) queda entero, en su propio párrafo, al
 *    final.
 *  · Idempotente: formatear dos veces da lo mismo.
 *
 * Chatwoot v4.17.1 entrega los saltos a WhatsApp: `render_whatsapp` guarda dos
 * o más saltos seguidos y convierte el salto simple (softbreak) en «\n»
 * (app/services/messages/markdown_renderer_service.rb y
 * markdown_renderers/whats_app_renderer.rb, leídos en la etiqueta v4.17.1).
 */

/** Dos frases van en el mismo párrafo si juntas no pasan de esto (unas 5 o 6 líneas en un teléfono). */
export const LARGO_PARRAFO = 200;

/** Palabras que, seguidas de punto, no cierran la frase (en minúscula, sin el punto). */
const ABREVIATURAS = new Set([
  'dr', 'dra', 'dres', 'dras', 'sr', 'sra', 'sres', 'sras', 'srta', 'lic', 'ing', 'arq', 'esp', 'prof', 'profa',
  'ud', 'uds', 'vd', 'vds', 'nro', 'num', 'núm', 'cl', 'cll', 'cra', 'kr', 'av', 'avda', 'dg', 'tv', 'tel', 'cel',
  'pág', 'pag', 'aprox', 'etc', 'ej', 'máx', 'max', 'mín', 'min', 'mg', 'ml', 'cc', 'cm', 'mm', 'kg', 'gr',
  'dto', 'dpto', 'apto', 'of', 'ext', 'art', 'vs', 'cía', 'cia', 'sto', 'sta', 'gral', 'ee', 'uu', 'hrs', 'hr', 'seg',
]);

/** Una línea que ya es un ítem de lista. */
const ITEM = /^(?:[-•*·]|\d{1,2}[.)])\s+(?=\S)/u;
/** Lo que no se parte nunca: correos, URLs y dominios sueltos (sin la puntuación que los cierra). */
const PROTEGIDOS = [
  /[\p{L}\d._%+-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu,
  /(?:https?:\/\/|www\.)\S*[^\s.,;:!?¿¡)\]»"'”’]/giu,
  /\b[\p{L}\d-]+(?:\.[\p{L}\d-]+)*\.(?:com|co|org|net|gov|edu)(?:\.[a-z]{2})?(?:\/\S*[^\s.,;:!?¿¡)\]»"'”’])?/giu,
];
/** Final de frase: puntuación (con las comillas o el paréntesis que la cierran) o los emojis con que cierran las asesoras. */
const CIERRE = /([.!?…]+["»”’)\]]*|(?:\p{Extended_Pictographic}[\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]*)+)([ \t]+)(?=[¿¡«“"(]?[\p{Lu}¿¡])/gu;

type Pieza = { tipo: 'prosa' | 'item'; texto: string };

/** Un emoji (con sus modificadores, uniones y banderas). */
const EMOJI = /(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])(?:[\u{FE0F}\u{200D}\u{20E3}\u{1F3FB}-\u{1F3FF}]|\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])*/gu;
const HAY_EMOJI = new RegExp(EMOJI.source, 'u');
/** Un emoji que cierra una frase sin puntuación («Aquí sigo contigo 🤍 Si estás…»): se cambia por un punto. */
const EMOJI_QUE_CIERRA = new RegExp(`(?<=[\\p{L}\\p{N}])[ \\t]*(?:${EMOJI.source})+(?=[ \\t]+[¿¡«“"(]?[\\p{Lu}¿¡])`, 'gu');

/**
 * Sandbox (casos 07 y 08: «Aquí sigo contigo 🤍» y la firma con 🌸 en una crisis): el texto sin emojis. En una
 * crisis o una urgencia no va ninguno; un emoji que cerraba una frase deja su punto. Pura.
 */
export function sinEmojis(texto: string): string {
  if (!HAY_EMOJI.test(texto)) return texto;
  return texto
    .replace(EMOJI_QUE_CIERRA, '.')
    .replace(EMOJI, '')
    .replace(/[ \t]+([.,;:!?…])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/^[ \t]+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** El texto final para el cliente, con el formato de WhatsApp. */
export function formatearMensaje(texto: string): string {
  // P2 (C06, conv. 647: «sábados de 8:00 a. m. a 2:00 p. m.. hoy domingo…», del modelo): nunca un punto doble tras
  // «a. m.» o «p. m.» (los textos del código ya no lo arman: `conPuntoFinal`); unos puntos suspensivos se respetan.
  let t = texto.replace(/\r\n?/g, '\n').replace(/\b([ap])\.( ?)m\.\.(?!\.)/g, '$1.$2m.');
  const conAviso = t.includes(avisoDatos());
  if (conAviso) t = t.split(avisoDatos()).join('\n\n');
  const unidades = t.split(/\n[ \t]*\n/).flatMap(formatearBloque);
  if (conAviso) unidades.push(avisoDatos());
  return unidades.join('\n\n');
}

/** Un bloque (lo que va entre líneas en blanco) en párrafos y listas. */
function formatearBloque(bloque: string): string[] {
  const lineas = bloque
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter(Boolean);
  // Una línea partida a mitad de frase (sin cierre y la siguiente empieza en minúscula) se une.
  const unidas: string[] = [];
  for (const linea of lineas) {
    const previa = unidas.at(-1);
    if (previa !== undefined && !ITEM.test(previa) && !ITEM.test(linea) && !/[.!?…:;»”)\p{Extended_Pictographic}]$/u.test(previa) && /^\p{Ll}/u.test(linea)) {
      unidas[unidas.length - 1] = `${previa} ${linea}`;
    } else unidas.push(linea);
  }
  const unidades: string[] = [];
  let lista: string[] = [];
  const cerrarLista = () => {
    if (!lista.length) return;
    const previa = unidades.at(-1);
    // La lista va pegada a la frase que la presenta («Tenemos estas opciones:»).
    if (previa !== undefined && previa.endsWith(':') && !previa.includes('\n')) unidades[unidades.length - 1] = `${previa}\n${lista.join('\n')}`;
    else unidades.push(lista.join('\n'));
    lista = [];
  };
  for (const pieza of unidas.flatMap(partirLinea)) {
    if (pieza.tipo === 'item') {
      lista.push(pieza.texto);
      continue;
    }
    cerrarLista();
    unidades.push(...agrupar(frasesDe(pieza.texto)));
  }
  cerrarLista();
  return unidades;
}

/** Una línea en prosa o en ítems de lista (también las listas que llegan en una sola línea). */
function partirLinea(linea: string): Pieza[] {
  const prosa = (texto: string): Pieza[] => (texto.trim() ? [{ tipo: 'prosa', texto: texto.trim() }] : []);
  const items = (textos: string[]): Pieza[] => textos.map((x) => x.trim()).filter(Boolean).map((x) => ({ tipo: 'item', texto: x }));
  // Una lista que llegó en una sola línea: lo que va tras el último ítem («3. Hilos. ¿Cuál te interesa?») es prosa.
  const enLinea = (intro: string, textos: string[]): Pieza[] => {
    const [ultimo, ...resto] = frasesDe(textos.at(-1) ?? '');
    return [...prosa(intro), ...items([...textos.slice(0, -1), ultimo ?? '']), ...prosa(resto.join(' '))];
  };
  // «• uno • dos»: la viñeta no se usa para otra cosa.
  if (linea.includes('•')) {
    const [intro = '', ...resto] = linea.split(/\s*•\s*/u);
    const vinetas = resto.filter((x) => x.trim());
    if (vinetas.length >= 2 || (vinetas.length === 1 && (!intro.trim() || intro.trim().endsWith(':')))) {
      return enLinea(intro, vinetas.map((x) => `• ${x}`));
    }
  }
  const numeradas = partirNumeradas(linea);
  if (numeradas) return enLinea(numeradas.intro, numeradas.items);
  // «Opciones: - Plan premium - Rellenos» o «- Plan premium - Rellenos» (el modelo, unido en una línea): solo ante mayúscula.
  const guion = /^-\s+/.test(linea) ? 0 : linea.search(/:\s+-\s+\p{Lu}/u);
  if (guion >= 0) {
    const intro = guion === 0 ? '' : linea.slice(0, guion + 1);
    const resto = (guion === 0 ? linea : linea.slice(guion + 1)).trim().replace(/^-\s+/, '');
    const partes = resto.split(/\s+-\s+(?=\p{Lu})/u);
    if (guion === 0 && partes.length === 1) return items([`- ${resto}`]);
    if (partes.length >= 2) return enLinea(intro, partes.map((x) => `- ${x}`));
  }
  return ITEM.test(linea) ? items([linea]) : prosa(linea);
}

/**
 * «Te cuento: 1. Asesoría 2. Plan» → la introducción y los ítems. Solo si el
 * 1 va al principio o tras «:» o un fin de frase, y los siguientes siguen la
 * cuenta (2, 3…): «Paso 1. …» o «$300.000. 2 sesiones» no son listas.
 */
function partirNumeradas(linea: string): { intro: string; items: string[] } | null {
  const marcas: { inicio: number; numero: number }[] = [];
  for (const m of linea.matchAll(/(^|[:.!?]\s+|\s)(\d{1,2})[.)]\s+(?=\S)/gu)) {
    const numero = Number(m[2]);
    const inicio = (m.index ?? 0) + (m[1]?.length ?? 0);
    if (!marcas.length) {
      if (numero === 1 && (m[1] === '' || /^[:.!?]/.test(m[1] ?? ''))) marcas.push({ inicio, numero });
    } else if (numero === marcas.at(-1)!.numero + 1) marcas.push({ inicio, numero });
  }
  if (marcas.length < 2) return null;
  const items = marcas.map((m, i) => linea.slice(m.inicio, marcas[i + 1]?.inicio ?? linea.length).trim());
  return { intro: linea.slice(0, marcas[0]!.inicio).trim(), items };
}

/**
 * Las frases de una línea de prosa, sin partir lo protegido. `horaCierra` (conversación 671): el punto
 * final de una hora («1:50 p. m.», «8:00 a.m.») cierra la frase ante una mayúscula, para quitar una frase sin llevarse la
 * de antes (`sinPromesaInmediata`); el formato de los mensajes no lo usa (allí «6:00 p. m. Los sábados…» va junto).
 */
export function frasesDe(linea: string, { horaCierra = false }: { horaCierra?: boolean } = {}): string[] {
  const apartados: string[] = [];
  let t = linea;
  for (const patron of PROTEGIDOS) {
    t = t.replace(patron, (encontrado) => {
      apartados.push(encontrado);
      return `${apartados.length - 1}`;
    });
  }
  // Profundidad de comillas y paréntesis en cada posición: dentro de ellos no se parte.
  const dentro: boolean[] = [];
  let abiertos = 0;
  let rectas = false;
  for (const c of t) {
    if (c === '«' || c === '“' || c === '(') abiertos += 1;
    else if ((c === '»' || c === '”' || c === ')') && abiertos > 0) abiertos -= 1;
    else if (c === '"') rectas = !rectas;
    for (let k = 0; k < c.length; k++) dentro.push(abiertos > 0 || rectas);
  }
  const cortes: number[] = [];
  for (const m of t.matchAll(CIERRE)) {
    const fin = (m.index ?? 0) + (m[1]?.length ?? 0);
    if (dentro[fin - 1]) continue;
    if (m[1] === '.') {
      const palabra = /(\p{L}+)$/u.exec(t.slice(0, m.index))?.[1] ?? '';
      const siguiente = t.charAt(fin + (m[2]?.length ?? 0));
      if (ABREVIATURAS.has(palabra.toLowerCase())) continue;
      // Con `horaCierra`, el final de una hora cierra la frase: «… para las 1:50 p. m. Una persona del equipo …», «… a las
      // 10. En un momento …» (dentro de la hora, el «a.» de «a. m.», nunca).
      const finDeHora = horaCierra && /(?:(?:^|[\s\d])[ap]\.\s?m|\blas? \d{1,2})$/iu.test(t.slice(0, m.index));
      // «Paso 1. La asesoría», «1. Plan premium»: un ordinal de 1 o 2 cifras suelto no cierra la frase («$300.000.» sí).
      if (!finDeHora && /(?:^|[\s(])\d{1,2}$/.test(t.slice(0, m.index))) continue;
      // «a. m.», «p. ej.», «I.P.S.»: una letra sola con punto no cierra, salvo ante «¿» o «¡» (o el final de una hora).
      if (palabra.length === 1 && !finDeHora && siguiente !== '¿' && siguiente !== '¡') continue;
    }
    cortes.push(fin);
  }
  const frases: string[] = [];
  let desde = 0;
  for (const corte of cortes) {
    frases.push(t.slice(desde, corte));
    desde = corte;
  }
  frases.push(t.slice(desde));
  return frases
    .map((f) => f.replace(/(\d+)/g, (_m, i: string) => apartados[Number(i)] ?? '').trim())
    .filter(Boolean);
}

/** Frases en párrafos de 1 o 2; con 3 o más, la pregunta final va sola. */
function agrupar(frases: string[]): string[] {
  const ultima = frases.at(-1);
  const preguntaSola = frases.length >= 3 && ultima !== undefined && /\?["»”’)]*$/.test(ultima);
  const cuerpo = preguntaSola ? frases.slice(0, -1) : frases;
  const parrafos: string[] = [];
  for (let i = 0; i < cuerpo.length; ) {
    const a = cuerpo[i]!;
    const b = cuerpo[i + 1];
    if (b !== undefined && a.length + 1 + b.length <= LARGO_PARRAFO) {
      parrafos.push(`${a} ${b}`);
      i += 2;
    } else {
      parrafos.push(a);
      i += 1;
    }
  }
  if (preguntaSola) parrafos.push(ultima);
  return parrafos;
}

/** Una frase que solo es cortesía de saludo («Espero que estés muy bien», «Qué gusto saludarte desde…»). Sin tildes. */
const CORTESIA_SALUDO =
  /^\W*(?:espero que (?:estes|te encuentres|este|se encuentre|estes muy bien|hayas tenido)\b[^.!?]*|(?:que|es un|un) gusto (?:saludarte|saludarle|tenerte|tenerte por aqui|leerte|atenderte|que nos escribas)\b[^.!?]*|(?:hola|buen[oa]s? (?:dias|tardes|noches)|buen dia)\b[^.!?]{0,40}|gracias por (?:escribirnos|comunicarte|contactarnos)\b[^.!?]*)[.!¡]*\W*$/;
/**
 * (punto 18, e2e: «¡Buenas noches! Espero que estés muy bien. Qué gusto saludarte desde Negocio Ejemplo
 * Avanzada. ¡Con gusto te ayudo…»): una sola frase de saludo. Tras la primera frase, se quitan las de pura cortesía que
 * siguen al principio del mensaje (hasta la primera con contenido). Puro.
 */
export function unSoloSaludo(texto: string): string {
  const sinTildes = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const lineas = texto.split('\n');
  const i = lineas.findIndex((l) => l.trim() !== '');
  if (i < 0) return texto;
  const frases = lineas[i]!.split(/(?<=[.!?])\s+/u);
  if (frases.length < 2 || !CORTESIA_SALUDO.test(sinTildes(frases[0]!))) return texto;
  // La bienvenida del negocio («Qué gusto saludarte desde Negocio Ejemplo…», «Gracias por escribirnos a…»: las variantes
  // de Q4) se queda, una vez; lo que se quita es la cortesía suelta («Espero que estés muy bien») y otro saludo.
  const delNegocio = (f: string) => /\bnegocio ejemplo\b|\bnegocio\b|\bbienvenid/.test(sinTildes(f));
  const quedan: string[] = [frases[0]!];
  let negocio = delNegocio(frases[0]!);
  let j = 1;
  for (; j < frases.length; j += 1) {
    const f = frases[j]!;
    if (delNegocio(f) && CORTESIA_SALUDO.test(sinTildes(f))) {
      if (!negocio) quedan.push(f);
      negocio = true;
      continue;
    }
    if (CORTESIA_SALUDO.test(sinTildes(f))) continue;
    break;
  }
  if (quedan.length === j) return texto;
  lineas[i] = [...quedan, ...frases.slice(j)].join(' ');
  return lineas.join('\n');
}
