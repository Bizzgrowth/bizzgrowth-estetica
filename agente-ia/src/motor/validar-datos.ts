import type { ParteDelPerfilAgendaIa } from '../comun/contratos';
import type { DatosAgendaExtraidos, TipoDocumento } from '../llm/extractor-agenda';
import { noEsNombre } from './palabras-que-no-son-nombre';
import { normalizar } from './salida';

/*
 * ─── R3-A: C2 de `auditoria-r1/diseno-r2.md`, «el modelo entiende y el código valida» ─────────────────
 *
 * El extractor de la agenda (`llm/extractor-agenda.ts`, C1) lee los datos con el modelo; aquí el código valida cada VALOR
 * con reglas fijas (como) y devuelve solo lo que pasó, con el motivo de lo que no. Lo que no pasa se vuelve a
 * pedir: nunca se supone (auditoria-r1/extraccion.md, «Recomendación»). Puro: sin red, sin reloj (el día llega en `hoy`).
 *
 * Casos de la que se cierran aquí: X-06 (un abono o un fijo no son el documento), X-01 y X-03 (la edad y la
 * fecha de nacimiento, coherentes y en número), X-21 (la corrección de un dato, `fusionarDatosAgenda`), y la
 * elección y el servicio fuera de lo ofrecido o del catálogo (X-04, X-13 a X-15).
 */

/** Lo que pasó la validación (C2). Los campos de C1 con `null` donde el valor no pasó; `partes` sin valores, para el CRM. */
export interface DatosValidados {
  nombres: string | null;
  apellidos: string | null;
  tipoDocumento: TipoDocumento | null;
  numeroDocumento: string | null;
  edad: number | null;
  fechaNacimiento: string | null;
  datosDe: 'ella' | 'otra_persona' | 'incierto';
  eleccion: string | null;
  servicio: string | null;
  correccion: boolean;
  ambiguo: boolean;
  /** Las partes que dio con un valor válido (`nombre` exige nombre y apellido; `documento`, tipo y número). */
  partes: ParteDelPerfilAgendaIa[];
  /** Lo que no pasó, con su motivo (sin el valor: va a registros). */
  rechazados: { campo: string; motivo: string }[];
}

/** Lo que solo se sabe en el turno: las franjas ofrecidas (ISO) y el catálogo de servicios (nombres). */
export interface ContextoValidacion {
  ofrecidas?: readonly string[];
  catalogo?: readonly string[];
  /**
   * (agente con IA, fila 74 de la auditoría): sin el léxico de palabras que «nunca son un nombre» (`NO_ES_NOMBRE`,
   * `noEsNombre`). Lo usa `registrar_datos` del cerebro: que un nombre sea un insulto o un apodo lo juzga el modelo. Las
   * reglas de forma (solo letras, largo, documento, edad) siguen igual.
   */
  sinLexico?: boolean;
}

const TIPOS: readonly TipoDocumento[] = ['CC', 'TI', 'CE', 'PA', 'PPT', 'RC'];
/**
 * Un nombre o un apellido: palabras de solo letras, unidas por espacios, guiones o apóstrofos. H7 (verificación de
 *): también las abreviaturas de María que se escriben en Colombia («Ma. José», «Ma José», «Mª José»).
 */
const PALABRA_NOMBRE = String.raw`(?:[Mm]a\.|[Mm]ª|\p{L}+)`;
const SOLO_LETRAS = new RegExp(String.raw`^${PALABRA_NOMBRE}(?:(?:[ '’-]|(?<=\.) ?)${PALABRA_NOMBRE})*$`, 'u');
/**
 * Lo que no es un nombre propio aunque el modelo lo devuelva («me llamo gorda», datos de prueba). H7: solo palabras
 * que NUNCA son un nombre; fuera Linda, Reina, Nina, Mona, Nena, Princesa y Negra, que sí lo son.
 */
const NO_ES_NOMBRE = new Set(
  'gorda gordita gordo flaca flaco negrita muneca bebe baby demo prueba test ejemplo nombre nombres apellido apellidos usuario usuaria cliente cliente clienta fulana fulano mengana sutana perengana xxx asdf null none'.split(' '),
);
/** Celular colombiano (3 y 9 cifras, con o sin 57 delante): no es un documento (X-06). */
const CELULAR = /^(?:57)?3\d{9}$/;
/** Fijo colombiano desde 2021 (60 + indicativo de 1 cifra + 7), con o sin 57: no es un documento (X-06). */
const FIJO = /^(?:57)?60\d{8}$/;
/** Un valor en pesos redondo («120000», «300000», «1500000»): con 7 cifras o menos y terminado en 000 (X-06). */
const VALOR_EN_PESOS = /^\d{1,4}000$/;
/** H14: lo que es un valor redondo aunque venga con un tipo de documento: miles con 6 cifras o menos, o cientos de miles. */
const VALOR_REDONDO = /^(?:\d{1,3}000|\d{1,2}00000)$/;
/** Longitud del número por tipo (sin puntos ni espacios). PA y PPT admiten letras. */
const FORMA_DOCUMENTO: Readonly<Record<TipoDocumento, RegExp>> = {
  CC: /^\d{6,10}$/,
  CE: /^\d{5,10}$/,
  TI: /^\d{8,11}$/,
  RC: /^\d{8,11}$/,
  PA: /^[A-Z0-9]{5,15}$/,
  PPT: /^[A-Z0-9]{5,15}$/,
};

/** «laura  GÓMEZ» → «Laura Gómez» (para leérselo en el resumen). Pura. */
export function nombrePropio(valor: string): string {
  return valor
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('es')
    .replace(/(^|[ '’-])(\p{L})/gu, (_m, sep: string, letra: string) => `${sep}${letra.toLocaleUpperCase('es')}`);
}

function textoValido(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() ? valor.trim().replace(/\s+/g, ' ') : null;
}

/** Un nombre o apellido que pasa: solo letras (y separadores), de 2 a 60 caracteres, sin palabras de relleno. */
function nombreValido(valor: unknown, sinLexico = false): string | null {
  const v = textoValido(valor);
  if (!v || v.length < 2 || v.length > 60 || !SOLO_LETRAS.test(v)) return null;
  const palabras = normalizar(v).split(/[ '’-]+/);
  if (!sinLexico && palabras.some((p) => NO_ES_NOMBRE.has(p))) return null;
  return nombrePropio(v);
}

/**
 * R3-K: ¿lleva el nombre o el apellido una palabra que nunca es un nombre (una grosería, un insulto, un
 * apodo, una parte del cuerpo, relleno: `noEsNombre`)? «Puta Zorra», «Perra López» o «María Puta» pasaban como nombre.
 */
function esNombreFalso(valor: unknown): boolean {
  const v = textoValido(valor);
  return v !== null && SOLO_LETRAS.test(v) && noEsNombre(v);
}

/** Quita puntos, espacios, apóstrofos y guiones del número («1'020'304'050», «52 323 819», X-12). Pura. */
export function normalizarDocumento(valor: string): string {
  return valor.replace(/[.\s'’`´-]/g, '').toUpperCase();
}

/** La edad cumplida en `hoy` de quien nació en `fecha` (AAAA-MM-DD), o `null` si la fecha no es real o no ha pasado. */
export function edadEnFecha(fecha: string, hoy: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
  const h = /^(\d{4})-(\d{2})-(\d{2})$/.exec(hoy);
  if (!m || !h) return null;
  const [a, me, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const real = new Date(Date.UTC(a, me - 1, d));
  if (real.getUTCFullYear() !== a || real.getUTCMonth() !== me - 1 || real.getUTCDate() !== d) return null;
  if (fecha >= hoy) return null;
  let edad = Number(h[1]) - a;
  if (Number(h[2]) < me || (Number(h[2]) === me && Number(h[3]) < d)) edad -= 1;
  return edad;
}

/**
 * el instante de la elección que devolvió el modelo. Un ISO SIN zona («T09:00:00», «
 * 09:00») es la hora del negocio (la de las ofrecidas), no la del servidor: `Date.parse` lo leería en la zona del proceso
 * (UTC en el contenedor) y no coincidiría con ninguna. Solo fecha y hora: «1» o «la segunda» no son un instante. Pura.
 */
export function instanteElegido(valor: string): number {
  const v = valor.trim();
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v)) return NaN;
  const sinZona = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(v);
  return Date.parse(sinZona ? `${v.replace(' ', 'T')}-05:00` : v);
}

/**
 * C2: valida por código lo que extrajo el modelo. `contexto` trae las franjas ofrecidas y el catálogo (sin ellos, la
 * elección y el servicio no pasan: no hay contra qué compararlos). Pura.
 */
export function validarDatosAgenda(x: DatosAgendaExtraidos, hoy: string, contexto: ContextoValidacion = {}): DatosValidados {
  const rechazados: { campo: string; motivo: string }[] = [];
  const rechazar = (campo: string, motivo: string) => rechazados.push({ campo, motivo });

  // Nombre: al menos un nombre y un apellido, de solo letras.
  // R3-K: ni una grosería, un insulto, un apodo o una palabra de relleno (`noEsNombre`): se le vuelve a pedir el nombre.
  const falso = (v: unknown) => !contexto.sinLexico && esNombreFalso(v);
  const nombres = x.nombres === null || falso(x.nombres) ? null : nombreValido(x.nombres, contexto.sinLexico);
  if (x.nombres !== null && nombres === null) rechazar('nombres', falso(x.nombres) ? 'no es un nombre real' : 'no es un nombre de solo letras');
  const apellidos = x.apellidos === null || falso(x.apellidos) ? null : nombreValido(x.apellidos, contexto.sinLexico);
  if (x.apellidos !== null && apellidos === null) rechazar('apellidos', falso(x.apellidos) ? 'no es un nombre real' : 'no es un apellido de solo letras');

  // Documento: normalizado, con la longitud de su tipo; nunca un celular, un fijo ni un valor en pesos.
  const tipoDocumento: TipoDocumento | null = x.tipoDocumento !== null && TIPOS.includes(x.tipoDocumento) ? x.tipoDocumento : null;
  if (x.tipoDocumento !== null && tipoDocumento === null) rechazar('tipoDocumento', 'no es un tipo de la lista');
  let numeroDocumento: string | null = null;
  if (x.numeroDocumento !== null) {
    const n = typeof x.numeroDocumento === 'string' ? normalizarDocumento(x.numeroDocumento) : '';
    const conLetras = tipoDocumento === 'PA' || tipoDocumento === 'PPT';
    if (!n || (!conLetras && !/^\d+$/.test(n))) rechazar('numeroDocumento', 'no es un número de documento');
    else if (CELULAR.test(n)) rechazar('numeroDocumento', 'es un celular');
    else if (FIJO.test(n)) rechazar('numeroDocumento', 'es un teléfono fijo');
    // H14: con su tipo escrito («cc 1234000») es un documento salvo que sea un valor redondo de
    // verdad («cc 120000», «1500000»); sin tipo, cualquier número terminado en 000 parece un valor en pesos.
    else if (tipoDocumento ? VALOR_REDONDO.test(n) : VALOR_EN_PESOS.test(n)) rechazar('numeroDocumento', 'parece un valor en pesos');
    else if (tipoDocumento && !FORMA_DOCUMENTO[tipoDocumento].test(n)) rechazar('numeroDocumento', `no tiene la forma de ${tipoDocumento}`);
    else if (!tipoDocumento && !/^\d{6,10}$/.test(n)) rechazar('numeroDocumento', 'no tiene la forma de un documento');
    else numeroDocumento = n;
  }
  // En vivo B: un tipo sin número SE CONSERVA (antes se descartaba): es la respuesta a «¿qué tipo de documento
  // es?» cuando el número ya se dio, y `fusionarDatosAgenda` lo une con ese número. Solo no cuenta como documento (`partes`
  // exige tipo y número), así que sin el número se sigue pidiendo.

  // Edad: entera de 1 a 119. Fecha de nacimiento: completa, real, pasada y coherente con la edad (±1 año).
  let edad: number | null = null;
  if (x.edad !== null) {
    if (typeof x.edad === 'number' && Number.isInteger(x.edad) && x.edad >= 1 && x.edad <= 119) edad = x.edad;
    else rechazar('edad', 'no es un entero de 1 a 119');
  }
  let fechaNacimiento: string | null = null;
  if (x.fechaNacimiento !== null) {
    const edadFecha = typeof x.fechaNacimiento === 'string' ? edadEnFecha(x.fechaNacimiento, hoy) : null;
    if (edadFecha === null || edadFecha < 1 || edadFecha > 119) rechazar('fechaNacimiento', 'no es una fecha de nacimiento completa y real');
    else if (edad !== null && Math.abs(edadFecha - edad) > 1) {
      // Incoherentes: ninguna de las dos vale (se le vuelve a preguntar la edad; nunca se elige una).
      rechazar('fechaNacimiento', 'no coincide con la edad');
      rechazar('edad', 'no coincide con la fecha de nacimiento');
      edad = null;
    } else {
      fechaNacimiento = x.fechaNacimiento;
      edad = edad === null ? edadFecha : edad;
    }
  }

  // Elección: una de las ofrecidas (se devuelve tal cual se ofreció). Con `ambiguo`, ninguna: se vuelve a preguntar.
  let eleccion: string | null = null;
  if (x.eleccion !== null) {
    const elegido = typeof x.eleccion === 'string' ? instanteElegido(x.eleccion) : NaN;
    const ofrecida = Number.isFinite(elegido) ? (contexto.ofrecidas ?? []).find((o) => Date.parse(o) === elegido) : undefined;
    if (!ofrecida) rechazar('eleccion', 'no es una de las ofrecidas');
    else if (x.ambiguo) rechazar('eleccion', 'ambigua');
    else eleccion = ofrecida;
  }

  // Servicio: uno del catálogo (con su nombre del catálogo).
  let servicio: string | null = null;
  if (x.servicio !== null) {
    const buscado = typeof x.servicio === 'string' ? normalizar(x.servicio).trim() : '';
    const delCatalogo = buscado ? (contexto.catalogo ?? []).find((c) => normalizar(c).trim() === buscado) : undefined;
    if (!delCatalogo) rechazar('servicio', 'no está en el catálogo');
    else servicio = delCatalogo;
  }

  const datosDe = x.datosDe === 'ella' || x.datosDe === 'otra_persona' ? x.datosDe : 'incierto';
  const partes: ParteDelPerfilAgendaIa[] = [
    ...(nombres && apellidos ? (['nombre'] as const) : []),
    ...(tipoDocumento && numeroDocumento ? (['documento'] as const) : []),
    ...(fechaNacimiento ? (['fecha'] as const) : []),
  ];
  return {
    nombres,
    apellidos,
    tipoDocumento,
    numeroDocumento,
    edad,
    fechaNacimiento,
    datosDe,
    eleccion,
    servicio,
    correccion: x.correccion === true,
    ambiguo: x.ambiguo === true,
    partes,
    rechazados,
  };
}

/** Los campos con valor que se recuerdan de un turno a otro (la elección es solo del turno). */
const CAMPOS_RECORDADOS = ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad', 'fechaNacimiento', 'servicio'] as const;

/**
 * R3-A (X-21): une lo ya recordado con lo de este turno. Un dato ya dado no se pierde ni se cambia salvo corrección
 * explícita (`correccion: true`, «ah no, tengo 17»); un valor distinto sin corrección queda en `rechazados` y gana el de
 * antes. Lo unido se vuelve a validar entero. Pura.
 */
export function fusionarDatosAgenda(antes: DatosValidados | null, nuevos: DatosValidados, hoy: string, contexto: ContextoValidacion = {}): DatosValidados {
  if (!antes) return nuevos;
  const conflictos: { campo: string; motivo: string }[] = [];
  const unido: DatosAgendaExtraidos = {
    nombres: antes.nombres,
    apellidos: antes.apellidos,
    tipoDocumento: antes.tipoDocumento,
    numeroDocumento: antes.numeroDocumento,
    edad: antes.edad,
    fechaNacimiento: antes.fechaNacimiento,
    servicio: antes.servicio,
    datosDe: nuevos.datosDe !== 'incierto' ? nuevos.datosDe : antes.datosDe,
    eleccion: nuevos.eleccion,
    correccion: nuevos.correccion,
    ambiguo: nuevos.ambiguo,
  };
  const destino = unido as unknown as Record<string, unknown>;
  for (const campo of CAMPOS_RECORDADOS) {
    const nuevo = nuevos[campo];
    const viejo = antes[campo];
    if (nuevo === null || nuevo === viejo) continue;
    // El servicio cambia cuando lo nombra (lo pide: el extractor solo lo da si lo nombra).
    if (viejo === null || nuevos.correccion || campo === 'servicio') destino[campo] = nuevo;
    else conflictos.push({ campo, motivo: 'distinto del dado antes, sin corregirlo' });
  }
  // El documento va junto: un número nuevo con otro tipo, o al revés, no mezcla los dos.
  if (unido.numeroDocumento === nuevos.numeroDocumento && nuevos.tipoDocumento) unido.tipoDocumento = nuevos.tipoDocumento;
  // Un nuevo dato de edad sin la fecha de antes: la fecha vieja no se valida contra la edad corregida.
  if (nuevos.correccion && nuevos.edad !== null && nuevos.fechaNacimiento === null) unido.fechaNacimiento = null;
  const r = validarDatosAgenda(unido, hoy, { ...contexto, ofrecidas: nuevos.eleccion ? [nuevos.eleccion] : [] });
  return {
    ...r,
    eleccion: nuevos.eleccion,
    rechazados: [...nuevos.rechazados, ...conflictos, ...r.rechazados.filter((x) => !nuevos.rechazados.some((y) => y.campo === x.campo))],
  };
}

/** ¿Están los datos para leérselos al cliente antes de confirmar (nombre, apellido, tipo, número y edad)? Pura. */
export function datosParaLeer(d: DatosValidados | null | undefined): d is DatosValidados & { nombres: string; apellidos: string; tipoDocumento: TipoDocumento; numeroDocumento: string; edad: number } {
  return Boolean(d && d.nombres && d.apellidos && d.tipoDocumento && d.numeroDocumento && d.edad !== null && d.datosDe !== 'otra_persona');
}

/*
 * ─── En vivo B: «cédula» como respuesta a «¿qué tipo de documento es?» ───────────────────────────────────
 * «Carolina Pérez, documento 52323819, tengo 30» da el número sin el tipo; la IA pregunta solo el tipo y la respuesta es
 * corta («cédula», «cc», «ciudadanía», «ti», «extranjería», «pasaporte», «ppt»). Antes no se entendía (el extractor podía
 * leerla, pero el tipo sin número se descartaba) y, tras dos peticiones, pasaba a una asesora. Lo lee el código, para los
 * dos modos de extracción y para cuando el extractor no responde.
 */
/** Lo que puede ir delante o detrás del tipo en una respuesta corta («sí, cédula», «es la cédula», «cc porfa»). */
const RELLENO_TIPO = /^(?:si|claro|ok|okay|listo|bueno|es|son|mi|el|la|una|un|de|del|tipo|documento|con|tengo|seria|pues)\b[\s,.:;-]*/;
const RELLENO_TIPO_FIN = /[\s,.:;-]*\b(?:porfa|por favor|gracias|senora?|senorita)\b\W*$/;
const TIPO_SUELTO: readonly [TipoDocumento, RegExp][] = [
  ['CE', /^(?:c\.? ?e\.?|cedula de extranjeria|de extranjeria|extranjeria|cedula extranjera)$/],
  ['CC', /^(?:c\.? ?c\.?|cedula(?: de ciudadania)?|cedula ciudadania|de ciudadania|ciudadania|cedula colombiana)$/],
  ['TI', /^(?:t\.? ?i\.?|tarjeta de identidad|tarjeta)$/],
  ['RC', /^(?:r\.? ?c\.?|registro civil)$/],
  ['PA', /^(?:pasaporte|passport|pa)$/],
  ['PPT', /^(?:p\.? ?p\.? ?t\.?|pep|permiso (?:por|de) proteccion(?: temporal)?)$/],
];

/**
 * En vivo B: el tipo de documento de una respuesta CORTA (solo el tipo, con relleno como «sí», «es la», «porfa»), o
 * `null`. Una frase con más («no tengo cédula a la mano», «la cédula se la doy allá») no es una respuesta. Sobre el texto
 * normalizado. Pura.
 */
export function tipoDocumentoSuelto(textoNormalizado: string): TipoDocumento | null {
  let t = textoNormalizado.replace(/[¡!¿?🌸]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 40) return null;
  t = t.replace(RELLENO_TIPO_FIN, '').trim();
  for (let i = 0; i < 4; i++) {
    const sin = t.replace(RELLENO_TIPO, '').trim();
    if (sin === t) break;
    t = sin;
  }
  t = t.replace(/[.\s]+$/, '');
  return TIPO_SUELTO.find(([, r]) => r.test(t))?.[0] ?? null;
}
