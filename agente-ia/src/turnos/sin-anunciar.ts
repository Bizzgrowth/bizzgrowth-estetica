/**
 * el traspaso es interno (nota privada y asignación). La IA no le anuncia a la
 * cliente que la pasa con alguien, que su caso quedó con el equipo, ni quién ni cuándo la atiende o le escribe. Ofrecerle
 * hablar con una persona («Si quieres, te paso con una asesora») sí se puede. Puro.
 */
import { IA_POR_DEFECTO } from '../comun/contratos';
import { normalizar } from '../motor/salida';

export const ANUNCIA_TRASPASO = new RegExp(
  [
    String.raw`\b(?:te|la|lo|le)\s+(?:paso|pasare|pasamos|pasaremos|comunico|comunicare|comunicamos|transfiero|remito)\s+(?:con|a)\b`,
    String.raw`\b(?:paso|pase|pasare|pasamos)\s+(?:la|tu|esta|su)\s+conversacion\b`,
    String.raw`\b(?:tu|su|el)\s+caso\s+(?:ya\s+)?(?:quedo|queda|esta|pasa|paso)\s+(?:con|para|al|en manos del)\s+(?:el\s+)?equipo\b`,
    String.raw`\b(?:deje|dejamos|pase|pasamos)\s+(?:tu|su|el)\s+caso\s+(?:al|con el|para el|en el)\s+equipo\b`,
    String.raw`\bla\s+conversacion\s+(?:ya\s+)?(?:esta|queda|pasa|sigue|quedo)\s+con\b`,
    String.raw`\buna\s+persona\s+del\s+equipo\s+(?:te\s+|le\s+|la\s+)?(?:escribe|escribira|atiende|atendera|contacta|contactara|sigue|seguira|continua|acompan\w*|revis\w*|confirm\w*)\b`,
    String.raw`\b(?:el\s+equipo|una\s+asesora|un\s+asesor)\s+(?:te|le)\s+(?:escribe|escribira|contact\w*|llam\w*|atiende|atendera|confirm\w*)\b`,
    String.raw`\bya\s+(?:le\s+)?(?:avise|avisamos|informe|informamos|pase|pasamos)\s+(?:a|al)\s+(?:una\s+persona|el\s+equipo|equipo|una\s+asesora)\b`,
    String.raw`\bel\s+equipo\s+atiende\s+el\s+chat\b`,
    String.raw`\b(?:el\s+)?equipo(?:\s+del\s+negocio|\s+especializado)?\s+ya\s+esta\s+(?:avisad\w*|enterad\w*)\b|\bya\s+(?:le\s+)?estoy\s+avisando\b|\bhas\s+(?:already\s+)?been\s+notified\b`,
    String.raw`\b(?:passing|pass)\s+(?:your|the)\s+(?:conversation|case)\b|\bsomeone\s+from\s+our\s+(?:negociol\s+)?team\s+will\b|\bour\s+(?:negociol\s+)?team\s+will\s+(?:write|contact|review|call)\b|\bi(?:'ve|\s+have)\s+(?:let|passed|told)\s+(?:our|the)\s+(?:negociol\s+)?team\b`,
  ].join('|'),
);
/** Fin de frase, sin cortar «a. m.», «p. m.» ni «Prof.» (r11c: «…el martes desde las 8:00 a. m.» dejaba «m.»). */
const FIN_DE_FRASE = /(?<=[.!?])(?<!\b[apAP]\.)(?<!\b(?:Dra|Dr|Sra|Sr)\.)\s+/;
/** Ofrecerle hablar con una persona («Si quieres, te paso con una asesora», «¿quieres que…?») no es anunciar el traspaso. */
const OFRECE_A_PERSONA = /\b(?:si (?:quieres|prefieres|deseas|lo prefieres|gustas)|quieres que|prefieres que|te gustaria que|if you (?:want|prefer|like)|would you like)\b/;
/** ¿la respuesta le anuncia el traspaso (en alguna frase que no sea una oferta)? Pura. */
export function anunciaTraspaso(texto: string): boolean {
  return normalizar(texto)
    .split(/(?<=[.!?])(?<!\b[ap]\.)(?<!\b(?:dra|dr|sra|sr)\.)\s+|\n+/)
    .some((f) => ANUNCIA_TRASPASO.test(f) && !OFRECE_A_PERSONA.test(f));
}
/** lo que se le dice si todo el texto era el anuncio («Listo, ya le paso tu caso a una asesora.»). */
export const TEXTO_SIN_EL_ANUNCIO = IA_POR_DEFECTO.mensajesFijos.sinElAnuncio;
/**
 * lo mismo cuando en el turno no quedó ninguna nota ni traspaso: «quedó anotado» sería afirmar algo
 * que no se hizo, así que solo sigue la conversación.
 */
export const TEXTO_SIN_EL_ANUNCIO_SIN_NOTA = IA_POR_DEFECTO.mensajesFijos.sinElAnuncioSinNota;
/**
 * el texto sin las frases que le anuncian el traspaso. Si no queda nada, o solo una interjección («¡Claro!»),
 * `siQuedaVacio` (por defecto `TEXTO_SIN_EL_ANUNCIO`; nunca el anuncio). Pura.
 */
export function sinAnunciarTraspaso(texto: string, siQuedaVacio: string = TEXTO_SIN_EL_ANUNCIO): string {
  if (!anunciaTraspaso(texto)) return texto;
  const parrafos = texto.split(/\n{2,}/);
  const quedan = parrafos
    .map((p) => p.split(FIN_DE_FRASE).filter((f) => !anunciaTraspaso(f)).join(' ').trim())
    .filter(Boolean);
  const unido = quedan.join('\n\n');
  const palabras = unido.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  return palabras.length > 2 ? unido : siQuedaVacio;
}
