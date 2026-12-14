import type { EntradaEspera, MensajeRafaga } from '../turnos/rafaga';
import type { MensajeNuevo } from './bucle';

/*
 * S2b · ¿Llegaron mensajes nuevos de la persona mientras se generaba la respuesta?
 *
 * Dónde se engancha con la ráfaga (`src/turnos/`, sin editar esos archivos; propuesta para quien una el cerebro, S3):
 *  · El webhook ya apunta cada entrante en el Redis volátil (`MemoriaRafaga.anotar`, `casos-turno.ts` al recibir) con su
 *    id de Chatwoot; con la espera de la ráfaga encendida (`AGENTE_RAFAGA_ESPERA_S` > 0) además guarda el texto entero
 *    (`guardarEspera`) y el id en `conversaciones.rafaga_en_espera`.
 *  · Hoy, justo antes de enviar, `CasosTurno` mira `mensajesMasNuevos(trabajo)` (C7, `casos-turno.ts` ~3450) y, si hay
 *    uno, CEDE el turno al mensaje nuevo (`cederAlMensajeNuevo`: la respuesta no sale y el turno del más nuevo responde
 *    la ráfaga entera). Eso sigue igual y es la red final.
 *  · El bucle del revisor lo mira ANTES: tras generar y tras aprobar. `CasosTurno`, al llamar a `agenteLlm.redactar`
 *    (`casos-turno.ts` ~3148), pasaría en la petición `mensajesNuevos: vigiaDeMensajesNuevos(this.rafaga, conversacionId,
 *    trabajo.mensajeId)`; `bucleDeRevision` la llama, descarta la candidata si hay algo nuevo y regenera con el tramo
 *    ampliado (`conMensajesNuevos`). Los ids absorbidos vuelven en `ResultadoBucle.mensajesNuevos`: `CasosTurno` los
 * debe anotar como respondidos por este turno (el mismo `omitido` con motivo `rafaga_agrupada` que usa), para
 *    que sus propios turnos no respondan otra vez.
 *  · Texto: el de la ráfaga está normalizado (sin tildes ni mayúsculas, hasta 1.000 caracteres); con la espera
 *    encendida, `leerEspera` da el texto tal cual (`leerTexto`).
 */

/** Los entrantes más nuevos que `desdeId` (id de Chatwoot), en orden, con texto. Pura. */
export function mensajesNuevosDesde(apuntados: readonly MensajeRafaga[], desdeId: string, yaDelTramo: readonly string[] = []): MensajeNuevo[] {
  const desde = Number(desdeId);
  if (!Number.isFinite(desde)) return [];
  const del = new Set(yaDelTramo);
  const vistos = new Set<string>();
  return apuntados
    .filter((m) => {
      if (vistos.has(m.id) || del.has(m.id)) return false;
      vistos.add(m.id);
      return m.texto.trim().length > 0 && Number.isFinite(Number(m.id)) && Number(m.id) > desde;
    })
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map((m) => ({ id: m.id, texto: m.texto }));
}

/**
 * La función que pasa `CasosTurno` al bucle: lee la ráfaga de Redis y devuelve lo más nuevo que el último mensaje del
 * tramo. Si hay `leerTexto` (la espera de la ráfaga encendida), el texto sale tal cual y no el normalizado. Nunca lanza:
 * si Redis no responde, ninguno (se sigue como hoy; C7 sigue siendo la red antes de enviar).
 */
export function vigiaDeMensajesNuevos(
  rafaga: { leer(conversacionId: string): Promise<MensajeRafaga[]>; leerEspera?(conversacionId: string, ids: readonly string[]): Promise<Map<string, EntradaEspera>> },
  conversacionId: string,
  desdeId: string,
  yaDelTramo: readonly string[] = [],
): () => Promise<MensajeNuevo[]> {
  return async () => {
    try {
      const nuevos = mensajesNuevosDesde(await rafaga.leer(conversacionId), desdeId, yaDelTramo);
      if (!nuevos.length || !rafaga.leerEspera) return nuevos;
      const enteros = await rafaga.leerEspera(conversacionId, nuevos.map((m) => m.id!)).catch(() => new Map<string, EntradaEspera>());
      return nuevos.map((m) => ({ ...m, texto: enteros.get(m.id!)?.texto || m.texto }));
    } catch {
      return [];
    }
  };
}
