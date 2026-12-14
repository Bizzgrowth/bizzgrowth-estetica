
/**
 * QA: el conocimiento del negocio se sembró desde documentos de trabajo y trae marcas que al negocio no le
 * dicen nada: el tipo como identificador («criterio_negocio»), la fuente como etiqueta de carga («base:DRA»,
 * «cerebro:H-004 (CONTRADICTORIA)», «web:consultoria-estrategica») y, dentro del texto, de qué documento salió cada versión
 * («J:», «XLSX [191]», «SERVICIOS.md:», «:»). Esto lo traduce al MOSTRARLO; lo guardado no se toca
 * y en el editor sigue entero.
 */

/** Nombres de los tipos sembrados. Uno nuevo que escriba el negocio se muestra tal cual. */
const CATEGORIAS: Record<string, string> = {
  datos_negocio: 'Datos del negocio',
  reglas_servicios: 'Reglas de los servicios',
  criterio_negocio: 'Criterio del negocio',
  contradiccion: 'Datos a aclarar',
  pregunta_frecuente: 'Preguntas frecuentes',
  asesoria: 'Asesoría',
  cuidados: 'Cuidados',
  promociones: 'Promociones',
};

/** «criterio_negocio» → «Criterio del negocio»; un tipo propio («Parqueadero») queda igual. */
export function nombreCategoriaConocimiento(categoria: string): string {
  const conocido = CATEGORIAS[categoria];
  if (conocido) return conocido;
  if (/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(categoria)) {
    const texto = categoria.replace(/_/g, ' ');
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  }
  return categoria;
}

/** Lo que la persona escribe en «Tema de la lista»: si es el nombre de uno conocido, se guarda su identificador. */
export function categoriaDesdeNombre(nombre: string, existentes: readonly string[]): string {
  const buscado = nombre.trim().toLocaleLowerCase('es');
  const todas = [...new Set([...existentes, ...Object.keys(CATEGORIAS)])];
  return todas.find(c => nombreCategoriaConocimiento(c).toLocaleLowerCase('es') === buscado) ?? nombre;
}

/** Prefijo de una fuente de la carga inicial: «base:», «cerebro:», «web:», «faq:», «P20:», «negocio:». */
const FUENTE_CARGA = /^(base|cerebro|web|faq|p20|negocio)\s*:\s*(.*)$/is;

/**
 * QA (2): señales de una fuente técnica, que nunca se muestra: rutas («docs/auditoria/v3-externa/»), nombres de
 * archivo con extensión, referencias a línea («:5990»), página («p. 4»), fila u hoja de cálculo, rótulos de documento
 * («fuente DOC, P20») y códigos (identificadores hexadecimales).
 */
const SENALES_TECNICAS: readonly RegExp[] = [
  /[A-Za-z_-]\/|\/[A-Za-z_]/,
  /\.(?:md|json|xlsx?|docx?|pdf|csv|txt|pptx?|ts|js|mjs|sql|ya?ml)\b/i,
  /(?<![\d\s]):\d+/,
  /\bp(?:[aá]g(?:ina)?)?\.\s*\d+/i,
  /\bfila\s+\d+/i,
  /\bhoja\b/i,
  /\b(?:DOC|XLSX|AUD|P\d{1,3})\b/,
  /\b[DPH]-\d{2,4}\b/,
  /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/,
];

function esTecnica(texto: string): boolean {
  return SENALES_TECNICAS.some(r => r.test(texto));
}

/** Un archivo de código («generar-propuesta.ts», «hechos.json»): sale del propio sistema, no de un documento del negocio. */
const CODIGO = /\.(?:ts|js|mjs|json|sql|ya?ml)\b/i;

/** ¿La fuente no la escribió el negocio (etiqueta de la carga inicial o referencia técnica)? En el editor va en palabras. */
export function esFuenteDeCarga(fuente: string | null | undefined): boolean {
  const texto = (fuente ?? '').trim();
  return FUENTE_CARGA.test(texto) || esTecnica(texto);
}

/**
 * La fuente en palabras, una sola vez: «base:DRA» → «Indicado por el negocio», «web:premium» → «Página web de la
 * negocio», «negocio: Archivo … (docs-nuevos/…xlsx hoja «Hoja 1» · fila 47)» → «Documentos del negocio». Una fuente que
 * escribió el negocio («Recepción, ») se deja como está; si trae una ruta, un archivo o un código, se dice en
 * general de dónde salió y nunca la referencia.
 */
export function nombreFuenteConocimiento(fuente: string | null | undefined): string {
  const texto = (fuente ?? '').trim();
  if (!texto) return 'Sin fuente';
  const carga = FUENTE_CARGA.exec(texto);
  if (!carga) {
    if (/negocioejemplo\.com/i.test(texto)) return 'Página web del negocio';
    if (CODIGO.test(texto) && !/\.(?:xlsx?|docx?|pdf|csv|md)\b/i.test(texto)) return 'Base de conocimiento';
    if (esTecnica(texto)) return 'Documentos del negocio';
    return limpiarTextoConocimiento(texto) || 'Sin fuente';
  }
  const tipo = carga[1]!.toLowerCase();
  const detalle = carga[2] ?? '';
  if (tipo === 'web') return 'Página web del negocio';
  if (tipo === 'faq') return 'Preguntas frecuentes del negocio';
  if (tipo === 'p20') return 'Documentos del negocio';
  if (tipo === 'negocio' || tipo === 'negocio') {
    return /decisi[oó]n registrada|respuesta escrita|acordad/i.test(detalle) ? 'Acordado con el negocio' : 'Documentos del negocio';
  }
  if (/\bDRA\b/.test(detalle)) return 'Indicado por el negocio';
  if (/\bresponsable\b|\bD-\d+/.test(detalle)) return 'Acordado con el negocio';
  return 'Base de conocimiento';
}

/** Rótulos de documento con que empezaba cada versión: «J:», «XLSX:», «DOC (Total Face) y AUD:», «Fichas (A):». */
const DOCUMENTO = String.raw`(?:J|XLSX|DOC|AUD|MAR|R|A|X|D|P\d+|DRA|Borrador|[Ff]ichas|[\w-]+\.md)(?:\s*\([^()]*\))?`;
const ROTULO = new RegExp(String.raw`(^|\|\s*|;\s*|Versiones:\s*|Resuelto:\s*)(?:${DOCUMENTO}(?:\s*(?:,|\by\b|/)\s*${DOCUMENTO})*)\s*:\s*`, 'g');
/** «:» delante de lo que se decidió. */
const DECISION = /\b[DPH]-\d{2,4}(?:\s*\(\d{1,2}-[a-zé]{3,4}\))?\s*:\s*/g;
/** Citas entre corchetes que solo sirven al equipo: «[base:XLSX [62], [134]]», «[: …]», «[191]». */
const CORCHETES = /\s*\[(?:[^[\]]|\[[^\]]*\])*\]/g;
const CITA_EN_CORCHETES = /base:|DECISI|XLSX|\b[DPH]-\d|^\s*\[?\d+\]?\s*$/;
/** Entre paréntesis, solo de dónde salió: «(XLSX [191], [263])», «(regla 2)», «(097)», «», «(H-004 …)». */
const PARENTESIS_FUENTE = /\s*\((?:XLSX|DOC|regla\s+\d+|\d{3}(?=[,)])|[DPH]-\d{2,4})[^()]*\)/g;
/** Nombres de archivo: «SERVICIOS.md», «hechos.json». */
const ARCHIVO = /\s*\b[\w-]+\.(?:md|json|xlsx|docx?|pdf|csv)\b/gi;
/** Marcas sueltas de la carga: «cerebro:H-004», «base:contradicciones». */
const MARCA_CARGA = /\b(?:base|cerebro|web|faq|P20):[\w,-]+/g;

/** Quita de un texto las marcas de los documentos de trabajo y deja lo que se dice. */
export function limpiarTextoConocimiento(texto: string | null | undefined): string {
  if (!texto) return '';
  const limpio = texto
    .replace(CORCHETES, cita => (CITA_EN_CORCHETES.test(cita.trim().slice(1, -1)) ? '' : cita))
    .replace(PARENTESIS_FUENTE, '')
    .replace(DECISION, '')
    .replace(ROTULO, '$1')
    .replace(ARCHIVO, '')
    .replace(MARCA_CARGA, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/\(\s*[;,]\s*/g, '(')
    .replace(/\s*[;,]\s*\)/g, ')');
  return limpio
    .replace(/^[\s·:;,.-]+/, '')
    .replace(/\s*·\s*$/, '')
    .trim();
}

/**
 * Lo que se muestra en la lista. Un dato a aclarar («Versiones: … Resuelto: …») muestra lo que quedó; las versiones
 * viejas siguen en el editor.
 */
export function resumenConocimiento(valor: string): string {
  const resuelto = /Resuelto:\s*([\s\S]+)$/.exec(valor);
  if (resuelto) return `Quedó así: ${limpiarTextoConocimiento(resuelto[1])}`;
  return limpiarTextoConocimiento(valor.replace(/^\s*Versiones:\s*/, 'Hay versiones distintas: '));
}

/** En un formulario, la fuente de la carga inicial («base:DRA», «base:») va en palabras; la que escribió el negocio, tal cual. */
export function fuenteEnFormulario(fuente: string | null): string {
  if (!fuente) return '';
  return esFuenteDeCarga(fuente) ? nombreFuenteConocimiento(fuente) : fuente;
}
