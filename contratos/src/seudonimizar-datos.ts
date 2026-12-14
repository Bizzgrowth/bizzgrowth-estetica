/**
 * (y 18, protección de datos): **seudonimizar los datos de una persona antes de que un texto salga al
 * modelo de IA**, y reponerlos después. Compartido (contratos) para que el CRM y el agente usen la MISMA regla.
 *
 * Por qué aquí: «Llenar con IA» de la ficha manda al modelo, en claro, las líneas del cliente con su nombre,
 * documento, fecha de nacimiento, celular, correo y dirección. El agente ya tapaba esos datos en sus turnos
 * (`agente-ia/src/cerebro/seudonimiza.ts`), pero esa regla vive solo en el agente y depende de sus
 * catálogos. Esta es la equivalente, sin dependencias, con la misma forma de marcadores:
 *
 *   [NOMBRE_n] · [DOC_n] · [TEL_n] · [CORREO_n] · [FECHA_n] · [DIRECCION_n]
 *
 * El mismo valor lleva siempre el mismo marcador (también entre llamadas con el mismo `mapa`), y cada palabra de un
 * nombre lleva el suyo (el modelo puede separar nombres y apellidos: «[NOMBRE_1] [NOMBRE_2]»). El `mapa` (marcador →
 * valor) solo vive en memoria de quien llama y NUNCA sale al modelo. Lo que el modelo devuelve con marcadores se repone
 * con {@link reponerMarcadores}; un marcador que no se pudo reponer se descarta ({@link contieneMarcador}).
 *
 * Qué tapa:
 *  - correo; dirección postal colombiana («Calle 45 # 12-30», «Cra 7 No. 45-12 apto 301»), salvo las públicas que se
 *    pasen (la del negocio);
 *  - fecha de nacimiento: una fecha completa con la palabra «nací», «nacimiento», «cumpleaños», «date of birth»… delante,
 *    o con un año de hace 10 años o más; y el año solo con esa palabra. Una fecha de agenda (de este año) queda en claro;
 *  - pasaporte (1 a 3 letras y 5 a 10 cifras), celular colombiano (3XXXXXXXXX, con o sin +57) y número de 6 a 12 cifras
 *    (documento) que no es un monto («300.000 pesos», «$300.000»);
 *  - nombres: lo que sigue a «me llamo», «mi nombre es», «nombre completo:», «Full name:», «a nombre de», «la cita es
 *    para», «soy» (con mayúscula), «mi hija/mamá/esposo…»; y los nombres que ya se conocen (el del contacto, el de la
 *    ficha). Cada palabra reconocida se tapa en TODO el texto.
 * Qué no tapa: la edad, el tipo de documento («CC», «TI»), lo que ella cuente de su salud, y un nombre suelto sin
 * contexto ni conocido de antes (riesgo residual, el mismo).
 */

export type ClaseMarcadorDato = 'NOMBRE' | 'DOC' | 'TEL' | 'CORREO' | 'FECHA' | 'DIRECCION';

/** Un marcador cualquiera, en cualquier parte de un texto. */
export const PATRON_MARCADOR_DATO = /\[(?:NOMBRE|DOC|TEL|CORREO|FECHA|DIRECCION)_\d+\]/gu;

export interface DatosSeudonimizados {
  /** El texto con marcadores: lo único que puede salir al modelo. */
  texto: string;
  /** Marcador → valor real. Solo en memoria; nunca al modelo ni a un registro. */
  mapa: Record<string, string>;
}

export interface OpcionesSeudonimizarDatos {
  /** Un mapa anterior: los mismos valores conservan su marcador. */
  mapa?: Readonly<Record<string, string>>;
  /** Nombres que ya se conocen (el del contacto, el de la ficha): sus palabras se tapan donde aparezcan. */
  nombresConocidos?: readonly (string | null | undefined)[];
  /** Direcciones que el modelo sí puede leer (la del negocio). Se comparan por sus tres primeros números. */
  direccionesPublicas?: readonly string[];
  /** Para decidir si una fecha es de nacimiento (por defecto, el año actual). */
  anioActual?: number;
}

const MESES = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre';
const FECHA_COMPLETA = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:\d{1,2}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?((?:19|20)\d{2})|((?:19|20)\d{2})\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{1,2}|\d{1,2}\s+(?:de\s+)?(?:${MESES})\.?\s+(?:de\s+|del\s+)?((?:19|20)\d{2})|(?:${MESES})\.?\s+\d{1,2}\s*(?:de\s+|del\s+|,\s*)?((?:19|20)\d{2}))(?![\p{L}\p{N}])`,
  'giu',
);
const CONTEXTO_NACIMIENTO = /(?:nac[ií]|naci[oó]|nacid[oa]|nacimiento|f\.?\s?nac|cumplea[nñ]os|born|birth|dob)/iu;
const ANIO_DE_NACIMIENTO = new RegExp(String.raw`(${CONTEXTO_NACIMIENTO.source}[^.!?\n\d\[]{0,30}?)((?:19|20)\d{2})(?!\d)`, 'giu');
/** Una fecha con un año de hace tantos años o más es de nacimiento aunque no lleve la palabra. */
const ANIOS_FECHA_DE_NACIMIENTO = 10;

const CORREO = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const VIA = 'calle|cll|cl|carrera|cra|kra|kr|cr|crr|avenida|av|ak|ac|transversal|tv|trans|diagonal|dg|diag|circular|cq|autopista';
const COMPLEMENTO = String.raw`(?:\s*,?\s*(?:apto|apartamento|apt|interior|int|torre|casa|bloque|piso|oficina|of|local)\.?\s*[\p{L}\d-]+)*`;
const DIRECCION = new RegExp(
  [
    String.raw`(?<![\p{L}\p{N}])(?:${VIA})\.?\s*\d{1,3}\s*[a-z]?(?:\s*bis)?\s*[a-z]?(?:\s*(?:sur|norte|este|oeste))?\s*(?:#|n[oº°]\.?|num(?:ero)?\.?|n[uú]mero)?\s*\d{1,3}\s*[a-z]?\s*(?:-|\s)\s*\d{1,3}(?:\s*(?:sur|norte|este|oeste))?${COMPLEMENTO}`,
    String.raw`(?<![\p{L}\p{N}])(?:mz|manzana)\.?\s*[\p{L}\d]+\s*(?:casa|lote|lt)\.?\s*\d+${COMPLEMENTO}`,
  ].join('|'),
  'giu',
);
const PASAPORTE = /(?<![\p{L}\p{N}])[A-Za-z]{1,3}\d{5,10}(?![\p{L}\p{N}])/gu;
/** 6 a 12 cifras, con puntos, espacios o guiones entre grupos; un «+» delante se toma con el número. */
const NUMERO = /(?<![\p{L}\p{N}$])\+?\d(?:\d|[ .-](?=\d)){5,16}(?![\p{L}\p{N}])/gu;
const DE_DINERO = /^\s*(?:pesos|cop|mil|k|lucas|palos|usd|d[oó]lares)\b/iu;

/** Lo que se pone antes de un nombre. `mayuscula`: solo vale si la primera palabra va con mayúscula inicial. */
const CONTEXTOS_NOMBRE: { patron: RegExp; mayuscula: boolean }[] = [
  { patron: /\b(?:me llamo|mi nombre es|mi nombre:|te habla|le habla|te escribe|les escribe)\s+/giu, mayuscula: false },
  { patron: /\b(?:a nombre de|la cita es para|la cita para|la asesor[ií]a es para|nombre completo\s*:?|full name\s*:?|nombre\s*:|name\s*:)\s*/giu, mayuscula: false },
  { patron: /\b(?:mi|para mi|de mi|a mi) (?:hija|hijo|mam[aá]|madre|pap[aá]|padre|esposa|esposo|novia|novio|hermana|hermano|amiga|amigo|t[ií]a|t[ií]o|abuela|abuelo|pareja|acompa[nñ]ante|acudiente)\s+/giu, mayuscula: false },
  { patron: /\b(?:soy)\s+/giu, mayuscula: true },
];
/** Partículas de un nombre compuesto («María de los Ángeles»): no se tapan solas. */
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'da', 'van', 'von', 'san', 'santa']);
/** Palabras que nunca son parte del nombre que sigue al contexto («soy alérgica», «me llamo y quiero…»). */
const NO_NOMBRE = new Set([
  'y', 'e', 'o', 'u', 'pero', 'tengo', 'tiene', 'naci', 'nacio', 'vivo', 'vive', 'mi', 'mis', 'con', 'quiero', 'quisiera', 'para', 'que',
  'porque', 'cc', 'ti', 'ce', 'cedula', 'documento', 'pasaporte', 'una', 'un', 'al', 'a', 'en', 'por', 'su', 'tu', 'muy', 'mas',
  'cliente', 'nueva', 'nuevo', 'cliente', 'interesada', 'interesado', 'gracias', 'hola', 'buenas', 'buenos', 'dias', 'tardes',
  'noches', 'bien', 'asi', 'aqui', 'yo', 'como', 'cuando', 'desde', 'hace', 'ya', 'no', 'si', 'es', 'esta', 'estoy', 'tambien',
  'solo', 'me', 'te', 'le', 'lo', 'se', 'la', 'el', 'los', 'las', 'de', 'del', 'mayor', 'alergica', 'alergico',
  'embarazada', 'casada', 'casado', 'soltera', 'soltero', 'doctora', 'doctor', 'senora', 'senor', 'tengo', 'años', 'anos',
  'correo', 'celular', 'telefono', 'whatsapp', 'email', 'date', 'birth', 'of', 'cedula', 'identidad',
]);
/** Nombres que también son palabras del negocio: de un nombre conocido, solo se tapan con mayúscula inicial. */
const AMBIGUAS = new Set(['luz', 'paz', 'sol', 'mar', 'rosa', 'flor', 'cruz', 'pilar', 'gloria', 'angeles', 'clara', 'blanca', 'victoria', 'esperanza', 'salud', 'piel']);

const sinTildes = (p: string): string => p.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const escapar = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tresNumeros = (d: string): string => (d.match(/\d+/g) ?? []).slice(0, 3).join('-');

/** «12/03/1990», «1990-03-12», «12 de marzo de 1990» → ¿fecha real? (para dejar en claro las de la agenda). */
function esFechaNumerica(m: string): boolean {
  const x = /^(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})$/.exec(m.trim());
  if (!x) return false;
  const [a, b, c] = [Number(x[1]), Number(x[2]), Number(x[3])];
  const [d, mes, anio] = x[1]!.length === 4 ? [c, b, a] : [a, b, c];
  return mes >= 1 && mes <= 12 && d >= 1 && d <= 31 && anio >= 1900;
}

/** Las palabras de nombre que siguen a un contexto (hasta 6), con las partículas de en medio. */
function nombreTrasContexto(cola: string, mayuscula: boolean): string[] {
  const palabras = cola.split(/\s+/u).slice(0, 8);
  const salida: string[] = [];
  for (let i = 0; i < palabras.length && salida.length < 6; i++) {
    const cruda = palabras[i] ?? '';
    const palabra = cruda.replace(/[^\p{L}\p{M}'’-]+$/u, '');
    const corte = palabra !== cruda; // «Laura,» termina el nombre después de esta palabra
    if (!/^[\p{L}\p{M}'’-]{2,}$/u.test(palabra)) break;
    const n = sinTildes(palabra);
    if (PARTICULAS.has(n) && salida.length > 0) {
      if (corte) break;
      continue;
    }
    if (NO_NOMBRE.has(n) || PARTICULAS.has(n)) break;
    if (salida.length === 0 && mayuscula && !/^\p{Lu}/u.test(palabra)) break;
    salida.push(palabra);
    if (corte) break;
  }
  return salida;
}

/**
 * Tapa los datos de una persona en `texto`. Pura salvo el año por defecto. Ver la cabecera del archivo para qué tapa.
 */
export function seudonimizarDatos(texto: string, opciones: OpcionesSeudonimizarDatos = {}): DatosSeudonimizados {
  const mapa: Record<string, string> = { ...(opciones.mapa ?? {}) };
  const anioActual = opciones.anioActual ?? new Date().getUTCFullYear();
  const publicas = new Set((opciones.direccionesPublicas ?? []).map(tresNumeros).filter(Boolean));
  const marcador = (clase: ClaseMarcadorDato, valor: string): string => {
    const comparar = clase === 'NOMBRE' ? sinTildes(valor) : valor;
    const ya = Object.entries(mapa).find(([k, v]) => k.startsWith(`[${clase}_`) && (clase === 'NOMBRE' ? sinTildes(v) : v) === comparar);
    if (ya) return ya[0];
    const n = Object.keys(mapa).filter(k => k.startsWith(`[${clase}_`)).length + 1;
    const k = `[${clase}_${n}]`;
    mapa[k] = valor;
    return k;
  };

  let t = texto.normalize('NFC');

  // Nombres primero, sobre el texto original (los contextos todavía se leen), pero se reemplazan al final.
  const palabrasNombre = new Map<string, { valor: string; soloMayuscula: boolean }>();
  for (const { patron, mayuscula } of CONTEXTOS_NOMBRE) {
    const re = new RegExp(patron.source, patron.flags);
    for (let m = re.exec(t); m; m = re.exec(t)) {
      for (const palabra of nombreTrasContexto(t.slice(m.index + m[0].length), mayuscula)) {
        palabrasNombre.set(sinTildes(palabra), { valor: palabra, soloMayuscula: false });
      }
    }
  }
  // Las palabras de nombre del mapa anterior se siguen tapando aunque esta vez no vengan con su contexto.
  const delMapa = Object.entries(mapa).filter(([k]) => k.startsWith('[NOMBRE_')).map(([, v]) => v);
  for (const conocido of [...delMapa, ...(opciones.nombresConocidos ?? [])]) {
    for (const palabra of (conocido ?? '').split(/\s+/u)) {
      const limpia = palabra.replace(/[^\p{L}\p{M}'’-]/gu, '');
      const n = sinTildes(limpia);
      if (limpia.length < 2 || PARTICULAS.has(n) || NO_NOMBRE.has(n) || palabrasNombre.has(n)) continue;
      palabrasNombre.set(n, { valor: limpia, soloMayuscula: AMBIGUAS.has(n) });
    }
  }

  t = t.replace(CORREO, m => marcador('CORREO', m));
  t = t.replace(FECHA_COMPLETA, (m: string, a1?: string, a2?: string, a3?: string, a4?: string, ...resto: unknown[]) => {
    const desde = resto.find(r => typeof r === 'number') as number;
    const entero = resto.find(r => typeof r === 'string') as string;
    const anio = Number(a1 ?? a2 ?? a3 ?? a4);
    const nacimiento = CONTEXTO_NACIMIENTO.test(entero.slice(Math.max(0, desde - 40), desde)) || anio <= anioActual - ANIOS_FECHA_DE_NACIMIENTO;
    return nacimiento ? marcador('FECHA', m.trim()) : m;
  });
  t = t.replace(ANIO_DE_NACIMIENTO, (_m: string, antes: string, anio: string) => `${antes}${marcador('FECHA', anio)}`);
  t = t.replace(DIRECCION, (m: string) => (publicas.has(tresNumeros(m)) ? m : marcador('DIRECCION', m.trim())));
  t = t.replace(PASAPORTE, m => marcador('DOC', m.toUpperCase()));
  t = t.replace(NUMERO, (m: string, desde: number, entero: string) => {
    const cifras = m.replace(/\D/g, '');
    if (cifras.length < 6 || cifras.length > 12 || DE_DINERO.test(entero.slice(desde + m.length))) return m;
    if (esFechaNumerica(m)) return m; // una fecha de la agenda («26-11-2026») queda en claro
    const celular = /^(?:57)?(3\d{9})$/.exec(cifras);
    if (celular) return marcador('TEL', celular[1]!);
    if (m.startsWith('+') && cifras.length >= 8) return marcador('TEL', `+${cifras}`);
    return marcador('DOC', cifras);
  });

  // Cada palabra de nombre, en todo el texto (sin tocar los marcadores ya puestos).
  for (const [, { valor, soloMayuscula }] of palabrasNombre) {
    const variantes = new Set([valor, valor.normalize('NFD').replace(/\p{M}/gu, '')]);
    for (const v of variantes) {
      const re = new RegExp(String.raw`(?<![\p{L}\p{M}\[_])${escapar(v)}(?![\p{L}\p{M}\]])`, soloMayuscula ? 'gu' : 'giu');
      t = t.replace(re, (m: string) => (soloMayuscula && !/^\p{Lu}/u.test(m) ? m : marcador('NOMBRE', valor)));
    }
  }
  return { texto: t, mapa };
}

/** Repone los marcadores de `texto` con sus valores (los que no están en el mapa quedan como vienen). Pura. */
export function reponerMarcadores(texto: string, mapa: Readonly<Record<string, string>>): string {
  return texto.replace(PATRON_MARCADOR_DATO, m => mapa[m] ?? m);
}

/** ¿Queda algún marcador en el texto? (un valor que no se pudo reponer no se usa). Pura. */
export function contieneMarcador(texto: string | null | undefined): boolean {
  return typeof texto === 'string' && new RegExp(PATRON_MARCADOR_DATO.source, 'u').test(texto);
}
