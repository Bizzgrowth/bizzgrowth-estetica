import type { MensajeConversacion, Tramo } from './tipos';

/*
 * S2b: la conversación POR TRAMOS. Un tramo es el bloque de mensajes que la persona mandó entre dos respuestas del agente,
 * seguido de la respuesta. Se arma EXACTAMENTE por las respuestas del agente (captura del 14-nov, hallazgo 7: al validador
 * le llegaba en «lo de este turno» también el mensaje del turno anterior, porque la ráfaga de Redis guarda los 3 últimos
 * entrantes de 5 minutos, respondidos o no).
 */

/**
 * Los tramos de una conversación en orden. Mensajes del agente seguidos (un texto y su nota de voz, la respuesta y el
 * material) cuentan como UNA respuesta. Lo que la persona escribió después de la última respuesta es el último tramo, con
 * `agente: null` (el tramo actual); si no escribió nada después, el último tramo actual va vacío. Pura.
 */
export function tramosDeLaConversacion(conversacion: readonly MensajeConversacion[]): { anteriores: Tramo[]; actual: string[] } {
  const anteriores: Tramo[] = [];
  let persona: string[] = [];
  let agente: string[] = [];
  const vistos = new Set<string>();
  for (const m of conversacion) {
    const texto = m.texto.trim();
    if (!texto) continue;
    // El mismo mensaje dos veces (la ráfaga y el historial, un reintento) cuenta una vez.
    if (m.id !== undefined) {
      const clave = `${m.rol}:${m.id}`;
      if (vistos.has(clave)) continue;
      vistos.add(clave);
    }
    if (m.rol === 'agente') {
      agente.push(texto);
      continue;
    }
    if (agente.length) {
      anteriores.push({ persona, agente: agente.join('\n') });
      persona = [];
      agente = [];
    }
    persona.push(texto);
  }
  if (agente.length) {
    anteriores.push({ persona, agente: agente.join('\n') });
    persona = [];
  }
  return { anteriores, actual: persona };
}

/**
 * La conversación con los mensajes nuevos al final del tramo actual (los que llegaron mientras se generaba la
 * respuesta), sin repetir los que ya estaban (mismo id, o mismo texto si no hay id). Pura.
 */
export function conMensajesNuevos(conversacion: readonly MensajeConversacion[], nuevos: readonly { id?: string; texto: string }[]): MensajeConversacion[] {
  const ids = new Set(conversacion.filter((m) => m.rol === 'persona' && m.id !== undefined).map((m) => m.id));
  const { actual } = tramosDeLaConversacion(conversacion);
  const textos = new Set(actual.map((t) => t.trim()));
  const agregar = nuevos.filter((n) => n.texto.trim() && (n.id !== undefined ? !ids.has(n.id) : !textos.has(n.texto.trim())));
  return [...conversacion, ...agregar.map((n): MensajeConversacion => ({ rol: 'persona', texto: n.texto, ...(n.id !== undefined ? { id: n.id } : {}) }))];
}
