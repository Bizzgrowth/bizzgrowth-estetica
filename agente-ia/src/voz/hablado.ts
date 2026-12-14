import { createHash } from 'node:crypto';

/**
 * Propuesta (audio natural,; el cliente pidió audios «como una asesora hablando, no un texto leído»):
 * reescribe para hablarse el texto que ya dejó limpio `textoParaVoz` (sin nombre, datos, enlaces ni emojis). Puro y
 * determinista (sin azar: la muletilla sale de una huella del texto), para que se pruebe sin red. No cambia lo que dice
 * la respuesta: solo cómo se lee (sin viñetas ni formatos, frases cortas, una muletilla suave al empezar y los números
 * dichos como se hablan).
 */

const UNIDADES = [
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce',
  'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro',
  'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve',
];
const DECENAS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const CENTENAS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];

function menorQueMil(n: number): string {
  if (n < 30) return UNIDADES[n]!;
  if (n < 100) {
    const u = n % 10;
    return u === 0 ? DECENAS[n / 10]! : `${DECENAS[Math.floor(n / 10)]} y ${UNIDADES[u]}`;
  }
  if (n === 100) return 'cien';
  const resto = n % 100;
  return resto === 0 ? CENTENAS[n / 100]! : `${CENTENAS[Math.floor(n / 100)]} ${menorQueMil(resto)}`;
}

/** «uno» → «un», «veintiuno» → «veintiún», «treinta y uno» → «treinta y un» (delante de «mil» o de un nombre masculino). */
function apocopa(texto: string): string {
  return texto.replace(/veintiuno$/, 'veintiún').replace(/uno$/, 'un');
}

/** Un entero de 0 a 999.999.999 en palabras («1500» → «mil quinientos»). Fuera de ese rango, los dígitos tal cual. */
export function enPalabras(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n >= 1_000_000_000) return String(n);
  if (n < 1000) return menorQueMil(n);
  const partes: string[] = [];
  const millones = Math.floor(n / 1_000_000);
  const miles = Math.floor((n % 1_000_000) / 1000);
  const resto = n % 1000;
  if (millones) partes.push(millones === 1 ? 'un millón' : `${apocopa(menorQueMil(millones))} millones`);
  if (miles) partes.push(miles === 1 ? 'mil' : `${apocopa(menorQueMil(miles))} mil`);
  if (resto) partes.push(menorQueMil(resto));
  return partes.join(' ');
}

/** Palabras en singular masculino que acaban en «a» (para «un día», no «una día»). */
const MASCULINAS = /^(?:d[ií]as?|mapas?|planetas?|problemas?|programas?|sistemas?|temas?|d[ií]as)$/i;
/** ¿La palabra que sigue a un «1» es femenina? («una hora», «una sesión»; «un día», «un mes»). */
function esFemenina(palabra: string): boolean {
  return !MASCULINAS.test(palabra) && /(?:a|as|ión|iones|dad|dades|ud|ez)$/i.test(palabra);
}

/** Los números del texto dichos como se hablan. Deja los códigos («CO2», «3D») y los números largos (teléfonos) tal cual. */
function numerosHablados(texto: string): string {
  let t = texto.replace(/(\d)\s?%/g, '$1 por ciento');
  // «30-45 minutos» → «30 a 45 minutos»; en lo demás un guion entre números separa («17-21» → «17, 21»).
  t = t.replace(/(?<![\p{L}\d.,/#-])(\d+)\s?[-–]\s?(\d+)(?=\s+(?:minutos?|horas?|d[ií]as?|semanas?|meses|a[ñn]os?|sesiones|veces|mil|por ciento)\b)/giu, '$1 a $2');
  t = t.replace(/(\d)\s?[-–]\s?(\d)/g, '$1, $2');
  return t.replace(/(?<![\p{L}\d#])(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2})(?!\d))?(?![\p{L}\d])/gu, (m, entero: string, decimal: string | undefined, posicion: number, todo: string) => {
    const limpio = entero.replace(/\./g, '');
    if (limpio.length >= 7 && !entero.includes('.')) return m;
    const n = Number(limpio);
    if (n >= 1_000_000_000) return m;
    let dicho = enPalabras(n);
    if (decimal !== undefined) return `${dicho} coma ${decimal.split('').map((d) => UNIDADES[Number(d)]).join(' ')}`;
    if (n % 10 === 1 && n % 100 !== 11) {
      const siguiente = /^\s+(\p{L}+)/u.exec(todo.slice(posicion + m.length))?.[1];
      if (siguiente) dicho = dicho.replace(/(?:veinti)?uno$/, (u) => (esFemenina(siguiente) ? u.replace(/uno$/, 'una') : u === 'veintiuno' ? 'veintiún' : 'un'));
    }
    return dicho;
  });
}

/** Abreviaturas y signos que la voz leería mal. */
function sinAbreviaturas(texto: string): string {
  return texto
    .replace(/\b(?:Dra|Prof)\.?(?=\s)/g, 'profesional')
    .replace(/\bDr\.?(?=\s)/g, 'profesional')
    .replace(/\baprox\./gi, 'aproximadamente')
    .replace(/\betc\./gi, 'etcétera')
    .replace(/\bp\.\s?ej\./gi, 'por ejemplo')
    .replace(/\bAv\.(?=\s)/g, 'avenida')
    .replace(/\by\/o\b/gi, 'y o')
    .replace(/\s&\s/g, ' y ')
    .replace(/(?<=\p{L})\/(?=\p{L})/gu, ' o ');
}

/** Frases más largas que esto se parten en una conjunción: una asesora no habla de un tirón. ESTIMACIÓN. */
const FRASE_LARGA = 150;
/** Parte una frase larga en la primera coma que la deja en dos frases de buen tamaño (con «pero», «porque», «y»…). */
function frasesCortas(frase: string): string {
  if (frase.length <= FRASE_LARGA) return frase;
  const corte = /,\s+(?=(?:pero|porque|ya que|mientras|aunque|y|as[ií] que|por eso|adem[aá]s)\b)/giu;
  let mejor = -1;
  for (let m = corte.exec(frase); m; m = corte.exec(frase)) {
    if (m.index >= 50 && frase.length - m.index >= 40 && (mejor < 0 || Math.abs(m.index - frase.length / 2) < Math.abs(mejor - frase.length / 2))) mejor = m.index;
  }
  if (mejor < 0) return frase;
  const resto = frase.slice(mejor).replace(/^,\s+/, '');
  return `${frase.slice(0, mejor)}. ${resto.charAt(0).toUpperCase()}${resto.slice(1)}`;
}

/** Muletillas suaves con las que empieza a hablar una asesora (una por audio, según una huella del texto). */
export const MULETILLAS: readonly string[] = ['Mira, ', 'Te cuento, ', 'Bueno, ', 'A ver, ', 'Claro, '];
/** Primeras palabras que se pueden pasar a minúscula tras una muletilla (comunes, nunca un nombre propio ni una sigla). */
const ARRANQUES_COMUNES = /^(?:la|el|los|las|una|un|es|se|te|tu|tus|para|en|lo|nuestra|nuestro|nuestras|nuestros|si|cuando|esta|este|ese|esa|esto|eso|hoy|ah[ií]|all[ií]|puedes|podemos|tenemos|estamos|contamos|normalmente|generalmente|por|con|hacemos|manejamos|dura|cada|ese|depende)$/i;
/** Quien ya abre con un saludo, un acuse o una pregunta no lleva otra muletilla. */
const YA_EMPIEZA_HABLADO = /^(?:[¡¿]|hola|buen|claro|mira|bueno|perfecto|listo|entiendo|gracias|con gusto|te cuento|a ver|ok|vale|dale|genial|por supuesto|desde luego|s[ií]\b|no\b)/i;

function muletilla(texto: string): string {
  const huella = createHash('sha256').update(texto).digest()[0] ?? 0;
  return MULETILLAS[huella % MULETILLAS.length]!;
}

/**
 * El texto de una nota de voz sintética reescrito para hablarse: sin viñetas ni formatos, sin paréntesis ni guiones, con
 * las abreviaturas dichas, los números en palabras, frases de largo humano y una muletilla suave al empezar. Entrada: lo
 * que deja `textoParaVoz`. Pura y determinista. Si no queda nada, vacío.
 */
export function textoParaHablar(texto: string): string {
  let t = texto.normalize('NFC');
  t = t.replace(/[*_~`#>]+/g, '').replace(/^[ \t]*(?:[-•·]|\d{1,2}[.)])[ \t]+/gmu, '');
  // Cada línea es una frase: si no cierra con puntuación, se cierra con un punto.
  t = t
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/[.!?…:;]$/.test(l) ? l : `${l}.`))
    .join(' ');
  t = t
    .replace(/\s*\(([^)]*)\)/g, ', $1,')
    .replace(/\s[-–—]\s|\s?—\s?/g, ', ')
    .replace(/;\s*/g, '. ');
  t = sinAbreviaturas(t);
  t = numerosHablados(t);
  t = t
    .replace(/,\s*,/g, ',')
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/:\s*\./g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/\.\s+(?=[a-záéíóúñ])/g, (m) => m)
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();
  // Frases cortas: se mira cada una por separado.
  t = t
    .split(/(?<=[.!?…])\s+/u)
    .map(frasesCortas)
    .join(' ');
  if (!t) return '';
  const primera = /^(\p{L}+)/u.exec(t)?.[1] ?? '';
  if (!YA_EMPIEZA_HABLADO.test(t) && ARRANQUES_COMUNES.test(primera)) {
    t = `${muletilla(t)}${t.charAt(0).toLowerCase()}${t.slice(1)}`;
  }
  return t.trim();
}
