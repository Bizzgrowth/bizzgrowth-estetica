import {
  CATEGORIAS_CORRECCION_IA,
  LARGO_COMENTARIO_CORRECCION_MAX,
  LARGO_COMENTARIO_CORRECCION_MIN,
  type CategoriaCorreccionIa,
  type RespuestaIaVista,
  type RespuestasIaChatwoot,
} from '@bizzgrowth-crm/contratos';

/**
 * Contrato de `GET /api/respuestas-ia/chatwoot?conversacion=<n>`: vive en
 * `contratos/src/respuestas-ia.ts` (A-CWIA), y se reexporta para quien ya lo importaba de aquí.
 */
export type { RespuestasIaChatwoot };

/** Ruta de la vista completa en el panel (filtros, otras conversaciones y la cola de correcciones). */
export const RUTA_RESPUESTAS_IA_PANEL = '/panel/respuestas-ia';

export function esCategoriaCorreccion(valor: string): valor is CategoriaCorreccionIa {
  return (CATEGORIAS_CORRECCION_IA as readonly string[]).includes(valor);
}

/**
 * El motivo por el que la marca no vale, o `null`. Los mismos límites que el
 * panel y que el backend (`leerMarca`), contando caracteres y sin los espacios
 * de los extremos; el backend los vuelve a comprobar.
 */
export function errorMarca(categoria: string, comentario: string): string | null {
  if (!esCategoriaCorreccion(categoria)) return 'Elige qué pasó.';
  const largo = Array.from(comentario.trim()).length;
  if (largo < LARGO_COMENTARIO_CORRECCION_MIN || largo > LARGO_COMENTARIO_CORRECCION_MAX) {
    return `Escribe qué debía decir, entre ${LARGO_COMENTARIO_CORRECCION_MIN} y ${LARGO_COMENTARIO_CORRECCION_MAX} caracteres.`;
  }
  return null;
}

/**
 * Las respuestas que se enseñan: solo las de la conversación abierta en
 * Chatwoot (el backend ya solo manda esas; esto es la segunda puerta), de la
 * más reciente a la más antigua, que es lo que la asesora busca al abrir la
 * pestaña.
 */
export function respuestasDe(vista: RespuestasIaChatwoot, conversacion: number): RespuestaIaVista[] {
  return vista.items
    .filter(item => item.conversacion === conversacion)
    .sort((a, b) => b.respondidaEn.localeCompare(a.respondidaEn) || b.mensajeId - a.mensajeId);
}
