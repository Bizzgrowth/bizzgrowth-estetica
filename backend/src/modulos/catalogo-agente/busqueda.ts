/**
 * Búsqueda tolerante del catálogo del agente (CATALOGO-AGENTE). Pura.
 *
 * Cómo escribe un cliente: sin tildes, en mayúsculas, en plural, con una letra de más o de menos («labioz», «botx»,
 * «toxyna»). Se compara palabra por palabra, sin embeddings:
 *  · mayúsculas, tildes y signos no cuentan («MEMBRESÍA» = «membresía», «Total-Face» = «total face»);
 *  · plurales («planes», «paquete» = «labio»);
 *  · una letra cambiada, de más, de menos o dos traspuestas en palabras de 6 letras o más, o de 5 si empiezan igual;
 *  · un sinónimo de varias palabras casa con esas palabras seguidas o todas juntas («totalface»);
 *  · un sinónimo con «*» al final casa con el comienzo de una palabra («dermatolog*»).
 * Mismo criterio que `agente-ia/src/conocimiento/nombres-servicios.ts`, para que el agente no note el cambio.
 */

/** Minúsculas, sin tildes y todo lo que no es letra o número como espacio. */
export function comparable(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9*]+/g, ' ')
    .trim();
}

/** Palabras que no nombran nada por sí solas («quiero saber del membresía»: solo cuenta «membresía»). */
const VACIAS = new Set(
  (
    'a al con de del el en es la las lo los me mi para por que se su un una uno unos unas y o le les te tu sus mas muy ' +
    'hola buenas buenos dias tardes noches gracias favor quiero quisiera saber sobre informacion info cuanto cuanta cuesta ' +
    'vale valor precio precios costo hacen hace tienen tiene tengo puedo puede como cual cuales donde cuando hay este esta ' +
    'eso esa ese servicio servicios tratamiento tratamientos negocio'
  ).split(' '),
);

/** Palabras comunes a una letra de un sinónimo que no nombran un tratamiento («relación tóxica», «el lunes»). */
const NO_SON_TRATAMIENTO = new Set([
  'toxica', 'toxico', 'toxicas', 'toxicos', 'opera', 'operar', 'operan', 'lunes', 'lunas', 'luna', 'labial', 'labiales',
  'mensaje', 'mensajes', 'manana', 'mancho', 'macha', 'pelado', 'mentira', 'pagina', 'paginas', 'cuanto', 'cuando',
  'quiero', 'quiere', 'gracias', 'asesoria', 'consulta', 'doctora', 'profesional', 'limpia', 'limpiar', 'limpio',
]);

export function palabrasDe(texto: string): string[] {
  return comparable(texto).split(' ').filter(Boolean);
}

export function palabrasUtiles(texto: string): string[] {
  return palabrasDe(texto).filter(p => !VACIAS.has(p) && p !== '*');
}

/** Distancia de Damerau-Levenshtein restringida, con tope: corta en cuanto pasa de `max`. */
export function distancia(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let minimo = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const coste = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + coste);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      minimo = Math.min(minimo, v);
    }
    if (minimo > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

const sinPlural = (w: string): string => (w.length > 4 && w.endsWith('es') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);

/** ¿La palabra escrita es la del término, con plural o una falta tolerable? */
export function palabraCasa(escrita: string, termino: string): boolean {
  if (escrita === termino || sinPlural(escrita) === sinPlural(termino) || escrita === `${termino}s` || escrita === `${termino}es`) return true;
  if (NO_SON_TRATAMIENTO.has(escrita) || /\d/.test(escrita) || /\d/.test(termino)) return false;
  const largo = Math.max(escrita.length, termino.length);
  if (largo >= 6) return distancia(sinPlural(escrita), sinPlural(termino), 1) <= 1;
  if (largo === 5 && escrita.slice(0, 2) === termino.slice(0, 2)) return distancia(escrita, termino, 1) <= 1;
  return false;
}

/**
 * ¿Nombra el texto (sus palabras) este término? Varias palabras: seguidas, o todas juntas en una («totalface»), o lo
 * escrito separado que va junto («rino modelacion»). Con «*»: el comienzo de una palabra.
 */
export function nombraTermino(palabras: readonly string[], termino: string): boolean {
  const prefijo = termino.trim().endsWith('*');
  const t = palabrasDe(prefijo ? termino.trim().slice(0, -1) : termino);
  if (!t.length) return false;
  if (prefijo) {
    const raiz = t.join('');
    return raiz.length >= 4 && palabras.some(w => w.startsWith(raiz));
  }
  const junto = t.join('');
  for (let i = 0; i < palabras.length; i++) {
    if (i + t.length <= palabras.length && t.every((p, k) => palabraCasa(palabras[i + k]!, p))) return true;
    if (t.length > 1 && palabraCasa(palabras[i]!, junto)) return true;
    for (let n = 2; n <= 3 && i + n <= palabras.length; n++) {
      if (t.length === 1 && junto.length >= 6 && palabraCasa(palabras.slice(i, i + n).join(''), junto)) return true;
    }
  }
  return false;
}

/**
 * Puntaje de un elemento del catálogo para la consulta: 0 si no casa.
 *  · el nombre completo o un sinónimo: 100 + 10 por palabra del término (más palabras = más preciso);
 *  · si no, cada palabra útil del nombre que aparece en la consulta: 10.
 */
export function puntaje(consulta: string, nombre: string, sinonimos: readonly string[]): number {
  const palabras = palabrasDe(consulta);
  if (!palabras.length) return 0;
  let mejor = 0;
  for (const termino of [nombre, ...sinonimos]) {
    if (nombraTermino(palabras, termino)) mejor = Math.max(mejor, 100 + 10 * palabrasDe(termino.replace(/\*$/, '')).length);
  }
  if (mejor > 0) return mejor;
  const utiles = palabrasUtiles(consulta);
  const delNombre = palabrasUtiles(nombre).filter(w => w.length >= 4);
  return delNombre.filter(w => utiles.some(u => palabraCasa(u, w))).length * 10;
}

/** Puntaje de un tema del negocio: título y palabras clave pesan; el texto, solo con palabras largas. */
export function puntajeTema(consulta: string, tema: string, palabrasClave: readonly string[], valor: string): number {
  const palabras = palabrasDe(consulta);
  const utiles = palabrasUtiles(consulta);
  if (!utiles.length) return 0;
  let total = 0;
  for (const clave of palabrasClave) if (nombraTermino(palabras, clave)) total += 30;
  const delTema = palabrasUtiles(tema).filter(w => w.length >= 4);
  total += delTema.filter(w => utiles.some(u => palabraCasa(u, w))).length * 20;
  const delValor = new Set(palabrasUtiles(valor).filter(w => w.length >= 6));
  total += utiles.filter(u => u.length >= 6 && [...delValor].some(w => palabraCasa(u, w))).length * 3;
  return total;
}
