import { nombreCortoLinea, type LineaConversacion } from '../../comun/contratos';
import type { ConversacionDerivada } from './conversaciones-derivadas';

/**
 * Por qué línea de WhatsApp escribió cada persona (la línea visible y filtrable
 * en Leads, en su ficha y en el tablero del Pipeline). Una sola regla, pura, sobre la foto en memoria del
 * sincronizador: nunca una petición a Chatwoot ni una consulta por persona.
 *
 * Una conversación es de una persona si el agente o el CRM la enlazaron a su ficha (`ficha_crm`) o si el hash de su
 * teléfono es el de la persona: la regla de siempre de `casos-conversaciones.ts`, que ahora vive aquí y usan también
 * el tablero del Pipeline y el filtro por línea.
 */

/** Claves para buscar conversaciones: por la ficha que puso el agente y por el hash del teléfono. */
export interface IndiceConversaciones {
  porFicha: Map<string, ConversacionDerivada[]>;
  porHash: Map<string, ConversacionDerivada[]>;
}

export function indiceVacio(): IndiceConversaciones {
  return { porFicha: new Map(), porHash: new Map() };
}

/** El índice de todas las conversaciones de la foto (una pasada). */
export function indiceDeConversaciones(todas: Iterable<ConversacionDerivada>): IndiceConversaciones {
  const indice = indiceVacio();
  for (const c of todas) {
    if (c.ficha) agregar(indice.porFicha, c.ficha.id.toLowerCase(), c);
    if (c.identidadHash) agregar(indice.porHash, c.identidadHash, c);
  }
  return indice;
}

/** Conversaciones de una persona: las enlazadas a alguno de sus ids o las de su teléfono. Sin repetir. */
export function conversacionesDePersona(indice: IndiceConversaciones, ids: readonly string[], hash: string | null): ConversacionDerivada[] {
  const vistas = new Map<number, ConversacionDerivada>();
  for (const id of ids) for (const c of indice.porFicha.get(id.toLowerCase()) ?? []) vistas.set(c.id, c);
  if (hash) for (const c of indice.porHash.get(hash) ?? []) vistas.set(c.id, c);
  return [...vistas.values()];
}

/**
 * Las líneas de unas conversaciones, sin repetir: la de la actividad más reciente primero, con el nombre corto de su
 * bandeja (`nombreCortoLinea`: «Línea B»).
 */
export function lineasDeConversaciones(convs: readonly ConversacionDerivada[], nombreBandeja: (id: number) => string): LineaConversacion[] {
  const ultima = new Map<number, number>();
  for (const c of convs) ultima.set(c.bandejaId, Math.max(ultima.get(c.bandejaId) ?? 0, c.ultimaActividad));
  return [...ultima]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([id]) => ({ id, nombre: nombreCortoLinea(nombreBandeja(id)) }));
}

/** Las líneas que lee el CRM, con su nombre corto, por nombre (para el selector «Línea»). */
export function lineasDelCrm(bandejas: readonly { id: number; nombre: string }[]): LineaConversacion[] {
  return bandejas
    .map(b => ({ id: b.id, nombre: nombreCortoLinea(b.nombre) }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es') || a.id - b.id);
}

/**
 * Quién escribió por una línea: los hashes de teléfono y los ids de ficha de sus conversaciones. Con esto el tablero
 * filtra en la base (`= ANY(...)`) y no trae a nadie más.
 */
export function personasDeLinea(todas: Iterable<ConversacionDerivada>, bandejaId: number): { hashes: string[]; fichas: string[] } {
  const hashes = new Set<string>();
  const fichas = new Set<string>();
  for (const c of todas) {
    if (c.bandejaId !== bandejaId) continue;
    if (c.identidadHash) hashes.add(c.identidadHash);
    if (c.ficha) fichas.add(c.ficha.id.toLowerCase());
  }
  return { hashes: [...hashes], fichas: [...fichas] };
}

function agregar(mapa: Map<string, ConversacionDerivada[]>, clave: string, c: ConversacionDerivada): void {
  const lista = mapa.get(clave);
  if (lista) lista.push(c);
  else mapa.set(clave, [c]);
}
