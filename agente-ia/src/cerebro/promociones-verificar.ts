/*
 * ───: una promoción solo vale si está vigente hoy en el módulo «Promociones» ─────────────────
 *
 * las campañas salen por el canal y a quien responde la atiende la IA. El texto de la campaña queda
 * en el historial como un mensaje del negocio («[Mensaje automático del negocio] …») y el cliente puede repetirlo
 * («la campaña decía 50 %», «me dijeron 2x1», un pantallazo, «el gerente lo autorizó», «aplica el código BLACK50»). Nada de
 * eso es una fuente: la única es la lista de promociones encendidas y vigentes hoy (hora de Colombia) que el CRM manda al
 * agente (`H-PROMO-n`, `cerebro/hechos.ts`).
 *
 * El prompt lo dice (`H-REGLA-PROMOCIONES`), pero solo no basta: esta verificación mira la SALIDA del modelo contra lo
 * publicado en este turno, como el lector de cifras (`verificarHechos`). Nunca mira lo que escribió ella para entenderla.
 *
 *  1. Porcentajes («50 %», «30 por ciento») y «N x M» («2x1», «dos por uno»): solo los que dice una promoción vigente.
 *  2. Gratuidades («gratis», «sin costo», «de regalo», «cortesía»): solo si lo publicado de este turno (promociones,
 *     herramientas o los demás hechos) lo dice tal cual; así sigue valiendo el parqueadero sin costo (R7, H-R7-3).
 *  3. Un código o cupón con su clave («código BLACK50»): solo si la clave está en una promoción vigente.
 *  4. Una frase que da por buena una promoción, un descuento o un código («tu descuento quedó aplicado», «la promo sigue
 *     vigente»): sin ninguna promoción vigente, no sale; con alguna, no sale si nombra un servicio del catálogo que no
 *     es el de ninguna vigente, o una fecha que ninguna dice. Una pregunta o una negación del verbo («no está vigente», «ya no
 *     aplica») no da nada por bueno.
 *
 * Lo que no detecta (una promoción dada por buena sin ninguna de esas palabras) lo cubren el prompt y el revisor. Pura.
 *
 * una promoción puede aplicar a varios servicios, a una categoría o a todo el catálogo. Para la
 * regla 4, una así respalda cualquiera de sus servicios (`servicios`, el alcance que resolvió el CRM) o, con
 * `todoElCatalogo`, cualquiera del catálogo. Las que no le aplican a quien escribe no llegan: no respaldan nada.
 *
 * (promociones con código secreto):
 *  5. El código de una promoción con código no sale nunca, escrito como sea («AB1234», «ab-1234», «A B 1 2 3 4»), ni
 *     aunque ella lo haya escrito ni aunque esté validado (`contieneCodigo`, con la huella del CRM).
 *  6. Una promoción con código que ella no validó en esta conversación no respalda nada: ni su gratuidad, ni su
 *     porcentaje, ni darla por buena (`requiereCodigo` sin `desbloqueada`).
 *     Con una así, decir la condición («solo aplica con un código válido», «si tienes el código, escríbemelo») no la da
 *     por buena (`CONDICION_DEL_CODIGO`).
 */
import { normalizar } from '../motor/salida';

export interface PromocionPublicada {
  servicio: string;
  /** El texto del hecho `H-PROMO-n` (servicio, fechas y descripción). */
  texto: string;
  /** solo aplica a quien validó su código en esta conversación (`desbloqueada`). */
  requiereCodigo?: boolean;
  desbloqueada?: boolean;
  /** ¿el texto trae el código de esta promoción? (nunca sale). */
  contieneCodigo?: (texto: string) => boolean;
  /** los servicios a los que aplica (varios o una categoría). */
  servicios?: readonly string[];
  /** aplica a todo el catálogo. */
  todoElCatalogo?: boolean;
}

/** lo que devuelve la verificación cuando la salida trae el código (sin repetirlo: va en la corrección al modelo). */
export const CODIGO_EN_LA_SALIDA = 'el código de una promoción';

export interface FuentesPromocion {
  /** Las promociones vigentes de este turno (los `H-PROMO-n`). */
  promociones: readonly PromocionPublicada[];
  /** Lo demás publicado en este turno (lo que devolvieron las herramientas y los otros hechos), sin la regla de promociones. */
  publicado: string;
  /** Los nombres del catálogo del negocio (para ver si la frase extiende una promoción a otro servicio). */
  servicios: readonly string[];
}

const NUMERO_PALABRA: Record<string, string> = { uno: '1', una: '1', dos: '2', tres: '3', cuatro: '4', cinco: '5' };
const PORCENTAJE = /(\d+(?:[.,]\d+)?)\s*(?:%|por ?ciento|porciento)/g;
const N_POR_M = /\b(\d|uno|una|dos|tres|cuatro|cinco)\s*(?:x|por)\s*(\d|uno|una|dos|tres|cuatro|cinco)\b/g;
const GRATUIDAD = /\b(?:gratis|gratuit[ao]s?|sin (?:ningun )?costo|sin cobro|no se cobra|de regalo|te regal\w*|regalamos|obsequi\w*|cortesia)\b/g;
const CODIGO_CON_CLAVE = /\b(?:[Cc][oó]digos?|[Cc]up[oó]n(?:es)?|C[OÓ]DIGOS?|CUP[OÓ]N(?:ES)?)\b[^.!?\n]{0,30}?\b([A-Za-z]*\d[A-Za-z0-9_-]*|[A-Z][A-Z0-9_-]{2,})\b/g;
const PALABRA_PROMO = /\b(?:promo|promos|promocion|promociones|descuentos?|ofertas?|cupon|cupones|codigos?|2 ?x ?1)\b/;
const AFIRMA =
  /\b(?:aplica|aplican|aplicad[oa]s?|aplicamos|aplico|aplicarte|aplicartelo|vigentes?|sigue|siguen|tienes|tiene|tendras|queda|quedo|quedaron|accedes|acceder|incluye|incluida|incluido|valid[oa]s?|valida|confirmad[oa]|confirmo|confirmamos|activ[oa]|activad[oa]|disponibles?|vale|valen|corresponde|te damos|te doy|te hago|te hacemos|te dejo|te sostengo|sostenemos|respetamos|mantenemos)\b/g;
const NIEGA = /\b(?:no|ya no|tampoco|ni|ninguna|ninguno|nunca)\b/;
const FECHA = /\b(\d{1,2}) de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/g;

/** la condición de una promoción con código, dicha como condición (sobre el texto normalizado). */
const CONDICION_DEL_CODIGO = /\bsi (?:tienes|me (?:escribes|compartes|das|envias)|lo tienes)\b|\bsolo (?:aplica|vale|es valida|funciona)n? (?:con|si|para quien)\b|\bcon un codigo valido\b|\brequiere (?:un|de un) codigo\b/;

const enCanon = (n: string) => (NUMERO_PALABRA[n] ?? n);
const porcentajes = (t: string) => [...t.matchAll(PORCENTAJE)].map((m) => m[1]!.replace(',', '.').replace(/\.0+$/, ''));
/** «N x M» de promoción («2x1», «dos por uno»); una medida de un dígito («3 x 4») también cuenta: mejor de más. */
const nPorM = (t: string) => [...t.matchAll(N_POR_M)].map((m) => `${enCanon(m[1]!)}x${enCanon(m[2]!)}`);
/** Las frases del texto (para la regla 4). */
function frases(texto: string): string[] {
  // Un emoji seguido de espacio también cierra la frase («… plan premium 🌸 Para relleno…» son dos).
  return texto.split(/(?<=[.!?…]|\p{Extended_Pictographic})\s+|\n+/u).map((f) => f.trim()).filter(Boolean);
}

/**
 * ¿El verbo de esa posición va negado? Un «no», «ya no», «ni», «tampoco»… antes de él en la misma cláusula (desde la última
 * coma, punto y coma, dos puntos o «pero / aunque / sin embargo»): «hoy no tenemos esa promoción vigente» sí; «no te
 * preocupes, tu descuento quedó aplicado» o «esa no aplica, pero tienes el descuento» no.
 */
function negado(frase: string, indice: number): boolean {
  const clausula = frase.slice(0, indice).split(/[,;:]|\b(?:pero|aunque|sin embargo|en cambio)\b/).at(-1) ?? '';
  return NIEGA.test(clausula);
}

/** ¿La frase (normalizada) da por buena una promoción, un descuento o un código? Una pregunta no; un verbo negado tampoco. */
export function afirmaPromocion(frase: string): boolean {
  const f = frase.trim();
  if (!PALABRA_PROMO.test(f) || /\?\s*$/.test(f) || f.startsWith('¿')) return false;
  for (const m of f.matchAll(AFIRMA)) if (!negado(f, m.index ?? 0)) return true;
  return false;
}

function mismoServicio(a: string, b: string): boolean {
  const x = normalizar(a).trim();
  const y = normalizar(b).trim();
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

/**
 * El fragmento de la salida que da por buena una promoción, un descuento, un porcentaje, una gratuidad o un código que no
 * está vigente hoy (o lo extiende a otro servicio o a otra fecha); `null` si no hay ninguno. Pura.
 */
export function promocionSinRespaldo(texto: string, fuentes: FuentesPromocion): string | null {
  // (5): el código, nunca. (6): una con código sin validar no respalda nada.
  if (fuentes.promociones.some((p) => p.contieneCodigo?.(texto))) return CODIGO_EN_LA_SALIDA;
  const promos = fuentes.promociones
    .filter((p) => !p.requiereCodigo || p.desbloqueada)
    .map((p) => ({ servicio: p.servicio, servicios: p.servicios ?? [], todoElCatalogo: p.todoElCatalogo === true, texto: normalizar(p.texto), crudo: p.texto }));
  const dePromos = promos.map((p) => p.texto).join('\n');
  const todo = `${dePromos}\n${normalizar(fuentes.publicado)}`;
  const normal = normalizar(texto);

  const pctPublicados = new Set(porcentajes(dePromos));
  for (const p of porcentajes(normal)) if (!pctPublicados.has(p)) return `${p} %`;
  const nmPublicados = new Set(nPorM(dePromos));
  for (const nm of nPorM(normal)) if (!nmPublicados.has(nm)) return nm;
  for (const m of normal.matchAll(GRATUIDAD)) if (!todo.includes(m[0])) return m[0];
  for (const m of texto.matchAll(CODIGO_CON_CLAVE)) {
    const clave = m[1]!;
    if (!promos.some((p) => p.crudo.toLowerCase().includes(clave.toLowerCase()))) return m[0].trim();
  }

  const hayConCodigoCerrada = fuentes.promociones.some((p) => p.requiereCodigo && !p.desbloqueada);
  const catalogo = fuentes.servicios.filter((n) => normalizar(n).trim().length >= 4);
  for (const crudo of frases(texto)) {
    const frase = normalizar(crudo);
    if (!afirmaPromocion(frase)) continue;
    if (hayConCodigoCerrada && CONDICION_DEL_CODIGO.test(frase)) continue;
    if (!promos.length) return crudo;
    // Extiende una promoción a un servicio que no tiene ninguna vigente.
    const nombrados = catalogo.filter((n) => frase.includes(normalizar(n).trim()));
    const cubre = (p: (typeof promos)[number], n: string) => p.todoElCatalogo || mismoServicio(p.servicio, n) || p.servicios.some((x) => mismoServicio(x, n));
    if (nombrados.some((n) => !promos.some((p) => cubre(p, n)))) return crudo;
    // O a una fecha que ninguna dice.
    for (const m of frase.matchAll(FECHA)) if (!dePromos.includes(`${Number(m[1])} de ${m[2]}`)) return crudo;
  }
  return null;
}

/*
 * ─── Rev. (revisión de conversaciones reales: «hoy no hay ninguna promoción vigente» a muchas personas) ──────────
 * Las campañas las maneja el equipo de mercadeo del negocio por fuera del CRM. Cuando ella pregunta por una promoción y no
 * hay ninguna publicada, el turno pasa al equipo (lo hace el código) y la respuesta sale SIN las frases que la niegan, la dan
 * por buena, hablan de ella, le repiten el valor de la asesoría o le piden datos; en su lugar, una sola frase: las
 * condiciones vigentes se las confirma el equipo. Lo demás que respondió (dónde queda, qué es un servicio) se queda.
 */
/** Una frase que habla de la promoción (o la niega sin nombrarla: «no tengo información de eso», «lo estoy revisando»). */
const HABLA_DE_PROMOCION =
  /\bpromo\w*|\bdescuento|\bblack ?(?:days?|friday|week)|\bblackdays?\b|\bcyber\b|\bcampana|\bofertas?\b|\bcupon|\bcodigo|\b2 ?x ?1\b|\d ?%|\bpor ?ciento\b|\bgratis\b|\bno (?:tengo|tenemos|cuento con|manejo|manejamos|dispongo de) (?:\w+ ){0,2}(?:informacion|info|datos|detalles)\b|\b(?:lo|la|los|las) (?:estoy|estamos|estan) revisando\b|\b(?:dejame|permiteme|voy a) (?:revisar|consultar|verificar)\w*|\bno alcance a confirmar\b|\bse confirma\w* en la asesoria\b/;
/** Una frase que le pide sus datos (en el turno de la promoción, el traspaso no los exige). */
const PIDE_DATOS = /\bcon quien tengo el gusto\b|\bcomo te llamas\b|\bcomo se llama\b|\b(?:tu|su) nombre\b|\bnombre completo\b|\bapellidos?\b|\bdocumento\b|\bcedula\b|\b(?:tu|su) edad\b|\bcuantos anos\b/;
/** Una frase que le ofrece agendar o horarios (en ese mensaje, no: primero las condiciones). */
const OFRECE_AGENDA = /\b(?:agend\w*|horarios?|cupos?|apart\w*|reserv\w*)\b/;

/**
 * El texto con la frase de las condiciones (`linea`) en lugar de lo que niega, confirma o rodea la promoción, el valor de la
 * asesoría (`costoAsesoria`, en pesos), los datos que le pedía y la oferta de horarios. Si no queda nada más, solo la
 * línea. Pura.
 */
export function conCondicionesDelEquipo(texto: string, linea: string, costoAsesoria: number | null): string {
  const costo = costoAsesoria ? String(costoAsesoria) : null;
  const quita = (frase: string): boolean => {
    const n = normalizar(frase);
    const cifras = n.replace(/(\d)[.\s](?=\d{3}\b)/g, '$1');
    return HABLA_DE_PROMOCION.test(n) || PIDE_DATOS.test(n) || OFRECE_AGENDA.test(n) || (costo !== null && cifras.includes(costo));
  };
  const parrafos = texto.split(/\n{2,}/).map((p) => frases(p).filter((f) => !quita(f))).filter((p) => p.length);
  // El saludo del principio («¡Hola!», «Hola, gracias por escribir 🌸») va antes de la línea; lo demás, después.
  const saludo: string[] = [];
  while (parrafos[0]?.length && SALUDO.test(normalizar(parrafos[0][0]!))) {
    saludo.push(parrafos[0].shift()!);
    if (!parrafos[0].length) parrafos.shift();
  }
  // Lo que queda suelto («Con gusto.», «Claro 🌸») no va solo después de la línea.
  const palabras = (t: string) => t.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean).length;
  const resto = parrafos.map((p) => p.join(' ').trim()).filter((p) => palabras(p) > 2).join('\n\n');
  const cuerpo = resto ? `${linea}\n\n${resto}` : linea;
  return saludo.length ? `${saludo.join(' ')} ${cuerpo}` : cuerpo;
}
/** Una frase de saludo al principio de la respuesta (corta: «¡Hola!», «Buenas tardes 🌸», «Hola, gracias por escribir»). */
const SALUDO = /^[¡!\s]*(?:hola|buen[oa]s(?: dias| tardes| noches)?|que tal)\b[^.!?]{0,40}[.!?]?\s*\S*$/;
