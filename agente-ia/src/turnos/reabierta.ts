/**
 * Una conversación resuelta que el cliente reabre al escribir vuelve al flujo inicial: la atiende la IA, como una
 * conversación nueva.
 *
 * Chatwoot v4.17.1 (`Message#reopen_resolved_conversation`, `app/models/message.rb:425-435`): en una bandeja con el bot
 * activo, el mensaje del cliente pasa la resuelta a `pending` (la del bot) y no toca la asignación; el reparto
 * automático solo corre al pasar a `open` (`AutoAssignmentHandler`). Sin nada más, la conversación quedaba en `pending`
 * con la asesora de antes asignada: la IA respondía, pero el siguiente paso a una persona volvía a esa asesora (aunque no
 * estuviera en turno).
 *
 * Qué se hace (puro: lo aplica `CasosTurno.reabiertaPorElCliente`):
 *  · `desasignar`: tenía una persona asignada (no un usuario técnico): se quita; la IA la atiende y, si la vuelve a pasar,
 *    entra al reparto como cualquier otra;
 *  · `abrir`: tiene la IA apagada en ese chat (etiqueta `ia-apagada`): la IA no va a responder, así que vuelve a `open`
 *    con quien la tenía, para que una persona la vea;
 *  · `nada`: sin persona asignada y con la IA encendida: ya está en el flujo inicial.
 */
export type AccionAlReabrir = 'desasignar' | 'abrir' | 'nada';

export function accionAlReabrir(r: { persona: string | null; iaApagada: boolean }, tecnicos: readonly string[] = []): AccionAlReabrir {
  if (r.iaApagada) return 'abrir';
  if (r.persona !== null && !tecnicos.includes(r.persona)) return 'desasignar';
  return 'nada';
}
