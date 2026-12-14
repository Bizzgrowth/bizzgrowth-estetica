import { avisoDatos, DATOS_NEGOCIO, pesos } from '../motor/negocio';
import { HUELLAS_MAX, huella, memoriaVacia, type MemoriaConversacion } from '../motor/memoria';
import { normalizar } from '../motor/salida';
import { formatearMensaje, frasesDe } from './formato';
import { IA_POR_DEFECTO } from '../comun/contratos';
import { textosDelAgente } from '../nucleo/textos-agente';

/*
 * ─── AGN que el agente suene como una asesora ───────────────────────────────────────────────
 *
 * El negocio se quejó de que el agente «no responde como debería» y el equipo pidió que responda «así como
 * responden los humanos». Medido en 10 conversaciones reales (juez a ciegas, naturalidad 1,8/5): el cierre fijo
 * «¿Quieres que te ayude a agendar tu asesoría?» (29 veces), párrafos de plantilla (20), repeticiones (19),
 * presentaciones de más (12), preguntas ya respondidas (10), mensajes largos (8).
 *
 * Este módulo es el repaso por código de lo que sale hacia el cliente en una conversación del bot (con el cerebro):
 * el motor (`decidir`) y lo que redacta el modelo o sale de una plantilla (`aplicarRedaccion`) pasan por
 * `naturalizar`. Puro y determinista: el reloj se lee de `relojNatural` (las pruebas lo fijan).
 *
 * Los criterios de aceptación del encargo, uno por uno:
 *  · como mucho UNA pregunta por mensaje (el «¿cómo estás?» del saludo no cuenta: va en el encabezado);
 *  · la oferta de agendar, en ≤1 de cada N mensajes (4 por defecto) y nunca con la agenda en curso, tras un «sí», un día u hora,
 *    o un «no» (`sinOferta`, lo calcula quien llama);
 *  · ninguna frase que el agente ya dijo en la conversación (huellas en la memoria); el valor de la asesoría, una
 *    vez (después, una referencia corta si lo vuelve a preguntar);
 *  · primer mensaje ≤350 caracteres; los demás ≤300, o ≤600 si pide la información de un servicio (por defecto);
 *  · ninguna pregunta por un dato que ya dio (hora, franja, personas, servicio, nombre);
 *  · su nombre, cuando se tiene, sin repetirlo en cada mensaje; un solo emoji;
 *  · si no queda nada nuevo que decir: a un acuse, un cierre corto (o nada); a una petición, el traspaso
 *    («repite una solicitud ya contestada sin avanzar»), que hace quien llama.
 * Los textos de seguridad, de datos personales, de identidad y de traspaso no se tocan (`exento`).
 */

/** El reloj del saludo por franja (solo las pruebas lo cambian). */
export const relojNatural = { ahora: (): Date => new Date() };

/** Franja horaria de la ciudad del negocio (UTC−5, sin horario de verano): mañana 5–11, tarde 12–18, noche 19–4. */
export type Franja = 'manana' | 'tarde' | 'noche';
export function franjaDelNegocio(ahora: Date): Franja {
  const h = (ahora.getUTCHours() + 19) % 24;
  return h >= 5 && h < 12 ? 'manana' : h >= 12 && h < 19 ? 'tarde' : 'noche';
}
const SALUDO_FRANJA: Record<Franja, string> = { manana: 'Buenos días', tarde: 'Buenas tardes', noche: 'Buenas noches' };

/**
 * (banco de 41 casos de noche: 33 «buenas tardes» después de las 19:00): el modelo no sabe la hora. Su
 * saludo con franja se corrige a la de la ciudad del negocio, o a la del cliente si abrió con una (igual que `apertura`). Solo
 * cambia esas dos palabras; el resto del texto queda igual. Idempotente. Pura.
 */
const SALUDO_CON_FRANJA = /\bbuen(?:os|as) (?:d[ií]as|tardes|noches)\b/giu;
export function conLaFranjaDelNegocio(texto: string, textoCliente: string, ahora: Date): string {
  const suyo = saludoDelCliente(textoCliente);
  const correcto = SALUDO_FRANJA[suyo === 'manana' || suyo === 'tarde' || suyo === 'noche' ? suyo : franjaDelNegocio(ahora)];
  return texto.replace(SALUDO_CON_FRANJA, (dicho) => (dicho[0] === dicho[0]!.toUpperCase() ? correcto : correcto.toLowerCase()));
}

/** El saludo con que abre el cliente (en sus primeras palabras): su franja, «hola», «buenas» o ninguno. Pura. */
export function saludoDelCliente(texto: string): Franja | 'hola' | 'buenas' | null {
  const t = normalizar(texto).replace(/[^a-zñ ]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 8).join(' ');
  if (/\bbuen(?:os|as)? dias?\b/.test(t)) return 'manana';
  if (/\bbuenas? tardes?\b/.test(t)) return 'tarde';
  if (/\bbuenas? noches?\b/.test(t)) return 'noche';
  if (/^(?:hola|holi|holis|hey|ola)\b/.test(t)) return 'hola';
  if (/^buenas\b/.test(t)) return 'buenas';
  return null;
}

function apertura(textoCliente: string, ahora: Date, nombre: string | null): string {
  const suyo = saludoDelCliente(textoCliente);
  // «Devolviendo el del cliente» («Buenas noches» → «¡Buenas noches!»); si no dijo franja, la de la ciudad del negocio.
  const base = SALUDO_FRANJA[suyo === 'manana' || suyo === 'tarde' || suyo === 'noche' ? suyo : franjaDelNegocio(ahora)];
  if (nombre) return `¡${base}, ${nombre}!`;
  return suyo === 'hola' ? `¡Hola, ${base.toLowerCase()}!` : `¡${base}!`;
}

/**
 * el saludo del primer mensaje, como el de las asesoras y sin decir que es un asistente
 * virtual: la franja de la ciudad del negocio (o la que usó el cliente), «¿cómo estás?» y la bienvenida al negocio.
 *
 * AGN (punto 7; juez a ciegas: en la conv 50 escribía un hombre y recibió «Bienvenida»): la
 * bienvenida va en masculino o femenino solo si el perfil lo sabe (lo que la persona dijo: «soy hombre», «interesado»;
 * `hombre` y `mujer` de PerfilSaludo); si no se sabe, la forma neutra (BIENVENIDA_NEUTRA).
 */
export function saludoPrimerMensaje(
  textoCliente: string,
  opciones: { nombre?: string | null; hombre?: boolean; mujer?: boolean; ahora?: Date; variante?: number } = {},
): string {
  const ahora = opciones.ahora ?? relojNatural.ahora();
  // Sin emoji al final: el cuerpo lleva el único del mensaje, y la nota de voz no junta el saludo con lo que sigue.
  if (opciones.variante === undefined || !Number.isFinite(opciones.variante)) {
    return `${apertura(textoCliente, ahora, opciones.nombre ?? null)} ¿Cómo estás? ${bienvenida(opciones)}`;
  }
  // Q4 cambio 8: la misma bienvenida salía en 26 de 27 primeros mensajes. Con la semilla de la
  // conversación se elige una de las frases de las asesoras (neutras en género); la misma conversación, la misma frase.
  const n = Math.abs(Math.trunc(opciones.variante));
  const pregunta = PREGUNTAS_SALUDO[n % PREGUNTAS_SALUDO.length]!;
  const cierre = Math.floor(n / PREGUNTAS_SALUDO.length) % bienvenidasVariadas().length;
  const frase = cierre === 0 ? bienvenida(opciones) : bienvenidasVariadas()[cierre]!;
  return `${apertura(textoCliente, ahora, opciones.nombre ?? null)} ${pregunta} ${frase}`;
}

/** Q4 cambio 8: cómo preguntan las asesoras al saludar (octubre). */
export const PREGUNTAS_SALUDO: readonly string[] = ['¿Cómo estás?', 'Espero que estés muy bien.', '¿Cómo vas?'];
/** Q4 cambio 8: la frase de bienvenida; la 0 es la de siempre (según el género que se sepa o la neutra). */
/** Se arma en cada llamada: el nombre del negocio es el publicado en el CRM, que llega después de cargar el módulo. */
export const bienvenidasVariadas = (): readonly string[] => [
  BIENVENIDA_NEUTRA_TEXTO(),
  `Qué gusto saludarte desde ${DATOS_NEGOCIO.nombre}.`,
  `Gracias por escribirnos a ${DATOS_NEGOCIO.nombre}.`,
  `Gracias por comunicarte con ${DATOS_NEGOCIO.nombre}.`,
];
function BIENVENIDA_NEUTRA_TEXTO(): string {
  return `Te damos la bienvenida a ${DATOS_NEGOCIO.nombre}.`;
}

/** AGN (punto 7): la bienvenida sin saber si escribe un hombre o una mujer. */
export const BIENVENIDA_NEUTRA = `Te damos la bienvenida a ${DATOS_NEGOCIO.nombre}.`;
/** La bienvenida según lo que se sabe de quien escribe: «Bienvenido», «Bienvenida» o la neutra. Pura. */
export function bienvenida(perfil: { hombre?: boolean; mujer?: boolean } = {}): string {
  if (perfil.hombre) return `Bienvenido a ${DATOS_NEGOCIO.nombre}.`;
  if (perfil.mujer) return `Bienvenida a ${DATOS_NEGOCIO.nombre}.`;
  return BIENVENIDA_NEUTRA_TEXTO();
}

/**
 * AGN (punto 8; conv 50: «Hola» y el botón «Hablar con un asesor» recibían el saludo completo con
 * el primer paso y, aparte, el traspaso): el saludo de UNA línea que va delante de un traspaso en el primer mensaje
 * («¡Hola, buenas noches!»), sin «¿cómo estás?» ni la bienvenida: la asesora que la recibe saluda de verdad.
 */
export function saludoDeUnaLinea(textoCliente: string, opciones: { nombre?: string | null; ahora?: Date } = {}): string {
  return apertura(textoCliente, opciones.ahora ?? relojNatural.ahora(), opciones.nombre ?? null);
}

/** Quien vuelve tras HORAS_PARA_VOLVER_A_SALUDAR (24 h) o más: la franja y «qué gusto saludarte de nuevo» (sin «bienvenida nuevamente»). */
export function saludoDeVuelta(textoCliente: string, opciones: { nombre?: string | null; ahora?: Date } = {}): string {
  const ahora = opciones.ahora ?? relojNatural.ahora();
  return `${apertura(textoCliente, ahora, opciones.nombre ?? null)} Qué gusto saludarte de nuevo.`;
}

/** A mitad de conversación, si el cliente saluda con su franja («Buenas noches»), se le devuelve («¡Buenas noches!»). */
export function saludoEspejo(textoCliente: string): string | null {
  const suyo = saludoDelCliente(textoCliente);
  return suyo === 'manana' || suyo === 'tarde' || suyo === 'noche' ? `¡${SALUDO_FRANJA[suyo]}!` : null;
}

// ─── El nombre del cliente ─────────────────────────────────────────────────────────────────────────────────

/** Lo que no es un nombre propio aunque lo parezca (perfiles de WhatsApp, relleno del CRM, palabras de la conversación). */
const NO_ES_NOMBRE = new Set(
  (
    'contacto cliente clienta cliente persona usuario usuaria lead prueba ejemplo test mama mami mamita papa papi madre ' +
    'senora senor senorita sra sr dra dr profesional profesional la el los las lo mi tu su sus dios amor bendecida bendecido familia ' +
    'ventas tienda spa belleza salon nails beauty negocio info admin whatsapp hola nueva nuevo yo una un uno de del ' +
    'muy hombre mujer menor mayor interesada interesado aqui desde para con que quien soy estoy tengo bien gracias si no ' +
    'negocio ejemplo asesora asesor equipo asesoria cita ' +
    // «Nada más», «Listo», «Ok», «Chao» o «la primera» tras pedirle el nombre no son un nombre.
    'nada mas todo eso esto listo ok okay vale chao adios bueno dale perfecto claro primera segunda otra ultima plan premium plan premium ' +
    // («La Mona» → «¡Buenas tardes, La!», «Enamorate», «Mamá»): apodos, palabras
    // genéricas y nombres de negocio de los perfiles de WhatsApp que nunca son un nombre. Los que también son nombres de
    // pila («Reina», «Linda», «Nina», «Mona») solo cuentan en el PERFIL (RELLENO_EN_PERFIL): si ella dice «me llamo Reina», vale.
    'princesa diosa gorda gordita negrita flaca nena muneca bebe baby enamorate cristo desconocido desconocida unknown ' +
    'sin nombre inmobiliaria lic oficial store shop boutique porque mucho muchisimo sobre nuevamente'
  ).split(' '),
);

function capital(palabra: string): string {
  return palabra.charAt(0).toUpperCase() + palabra.slice(1).toLowerCase();
}

/**
 * El nombre de pila que se puede usar para dirigirse al cliente, a partir del nombre del CRM (el del perfil de
 * WhatsApp en un lead, el registrado en un cliente). Solo si parece un nombre: 1 a 4 palabras de letras y la
 * primera de 3 a 12 letras que no sea relleno («Contacto de WhatsApp», «Mamá», «Persona Ejemplo»). Pura.
 */
export function nombreUsable(crudo: string | null | undefined): string | null {
  if (!crudo) return null;
  const limpio = crudo.replace(/[^\p{L}\s'-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!limpio) return null;
  const palabras = limpio.split(' ');
  if (palabras.length > 4 || !palabras.every((p) => /^\p{L}{2,}$/u.test(p))) return null;
  const primera = palabras[0]!;
  if (primera.length < 3 || primera.length > 12) return null;
  if (palabras.some((p) => NO_ES_NOMBRE.has(normalizar(p)))) return null;
  return capital(primera);
}

/**
 * («Usar el nombre de WhatsApp»): el nombre de pila del PERFIL de WhatsApp
 * para que el modelo salude por el nombre, solo si es claramente un nombre: de 1 a 3 palabras de solo letras (sin
 * emojis, números ni signos: «Enamorate De Ti !!!», «Yuli 🌹», «3009990123» no), ninguna palabra de relleno
 * («de», «te», «lo»…: «Luz Del Carmen» tampoco, por prudencia) y lo que ya exige `nombreUsable`. Lo que va entre
 * paréntesis, corchetes o llaves no es parte del nombre y no cuenta («Daniela Ruiz (QA final)» → «Daniela»). Pura.
 */
export function nombreDePerfilFiable(crudo: string | null | undefined): string | null {
  if (!crudo) return null;
  const t = crudo.replace(/\([^)]*\)?|\[[^\]]*\]?|\{[^}]*\}?/g, ' ').trim().replace(/\s+/g, ' ');
  if (!t) return null;
  if (!/^\p{L}[\p{L}' -]*$/u.test(t)) return null;
  const palabras = t.split(' ');
  if (palabras.length > 3 || palabras.some((p) => p.length < 2 || RELLENO_EN_PERFIL.has(normalizar(p)))) return null;
  return nombreUsable(t);
}
const RELLENO_EN_PERFIL = new Set(
  (
    'de del la el los las te ti lo mi tu su y e o con por para amor bella beauty spa ' +
    // apodos y palabras genéricas. Por prudencia, también los que a veces son nombres
    // de pila («Reina», «Linda», «Nina» de «Niña», «Mona», «Negra»): sin nombre fiable, el saludo va sin nombre.
    'princesa reina diosa gorda gordita negra negrita mona flaca nena nina chica muneca linda bebe baby enamorate ' +
    'desconocido desconocida unknown sin nombre inmobiliaria cristo dios lic ing hola mama mami moda studio estudio'
  ).split(' '),
);

/**
 * el nombre con que el modelo saluda (`[NOMBRE]`), o `null` para no saludar por el nombre.
 * `seudonimizar` pone en `[NOMBRE]` la primera palabra CRUDA del nombre del CRM o del perfil («La» de «La Mona»,
 * «Enamorate», «Mamá»), así que el saludo salía con ella. Ahora:
 *  · si el cliente dijo su nombre en ESTE mensaje (el suelto tras el primer paso, o «me llamo Ana»), ese (`actual` si
 *    no parece un nombre usable, como hasta hoy);
 *  · si no, el del perfil de WhatsApp o el del CRM solo si es claramente un nombre (`nombreDePerfilFiable`); si ninguno
 *    lo es, `null` (quien llama quita `[NOMBRE]` del mapa y `restaurar` lo quita con su coma). Pura.
 */
export function nombreParaSaludar(o: {
  texto: string;
  suelto: string | null;
  perfil?: string | null;
  crm?: string | null;
  actual?: string | null;
}): string | null {
  const dicho = o.suelto ?? nombreEnTexto(o.texto);
  if (dicho) return nombreUsable(dicho) ?? o.actual ?? null;
  return nombreDePerfilFiable(o.perfil) ?? nombreDePerfilFiable(o.crm);
}

/**
 * El nombre que el cliente acaba de decir en este mensaje («me llamo Ana», «mi nombre es Ana»), o `null`. Pura.
 * IA28 (informe del negocio: «Soy sorda» → «¡Mucho gusto, Sorda!»): ya no se toma lo que sigue a «soy»:
 * casi siempre es una condición o un rasgo («soy sorda», «soy nueva», «soy diabética»), no un nombre.
 */
/** un apodo o una palabra genérica que no es un nombre («gorda», «princesa», «mami»). Pura. */
export function esApodo(palabra: string): boolean {
  const n = normalizar(palabra);
  return RELLENO_EN_PERFIL.has(n) || NO_ES_NOMBRE.has(n);
}

export function nombreEnTexto(texto: string): string | null {
  const m = /(?:^|[^\p{L}])(?:me (?:ll|y|i|j)amo|mellamo|mi nombre es|te habla|le habla|les habla|te escribe|les escribe)\s+(\p{L}{3,12})(?![\p{L}])/iu.exec(texto);
  // (sandbox: «me llamo gorda» → «Gracias, Gorda»): un apodo o un insulto no es un nombre.
  if (!m?.[1] || NO_ES_NOMBRE.has(normalizar(m[1])) || RELLENO_EN_PERFIL.has(normalizar(m[1]))) return null;
  return capital(m[1]);
}

/** Palabras de la consulta que no son un nombre aunque lleguen solas al principio («Líneas, en la frente»). */
const VOCABULARIO_CONSULTA = new Set(
  (
    'lineas linea cicatrices cicatriz frente ' +
    'cuello cara rostro piel grasa ' +
    'parpados surcos plan premium plan base plan mensual limpieza servicio mensual plan trimestral plan avanzado ' +
    'plan total alfavit betacal gammaplus plan especial hilos plan de cuidado asesoria cita informacion info precio precios costo ' +
    'ok okay listo dale bueno perfecto vale claro gracias hola buenas buenos tardes noches dias quiero quisiera necesito ' +
    'tercio superior inferior medio zona ambas ambos todo todos mejorar ' +
    'valor ubicacion direccion horario odontologia brazos piernas barriga senos busto espalda cuerpo ojos boca dientes cabello pelo manos axilas nalgas cintura muslos'
  ).split(' '),
);

/**
 * El nombre suelto con que empieza la respuesta al primer paso («Laura», «laura gómez, quiero info del plan premium»): 1 a 3
 * palabras de letras hasta una coma, un punto, un salto de línea o el final, ninguna de la consulta ni de relleno.
 * Solo se usa justo después de preguntarle el nombre. Pura.
 */
export function nombreSuelto(texto: string): string | null {
  const m = /^[^\p{L}]*(\p{L}{2,15}(?:[ \t]+\p{L}{2,15}){0,2})[ \t]*(?:[,.;:!\n]|$)/u.exec(texto.trim());
  if (!m?.[1]) return null;
  const palabras = m[1].split(/[ \t]+/);
  if (palabras.some((p) => NO_ES_NOMBRE.has(normalizar(p)) || VOCABULARIO_CONSULTA.has(normalizar(p)))) return null;
  return m[1];
}

/** ¿Es el mensaje solo un nombre suelto (la respuesta al primer paso sin nada más)? Pura. */
export function soloUnNombre(texto: string): boolean {
  const nombre = nombreSuelto(texto);
  return nombre !== null && texto.replace(nombre, '').replace(/[^\p{L}\p{N}]+/gu, '') === '';
}

/** ¿Es este texto del agente el primer paso (le preguntó su nombre y qué quiere mejorar)? */
export function esPrimerPaso(textoAgente: string): boolean {
  const n = normalizar(textoAgente);
  // AGN (punto 5): también la pregunta por el nombre tras informar del servicio («¿Me cuentas tu nombre?»).
  return /\bque te gustaria mejorar\b|\bme cuentas tu nombre\b/.test(n);
}

// ─── Lo que se reconoce en una frase del agente ──────────────────────────────────────────────────────────────

/**
 * Una oferta de agendar (genérica o concreta): una pregunta que la ofrece, o «te dejo la invitación abierta». Una
 * afirmación («¡Con gusto te ayudo a agendar tu asesoría!», cuando ella lo pidió) no es una oferta.
 */
const OFERTA =
  /\b(?:quieres|te gustaria|deseas|quisieras) (?:que te (?:ayude|ayudemos) a |que miremos un espacio para |)agendar|\bte (?:ayude|ayudo|ayudamos) a agendar|\bayudarte a agendar|\bagendemos\b|\bagendarla\b|\bque dia (?:de esta semana |de la proxima semana )?te (?:quedaria|queda) (?:bien|mejor) para (?:la|tu) asesoria|\bmiremos un espacio\b|\bquieres (?:separar|reservar|apartar)\b/;
const INVITACION_ABIERTA = /\b(?:invitacion|puerta) (?:totalmente )?abierta\b/;
export function esOfertaDeAgenda(frase: string): boolean {
  const n = normalizar(frase);
  return (frase.includes('?') && OFERTA.test(n)) || INVITACION_ABIERTA.test(n);
}
/** Pregunta por el nombre o por lo que quiere mejorar (se hace una vez). */
const PIDE_NOMBRE = /\b(?:tu|su) nombre\b|\bcon quien tengo el gusto\b|\bcomo te llamas\b/;
/** Ofrece pasarla con una asesora (la respuesta de identidad): un «sí» después la pasa. */
// también la oferta sin anunciar el traspaso («Si prefieres hablar con una persona del equipo, dímelo»).
const OFRECE_ASESORA = /\bsi (?:prefieres|quieres),? (?:te comunico con una asesora|paso la conversacion a una asesora|hablar con una persona del equipo)\b/;
const EMOJIS = /[🌸✨💖💗💕🤗😊☺️🥰💫🌷]/gu;

/** Variantes de lo que se dice cuando ya no hay nada nuevo (a un acuse), en orden. */
export const CIERRES_CORTOS = [
  '¡Con gusto! 🌸',
  'Aquí estamos para lo que necesites 🌸',
  '¡Perfecto! Cualquier duda, me escribes.',
  'Quedamos atentas a lo que necesites 🌸',
] as const;
/** Ofertas para cuando la genérica ya se dijo (empujan con un día, como las asesoras). */
export const OFERTAS = [
  '¿Quieres que te ayude a agendar tu asesoría?',
  '¿Qué día de esta semana te quedaría bien para la asesoría?',
  '¿Te gustaría que miremos un espacio para tu asesoría?',
] as const;
/** La referencia corta al valor de la asesoría, cuando ya se dijo y lo vuelve a preguntar. */
export function referenciasDePrecio(costoAsesoriaCop: number): string[] {
  const v = pesos(costoAsesoriaCop);
  return [`Como te conté, la asesoría es de ${v}.`, `La asesoría, como te comenté, cuesta ${v}.`];
}

/** Lo que ya se sabe en la conversación: no se pregunta otra vez. */
export interface Conocidos {
  servicio?: boolean;
  dia?: boolean;
  hora?: boolean;
  nombre?: boolean;
  personas?: boolean;
}

const PREGUNTA_SERVICIO = /\b(?:que|cual|en que) (?:servicio|tratamiento)\b|\bque servicio te interesa\b|\bque (?:viste|aparecia) en el anuncio\b|\bcual te interesa\b/;
const PREGUNTA_DIA = /\bque dia\b|\bque fecha\b/;
const PREGUNTA_HORA = /\ba que hora\b|\bque (?:franja|horario)\b|\bmanana o (?:en la )?tarde\b/;
const PREGUNTA_PERSONAS = /\bcuantas personas\b|\bpara cuantas\b/;

/** ¿Pregunta esta frase SOLO por datos que ya se tienen? */
function preguntaYaRespondida(frase: string, c: Conocidos, nombrePedido: boolean): boolean {
  if (!frase.includes('?')) return false;
  const n = normalizar(frase);
  const pide: boolean[] = [];
  if (PREGUNTA_SERVICIO.test(n)) pide.push(Boolean(c.servicio));
  if (PREGUNTA_DIA.test(n) && !esOfertaDeAgenda(frase)) pide.push(Boolean(c.dia));
  if (PREGUNTA_HORA.test(n)) pide.push(Boolean(c.hora));
  if (PIDE_NOMBRE.test(n)) pide.push(Boolean(c.nombre) || nombrePedido);
  if (PREGUNTA_PERSONAS.test(n)) pide.push(Boolean(c.personas));
  return pide.length > 0 && pide.every(Boolean);
}

/** Una frase que solo es una interjección («¡Con gusto!», «Gracias 🌸»): no es contenido. */
function soloInterjeccion(frase: string): boolean {
  const n = normalizar(frase).replace(/[^a-zñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return !n || /^(?:con (?:mucho |muchisimo )?gusto|claro(?: que si)?|perfecto|listo|gracias|muchas gracias|entiendo|que bueno|genial|vale|super|de una|hola)$/.test(n);
}

/** Frases de un cuerpo de mensaje (párrafos, líneas y frases), sin vacías. */
export function frasesDelCuerpo(cuerpo: string): string[] {
  return cuerpo
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((l) => (/^(?:[-•*·]|\d{1,2}[.)])\s+/.test(l) ? [l] : frasesDe(l)))
    .map((f) => f.trim())
    .filter(Boolean);
}

/** Largo de un texto como lo cuenta JavaScript (un emoji cuenta 2): el más estricto de los dos conteos. */
export function largo(texto: string): number {
  return texto.length;
}

export interface EntradaNatural {
  /** El cuerpo del mensaje, sin el saludo ni el aviso de datos. */
  cuerpo: string;
  /**
   * ([COR p.2-3] RQ-05 y ): la respuesta contesta el precio o explica un servicio: la
   * oferta de agendar no se quita (ni por la cadencia de 1 de cada 4 ni por el largo). Sigue sin ofrecerse con la agenda
   * en curso, tras un «no» o en un traspaso (`sinOferta`).
   */
  ofertaFija?: boolean;
  /** (C-17): con el precio, además la oferta no se quita por el largo (prueba 12: «mantiene CTA comercial»). */
  ofertaProtegida?: boolean;
  /** La memoria de los turnos anteriores (o `null`: nada dicho todavía). */
  memoria: MemoriaConversacion | null;
  /** Lo que escribió el cliente en este turno (solo se mira aquí; no se guarda). */
  textoCliente: string;
  /** Lo que va delante: el saludo del primer mensaje, el de quien vuelve o el espejo de su saludo. */
  encabezado: string | null;
  /** Primer mensaje: la línea de aviso de datos al final (una vez por conversación). */
  conAviso: boolean;
  costoAsesoriaCop: number;
  /** Su nombre de pila, si se tiene (del CRM o de este mensaje). */
  nombre?: string | null;
  /** Lo acaba de decir en este mensaje: se usa ya («¡Mucho gusto, Ana!»). */
  nombreRecienDado?: boolean;
  /** No se ofrece agendar: agenda en curso, «sí», día u hora dados, un «no», una despedida o un traspaso. */
  sinOferta: boolean;
  conocidos?: Conocidos;
  /** Pide la información de un servicio: el mensaje puede llegar a LIMITE_INFORMACION. */
  pideInformacion?: boolean;
  /** Vuelve a preguntar el precio: si ya se dijo, la referencia corta (en vez de quitarlo). */
  pidePrecio?: boolean;
  /** Pide algo (pregunta o petición): si no queda nada nuevo que decirle, se pasa a una persona. */
  pide?: boolean;
  /** Texto de seguridad, de datos personales, de identidad, de la agenda o de traspaso: no se cambia (la memoria, sí). */
  exento?: boolean;
  /** Frases que contestan algo que preguntó (la dirección, el horario): no se recortan por el largo. */
  protegidas?: readonly string[];
  /**
   * Frases del cuerpo que contestan lo que pregunta en este turno (la dirección, el horario), aunque ya vinieran en el
   * cuerpo (no añadidas): si ya se dijeron, se dicen otra vez cuando el mensaje trae algo nuevo (H4 de A-NAT, ampliado
   * en la «¿por qué lado queda?» no se contesta solo con el horario). Solas no cuentan como algo nuevo.
   */
  respuestas?: readonly string[];
}

export interface SalidaNatural {
  /** El mensaje final, o `null` si no hay nada que decir (un acuse cuando ya se dijo todo). */
  texto: string | null;
  memoria: MemoriaConversacion;
  /** No quedó nada nuevo que decirle a una petición: quien llama la pasa a una persona. */
  repiteSinAvanzar: boolean;
  /**
   * AGN (punto 3: en la conv 70 el modelo devolvió solo una herramienta y un texto sin contenido, y
   * el turno pasó a una persona como «repite sin avanzar»): no quedó nada que decir y NO fue porque se repitiera algo ya
   * dicho, sino porque el texto no traía contenido (o lo que traía no se podía decir). Con `repiteSinAvanzar` igual que
   * antes (el motor sigue igual); lo redactado por el modelo, en cambio, vuelve a la respuesta del motor (decidir.ts).
   */
  sinContenido?: boolean;
  /** Qué se cambió (para la traza: `nat:…`). */
  cambios: string[];
  /** Solo el cuerpo final (sin el saludo ni el aviso), para la nota de voz de lo redactado. */
  cuerpo?: string;
}

/**
 * El cuerpo final sin el nombre del cliente («Claro, Laura.» → «Claro.», «¡Mucho gusto, Laura!» → «¡Mucho gusto!»):
 * la nota de voz nunca lleva su nombre (voz.ts también quita los nombres conocidos). Pura.
 */
export function sinNombres(texto: string, nombres: readonly (string | null | undefined)[]): string {
  let t = texto;
  for (const n of nombres) {
    if (!n || n.trim().length < 2) continue;
    const e = n.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t
      .replace(new RegExp(String.raw`,\s*${e}(?![\p{L}])`, 'gu'), '')
      .replace(new RegExp(String.raw`(^|[\s¡¿])${e},\s*(\p{L})`, 'gu'), (_m, antes: string, letra: string) => `${antes}${letra.toUpperCase()}`)
      .replace(new RegExp(String.raw`(?<![\p{L}])${e}(?![\p{L}])`, 'gu'), '');
  }
  return t.replace(/[ \t]{2,}/g, ' ').replace(/\s+([,.!?])/g, '$1').trim();
}

/*
 * Los largos y la cadencia de la oferta se editan en «Comportamiento › Naturalidad» del CRM (`nucleo/textos-agente.ts`);
 * estos son los de siempre.
 */
export const LIMITE_PRIMER_MENSAJE = IA_POR_DEFECTO.comportamiento.largoPrimerMensaje;
export const LIMITE_MENSAJE = IA_POR_DEFECTO.comportamiento.largoMensaje;
export const LIMITE_INFORMACION = IA_POR_DEFECTO.comportamiento.largoInformacion;

/** El límite de largo del mensaje vigente. */
export function limiteDeLargo(primerMensaje: boolean, pideInformacion: boolean): number {
  const n = textosDelAgente().naturalidad;
  return primerMensaje ? n.largoPrimerMensaje : pideInformacion ? n.largoInformacion : n.largoMensaje;
}

/**
 * El mensaje entero (encabezado, cuerpo y aviso), con el formato de WhatsApp. Las frases que venían en el mismo párrafo
 * (`parrafoDe`) siguen juntas; las nuevas van en su propio párrafo.
 */
function componer(encabezado: string | null, frases: readonly string[], conAviso: boolean, parrafoDe: ReadonlyMap<string, number> = new Map()): string {
  const bloques: string[] = [];
  let actual: string[] = [];
  let anterior: number | null = null;
  let nuevo = -1;
  for (const f of frases) {
    const p = parrafoDe.get(f) ?? nuevo--;
    if (actual.length && p !== anterior) {
      bloques.push(actual.join(' '));
      actual = [];
    }
    actual.push(f);
    anterior = p;
  }
  if (actual.length) bloques.push(actual.join(' '));
  return formatearMensaje([encabezado, ...bloques, conAviso ? avisoDatos() : null].filter((x): x is string => Boolean(x && x.trim())).join('\n\n'));
}

/** En qué párrafo del cuerpo va cada frase. */
function parrafosDe(cuerpo: string): Map<string, number> {
  const mapa = new Map<string, number>();
  cuerpo
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .forEach((parrafo, i) => {
      for (const f of frasesDelCuerpo(parrafo)) if (!mapa.has(f)) mapa.set(f, i);
    });
  return mapa;
}

/** La primera variante que no se ha dicho (por su huella), o `null`. */
function noDicha(variantes: readonly string[], dichas: ReadonlySet<string>): string | null {
  return variantes.find((v) => !dichas.has(huella(v))) ?? null;
}

/** (C-17): el largo hasta el que la oferta protegida (tras el precio) no se quita: el de una explicación. */
export const LARGO_CON_OFERTA_PROTEGIDA = IA_POR_DEFECTO.comportamiento.largoInformacion;

/**
 * (1: «ningún mensaje genérico repetido», «mil veces» en palabras del equipo): cuando
 * lo que el agente podía decir ya se dijo, no se repite el genérico ni se pasa a una persona por eso (el traspaso por
 * repetir queda solo para el precio insistente): se responde con la regla 5 de (el profesional o el
 * equipo lo confirma), cada vez con otras palabras, y queda una marca `duda_sin_respuesta` para el equipo.
 */
export const RESPUESTAS_REGLA5 = [
  'Ese detalle te lo explica el profesional en tu asesoría, según tu caso 🌸',
  'Sobre eso, lo mejor es que lo revise el profesional contigo en la asesoría, porque depende de tu caso.',
  'Esa pregunta te la resuelve el equipo al agendar tu asesoría 🌸',
] as const;
/** La variante de la regla 5 que aún no se dijo en la conversación, o `null` si ya se dijeron todas. Pura. */
export function respuestaRegla5(memoria: MemoriaConversacion | null): string | null {
  return noDicha(RESPUESTAS_REGLA5, new Set(memoria?.h ?? []));
}
/** El flag del turno que respondió con la regla 5 (para medir y para la nota). */
export const FLAG_REGLA5 = 'regla5_d129';

/*
 * AGN (punto 1a; conv 1550: pidió la dirección otra vez y pasó a una persona por «repite sin
 * avanzar»): un DATO FIJO del negocio que el cliente vuelve a pedir (la dirección, «por qué lado queda», el horario o
 * los medios de pago) se le vuelve a dar en corto, como hace la asesora: «Claro 🌸 Estamos en …». Cada vez con otra
 * entrada (nunca el mismo mensaje dos veces); agotadas, el traspaso de siempre. Lo que no avanza (el precio de un
 * servicio, una objeción, algo que el agente no sabe) sigue pasando a una persona.
 */
export const ENTRADAS_DATO_FIJO = ['Claro 🌸', 'Con gusto 🌸', 'Te lo repito 🌸'] as const;
/** El número de la dirección publicada («125»): una frase que lo lleva da la dirección.: en caliente. */
const numeroDireccionNegocio = (): string => /\d+/.exec(DATOS_NEGOCIO.direccion)?.[0] ?? DATOS_NEGOCIO.direccion;
/** La frase de los medios de pago en el negocio (reglas.ts, TEXTO_MEDIOS_EN_NEGOCIO; cerebro H-010, VIGENTE). */
const FRASE_MEDIOS_DE_PAGO = /\bpuedes pagar con tarjeta debito o credito\b/;
/** ¿Es esta frase un dato fijo del negocio (dirección, horario o medios de pago)? Pura. */
export function esDatoFijo(frase: string): boolean {
  const n = normalizar(frase);
  return new RegExp(String.raw`\b${numeroDireccionNegocio()}\b`).test(n) || n.includes('lunes a viernes') || FRASE_MEDIOS_DE_PAGO.test(n);
}

/*
 * AGN (punto 2; conv 3100: «En ella el profesional analiza tu caso…» sin la frase de la
 * asesoría que la introducía): una frase que retoma a la anterior («En ella», «Ahí», «Allí», «Eso», «Esta es…») no
 * se queda sola si el repaso quitó la frase que la introducía.
 */
// Solo los pronombres (sin un sustantivo que diga de qué habla): «Para este servicio…» se entiende sola.
const REFERENTE =
  /^\W*(?:(?:en|de|con|para|por|desde|sobre|a)\s+(?:ella|ellas|él|ellos|esto|eso|ello)(?![\p{L}])|(?:ahí|ahi|allí|alli|allá|alla)(?![\p{L}])|(?:eso|esto|ello)(?![\p{L}])|(?:esta|este|esa|ese|estas|estos|esas|esos)\s+(?:es|son|se|lo|la|los|las|le|les|te|incluye|incluyen|tiene|tienen|dura|duran|cuesta|vale|depende|sirve|ayuda|permite|consiste|requiere|ya|también|tambien)(?![\p{L}]))/iu;
/** ¿Retoma esta frase algo dicho justo antes? Pura. */
export function retomaLaAnterior(frase: string): boolean {
  return REFERENTE.test(frase);
}

/** El nombre en la primera frase: «¡Con gusto, Ana!» o «Ana, el valor…». `null` si no cabe de forma natural. */
function conNombre(frase: string, nombre: string): string | null {
  const exclamacion = /^¡([^!¡?¿]{2,30})!/u.exec(frase);
  if (exclamacion) return `¡${exclamacion[1]!.replace(/[\s🌸✨]+$/u, '')}, ${nombre}!${frase.slice(exclamacion[0].length)}`;
  const primera = /^(\p{L}+)/u.exec(frase)?.[1] ?? '';
  if (/^(?:el|la|los|las|para|en|estamos|te|eso|esa|ese|si|no|con|como|claro|perfecto|entiendo|gracias|cuentame|por|lo|tu|tus|ya|aqui|de|del|cada)$/.test(normalizar(primera))) {
    return `${nombre}, ${frase.charAt(0).toLowerCase()}${frase.slice(1)}`;
  }
  return null;
}

/**
 * El repaso de un mensaje del agente (ver arriba). Devuelve el mensaje final, la memoria nueva y si no quedó nada
 * nuevo que decir a una petición. Puro.
 */
export function naturalizar(e: EntradaNatural): SalidaNatural {
  const antes = e.memoria ?? memoriaVacia();
  const numero = antes.m + 1;
  const dichas = new Set(antes.h);
  const cambios: string[] = [];
  const limite = limiteDeLargo(e.conAviso && !(e.protegidas ?? []).length, Boolean(e.pideInformacion) || Boolean((e.protegidas ?? []).length));
  const monto = pesos(e.costoAsesoriaCop);
  const conMonto = (f: string) => e.costoAsesoriaCop > 0 && (f.includes(monto) || /\b300(?:\.000| mil)\b/.test(f));
  let frases = frasesDelCuerpo(e.cuerpo);
  const parrafoDe = parrafosDe(e.cuerpo);
  // H8 de A-NAT: la huella de una frase que lleva su nombre se toma sin él (con el nombre, un diccionario de nombres
  // la revierte). La misma normalización para guardar y para reconocer lo ya dicho.
  const huellaSinNombre = (f: string) => huella(sinNombres(f, [e.nombre]));

  const memoriaCon = (finales: readonly string[], extra: Partial<MemoriaConversacion> = {}): MemoriaConversacion => {
    const nuevas = finales.map(huellaSinNombre).filter((h) => !dichas.has(h));
    const n = finales.map(normalizar);
    return {
      ...antes,
      m: numero,
      h: [...antes.h, ...new Set(nuevas)].slice(-HUELLAS_MAX),
      p: antes.p || finales.some(conMonto),
      o: finales.some(esOfertaDeAgenda) ? numero : antes.o,
      q: antes.q || n.some((x) => PIDE_NOMBRE.test(x)),
      u: n.some((x) => OFRECE_ASESORA.test(x)),
      ...extra,
    };
  };

  if (e.exento) {
    // El texto tal cual (con sus párrafos): solo el saludo delante y el aviso detrás.
    const texto = formatearMensaje([e.encabezado, e.cuerpo, e.conAviso ? avisoDatos() : null].filter((x): x is string => Boolean(x && x.trim())).join('\n\n'));
    return { texto, memoria: memoriaCon(frases), repiteSinAvanzar: false, cambios };
  }

  // AGN (punto 3): ¿traía el texto algo que decir? (Sin contenido no es «repite sin avanzar».)
  const originales = frases;
  const traiaContenido = originales.some((f) => !soloInterjeccion(f));
  // AGN (punto 2): lo que una frase de referencia necesita delante, y lo que la sustituyó (la referencia corta
  // al valor de la asesoría retoma lo mismo que la frase del valor).
  const sustituidas = new Map<string, string>();

  // 1. Lo que ya dijo en la conversación (y lo repetido dentro del mismo mensaje) no se repite. Lo que contesta una
  //    pregunta de este turno (protegidas y respuestas) se dice otra vez, pero solo no cuenta como algo nuevo (paso 6).
  const vistas = new Set<string>();
  const repetidasQueContestan = new Set<string>();
  const ofertaOriginal = frases.some(esOfertaDeAgenda);
  const precioOriginal = frases.some(conMonto);
  frases = frases.filter((f) => {
    const h = huellaSinNombre(f);
    const enEsteMensaje = vistas.has(h);
    const repetida = dichas.has(h) || enEsteMensaje;
    vistas.add(h);
    if (repetida && !soloInterjeccion(f)) cambios.push('repetida');
    const contesta = !enEsteMensaje && (e.respuestas ?? []).includes(f);
    if (repetida && (contesta || (e.protegidas ?? []).includes(f))) repetidasQueContestan.add(f);
    return !repetida || soloInterjeccion(f) || (e.protegidas ?? []).includes(f) || contesta;
  });

  // 2. El valor de la asesoría, una vez por conversación; después, la referencia corta solo si lo vuelve a preguntar.
  const conPrecio = frases.filter(conMonto);
  if (antes.p && e.pidePrecio && precioOriginal && !conPrecio.length) {
    // La frase del precio se quitó por repetida, pero lo vuelve a preguntar: la referencia corta (antes de la pregunta).
    const referencia = noDicha(referenciasDePrecio(e.costoAsesoriaCop), dichas);
    if (referencia) {
      // AGN (punto 2): si lo que seguía al valor lo retoma («En ella…»), la referencia va donde iba el valor.
      const iPrecio = originales.findIndex(conMonto);
      const siguiente = originales[iPrecio + 1];
      const iRetoma = siguiente !== undefined && retomaLaAnterior(siguiente) ? frases.indexOf(siguiente) : -1;
      const i = iRetoma >= 0 ? iRetoma : frases.findIndex((f) => f.includes('?'));
      if (iRetoma >= 0 && parrafoDe.has(originales[iPrecio]!)) parrafoDe.set(referencia, parrafoDe.get(originales[iPrecio]!)!);
      frases = i < 0 ? [...frases, referencia] : [...frases.slice(0, i), referencia, ...frases.slice(i)];
      cambios.push('precio_ya_dicho');
      for (const f of originales) if (conMonto(f)) sustituidas.set(f, referencia);
    }
  } else if (conPrecio.length) {
    if (antes.p) {
      const referencia = e.pidePrecio ? noDicha(referenciasDePrecio(e.costoAsesoriaCop), dichas) : null;
      let puesta = false;
      frases = frases.flatMap((f) => {
        if (!conMonto(f)) return [f];
        if (referencia && !puesta) {
          puesta = true;
          sustituidas.set(f, referencia);
          return [referencia];
        }
        return [];
      });
      cambios.push('precio_ya_dicho');
    } else if (conPrecio.length > 1) {
      let primero = true;
      frases = frases.filter((f) => !conMonto(f) || (primero ? !(primero = false) : false));
    }
  }

  // 3. La oferta de agendar: como mucho una, y solo si toca (≤1 de cada N mensajes, sin agenda en curso ni un «no»).
  const permitida = !e.sinOferta && !antes.n && (e.ofertaFija === true || antes.o < 0 || numero - antes.o >= textosDelAgente().naturalidad.ofertaCadaMensajes);
  // (Varias frases de oferta en el mismo mensaje cuentan como un mensaje con oferta; la de una pregunta, además, entra
  // en «como mucho una pregunta», abajo.)
  const ofertas = frases.filter(esOfertaDeAgenda);
  if (ofertas.length && !permitida) {
    frases = frases.filter((f) => !esOfertaDeAgenda(f));
    cambios.push('oferta_quitada');
  }
  // La oferta que traía el texto ya se había dicho tal cual: si toca ofrecer, otra forma (empujar con un día).
  if (permitida && ofertaOriginal && !frases.some(esOfertaDeAgenda) && !frases.some((f) => f.includes('?'))) {
    const otra = noDicha(OFERTAS, dichas);
    if (otra) {
      frases.push(otra);
      cambios.push('oferta_variada');
    }
  }

  // 4. Ninguna pregunta por lo que ya dijo (o ya se le preguntó: el nombre, una vez).
  const sinYaRespondidas = frases.filter((f) => !preguntaYaRespondida(f, e.conocidos ?? {}, antes.q));
  if (sinYaRespondidas.length !== frases.length) cambios.push('pregunta_ya_respondida');
  frases = sinYaRespondidas;

  // 5. Como mucho una pregunta: la última que no sea la oferta; si solo hay ofertas, la oferta.
  const preguntas = frases.filter((f) => f.includes('?'));
  if (preguntas.length > 1) {
    const queda = [...preguntas].reverse().find((f) => !esOfertaDeAgenda(f)) ?? preguntas.at(-1);
    frases = frases.filter((f) => !f.includes('?') || f === queda);
    cambios.push('una_pregunta');
  }

  // AGN (punto 2): sin la frase que la introducía, la que la retoma («En ella…», «Ahí…») tampoco.
  const conReferente = (lista: readonly string[]): string[] => {
    const quedan: string[] = [];
    for (const f of lista) {
      const i = originales.indexOf(f);
      if (i > 0 && retomaLaAnterior(f)) {
        const antecedente = originales[i - 1]!;
        const sustituta = sustituidas.get(antecedente);
        if (!quedan.includes(antecedente) && !(sustituta !== undefined && quedan.includes(sustituta))) {
          cambios.push('sin_referente');
          continue;
        }
      }
      quedan.push(f);
    }
    return quedan;
  };
  frases = conReferente(frases);

  // 6. ¿Queda algo nuevo que decir? (Lo que contesta una pregunta y ya se dijo no cuenta como nuevo.)
  let reDado: string | null = null;
  let sinContenidoFinal = false;
  if (!frases.some((f) => !soloInterjeccion(f) && !repetidasQueContestan.has(f))) {
    // AGN (punto 1a): un dato fijo que vuelve a pedir se le vuelve a dar en corto, con otra entrada cada vez.
    const fijos = frases.filter((f) => repetidasQueContestan.has(f) && esDatoFijo(f));
    const variante = e.pide && fijos.length ? ENTRADAS_DATO_FIJO.map((entrada) => `${entrada} ${fijos.join(' ')}`).find((v) => !dichas.has(huella(v))) : undefined;
    if (variante) {
      frases = [variante];
      reDado = variante;
      cambios.push('dato_fijo_otra_vez');
    } else if (e.pide) {
      // AGN (punto 3): si nada se quitó por ya dicho, no es «repite sin avanzar» sino que el texto no traía
      // contenido (o no se podía decir): `sinContenido`, para que quien llama no lo pase a una persona con un motivo falso.
      const repitio = cambios.includes('repetida') || cambios.includes('precio_ya_dicho') || repetidasQueContestan.size > 0;
      const sinContenido = !traiaContenido || !repitio;
      return { texto: null, memoria: memoriaCon([]), repiteSinAvanzar: true, ...(sinContenido ? { sinContenido } : {}), cambios: [...cambios, sinContenido ? 'sin_contenido' : 'repite_sin_avanzar'] };
    } else {
      // AGN (punto 3): a un acuse, el cierre corto de siempre; si el texto no traía nada, quien redactó con el
      // modelo vuelve a la respuesta del motor (`sinContenido`).
      sinContenidoFinal = !traiaContenido;
      const cierre = noDicha(CIERRES_CORTOS, dichas);
      if (!cierre) return { texto: null, memoria: { ...antes }, repiteSinAvanzar: false, ...(sinContenidoFinal ? { sinContenido: true } : {}), cambios: [...cambios, 'nada_que_decir'] };
      frases = [cierre];
      cambios.push('cierre_corto');
    }
  }

  // 7. Su nombre: cuando lo acaba de decir, o si no se ha usado en los 2 mensajes anteriores.
  let k = antes.k;
  const nombre = e.nombre ?? null;
  const yaLoLleva = nombre ? frases.some((f) => f.includes(nombre)) || Boolean(e.encabezado?.includes(nombre)) : false;
  if (nombre && !yaLoLleva && (e.nombreRecienDado || antes.k < 0 || numero - antes.k >= 3)) {
    const primera = e.nombreRecienDado ? `¡Mucho gusto, ${nombre}!` : conNombre(frases[0] ?? '', nombre);
    // La frase con el nombre va en el párrafo de la primera (no en uno aparte).
    if (primera && frases[0] !== undefined && parrafoDe.has(frases[0])) parrafoDe.set(primera, parrafoDe.get(frases[0])!);
    if (primera && e.nombreRecienDado) frases = [primera, ...frases.filter((f) => !/^\W*(?:mucho gusto|un gusto|encantad[ao])\b/.test(normalizar(f)))];
    else if (primera) frases = [primera, ...frases.slice(1)];
    if (primera) {
      k = numero;
      cambios.push('nombre');
    }
  } else if (yaLoLleva) k = numero;

  // 8. Un solo emoji en todo el mensaje (si el saludo ya lleva la flor, el cuerpo va sin emojis).
  const enEncabezado = Boolean(e.encabezado && new RegExp(EMOJIS.source, 'u').test(e.encabezado));
  let emojiPuesto = enEncabezado;
  frases = frases
    .map((f) => {
      const sin = f.replace(EMOJIS, (emoji) => {
        if (emojiPuesto) return '';
        emojiPuesto = true;
        return emoji;
      });
      if (sin === f) return f;
      // El emoji cerraba la frase («Entiendo 🌸»): sin él, un punto.
      const limpia = sin.replace(/\s{2,}/g, ' ').replace(/\s+([.,!?])/g, '$1').trim();
      const final = limpia && !/[.!?…:;]$/u.test(limpia) ? `${limpia}.` : limpia;
      if (parrafoDe.has(f)) parrafoDe.set(final, parrafoDe.get(f)!);
      return final;
    })
    .filter((f) => f && !/^[\s.,!¡?¿]*$/.test(f));

  // 9. El largo: se quitan frases sin tocar la primera ni la pregunta final, primero las que amplían (no las del valor
  //    de la asesoría ni las que la explican), de la última hacia atrás. Con dos frases, sale la pregunta: la
  //    respuesta pesa más.
  let texto = componer(e.encabezado, frases, e.conAviso, parrafoDe);
  const protegidas = new Set([...(e.protegidas ?? []), ...(e.respuestas ?? [])]);
  const clave = (f: string) => conMonto(f) || /\basesoria\b/.test(normalizar(f)) || protegidas.has(f) || (e.ofertaProtegida === true && esOfertaDeAgenda(f));
  while (largo(texto) > limite && frases.length > 1) {
    const ultimaEsPregunta = frases.at(-1)!.includes('?');
    // (C-17): con el precio, si solo queda quitar la oferta, se deja el mensaje más largo (prueba 12 de la revisión), hasta
    // el tope de una explicación (LARGO_CON_OFERTA_PROTEGIDA): más allá, la oferta sale como siempre.
    if (e.ofertaProtegida === true && largo(texto) <= textosDelAgente().naturalidad.largoInformacion && ultimaEsPregunta && esOfertaDeAgenda(frases.at(-1)!) && !frases.slice(1, -1).some((f) => !clave(f))) break;
    const medio = frases.map((f, i) => ({ f, i })).filter(({ i }) => i > 0 && !(ultimaEsPregunta && i === frases.length - 1));
    // (M-13 y M-14: el horario y el valor de la asesoría son más largos): si todo lo de en medio
    // contesta lo que preguntó y la primera no, sale la primera antes que una respuesta («hola, horario?» se quedaba sin
    // el horario y con la dirección que no pidió).
    const fuerte = (f: string) => conMonto(f) || protegidas.has(f);
    const primeraSinClave = !ultimaEsPregunta && frases.length > 1 && !fuerte(frases[0]!) && medio.length > 0 && medio.every(({ f }) => fuerte(f)) ? { f: frases[0]!, i: 0 } : undefined;
    const elegida = [...medio].reverse().find(({ f }) => !clave(f)) ?? primeraSinClave ?? (ultimaEsPregunta ? undefined : medio.at(-1));
    const quitar = elegida ? elegida.i : frases.length - 1;
    // AGN (punto 2): si la que sigue retoma a la que sale («En ella…»), sale con ella.
    const tambien = frases[quitar + 1] !== undefined && retomaLaAnterior(frases[quitar + 1]!) && !(ultimaEsPregunta && quitar + 1 === frases.length - 1) ? quitar + 1 : -1;
    frases = frases.filter((_, i) => i !== quitar && i !== tambien);
    cambios.push('largo');
    texto = componer(e.encabezado, frases, e.conAviso, parrafoDe);
  }
  if (largo(texto) > limite && frases.length === 1) {
    // Una sola frase que no cabe: se corta en la última coma o punto y coma que quepa.
    const libre = limite - (largo(texto) - largo(frases[0]!)) - 1;
    const corte = frases[0]!.slice(0, Math.max(0, libre));
    const hasta = Math.max(corte.lastIndexOf(', '), corte.lastIndexOf('; '));
    if (hasta > 20) {
      frases = [`${corte.slice(0, hasta)}.`];
      texto = componer(e.encabezado, frases, e.conAviso, parrafoDe);
      cambios.push('largo');
    }
  }

  // AGN (punto 1a): el dato fijo dicho otra vez queda en la memoria tal cual (la próxima vez, otra entrada).
  return { texto, memoria: memoriaCon(reDado ? [...frases, reDado] : frases, { k }), repiteSinAvanzar: false, ...(sinContenidoFinal ? { sinContenido: true } : {}), cambios: [...new Set(cambios)], cuerpo: componer(null, frases, false, parrafoDe) };
}
