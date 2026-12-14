/**
 * Nombres de los servicios tal como los escribe un cliente: qué fichas de la base van al modelo
 * (base-negocio.ts), qué servicios nombra un anuncio (anuncio.ts) y qué busca la herramienta `buscar_conocimiento`.
 *
 * (pedido de Jonathan: «¿estamos quemando algo?»): los sinónimos dejaron de estar escritos aquí. Son DATOS de
 * el negocio en `conocimiento/sinonimos-servicios.json` (la clave es el nombre exacto de la ficha de
 * `base-conocimiento.json`); añadir uno es editar ese archivo. Aquí solo queda CÓMO se reconoce, y lo resuelve el código
 * para todos los sinónimos a la vez:
 *  · mayúsculas y tildes («PLAN_PREMIUM» = «plan premium»), signos, guiones y espacios («Total-Face», «plan total», «plan total»);
 *  · plurales («planes», «limpiezas»);
 *  · una letra de más, de menos, cambiada o dos letras traspuestas en palabras de 6 letras o más («lipopapda»,
 *    «toxyna», «sculptura»), o de 5 letras si empiezan igual («peling», «botx»); nunca en palabras cortas ni en las
 *    palabras comunes que quedan a una letra de un sinónimo («tóxica», «opera», «lunes»: `NO_SON_TRATAMIENTO`).
 * Puro salvo la carga del archivo.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function cargar(): Record<string, readonly string[]> {
  const candidatas = [join(process.cwd(), 'conocimiento', 'sinonimos-servicios.json'), join(__dirname, '..', '..', 'conocimiento', 'sinonimos-servicios.json'), join(__dirname, '..', '..', '..', '..', 'conocimiento', 'sinonimos-servicios.json')];
  const ruta = candidatas.find((r) => existsSync(r));
  if (!ruta) return {};
  const datos = JSON.parse(readFileSync(ruta, 'utf8')) as { servicios?: Record<string, string[]> };
  return datos.servicios ?? {};
}

/** Nombre exacto de la ficha → cómo la nombra un cliente (de `conocimiento/sinonimos-servicios.json`). */
export const ALIAS: Readonly<Record<string, readonly string[]>> = cargar();

/** Minúsculas, sin tildes, y todo lo que no es letra o número como un espacio («Total-Face!» → «plan total»). Pura. */
export function textoComparable(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ*]+/g, ' ')
    .trim();
}

/**
 * Palabras comunes a una letra de un sinónimo que NO nombran un servicio («relación tóxica», «el negocio opera»,
 * «el lunes»). Si una aparece en una conversación real y no era un servicio, se añade aquí con su prueba.
 */
const NO_SON_TRATAMIENTO = new Set([
  'toxica', 'toxico', 'toxicas', 'toxicos', 'opera', 'operar', 'operan', 'lunes', 'lunas', 'luna', 'labial', 'labiales', 'mensaje', 'mensajes',
  'manana', 'mancho', 'macha', 'pelado', 'peleando', 'cicatrizo', 'mentira', 
  'pagina', 'paginas', 'precio', 'precios', 'cuanto', 'cuando', 'quiero', 'quiere', 'quieres', 'gracias',
  'asesoria', 'consulta', 'tratamiento', 'tratamientos', 'negocio', 'profesional', 'profesional', 'tengo', 'tiene', 'tienen', 'puedo', 'pueden',
  'masajea', 'limpia', 'limpiar', 'limpio', 'pulir', 'pastilla', 'pastillas',
  // R11 (AB08): «las masas populares» de un texto ajeno traía las fichas de los masajes y de los servicios corporales.
  'masa', 'masas',
]);

/** Distancia de Damerau-Levenshtein restringida (una trasposición cuenta 1), con tope: corta en cuanto pasa de `max`. */
function distancia(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let minFila = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const coste = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + coste);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      minFila = Math.min(minFila, v);
    }
    if (minFila > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

const sinPlural = (w: string): string => (w.length > 4 && w.endsWith('es') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);

/** ¿La palabra escrita es la del sinónimo, con plural o un error de escritura tolerable? Pura. */
function palabraCasa(escrita: string, sinonimo: string): boolean {
  if (escrita === sinonimo || sinPlural(escrita) === sinPlural(sinonimo) || escrita === `${sinonimo}s` || escrita === `${sinonimo}es`) return true;
  if (NO_SON_TRATAMIENTO.has(escrita) || /\d/.test(escrita) || /\d/.test(sinonimo)) return false;
  const largo = Math.max(escrita.length, sinonimo.length);
  if (largo >= 6) return distancia(sinPlural(escrita), sinPlural(sinonimo), 1) <= 1;
  if (largo === 5 && escrita.slice(0, 2) === sinonimo.slice(0, 2) && sinonimo.length === 5) return distancia(escrita, sinonimo, 1) <= 1;
  return false;
}

/**
 * Dónde nombra el texto (ya comparable) un sinónimo, o -1. Un sinónimo de varias palabras casa con esas palabras seguidas
 * (cada una con su tolerancia) o con todas juntas en una sola («plan total», «plan personalizado» = «rino modelacion»). Con
 * «*» al final, el comienzo de una palabra. Pura.
 */
export function posicionDelSinonimo(palabras: readonly string[], sinonimo: string): number {
  const prefijo = sinonimo.endsWith('*');
  const s = textoComparable(prefijo ? sinonimo.slice(0, -1) : sinonimo).split(' ').filter(Boolean);
  if (!s.length) return -1;
  if (prefijo) return palabras.findIndex((w) => w.startsWith(s.join('')));
  const junto = s.join('');
  for (let i = 0; i < palabras.length; i++) {
    // Las palabras seguidas.
    if (i + s.length <= palabras.length && s.every((p, k) => palabraCasa(palabras[i + k]!, p))) return i;
    // Todo junto en una palabra escrita («plan total») o lo escrito separado que va junto («rino modelacion»).
    if (s.length > 1 && palabraCasa(palabras[i]!, junto)) return i;
    for (let n = 2; n <= 3 && i + n <= palabras.length; n++) {
      if (s.length === 1 && palabraCasa(palabras.slice(i, i + n).join(''), junto)) return i;
    }
  }
  return -1;
}

/**
 * Los servicios que nombra el texto, en el orden en que aparecen. Varios servicios pueden compartir un
 * sinónimo («complemento*»: alfavit, gammaplus y betacal): salen todos. Pura.
 */
export function serviciosEnTexto(texto: string): string[] {
  const palabras = textoComparable(texto).split(' ').filter(Boolean);
  return Object.entries(ALIAS)
    .map(([nombre, sinonimos]) => [nombre, Math.min(...sinonimos.map((s) => posicionDelSinonimo(palabras, s)).filter((p) => p >= 0))] as const)
    .filter(([, p]) => Number.isFinite(p))
    .sort((x, y) => x[1] - y[1])
    .map(([nombre]) => nombre);
}
