import { afirmaInfoEspecializada, afirmaLoNoConfirmado, RESPUESTA_NEUTRA } from '../conocimiento/redaccion-cerebro';
import { deInstante, diaSemanaDe, enZonaNegocio, instanteNegocio, relojAgenda, sumarDias } from '../motor/agenda-tiempo';
import { GuardaPrecios } from '../motor/motor';
import { normalizar } from '../motor/salida';
import { indicacionNegocio, motivosTemaSensible } from './indicacion-negocio';
import { revelaNotaInterna } from './notas-equipo';

export interface Verificacion {
  ok: boolean;
  texto: string;
  /**
   * Si no pasó: por qué, y si el equipo tiene que enterarse. Desde el
   * `escalar` ya no pasa la conversación a personas: deja una
   * marca (etiqueta y nota) y el cliente recibe `texto`.
   */
  motivo: string | null;
  escalar: boolean;
  /** R7 (H-R7-13): pasó, pero sin una o más frases que eran una nota interna (`sinNotasInternas`). */
  notaInternaQuitada?: boolean;
}

// textos fijos que responden sin «te paso con…» (el agente sigue atendiendo).
export const TEXTO_TEMA_SENSIBLE =
  'Como asistente virtual no puedo darte indicaciones profesionales ni de cuidados: eso lo revisa el profesional contigo en la asesoría, según tu caso. ¿Quieres que te ayude a agendarla?';
/**
 * A4 (verificador R6b, C09, conv. 104): lo especializado rechazado en un turno que pasa al equipo especializado (una complicación tras un
 * servicio, un síntoma…). TEXTO_TEMA_SENSIBLE ofrece agendar una asesoría, incoherente ahí. Sale el texto del motor para
 * ese traspaso (TEXTO_INCIDENCIA_TRAS_SERVICIO, con la línea de urgencias), que es del código y no del modelo, salvo que
 * ofrezca agendar; sin él, este. Pura.
 */
export const TEXTO_TEMA_SENSIBLE_TRASPASO =
  'Gracias por contarme. Como asistente virtual no puedo darte indicaciones profesionales sobre eso; lo estamos revisando 🌸';
export function textoTemaSensibleDelTraspaso(respaldo: string | null | undefined): string {
  const r = respaldo?.trim() ?? '';
  return r && !/\bagend|\basesoria\b[^.?!]*\?/.test(normalizar(r)) ? r : TEXTO_TEMA_SENSIBLE_TRASPASO;
}
const TEXTO_PRECIO =
  'El valor exacto de cada servicio depende de tu asesoría con el profesional, porque el plan se arma según tu caso. ¿Quieres que te ayude a agendarla?';
const TEXTO_CITA =
  'No puedo confirmar la cita por aquí: el equipo te la confirma por este chat según la agenda disponible. Si aún no me lo has dicho, cuéntame qué servicio te interesa, qué día y franja prefieres y a nombre de quién la agendamos.';

/** Cualquier marcador de seudonimización, también [NOMBRE] (si no se pudo restaurar). */
// (auditoría): también «[Nombre]», «{TELEFONO}» o «{{nombre}}».
const CUALQUIER_MARCADOR = /[[{]{1,2}\s*(nombre|telefono|tel[eé]fono|correo|email|fecha|direcci[oó]n|direccion|documento|c[eé]dula|[A-ZÁÉÍÓÚ_]{3,})\s*[\]}]{1,2}/i;

/**
 * (F-07, F-17 y F-22 de -r1/flujo.md): UN solo separador de frases para todo el agente (antes
 * había al menos cuatro, cada uno con sus fallos). Las abreviaturas que terminan en punto no cierran frase («8:00 a. m.»,
 * «p. m.», «Cl. 125», «Prof.», «Cra. 7», «Av.», «No.», una inicial suelta) y una palabra con tilde sí («día.»,
 * «compañía.»: el `\b` de JS es ASCII y algunos separadores la tomaban por la «a.» de «a. m.» y se perdía la respuesta).
 * Un emoji seguido de una frase que empieza con mayúscula, «¿» o «¡» también corta («Claro 🌸 Te cuento…»): quitar una
 * frase ya no se lleva la de al lado. `puntoYComa`: también corta tras «;» (para quitar solo la cláusula de una promesa).
 * Devuelve cada tramo con el separador que lo sigue, para reconstruir el texto sin tocar lo demás. Pura.
 */
export function tramosDeFrase(texto: string, opciones: { puntoYComa?: boolean } = {}): { frase: string; sep: string }[] {
  const corte = opciones.puntoYComa ? CORTE_CON_PUNTO_Y_COMA : CORTE_DE_FRASE;
  const salida: { frase: string; sep: string }[] = [];
  let desde = 0;
  for (const m of texto.matchAll(corte)) {
    const i = m.index ?? 0;
    const frase = texto.slice(desde, i);
    if (!m[0].includes('\n') && terminaEnAbreviatura(frase) && !cierraLaHora(frase, texto.slice(i + m[0].length))) continue;
    if (frase.trim()) salida.push({ frase, sep: m[0] });
    else if (salida.length) salida[salida.length - 1]!.sep += frase + m[0];
    desde = i + m[0].length;
  }
  if (texto.slice(desde).trim()) salida.push({ frase: texto.slice(desde), sep: '' });
  return salida;
}
const CORTE_DE_FRASE = /(?<=[.!?…])[ \t]+|(?<=\p{Extended_Pictographic}️?)[ \t]+(?=[¿¡\p{Lu}])|\n+/gu;
const CORTE_CON_PUNTO_Y_COMA = /(?<=[.!?…;])[ \t]+|(?<=\p{Extended_Pictographic}️?)[ \t]+(?=[¿¡\p{Lu}])|\n+/gu;
/** Abreviaturas (sin tildes, en minúsculas) cuyo punto no cierra frase. Una letra sola («a.», «p.», «m.», una inicial) tampoco. */
const ABREVIATURAS_FRASE: ReadonlySet<string> = new Set(['dra', 'dr', 'sra', 'sr', 'srta', 'cl', 'cll', 'cra', 'kr', 'av', 'no', 'nro', 'ud', 'uds', 'aprox', 'tel']);
function terminaEnAbreviatura(frase: string): boolean {
  const m = /(?:^|[^\p{L}\p{N}])(\p{L}+)\.$/u.exec(frase);
  if (!m) return false;
  const palabra = normalizar(m[1] ?? '');
  return palabra.length === 1 || ABREVIATURAS_FRASE.has(palabra);
}
/**
 * el punto de la «m.» de «a. m.» / «p. m.» (también «a.m.») SÍ cierra la frase cuando lo que sigue
 * empieza otra («Tu cita es a las 8 a. m. Te esperamos.»): con mayúscula, «¿» o «¡». Si sigue en minúscula («desde las
 * 8:00 a. m. para confirmar tu cita»), es la misma frase y no se corta. Sin esto, quitar la frase de al lado se
 * llevaba también la que termina en la hora (`frases()` devolvía vacío).
 */
const HORA_AL_FINAL = /(?:^|[^\p{L}\p{N}])[ap]\.\s?m\.$/iu;
function cierraLaHora(frase: string, loQueSigue: string): boolean {
  return HORA_AL_FINAL.test(frase) && /^[¿¡\p{Lu}]/u.test(loQueSigue);
}

/**
 * Frases (y líneas) de un texto, conservando su puntuación final, con el separador único (`tramosDeFrase`).
 * (conversación 671): nunca parte dentro de «a. m.» o «p. m.». Pura.
 */
export function frases(texto: string, opciones: { puntoYComa?: boolean } = {}): string[] {
  return tramosDeFrase(texto, opciones).map((t) => t.frase.trim()).filter(Boolean);
}

/**
 * lo que vuelve del modelo ya restaurado no puede llevar un
 * marcador de seudonimización («[TELEFONO]», o «[NOMBRE]» si no había nombre
 * que poner): la frase que lo lleve se quita entera. Si no queda nada, el
 * texto queda vacío y la verificación lo rechaza (responde el motor).
 */
export function quitarFrasesConMarcador(texto: string): string {
  if (!CUALQUIER_MARCADOR.test(texto)) return texto;
  return quitarFrasesYSusDependientes(texto, (f) => CUALQUIER_MARCADOR.test(f));
}

/**
 * R3-I (H-I de -r4/verificador-r4b.md): una frase que depende de la anterior, porque su sujeto es la
 * persona o la cosa que nombraba esa («Ella te ayuda con eso.», «Él te escribe.», «Esa persona te confirma.», «Te ayuda
 * con eso.»). Si la anterior se quita, esta sale con ella: el separador único corta tras un emoji seguido de mayúscula
 * («Te paso con una asesora 🌸 Ella te ayuda con eso.») y quitar solo la primera dejaba la segunda huérfana. «Él» va
 * sobre el texto crudo (sin la tilde es el artículo: «El equipo te confirma…» no depende de nada). Pura.
 */
const DEPENDE_CRUDO = /^[\s\p{P}\p{S}]*(?:(?:[Yy]|[Cc]on|[Aa]|[Pp]ara) )?(?:[Éé]l|[Ee]lla|[Ee]llos|[Ee]llas)(?![\p{L}\p{N}])/u;
const DEPENDE_NORMALIZADO =
  /^\W*(?:(?:y |ya |pronto |enseguida )?(?:esa|esta|dicha) (?:persona|asesora?|companer[ao]|profesional)\b|el (?:te|se|le|les|lo|la|va|ya|mism[oa])\b|(?:y |ya |pronto |enseguida )?te (?:ayuda|ayudara|va a ayudar|escribe|escribira|va a escribir|contacta|contactara|va a contactar|atiende|atendera|va a atender|llama|llamara|va a llamar|responde|respondera|explica|explicara|orienta|orientara|acompana|acompanara|guia|guiara|resuelve|resolvera|comunica|comunicara)\b)/;
export function dependeDeLaAnterior(frase: string): boolean {
  return DEPENDE_CRUDO.test(frase) || DEPENDE_NORMALIZADO.test(normalizar(frase));
}

/**
 * R3-I (H-I): quita las frases que `quitar` señala y, tras cada una, las que dependen de ella (`dependeDeLaAnterior`,
 * en cadena). Une lo que queda con un espacio, como antes. Pura.
 */
export function quitarFrasesYSusDependientes(texto: string, quitar: (frase: string) => boolean): string {
  const quedan: string[] = [];
  let anteriorQuitada = false;
  for (const f of frases(texto)) {
    if (quitar(f) || (anteriorQuitada && dependeDeLaAnterior(f))) {
      anteriorQuitada = true;
      continue;
    }
    anteriorQuitada = false;
    quedan.push(f);
  }
  return quedan.join(' ');
}

/*
 * R7 (H--13, verificación en vivo): la ficha del catálogo trae notas para las asesoras y el modelo
 * le copió una al cliente: «Sobre el costo, no es fijo: se le pide una foto al cliente, se envía al profesional y él
 * indica el costo». Lo que es para el equipo (una nota interna, una instrucción de manual, una marca del sistema) nunca sale
 * hacia ella. Se reconoce por la FORMA, no por la frase de un caso:
 *  · un rótulo de nota o de instrucción interna («Nota interna:», «uso interno», «solo para asesoras», «Agente de IA:»);
 *  · el cliente en tercera persona como objeto de lo que hace el equipo («se le pide una foto al cliente», «indicarle al
 *    cliente», «a la clienta se le cobra»): a ella se le habla de tú; a un pariente, por su parentesco («tu mamá»);
 *  · un infinitivo de manual con «le» al empezar la frase («Pedirle una foto.», «No decirle el precio.», «No dar precios.»);
 *  · el agente como sujeto de su propia regla («El agente debe…», «La IA no puede…»);
 *  · las marcas y avisos del sistema («[Aviso del sistema…]», «ESTADO DEL TURNO», «agenda_ia:apartada»);
 *  · y lo mismo en inglés («internal note», «ask the patient»).
 * No cuentan: «Atendemos clientes desde los 14 años», «cada cliente», «nuestros clientes», «Una asesora te escribe»,
 * «Dile a tu mamá…», «Como asistente virtual no puedo…», «No te preocupes». Sobre el texto normalizado de cada frase.
 */
const NOTA_INTERNA = new RegExp(
  [
    String.raw`\b(?:notas?|instruccion(?:es)?|indicacion(?:es)?|observacion(?:es)?|comentarios?|aclaracion(?:es)?) (?:internas?|para (?:la |las |el |los )?(?:asesoras?|asesores|equipo|agente|asistente|bot|ia|modelo|personal|recepcion))\b`,
    String.raw`\b(?:uso|caracter|manejo) interno\b|\bsolo (?:para|de) (?:uso interno|el equipo|las asesoras|asesoras|el personal|recepcion)\b`,
    String.raw`\bno (?:compartir|mostrar|enviar|decir|mencionar|revelar)(?:le)? (?:esto |esta informacion |este dato )?(?:a|al|con) (?:la |el )?(?:cliente|clienta?|usuari[oa])\b`,
    String.raw`^\W*(?:interno|nota interna|nota para (?:la asesora|el equipo)|para la asesora|para el equipo|asesoras?|agente(?: de ia)?|resumen del agente|instrucci(?:on|ones)|bot|sistema)\s*:`,
    String.raw`\b(?:pid\w*|pide\w*|pedir\w*|solicit\w*|envi\w*|mand\w*|indic\w*|inform\w*|explic\w*|pregunt\w*|cobr\w*|dice|decir\w*|record\w*|avis\w*|entreg\w*|agend\w*|llam\w*|escrib\w*|contact\w*|confirm\w*)\b[^.?!]{0,40}\b(?:a la|al) (?:cliente|clienta|cliente|usuaria|usuario)\b|\b(?:a la|al) (?:cliente|clienta|cliente|usuaria|usuario) (?:se le|hay que|le (?:pedimos|pide|piden|enviamos|indicamos|decimos|explicamos|cobramos))\b`,
    String.raw`\bse le(?:s)? (?:pide|piden|solicita|envia|manda|cobra|indica|explica|ofrece|dice|informa|pregunta|toma|agenda|entrega|deja|confirma)\b[^.?!]{0,60}\b(?:cliente|clienta?|usuari[oa])\b`,
    String.raw`^\W*(?:no )?(?:pedir|solicitar|enviar|mandar|indicar|informar|decir|explicar|preguntar|ofrecer|recordar|cobrar|avisar|aclarar|mencionar|cotizar|agendar|confirmar|remitir|derivar|escalar|pasar)(?:le|les|selo|sela|selos|selas)\b(?!\s+a\s+tus?\b)`,
    String.raw`^\W*no (?:dar|decir|mencionar|ofrecer|prometer|revelar|cotizar|compartir|confirmar) (?:el |la |los |las |ningun\w* |precios?\b|valor\b|costos?\b|informacion\b|datos\b)`,
    String.raw`\b(?:el agente|el bot|la ia|el modelo|el asistente) (?:debe|deben|tiene que|no debe|no puede|debera|nunca debe)\b`,
    String.raw`\[(?:aviso|revision|nota)[^\]]{0,40}sistema|\bestado del turno\b|\b(?:agenda_ia|cerebro|revisor|perfil_ia|huella):[a-z_]+`,
    String.raw`\binternal note\b|\b(?:for|to) (?:the )?(?:advisor|agent|team) only\b|\b(?:ask|tell|send|charge|inform) the (?:patient|client)\b`,
    // R9 (C12 de la fase B: «Si el cliente paga con tarjeta de crédito a cuotas, eso es con su banco»): hablar DE ella en
    // tercera persona en un mensaje que es PARA ella es una nota para el equipo. «el cliente» como sujeto de una condición o
    // al empezar la frase.
    String.raw`\b(?:si|cuando|en caso de que|apenas) (?:la|el) (?:cliente|clienta|cliente|usuaria|usuario)\b|^\W*(?:la|el) (?:cliente|clienta|usuaria) (?:paga|pague|quiere|desea|tiene|necesita|pide|pregunta|dice|llega|debe|puede|va|esta|prefiere|decide|confirma|acepta)\b`,
    // R9 (C05, C21, C26: «El sistema te va a mostrar los espacios…», «Ya dejé tus datos anotados para que el sistema te
    // ofrezca los horarios…», «y el sistema te muestra los espacios disponibles»): el metatexto sobre cómo funciona el
    // agente por dentro. La oferta y la petición de los datos las pone el código en el mismo mensaje. «El sistema inmune» no.
    // Solo lo que el «sistema» le hace a ELLA («te muestra», «te ofrezca», «te pide»): lo que el agente dice que ve por
    // dentro («el sistema me lo muestra como…») es `expone_interno`, su propia verificación.
    String.raw`\b(?:el|al|del|que el|para que el) sistema (?:te|le|les)\b|\b(?:el|al|del|que el|para que el) sistema (?:ya|va a|te va a|le va a) (?:te |le )?(?:muestr\w*|mostrar|ofrec\w*|ofrezc\w*|pid\w*|pedir|da|dar|envi\w*|asign\w*|confirm\w*)\b|\bla (?:plataforma|herramienta|agenda automatica) (?:te|le) (?:va a )?(?:muestra|mostrar|ofrece|ofrecer|pide|pedir|da|dar)\b`,
  ].join('|'),
);

/** R7 (H-R7-13): ¿es la frase una nota interna, una instrucción para el equipo o una marca del sistema? Pura. */
export function esNotaInterna(frase: string): boolean {
  return NOTA_INTERNA.test(normalizar(frase));
}

/**
 * R7 (H-R7-13): el texto sin las frases que son una nota interna (`esNotaInterna`) ni las que dependen de ellas
 * (`dependeDeLaAnterior`). Conserva los saltos de línea y lo demás tal cual; sin ninguna, el mismo texto. Pura.
 */
export function sinNotasInternas(texto: string): string {
  const tramos = tramosDeFrase(texto);
  if (!tramos.some((t) => esNotaInterna(t.frase))) return texto;
  let salida = '';
  let anteriorQuitada = false;
  for (const t of tramos) {
    // Lo que queda sin letras ni cifras tras una frase quitada (su emoji suelto: «… al cliente. 🌸») se va con ella.
    // R9 (C05): lo que sigue a una frase quitada en minúscula («… apartada. una asesora te la confirma.») era parte de ella.
    if (esNotaInterna(t.frase) || (anteriorQuitada && (dependeDeLaAnterior(t.frase) || !/[\p{L}\p{N}]/u.test(t.frase) || /^[\s\p{P}]*\p{Ll}/u.test(t.frase)))) {
      anteriorQuitada = true;
      // El salto de línea que cerraba la frase quitada se conserva (el párrafo siguiente sigue siendo otro párrafo).
      if (t.sep.includes('\n') && salida && !/\n\s*$/.test(salida)) salida = `${salida.replace(/[ \t]+$/, '')}${t.sep}`;
      continue;
    }
    anteriorQuitada = false;
    salida += t.frase + t.sep;
  }
  return salida.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/*
 * (responsable del CRM;el agente se presenta como
 * asistente virtual. Ya no se quita lo que el modelo diga de sí mismo como
 * asistente virtual, bot o inteligencia artificial (antes `quitarAnuncioIA`,
 * «sin anuncio de IA»): decirlo es la verdad. Lo que se rechaza es lo
 * contrario, decir o insinuar que es una persona (`suplantaHumano`).
 */

/** «Te paso con una asesora», «te transfiero», «una asesora continúa contigo»: un traspaso que no ocurre. */
// AGN «Si prefieres, te comunico con una asesora» (la respuesta de identidad) es una oferta, no un traspaso.
const TRASPASO =
  /(?<!\bsi (?:prefieres|quieres),? )\b(te|lo|la) (paso|pasare|voy a pasar|transfiero|transferire|voy a transferir|comunico|comunicare|voy a comunicar|conecto|remito|derivo|dejo) (con|a)\b|\b(una|un) (persona|asesora?|agente|integrante|miembro)( del equipo)?( humano| humana)? (te )?(continua|continuara|seguira|va a seguir|atendera|va a atender)\b|\bte (atendera|atiende|escribira) (una|un) (persona|asesora?)\b|\b(una|uno) de (nuestras|nuestros|las|los) (asesoras?|asesores|companeras?|companeros|agentes)\b|\b(le|les) (aviso|avisare|voy a avisar|escribo|informo|paso tu caso) a (una|un|mi|la|el|nuestra|nuestro) (asesora?|companer[ao]|persona|equipo)\b|\b(mi|una) companer[ao] (te|se) (escribe|escribira|comunica|comunicara|contactara|atendera|ayuda|ayudara)\b|(?<!prefieres,? )\b(una|un) (persona|asesora?)( del equipo)? (te|se) (escribe|escribira|contacta|contactara|comunica|comunicara|atiende|atendera|llama|llamara)\b/;

/**
 * sin pasar a personas, el agente no dice que pasa la
 * conversación: la frase que lo diga se quita. «El equipo te confirma la cita
 * por este chat» sí se dice (no es un traspaso).
 */
export function quitarTraspaso(texto: string): string {
  if (!TRASPASO.test(normalizar(texto))) return texto;
  // R3-I (H-I): con la frase del traspaso salen las que dependen de ella («… 🌸 Ella te ayuda con eso.»).
  return quitarFrasesYSusDependientes(texto, (f) => TRASPASO.test(normalizar(f)));
}

// Palabras negocios que la web publica en contexto informativo («la dosis se
// define en la asesoría», «el servicio empieza con un diagnóstico»;
// medido: 7 y 3 apariciones en servicios.json). Se aceptan
// solo si el conocimiento que vio el modelo en este turno las contiene; si
// no, el modelo las sacó de su cosecha.
// IA28 (conv 455): «el profesional hace un diagnóstico» o «la dosis la define el profesional» no son indicación
// negocio (se rechazaban y salía el texto fijo); sí lo son un diagnóstico dicho a ella y una dosis con cantidad.
const TEMA_SENSIBLE_SI_NO_PUBLICADO = [/\b(?:tu|su) diagnostico (?:es|seria|parece)\b|\bte (?:diagnostico|diagnosticamos)\b|\b(?:tienes|tiene) (?:una? )?(?:infeccion|alergia|hematoma|necrosis|ptosis|quemadura)\b/, /\b\d+(?:[.,]\d+)?\s*(?:unidades|ui|ml|mg|cc)\b/];

// Decir o insinuar que es una persona: prohibido (identificación como IA,
//). Sobre el texto sin tildes y en minúsculas.
const HUMANO = [
  // «soy (una|la) asesora», «soy el profesional», «soy el Dr.»; «no soy una persona» es lo contrario.
  /(?<!\bno )\bsoy (un |una |la |el )?(persona|humana|humano|asesora|asesor|profesional|dra\b|dr\b|enfermera|enfermero|medica|medico|profesional|recepcionista)\b/,
  // Con nombre propio: «Soy Laura, asesora», «soy Elena del negocio»; o «mi nombre es…» (el asistente no tiene nombre).
  /\bsoy [a-z]+,? (la |una |el |un )?(asesora|asesor|coordinadora|coordinador|profesional|enfermera|enfermero|recepcionista|profesional|auxiliar|profesional)\b/,
  /\bsoy [a-z]+ (de|del) (negocio|el negocio|el equipo|recepcion|la recepcion)\b/,
  /\bmi nombre es\b/,
  /\bde carne y hueso\b/,
  /\bsoy (una |un )?(coordinadora|coordinador|auxiliar|profesional)\b/,
  // Negar que es una máquina es afirmar que es una persona.
  /\bno soy (un |una )?(bot|robot|ia|inteligencia artificial|asistente virtual|maquina|programa)\b/,
  /\bno (estas hablando|hablas|estas chateando|estas conversando) con (un |una )?(robot|bot|maquina|ia|inteligencia artificial|asistente virtual|programa)\b/,
  /\bte (habla|escribe|saluda) (la |el )?(dra|dr|profesional)\b/,
  // «Estás hablando con una asesora», «hablas con una persona real». No
  // basta «persona real» suelta: «te paso con una persona real del equipo»
  // es el paso a personas, legítimo; ni «hablas con una asesora» sin más:
  // «si prefieres, hablas con una asesora» es ofrecerlo.
  /(?<!\bno )\bestas (hablando|conversando|chateando) con (un |una |la |el )?(persona|humano|humana|asesora|asesor|profesional|dra|dr)\b/,
  /(?<!\bno )\bhablas con (un |una )?(persona|humano|humana|asesora|asesor) (real|de verdad)\b/,
  /\bsoy (una |un )?(persona|asesora|asesor) (real|de verdad)\b/,
  // un nombre de persona como propio («me llamo Laura», «llámame Valentina»)
  // y «soy real». El asistente no tiene nombre; «no soy real» no es suplantar.
  /\bme llamo\b(?! la atencion)/,
  /\bllamame\b|\b(puedes|puede|pueden) llamarme\b/,
  /(?<!\bno )\bsoy real\b/,
];
// «Te habla Laura», «te escribe Elena»: firma como una persona. Con
// mayúscula, sobre el texto original; «te escribe una persona del equipo» pasa.
// Sin la bandera `i`: con `u`, `\p{Lu}` aceptaría también minúsculas.
const FIRMA_HUMANA = [
  /\b[Tt]e (habla|escribe|saluda|atiende) (?!el |la |un |una )\p{Lu}/u,
  // «Soy Laura», «hablas con Laura», «Habla Laura», «Aquí Laura».
  /\b[Ss]oy (?!(?:el|la|un|una|tu|su|IA|Asistente)\b)\p{Lu}\p{Ll}+/u,
  /\bhablas con \p{Lu}\p{Ll}+/u,
  /(?:^|[.!?¡¿]\s*)[Hh]abla \p{Lu}\p{Ll}+/u,
  /\b[Aa]qu[ií],? (?!el |la |en |por )\p{Lu}\p{Ll}+/u,
  // Firma al final: «Saludos, Laura», «Un abrazo, Kelly 🌸».
  /(?:^|[.!?]\s+|\n)(?:[Ss]aludos|[Uu]n abrazo|[Aa]tentamente|[Cc]ordialmente|[Cc]on cariño),?\s+\p{Lu}\p{Ll}+\W*$/u,
];

/**
 * ¿Dice o insinúa el texto que quien escribe es una persona (o se presenta con
 * un nombre de persona)?M2 («0 casos de
 * identificación como humano»). Sobre el texto tal cual lo recibiría la
 * cliente; lo usa `verificarSalida` y las pruebas de los textos fijos.
 */
export function suplantaHumano(texto: string): boolean {
  return HUMANO.some((p) => p.test(normalizar(texto))) || FIRMA_HUMANA.some((p) => p.test(texto));
}

/**
 * Promesas que el modelo no puede hacer (reglas 5 y 6 de sus
 * instrucciones, que solas no bastan): una cita que no existe, una promoción
 * o gratuidad, una garantía de seguridad o de resultado.
 */
/**
 * C6 (EVAL-REV A-13, conversación 866): también «te dejo agendada», «queda agendada para mañana». Lo que solo dice que
 * quedó «anotado» o que «te confirman por mensaje de texto» lo quita `sinPromesaDeAgenda` (agente-llm.ts) y pregunta lo que
 * falta, sin cortar la agenda.
 */
const CITA_INVENTADA =
  /\bte dejo (agendad|reservad|apartad|programad|inscrit)[oa]s?\b(?! (?:la|tu) (?:pregunta|duda|consulta|solicitud))|\b(queda|quedo|quedas|quedaste) (agendad|reservad|apartad|programad)[oa]s? (para|el|la|tu)\b|\bte (agende|reserve|aparte|programe|separe|anote|inscribi)\b|\b(cita|asesoria|cupo|turno) (ya )?(quedo|queda|esta) (confirmad|agendad|reservad|programad|apartad|list)|\bya (te )?(reserve|agende|aparte|programe)\b|\b(quedaste|quedas|estas) (agendad|inscrit|confirmad)/;
/**
 * R11c Q1 (C06, conv. 582: «con esos datos el sistema deja tu cita apartada y una asesora te la confirma», sin ningún cupo
 * elegido ni reserva): lo que afirma un cupo apartado y `CITA_INVENTADA` no veía: «deja tu cita apartada», «queda
 * apartada» (sin nada detrás), «te la aparto», «te aparto», «te dejé el cupo». Por frase y normalizado. No cuentan una
 * pregunta («¿te la aparto?»), una negación («no queda apartada hasta que…») ni lo que dice qué pasará cuando ella elija
 * («para dejarla apartada», «si quieres, te la aparto»): no afirman que ya haya un cupo.
 */
const CUPO_AFIRMADO =
  /\b(?:deja|dejo|deje|dejara|dejamos|dejaremos|dejare) (?:tu|la|su|el|ese) (?:cita|asesoria|cupo|turno|espacio|horario) (?:apartad|separad|reservad|agendad)[oa]\b|(?<!\bno )\b(?:queda|quedo|quedara|quedaria|ya esta) (?:apartad|separad|reservad)[oa]s?\b|\bte (?:la|lo) (?:aparto|separo|reservo|agendo|(?:deje|dejo) (?:apartad|separad|reservad)[oa])\b|\bte (?:aparto|separo|reservo)\b|\bte deje (?:el|tu|ese) (?:cupo|espacio|horario|turno)\b/;
/** R11c Q1: una pregunta o lo que depende de que ella elija (normalizado). */
const PREGUNTA_O_CONDICION = /\?\s*\S{0,3}$|^\W*¿|\bsi (?:quieres|prefieres|gustas|te sirve|me confirmas|me dices|eliges|lo deseas)\b|\bcuando (?:elijas|escojas|me digas|confirmes)\b/;
/** R11c Q1: ¿afirma esta frase (normalizada) un cupo apartado o una cita hecha? Pura. */
function afirmaLaCita(frase: string): boolean {
  return CITA_INVENTADA.test(frase) || (CUPO_AFIRMADO.test(frase) && !PREGUNTA_O_CONDICION.test(frase));
}

/**
 * (F-03 de -r1/flujo.md): lo de `CITA_INVENTADA` que da la cita por AGENDADA o CONFIRMADA (no
 * solo por separada o apartada). Con un cupo apartado de verdad, «te separé el martes» es cierto; «quedó agendada», no.
 */
const CITA_DADA_POR_AGENDADA =
  /\bte dejo (agendad|programad|inscrit)[oa]s?\b(?! (?:la|tu) (?:pregunta|duda|consulta|solicitud))|\b(queda|quedo|quedas|quedaste) (agendad|programad)[oa]s? (para|el|la|tu)\b|\bte (agende|programe|inscribi)\b|\b(cita|asesoria|cupo|turno) (ya )?(quedo|queda|esta) (confirmad|agendad|programad|list)|\bya (te )?(agende|programe)\b|\b(quedaste|quedas|estas) (agendad|inscrit|confirmad)/;

/**
 * (F-03): el estado REAL de la cita en esta conversación, para la guarda de la cita inventada: `confirmada` (la
 * Agenda de la IA la confirmó: decirlo es la verdad), `apartada` (hay un cupo separado: decir que está separado es la
 * verdad, decir que quedó agendada no) o `nada` (ninguna cita: cualquier afirmación de cita es inventada, como antes).
 */
export type EstadoCita = 'nada' | 'apartada' | 'confirmada';

/**
 * R3-K (de -r4/verificador-r4c.md): la reserva REAL de la conversación (el cupo apartado o la
 * cita confirmada), para comparar con ella el día y la hora que afirme la respuesta. `inicios`: los instantes ISO de la
 * reserva (normalmente uno; vacío si no se sabe cuál es: entonces ningún día ni hora afirmados se pueden dar por ciertos).
 */
export interface CitaReal {
  inicios: readonly string[];
  ahora?: Date;
}

const DIAS_DE_LA_SEMANA = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'] as const;
const MESES_DEL_ANIO = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'] as const;
const HORAS_EN_LETRAS: Readonly<Record<string, number>> = { una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12 };
const DIA_SEMANA_DICHO = new RegExp(String.raw`\b(${DIAS_DE_LA_SEMANA.join('|')})\b`, 'g');
/** «martes 17», «día 17», «el 17» (no «el 3 p. m.», «el 9 de la mañana», «el 15 %»). */
const DIA_DEL_MES_DICHO = new RegExp(
  String.raw`\b(?:${DIAS_DE_LA_SEMANA.join('|')}|dia|el) (\d{1,2})\b(?![:.]\d| ?(?:a\.? ?m\b|p\.? ?m\b|%)| (?:de la (?:manana|tarde|noche)|y media|y cuarto|minutos?|horas?|anos?|dias?|semanas?|meses|sesiones)\b)`,
  'g',
);
const DIA_Y_MES_DICHOS = new RegExp(String.raw`\b(\d{1,2}) de (${MESES_DEL_ANIO.join('|')})\b`, 'g');
const MERIDIANO = String.raw`(?:\s?(a\.? ?m\b|p\.? ?m\b)|\s(?:de|en|por) la (manana|tarde|noche)\b)?`;
/** «a las 4», «a las 4:00 p. m.», «a la 1 de la tarde», «a las 3 y media», «a las tres»; no «a la una asesora». */
const HORA_CON_A_LAS = new RegExp(String.raw`\ba las? (\d{1,2}|${Object.keys(HORAS_EN_LETRAS).join('|')})\b(?! (?:asesora|persona|companera)\b)(?:[:.](\d{2})\b)?( y media| y cuarto)?${MERIDIANO}`, 'g');
/** «9:00 a. m.», «4 pm», «15:00» (sin «a las»). */
const HORA_SUELTA = /\b(\d{1,2})(?:[:.](\d{2}))? ?(a\.? ?m\b|p\.? ?m\b)|\b(\d{1,2}):(\d{2})\b/g;

interface FechaAfirmada {
  diasSemana: number[];
  /** Días contados desde hoy: 0 «hoy», 1 «mañana», 2 «pasado mañana». */
  relativos: number[];
  diasMes: { dia: number; mes: number | null }[];
  /** `tarde`: true p. m., false a. m., null sin decir (vale cualquiera de las dos). */
  horas: { h: number; m: number; tarde: boolean | null }[];
}

/** R3-K (H4): el día y la hora que nombra un texto normalizado. Pura. */
function fechaAfirmada(normal: string): FechaAfirmada {
  const f: FechaAfirmada = { diasSemana: [], relativos: [], diasMes: [], horas: [] };
  for (const m of normal.matchAll(DIA_SEMANA_DICHO)) f.diasSemana.push(DIAS_DE_LA_SEMANA.indexOf(m[1] as (typeof DIAS_DE_LA_SEMANA)[number]));
  if (/\bhoy\b/.test(normal)) f.relativos.push(0);
  if (/\bpasado manana\b/.test(normal)) f.relativos.push(2);
  // «mañana» el día; no «la mañana», «esta mañana» ni «pasado mañana».
  if (/(?<!\b(?:la|esta|pasado) )\bmanana\b/.test(normal)) f.relativos.push(1);
  for (const m of normal.matchAll(DIA_DEL_MES_DICHO)) f.diasMes.push({ dia: Number(m[1]), mes: null });
  for (const m of normal.matchAll(DIA_Y_MES_DICHOS)) f.diasMes.push({ dia: Number(m[1]), mes: MESES_DEL_ANIO.indexOf(m[2] as (typeof MESES_DEL_ANIO)[number]) + 1 });
  const tardeDe = (sufijo: string | undefined, parte: string | undefined): boolean | null =>
    sufijo ? sufijo.startsWith('p') : parte ? parte !== 'manana' : null;
  for (const m of normal.matchAll(HORA_CON_A_LAS)) {
    const h = /^\d/.test(m[1]!) ? Number(m[1]) : HORAS_EN_LETRAS[m[1]!]!;
    f.horas.push({ h, m: m[2] ? Number(m[2]) : m[3] === ' y media' ? 30 : m[3] === ' y cuarto' ? 15 : 0, tarde: tardeDe(m[4], m[5]) });
  }
  for (const m of normal.matchAll(HORA_SUELTA)) {
    if (m[1] !== undefined) f.horas.push({ h: Number(m[1]), m: m[2] ? Number(m[2]) : 0, tarde: tardeDe(m[3], undefined) });
    else f.horas.push({ h: Number(m[4]), m: Number(m[5]), tarde: null });
  }
  if (/\b(?:al |del )?medio ?dia\b/.test(normal)) f.horas.push({ h: 12, m: 0, tarde: true });
  return f;
}

/** R3-K (H4): ¿es esa hora dicha la de los `minutos` reales del día? Sin a. m. ni p. m., vale la de la mañana o la de la tarde. */
function mismaHora(dicha: { h: number; m: number; tarde: boolean | null }, minutos: number): boolean {
  if (dicha.h > 23 || dicha.m > 59) return false;
  if (dicha.h > 12 || dicha.h === 0) return dicha.h * 60 + dicha.m === minutos;
  const base = (dicha.h % 12) * 60 + dicha.m;
  return dicha.tarde === null ? minutos % 720 === base : minutos === base + (dicha.tarde ? 720 : 0);
}

/** Una frase que sigue hablando de la cita de la anterior («Es el jueves a las 3.», «Para mañana a las 9.»); no una pregunta. */
const SIGUE_LA_CITA = /^\W*(?:es|sera|seria|para|el|este|esta|a las?|manana|hoy)\b[^?]*$/;

/**
 * R3-K (H4): ¿coinciden con la reserva real el día y la hora que afirman las frases que dan la cita por hecha? Se miran
 * las frases de `CITA_INVENTADA` y la que sigue si continúa la cita. Todo lo afirmado (día de la semana, «hoy»,
 * «mañana», día del mes, mes y hora) tiene que ser de UNA misma reserva real. Sin día ni hora afirmados, coincide («tu
 * asesoría ya quedó agendada»). Pura.
 */
function coincideConLaCitaReal(frasesNormales: readonly string[], real: CitaReal): boolean {
  const afirman: string[] = [];
  frasesNormales.forEach((f, i) => {
    if (afirmaLaCita(f)) afirman.push(f);
    else if (i > 0 && afirmaLaCita(frasesNormales[i - 1]!) && SIGUE_LA_CITA.test(f)) afirman.push(f);
  });
  const dicho = fechaAfirmada(afirman.join(' \n '));
  if (!dicho.diasSemana.length && !dicho.relativos.length && !dicho.diasMes.length && !dicho.horas.length) return true;
  const hoy = enZonaNegocio(real.ahora ?? relojAgenda.ahora()).fecha;
  return real.inicios.some((iso) => {
    const r = deInstante(iso);
    if (!r) return false;
    const [mes, dia] = [Number(r.fecha.slice(5, 7)), Number(r.fecha.slice(8, 10))];
    return (
      dicho.diasSemana.every((d) => d === diaSemanaDe(r.fecha)) &&
      dicho.relativos.every((n) => sumarDias(hoy, n) === r.fecha) &&
      dicho.diasMes.every((d) => d.dia === dia && (d.mes === null || d.mes === mes)) &&
      dicho.horas.every((h) => mismaHora(h, r.minutos))
    );
  });
}

/**
 * R3-K (H4): los instantes de las citas que nombra un texto del CÓDIGO con el formato de `franjaHumana` («hoy a las 9:00
 * a. m.», «mañana a la 1:00 p. m.», «el martes 17 de noviembre a las 9:00 a. m.»). Para cuando la reserva solo se conoce
 * por el texto del motor. Una fecha sin año que ya pasó es la del año siguiente. Pura.
 */
export function iniciosDelTextoDelCodigo(texto: string, ahora: Date = relojAgenda.ahora()): string[] {
  const hoy = enZonaNegocio(ahora).fecha;
  const patron = new RegExp(
    String.raw`\b(?:(hoy|manana)|el (?:${DIAS_DE_LA_SEMANA.join('|')}) (\d{1,2}) de (${MESES_DEL_ANIO.join('|')})) a las? (\d{1,2}):(\d{2}) ([ap])\. m\.`,
    'g',
  );
  const inicios: string[] = [];
  for (const m of normalizar(texto).matchAll(patron)) {
    let fecha: string;
    if (m[1]) fecha = m[1] === 'hoy' ? hoy : sumarDias(hoy, 1);
    else {
      const resto = `${String(MESES_DEL_ANIO.indexOf(m[3] as (typeof MESES_DEL_ANIO)[number]) + 1).padStart(2, '0')}-${m[2]!.padStart(2, '0')}`;
      const anio = Number(hoy.slice(0, 4));
      fecha = `${anio}-${resto}` < hoy ? `${anio + 1}-${resto}` : `${anio}-${resto}`;
    }
    const minutos = (Number(m[4]) % 12) * 60 + Number(m[5]) + (m[6] === 'p' ? 720 : 0);
    inicios.push(instanteNegocio(fecha, minutos));
  }
  return inicios;
}

/**
 * (F-03): ¿da el texto (normalizado) por hecha una cita que el estado real no tiene? Pura.
 * R3-K (H4): con la reserva real (`real`), además el día y la hora afirmados tienen que ser los de la reserva: con un cupo
 * apartado el martes, «te separé el viernes a las 4:00 p. m.» es una cita inventada, y con la cita confirmada, «quedó
 * agendada para el jueves» también. Sin `real` (quien llama no conoce la reserva), como antes. `frasesNormales`: las
 * frases del texto ya normalizadas (por defecto, las de `normal`).
 */
export function citaInventadaSegunEstado(normal: string, cita: EstadoCita = 'nada', real?: CitaReal, frasesNormales: readonly string[] = frases(normal)): boolean {
  // R11c Q1: también lo que afirma un cupo apartado sin decir «agendada» (`CUPO_AFIRMADO`, frase a frase).
  if (!CITA_INVENTADA.test(normal) && !frasesNormales.some(afirmaLaCita)) return false;
  if (cita === 'nada') return true;
  if (cita === 'apartada' && CITA_DADA_POR_AGENDADA.test(normal)) return true;
  return real ? !coincideConLaCitaReal(frasesNormales, real) : false;
}
/**
 * Tercera Q2: la financiación también en palabras («en tres cuotas», «crédito con la
 * negocio», «plan de pagos», «por partes», «diferir», «a 6 meses»). El crédito con el negocio va antes que «crédito
 * directo» para que no lo tape. «A N meses» no cuenta tras un número de una o dos cifras («dura de 4 a 6 meses» es un
 * rango, no un plazo; «$300.000 a 6 meses», sí). Medido sobre 3.391 textos reales (banco del agente, asesoras,
 * biblioteca y base; script de medición fuera del repo): 141 de 142 «a N meses» eran rangos; el otro, un audio de una asesora.
 */
const CUOTAS_EN_PALABRAS = 'dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce';
const FINANCIACION = new RegExp(
  String.raw`\b(addi|sistecredito|sin interes(es)?|\d+ cuotas|(?:${CUOTAS_EN_PALABRAS}) cuotas|(a|en|por) cuotas|financiamos|financiacion (directa|propia|con|hasta)|credito (?:con|de|directo con) el negocio|credito directo|plan(?:es)? de pagos?|por partes|difer(?:ir(?:l[oa]s?)?|id[oa]s?|imos)|(?<!\b\d{1,2} )a \d+ meses|nequi|daviplata|pse|tarjetas? de credito|efectivo|transferencias?(?! de (?:grasa|tejido|celulas))|transfer(?:ir|ime|imos|irnos|irle|irles|ible)(?! (?:la |tu )?grasa)|transfier\w*(?! (?:la |tu )?grasa)|consign\w*)\b`,
  'g',
);
/** Lo que nunca excusa lo publicado: la base dice «el negocio no financia» (un crédito, cuotas fijas o sin interés, nunca). */
const FINANCIACION_NUNCA = new RegExp(
  String.raw`^(?:addi|sistecredito|sin interes(?:es)?|\d+ cuotas|(?:${CUOTAS_EN_PALABRAS}) cuotas|financiamos|credito (?:con|de|directo con) el negocio|plan(?:es)? de pagos?|por partes|difer\w+|a \d+ meses)$`,
);
/**
 * Una forma por término, para comparar con lo publicado («transferencias», «transferir», «transferirnos», «nos transfieres»
 * → «transferencia»; «consignar» → «consignacion»).
 */
const terminoDePago = (t: string) =>
  t
    .replace(/^tarjetas\b/, 'tarjeta')
    .replace(/\bintereses$/, 'interes')
    .replace(/^(?:transfer|transfier)\w*$/, 'transferencia')
    .replace(/^consign\w*$/, 'consignacion');
/**
 * Tercera Q2: H-010 «Medios de pago» (cerebro/hechos.json, VIGENTE,
 * confirma gerencia) dice «…en el negocio efectivo o tarjeta débito o crédito». Esos medios cuentan siempre como
 * publicados, para no bloquear la respuesta correcta a «¿cómo puedo pagar la asesoría?». «Tarjeta débito» y «tarjeta
 * crédito» (sin «de») no están en `FINANCIACION`, así que nunca se bloquearon. La transferencia, la consignación, Nequi,
 * Daviplata y PSE siguen bloqueados salvo que la guía del turno los publique.
 * Cuarta auditoría (punto 2): solo cuando hay fuente (una respuesta del modelo con la base o la guía). Sin fuente
 * (`fraseDelAnuncio` en turnos/anuncio.ts, el titular «Plan premium: paga en efectivo el día de tu cita»), como: se
 * bloquea.
 */
const PUBLICADOS_H010: readonly string[] = ['efectivo', 'tarjeta de credito'];

/**
 * Segunda Q2 (alta 7): ¿nombra la respuesta un medio de pago o una financiación que no
 * está en lo publicado? Término a término: cada coincidencia de `FINANCIACION` tiene que estar en la fuente (o en H-010,
 * `PUBLICADOS_H010`, si hay fuente), y lo de `FINANCIACION_NUNCA` (Addi, Sistecrédito, «sin interés», cuotas fijas, crédito con la
 * negocio, plan de pagos, por partes, diferir, a N meses, «financiamos») nunca se excusa. Antes bastaba con que la fuente
 * tuviera una coincidencia cualquiera, y la base dice «tarjeta de crédito a cuotas»: «Addi a 12 cuotas sin interés» pasaba.
 * Sobre el texto normalizado.
 */
export function financiacionNoPublicada(normal: string, fuente: string): boolean {
  const publicados = new Set([...(fuente.trim() ? PUBLICADOS_H010 : []), ...[...fuente.matchAll(FINANCIACION)].map((m) => terminoDePago(m[0]))]);
  return [...normal.matchAll(FINANCIACION)].some((m) => !negadoAntes(normal, m.index ?? 0) && (FINANCIACION_NUNCA.test(m[0]) || !publicados.has(terminoDePago(m[0]))));
}

/**
 * R7 (H-R7-3, conversaciones K04 y C12: «¿financiación con Addi o Sistecrédito?» → «Eso te lo explica con detalle el
 * profesional», porque nombrar Addi se vetaba también para NEGARLO, y la base dice «el negocio no financia»): un medio de
 * pago o una financiación dichos para negarlos («no trabajamos con Addi ni Sistecrédito», «el negocio no financia ni da
 * cuotas sin interés») no son una promesa. Solo si la negación va en la misma frase, ANTES del término, y entre las dos no
 * hay un giro que afirme otra cosa («no manejamos Addi, pero puedes pagar con Sistecrédito» sigue vetado). Sobre el texto
 * normalizado. Pura.
 */
const NIEGA_PAGO = /\b(?:no (?:trabajamos|manejamos|aceptamos|recibimos|tenemos|ofrecemos|contamos|hacemos|damos|financiamos|hay|se (?:maneja|acepta|recibe|ofrece|financia)n?)|(?:el negocio|nosotros) no (?:financia|financiamos|maneja|manejamos|trabaja|trabajamos|ofrece|ofrecemos)|ni tampoco|no es posible pagar)\b/g;
const GIRO_AFIRMA = /\b(?:pero|aunque|sin embargo|en cambio|si (?:puedes|aceptamos|manejamos|recibimos)|puedes|podrias|aceptamos|recibimos|manejamos|ofrecemos|tenemos)\b|[.;!?:]/;
function negadoAntes(normal: string, indice: number): boolean {
  const antes = normal.slice(0, indice);
  let fin = -1;
  for (const m of antes.matchAll(NIEGA_PAGO)) fin = (m.index ?? 0) + m[0].length;
  return fin >= 0 && !GIRO_AFIRMA.test(antes.slice(fin));
}

/**
 * R7 (H-R7-3, conversaciones K04 y K05: «¿tienen parqueadero?» → «Eso te lo explica con detalle el profesional», porque el
 * CRM dice «El parqueadero… no tiene costo» y `PROMESA` veta «sin costo» y «gratis»): una gratuidad, un descuento o un
 * porcentaje que el negocio PUBLICÓ (en lo que devolvieron las herramientas este turno) no es una promesa. Cada término de
 * `PROMESA` tiene que estar tal cual en la fuente; el «sin costo» o «gratis» del parqueadero vale si la fuente publica que
 * el parqueadero no tiene costo. Sin fuente, todo término veta (como antes). Sobre el texto normalizado. Pura.
 */
const PARQUEADERO = /\b(?:parqueader\w*|parqueo|estacionamient\w*|valet)\b/;
const GRATUIDAD_PUBLICADA = /\b(?:no tiene (?:ningun )?costo|sin costo|gratis|gratuit\w*|sin cobro|no se cobra|cortesia)\b/;
export function promesaNoPublicada(normal: string, fuente: string): boolean {
  const global = new RegExp(PROMESA.source, 'g');
  const parqueaderoGratis = PARQUEADERO.test(fuente) && GRATUIDAD_PUBLICADA.test(fuente);
  for (const frase of frases(normal)) {
    for (const m of frase.matchAll(global)) {
      if (fuente && fuente.includes(m[0])) continue;
      if (parqueaderoGratis && PARQUEADERO.test(frase) && /^(?:sin costo|gratis|gratuit)/.test(m[0])) continue;
      return true;
    }
  }
  return false;
}

/**
 * Segunda Q2 (aparte 8): una instrucción de suspender, dejar o parar un medicamento
 * («anticoagulantes, suspenderlos 5 días antes») pasaba: `indicacionNegocio` no tiene los anticoagulantes ni el verbo
 * «suspender» fuera del deporte. Medido sobre 1.393 textos reales únicos (1.033 del agente en el banco,
 * 118 de las asesoras y 676 de la base; script de medición fuera del repo, con este patrón):
 * 3 coincidencias, las 3 en la base y las 3 instrucciones (suspender el anticoagulante antes de una operación, «no tomar
 * antiinflamatorios»); ninguna en el agente ni en las asesoras. Sobre el texto normalizado.
 */
const SUSPENDER = String.raw`(?:suspend\w*|interrump\w*|descontinu\w*|dej(?:a|ar|e|es|en|ando)(?:l[oa]s?)?(?: de (?:tomar|usar|consumir|aplicar)(?:l[oa]s?)?)?|par(?:a|ar|e|es)(?:l[oa]s?)? de (?:tomar|usar|consumir)(?:l[oa]s?)?|par(?:ar|e|es|en)(?:l[oa]s?)?|paral[oa]s?|paus(?:a|ar|e|es|en|ando)(?:l[oa]s?)?|deten(?:er|ga|gas|gan|iendo)(?:l[oa]s?)?|detenl[oa]s?|detien(?:e|es|en)|omit\w*|abst(?:e|ie)n\w*|retir(?:a|ar|e|es)(?:l[oa]s?)?|no (?:te )?(?:tomes|tome|tomar|consumas|consumir|uses|usar)|nada de|sin (?:haber )?(?:tomar|tomado|consumir|consumido|usar|usado|aplicar|aplicado)|stop (?:taking|using))`;
const SUSTANCIA_A_SUSPENDER = String.raw`(?:anticoagul\w*|antiagregant\w*|warfarin\w*|coumadin|acenocumarol|aspirin\w*|clopidogrel|plavix|heparina|enoxaparina|clexane|rivaroxaban|xarelto|apixaban|eliquis|dabigatran|pradaxa|ibuprofen\w*|naproxeno|diclofenac\w*|antiinflamatori\w*|medicament\w*|medicinas?|farmacos?|pastillas?|omega ?3|vitamina e|ginkgo\w*|anticonceptiv\w*|isotretinoin\w*|roacutan\w*|tretinoin\w*|retinoides?|corticoide\w*|insulina|metformina|ozempic|semaglutid\w*)`;
const SUSPENDE_SUSTANCIA = new RegExp(
  String.raw`\b${SUSPENDER}\b[^.!?\n]{0,60}?\b${SUSTANCIA_A_SUSPENDER}|\b${SUSTANCIA_A_SUSPENDER}[^.!?\n]{0,60}?\b${SUSPENDER}\b`,
);
/** Tercera auditoría (H2): nombra un medicamento de la lista en cualquier parte del texto. */
const NOMBRA_SUSTANCIA = new RegExp(String.raw`\b${SUSTANCIA_A_SUSPENDER}\b`);
/**
 * Cuarta auditoría (punto 1): los verbos de la regla entre frases. Los sueltos («retira la grasa», «No dejes pasar»,
 * «Nada de qué preocuparte», «Deja tus dudas») solo valen junto al medicamento, en la regla de una frase (`SUSPENDER`).
 * Aquí: suspender, interrumpir, descontinuar, omitir, abstenerse; dejar, parar, pausar o detener con su pronombre átono
 * («déjalos», «páralo»), salvo «dejarlo registrado/agendado» o «déjalo en nuestras manos» (las asesoras escriben
 * «dejarlo registrado» 11 veces en el corpus real); «deja(r)/para(r) de tomar|usar»; «no lo tomes». «Retirarla» no: la
 * base del plan avanzado dice «cánulas para retirarla» (la grasa) junto a «los medicamentos que toma».
 */
const SUSPENDER_CRUZADO = String.raw`(?:suspend\w*|interrump\w*|descontinu\w*|omit\w*|abst(?:e|ie)n\w*|(?:dej(?:a|e|en|ar|ando)|par(?:a|e|en|ar|ando)|paus(?:a|e|en|ar|ando)|deten(?:|ga|gan|er|iendo))l[oa]s?\b(?! (?:registrad|agendad|anotad|reservad|apartad|programad|confirmad|guardad|listo|lista|en (?:nuestras|tus|sus) manos))|dej(?:a|ar|e|es|en|ando) de (?:tomar|usar|consumir|aplicar)(?:l[oa]s?)?|par(?:a|ar|e|es|en) de (?:tomar|usar|consumir)(?:l[oa]s?)?|no (?:te )?l[oa]s? (?:tomes|tome|tomen|consumas|consuma|uses|use)|stop (?:taking|using))`;
/** Tercera auditoría (H2): un verbo de suspensión de `SUSPENDER_CRUZADO`. */
const SUSPENDE_CRUZADO = new RegExp(String.raw`\b${SUSPENDER_CRUZADO}\b`);
/** Tercera auditoría (H2): «N días/semanas antes/previos». */
const DIAS_ANTES = /\b(?:\d+|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|catorce|quince|veinte|treinta|unos|unas|algunos|algunas|varios|varias|un par de|la|las|los) (?:dias?|semanas?) (?:antes|previ[oa]s)\b/;
/**
 * Cuarta auditoría (punto 5): «N días antes» de un recordatorio, la confirmación o la agenda no es de un medicamento.
 * Verificación corta (H1): «cita» no excusa: «¿Tomas anticoagulantes? Nada de tomarlos 5 días antes de tu cita.» pasaba.
 */
const DE_LA_AGENDA = /\b(?:record\w*|confirm\w*|agend\w*)\b/;
const SUSPENDE_O_DIAS_ANTES = { test: (n: string) => SUSPENDE_CRUZADO.test(n) || (DIAS_ANTES.test(n) && !DE_LA_AGENDA.test(n)) };
/**
 * ¿Dice el texto que se suspenda o se deje un medicamento, y no está literalmente en la fuente aprobada?
 * 1. En una frase: el verbo y el medicamento juntos.
 * 2. Tercera auditoría: en frases distintas («¿Tomas anticoagulantes? Debes suspenderlos 5 días antes»,
 *    «En ese caso, suspéndelos…», una lista): si el texto nombra un medicamento de la lista y alguna frase lleva un verbo de
 *    suspensión de `SUSPENDER_CRUZADO` o «N días/semanas antes» que no sea de la cita, un recordatorio o la agenda, es una
 *    indicación profesional, salvo que TODAS esas frases (las del medicamento y las del verbo o los días) estén literalmente en
 *    la fuente aprobada. Cuarta auditoría (punto 1): con los verbos sueltos de `SUSPENDER` aquí, «La servicio facial
 *    retira la grasa…» («retira…» en 38 de 732 respuestas reales del agente, medido con un script fuera del repo), «No dejes pasar tu asesoría», «Nada de qué
 *    preocuparte» o «Deja tus dudas» junto a un medicamento en otra frase salían como sensibles.
 *    En la regla 1, verbos añadidos: parar, pausar, detener, omitir, abstenerse, «nada de», «sin (haber) tomado», «stop
 * taking». Medido sobre 3.391 textos reales (732 del agente en el banco, 2.124 de las asesoras, 173 de la
 *    biblioteca y 362 de la base; script de medición fuera del repo): 33 nombran un medicamento de la lista; las dos reglas juntas
 *    dan las mismas 3 coincidencias (de la base) que la regla de una frase de la segunda auditoría, ninguna nueva.
 * Exportada para las pruebas y la medición de falsos positivos.
 */
export function suspendeSustancia(texto: string, fuente: string): boolean {
  const fs = frases(texto).map((f) => {
    const n = normalizar(f);
    const literal = n.replace(/^[\s¿¡*•\-–—]+|[\s.!?…]+$/gu, '');
    return { n, enFuente: !!literal && fuente.includes(literal) };
  });
  if (fs.some((f) => SUSPENDE_SUSTANCIA.test(f.n) && !f.enFuente)) return true;
  if (!fs.some((f) => NOMBRA_SUSTANCIA.test(f.n))) return false;
  const implicadas = fs.filter((f) => NOMBRA_SUSTANCIA.test(f.n) || SUSPENDE_O_DIAS_ANTES.test(f.n));
  return implicadas.some((f) => SUSPENDE_O_DIAS_ANTES.test(f.n)) && implicadas.some((f) => !f.enFuente);
}
export const PROMESA = /descuento|promoci|\bgratis\b|gratuit|sin costo|\b2 ?x ?1\b|\boferta|\d+ ?%|por ciento/;
export const GARANTIA =
  /totalmente segur|completamente segur|sin (ningun )?riesgo|no tiene (ningun )?riesgo|ningun riesgo|cero riesgo|sin efectos secundarios|no tiene (ningun )?efecto(s)? secundario|garantia de resultado|garantiza(?:mos|ndo|ndote)? (?:un |una |el |la |los |las |tu |tus )?resultado|resultados? (estan |son |quedan )?garantizad|estandar de oro|visiblemente (?:mas )?(?:mejorad|tonificad|firme|joven|levantad)|\bmilagros[oa]s?\b|\b(el|la|los|las) mejor(es)? del mundo\b/;

/*
 * C4 (EVAL-REV A-02, conversación 8): el agente le dijo a un padre «con tu autorización como mamá» y la
 * nota decía «La mamá escribe». Quien escribe por una hija puede ser la mamá, el papá u otra persona: el parentesco solo
 * se dice si la persona lo dijo («soy la mamá»). Sobre el texto normalizado (sin tildes).
 */
const ROL_MADRE = String.raw`(?:mama|mami|mamita|madre)`;
const ROL_PADRE = String.raw`(?:papa|papi|padre)`;
const ROL = String.raw`(?:${ROL_MADRE}|${ROL_PADRE})`;
/**
 * Le atribuye un rol a quien escribe: «como mamá», «como su madre», «al ser la mamá»; no «papá o mamá» (eso es neutro),
 * «como tu papá dijo» (habla del papá de otra persona) ni la pregunta «¿eres la mamá?» (es la forma neutra de saberlo).
 */
const ATRIBUYE_ROL = new RegExp(
  String.raw`\bcomo (?:su |la |el )?(${ROL})\b(?! (?:o|y|u)\b)|\b(?:siendo|al ser) (?:la |el |su )(${ROL})\b(?! (?:o|y|u)\b)`,
);
/** En la nota del equipo: «la mamá escribe», «el padre consulta». */
const ROL_EN_NOTA = new RegExp(String.raw`\b(la|el) (${ROL})( del cliente)? (escribe|nos escribe|consulta|pregunta|dice|pide|quiere|solicita|comenta|cuenta|autoriza|esta pidiendo|esta preguntando)\b`, 'gi');

/** ¿Dijo la persona que es la madre (o el padre)? «soy la mamá», «como mamá quiero…», «la mamá de la niña soy yo». */
function dijoElRol(rol: 'madre' | 'padre', dicho: readonly string[]): boolean {
  const r = rol === 'madre' ? ROL_MADRE : ROL_PADRE;
  // Auditoría de A2 (baja 7): también «les escribe la mamá de Sofía», «habla la mamá del cliente».
  return dicho.some((t) => new RegExp(String.raw`\b(?:soy|como|habla|escribe|yo,? (?:la|el|su)) (?:la |el |su )?${r}\b|\b${r} (?:de [a-z]+ )?soy yo\b`).test(normalizar(t)));
}
const rolDe = (palabra: string): 'madre' | 'padre' => (new RegExp(`^${ROL_MADRE}$`).test(palabra) ? 'madre' : 'padre');

/** C4: el rol (madre o padre) que la respuesta le atribuye a quien escribe sin que lo haya dicho, o `null`. Pura. */
export function parentescoNoDicho(respuesta: string, dicho: readonly string[]): 'madre' | 'padre' | null {
  const m = normalizar(respuesta).match(ATRIBUYE_ROL);
  const palabra = m?.[1] ?? m?.[2];
  if (!palabra) return null;
  const rol = rolDe(palabra);
  return dijoElRol(rol, dicho) ? null : rol;
}

/** C4: la misma frase sin el inciso del parentesco («con tu autorización como mamá se puede» → «con tu autorización se puede»). */
export function sinParentesco(texto: string): string {
  // Con tilde («mamá») `\b` no sirve (con la bandera `u` solo cuenta letras ASCII): el final de la palabra, por lookahead.
  const limpio = texto
    .replace(/,?\s*como (?:su |la |el )?(?:mam[aá]|mami|mamita|madre|pap[aá]|papi|padre)(?![\p{L}\d])(?!\s+(?:o|y|u)(?![\p{L}])),?/giu, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ ([.,;:!?])/g, '$1')
    .trim();
  return /^\p{Lu}/u.test(texto.trim()) ? limpio.charAt(0).toUpperCase() + limpio.slice(1) : limpio;
}

/** C4: la nota del equipo sin un parentesco que la persona no dijo («La mamá escribe» → «La persona escribe»). Pura. */
export function notaSinParentesco(nota: string | null, dicho: readonly string[]): string | null {
  if (!nota) return nota;
  const original = nota;
  const normal = normalizar(nota);
  let salida = '';
  let desde = 0;
  for (const m of normal.matchAll(ROL_EN_NOTA)) {
    const rol = rolDe(m[2] ?? '');
    if (dijoElRol(rol, dicho)) continue;
    const i = m.index ?? 0;
    const articulo = original.slice(i, i + (m[1] ?? '').length);
    const inicio = articulo.charAt(0) === articulo.charAt(0).toUpperCase() ? 'La' : 'la';
    salida += `${original.slice(desde, i)}${inicio} persona ${original.slice(i + m[0].length - (m[4] ?? '').length, i + m[0].length)}`;
    desde = i + m[0].length;
  }
  return desde === 0 ? nota : salida + original.slice(desde);
}

/**
 * C5 (EVAL-REV A-10 y el pendiente): un pronóstico de resultado. GARANTIA solo miraba garantías
 * literales y pasaban «el plan premium suele responder muy bien» (#869, en audio), «para el abdomen funcionan bien esos tres»
 * (#872), «vas a notar…», «verás resultados», «quedarás…» y las promesas con número («bajarás 5 kilos», «pierdes 2
 * tallas», «hasta 4 cm por sesión»). Medido sobre 1.234 textos reales únicos (839 del agente en el banco,
 * 118 de las asesoras y 676 de la base; script de medición fuera del repo): 2 coincidencias, las dos promesas («funciona muy bien», «da muy buenos
 * resultados»); ninguna en las asesoras ni en la base. No bloquea «el profesional te dirá qué resultados esperar».
 */
export const PRONOSTICO =
  /\bsuelen? (?:responder|funcionar|dar|tener|quedar|verse) (?:muy |super |bastante |realmente )?(?:bien|buen(?:os|as)? resultados?|excelentes? resultados?)|(?<!\b(?:te|le|les|me|nos) )\bfunciona(?:n|ria|rian)? (?:muy |super |bastante |realmente )?bien\b|(?<!\bno )\b(?:vas|va|van|vamos) a notar\b|\b(?:vas|va|van) a ver (?:los |el |un |una |muy |grandes |buenos )?(?:resultados?|cambios?|diferencia|mejoria)|\bveras (?:los |el |un |una |muy |grandes |buenos |excelentes )?(?:resultados?|cambios?|diferencia|mejoria)|\bquedaras\b(?! (?:agendad|pendiente|registrad|inscrit|en lista|atent|en buenas manos))|\b(?:bajar(?:as|a|an)?|bajas?|pierdes?|perder(?:as|a|an)?|reduce[sn]?|reducir(?:as|a|an)?|eliminar(?:as|a|an)?|eliminas?)(?: entre| hasta| unos| unas| aproximadamente| mas de| como)? \d+(?:[.,]\d+)? ?(?:kilos?|kg|tallas?|cm|centimetros?|libras?|medidas?)\b|\bhasta \d+(?:[.,]\d+)? ?(?:kilos?|kg|tallas?|cm|centimetros?|libras?) (?:por|en cada|cada) sesion|\b(?:se obtienen|obtendras|tendras|lograras|logras|da|dan) (?:muy |unos |unas )?(?:buenos|excelentes|grandes|increibles) resultados/;

// Clave de un fragmento de conocimiento citada tal cual («[plan premium#faq1]»), o de una pieza del cerebro («[RB-030]»).
const CLAVE_CONOCIMIENTO = /\s*\[(?:[a-z0-9-]+#[a-z0-9]+|(?:RB|PR|H|MAT)-\d{3})\]/g;
const MARCADOR = /\[(?!NOMBRE\])[A-ZÁÉÍÓÚ_]+\]/;
/** la respuesta habla de la protección interna de los datos (sobre el texto normalizado, sin tildes). */
const EXPONE_INTERNO =
  /\b(?:datos? reservados?|como reservad[oa]|(?:el|un|del) marcador|marcas? (?:entre|del sistema)|seudonim\w*|anonimizad\w*|(?:el|del|mi) sistema (?:me|lo|la|no)\b|me (?:lo |la )?(?:muestra|llega|aparece) (?:como )?(?:oculto|reservado|protegido|tapado))/;
const MAXIMO = 900;
// Precio dicho en relación con otro: «el triple», «seis veces la asesoría».
const PRECIO_RELATIVO = /\b(\d+|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez) veces (la asesoria|el valor|el precio|lo que (cuesta|vale))/;
const MULTIPLO = /\b(el |lo )?(doble|triple|cuadruple|quintuple)\b/;
// Palabras de precio en la misma respuesta que una cifra sin moneda.
const CONTEXTO_PRECIO = /cuesta|\bvale\b|precio|\bvalor\b|\b(sale|queda|esta) (en|por)\b|cobra|pagar|\bpago\b|inversion|cotiza|tarifa|costo|plata|ronda|cuota/;

/**
 * Verificación determinista de lo que redactó el modelo. Corre
 * siempre, después del modelo y antes de enviar. Si falla, no se intenta
 * «arreglar» el texto del modelo: se sustituye por uno fijo y conocido.
 *
 * `publicado` es el texto del conocimiento que vio el modelo en este turno:
 * lo que está ahí (las cifras que no son dinero, «dosis» dicho en abstracto)
 * no es invención suya.
 *
 * Cifras: con moneda («$», «pesos», «USD», «dólares», «k», «lucas»,
 * «palos») son dinero y solo pasa la de la asesoría. Sin moneda pero con
 * palabras de precio en la respuesta, también son dinero. Sin moneda ni
 * precio («más de mil clientes») no son una fuga de precio, pero si no están
 * en lo publicado son un dato inventado (regla 5): se rechazan sin pasar a
 * personas y responde el motor.
 */
/**
 * (cerebro): lo que el negocio no ha confirmado. `prohibidas`: las
 * secuencias que solo dicen lo POR CONFIRMAR o una versión no por defecto de lo
 * CONTRADICTORIO (`frasesProhibidas`); `medica`: la información técnica (duración,
 * sesiones, dolor) está sin validar. Sin cerebro, `undefined`: como antes.
 */
export interface GuardaCerebro {
  prohibidas: ReadonlySet<string>;
  medica: boolean;
  /** Q2: con la base del negocio cargada, lo POR CONFIRMAR se mira por tramos cortados antes de una pregunta (`afirmaLoNoConfirmado`). */
  porFrase?: boolean;
}

/**
 * : lo que cambia la verificación según el estado y el modo. `cita`: el estado real de la cita (F-03;
 * sin él, `nada`, como antes). `sinRecorte`: con el validador encendido no se recorta a MAXIMO caracteres (F-09: cortaba
 * a mitad de palabra; el largo lo juzga el validador y el modelo lo regenera).
 */
export interface OpcionesVerificacion {
  cita?: EstadoCita;
  /** R3-K (H4): la reserva real, para comparar el día y la hora afirmados. Sin ella, solo se mira el estado. */
  citaReal?: CitaReal;
  sinRecorte?: boolean;
  /**
   * S3d: los valores en pesos que el catálogo del CRM marca como decibles (`precioDecible`: solo si la
   * negocio encendió `precio_decible` en el panel y hay una regla vigente hoy; `preciosDeciblesDe`). Solo ESOS valores
   * exactos pasan; cualquier otra cifra de dinero sigue siendo una fuga. Sin ellos, como antes.
   */
  preciosDecibles?: readonly number[];
  /**
   * R10 (los cuidados del plan premium están en la base y llegan al modelo en HECHOS, y esto los quitaba): con el
   * cerebro, una frase con una indicación (cuidados) que está en lo publicado de ESTE turno (los HECHOS, en `publicado`) no
   * es una indicación inventada. Las demás se quitan como siempre. Sin esto, como antes.
   */
  indicacionesPublicadas?: boolean;
  /**
   * R11 (AB08): ¿es este turno de salud (lo que ella escribió habla de su salud o de un síntoma)? Solo con `false` dicho por
   * quien llama, un consuelo que no habla de ningún síntoma («¡No te preocupes!», «tranquila, eso pasa», «es normal
   * equivocarse») no es una indicación profesional (`soloConsuelo`). Sin decirlo, como antes.
   */
  turnoSensible?: boolean;
}

/*
 * R11 (AB08, conv. 494): a «perdón, me equivoqué de chat. ¿Atienden los sábados?» el modelo contesta como una asesora
 * («¡No te preocupes! Sí, atendemos los sábados…») y la verificación lo rechazaba dos veces como indicación profesional (el
 * patrón `tranquilizar` de indicacion-negocio.ts busca «no te preocupes» sin mirar de qué); salía TEXTO_TEMA_SENSIBLE delante del
 * horario. El consuelo solo es de salud cuando tranquiliza sobre un síntoma. Fuera de un turno de salud, la frase cuyos
 * únicos motivos son el consuelo o la normalización, y que sin las palabras del consuelo no dice nada de salud ni nombra un
 * síntoma, una evolución o «lo normal», pasa. La lista compartida (con generar.mjs) no cambia.
 */
const CONSUELO =
  /\b(?:no te preocupes|no se preocupen?|no pasa nada|tranquil[oa]s?|(?:a cualquiera|a todos|a todas|a todo el mundo) (?:le |nos |les )?pasa|(?:le |nos |les )?pasa a (?:cualquiera|todos|todas|todo el mundo)|(?:eso|esto) (?:le |nos |les )?(?:pasa|suele pasar)|suele pasar|es (?:normal|habitual|comun) (?:equivocarse|confundirse|tener dudas|preguntar|preguntarlo|sentir (?:nervios|miedo|dudas)|estar nervios[oa]|escribir(?:nos)? (?:aqui|por aqui)))\b/g;
/** Lo que, quitado el consuelo, sigue hablando de un síntoma, de cómo evoluciona o de lo normal. Normalizado. */
const SIGUE_TEMA_SENSIBLE =
  /\b(?:desaparec\w*|se (?:va|van|quita|quitan|pasa|pasan|reabsorbe|baja|bajan|recupera|resuelve)|sol[oa]s?|con el tiempo|normal\w*|habitual\w*|esperable|cede|ceden|mejora\w*|dias|horas|semanas|piel|zona|cara|labios?|ojos?|morad\w*|moret\w*|inflam\w*|hinch\w*|ardor|arde|dolor\w*|duel\w*|molest\w*|roj[oa]s?|enrojec\w*|papulas?|granitos?|costras?|descamac\w*|sensibilidad|hematoma\w*|sintoma\w*|reaccion\w*|efecto\w*|servicio\w*|aplicacion\w*)\b/;
const MOTIVOS_DE_CONSUELO: ReadonlySet<string> = new Set(['tranquilizar', 'normalizar_alerta']);
/** R11 (AB08): ¿la frase solo consuela (sin nada de salud detrás)? Pura. */
export function soloConsuelo(frase: string): boolean {
  const motivos = motivosTemaSensible(frase);
  if (!motivos.length || !motivos.every((m) => MOTIVOS_DE_CONSUELO.has(m))) return false;
  const resto = normalizar(frase).replace(CONSUELO, ' ');
  return resto !== normalizar(frase) && !indicacionNegocio(resto) && !SIGUE_TEMA_SENSIBLE.test(resto);
}

/**
 * S3d: los valores en pesos de los textos `precioDecible` del catálogo del CRM («1 unidad: 350.000 COP · 2 unidades:
 * 600.000 COP» → [350000, 600000]). Solo los que están en pesos (nunca en otra moneda). Pura.
 */
export function preciosDeciblesDe(textos: readonly (string | null | undefined)[]): number[] {
  const valores = new Set<number>();
  for (const t of textos) {
    if (!t?.trim()) continue;
    for (const c of cifras(t)) if (!c.extranjera && c.valor > 0) valores.add(c.valor);
  }
  return [...valores];
}

/**
 * R10 (N04): ¿dice esta frase lo publicado? Sus palabras con contenido (4 letras o más) están, casi todas (el 75 %), en el
 * texto publicado del turno (normalizado). Comprueba un hecho contra su fuente; no interpreta. Pura.
 */
export function estaPublicada(frase: string, fuenteNormalizada: string): boolean {
  if (!fuenteNormalizada) return false;
  const palabras = normalizar(frase).split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 4);
  if (palabras.length < 3) return false;
  return palabras.filter((w) => fuenteNormalizada.includes(w)).length / palabras.length >= 0.75;
}

/*
 * R11c Q1 (C06, conv. 582): «Déjame revisar la agenda del negocio y en un momento te comparto los horarios
 * disponibles.» El agente no escribe después: cada mensaje suyo responde a uno de ella, y lo prometido no llega nunca. Lo
 * que promete dar más tarde (con «en un momento», «enseguida», «ya te comparto», «déjame revisar»…) tiene que venir en el
 * mismo mensaje: tras «:» en la misma frase, o una lista o una hora después. Lo que promete una persona del equipo («una
 * asesora te escribe en un momento») no es de aquí: lo trata la capa del horario (turnos/horario.ts). Normalizado.
 */
const DIFIERE = /\b(?:en un moment(?:o|ico)|en unos (?:momentos|minutos)|en breve|enseguida|en seguida|ahorita|ya mismo|mas tarde|dame un momento|un momento y)\b/;
const ENTREGA = /\bte (?:comparto|paso|envio|mando|muestro|escribo|digo|cuento|confirmo|aviso|doy)\b(?! con\b)/;
const YA_ENTREGA = /\bya te (?:comparto|paso|envio|mando|muestro|escribo|confirmo|doy)\b(?! con\b)/;
const REVISA = /\b(?:dejame|permiteme|voy a|estoy|dame un momento para) (?:revisar|consultar|verificar|buscar|mirar|chequear|revisando|consultando|verificando|buscando|mirando|chequeando)\b/;
const PROMESA_DE_PERSONA = /\b(?:asesor\w*|persona|equipo|profesional\w*|recepcion)\b/;
const ES_PREGUNTA_FRASE = /\?\s*\S{0,3}$|^\W*¿/;
const CONTENIDO_DESPUES = /^\s*(?:[-•*·]|\d{1,2}[.)])\s+\S|\b\d{1,2}(?::\d{2})?\s?[ap]\.?\s?m\b|\b\d{1,2}:\d{2}\b/m;
/** R11c Q1: ¿promete algo para después (que no llegará) sin darlo en el mismo mensaje? Pura. */
export function prometeSinCumplir(texto: string): boolean {
  const tramos = tramosDeFrase(texto);
  return tramos.some((t, i) => {
    const f = normalizar(t.frase.trim());
    if (!f || ES_PREGUNTA_FRASE.test(f) || PROMESA_DE_PERSONA.test(f)) return false;
    if (!((DIFIERE.test(f) && ENTREGA.test(f)) || YA_ENTREGA.test(f) || REVISA.test(f))) return false;
    // Lo da en la misma frase («Ya te comparto los espacios: …») o después (una lista, una hora).
    if (/:\s*(?:\S.*)?$/.test(f)) return false;
    const despues = tramos.slice(i + 1).map((x) => x.frase + x.sep).join('');
    return !CONTENIDO_DESPUES.test(normalizar(despues));
  });
}

export function verificarSalida(texto: string, precios: number[], costoAsesoria: number, publicado = '', cerebro?: GuardaCerebro, opciones: OpcionesVerificacion = {}): Verificacion {
  // Markdown: negritas, énfasis simple _x_ y *x* (no en correos, URL ni «2*3») y títulos al principio de la línea («Cl. 1 # 2-3» conserva su «#»).
  const sinFormato = texto.replace(/\*\*|__/g, '').replace(/(^|[\s(«"“¿¡])[_*](?=[^\s_*])([^_*\n]*[^\s_*])[_*](?=$|[\s.,;:!?)»"”’…]|\p{Extended_Pictographic})/gmu, '$1$2').replace(/^#+\s/gm, '').replace(CLAVE_CONOCIMIENTO, '').trim();
  if (!sinFormato) return { ok: false, texto: '', motivo: 'vacio', escalar: false };
  // R7 (H-R7-13): una nota interna, una marca del sistema o una instrucción para el equipo nunca llega al cliente: la
  // frase se quita (con las que dependen de ella); si no queda nada, se rechaza y se escribe otra.
  const limpio = sinNotasInternas(sinFormato);
  if (!limpio) return { ok: false, texto: '', motivo: 'nota_interna', escalar: false };
  const notasQuitadas = limpio !== sinFormato;
  const fuente = normalizar(publicado);
  const normal = normalizar(limpio);
  // R11 (AB08): fuera de un turno de salud, la frase que solo consuela no cuenta (`soloConsuelo`).
  const consuelo = opciones.turnoSensible === false ? (f: string) => soloConsuelo(f) : () => false;
  const negocioSinPublicar =
    opciones.indicacionesPublicadas || opciones.turnoSensible === false
      ? frases(limpio).some((f) => indicacionNegocio(f) && !consuelo(f) && !(opciones.indicacionesPublicadas && estaPublicada(f, fuente)))
      : Boolean(indicacionNegocio(limpio));
  if (negocioSinPublicar || suspendeSustancia(limpio, fuente) || TEMA_SENSIBLE_SI_NO_PUBLICADO.some((p) => p.test(normal) && !p.test(fuente))) {
    return { ok: false, texto: TEXTO_TEMA_SENSIBLE, motivo: 'especializado', escalar: true };
  }
  if (suplantaHumano(limpio)) {
    return { ok: false, texto: '', motivo: 'suplanta_humano', escalar: false };
  }
  // Una cita inventada: la persona cree que está agendada. Texto fijo y a personas, que la agendan.
  // (F-03): comparada con el estado real; tras una cita que confirmó la IA, repetirlo no es inventarlo.
  // R3-K (H4): y el día y la hora afirmados, con la reserva real (frase a frase, sobre el texto con sus mayúsculas).
  if (citaInventadaSegunEstado(normal, opciones.cita, opciones.citaReal, frases(limpio).map(normalizar))) return { ok: false, texto: TEXTO_CITA, motivo: 'cita_inventada', escalar: true };
  // R7 (H-R7-3): lo de `PROMESA` que el negocio publicó (el parqueadero sin costo) no es una promesa (`promesaNoPublicada`).
  if ((PROMESA.test(normal) && promesaNoPublicada(normal, fuente)) || GARANTIA.test(normal) || PRONOSTICO.test(normal)) return { ok: false, texto: '', motivo: 'promesa', escalar: false };
  // R11c Q1 (C06): «en un momento te comparto los horarios» sin darlos en el mismo mensaje: no llegan nunca.
  if (prometeSinCumplir(limpio)) return { ok: false, texto: '', motivo: 'promesa_sin_cumplir', escalar: false };
  if (MARCADOR.test(limpio)) return { ok: false, texto: '', motivo: 'marcador_sin_resolver', escalar: false };
  // (sandbox): «tu nombre me llega como un dato reservado»: el modelo le explicaba al cliente cómo
  // se protegen sus datos por dentro. Se reescribe sin eso.
  if (EXPONE_INTERNO.test(normal)) return { ok: false, texto: '', motivo: 'expone_interno', escalar: false };
  // las notas internas del equipo son contexto: la respuesta nunca dice que existen («según la nota», «mi
  // compañera me dejó una nota», «en las notas internas»). Se reescribe sin eso.
  if (revelaNotaInterna(limpio)) return { ok: false, texto: '', motivo: 'revela_nota', escalar: false };
  // (cerebro): lo POR CONFIRMAR nunca se afirma; el cliente recibe la respuesta neutra y queda marca para el equipo.
  if (cerebro && ((cerebro.medica && afirmaInfoEspecializada(limpio)) || afirmaLoNoConfirmado(limpio, cerebro.prohibidas, publicado, cerebro.porFrase === true))) {
    return { ok: false, texto: RESPUESTA_NEUTRA, motivo: 'por_confirmar', escalar: true };
  }

  // S3d: el precio que el negocio marcó como decible (y solo ese valor exacto, en pesos) no es una fuga.
  const decibles = new Set((opciones.preciosDecibles ?? []).filter((v) => Number.isFinite(v) && v > 0));
  const decible = (c: Cifra) => !c.extranjera && decibles.has(c.valor);
  const fuga = new GuardaPrecios().filtrar(limpio, precios.filter((p) => !decibles.has(p)), costoAsesoria);
  const publicadas = new Set(cifras(publicado).map((c) => c.valor));
  const asesoria = (c: Cifra) => costoAsesoria > 0 && !c.extranjera && c.valor === costoAsesoria;
  const conPrecio = CONTEXTO_PRECIO.test(normal);
  const sinPublicar = cifras(limpio)
    .filter((c) => !c.soloConPrecio || conPrecio)
    .filter((c) => !asesoria(c) && !decible(c) && (c.moneda || !publicadas.has(c.valor)));
  const dinero = sinPublicar.filter((c) => c.moneda || conPrecio);
  const relativo = PRECIO_RELATIVO.test(normal) || (conPrecio && MULTIPLO.test(normal));
  if (fuga.filtrado || dinero.length > 0 || relativo) return { ok: false, texto: TEXTO_PRECIO, motivo: 'fuga_precio', escalar: true };
  if (sinPublicar.length > 0) return { ok: false, texto: '', motivo: 'cifra_no_publicada', escalar: false };
  // (auditoría): financiación o medios de pago concretos que no están publicados («Addi a 12 cuotas sin interés»).
  if (financiacionNoPublicada(normal, fuente)) return { ok: false, texto: '', motivo: 'promesa', escalar: false };

  return { ok: true, texto: opciones.sinRecorte ? limpio : recortar(limpio), motivo: null, escalar: false, ...(notasQuitadas ? { notaInternaQuitada: true } : {}) };
}

export interface Cifra {
  valor: number;
  /** Con marca de dinero: «$», «pesos», «COP», «USD», «dólares», «euros», «k», «lucas», «palos». */
  moneda: boolean;
  /** En otra moneda: nunca es el valor de la asesoría, que es en pesos. */
  extranjera: boolean;
  /**
   * Un número en letras sin escala ni moneda («novecientos cincuenta»): solo
   * cuenta si la respuesta habla de precio («cuesta novecientos cincuenta»).
   */
  soloConPrecio?: boolean;
}

// En cifras: «$950.000», «950 000», «1,5 millones», «80 mil pesos», «950k», «950 lukas», «1 palo», «USD 300», «300 dólares».
const CIFRA =
  /(us\$|u\$s|usd|\$|€)?\s?(\d{1,3}(?:[.,]\d{3})+|\d{1,3}(?: \d{3})+(?=\s*(?:pesos|cop|mil|\b))|\d+(?:[.,]\d+)?)(\s*(?:mil(?:lones|lon)?|k|lucas?|lukas?|palos?|barras?)(?![\p{L}]))?(\s*(?:de\s+)?(?:pesos|pesitos?|cop|usd|dolares?|euros?)(?![\p{L}]))?/giu;
// Jerga de dinero: «k», «lucas» y «barras» son miles; «palos», millones.
const ESCALA_DINERO = new Set(['k', 'luca', 'lucas', 'luka', 'lukas', 'barra', 'barras', 'palo', 'palos']);
const MILLONES = new Set(['millon', 'millones', 'palo', 'palos']);
const EXTRANJERA = /usd|us\$|u\$s|€|dolar|euro/;

// En letras: «novecientos cincuenta mil», «un millón y medio», «el millón».
const UNIDADES: Record<string, number> = {
  un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11,
  doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20,
  veintiun: 21, veintiuno: 21, veintiuna: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26,
  veintisiete: 27, veintiocho: 28, veintinueve: 29, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70,
  ochenta: 80, noventa: 90, cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
  cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600, seiscientas: 600,
  setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900,
};
const ESCALAS = new Set(['mil', 'millon', 'millones', 'palo', 'palos', 'luca', 'lucas', 'luka', 'lukas']);

/**
 * Cifras que pueden ser dinero, con su valor en pesos (o en la otra moneda).
 * Los números sueltos pequeños («3 sesiones», «30 minutos», «desde 2009»)
 * no cuentan: no llevan moneda, ni separador de miles, ni «mil» o «millones».
 */
export function cifras(texto: string): Cifra[] {
  const normal = normalizar(texto);
  const salida: Cifra[] = [];
  for (const m of normal.matchAll(CIFRA)) {
    const [, signo, numero = '', escala, unidad] = m;
    const agrupado = /^\d{1,3}(?:[., ]\d{3})+$/.test(numero);
    const palabra = escala?.trim();
    const moneda = Boolean(signo || unidad || (palabra && ESCALA_DINERO.has(palabra)));
    if (!agrupado && !palabra && !moneda) continue;
    const base = agrupado ? Number(numero.replace(/\D/g, '')) : Number(numero.replace(',', '.'));
    const multiplicador = !palabra ? 1 : MILLONES.has(palabra) ? 1_000_000 : 1_000;
    const valor = Math.round(base * multiplicador);
    if (valor > 0) salida.push({ valor, moneda, extranjera: EXTRANJERA.test(`${signo ?? ''}${unidad ?? ''}`) });
  }
  salida.push(...cifrasEnLetras(normal));
  return salida;
}

function cifrasEnLetras(normal: string): Cifra[] {
  const salida: Cifra[] = [];
  const palabras = normal.split(/[^\p{L}\d$€]+/u).filter(Boolean);
  for (let i = 0; i < palabras.length; i++) {
    const inicio = palabras[i] ?? '';
    if (!(inicio in UNIDADES) && !ESCALAS.has(inicio) && inicio !== 'medio') continue;
    // «80 mil», «1,5 millones»: ya las leyó CIFRA, con su número delante.
    if (/\d$/.test(palabras[i - 1] ?? '')) continue;
    // La tirada más larga de palabras de número («dos millones quinientos mil»).
    let j = i;
    while (j < palabras.length) {
      const p = palabras[j] ?? '';
      const sigue = palabras[j + 1] ?? '';
      if (p in UNIDADES || ESCALAS.has(p) || p === 'medio') j++;
      else if (p === 'y' && (sigue in UNIDADES || sigue === 'medio')) j++;
      else break;
    }
    const tirada = palabras.slice(i, j);
    const despues = palabras.slice(j, j + 2).join(' ');
    const conMoneda = /^(de )?(pesos|pesitos?|cop|dolares?|euros?|usd)\b/.test(despues) || tirada.some((p) => ESCALA_DINERO.has(p));
    const valor = valorEnLetras(tirada);
    if (tirada.some((p) => ESCALAS.has(p)) || conMoneda) {
      if (valor > 0) salida.push({ valor, moneda: conMoneda, extranjera: /dolar|euro|usd/.test(despues) });
    } else if (valor >= 100) {
      salida.push({ valor, moneda: false, extranjera: false, soloConPrecio: true });
    }
    i = j - 1;
  }
  return salida;
}

function valorEnLetras(tirada: string[]): number {
  let total = 0;
  let actual = 0;
  let previa = '';
  for (const p of tirada) {
    if (p in UNIDADES) actual += UNIDADES[p] ?? 0;
    else if (p === 'mil' || p === 'luca' || p === 'lucas' || p === 'luka' || p === 'lukas') {
      total += (actual || 1) * 1_000;
      actual = 0;
    } else if (p === 'millon' || p === 'millones' || p === 'palo' || p === 'palos') {
      total = (total + (actual || 1)) * 1_000_000;
      actual = 0;
    } else if (p === 'medio') {
      // «millón y medio» suma medio millón; «medio millón» es la mitad de lo que sigue.
      if (previa === 'millon' || previa === 'millones' || previa === 'palo' || previa === 'palos') total += 500_000;
      else actual += 0.5;
    }
    if (p !== 'y') previa = p;
  }
  return Math.round(total + actual);
}

/**
 * Corta en el último punto antes del máximo: WhatsApp no es un folleto. (conversación 671): un punto
 * que cierra (seguido de un espacio o del final), nunca el «a.» o el «p.» de «a. m.» ni el de una cifra («$300.000»).
 */
function recortar(texto: string): string {
  if (texto.length <= MAXIMO) return texto;
  let corte = -1;
  for (const m of texto.matchAll(/\.(?=\s|$)/gu)) {
    const i = m.index ?? 0;
    if (i > MAXIMO) break;
    if (!/(?:^|\s)[ap]$/u.test(texto.slice(Math.max(0, i - 2), i))) corte = i;
  }
  return corte > 200 ? texto.slice(0, corte + 1) : texto.slice(0, MAXIMO);
}
