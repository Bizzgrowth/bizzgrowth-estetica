import type { ConversacionDerivada } from './conversaciones-derivadas';

/**
 * Qué conversaciones de Chatwoot son de un lead (adenda). Una sola regla, pura, para el CRM:
 *  - la temperatura (`scoring/casos-scoring.ts`) lee las señales de TODAS las conversaciones del lead, y
 *  - las etiquetas de temperatura (`crm/etiquetas-temperatura.ts`) escriben en la MÁS RECIENTE.
 * Antes cada uno cruzaba por su lado: las etiquetas por la ficha del CRM (`ficha_crm`) y por el teléfono, y el puntaje
 * solo por el teléfono, así que una conversación unida al lead por su ficha recibía la etiqueta de una temperatura
 * calculada sin ella.
 *
 * Una conversación es del lead si su ficha del CRM apunta a él (`ficha.tipo = 'lead'`, id en minúsculas) o si su
 * `identidadHash` es el `telefono_hash` del lead.
 */
export interface IndiceConversacionesLead {
  porHash: Map<string, ConversacionDerivada[]>;
  porFicha: Map<string, ConversacionDerivada[]>;
}

export function indiceConversacionesLead(conversaciones: Iterable<ConversacionDerivada>): IndiceConversacionesLead {
  const porHash = new Map<string, ConversacionDerivada[]>();
  const porFicha = new Map<string, ConversacionDerivada[]>();
  for (const c of conversaciones) {
    if (c.ficha?.tipo === 'lead') agregar(porFicha, c.ficha.id.toLowerCase(), c);
    if (c.identidadHash) agregar(porHash, c.identidadHash, c);
  }
  return { porHash, porFicha };
}

/** Las conversaciones del lead, sin repetir (por la ficha y por el teléfono). Vacío si no tiene ninguna. */
export function conversacionesDelLead(
  indice: IndiceConversacionesLead,
  lead: { id: string; telefono_hash: string | null },
): ConversacionDerivada[] {
  const unicas = new Map<number, ConversacionDerivada>();
  for (const c of indice.porFicha.get(lead.id.toLowerCase()) ?? []) unicas.set(c.id, c);
  for (const c of lead.telefono_hash ? (indice.porHash.get(lead.telefono_hash) ?? []) : []) unicas.set(c.id, c);
  return [...unicas.values()];
}

/** Lo que hace falta de un lead para elegir su conversación y su etiqueta. */
export interface LeadConNivel<N extends string = string> {
  id: string;
  telefono_hash: string | null;
  nivel: N;
  fijada: boolean;
}

export interface ConversacionDeLead<N extends string = string> {
  conversacion: ConversacionDerivada;
  leadId: string;
  nivel: N;
  porFicha: boolean;
  fijada: boolean;
}

/**
 * la conversación que lleva la etiqueta de cada lead y un solo lead por conversación, siempre el mismo.
 *  - De cada lead, su conversación más reciente (por última actividad; a igualdad, el número mayor).
 *  - Si dos leads caen en la misma conversación, gana el que la tiene por la ficha del CRM frente al que llega por
 *    teléfono y, entre iguales, el primero de la lista (quien llama la pasa ordenada por id).
 * Devuelve un mapa por número de conversación. Pura.
 */
export function conversacionPorLead<N extends string>(
  leads: readonly LeadConNivel<N>[],
  indice: IndiceConversacionesLead,
): { ganador: Map<number, ConversacionDeLead<N>>; sinConversacion: number } {
  const ganador = new Map<number, ConversacionDeLead<N>>();
  let sinConversacion = 0;
  for (const lead of leads) {
    const fichas = new Set((indice.porFicha.get(lead.id.toLowerCase()) ?? []).map(c => c.id));
    const conversacion = conversacionesDelLead(indice, lead).sort((a, b) => b.ultimaActividad - a.ultimaActividad || b.id - a.id)[0];
    if (!conversacion) {
      sinConversacion += 1;
      continue;
    }
    const esFicha = fichas.has(conversacion.id);
    const previo = ganador.get(conversacion.id);
    if (previo && (previo.porFicha || !esFicha)) continue;
    ganador.set(conversacion.id, { conversacion, leadId: lead.id, nivel: lead.nivel, porFicha: esFicha, fijada: lead.fijada });
  }
  return { ganador, sinConversacion };
}

function agregar(mapa: Map<string, ConversacionDerivada[]>, clave: string, c: ConversacionDerivada): void {
  const lista = mapa.get(clave);
  if (lista) lista.push(c);
  else mapa.set(clave, [c]);
}
