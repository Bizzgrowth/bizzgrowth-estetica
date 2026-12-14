/**
 * lo que pide el cliente sobre los audios. «No me mandes
 * audios» → sin voz en esa conversación; «mándame un audio» → la siguiente respuesta con contenido va en voz. Puro (lo
 * usan el motor, para el acuse, y CasosTurno, para la voz). También en inglés.
 */
const SIN_AUDIOS =
  /\bno (?:me )?(?:mandes|mande|envies|envie|manden|envien|pongas|ponga|mandar|enviar)(?: mas| tantos| mas)? (?:audios?|notas? de voz|mensajes? de voz)\b|\b(?:sin|nada de|no quiero|no mas) (?:audios?|notas? de voz)\b|\bno (?:puedo|me gusta|me gustan|alcanzo a) (?:escuchar|oir) (?:audios?|notas? de voz)?|\bsolo (?:por )?(?:texto|escrito|mensajes? escritos?)\b|\bprefiero (?:por )?(?:texto|escrito|que me escribas|leer|mensajes? escritos?)\b|\bmejor (?:por )?(?:escrito|texto)\b|\b(?:no|don.?t|do not) send (?:me )?(?:audios?|voice (?:notes?|messages?))\b|\b(?:text|texts) only\b|\bno (?:audios?|voice notes?)\b/;
const PIDE_AUDIO =
  /\b(?:mandame|enviame|mandeme|envieme|me (?:puedes|podrias|puede|podria|pueden) (?:mandar|enviar)|me mandas|me envias|quiero|prefiero) (?:un |una |los |las )?(?:audios?|notas? de voz|mensajes? de voz)\b|\b(?:explicame|dime|cuentame|respondeme|contestame) (?:eso )?(?:en|por|con) (?:un |una )?(?:audio|nota de voz)\b|\bpor (?:audio|nota de voz)\b|\bsend (?:me )?(?:an? )?(?:audio|voice (?:note|message))\b/;
/**
 * IA28 (informe del negocio: «No puedo escuchar audios. Soy sorda.»; el equipo: «si alguien no puede
 * escuchar pues envíale el texto»): no puede escuchar los audios. Pasa a solo texto y se le reenvía en texto la última
 * respuesta que salió en audio (CasosTurno).
 */
const NO_PUEDE_ESCUCHAR =
  /\bno (?:puedo|logro|alcanzo a|consigo) (?:escuchar|oir)\b|\bno (?:escucho|oigo)\b|\bsoy (?:sord[oa]|sordomud[oa]|hipoacusica|hipoacusico)\b|\b(?:tengo|con) (?:una )?(?:discapacidad auditiva|hipoacusia|sordera|problemas? (?:de|para) (?:oir|escuchar|audicion))\b|\b(?:i'?m|i am) deaf\b|\bi can'?t (?:hear|listen)\b|\bhard of hearing\b/;
/**
 * (F; el negocio reportó «errores en el procesamiento y funcionamiento de mensajes de audio»): el audio
 * del agente no le sirvió: no le carga, no se escucha, no le llegó, no lo entendió, o pide que se lo escriban. Como IA28:
 * solo texto en esa conversación y se le reenvía por escrito la última respuesta que salió en audio. «Escríbeme» cuenta
 * solo como todo el mensaje («escríbeme el lunes» no es sobre el audio); «me lo puedes escribir», en cualquier parte.
 */
const AUDIO = String.raw`(?:el |tu |ese |este |los |tus |esos |estos |la |esa )?(?:audios?|notas? de voz|mensajes? de voz|voz)`;
const AUDIO_NO_SIRVE = new RegExp(
  [
    String.raw`\bno (?:se )?(?:me )?(?:escucha|escuchan|oye|oyen|carga|cargan|cargo|abre|abren|abrio|reproduce|reproducen|reproducio|descarga|descargan|descargo|suena|suenan|sono|funciona|funcionan|sirve|sirven|llega|llegan|llego|llegaron|deja (?:escuchar|oir|abrir|reproducir))\b(?: bien)? ${AUDIO}\b`,
    String.raw`\b${AUDIO} no (?:se )?(?:me )?(?:escucha|escuchan|oye|oyen|carga|cargan|cargo|abre|abren|abrio|reproduce|reproducen|reproducio|descarga|descargan|descargo|suena|suenan|sono|funciona|funcionan|sirve|sirven|llega|llegan|llego|llegaron|entiende|entienden|entendi)\b`,
    String.raw`\bno (?:te )?(?:entendi|entiendo|se entiende|se entendio|capte)(?: bien| nada)?(?: (?:de|del|en))? ${AUDIO}\b`,
    String.raw`\bno (?:puedo|pude|logro|logre) (?:abrir|reproducir|descargar|cargar|oir|escuchar) ${AUDIO}\b`,
    String.raw`\b(?:me )?(?:lo|la|los|las|eso) (?:puedes|podrias|puede|podria|pueden|podrian) (?:escribir|mandar por escrito|enviar por escrito|pasar por escrito|mandar escrito|enviar escrito|poner por escrito)\b`,
    String.raw`\bme (?:puedes|podrias|puede|podria|pueden|podrian) escribir (?:lo|eso|mejor|por escrito|por aqui|en texto)\b`,
    String.raw`\b(?:me )?(?:lo|la|eso) escribes\b`,
    String.raw`\bescribe(?:melo|mela|melos|me eso)\b`,
    String.raw`\b(?:por (?:escrito|texto)|en texto) (?:por favor|porfa|porfis|mejor)\b`,
    String.raw`^\W*(?:(?:mejor|porfa|porfis|por favor|hola|oye|ay|uy|perdon|disculpa),? )*(?:me puedes |puedes |podrias )?escribe?(?:me|irme)(?:,? (?:mejor|por favor|porfa|porfis|por aqui|por escrito|en texto|gracias))*\W*$`,
  ].join('|'),
);
/** ¿Dice que el audio del agente no le sirvió (no carga, no se escucha, no le llegó) o pide que se lo escriban? Pura. */
export function audioNoLeSirve(textoNormalizado: string): boolean {
  return AUDIO_NO_SIRVE.test(textoNormalizado);
}

/**
 * ¿Dice que no puede escuchar los audios (no solo que no los quiere)? Pura, sobre lo normalizado. (F4): también si
 * el audio del agente no le sirvió (`audioNoLeSirve`): el turno le reenvía en texto la última respuesta en audio.
 */
export function noPuedeEscuchar(textoNormalizado: string): boolean {
  return NO_PUEDE_ESCUCHAR.test(textoNormalizado) || AUDIO_NO_SIRVE.test(textoNormalizado);
}

/** La preferencia de audio que expresa el texto (normalizado), o `null`. «No» manda si dice las dos cosas. Pura. */
export function preferenciaDeAudio(textoNormalizado: string): 'no' | 'si' | null {
  if (SIN_AUDIOS.test(textoNormalizado) || NO_PUEDE_ESCUCHAR.test(textoNormalizado) || AUDIO_NO_SIRVE.test(textoNormalizado)) return 'no';
  if (PIDE_AUDIO.test(textoNormalizado)) return 'si';
  return null;
}
/** ¿Es el mensaje solo la preferencia de audio (sin otra pregunta)? Pura. */
export function soloPreferenciaDeAudio(textoNormalizado: string): boolean {
  if (preferenciaDeAudio(textoNormalizado) === null) return false;
  const resto = textoNormalizado
    .replace(SIN_AUDIOS, ' ')
    .replace(PIDE_AUDIO, ' ')
    .replace(AUDIO_NO_SIRVE, ' ')
    .replace(/\b(?:por favor|porfa|porfis|pf|gracias|hola|oye|ok|okay|bueno|mejor|y|pero|si|no|please|thanks|hi|hello|de ahora en adelante|desde ahora|en adelante|mas|solo|texto|escrito)\b/g, ' ')
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim();
  return resto.split(' ').filter(Boolean).length <= 2;
}

