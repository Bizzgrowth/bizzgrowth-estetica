/*
 * ─── Los textos que escribe el código, en el trato vigente ───────────────────────────────────────────────
 *
 * el trato lo fija SOLO el tono publicado en el CRM (`tonoVigente`: el del módulo IA, si no el de los
 * ajustes de la cuenta, si no el del agente). Los textos de respaldo del cerebro (cuando el modelo no responde a tiempo o
 * el revisor lo rechaza) y las líneas de seguridad que pone el código lo siguen igual que el modelo («Trato vigente» del
 * ESTADO): tú con el tono cálido, usted con el formal y, con el personalizado (el trato lo fija la identidad del negocio,
 * que el código no conoce), redacciones neutras o impersonales, sin tú ni usted. El tono formal va sin emojis (como en el
 * prompt: «formal y respetuoso, de usted, sin emojis»). Puro.
 */
import { TEXTO_RIESGO_VITAL, TEXTO_ALERTA_URGENCIAS, TEXTO_EMERGENCIA } from '../motor/reglas';
import type { TonoVigente } from './instrucciones';

/** La redacción del trato vigente: `tu` (cálido), `usted` (formal) o `neutra` (personalizado). Pura. */
export function segunTrato(tono: TonoVigente, tu: string, usted: string, neutra: string): string {
  return tono === 'formal' ? usted : tono === 'personalizado' ? neutra : tu;
}

/** Un emoji al final de una frase, salvo con el tono formal (sin emojis). Pura. */
export function emojiDeTrato(tono: TonoVigente, emoji: string): string {
  return tono === 'formal' ? '' : ` ${emoji}`;
}

/** La línea de crisis (la de la red del motor y la del cerebro). Con el tono cálido, la de siempre (`TEXTO_RIESGO_VITAL`). */
export function textoRiesgoVital(tono: TonoVigente): string {
  return segunTrato(
    tono,
    TEXTO_RIESGO_VITAL,
    'Gracias por contármelo. Si está en peligro ahora, llame al 123. Para hablar ya con un profesional, gratis y a cualquier hora, llame a la Línea 106.',
    'Gracias por contarlo. Ante un peligro inmediato, la línea es el 123. Para hablar ya con un profesional, gratis y a cualquier hora, está la Línea 106.',
  );
}

/** La línea de una urgencia (el primer párrafo de `TEXTO_EMERGENCIA` con el tono cálido). */
export function textoEmergencia(tono: TonoVigente): string {
  return segunTrato(
    tono,
    TEXTO_EMERGENCIA.split(/\n{2,}/)[0]!,
    'Por lo que me cuenta, es importante que le atiendan ya: vaya a urgencias o llame al 123.',
    'Por lo que se describe, es importante recibir atención ya: lo indicado es ir a urgencias o llamar al 123.',
  );
}

/** La línea de un síntoma (con el tono cálido, `TEXTO_ALERTA_URGENCIAS`). */
export function textoAlertaUrgencias(tono: TonoVigente): string {
  return segunTrato(tono, TEXTO_ALERTA_URGENCIAS, 'Si tiene un síntoma fuerte o que empeora, acuda a urgencias.', 'Ante un síntoma fuerte o que empeora, lo indicado es acudir a urgencias.');
}

/** El respaldo con una crisis en curso: acompañamiento, el 123 y la Línea 106 (sin prometer contacto). */
export function respaldoCrisis(tono: TonoVigente): string {
  return segunTrato(
    tono,
    'Aquí sigo contigo 🤍 Si estás en peligro ahora, llama al 123. Para hablar ya con un profesional, gratis y a cualquier hora, llama a la Línea 106. Si puedes, busca a alguien cercano que te acompañe.',
    'Aquí sigo con usted. Si está en peligro ahora, llame al 123. Para hablar ya con un profesional, gratis y a cualquier hora, llame a la Línea 106. Si puede, busque a alguien cercano que le acompañe.',
    'Aquí sigo 🤍 Ante un peligro inmediato, la línea es el 123. Para hablar ya con un profesional, gratis y a cualquier hora, está la Línea 106. Si es posible, conviene buscar a alguien cercano para no pasar esto a solas.',
  );
}
