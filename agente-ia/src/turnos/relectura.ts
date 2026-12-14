import { ETIQUETA_IA_APAGADA, MOTIVO_IA_APAGADA } from './decidir';

/**
 * H3 · No hablar encima de la asesora (plan de Chatwoot, 16-plan-chatwoot.md).
 *
 * El modelo puede tardar hasta 20 s en redactar (agente-llm.ts, PLAZO_MODELO_MS)
 * y un turno puede esperar en la cola: mientras tanto una persona del equipo
 * puede tomar la conversación. Justo antes de enviar, el turno relee la
 * conversación con `conversations#show` y, si dejó de ser del bot, no envía.
 * Desde (arreglo «teams») se lee con el token del usuario técnico
 * de lectura (`ChatwootBot.cabecerasLectura`): con el del agent bot, que
 * `BOT_ACCESSIBLE_ENDPOINTS` deja pasar (Chatwoot v4.17.1
 * `app/controllers/concerns/access_token_auth_helper.rb:2-7`), `show` responde
 * 500 si la conversación tiene equipo (`_team.json.jbuilder:8`,
 * `Current.user.teams` sobre un AgentBot; corregido en v4.18.0, PR #15612).
 * Sin token de lectura, con el del bot, como antes.
 *
 * Forma de la respuesta (v4.17.1, `app/views/api/v1/conversations/partials/_conversation.json.jbuilder`):
 * `status`; `meta.assignee` y `meta.assignee_type` (`User` | `AgentBot`);
 * `messages` = [el último mensaje, de cualquier tipo] y
 * `last_non_activity_message` (el último que no es actividad, notas privadas
 * incluidas), los dos con `push_event_data` (`app/models/message.rb:147-158`):
 * `message_type` como número (0 entrante, 1 saliente, 2 actividad, 3
 * plantilla), `private` y `sender.type` (`user`, `agent_bot`, `contact`).
 */

/** Un mensaje de la conversación, con lo que mira la relectura. */
export interface MensajeVisto {
  id: string;
  saliente: boolean;
  privado: boolean;
  /** `user`, `agent_bot`, `contact`, o `null` si Chatwoot no dice quién (eco de otra app). */
  remitenteTipo: string | null;
  remitenteId: string | null;
  /**
   * una actividad de Chatwoot (`message_type` 2: «X agregó tibio», «asignada a…»). Solo
   * está cuando lo es: `saliente` es `false` en una actividad y quien mira «lo último que escribió el cliente» tiene que
   * saltarla. `motivoParaNoEnviar` y la relectura de CasosTurno no cambian: solo miran salientes de una persona.
   */
  actividad?: true;
}

/** Lo que dice Chatwoot de la conversación en este momento. */
export interface EstadoChatwoot {
  estado: string;
  /** Quién la tiene asignada: una persona (`User`) o un bot (`AgentBot`). */
  asignada: { tipo: string; id: string | null } | null;
  /** Los mensajes más recientes que trae la respuesta (el último y el último que no es actividad). */
  recientes: MensajeVisto[];
  /**
   * (v-06, hallazgo de A13): las etiquetas de la conversación ahora (`labels`, v4.17.1
   * `_conversation.json.jbuilder:60`). Ausente si la respuesta no las trae.
   */
  etiquetas?: string[];
}

type Objeto = Record<string, unknown>;

const objeto = (valor: unknown): Objeto | null => (valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Objeto) : null);
const texto = (valor: unknown): string | null => {
  if (valor === null || valor === undefined) return null;
  const limpio = String(valor).trim();
  return limpio || null;
};

/** Un mensaje de `push_event_data` (o del índice de mensajes), leído sin suponer nada. */
export function leerMensaje(valor: unknown): MensajeVisto | null {
  const m = objeto(valor);
  const id = texto(m?.['id']);
  if (!m || !id) return null;
  const tipo = m['message_type'];
  const remitente = objeto(m['sender']);
  const remitenteTipo = texto(remitente?.['type']) ?? tipoDeRemitente(texto(m['sender_type']));
  return {
    id,
    saliente: tipo === 1 || tipo === 'outgoing',
    privado: m['private'] === true,
    remitenteTipo,
    remitenteId: texto(remitente?.['id']) ?? texto(m['sender_id']),
    ...(tipo === 2 || tipo === 'activity' ? { actividad: true as const } : {}),
  };
}

/** `sender_type` de la base (`User`, `AgentBot`, `Contact`) al tipo de `push_event_data`. */
function tipoDeRemitente(senderType: string | null): string | null {
  if (senderType === 'User') return 'user';
  if (senderType === 'AgentBot') return 'agent_bot';
  if (senderType === 'Contact') return 'contact';
  return null;
}

/** La respuesta de `GET /conversations/:id`, leída. Lanza si no trae el estado (no se puede decidir con ella). */
export function leerEstadoConversacion(cuerpo: unknown): EstadoChatwoot {
  const c = objeto(cuerpo);
  const estado = texto(c?.['status']);
  if (!c || !estado) throw new Error('Chatwoot no devolvió el estado de la conversación.');
  const meta = objeto(c['meta']);
  const asignado = objeto(meta?.['assignee']);
  const tipoAsignado = texto(meta?.['assignee_type']);
  const asignada = asignado ? { tipo: tipoAsignado ?? 'User', id: texto(asignado['id']) } : null;
  const recientes = [...(Array.isArray(c['messages']) ? c['messages'] : []), c['last_non_activity_message']]
    .map(leerMensaje)
    .filter((m): m is MensajeVisto => m !== null);
  const etiquetas = Array.isArray(c['labels']) ? c['labels'].filter((e): e is string => typeof e === 'string') : null;
  return { estado, asignada, recientes, ...(etiquetas ? { etiquetas } : {}) };
}

/**
 * ¿Dejó la conversación de ser del bot desde que llegó el mensaje del turno?
 * Devuelve el motivo para no enviar, o `null` si sigue siendo del bot. Pura.
 *
 *  · `estado_<status>`: ya no está en `pending` (una persona la abrió, la
 *    resolvió o la pospuso);
 *  · `asignada_a_persona`: la tiene asignada una persona DISTINTA de la que
 *    la tenía cuando llegó el mensaje (`asignadoAlLlegar`). Chatwoot no
 *    desasigna al devolver una conversación a «pending»
 *    (`conversations_controller.rb:82-93`) ni al reabrirla (`message.rb:425-433`):
 *    una asignación que ya estaba no dice que alguien la tomó ahora. Sin
 *    `asignadoAlLlegar` (trabajos de antes) la asignación no se mira;
 *  · `persona_respondio`: el último saliente visible es de una persona y es
 *    posterior al mensaje del turno (en Chatwoot CE responder no cambia el
 *    estado: la conversación sigue en `pending`);
 * `ia_apagada_chat`: la conversación tiene ahora la
 *    etiqueta `ia-apagada` (la macro se puso mientras el turno estaba en curso).
 *
 * Los usuarios técnicos (H4: el CRM, la lectura del agente) no son personas.
 */
export function motivoParaNoEnviar(
  estado: EstadoChatwoot,
  mensajeId: string,
  tecnicos: readonly string[] = [],
  asignadoAlLlegar?: string | null,
): string | null {
  if (estado.estado !== 'pending') return `estado_${estado.estado}`;
  // v-06 (A13): la macro puso ia-apagada mientras el turno estaba en curso (el modelo, la TTS, la cola).
  if (estado.etiquetas?.some((e) => e.trim().toLowerCase() === ETIQUETA_IA_APAGADA)) return MOTIVO_IA_APAGADA;
  const tecnico = (id: string | null) => id !== null && tecnicos.includes(id);
  const persona = estado.asignada && estado.asignada.tipo === 'User' && !tecnico(estado.asignada.id) ? estado.asignada.id : null;
  if (asignadoAlLlegar !== undefined && persona !== null && persona !== asignadoAlLlegar) return 'asignada_a_persona';
  const actual = Number(mensajeId);
  const respondio = estado.recientes.some(
    (m) => m.saliente && !m.privado && m.remitenteTipo === 'user' && !tecnico(m.remitenteId) && Number.isFinite(actual) && Number(m.id) > actual,
  );
  return respondio ? 'persona_respondio' : null;
}
