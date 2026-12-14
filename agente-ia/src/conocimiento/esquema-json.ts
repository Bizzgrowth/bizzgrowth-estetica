/**
 * Validador de JSON Schema (draft-07) para el cerebro. Solo las
 * palabras que usa `conocimiento/cerebro/cerebro.schema.json`; una palabra que
 * no conoce es un ERROR, no se ignora: si la estructura del esquema cambia,
 * el cerebro no se carga (falla cerrado) en vez de pasar sin validar.
 *
 * Sin dependencias: el agente no lleva ajv y el esquema es pequeño.
 */

type Esquema = Record<string, unknown>;

/** Palabras que solo anotan (no restringen). */
const ANOTACIONES = new Set(['$schema', '$id', 'title', 'description']);
/** Palabras que restringen y que este validador sabe aplicar. */
const CONOCIDAS = new Set([
  '$ref',
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'enum',
  'pattern',
  'minLength',
  'minItems',
  'maxItems',
  'minimum',
  'definitions',
]);

export interface ErrorEsquema {
  ruta: string;
  mensaje: string;
}

/** Valida `valor` contra `esquema` (con `raiz` para resolver `$ref`). Devuelve los errores (vacío: válido). */
export function validarEsquema(valor: unknown, esquema: Esquema, raiz: Esquema = esquema, ruta = '$', tope = 50): ErrorEsquema[] {
  const errores: ErrorEsquema[] = [];
  validar(valor, esquema, raiz, ruta, errores, tope);
  return errores;
}

function validar(valor: unknown, esquema: Esquema, raiz: Esquema, ruta: string, errores: ErrorEsquema[], tope: number): void {
  if (errores.length >= tope) return;
  const error = (mensaje: string) => errores.push({ ruta, mensaje });
  for (const clave of Object.keys(esquema)) {
    if (!ANOTACIONES.has(clave) && !CONOCIDAS.has(clave)) {
      error(`palabra del esquema no soportada: «${clave}»`);
      return;
    }
  }
  if (typeof esquema['$ref'] === 'string') {
    const destino = resolver(esquema['$ref'], raiz);
    if (!destino) {
      error(`$ref sin destino: ${esquema['$ref']}`);
      return;
    }
    validar(valor, destino, raiz, ruta, errores, tope);
    return;
  }
  const tipo = esquema['type'];
  if (typeof tipo === 'string' && !esDelTipo(valor, tipo)) {
    error(`se esperaba ${tipo}`);
    return;
  }
  if (Array.isArray(esquema['enum']) && !esquema['enum'].includes(valor as never)) error(`valor fuera del enum: ${JSON.stringify(valor)?.slice(0, 60)}`);
  if (typeof valor === 'string') {
    if (typeof esquema['minLength'] === 'number' && [...valor].length < esquema['minLength']) error(`más corto que ${esquema['minLength']}`);
    if (typeof esquema['pattern'] === 'string' && !new RegExp(esquema['pattern'], 'u').test(valor)) error(`no cumple el patrón ${esquema['pattern']}`);
  }
  if (typeof valor === 'number' && typeof esquema['minimum'] === 'number' && valor < esquema['minimum']) error(`menor que ${esquema['minimum']}`);
  if (Array.isArray(valor)) {
    if (typeof esquema['minItems'] === 'number' && valor.length < esquema['minItems']) error(`menos de ${esquema['minItems']} elementos`);
    if (typeof esquema['maxItems'] === 'number' && valor.length > esquema['maxItems']) error(`más de ${esquema['maxItems']} elementos`);
    const items = esquema['items'];
    if (items && typeof items === 'object' && !Array.isArray(items)) {
      valor.forEach((v, i) => validar(v, items as Esquema, raiz, `${ruta}[${i}]`, errores, tope));
    }
  }
  if (valor && typeof valor === 'object' && !Array.isArray(valor)) {
    const objeto = valor as Record<string, unknown>;
    const propiedades = (esquema['properties'] ?? {}) as Record<string, Esquema>;
    for (const requerida of (esquema['required'] as string[] | undefined) ?? []) {
      if (!(requerida in objeto)) error(`falta «${requerida}»`);
    }
    for (const [clave, v] of Object.entries(objeto)) {
      const sub = propiedades[clave];
      if (sub) validar(v, sub, raiz, `${ruta}.${clave}`, errores, tope);
      else if (esquema['additionalProperties'] === false) error(`propiedad no permitida: «${clave}»`);
      else if (esquema['additionalProperties'] && typeof esquema['additionalProperties'] === 'object') {
        validar(v, esquema['additionalProperties'] as Esquema, raiz, `${ruta}.${clave}`, errores, tope);
      }
    }
  }
}

function esDelTipo(valor: unknown, tipo: string): boolean {
  switch (tipo) {
    case 'object':
      return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
    case 'array':
      return Array.isArray(valor);
    case 'string':
      return typeof valor === 'string';
    case 'integer':
      return typeof valor === 'number' && Number.isInteger(valor);
    case 'number':
      return typeof valor === 'number' && Number.isFinite(valor);
    case 'boolean':
      return typeof valor === 'boolean';
    case 'null':
      return valor === null;
    default:
      return false;
  }
}

/** Solo referencias locales «#/definitions/x». */
function resolver(ref: string, raiz: Esquema): Esquema | null {
  const m = /^#\/definitions\/([A-Za-z0-9_-]+)$/.exec(ref);
  if (!m) return null;
  const definiciones = raiz['definitions'] as Record<string, Esquema> | undefined;
  return definiciones?.[m[1] ?? ''] ?? null;
}
