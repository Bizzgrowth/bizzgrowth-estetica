/*
 * (auditoría de conversaciones reales): señales de PALABRAS para las fallas medidas. Ninguna
 * responde ni pasa a nadie por su cuenta: orientan al modelo (los avisos del turno, `cerebro/avisos-turno.ts`), cambian lo
 * que devuelve una herramienta una sola vez por turno o quitan un texto fijo que no corresponde. Todas puras, sobre el texto
 * normalizado (`normalizar`: sin tildes y en minúscula).
 *
 *  · E2 `pideVirtualOEstaFuera`: vive fuera de la ciudad o pide una videollamada.
 *  · E4 `preguntaMediosDePago` y `hablaDeUnPagoHecho`: preguntar cómo se paga no es un pago.
 *  · E5 `hablaDeAudios`: pide hablar por audio o dice que mandó uno.
 *  · E6 `loDejaParaDespues`, `pideLaOtraSemana`, `lunesDeLaOtraSemana` y `pideVerHorariosOtraVez`.
 */
import { enZonaNegocio, sumarDias } from './agenda-tiempo';

const CIUDADES_FUERA =
  'medellin|cali|barranquilla|cartagena|bucaramanga|pereira|manizales|ibague|villavicencio|cucuta|santa marta|pasto|tunja|armenia|monteria|valledupar|popayan|sincelejo|riohacha|yopal|florencia|quibdo|leticia|duitama|sogamoso|palmira|tulua|buenaventura|envigado|bello|itagui|rionegro|barrancabermeja|girardot|fusagasuga|zipaquira|' +
  'antioquia|valle del cauca|atlantico|bolivar|santander|norte de santander|boyaca|tolima|huila|meta|caldas|risaralda|quindio|narino|cauca|cordoba|cesar|sucre|la guajira|casanare|caqueta|choco|putumayo|amazonas|san andres|arauca|' +
  'estados unidos|usa|miami|nueva york|new york|espana|madrid|mexico|panama|venezuela|ecuador|peru|chile|argentina|canada|europa|italia|alemania|francia|inglaterra|londres|aruba|curazao';
const FUERA_O_VIRTUAL = new RegExp(
  [
    String.raw`\b(?:asesoria|consulta|cita|atencion|asesoria)(?: \w+){0,3} (?:virtual(?:es|mente)?|en linea|online|a distancia|por (?:video ?llamada|zoom|meet|teams|camara))\b`,
    String.raw`\b(?:virtual(?:es|mente)?|video ?llamadas?|videoconsulta|teleconsulta|telemedicina|por zoom|por meet)\b`,
    String.raw`\bno (?:vivo|estoy|resido|me encuentro|soy) (?:en|de) (?:la ciudad|colombia|el pais)\b`,
    String.raw`\b(?:fuera de (?:la ciudad|colombia|el pais)|(?:en|de|desde) (?:otra ciudad|otro pais|el exterior|el extranjero)|vivo lejos)\b`,
    String.raw`\b(?:soy|vivo|estoy|resido|vengo|somos|viajo|vivimos|estamos|escribo|me encuentro|radicad[oa]) (?:aca |aqui )?(?:de|en|desde) (?:el |la )?(?:${CIUDADES_FUERA})\b`,
    String.raw`^\s*(?:desde |de |en )?(?:el |la )?(?:${CIUDADES_FUERA})\s*[.!]?\s*$`,
  ].join('|'),
);
/**
 * E2: ¿dice que vive o está fuera de la ciudad (una ciudad, un departamento o un país, o solo el nombre de la ciudad como
 * respuesta), o pide una asesoría virtual o por videollamada? «Asistente virtual» no cuenta. Sobre lo normalizado. Pura.
 */
export function pideVirtualOEstaFuera(textoNormalizado: string): boolean {
  return textoNormalizado
    .replace(/\basistentes? virtual(?:es)?\b/g, ' ')
    .split(/\n+/)
    .some((linea) => FUERA_O_VIRTUAL.test(linea));
}

const MEDIOS_DE_PAGO = new RegExp(
  [
    String.raw`\b(?:medios?|formas?|metodos?|modos?|opciones|maneras?) (?:de|para) (?:pago|pagos|pagar|cancelar)\b`,
    String.raw`\bcomo (?:se |lo |la |le )?(?:paga|pago|pagan|pagaria|cancela|cancelo|puedo pagar|podria pagar|se puede pagar|hago (?:el|para el) pago|seria el pago|es el pago|realizo el pago)\b`,
    String.raw`\b(?:reciben|aceptan|manejan|tienen|puedo pagar con|se puede pagar con|pagar con|pago con|puede ser con|recibes|aceptas) (?:pago con |pagos con |pagos por |pago por )?(?:la |el )?(?:tarjetas?|efectivo|nequi|daviplata|transferencias?|pse|credito|debito|datafono|bancolombia|mercado ?pago|consignacion)\b`,
    String.raw`\b(?:donde|a donde|a que cuenta|por donde|por que medio) (?:se )?(?:pago|paga|pagan|consigno|consigna|transfiero|transfiere|hago el pago|puedo pagar)\b`,
    String.raw`\b(?:se paga|el pago es|toca pagar|hay que pagar|se cancela) (?:alla|en el negocio|antes|por adelantado|el mismo dia|en efectivo|con tarjeta)\b`,
  ].join('|'),
);
/** E4: ¿pregunta por los medios de pago (cómo, con qué o dónde se paga)? Sobre lo normalizado. Pura. */
export function preguntaMediosDePago(textoNormalizado: string): boolean {
  return MEDIOS_DE_PAGO.test(textoNormalizado);
}

const PAGO_HECHO =
  /\bya (?:lo |la |les |te |le )?(?:pague|cancele|consigne|transferi|abone|hice (?:el|la|un|una) (?:pago|transferencia|consignacion|abono))\b|\b(?:comprobante|soporte|recibo|voucher|pantallazo|captura)\b|\b(?:saldo|devolucion|devuelv\w*|reembols\w*|reintegr\w*|me cobraron|me descontaron|cobro doble|doble cobro|me debitaron|factura\w*)\b|\b(?:acabo de|termine de) (?:pagar|transferir|consignar|hacer (?:el|la) (?:pago|transferencia|consignacion))\b|\bno (?:me )?(?:aparece|sale|llega|llego|reflej\w*|deja pagar|pasa (?:el|la) (?:pago|tarjeta))\b/;
/** E4: ¿habla de un pago que ya hizo, de un comprobante, de un saldo, de una devolución o de un cobro? Eso sí es de una persona. Pura. */
export function hablaDeUnPagoHecho(textoNormalizado: string): boolean {
  return PAGO_HECHO.test(textoNormalizado);
}

const AUDIOS =
  /\b(?:audios?|notas? de voz|mensajes? de voz|grabacion(?:es)?|por voz|hablad[oa]|escuchaste|escuchas|me escuchas|oiste|me oyes|llamada|llamar(?:te|me|nos)?|videollamada)\b/;
/** E5: ¿habla de audios o notas de voz (pide hablar por audio, dice que mandó uno, pregunta si la escuchan)? Pura. */
export function hablaDeAudios(textoNormalizado: string): boolean {
  return AUDIOS.test(textoNormalizado);
}

const PARA_DESPUES = new RegExp(
  [
    String.raw`\byo (?:l[aeo]s? |te |me )?(?:llamo|escribo|aviso|confirmo|contacto|comunico|busco|marco)\b`,
    String.raw`\b(?:ya|luego|despues|mas tarde) (?:l[aeo]s? |te )(?:llamo|escribo|aviso|confirmo|digo|comento|cuento)\b`,
    String.raw`\b(?:l[aeo]s?|te) (?:llamo|escribo|aviso|confirmo|contacto|estare (?:llamando|escribiendo|avisando)|vuelvo a escribir)\b`,
    String.raw`\b(?:despues|luego|mas tarde|mas adelante|otro dia|en estos dias|en otro momento) (?:l[aeo]s? |te |me )?(?:llamo|escribo|aviso|confirmo|comunico|agendo|miro|reviso|digo)\b`,
    String.raw`\b(?:lo|la) (?:voy a pensar|pienso|pensare|consulto|voy a consultar|reviso|voy a revisar|miro|voy a mirar)\b`,
    String.raw`\b(?:dejame|deja|dejeme|deje) (?:lo )?(?:pienso|pensar(?:lo)?|consulto|consultar(?:lo)?|reviso|revisar(?:lo)?|miro|organizo|cuadro)\b`,
    String.raw`\b(?:cuando|apenas) (?:pueda|tenga (?:tiempo|plata|el dinero)|sepa|cuadre|me organice|este en la ciudad|vaya a la ciudad|llegue) (?:l[aeo]s? |te |me )?(?:llamo|escribo|aviso|confirmo|comunico|agendo)\b`,
  ].join('|'),
);
/** E6: ¿dice que lo deja para después o que ella llama o escribe («yo llamo», «después les aviso», «lo voy a pensar»)? Pura. */
export function loDejaParaDespues(textoNormalizado: string): boolean {
  return PARA_DESPUES.test(textoNormalizado);
}

const OTRA_SEMANA = /\b(?:(?:la|para la|en la|de la) (?:otra|proxima|siguiente) semana|semana (?:que viene|entrante|proxima|siguiente)|(?:otra|proxima|siguiente) semana)\b/;
const OTRA_SEMANA_NEGADA = /\bno\b[^.?!\n]{0,30}\b(?:otra|proxima|siguiente) semana\b|\b(?:otra|proxima|siguiente) semana\b[^.?!\n]{0,12}\bno\b/;
/**
 * E6: ¿pide «la otra semana» (la próxima, la que viene) como cuándo puede? No si lo niega («la otra semana no puedo»). Sobre lo
 * normalizado. Pura.
 */
export function pideLaOtraSemana(textoNormalizado: string): boolean {
  return OTRA_SEMANA.test(textoNormalizado) && !OTRA_SEMANA_NEGADA.test(textoNormalizado);
}

/** E6: el lunes de la semana siguiente a `ahora` (la ciudad), AAAA-MM-DD. Un domingo, el lunes de mañana. Pura. */
export function lunesDeLaOtraSemana(ahora: Date): string {
  const hoy = enZonaNegocio(ahora).fecha;
  const dia = new Date(`${hoy}T12:00:00Z`).getUTCDay(); // 0 domingo … 6 sábado
  return sumarDias(hoy, dia === 0 ? 1 : 8 - dia);
}

const VER_OTRA_VEZ =
  /\b(?:cuales|que) (?:eran|fueron|me dijiste|me diste|me mandaste|tenias)\b|\b(?:repite|repiteme|repetirme|me (?:los|las) repites|recuerdame|me recuerdas|otra vez (?:los|las) (?:horarios|opciones|horas)|(?:los|las) (?:horarios|opciones|horas) (?:otra vez|de nuevo|que me (?:diste|dijiste|mandaste)))\b/;
/** E6: ¿pide que le vuelvan a mostrar los horarios que ya le dieron («¿cuáles eran?», «me los repites»)? Pura. */
export function pideVerHorariosOtraVez(textoNormalizado: string): boolean {
  return VER_OTRA_VEZ.test(textoNormalizado);
}

/**
 * revisión de conversaciones reales (muchas personas preguntaron por una campaña y la IA les dijo
 * «hoy no hay ninguna promoción vigente»): ¿pregunta por una promoción, un descuento, una campaña o un código? Las campañas de
 * el negocio salen por fuera del CRM (plantillas propias), así que no saber de una NO quiere decir que no exista. A propósito
 * ancha: de más, solo pasa al equipo una pregunta que igual le tocaba. Sobre lo normalizado. Pura.
 */
const PROMOCION = new RegExp(
  [
    String.raw`\bpromo(?:s|cion|ciones)?\b`,
    String.raw`\bdescuentos?\b`,
    String.raw`\bblack ?(?:days?|friday|week|weekend)\b|\bcyber ?(?:monday|days?|lunes)\b`,
    String.raw`\bcampanas?\b`,
    String.raw`\bofertas?\b|\brebajas?\b|\bcupon(?:es)?\b`,
    String.raw`\b(?:2|dos) ?(?:x|por) ?(?:1|uno)\b`,
    String.raw`\b\d{1,2} ?(?:%|por ?ciento)`,
    String.raw`\bcodigo (?:de )?(?:descuento|promo\w*|obsequio|regalo|referido)\b|\b(?:tengo|traigo|me dieron|me llego) (?:un|el|este|mi) codigo\b|\bmi codigo\b`,
  ].join('|'),
);
export function preguntaPorPromocion(textoNormalizado: string): boolean {
  return PROMOCION.test(textoNormalizado);
}

/**
 * Revisión (la 4674: vive en España y la IA le dio el 123 de Colombia): ¿dice que vive o está fuera de Colombia?
 * Para no darle el 123 ni la Línea 106 (son de Colombia) sino el número de emergencias del país donde está. Sobre lo
 * normalizado. Pura. (noche): también en inglés («I live in Miami», «outside Colombia»).
 */
const EN_EL_EXTERIOR = new RegExp(
  [
    String.raw`\b(?:fuera del pais|fuera de colombia|en el exterior|en otro pais|no estoy en colombia|no vivo en colombia)\b`,
    String.raw`\b(?:vivo|estoy|resido|me encuentro|ando) (?:en|por) (?:espana|madrid|barcelona|valencia|estados unidos|usa|eeuu|miami|orlando|nueva york|new york|houston|mexico|chile|santiago de chile|peru|lima|ecuador|quito|guayaquil|venezuela|caracas|panama|argentina|buenos aires|canada|toronto|italia|francia|paris|alemania|londres|inglaterra|reino unido|aruba|curazao|costa rica|republica dominicana|puerto rico|suiza|holanda|portugal|australia)\b`,
    String.raw`\b(?:outside (?:of )?colombia|not in colombia|i live abroad|(?:i live|i'm|im|i am|i'm living|i am living) (?:in|at) (?:the )?(?:us|usa|united states|states|spain|madrid|canada|toronto|mexico|uk|england|london|germany|france|paris|italy|australia|miami|orlando|new york|houston|chile|peru|ecuador|panama|argentina|aruba|curacao|puerto rico))\b`,
  ].join('|'),
);
/**
 * Las líneas de emergencia y de ayuda de los textos fijos (123 y Línea 106) son las de Colombia: solo se dan cuando el
 * negocio configura `PAIS_FESTIVOS=CO` (el valor por defecto). Con otro país (o «ninguno») no se da ninguna: el texto
 * remite al número de emergencias del país de la persona.
 */
export const LINEAS_DEL_PAIS_DEL_NEGOCIO: boolean = (process.env.PAIS_FESTIVOS?.trim().toUpperCase() || 'CO') === 'CO';
export function estaEnElExterior(textoNormalizado: string): boolean {
  return !LINEAS_DEL_PAIS_DEL_NEGOCIO || EN_EL_EXTERIOR.test(textoNormalizado);
}

/** lo que reemplaza al 123 y a la Línea 106 fuera de Colombia. */
export const EMERGENCIAS_DEL_PAIS = 'el número de emergencias del país donde estás';
export const AYUDA_DEL_PAIS = 'la línea de ayuda en salud mental del país donde estás';

/** El texto sin el 123 de Colombia («llama al 123» → «llama al número de emergencias del país donde estás»). Pura. */
export function sinNumeroDeColombia(texto: string): string {
  return texto
    .replace(/\b(llame|marque) al 123\b/gi, '$1 al número de emergencias del país donde está')
    .replace(/\bal 123\b/g, 'al número de emergencias del país donde estás')
    .replace(/\bel 123\b/g, EMERGENCIAS_DEL_PAIS)
    .replace(/\bcall 123\b/gi, 'call the emergency number of the country where you are');
}

/**
 * (noche): el texto sin las líneas de Colombia, también el de una crisis: el 123 como arriba y la Línea 106
 * (solo es de Colombia, y su «gratis y a cualquier hora» no vale afuera) por la línea de ayuda del país donde está. Pura.
 */
export function sinLineasDeColombia(texto: string): string {
  return sinNumeroDeColombia(texto)
    .replace(/,?\s*gratis y a cualquier hora,\s*(llama a|llame a|está) la L[íi]nea 106\b/gi, (_t, verbo: string) => {
      const v = verbo.toLowerCase();
      return v === 'llame a' ? ', busque la línea de ayuda en salud mental del país donde está' : v === 'llama a' ? `, busca ${AYUDA_DEL_PAIS}` : `, está ${AYUDA_DEL_PAIS}`;
    })
    .replace(/,?\s*free and at any time,\s*call L[íi]nea 106\b/gi, ', call the mental health helpline of the country where you are')
    .replace(/\bcall L[íi]nea 106\b/gi, 'call the mental health helpline of the country where you are')
    .replace(/\b(?:la\s+)?L[íi]nea\s+106\b|\bla 106\b/gi, AYUDA_DEL_PAIS);
}

/** El texto con las líneas de emergencia del país del negocio: con `PAIS_FESTIVOS=CO` (por defecto) queda igual; con otro, sin el 123 ni la Línea 106. Pura. */
export function localizarLineas(texto: string): string {
  return LINEAS_DEL_PAIS_DEL_NEGOCIO ? texto : sinLineasDeColombia(texto);
}
