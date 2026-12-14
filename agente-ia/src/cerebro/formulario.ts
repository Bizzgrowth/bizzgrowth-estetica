/*
 * ─── Formulario de Meta (rama fix-datos-form): el mensaje «formulario» del anuncio de Meta, para que el MODELO lo lea bien ───────────────────
 *
 * Falla de producción (forma medida, datos no): un lead del formulario del anuncio de Meta abrió WhatsApp con UN
 * mensaje que lo traía todo en una sola línea («¡Hola! Completé el formulario… Date of birth: 03/21/1990 Servicio de
 * Interes?: Plan avanzado WhatsApp number: +57… Street address: … Email: … Full name: … CC: …»). La IA respondió «¿Con quién
 * tengo el gusto y qué te gustaría mejorar?» y nada quedó en la ficha. Lo que vio el modelo:
 *  · el ESTADO decía «datos: nombres=falta…» y el aviso de la primera respuesta le pedía preguntar el nombre;
 *  · la seudonimización tomó por nombres las palabras de las etiquetas («Completé», «Servicio», «Interes»…) y hasta la
 *    línea «servicio:» del ESTADO salía como «[NOMBRE_2]: ninguno aún»; el celular con +57 salía como [DOC_1].
 *
 * los datos los entiende y los guarda el AGENTE (el modelo, con registrar_datos), no un lector de
 * etiquetas. Aquí solo hay lo mínimo para que el modelo lo lea bien, sin decidir ningún valor:
 *  · `pareceFormulario`: el mensaje trae tres o más etiquetas de formulario («Full name:», «CC:», «Email:», «Fecha de
 *    nacimiento:»…, en inglés o en español, con o sin «?»);
 *  · `nombresDelFormulario`: el texto que sigue a una etiqueta de NOMBRE (para taparlo como [NOMBRE_n] y que lo demás del
 *    formulario no se tome por un nombre);
 *  · `AVISO_FORMULARIO`: qué significa cada etiqueta (Meta escribe la fecha mes/día/año) y que lo registre antes de responder.
 * Puro.
 */

/** Las etiquetas de un formulario (la de nombre aparte). Sin tildes ni mayúsculas: se comparan con el texto normalizado. */
const ETIQUETAS_NOMBRE = String.raw`full\s+name|first\s+name|last\s+name|nombre\s+completo|nombres?\s+(?:y|e)\s+apellidos?|nombres?|apellidos?`;
const ETIQUETAS_OTRAS = [
  String.raw`date\s+of\s+birth|birth\s*date|birthday|fecha\s+de\s+nacimiento|nacimiento`,
  String.raw`e-?mail|correo(?:\s+electronico)?`,
  String.raw`whats\s?app(?:\s+number)?|phone(?:\s+number)?|mobile|telefono|celular`,
  String.raw`street\s+address|address|city|direccion|ciudad|municipio`,
  String.raw`cc|c\.c\.?|cedula|documento(?:\s+de\s+identidad)?|numero\s+de\s+documento|id\s+number|document`,
  String.raw`servicio\s+de\s+interes|servicio|tratamiento\s+de\s+interes|servicio\s+de\s+interes`,
  String.raw`edad|age`,
].join('|');
/** Una etiqueta seguida de «:» (con «?» o «¿» alrededor): «Servicio de Interes?:», «Full name:». */
const ETIQUETA = new RegExp(String.raw`(?<![a-z0-9])¿?(${ETIQUETAS_NOMBRE}|${ETIQUETAS_OTRAS})\s*\??\s*:`, 'g');
const ES_NOMBRE = new RegExp(String.raw`^(?:${ETIQUETAS_NOMBRE})$`);

/** Minúsculas y sin tildes, con la MISMA longitud que el texto (para cortar el original en las mismas posiciones). */
function plano(texto: string): string {
  return [...texto].map((c) => (c.normalize('NFD').replace(/\p{M}/gu, '') || c).toLowerCase().slice(0, c.length).padEnd(c.length, ' ')).join('');
}

interface Tramo {
  etiqueta: string;
  esNombre: boolean;
  /** El texto del original que sigue a la etiqueta, hasta la siguiente etiqueta o el fin de la línea. */
  valor: string;
}

/** Cada etiqueta del formulario con el texto que la sigue (hasta la siguiente o el fin de la línea). Pura. */
export function tramosDelFormulario(texto: string): Tramo[] {
  const t = texto.normalize('NFC');
  const p = plano(t);
  const marcas = [...p.matchAll(ETIQUETA)].map((m) => ({ desde: m.index ?? 0, hasta: (m.index ?? 0) + m[0].length, etiqueta: (m[1] ?? '').replace(/\s+/g, ' ').trim() }));
  return marcas.map((m, i) => {
    const salto = t.indexOf('\n', m.hasta);
    const fin = Math.min(marcas[i + 1]?.desde ?? t.length, salto >= 0 ? salto : t.length);
    return { etiqueta: m.etiqueta, esNombre: ES_NOMBRE.test(m.etiqueta), valor: t.slice(m.hasta, fin).trim() };
  });
}

/**
 * ¿Es un formulario? Tres o más etiquetas distintas, o dos si una es la del nombre («Full name: … Servicio de Interes?:
 * …»). Verificación en vivo (formulario a medias, solo nombre y servicio): con dos etiquetas no se
 * reconocía, «Completé» salía como [NOMBRE_1] y su nombre real llegaba en claro al modelo. Pura.
 */
export function pareceFormulario(texto: string): boolean {
  const tramos = tramosDelFormulario(texto);
  const distintas = new Set(tramos.map((x) => x.etiqueta)).size;
  return distintas >= 3 || (distintas >= 2 && tramos.some((x) => x.esNombre && x.valor));
}

/**
 * En un formulario, el texto que sigue a una etiqueta de nombre («Full name: Ana María Pérez Gómez» → «Ana María Pérez
 * Gómez»), solo con palabras (lo que sigue al nombre en la misma línea sin etiqueta, como «La asesoría tiene un costo…», no
 * es parte de él: se corta en la primera palabra en minúscula que no es una partícula). Vacío si no es un formulario. Pura.
 */
export function nombresDelFormulario(texto: string): string[] {
  if (!pareceFormulario(texto)) return [];
  const salida: string[] = [];
  for (const x of tramosDelFormulario(texto)) {
    if (!x.esNombre) continue;
    const palabras: string[] = [];
    // Escrito todo en minúsculas («nombre: ana pérez gómez»): hasta cuatro palabras; si no, las que empiezan en mayúscula.
    const enMinusculas = !/^\p{Lu}/u.test(x.valor);
    for (const w of x.valor.split(/\s+/)) {
      const limpia = w.replace(/[.,;:!?¡¿()"]+$/g, '');
      if (!/^[\p{L}\p{M}'’-]+$/u.test(limpia)) break;
      const particula = /^(?:de|del|la|las|los|y)$/i.test(limpia);
      if (enMinusculas ? palabras.filter((p) => !/^(?:de|del|la|las|los|y)$/i.test(p)).length >= 4 && !particula : !particula && !/^\p{Lu}/u.test(limpia) && palabras.length) break;
      palabras.push(limpia);
      if (palabras.length >= 6 || limpia !== w) break;
    }
    while (palabras.length && /^(?:de|del|la|las|los|y)$/i.test(palabras[palabras.length - 1]!)) palabras.pop();
    if (palabras.length) salida.push(palabras.join(' '));
  }
  return salida;
}

/**
 * Para el modelo (sin valores): el mensaje es un formulario con sus datos. Lo registra él con registrar_datos (decide qué es
 * cada valor), antes de responder, y no le pide nada de eso.
 */
export const AVISO_FORMULARIO =
  '[Aviso del sistema, no es del cliente] Lo que escribió incluye un formulario con sus datos (etiqueta: valor, a veces en inglés y en una sola línea). Antes de responder, regístralos con registrar_datos (solo los que el ESTADO no tiene; los marcadores tal cual): «Full name»/«Nombre» es su nombre completo (en Colombia, con tres o más palabras los dos últimos son los apellidos; con dos, uno y uno); «CC»/«Cédula» es su número de documento (tipoDocumento CC); «Date of birth» es su fecha de nacimiento escrita mes/día/año (formato de Meta en inglés; «Fecha de nacimiento», día/mes/año); «Email»/«Correo», su correo; «Street address»/«Ciudad»/«Dirección», su ciudad o su dirección; el celular de WhatsApp ya lo tiene el negocio. Si trae «Servicio de interés», ESE es lo que busca aunque su último mensaje no lo nombre: búscalo con buscar_servicio en esta misma respuesta y háblale de él, sin preguntarle qué servicio le interesa. Después salúdala por su nombre y ve a lo que busca, sin pedirle nada de lo que ya escribió.';
