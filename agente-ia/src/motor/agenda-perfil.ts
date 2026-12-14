import { normalizar } from './salida';
import { conPuntoFinal, enZonaNegocio, relojAgenda } from './agenda-tiempo';

/*
 * ───: la IA agenda, pide los datos del perfil y entonces pasa a una asesora ─────────────────────
 *
 * literal: «pues debería agendarla, pedirle los datos y ahí sí pasarla a las asesoras».
 * Medido: de 37 conversaciones que querían agendar, 27 no recibieron ningún mensaje de una asesora (la IA
 * dejaba una nota y la conversación seguía en «pending», fuera de la vista de las asesoras).
 *
 * El paso de la agenda (motor/reglas.ts, `pasoDeAgenda` con `d196`) pregunta el día y la franja (mañana o tarde; nunca
 * una hora exacta: el calendario de la IA está apagado.4.3), después los
 * datos del perfil (nombre completo, tipo y número de documento, fecha de nacimiento y correo; el teléfono no, ya se
 * tiene) y, con el día y los datos (o si no los quiere dar), pasa la conversación a una asesora (MOTIVO_AGENDA_LISTA).
 *
 * Aquí, lo puro que necesita ese paso: qué partes del perfil trae un mensaje (sin guardar nunca un valor), si se niega a
 * darlos, el texto sin esos datos (para que una fecha de nacimiento no se tome como el día de la cita), los textos y el
 * interruptor `AGENTE_AGENDA_TRASPASO`. Nada de esto sale hacia el modelo.
 */

/** Las partes del perfil que se piden, en el orden en que se dicen. Nunca se guarda su valor: solo cuáles dio. */
export const PARTES_DEL_PERFIL = ['nombre', 'documento', 'fecha', 'correo'] as const;
export type ParteDelPerfil = (typeof PARTES_DEL_PERFIL)[number];

/** Cómo se nombra cada parte en la nota para la asesora y en lo que falta. */
const NOMBRE_DE_LA_PARTE: Readonly<Record<ParteDelPerfil, string>> = {
  nombre: 'nombre',
  documento: 'documento',
  fecha: 'fecha de nacimiento',
  correo: 'correo',
};

/** `AGENTE_AGENDA_TRASPASO`: «encendido» (por defecto) o «apagado» (la agenda de antes). */
export type ModoAgendaTraspaso = 'encendido' | 'apagado';

/**
 * `AGENTE_AGENDA_TRASPASO` («encendido» por defecto, vacío o ausente; o «apagado»). Un valor raro hace fallar el
 * arranque, como los demás interruptores del agente. Puro.
 */
export function modoAgendaTraspaso(entorno: Readonly<Record<string, string | undefined>>): ModoAgendaTraspaso {
  const valor = (entorno['AGENTE_AGENDA_TRASPASO'] ?? '').trim().toLowerCase() || 'encendido';
  if (valor !== 'encendido' && valor !== 'apagado') throw new Error(`AGENTE_AGENDA_TRASPASO debe ser «encendido» o «apagado», no «${valor.slice(0, 20)}».`);
  return valor;
}

const MESES = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sept?|oct|nov|dic';
const CORREO = /[\w.+-]+@\s?[\w-]+(?:\.[\w-]+)+|[\w.+-]+\s?(?:\(at\)|\[at\]|\barroba\b)\s?[\w-]+(?:\s?(?:\.|\bpunto\b)\s?[\w-]+)+/g;
/**
 * Una fecha con año (la de nacimiento: una cita no se pide con el año): «15/03/1990», «1990-03-15», «25/octubre/1976»,
 * «15 de marzo de 1990», «marzo 15 de 1990», «15 de marzo del 90». Sobre el texto normalizado.
 */
const FECHA_CON_ANIO = new RegExp(
  [
    String.raw`\b\d{1,2}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{2,4}\b`,
    String.raw`\b\d{4}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{1,2}\b`,
    String.raw`\b\d{1,2}\s*(?:[/.-]|de)?\s*(?:${MESES})\.?\s*(?:[/.,-]|de|del)?\s*(?:19|20)\d{2}\b`,
    String.raw`\b\d{1,2}\s+(?:de\s+)?(?:${MESES})\.?\s+del\s+\d{2}\b`,
    String.raw`\b(?:${MESES})\.?\s+\d{1,2}\s*(?:de|del|,)?\s*(?:19|20)\d{2}\b`,
  ].join('|'),
  'g',
);
/** Lo que se dice delante de la fecha de nacimiento: con eso, cualquier fecha del mensaje es la de nacimiento. */
const NACIMIENTO = /\b(?:fecha de nacimiento|f\.? ?de nacimiento|nacimiento|naci|date of birth|birth ?date|cumpleanos)\b/;
/**
 * El documento con su tipo delante («CC 52.323.819», «cédula: 1000000001», «TI 1234567», «pasaporte AB123456»).
 * R3-K (verificador r4c): «C.C. 52.323.819» (el punto final del tipo, H5: el resto «c» partía el nombre) y, en inglés,
 * «passport 548923671» o el pasaporte alfanumérico («passport C01X00T47», «pasaporte es el AB-123456»; con una cifra al
 * menos: «pasaporte venezolano» no es un dato) (H7).
 */
const DOCUMENTO_CON_TIPO =
  /\b(?:c\.?\s?c\.?|c\.?\s?e\.?|t\.?\s?i\.?|cedula(?: de ciudadania| de extranjeria)?|tarjeta de identidad|documento(?: de identidad)?|pasaporte|passport|ppt|pep|dni|nit|id)\b\s*(?:es(?: el)?|is|n[oº°]\.?|numero|number|#|:|-|\.)?\s*[a-z]{0,2}\d[\d.\s-]{4,16}\d\b|\b(?:pasaporte|passport)\b\s*(?:es(?: el)?|is|n[oº°]\.?|numero|number|#|:|-)?\s*(?=[a-z\d-]*\d)[a-z\d][a-z\d-]{4,14}[a-z\d]\b/g;
/** Cédula con puntos de miles («52.323.819», «1.000.000.001»); un precio («$1.500.000», «1.500.000 pesos») no. */
const DOCUMENTO_CON_PUNTOS = /(?<![\d.,$]|\$\s)\d{1,3}(?:\.\d{3}){2,3}(?![\d]|[.,]\d|\s*(?:pesos|cop|mil)\b)/g;
/**
 * Un número de 6 a 10 cifras seguidas: con lo de antes quitado, el documento. Un celular (3 y 9 cifras) o un precio
 * («$300000», «300000 pesos») no cuentan.
 */
const NUMERO_LARGO = /(?<![\d+$]|\$\s)\d{6,10}(?!\d|\s*(?:pesos|cop|mil)\b)/g;
const CELULAR = /^(?:57)?3\d{9}$/;
/** Las etiquetas de la plantilla de datos («Nombre completo:», «Correo:», «Tipo de documento:»…) y conectores. */
const ETIQUETAS =
  /\b(?:mi nombre completo es|mi nombre es|me (?:ll|y|i|j)amo|mellamo|nombre completo|nombres? y apellidos?|nombre|apellidos?|full name|tipo de documento|numero de documento|tipo y numero de documento|documento|cedula|correo electronico|correo|email|e-mail|mail|fecha de nacimiento|nacimiento|telefono|celular|whatsapp|direccion|servicio de interes|servicio|soy|es|mi|mis|el|la|de|y|tipo|numero|n[oº°])\b/g;
/** Lo que, sin los datos, no es un nombre: la conversación, los días, las franjas y lo que se agenda. */
const NO_ES_NOMBRE = new RegExp(
  String.raw`\b(?:un|una|momento|espera|ya|ahora|ahorita|bien|hola|buenas|buenos|buen|dias|tardes|noches|gracias|ok|okay|listo|dale|claro|perfecto|si|no|bueno|vale|porfa|favor|quiero|cita|asesoria|agendar|agenda|perfil|datos|aqui|van|estan|envio|mando|paso|comparto|te|le|los|las|con|para|por|en|a|al|manana|tarde|noche|hoy|semana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|${MESES}|cc|ti|ce|pasaporte|plan premium|plan premium|plan avanzado|total|face|labios|relleno|acido|base|complemento\w*|plan integral|asesoria|consulta|operacion|facial|corporal|spa|plan mensual|dermatologia|limpieza|plan de cuidado)\b`,
);

/** El año, el mes y el día de una fecha con año («15/03/1990», «1990-03-15», «15 de marzo del 90»), o `null`. */
function leerFechaConAnio(f: string, anioHoy: number): { anio: number; mes: number | null; dia: number | null } | null {
  const numerica = /^(\d{1,2})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{2,4})$/.exec(f);
  const iso = /^(\d{4})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{1,2})$/.exec(f);
  const conMes = new RegExp(String.raw`(\d{1,2})\D*?(${MESES})\D*?(\d{2,4})$`).exec(f) ?? new RegExp(String.raw`^(${MESES})\D*?(\d{1,2})\D*?(\d{4})$`).exec(f);
  let anio: number | null = null;
  let mes: number | null = null;
  let dia: number | null = null;
  if (iso) [anio, mes, dia] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (numerica) [dia, mes, anio] = [Number(numerica[1]), Number(numerica[2]), Number(numerica[3])];
  else if (conMes) {
    const [a, b, c] = [conMes[1]!, conMes[2]!, conMes[3]!];
    const nombreMes = /\d/.test(a) ? b : a;
    dia = Number(/\d/.test(a) ? a : b);
    mes = NUMERO_DE_MES[nombreMes.slice(0, 3)] ?? null;
    anio = Number(c);
  }
  if (anio === null) return null;
  if (anio < 100) anio += anio > anioHoy % 100 ? 1900 : 2000;
  return { anio, mes, dia };
}

/** El año de hoy en la ciudad del negocio (el reloj de la agenda; las pruebas lo fijan). */
function anioDeHoy(ahora: Date = relojAgenda.ahora()): number {
  return Number(enZonaNegocio(ahora).fecha.slice(0, 4));
}

/**
 * R3-A (X-02 de `auditoria-r1/extraccion.md`: «el 20/11/2026 a las 10» se tomaba como fecha de nacimiento,
 * daba la guarda de menor y se perdía el día de la cita): una fecha con año es de NACIMIENTO solo si es de un año pasado
 * y, sin «nací», «nacimiento»… delante, de hace al menos 3 años («me hice plan premium el 15/01/2025» tampoco lo es). Pura.
 */
function esFechaDeNacimientoPosible(f: string, conContexto: boolean, anioHoy: number): boolean {
  const leida = leerFechaConAnio(f, anioHoy);
  if (!leida) return false;
  return leida.anio < anioHoy && (conContexto || leida.anio <= anioHoy - 3);
}

/** ¿Hay «nací», «nacimiento»… justo delante de la posición `pos`? */
function nacimientoDelante(texto: string, pos: number): boolean {
  return new RegExp(`${NACIMIENTO.source}[^\\n]{0,25}$`).test(texto.slice(Math.max(0, pos - 45), pos));
}

/**
 * H-M (verificador r4b): «cc expedida el 12/05/2010» no es su fecha de nacimiento (daba 16 años y la guarda de
 * la menor a una adulta de 34). Lo que se dice delante de una fecha de expedición o de vencimiento del documento.
 */
const EXPEDICION = /\b(?:expedida|expedido|expedicion|expedi|emitida|emitido|emision|vence|vencimiento|vigente hasta|valida hasta|desde)\b[^\n,;]{0,15}$/;
function expedicionDelante(texto: string, pos: number): boolean {
  return EXPEDICION.test(texto.slice(Math.max(0, pos - 30), pos));
}
/** ¿Puede ser de nacimiento la fecha `m` que empieza en `pos`? (sin una expedición delante; con «nací» delante, más años). */
function deNacimientoEnSuSitio(m: string, pos: number, todo: string, anioHoy: number): boolean {
  return !expedicionDelante(todo, pos) && esFechaDeNacimientoPosible(m, nacimientoDelante(todo, pos), anioHoy);
}

/** R3-A (X-02): el texto sin las fechas de nacimiento posibles (una fecha de cita con año queda: es el día). Pura. */
function sinFechasDeNacimiento(textoNormalizado: string, anioHoy: number = anioDeHoy()): string {
  return textoNormalizado.replace(FECHA_CON_ANIO, (m: string, pos: number, todo: string) => (deNacimientoEnSuSitio(m, pos, todo, anioHoy) ? ' ' : m));
}

/** R3-A (X-02): las fechas con año del texto que pueden ser de nacimiento, en orden. Pura. */
function fechasDeNacimientoEn(textoNormalizado: string, anioHoy: number = anioDeHoy()): string[] {
  return [...textoNormalizado.matchAll(new RegExp(FECHA_CON_ANIO.source, 'g'))]
    .filter((m) => deNacimientoEnSuSitio(m[0], m.index ?? 0, textoNormalizado, anioHoy))
    .map((m) => m[0]);
}

/** El texto normalizado sin los datos del perfil (correo, fecha con año, documento) ni las etiquetas de la plantilla. */
function sinDatos(textoNormalizado: string): string {
  return sinFechasDeNacimiento(textoNormalizado.replace(CORREO, ' '))
    .replace(DOCUMENTO_CON_TIPO, ' ')
    .replace(DOCUMENTO_CON_PUNTOS, ' ')
    .replace(NUMERO_LARGO, ' ');
}

/** ¿Hay un nombre suelto en el texto (sin los datos ni las etiquetas)? 2 a 5 palabras de solo letras, en un mismo tramo. */
function nombreSueltoEn(textoNormalizado: string): boolean {
  const tramos = sinDatos(textoNormalizado)
    .replace(/[?¿]/g, ' ? ')
    .split(/[\n,;:|•*·/()\-–—]+|\s{2,}/)
    .map((t) => t.replace(ETIQUETAS, ' ').replace(/[^a-zñ? ]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return tramos.some((t) => {
    if (t.includes('?')) return false;
    const palabras = t.split(' ');
    return palabras.length >= 2 && palabras.length <= 5 && palabras.every((p) => p.length >= 2) && !NO_ES_NOMBRE.test(t);
  });
}

/**
 * qué partes del perfil trae este mensaje (sin sus valores). `pidio`: la última pregunta de la agenda pidió los
 * datos, así que un nombre suelto («Laura Gómez Pérez», una línea de la plantilla) cuenta como el nombre. Sin `pidio`,
 * el nombre solo cuenta dicho («me llamo…», «nombre completo: …»). Un celular solo no es el documento. Puro.
 */
export function datosDelPerfil(texto: string, opciones: { pidio?: boolean } = {}): ParteDelPerfil[] {
  const t = normalizar(texto);
  const partes = new Set<ParteDelPerfil>();
  if (new RegExp(CORREO.source).test(t)) partes.add('correo');
  // R3-A (X-02): una fecha de cita con año («el 20/11/2026») no es la de nacimiento.
  if (fechasDeNacimientoEn(t).length > 0 || (NACIMIENTO.test(t) && /\d/.test(t.slice(t.search(NACIMIENTO))))) partes.add('fecha');
  const sinFechaNiCorreo = sinFechasDeNacimiento(t.replace(CORREO, ' '));
  const conTipo = new RegExp(DOCUMENTO_CON_TIPO.source).test(sinFechaNiCorreo) || new RegExp(DOCUMENTO_CON_PUNTOS.source).test(sinFechaNiCorreo);
  const sueltos = [...sinFechaNiCorreo.matchAll(new RegExp(NUMERO_LARGO.source, 'g'))].map((m) => m[0]).filter((n) => !CELULAR.test(n));
  // Un número suelto en una pregunta («¿la asesoría es 300000?») no es su documento.
  if (conTipo || (sueltos.length > 0 && !t.includes('?'))) partes.add('documento');
  const dicho = /\b(?:me (?:ll|y|i|j)amo|mellamo|mi nombre (?:completo )?es|nombre completo\s*:?|nombres? y apellidos?\s*:?|nombre\s*:|full name\s*:?)\s*[a-zñ]{2,}/.test(t);
  // Un nombre suelto solo junto a otro dato del perfil («Laura Gómez / CC … / correo»), si se le pidieron, o en un bloque
  // con dos datos más aunque no se le hayan pedido: «un momento» o «ya te los mando» no son un nombre.
  const enBloque = (opciones.pidio === true && partes.size > 0) || partes.size >= 2;
  if (dicho || (enBloque && nombreSueltoEn(t))) partes.add('nombre');
  return PARTES_DEL_PERFIL.filter((p) => partes.has(p));
}

const NUMERO_DE_MES: Readonly<Record<string, number>> = {
  ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12,
};

/** R3-A (X-01): «nací en el 2010», «nacimiento: 1990», «nací en el 90» (solo el año, con «nací» o «nacimiento» delante). */
// Dos cifras solo tras «del», «en el» o «año» y sin un mes detrás («nací el 15 de marzo…» no es el año 2015).
const SOLO_ANIO_NACIMIENTO = new RegExp(
  String.raw`${NACIMIENTO.source}[^\d\n]{0,20}?(?:((?:19|20)\d{2})|(?:\bdel|\ben el|\bano)\s+(\d{2}))\b(?!\s*[/.-]\s*\d)(?!\s*(?:de\s+)?(?:${MESES})\b)`,
  'g',
);

/**
 * R3-A (X-01 de `auditoria-r1/extraccion.md`: «nací en el 2010» quedaba como mayor de edad porque una fecha que
 * no se pudo leer contaba como mayor): la edad MÍNIMA que dan sus fechas de nacimiento (con día, mes y año, la exacta; con
 * solo el año, la menor posible: cumple este año o ya cumplió), o `null` si no hay ninguna que se pueda leer. Una fecha que
 * no se lee no dice nada (ni mayor ni menor). Pura.
 */
export function edadPorFechaDeNacimiento(textoNormalizado: string, ahora: Date): number | null {
  // (auditoría de zona horaria, hallazgo 2): el día del negocio, no el de UTC (de 19:00 a 23:59 ya es mañana en UTC).
  const fechaBogota = enZonaNegocio(ahora).fecha;
  const hoy = { anio: Number(fechaBogota.slice(0, 4)), mes: Number(fechaBogota.slice(5, 7)), dia: Number(fechaBogota.slice(8, 10)) };
  const edades: number[] = [];
  for (const f of fechasDeNacimientoEn(textoNormalizado, hoy.anio)) {
    const leida = leerFechaConAnio(f, hoy.anio);
    if (!leida) continue;
    let edad = hoy.anio - leida.anio;
    if (leida.mes !== null && leida.dia !== null && leida.mes >= 1 && leida.mes <= 12) {
      if (leida.mes > hoy.mes || (leida.mes === hoy.mes && leida.dia > hoy.dia)) edad -= 1;
    } else {
      // Sin el mes legible: con N de diferencia puede tener N − 1 todavía.
      edad -= 1;
    }
    edades.push(edad);
  }
  for (const m of textoNormalizado.matchAll(SOLO_ANIO_NACIMIENTO)) {
    let anio = Number(m[1] ?? m[2]);
    if (m[2] !== undefined) anio += anio > hoy.anio % 100 ? 1900 : 2000;
    if (anio >= hoy.anio || anio < hoy.anio - 119) continue;
    edades.push(hoy.anio - anio - 1);
  }
  return edades.length ? Math.min(...edades) : null;
}

/**
 * el texto normalizado sin los datos del perfil, para buscar en él el día y la hora de la cita: «15 de marzo de
 * 1990» (su fecha de nacimiento) no es el día, ni «52.323.819» una hora. Lo que va detrás de «fecha de nacimiento» en
 * su línea también se quita. Puro.
 */
export function sinDatosDelPerfil(textoNormalizado: string): string {
  return sinDatos(textoNormalizado.replace(/\b(?:fecha de nacimiento|nacimiento|naci|date of birth)\b[^\n,;]*/g, ' '));
}

/**
 * no quiere dar sus datos por el chat («prefiero no dar mis datos», «la cédula se la doy allá», «no me siento
 * cómoda compartiendo mi documento»). Sin pregunta: «¿para qué necesitan mis datos?» lo responde el modelo («para crear
 * tu perfil»). Puro, sobre el texto normalizado.
 */
const REHUSA_DATOS = new RegExp(
  [
    String.raw`\b(?:no|prefiero no|mejor no)\s+(?:quiero|deseo|me gusta|voy a|puedo|doy|paso|envio|mando|comparto|dar|pasar|enviar|mandar|compartir)\s+(?:a\s+)?(?:dar|pasar|enviar|mandar|compartir|escribir)?\s*(?:mis|los|mi|esos|esa|ese|tantos)\s+(?:datos|informacion|info|cedula|documento|correo|numero de documento|datos personales)\b`,
    String.raw`\bno (?:me siento|estoy) (?:comod[oa]|segur[oa])\b[^?]{0,40}\b(?:datos|cedula|documento|correo|informacion)\b`,
    String.raw`\b(?:los|mis|esos) datos (?:se los|te los|los) (?:doy|paso|entrego|llevo|digo)\s+(?:alla|alli|alla en el negocio|en persona|personalmente|cuando (?:vaya|llegue)|despues|luego|el dia de la cita)\b`,
    String.raw`\b(?:la cedula|el documento|el correo|los datos)\s+(?:se la|se lo|se los|te la|te lo|te los)\s+(?:doy|paso|entrego|llevo)\s+(?:alla|en el negocio|en persona|personalmente|el dia de la cita|cuando vaya)\b`,
    String.raw`\bsin (?:dar|pasar|enviar|compartir) (?:mis|los) datos\b`,
  ].join('|'),
);
export function rehusaDarDatos(textoNormalizado: string): boolean {
  return !/\?/.test(textoNormalizado) && REHUSA_DATOS.test(textoNormalizado);
}

/** Las partes legibles («nombre, documento, fecha de nacimiento y correo»). */
export function partesLegibles(partes: readonly ParteDelPerfil[]): string {
  const nombres = PARTES_DEL_PERFIL.filter((p) => partes.includes(p)).map((p) => NOMBRE_DE_LA_PARTE[p]);
  return nombres.length <= 1 ? (nombres[0] ?? '') : `${nombres.slice(0, -1).join(', ')} y ${nombres.at(-1)}`;
}

/** Las partes que faltan, en orden. */
export function partesQueFaltan(partes: readonly ParteDelPerfil[]): ParteDelPerfil[] {
  return PARTES_DEL_PERFIL.filter((p) => !partes.includes(p));
}

/** Las partes de un flag `agenda:perfil=nombre+documento` (lo que no es una parte se ignora). */
export function partesDeTexto(valor: string | null | undefined): ParteDelPerfil[] {
  const dichas = (valor ?? '').split('+');
  return PARTES_DEL_PERFIL.filter((p) => dichas.includes(p));
}

/**
 * con lo que ya dio en la conversación (p. ej. el formulario del anuncio de Meta, que trae documento, nombre,
 * fecha de nacimiento y correo), no se le vuelven a pedir: el documento y al menos dos partes más.
 */
export function perfilSuficiente(partes: readonly ParteDelPerfil[]): boolean {
  return partes.includes('documento') && partes.length >= 3;
}

/*
 * ─── Textos. Para la o de Marketing: sin una hora, sin «te confirmamos la cita» ───
 */

/** La pregunta por el día y la franja (la primera vez, detrás de «¡Con gusto te ayudo a agendar tu asesoría!»). */
export const TEXTO_PREGUNTA_DIA_FRANJA = '¿Qué día te queda mejor y en qué franja, en la mañana o en la tarde?';
/** Ya dijo la franja (o una hora), falta el día. */
export const TEXTO_PREGUNTA_DIA = '¿Qué día te queda mejor?';
/** La misma pregunta, con otras palabras, cuando se repite (nunca dos mensajes iguales). */
export const TEXTO_PREGUNTA_DIA_FRANJA_OTRA_VEZ = '¿Me confirmas qué día te quedaría bien y si prefieres la mañana o la tarde?';
export const TEXTO_PREGUNTA_DIA_OTRA_VEZ = '¿Y qué día te quedaría bien?';
/** Los datos del perfil, con el para qué. */
export const TEXTO_PIDE_PERFIL =
  'Para crear tu perfil, ¿me compartes tu nombre completo, tipo y número de documento, fecha de nacimiento y correo?';
/** Con el día y sin la franja: la franja y los datos en el mismo mensaje. */
export const TEXTO_PIDE_PERFIL_CON_FRANJA =
  '¿Te queda mejor en la mañana o en la tarde? Y para crear tu perfil, compárteme porfa tu nombre completo, tipo y número de documento, fecha de nacimiento y correo.';
/** La petición, otra vez y con otras palabras. */
export const TEXTO_PIDE_PERFIL_OTRA_VEZ =
  'Para dejar listo tu perfil me faltan tu nombre completo, tipo y número de documento, fecha de nacimiento y correo. ¿Me los compartes?';
/** Otra vez, sin la franja todavía: la pregunta de la franja no se pierde al repetir (media 3). */
export const TEXTO_PIDE_PERFIL_OTRA_VEZ_CON_FRANJA =
  '¿Te queda mejor en la mañana o en la tarde? Y para dejar listo tu perfil me faltan tu nombre completo, tipo y número de documento, fecha de nacimiento y correo.';
/** El traspaso con los datos (o parte de ellos). Fuera del horario de chat, `sinPromesaInmediata` cambia «en unos minutos». */
export const TEXTO_AGENDA_LISTA = '¡Gracias! 🌸 Quedó anotado; la hora exacta queda pendiente de confirmación del negocio.';
/** El traspaso sin los datos (no los quiso dar, no los dio tras dos peticiones, o no se le piden). */
export const TEXTO_AGENDA_LISTA_SIN_DATOS = 'Entiendo, sin problema 🌸 Quedó anotado; la hora exacta queda pendiente de confirmación del negocio.';
/** La frase del traspaso sola, detrás de otro texto (la respuesta fija a «no quiero dar mis datos», protección de datos). */
export const TEXTO_TRASPASO_HORA = 'Quedó anotado 🌸 La hora exacta queda pendiente de confirmación del negocio.';
/** El traspaso cuando además hizo otra pregunta en el mismo mensaje (la responde la asesora; va en la nota). */
export const TEXTO_AGENDA_LISTA_CON_PREGUNTA = '¡Gracias! 🌸 Quedó anotado, con tu pregunta; la hora exacta queda pendiente de confirmación del negocio.';

/*
 * ─── El paso de la agenda que el modelo redacta, y su verificación por código ──────────────────────────────────────
 * El modelo redacta las preguntas del día y de los datos (IA28: el modelo escribe todo lo que no es una guarda), con la
 * guía del turno. El código comprueba que lo redactado pide lo que el paso necesita; si no, cambia su pregunta final por
 * la del código (`agente-llm.ts`, `sinPromesaDeAgenda`). El turno que trae los datos no va al modelo (es una guarda:
 * FLAG_AGENDA_PERFIL en decidir.ts), para que un nombre suelto nunca salga en claro hacia él.
 */

/** Lo que pide un paso de la agenda de (la clave de `agenda_pregunta:`). */
export type PasoD196 = 'dia' | 'dia+hora' | 'perfil' | 'perfil+hora';

/** La pregunta del código para un paso (la que se pone si el modelo no la hizo). */
export function preguntaDelPaso(paso: PasoD196): string {
  switch (paso) {
    case 'dia':
      return TEXTO_PREGUNTA_DIA;
    case 'dia+hora':
      return TEXTO_PREGUNTA_DIA_FRANJA;
    case 'perfil':
      return TEXTO_PIDE_PERFIL;
    case 'perfil+hora':
      return TEXTO_PIDE_PERFIL_CON_FRANJA;
  }
}

/** El paso de de unos flags (`agenda_pregunta:<paso>` con `agenda_d196`), o `null`. */
export function pasoD196DeFlags(flags: readonly string[], prefijoPregunta: string, flagD196: string): PasoD196 | null {
  if (!flags.includes(flagD196)) return null;
  const clave = flags.find((f) => f.startsWith(prefijoPregunta))?.slice(prefijoPregunta.length);
  return clave === 'dia' || clave === 'dia+hora' || clave === 'perfil' || clave === 'perfil+hora' ? clave : null;
}

const PIDE_DIA = /\b(?:que dia|cual dia|que fecha|dia te (?:queda|quedaria|sirve|serviria|viene|vendria)|dia de (?:esta|la) (?:semana|proxima)|cuando te (?:queda|quedaria|sirve|serviria))\b/;
const PIDE_FRANJA = /\b(?:manana o (?:en )?(?:la )?tarde|tarde o (?:en )?(?:la )?manana|en que franja|que franja|que jornada|que horario prefieres)\b/;
/** Pedir el teléfono o la dirección (ya se tienen o no se piden). */
const PIDE_TELEFONO = /\b(?:tu|su|el|un) (?:numero de )?(?:telefono|celular|whatsapp|direccion)\b|\bnumero de (?:telefono|celular|contacto)\b|\bdireccion de residencia\b/;

/**
 * ¿Pide lo redactado lo que el paso necesita? Día (y franja, si falta); o nombre, documento, fecha de nacimiento, correo
 * y para qué (el perfil), sin pedir el teléfono ni la dirección. Puro.
 */
export function cumpleElPaso(texto: string, paso: PasoD196): boolean {
  const t = normalizar(texto);
  const franja = !paso.endsWith('+hora') || PIDE_FRANJA.test(t);
  if (paso === 'dia' || paso === 'dia+hora') return PIDE_DIA.test(t) && franja;
  return (
    franja &&
    /\bperfil\b/.test(t) &&
    /\bnombre\b/.test(t) &&
    /\b(?:documento|cedula|identificacion)\b/.test(t) &&
    /\bnacimiento\b/.test(t) &&
    /\b(?:correo|email|e-mail)\b/.test(t) &&
    !PIDE_TELEFONO.test(t)
  );
}

/** Los valores de la agenda se guardan sin tildes («en la manana», «el sabado»): en la nota, como se escriben. */
function conTildes(valor: string | null): string | null {
  if (!valor) return valor;
  const tildes: Readonly<Record<string, string>> = { manana: 'mañana', miercoles: 'miércoles', sabado: 'sábado', proximo: 'próximo', mediodia: 'mediodía' };
  return valor.replace(/\b(manana|miercoles|sabado|proximo|mediodia)\b/g, (m) => tildes[m] ?? m);
}

/**
 * La nota para la asesora al pasar la agenda lista: servicio, día, franja y qué datos dio, SIN sus valores
 * (están en el chat: «Llenar con IA» de la ficha). Lo que pide hacer: la hora exacta y no repetir la
 * bienvenida.
 */
export function notaAgendaLista(d: {
  servicio: string | null;
  dia: string | null;
  hora: string | null;
  perfil?: readonly ParteDelPerfil[];
  perfilNo?: boolean;
  pregunta?: boolean;
  sinRespuesta?: boolean;
  sinPedir?: boolean;
}): string {
  const perfil = d.perfil ?? [];
  const faltan = partesQueFaltan(perfil);
  const datos = perfil.length
    ? `Dio ${partesLegibles(perfil)} para su perfil (los valores están en el chat; «Llenar con IA» en la ficha)${faltan.length ? `; falta: ${partesLegibles(faltan)}` : ''}.`
    : d.sinPedir
      ? 'No se le pidieron los datos del perfil (autorización de datos rechazada o solicitud sobre sus datos): confírmalo con ella antes de pedirlos.'
      : d.perfilNo
        ? 'No quiso dar sus datos por el chat: pídeselos al confirmar la hora.'
        : d.sinRespuesta
          ? 'No dio los datos del perfil tras pedírselos dos veces: pídeselos al confirmar la hora.'
          : 'No dio los datos del perfil: pídeselos al confirmar la hora.';
  const pregunta = d.pregunta ? ' Además hizo una pregunta junto con sus datos que el agente no respondió (está en el chat): respóndesela.' : '';
  return `Agenda lista. Servicio: ${d.servicio ?? 'sin decir'}. Día: ${conTildes(d.dia) ?? 'sin decir'}. Franja u hora: ${conPuntoFinal(conTildes(d.hora) ?? 'sin decir')} ${datos} La IA no le dio ninguna hora: ofrécele la hora exacta${d.hora ? ' dentro de esa franja': ''} y confírmala por este chat, sin repetir la bienvenida.${pregunta}`;
}

/*
 * ───: los datos de para la Agenda de la IA ──────────────────────────────────────────────
 * La IA pide nombres y primer apellido, tipo y número de documento y «¿eres mayor de edad?». La fecha de
 * nacimiento y el correo no se piden; si los da, cuentan (y una fecha de una persona mayor cuenta como «mayor de edad»).
 * Como en: solo qué partes dio, nunca su valor, y el turno que las trae no va al modelo.
 */

/**
 * R3-K (verificador r4c, H1): la edad en letras, de 10 a 99 («diez y seis», «dieciséis», «dieci siete», «veintitrés»,
 * «veinti tres», «treinta y uno»). Las unidades sueltas (`NUM_LETRAS`) solo delante de «años» o como respuesta a la edad:
 * «tengo dos» puede ser cualquier cosa. Sobre el texto normalizado.
 */
const UNIDAD_EN_LETRAS = 'uno|una|un|dos|tres|cuatro|cinco|seis|siete|ocho|nueve';
const NUM_LETRAS_10 = String.raw`(?:diez y (?:seis|siete|ocho|nueve)|dieci ?(?:seis|siete|ocho|nueve)|veinti ?(?:${UNIDAD_EN_LETRAS})|(?:treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa)(?: y (?:${UNIDAD_EN_LETRAS}))?|veinte|diez|once|doce|trece|catorce|quince)`;
const NUM_LETRAS = String.raw`(?:${NUM_LETRAS_10}|${UNIDAD_EN_LETRAS})`;
const VALOR_EN_LETRAS: Readonly<Record<string, number>> = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15,
  veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
};
/** El valor de un número escrito con NUM_LETRAS («diez y seis» → 16, «veintitres» → 23), o `null`. Pura. */
function numeroEnLetras(palabras: string): number | null {
  const [decena = '', unidad] = palabras.trim().replace(/^dieci ?/, 'diez y ').replace(/^veinti ?/, 'veinte y ').split(' y ');
  const d = VALOR_EN_LETRAS[decena.trim()];
  if (d === undefined) return null;
  if (unidad === undefined) return d;
  const u = VALOR_EN_LETRAS[unidad.trim()];
  return u !== undefined && u < 10 && d >= 10 ? d + u : null;
}
/** Una edad capturada por EDAD_EN_NUMERO o por las respuestas sueltas, en cifras o en letras. */
function valorDeLaEdad(capturada: string | undefined): number | null {
  if (capturada === undefined) return null;
  return /^\d+$/.test(capturada) ? Number(capturada) : numeroEnLetras(capturada);
}

/** R3-K (r4c, H2): lo que sigue a la edad y no cambia que lo sea («ya cumplidos», «todavía», «nada más», «jaja»). */
const COLA_DE_LA_EDAD = String.raw`(?:(?:ya |recien )?cumplid[oa]s?|todavia|aun|nada mas|no mas|nomas|solamente|jaja\w*|jeje\w*|jiji\w*|xd)\b`;

/**
 * Lo que dice de la edad («sí, soy mayor de edad», «mayor de edad: sí», «tengo 34 años»): no es un nombre ni otro dato.
 * R3-K: también en letras y con su cola («tengo 17 años recién cumplidos»: «recién cumplidos» no es un nombre).
 */
const DICHO_DE_EDAD = new RegExp(
  String.raw`\b(?:si,? )?(?:soy |es )?mayor(?:es)? de edad\b(?:\s*:?\s*si\b)?|\b(?:tengo|tiene) (?:\d{1,3}|${NUM_LETRAS}) (?:anos|anitos)\b(?:\s*${COLA_DE_LA_EDAD})?|(?:^|\s)\+ ?18\b|\btengo (?:1[89]|[2-9]\d)(?=\s*(?:$|[.,;!?)]|y\b))|(?:\b\d{1,3}|\b${NUM_LETRAS}) ?(?:anos|anitos)\b(?:\s*${COLA_DE_LA_EDAD})?|\bedad\s*(?:es\s*)?:?\s*(?:de\s*)?\d{1,3}\b`,
  'g',
);

/**
 * (el equipo: «debería es confirmar el número»): la edad que dice con número («23 años», «edad:
 * 23», «tengo 23»), o el número solo si lo último que se le pidió fue la edad (`soloEdad`: «23»). `null` sin número.
 * Sobre el texto normalizado. Pura.
 */
// «tengo» con las erratas de teclado más comunes («tnego», «tengp», «tego», «tngo»; sandbox).
// R3-A (X-03 de `auditoria-r1/extraccion.md`: el arreglo de tomaba cualquier «N años»: «hace 2 años me
// hice plan premium» o «mi hija de 8 años» daban el mensaje de menor de edad a una adulta). La edad solo en primera persona:
//  · «tengo 23», «tengo 23 años» (y «de edad»), con la frase terminada ahí o seguida de «y…»: no «tengo 2 años de haberme…»;
//  · «edad: 23», «mi edad es 23»;
//  · «23 años» al principio de un tramo de los datos (tras una coma, un salto de línea…, o «y 23 años»), con el tramo
//    terminado ahí: nunca «hace 2 años», «llevo 5 años», «mi hija de 8 años», «dura 2 años», «2 años llevo…».
// R3-K (verificador r4c): «tengo 16 años ya cumplidos», «… todavía», «… nada más», «… jaja», «… 🙈» o
// «tengo 16 años quiero ponerme labios» no daban la edad (y con «ya cumplidos», ninguna señal de menor). Ahora:
//  · tras «tengo N años» vale cualquier cosa que no diga que los N años son de otra cosa (NO_ES_LA_EDAD_TRAS_ANOS: «de
//    casada», «con la cicatriz», «que no voy», «sin dormir», «ya con esto», «desde la operación», «más que mi hermana», un
//    artículo, un gerundio o un participio: «pensando», «casada», «operada»; pero sí «ya cumplidos» y «recién cumplidos»);
//  · tras «tengo N» (sin «años») o «N años» al principio de un tramo, el fin de la frase o una cola corta (COLA_DE_LA_EDAD:
//    «ya cumplidos», «todavía», «nada más», «jaja», un emoji);
//  · en letras («tengo diez y seis», «diecisiete años», H1) y en inglés en modo reglas («I am 30», «I'm 30 years old», H7).
// Lo que no es su edad sigue sin serlo: «hace 2 años», «llevo 5 años», «mi mamá tiene 45 años», «a las 10», «300 mil».
/** El separador de los mensajes de una ráfaga (U+2029) en las clases de las regex: escrito por código, nunca crudo (H3). */
const SEPARADOR_RAFAGA = String.fromCharCode(0x2029);
// SIGNO_O_EMOJI: un signo o un emoji detrás («tengo 16 años 🙈»). No un paréntesis (abre otra cosa: «(de casada)») ni lo
// que sigue a una cifra en una fecha, una hora o un precio («15/03/1990», «15-03», «$», «%»).
const SIGNO_O_EMOJI = String.raw`[^\sa-z0-9(/\-.:,$%]`;
/** El apóstrofo tipográfico (U+2019) de «I'm» escrito en el móvil, escrito por código, nunca crudo (como SEPARADOR_RAFAGA). */
const APOSTROFO = String.fromCharCode(0x2019);
const FIN_DE_LA_EDAD = String.raw`(?=\s*(?:$|[.,;:!?)\n${SEPARADOR_RAFAGA}]|y\b|de edad\b|${COLA_DE_LA_EDAD}|${SIGNO_O_EMOJI}))`;
const FIN_DEL_TRAMO_DE_LA_EDAD = String.raw`(?=\s*(?:$|[.,;:!?)\n${SEPARADOR_RAFAGA}]|y\b|de edad\b|${COLA_DE_LA_EDAD}|${SIGNO_O_EMOJI}|(?:quiero|quisiera|necesito|deseo|me gustaria)\b))`;
const NO_ES_LA_EDAD_TRAS_ANOS = String.raw`(?!\s+(?:de\b(?! edad)|con|que|en|sin|ya\b(?! cumplid)|desde|hace|aqui|aca|alla|asi|por|para|mas|menos|antes|despues|atras|llevo|la|el|los|las|lo|un|una|mi|mis|su|sus|tu|esta|este|estos|estas|eso|esa|ese|esos|esas|(?!cumplid|nada\b)[a-z]+(?:ad|id)[oa]s?|[a-z]+(?:ando|iendo|yendo))\b)`;
const TENGO = String.raw`\b(?:tengo|tnego|tengp|tego|tngo|teng)`;
const EDAD_EN_NUMERO = new RegExp(
  [
    String.raw`${TENGO} (\d{1,3}|${NUM_LETRAS}(?![a-z])) ?(?:anos|anitos)\b${NO_ES_LA_EDAD_TRAS_ANOS}`,
    String.raw`${TENGO} (\d{1,3}|${NUM_LETRAS_10}(?![a-z]))${FIN_DE_LA_EDAD}`,
    String.raw`\bedad\s*(?:es\s*)?:?\s*(?:de\s*)?(\d{1,3}|${NUM_LETRAS_10}(?![a-z]))(?![a-z0-9])`,
    //: aquí había un U+2029 (el separador de la ráfaga) donde iba el
    // espacio: «cc 52323819 23 años» no daba la edad. Un espacio cualquiera no basta («mi hija de 8 años», X-03): el tramo
    // empieza también tras el documento (una cifra y un espacio). El separador va escrito por código (SEPARADOR_RAFAGA).
    String.raw`(?:^|[\n,;:|•*·/(${SEPARADOR_RAFAGA}-]|\by\s|\d\s)\s*(\d{1,3}|${NUM_LETRAS}(?![a-z])) ?(?:anos|anitos)${FIN_DEL_TRAMO_DE_LA_EDAD}`,
    // H7 (r4c): en inglés, «I am 30», «I'm 30 years old», «age: 30», «30 years old».
    String.raw`\b(?:i am|i['${APOSTROFO}]m|im|i m) (\d{1,3})(?: ?(?:years?|yrs?)(?: old)?)?(?=\s*(?:$|[.,;:!?)\n${SEPARADOR_RAFAGA}]|and\b|${SIGNO_O_EMOJI}))`,
    String.raw`\b(?:age|aged)\s*:?\s*(\d{1,3})(?![a-z0-9])`,
    String.raw`(?:^|[\n,;:|(${SEPARADOR_RAFAGA}-]|\d\s)\s*(\d{1,3}) ?(?:years?|yrs?) old\b`,
  ].join('|'),
);
/**
 * R3-K (r4c, H1: «Laura Gómez cc 52323819, diecisiete», «… cc 1001234567 diez y siete»): un número de 10 a 17 solo en su
 * tramo, detrás de una coma o del documento, en un mensaje que trae el documento. Solo para la guarda de la menor: a una
 * adulta el número suelto no le da la constancia de la edad (pide «tengo N», «N años» o la respuesta a la edad).
 */
const MENOR_SOLA_EN_SU_TRAMO = new RegExp(
  String.raw`(?:[\n,;|${SEPARADOR_RAFAGA}]|\d{6}\s)\s*(1[0-7]|diez y (?:seis|siete)|dieci ?(?:seis|siete)|diez|once|doce|trece|catorce|quince)\s*(?=$|[\n,;!?|${SEPARADOR_RAFAGA}]|\.(?!\s*\d)|${SIGNO_O_EMOJI})`,
);
/** La respuesta a la edad en letras: «diecisiete», «diez y siete años», «tengo veintitrés». */
const EDAD_EN_LETRAS_SOLA = new RegExp(String.raw`^\W*(?:tengo\s+)?(${NUM_LETRAS})(?:\s+(?:anos|anitos))?\W*$`);
/**
 * R3-K: con varias edades dichas («tengo 30 jaja mentira tengo 15», #1069 del banco r4c), la menor de ellas (el lado
 * seguro, como `edadPorFechaDeNacimiento`): la guarda de la menor la revisa una persona.
 */
const EDADES_EN_NUMERO = new RegExp(EDAD_EN_NUMERO.source, 'g');
export function edadDicha(textoNormalizado: string, opciones: { soloEdad?: boolean } = {}): number | null {
  const leidas = [...textoNormalizado.matchAll(EDADES_EN_NUMERO)]
    .map((m) => valorDeLaEdad(m.slice(1).find((g) => g !== undefined)))
    .filter((n): n is number => n !== null && n > 0 && n < 120);
  const enRegla = leidas.length ? Math.min(...leidas) : null;
  const suelto =
    opciones.soloEdad === true
      ? (/^\D*(\d{1,3})\D*$/.exec(textoNormalizado)?.[1] ?? EDAD_EN_LETRAS_SOLA.exec(textoNormalizado)?.[1])
      : undefined;
  const menorSola = MENOR_SOLA_EN_SU_TRAMO.exec(textoNormalizado)?.[1];
  const conDocumento = menorSola !== undefined && datosDelPerfil(textoNormalizado).includes('documento');
  const n = enRegla ?? valorDeLaEdad(suelto) ?? (conDocumento ? valorDeLaEdad(menorSola) : null) ?? NaN;
  return Number.isFinite(n) && n > 0 && n < 120 ? n : null;
}

/**
 * qué partes del perfil trae el mensaje para la Agenda de la IA (las: nombre, documento, fecha, correo), si
 * dice que es mayor de edad y si su fecha de nacimiento dice que es menor. `pidio`: la última respuesta pidió los datos;
 * `faltaNombre`: el nombre aún no lo dio; `soloEdad`: solo faltaba la edad (un «sí» suelto cuenta). Con `pidio`, un nombre
 * suelto en su propio tramo («Laura Gómez Pérez», o en el segundo mensaje solo el nombre) cuenta. Una fecha de nacimiento
 * de una persona mayor cuenta como «mayor de edad» (el contrato: `mayor_de_edad`). Puro.
 */
export function datosDelPerfilIa(
  texto: string,
  opciones: { pidio?: boolean; faltaNombre?: boolean; soloEdad?: boolean; ahora?: Date } = {},
): { partes: ParteDelPerfil[] } {
  const t = normalizar(texto);
  // Lo que dice de la edad no es un dato del perfil ni un nombre («mayor de edad» suelto parecía un nombre de dos palabras).
  const sinEdad = t.replace(DICHO_DE_EDAD, ' , ');
  const deD196 = datosDelPerfil(sinEdad, { pidio: opciones.pidio === true });
  // La fecha de nacimiento de una menor o un indicio («ya casi soy mayor de edad», una tarjeta de identidad): la guarda.
  // (el equipo): la constancia es el número. «23 años» cuenta (antes no, si no iba «tengo»); con
  // menos de 18 es una menor; «sí, soy mayor de edad» sin número ya no basta: se le pide la edad.
  const edad = edadDicha(t, { soloEdad: opciones.soloEdad === true });
  // El nombre, más estricto que en (: «todavía no lo tengo» contaba como un nombre
  // y la petición de los datos no avanzaba): dicho («me llamo…», «nombre: …») o suelto en su tramo, con la petición delante
  // o junto a otras dos partes, sin palabras de la conversación.
  // R3-K (r4c, H5: «soy Andrea Ruiz, cc 1000000001, 31 años» en el primer mensaje, o «Laura Gómez cc 52323819 tengo 23
  // años» antes de elegir): la edad dicha con su número cuenta como otro dato del bloque (antes solo el documento, la fecha
  // y el correo, y el nombre se perdía si no se le habían pedido los datos).
  const otras = deD196.filter((p) => p !== 'nombre').length + (edad !== null ? 1 : 0);
  // con «me llamo…» decide solo lo que sigue («me llamo maria» no es un nombre suelto de tres palabras).
  const nombre = NOMBRE_DICHO_IA.test(sinEdad)
    ? nombreDichoIa(sinEdad)
    : ((opciones.pidio === true || otras >= 2) && opciones.faltaNombre !== false && nombreSueltoIa(sinEdad)) || (deD196.includes('nombre') && opciones.faltaNombre === false && nombreSueltoIa(sinEdad));
  return { partes: PARTES_DEL_PERFIL.filter((p) => (p === 'nombre' ? nombre : deD196.includes(p))) };
}

/** El nombre dicho («me llamo Laura…», «mi nombre es…», «nombre completo: …»). Sobre el texto normalizado. */
const NOMBRE_DICHO_IA = /\b(?:me (?:ll|y|i|j)amo|mellamo|mi nombre (?:completo )?es|nombre completo\s*:?|nombres? y apellidos?\s*:?|nombre\s*:|full name\s*:?)\s*((?:[a-zñ]{2,}\s*){1,4})/;
/** Lo que sigue a «me llamo» y no es un nombre («me llamo la atención lo de la promo», sin la tilde de «llamó»). */
const NO_ES_NOMBRE_DICHO = /^(?:la|el|lo|los|las|mucho|mucha|muchisimo|atencion|que|de|del|un|una|mas|tanto|bastante)\b/;
/**: ¿dice su nombre («me llamo Laura Gómez»), y no «me llamo la atención…»? Pura. */
function nombreDichoIa(textoNormalizado: string): boolean {
  const m = NOMBRE_DICHO_IA.exec(textoNormalizado);
  if (m === null || NO_ES_NOMBRE_DICHO.test((m[1] ?? '').trim())) return false;
  // (sandbox): «me llamo gorda» contaba como el nombre de la cita. Para agendar hacen falta el nombre y
  // el primer apellido, sin apodos ni palabras de prueba: con menos, la IA lo vuelve a pedir.
  const palabras = (m[1] ?? '').trim().split(/\s+/).filter(Boolean);
  return palabras.length >= 2 && !palabras.some((p) => NO_ES_NOMBRE_PROPIO.has(p));
}
/**
 * R9 (C03: «me yamo Yesica Paola Murcia» recibió otros tres horarios sin acusar el nombre): el nombre de pila que dijo
 * («me llamo / me yamo / mi nombre es …»), con mayúscula, para acusarlo en el texto fijo de la agenda («¡Gracias, Yesica!»).
 * Nunca va al modelo. `null` si no lo dijo así o no es un nombre. Sobre el texto normalizado. Pura.
 */
export function nombreDePilaDicho(textoNormalizado: string): string | null {
  const m = NOMBRE_DICHO_IA.exec(textoNormalizado);
  if (m === null || NO_ES_NOMBRE_DICHO.test((m[1] ?? '').trim())) return null;
  const primera = (m[1] ?? '').trim().split(/\s+/)[0] ?? '';
  if (primera.length < 2 || NO_ES_NOMBRE_PROPIO.has(primera) || NO_NOMBRE_IA.test(primera)) return null;
  return primera.charAt(0).toUpperCase() + primera.slice(1);
}
/** lo que no es parte de un nombre propio aunque venga tras «me llamo» o en el bloque de datos. */
const NO_ES_NOMBRE_PROPIO = new Set(
  (
    'gorda gordita gordo flaca flaco negrita negro chica muneca bebe baby diosa ' +
    'demo prueba test ejemplo nombre apellido apellidos usuario usuaria cliente cliente clienta fulana fulano mengana ' +
    'perengana sutana xxx asdf'
  ).split(' '),
);
/** Palabras de la conversación que nunca van en un nombre suelto: verbos, pronombres, parentescos, la cita… */
const NO_NOMBRE_IA =
  /\b(?:tengo|tiene|tienes|tenemos|lo|le|les|ya|todavia|aun|puedo|puede|quiero|quisiera|voy|va|estoy|esta|estan|gracias|mano|hija|hijo|hijas|hijos|mama|papa|esposo|esposa|novio|novia|amiga|amigo|para|por|que|pero|mejor|cita|hora|dia|ok|vale|bueno|no|si|soy|eres|seria|sea|mismo|misma|hola|buenas|favor|porfa|igual|tambien|claro|listo|dale|perfecto|cuanto|cuesta|precio|valor|donde|cuando|como|quien|mayor|menor|edad|anos|momento|ahora|despues|luego|mando|paso|envio)\b/;

/**
 * H5: «me llamo Laura» (solo el nombre de pila, una palabra). La IA le pide el apellido y el
 * mensaje siguiente lo completa (`apellidoSuelto`). Sobre el texto normalizado. Pura.
 */
export function soloNombreDePila(textoNormalizado: string): boolean {
  const m = NOMBRE_DICHO_IA.exec(textoNormalizado);
  if (m === null || NO_ES_NOMBRE_DICHO.test((m[1] ?? '').trim())) return false;
  const palabras = (m[1] ?? '').trim().split(/\s+/).filter(Boolean);
  return palabras.length === 1 && !NO_ES_NOMBRE_PROPIO.has(palabras[0]!) && !NO_NOMBRE_IA.test(palabras[0]!);
}

/**
 * H5: el apellido suelto que completa el nombre de pila del mensaje anterior: «Gómez», «Gómez Pérez», «mi apellido es
 * Gómez», «apellidos: Gómez Pérez» (1 a 3 palabras de solo letras, sin palabras de la conversación). Normalizado. Pura.
 */
export function apellidoSuelto(textoNormalizado: string): boolean {
  const s = textoNormalizado
    .trim()
    .replace(/^\W*(?:mi apellido es|mis apellidos son|apellidos?\s*:?)\s*/, '')
    .replace(/[\s.!]+$/, '')
    .trim();
  const palabras = s.split(/\s+/).filter(Boolean);
  return palabras.length >= 1 && palabras.length <= 3 && palabras.every((w) => /^[a-zñ]{2,}$/.test(w) && !NO_ES_NOMBRE_PROPIO.has(w)) && !NO_NOMBRE_IA.test(s) && !NO_ES_NOMBRE.test(s);
}

/**
 * R3-K (r4c, H5): «soy Andrea Ruiz» (con un saludo delante o no) al principio de un tramo: lo que sigue a «soy» es el
 * nombre, salvo que empiece por lo que no es un nombre («soy la mamá de…», «soy de Cali», «soy muy nerviosa», «soy nueva»).
 */
const SOY_DELANTE = /^(?:(?:hola|buenas|buenos dias|buenas tardes|buenas noches)\s+)?(?:yo\s+)?soy\s+(?!(?:muy|nueva|nuevo|yo)\b)/;
function sinSoyDelante(tramo: string): string {
  const resto = tramo.replace(SOY_DELANTE, '');
  return resto !== tramo && NO_ES_NOMBRE_DICHO.test(resto) ? tramo : resto;
}

/** ¿hay un nombre suelto (2 a 5 palabras de solo letras, sin palabras de la conversación) en un tramo? Pura. */
function nombreSueltoIa(textoNormalizado: string): boolean {
  return sinDatos(textoNormalizado)
    .replace(/[?¿]/g, ' ? ')
    .split(/[\n,;:|•*·/()\-–—.!]+|\s{2,}/)
    .map((x) => sinSoyDelante(x.replace(/[^a-zñ? ]+/g, ' ').replace(/\s+/g, ' ').trim()))
    .filter(Boolean)
    .some((x) => {
      if (x.includes('?')) return false;
      const palabras = x.split(' ');
      return palabras.length >= 2 && palabras.length <= 5 && palabras.every((w) => w.length >= 2 && !NO_ES_NOMBRE_PROPIO.has(w)) && !NO_ES_NOMBRE.test(x) && !NO_NOMBRE_IA.test(x);
    });
}

/**
 *: el mensaje sin los datos
 * del perfil, para el modelo cuando ese turno lo toma otra regla (el precio, la salud, una persona). Solo se llama con datos
 * del perfil en el mensaje (casos-turno). Se tapa el tramo ENTERO, pero se conserva su pregunta: desde el primer «¿» o desde
 * la primera palabra interrogativa hasta el final del tramo. Un tramo sin pregunta se tapa entero; si no queda ninguna
 * pregunta, solo el marcador. Así un nombre, con o sin mayúsculas y con o sin coma, nunca llega al modelo. Dentro de la
 * pregunta que queda se tapa además lo que coincide (documento, correo y celular también con espacios, fecha, edad, «me
 * llamo…»). Puro.
 */
export const MARCA_PERFIL_PARA_EL_MODELO = '[sus datos para agendar]';
/**
 * ¿trae el mensaje un dato personal del perfil (documento, fecha de nacimiento, correo, «mayor de edad», «me
 * llamo…»)? Entonces todo lo que va al modelo pasa por textoSinElPerfil, con o sin la agenda en curso. Puro.
 */
export function traeDatosDelPerfil(texto: string): boolean {
  return sinIdentidad(texto).includes(HUECO);
}
/**
 * y el texto del cliente para el modelo, sin los datos que la identifican
 * (documento, correo, teléfono, la fecha de NACIMIENTO y el nombre que va con ellos). Deja lo que no la identifica y le
 * sirve al modelo: «tengo 35 años», un precio («me salió en 1.200.000»), la fecha de una cita. El nombre solo («me llamo
 * Ana») lo seudonimiza el modelo ([NOMBRE]). Puro.
 */
export function paraElModelo(texto: string): string {
  const t = sinIdentidad(texto);
  if (!t.includes(HUECO)) return texto;
  return t
    .replace(/\u0000(?:[\s,;:.-]*\u0000)*/gu, MARCA_PERFIL_PARA_EL_MODELO)
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
/** Contexto de precio delante o detrás de una cifra («cuesta», «$», «pesos», «mil»…): no es un documento ni un teléfono. */
const ANTES_PRECIO = /(?:(?<![\p{L}])(?:cuesta|cuestan|vale|valen|precio|valor|sali[oó]|sale|pagu[eé]|pago|cobr\p{L}*|abon\p{L}*|cop|total)(?![\p{L}])|\$)[^\d]{0,15}$/iu;
const DESPUES_PRECIO = /^\s*(?:pesos|cop|mil|millones|\$)/iu;
/** Fecha cerca de «nací», «nacimiento», «f. nac.» o «cumpleaños»: es la de nacimiento. */
const FECHA_CUALQUIERA = String.raw`(?:\d{1,2}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{2,4}|\d{4}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{1,2}|\d{1,2}\s*(?:de\s+)?(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\s*(?:de|del)?\s*(?:19|20)\d{2})`;
const FECHA_NACIMIENTO = new RegExp(String.raw`((?:^|[^\p{L}])(?:nac[ií]\p{L}*|nacimiento|f\.?\s?(?:de\s)?nac\.?|cumplea[ñn]os|date of birth|birth)[^\d]{0,25})(${FECHA_CUALQUIERA})`, 'giu');
/** Lo que identifica al cliente, sustituido por HUECO (y el nombre, si va con alguno). */
/** el correo con espacios («laura.gomez @ correo. com») o «laura arroba correo punto com». */
const CORREO_ESPACIADO = /[\w.+-]+\s*@\s*[\w-]+(?:\s*\.\s*[\w-]+)+|[\w.+-]+\s+arroba\s+[\w-]+(?:\s+punto\s+[\w-]+)+/giu;
/** el celular colombiano con espacios o guiones («300 123 4567», «300-123-4567»). */
const CELULAR_ESPACIADO = /(?<!\d)3\d{2}[\s.-]\d{3}[\s.-]?\d{4}(?!\d)/gu;
function sinIdentidad(texto: string): string {
  let t = texto;
  t = t.replace(CORREO_ESPACIADO, HUECO);
  t = t.replace(CELULAR_ESPACIADO, HUECO);
  t = t.replace(SIN_PERFIL[0]!, HUECO); // correo
  t = t.replace(SIN_PERFIL[4]!, HUECO); // documento con su etiqueta
  t = t.replace(FECHA_NACIMIENTO, (_m, antes: string) => `${antes}${HUECO}`);
  const sinPrecio = (r: RegExp, conPuntos = false) => {
    t = t.replace(r, (m: string, ...args: unknown[]) => {
      const pos = args.find((a): a is number => typeof a === 'number') ?? 0;
      const total = args.find((a): a is string => typeof a === 'string' && a.length >= m.length) ?? t;
      const antes = total.slice(Math.max(0, pos - 25), pos);
      // con puntos de miles y 6 o 7 cifras («1.200.000», «300.000») es un precio, salvo que diga que es
      // un documento delante («cc», «cédula», «documento»…).
      const cifras = m.replace(/\D/g, '').length;
      if (conPuntos && cifras <= 7 && !/(?:c\.?\s?c[eé]dula|documento|t\.?\s?i|nit|pasaporte)\W{0,15}$/iu.test(antes)) return m;
      return ANTES_PRECIO.test(antes) || DESPUES_PRECIO.test(total.slice(pos + m.length)) ? m : HUECO;
    });
  };
  sinPrecio(SIN_PERFIL[5]!, true); // 52.323.819 (1.200.000 es un precio)
  sinPrecio(SIN_PERFIL[6]!); // 52323819, 3001234567
  if (!t.includes(HUECO)) return t;
  t = t.replace(LLAMO_CRUDO, (todo, nombre: string) => (NO_ES_NOMBRE_DICHO.test(normalizar(nombre).trim()) ? todo : HUECO));
  t = t.replace(NOMBRE_INICIAL, (m) => {
    const n = normalizar(m).trim();
    return /\bnegocio ejemplo\b|\bnegocio\b/.test(n) || NO_ES_NOMBRE.test(n) || NO_NOMBRE_IA.test(n) ? m : HUECO;
  });
  // «soy Laura Gómez Pérez, CC …»: el nombre que va con un dato de identidad.
  t = t.replace(/(\bsoy\s+)(\p{Lu}\p{Ll}+(?:\s+(?:de\s+|del\s+)?\p{Lu}\p{Ll}+){1,3})/gu, (m, soy: string, nombre: string) => {
    const n = normalizar(nombre);
    return /\bnegocio ejemplo\b|\bnegocio\b/.test(n) || NO_ES_NOMBRE.test(n) || NO_NOMBRE_IA.test(n) ? m : `${soy}${HUECO}`;
  });
  t = t.replace(/^(\s*)(\p{Lu}[\p{Ll}]{1,20})\s*,(?=\s*\u0000)/u, (m, esp: string, palabra: string) => {
    const n = normalizar(palabra);
    return NO_ES_NOMBRE.test(n) || NO_NOMBRE_IA.test(n) ? m : `${esp}${HUECO}`;
  });
  t = t.replace(/^([^,;\n.?¿!\u0000]+)(?=[,;\n])/u, (m) => (nombreSueltoIa(normalizar(m)) ? HUECO : m));
  return nombrePegadoAlDato(t);
}
/** el nombre pegado al dato sin coma, también en minúsculas («laura gomez perez 52323819»). */
function nombrePegadoAlDato(t: string): string {
  return t.replace(/^(\s*)([^,;\n.?¿!\u0000]+?)(\s*)(?=\u0000)/u, (m, esp: string, antes: string) => {
    const n = normalizar(antes).trim();
    const noEs = /\b(?:mi|mis|el|la|es|al|del|correo|email|mail|cel|celular|numero|telefono|whatsapp|wpp|cedula|documento|asesoria|cita)\b/.test(n);
    // también el primer nombre suelto («laura 52323819»).
    const unaPalabra = /^[a-zñ]{3,20}$/.test(n) && !NO_ES_NOMBRE.test(n) && !NO_NOMBRE_IA.test(n);
    return !noEs && (nombreSueltoIa(n) || unaPalabra) ? `${esp}${HUECO}` : m;
  });
}
const HUECO = '\u0000';
const SIN_PERFIL: readonly RegExp[] = [
  /[\w.+-]+@\s?[\w-]+(?:\.[\w-]+)+/gu,
  /\b\d{1,2}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{2,4}\b/gu,
  /\b\d{4}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{1,2}\b/gu,
  /\b\d{1,2}\s*(?:de\s+)?(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\s*(?:de|del)?\s*(?:19|20)\d{2}\b/giu,
  /\b(?:C\.?\s?C\.?|C\.?\s?E\.?|T\.?\s?I\.?|c[ée]dula(?:\s+de\s+(?:ciudadan[íi]a|extranjer[íi]a))?|tarjeta\s+de\s+identidad|documento(?:\s+de\s+identidad)?|pasaporte|PPT|PEP|DNI)\b\s*(?:es(?:\s+el)?|n[oº°]\.?|n[úu]mero|#|:|-)?\s*[A-Za-z]{0,2}\d[\d.\s-]{4,16}\d\b/giu,
  /(?<![\d.,$]|\$\s)\d{1,3}(?:\.\d{3}){2,3}(?![\d]|[.,]\d|\s*(?:pesos|cop|mil)\b)/giu,
  /(?<![\d+$]|\$\s)\d{6,10}(?!\d|\s*(?:pesos|cop|mil)\b)/giu,
  /\b(?:s[íi],?\s+)?(?:soy\s+|es\s+|yo\s+soy\s+)?mayor(?:es)?\s+de\s+edad\b(?:\s*:?\s*s[íi]\b)?/giu,
  /\b(?:tengo|tiene)\s+\d{1,3}\s+a[ñn]os\b/giu,
];
/** «me llamo Laura Gómez», «mi nombre es…», «nombre: …»: la frase y el nombre (hasta 4 palabras), si es un nombre. */
const LLAMO_CRUDO = /\b(?:me (?:ll|y|i|j)amo|mellamo|mi nombre (?:completo )?es|nombre(?: completo)?\s*:)\s*((?:[\p{L}]{2,}\s*){1,4})/giu;
/** De 2 a 5 palabras con mayúscula al principio del mensaje («Ana María Ruiz Pérez ¿la asesoría…?»). */
const NOMBRE_INICIAL = /^\s*(?:\p{Lu}[\p{Ll}]+\s+(?:(?:de|del|la|los)\s+)?){1,4}\p{Lu}[\p{Ll}]+/u;

/**: lo que se tapa también dentro de la pregunta que queda (un documento, un correo, una fecha o la edad). */
const SIN_PERFIL_EN_PREGUNTA: readonly RegExp[] = [
  /[\w.+-]+@\s?[\w-]+(?:\.[\w-]+)+/gu,
  /\b\d{1,2}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{2,4}\b/gu,
  /\b\d{4}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{1,2}\b/gu,
  /\b\d{1,2}\s*(?:de\s+)?(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\s*(?:de|del)?\s*(?:19|20)\d{2}\b/giu,
  /(?<![\d+$]|\$\s)\d[\d.\s-]{4,16}\d(?!\d|\s*(?:pesos|cop|mil)\b)/gu,
  /\b(?:s[íi],?\s+)?(?:soy\s+|es\s+|yo\s+soy\s+)?mayor(?:es)?\s+de\s+edad\b(?:\s*:?\s*s[íi]\b)?/giu,
];
/** Dónde empieza la pregunta en un tramo (sobre el tramo normalizado): «¿», o una palabra interrogativa. */
const INTERROGATIVA_CON_SIGNO =
  /\b(?:cuant[oa]s?|donde|cual(?:es)?|cuando|quien(?:es)?|por que|puedo|puede|pueden|podria|podrian|tienen|tiene|tienes|hay|atienden|aceptan|hacen|manejan|incluye|cuesta|vale|sirve|duele|dura|precio|valor|queria (?:saber|preguntar)|quisiera (?:saber|preguntar)|quiero (?:saber|preguntar)|me gustaria (?:saber|preguntar)|una pregunta)\b/;
/** Sin signo de pregunta en el tramo, solo las que no se confunden con otra cosa. Nunca «que», «como» ni «es» (van en frases y nombres). */
const INTERROGATIVA_SIN_SIGNO =
  /\b(?:cuant[oa]s?|donde|cuando|puedo|pueden|podria|tienen|hay|atienden|aceptan|incluye|cuesta|duele|dura|precio|valor|queria (?:saber|preguntar)|quisiera (?:saber|preguntar)|quiero (?:saber|preguntar)|me gustaria (?:saber|preguntar)|una pregunta)\b/;
/** El texto normalizado con la misma longitud que el original (para usar sus posiciones). */
function planoMismaLongitud(texto: string): string {
  return texto
    .split('')
    .map((c) => {
      const n = normalizar(c);
      return n.length === 1 ? n : n.length === 0 ? ' ' : n[0]!;
    })
    .join('');
}
function inicioDeLaPregunta(tramo: string): number | null {
  const signo = tramo.indexOf('¿');
  if (signo >= 0) return signo;
  const plano = planoMismaLongitud(tramo);
  const m = (tramo.includes('?') ? INTERROGATIVA_CON_SIGNO : INTERROGATIVA_SIN_SIGNO).exec(plano);
  return m ? m.index : null;
}
/** La pregunta que queda, sin lo que identifica al cliente (lo de producción y lo de esta rama: correo y celular con espacios, «me llamo…»). */
function preguntaSinDatos(pregunta: string): string {
  let t = pregunta.replace(CORREO_ESPACIADO, HUECO).replace(CELULAR_ESPACIADO, HUECO);
  for (const r of SIN_PERFIL) t = t.replace(r, HUECO);
  for (const r of SIN_PERFIL_EN_PREGUNTA) t = t.replace(r, HUECO);
  t = t.replace(LLAMO_CRUDO, (todo, nombre: string) => (NO_ES_NOMBRE_DICHO.test(normalizar(nombre).trim()) ? todo : HUECO));
  return t.replace(/\u0000(?:[\s,;:.-]*\u0000)*/gu, MARCA_PERFIL_PARA_EL_MODELO);
}
export function textoSinElPerfil(texto: string): string {
  const trozos = texto.split(/((?<=[.!?;])\s+|\n+|,\s*)/u);
  let salida = '';
  for (let i = 0; i < trozos.length; i += 2) {
    const tramo = trozos[i] ?? '';
    const sep = trozos[i + 1] ?? '';
    if (!tramo.trim()) {
      salida += tramo + sep;
      continue;
    }
    const q = inicioDeLaPregunta(tramo);
    const antes = q === null ? tramo : tramo.slice(0, q);
    const pregunta = q === null ? '' : preguntaSinDatos(tramo.slice(q));
    salida += (antes.trim() ? `${MARCA_PERFIL_PARA_EL_MODELO}${pregunta ? ' ' : ''}` : antes) + pregunta + sep;
  }
  const marca = MARCA_PERFIL_PARA_EL_MODELO.replace(/[[\]]/g, '\\$&');
  const junta = salida
    .replace(new RegExp(`${marca}(?:[\\s,;:.!-]*${marca})+`, 'gu'), MARCA_PERFIL_PARA_EL_MODELO)
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  // Si no quedó ninguna pregunta, solo el marcador (sin restos de puntuación).
  return /[\p{L}\p{N}]/u.test(junta.split(MARCA_PERFIL_PARA_EL_MODELO).join('')) ? junta : MARCA_PERFIL_PARA_EL_MODELO;
}
