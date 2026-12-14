import type { TrabajoTurno } from './casos-turno';
import { ETIQUETA_IA_APAGADA } from './decidir';
import { imagenDeAdjunto } from '../vision/lector-imagenes';
import { anuncioDeAtributos, objetoJson } from './anuncio';
import { redDeCanalChatwoot, type RedSocial } from '../comun/contratos';

/**
 * Lo que Chatwoot envía al agent bot (v4.17.1, `Message#webhook_data` y
 * `Conversations::EventDataPresenter#webhook_data`). Solo lo que se usa.
 */
interface EventoChatwoot {
  event?: string;
  id?: number | string;
  content?: string | null;
  /**
   * AGN INT-AG (parte 2): `Message#content_type` (v4.17.1, `message.rb:89-103`; `sticker` es el 11). Solo para no
   * leer un sticker como foto.
   */
  content_type?: string;
  message_type?: string;
  /** el id del mensaje en el canal (`Message#webhook_data`: en WhatsApp, «wamid…»), para «escribiendo…». */
  source_id?: string | null;
  private?: boolean;
  status?: string;
  created_at?: string | number;
  /**
   * Objeto en el webhook; Chatwoot lo guarda como cadena JSON dentro de una
   * columna `json` (`store … coder: JSON`, `app/models/message.rb:112`; medido
   * en la base,). Se acepta de las dos formas.
   */
  content_attributes?: unknown;
  /**
   * Adjuntos del mensaje (`Attachment#push_event_data`). Ausente si no hay.
   * de un audio, también su URL (`data_url`, la de
   * `rails_storage_redirect_url`, attachment.rb:107-121), su tipo y su tamaño,
   * para transcribir la nota de voz.
   */
  attachments?: { file_type?: string; data_url?: string; content_type?: string; file_size?: number; extension?: string | null }[];
  /**
   * `Conversation#webhook_data` (`event_data_presenter.rb:25-30,45-46`): `meta.assignee` es quien la
   * tenía asignada cuando llegó el mensaje (H3: solo cuenta una asignación que cambie después).
   */
  conversation?: {
    id?: number | string;
    status?: string;
    meta?: { assignee?: { id?: number | string } | null; assignee_type?: string | null };
    /**
     * (v-06): las etiquetas de la conversación cuando se creó el mensaje (`labels: label_list`,
     * v4.17.1 `app/presenters/conversations/event_data_presenter.rb:11`, vía `Message#webhook_data`
     * `app/models/message.rb:188`). Con `ia-apagada`, el agente no responde en ese chat.
     */
    labels?: unknown;
    /**
     * el `channel_type` de la bandeja (`channel: inbox.channel_type`,
     * `Conversations::EventDataPresenter#push_data`, v4.17.1): `Channel::Whatsapp`, `Channel::Instagram`,
     * `Channel::FacebookPage`…
     */
    channel?: unknown;
  };
  /** Inbox del mensaje: el interruptor del modelo en modo `pruebas` va por inbox. */
  inbox?: { id?: number | string; name?: string };
  /**
   * «Que siga la IA»: en `conversation_status_changed` el cuerpo ES la conversación
   * (`Conversation#webhook_data` + `changed_attributes`, v4.17.1 `agent_bot_listener.rb:18-25`,
   * `base_listener.rb:32-38`, `event_data_presenter.rb:2-30`): su bandeja, sus etiquetas, el contacto
   * (`meta.sender`), quién la tiene (`meta.assignee`) y el último mensaje que no es actividad ni nota
   * (`messages`, scope `chat`, `message.rb:119`).
   */
  inbox_id?: number | string;
  labels?: unknown;
  meta?: { sender?: { id?: number | string; name?: string; phone_number?: string | null }; assignee?: { id?: number | string } | null; assignee_type?: string | null };
  changed_attributes?: unknown;
  messages?: unknown;
  /** en los avisos de conversación (el cuerpo ES la conversación), el `channel_type` de su bandeja. */
  channel?: unknown;
  sender?: { id?: number | string; name?: string; phone_number?: string | null; type?: string };
}

/** Una persona del equipo respondió en Chatwoot (para la primera respuesta de leads). */
export interface TrabajoRespuestaHumana {
  mensajeId: string;
  conversacionId: string;
  /** ISO 8601. */
  respondidoEn: string;
}

/**
 * H5: WhatsApp rechazó un mensaje del bot que Chatwoot ya había aceptado
 * (`status: failed` con `content_attributes.external_error`).
 */
export interface TrabajoEnvioRechazado {
  /** Id en Chatwoot del mensaje rechazado: es el `respuesta_chatwoot_id` del turno. */
  mensajeId: string;
  conversacionId: string;
  /** Estado de la conversación en Chatwoot cuando llegó el aviso. */
  estadoChatwoot: string;
  /** El error de WhatsApp, recortado (p. ej. «131047: Re-engagement message»). */
  error: string;
  /**
   * lo rechazado es una nota de voz del agente (sin texto, con un audio). Desde C-06 suele ser lo
   * único que salió de esa respuesta: `CasosTurno.envioRechazado` le reenvía el texto.
   */
  notaDeVoz?: boolean;
}

export type Clasificacion =
  | { tipo: 'turno'; trabajo: TrabajoTurno }
  | { tipo: 'respuesta_humana'; trabajo: TrabajoRespuestaHumana }
  | { tipo: 'envio_rechazado'; trabajo: TrabajoEnvioRechazado }
  /**
   * `resuelta`: la resolvió una persona (`conversation_resolved` o estado `resolved`). El paso a
   * «pending» que hace Chatwoot al reabrir con un mensaje nuevo (v4.17.1, `message.rb:425-433`) no lo es
   *: con él la ráfaga de antes sigue contando.
   */
  | { tipo: 'devolver_al_bot'; conversacionId: string; resuelta: boolean; retomar?: TrabajoTurno }
  /**
   * El cliente escribió en una conversación resuelta y Chatwoot la reabrió en `pending` (bandeja con el bot activo,
   * v4.17.1 `message.rb:425-435`), sin tocar la asignación. `persona`: quien la tenía asignada (id de usuario) o `null`;
   * `iaApagada`: la conversación trae la etiqueta `ia-apagada`.
   */
  | { tipo: 'reabierta'; conversacionId: string; persona: string | null; iaApagada: boolean }
  | { tipo: 'ignorar'; motivo: string };

export interface OpcionesClasificar {
  /** Ids de los usuarios técnicos de Chatwoot (H4): sus salientes no son respuestas humanas. */
  tecnicos?: readonly string[];
}

/**
 * Qué hacer con un evento ya autenticado. Se decide aquí, sin encolar: la
 * mayoría del tráfico de Chatwoot (mensajes salientes, notas, cambios de
 * estado de entrega, cambios que no importan) se descarta en microsegundos.
 */
export function clasificar(cuerpo: unknown, opciones: OpcionesClasificar = {}): Clasificacion {
  const evento = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as EventoChatwoot;

  // Resuelta o devuelta a «pending»: la conversación vuelve a ser del bot.
  if (evento.event === 'conversation_resolved' || (evento.event === 'conversation_status_changed' && (evento.status === 'pending' || evento.status === 'resolved'))) {
    const conversacionId = texto(evento.id);
    const resuelta = evento.event === 'conversation_resolved' || evento.status === 'resolved';
    if (!conversacionId) return { tipo: 'ignorar', motivo: 'evento de conversación sin id' };
    // «Que siga la IA»: de `open` a `pending` con lo último del cliente sin responder, el turno que lo retoma.
    const retomar = !resuelta && evento.event === 'conversation_status_changed' ? trabajoQueSigaLaIa(evento, conversacionId) : null;
    return { tipo: 'devolver_al_bot', conversacionId, resuelta, ...(retomar ? { retomar } : {}) };
  }

  // Una resuelta que el cliente reabre: el `conversation_updated` que sigue al cambio trae `resolved` → `pending` (el
  // `conversation_status_changed` llega sin `changed_attributes` y ya la devuelve al bot arriba).
  if (evento.event === 'conversation_updated' && estadoAnterior(evento.changed_attributes) === 'resolved' && estadoNuevo(evento.changed_attributes) === 'pending') {
    const conversacionId = texto(evento.id);
    if (!conversacionId) return { tipo: 'ignorar', motivo: 'evento de conversación sin id' };
    return { tipo: 'reabierta', conversacionId, persona: personaAsignada(evento.meta ?? {}), iaApagada: conEtiqueta(evento.labels, ETIQUETA_IA_APAGADA) };
  }

  // Sandbox (traspaso a una asesora y vuelta): en Chatwoot v4.17.1 el aviso `conversation_status_changed`
  // llega SIEMPRE con `changed_attributes: nil` (`Conversation#notify_status_change` pasa `status_change`, que tras el
  // commit ya está vacío; `base_listener.rb:32-38` lo descarta), así que de él nunca se sabe que venía de `open` y «Que
  // siga la IA» por cambio de estado no retomaba nada. El `conversation_updated` que Chatwoot manda justo después sí trae
  // `[{ status: { previous_value: 'open', current_value: 'pending' } }]` y el mismo cuerpo (la conversación con su último
  // mensaje): de ahí sale el turno que retoma. Si una versión futura arregla el primero, los dos encolan la misma llave
  // (`turno--<id del mensaje>`) y el mensaje se responde una sola vez.
  if (evento.event === 'conversation_updated' && estadoAnterior(evento.changed_attributes) === 'open' && estadoNuevo(evento.changed_attributes) === 'pending') {
    const conversacionId = texto(evento.id);
    if (!conversacionId) return { tipo: 'ignorar', motivo: 'evento de conversación sin id' };
    const retomar = trabajoQueSigaLaIa(evento, conversacionId);
    return { tipo: 'devolver_al_bot', conversacionId, resuelta: false, ...(retomar ? { retomar } : {}) };
  }

  // H5: un mensaje del bot que WhatsApp rechazó. Chatwoot avisa al bot con `message_updated`
  // (AgentBotListener#message_updated, v4.17.1 `app/listeners/agent_bot_listener.rb:46-53`; el
  // cambio a `failed` lo hace Messages::StatusUpdateService con `external_error`). El payload
  // (`Message#webhook_data`, `message.rb:181-194`) NO trae `status`: lo que dice que falló es
  // `external_error`, que StatusUpdateService solo deja con `failed` (status_update_service.rb:29-34).
  if (evento.event === 'message_updated') return rechazo(evento);

  if (evento.event !== 'message_created') return { tipo: 'ignorar', motivo: `evento ${evento.event ?? 'sin tipo'}` };
  if (evento.private) return { tipo: 'ignorar', motivo: 'nota privada' };

  // Saliente de una PERSONA del equipo (no del bot, no de una plantilla de
  // Chatwoot): cuenta como respuesta humana para el SLA del lead. H4: los
  // usuarios técnicos (el CRM, la lectura del agente) no son personas.
  if (evento.message_type === 'outgoing' && evento.sender?.type === 'user') {
    const remitente = texto(evento.sender.id);
    if (remitente !== null && (opciones.tecnicos ?? []).includes(remitente)) return { tipo: 'ignorar', motivo: 'saliente de un usuario técnico' };
    const mensajeId = texto(evento.id);
    const conversacionId = texto(evento.conversation?.id);
    const respondidoEn = instante(evento.created_at);
    if (!mensajeId || !conversacionId || !respondidoEn) return { tipo: 'ignorar', motivo: 'respuesta humana incompleta' };
    return { tipo: 'respuesta_humana', trabajo: { mensajeId, conversacionId, respondidoEn } };
  }

  // El resto de salientes incluye lo que envía el propio bot: procesarlo sería responderse a sí mismo.
  if (evento.message_type !== 'incoming') return { tipo: 'ignorar', motivo: `mensaje ${evento.message_type ?? 'sin tipo'}` };
  const mensajeId = texto(evento.id);
  const conversacionId = texto(evento.conversation?.id);
  if (!mensajeId || !conversacionId) return { tipo: 'ignorar', motivo: 'mensaje sin id o sin conversación' };

  // H13: solo un adjunto (foto, audio, documento, video, sticker, ubicación), o un mensaje que
  // WhatsApp no deja leer (Chatwoot pone su propio texto y `is_unsupported`,
  // `incoming_message_base_service.rb:84-90`): no hay texto del cliente. Antes se descartaba y
  // ella no recibía nada; ahora es un turno sin texto que pasa a personas. El adjunto no se baja.
  const atributos = atributosDe(evento.content_attributes);
  const sinSoporte = atributos['is_unsupported'] === true;
  const contenido = sinSoporte ? '' : (evento.content ?? '').trim();
  const lista = Array.isArray(evento.attachments) ? evento.attachments : [];
  // AGN INT-AG (fase 2, decisión del orquestador): un sticker se marca `sticker` (no `image`), para que la rama de 
  // actúe (decidir.ts, `decidirAdjunto`: a mitad de conversación no se responde; en el primer mensaje, el saludo).
  const adjuntos = lista.map((a) => (a && typeof a.file_type === 'string' ? (a.file_type === 'image' && esSticker(evento, a) ? 'sticker' : a.file_type) : 'file'));
  // una nota de voz sola (un único adjunto de audio con su URL) se puede transcribir.
  const audio = !contenido && lista.length === 1 ? notaDeVoz(lista[0]) : null;
  // AGN INT-AG (parte 2): una foto sola (un único adjunto de imagen con su URL) se puede leer con el modelo
  // (AGENTE_VISION, apagado por defecto). Un sticker no se lee.
  // (comprobantes en cualquier formato): también un documento con una imagen o un PDF (el comprobante
  // que el banco manda en PDF y el cliente reenvía como documento) y también con el texto que lo acompaña («ya pagué,
  // aquí está»: en WhatsApp es el pie de la foto o del documento). Con la lectura apagada, el turno sigue como hasta hoy.
  const unico = lista.length === 1 ? lista[0] : undefined;
  const imagen = unico && !(unico.file_type === 'image' && esSticker(evento, unico)) && !sinSoporte ? imagenDeAdjunto(unico) : null;
  // ANUNCIO (conv 816): el anuncio de Meta (`content_attributes.referral`, solo en el primer mensaje), sin
  // `ctwa_clid` ni los enlaces del CDN (anuncio.ts): lo guarda el turno en la conversación para los siguientes.
  const anuncio = anuncioDeAtributos(atributos);
  // un mensaje directo de Instagram o de Facebook (la bandeja lo dice en `conversation.channel`).
  const canalRed = redDeCanalChatwoot(evento.conversation?.channel);

  return {
    tipo: 'turno',
    trabajo: {
      mensajeId,
      conversacionId,
      texto: contenido,
      estadoChatwoot: evento.conversation?.status ?? 'desconocido',
      inboxId: texto(evento.inbox?.id),
      telefono: texto(evento.sender?.phone_number),
      contactoId: texto(evento.sender?.id),
      nombre: texto(evento.sender?.name),
      // la ventana de la ráfaga se mide desde la hora del mensaje, no desde el reintento.
      creadoEn: instante(evento.created_at),
      ...(typeof evento.source_id === 'string' && /^wamid[.]/.test(evento.source_id) ? { fuenteId: evento.source_id.slice(0, 200) } : {}),
      ...(contenido ? {} : { adjunto: adjuntos.length ? [...new Set(adjuntos)] : [sinSoporte ? 'no_soportado' : 'desconocido'] }),
      ...(audio ? { audio } : {}),
      ...(imagen ? { imagen } : {}),
      ...(evento.conversation?.meta ? { asignadoAlLlegar: personaAsignada(evento.conversation.meta) } : {}),
      ...(conEtiqueta(evento.conversation?.labels, ETIQUETA_IA_APAGADA) ? { iaApagada: true } : {}),
      ...(anuncio ? { anuncio } : {}),
      ...(canalRed ? { canalRed } : {}),
    },
  };
}

/**
 * «Que siga la IA» (INV-OTROS top 1): una persona devuelve la conversación al bot de `open` a `pending`
 * (el botón «IA en este chat» o «Marcar como pendiente») y lo último que no es nota ni actividad es un mensaje con texto
 * del cliente: el turno que lo responde ahora. Su `mensajeId` es el negativo del id de ese mensaje (la llave del
 * turno: la misma vuelta repetida no se responde dos veces) y `retomaDe`, el id. `null` si no viene de `open` (un
 * mensaje nuevo que reabre una conversación resuelta ya trae su propio turno), si lo último es del negocio o no tiene
 * texto (una foto o un audio se quedan para la asesora). Lo encola el controlador solo con AGENTE_QUE_SIGA_LA_IA.
 */
function trabajoQueSigaLaIa(evento: EventoChatwoot, conversacionId: string): TrabajoTurno | null {
  if (estadoAnterior(evento.changed_attributes) !== 'open') return null;
  const ultimo = Array.isArray(evento.messages) ? (evento.messages.at(-1) as Record<string, unknown> | undefined) : undefined;
  if (!ultimo || typeof ultimo !== 'object') return null;
  const tipo = ultimo['message_type'];
  if (!(tipo === 0 || tipo === 'incoming') || ultimo['private'] === true) return null;
  const id = Number(ultimo['id']);
  const contenido = typeof ultimo['content'] === 'string' ? ultimo['content'].trim() : '';
  if (!Number.isSafeInteger(id) || id <= 0 || !contenido) return null;
  return trabajoDeRetoma({
    conversacionId,
    mensaje: { id, texto: contenido, creadoEn: ultimo['created_at'] },
    inboxId: evento.inbox_id,
    meta: evento.meta ?? {},
    iaApagada: conEtiqueta(evento.labels, ETIQUETA_IA_APAGADA),
    canal: evento.channel,
  });
}

/** Lo que hace falta para el turno que retoma un mensaje del cliente que nadie respondió. */
export interface DatosRetoma {
  conversacionId: string;
  /** El mensaje del cliente que se retoma: su id en Chatwoot, su texto y su hora (ISO o segundos Unix). */
  mensaje: { id: number; texto: string; creadoEn: unknown };
  inboxId: unknown;
  /** `meta` de la conversación de Chatwoot: el contacto (`sender`) y quién la tiene (`assignee`). */
  meta: { sender?: { id?: number | string; name?: string; phone_number?: string | null } | null; assignee?: { id?: number | string } | null; assignee_type?: string | null };
  iaApagada: boolean;
  /**
   * el `channel_type` de la bandeja de la conversación (`Channel::Instagram`, `Channel::FacebookPage`…), si se
   * conoce. Solo Instagram y Facebook marcan el turno (`canalRed`); lo demás, como siempre.
   */
  canal?: unknown;
}

/**
 * El turno que responde un mensaje del cliente que nadie respondió. Lo usan «Que siga la IA» (la vuelta al bot
 * `open` → `pending`, `trabajoQueSigaLaIa`) y «La IA continúa» (el botón de la caja de respuesta, `ia-continua.ts`): un
 * solo sitio para la forma del turno, así los dos caminos dan la MISMA llave (`turno--<id>`) y una vuelta repetida, o
 * los dos caminos a la vez, nunca responden dos veces. Pasa por todas las reglas de un turno (decidir.ts, la relectura
 * antes de enviar, `razonParaNoRetomar`).
 */
export function trabajoDeRetoma(d: DatosRetoma): TrabajoTurno {
  const meta = d.meta ?? {};
  const canalRed: RedSocial | null = redDeCanalChatwoot(d.canal);
  return {
    mensajeId: String(-d.mensaje.id),
    retomaDe: d.mensaje.id,
    conversacionId: d.conversacionId,
    texto: d.mensaje.texto,
    estadoChatwoot: 'pending',
    inboxId: texto(d.inboxId),
    telefono: texto(meta.sender?.phone_number),
    contactoId: texto(meta.sender?.id),
    nombre: texto(meta.sender?.name),
    creadoEn: instante(d.mensaje.creadoEn),
    asignadoAlLlegar: personaAsignada(meta),
    ...(d.iaApagada ? { iaApagada: true } : {}),
    ...(canalRed ? { canalRed } : {}),
  };
}

/** El estado de antes en `changed_attributes` (`[{ status: { previous_value, current_value } }]`, o `{ status: [antes, ahora] }`). */
function estadoAnterior(cambios: unknown): string | null {
  const lista = Array.isArray(cambios) ? cambios : cambios && typeof cambios === 'object' ? [cambios] : [];
  for (const c of lista) {
    const status = (c as Record<string, unknown> | null)?.['status'];
    if (Array.isArray(status)) return typeof status[0] === 'string' ? status[0] : null;
    const previo = (status as Record<string, unknown> | null | undefined)?.['previous_value'];
    if (typeof previo === 'string') return previo;
  }
  return null;
}

/** El estado de después en `changed_attributes` (mismas dos formas que `estadoAnterior`). */
function estadoNuevo(cambios: unknown): string | null {
  const lista = Array.isArray(cambios) ? cambios : cambios && typeof cambios === 'object' ? [cambios] : [];
  for (const c of lista) {
    const status = (c as Record<string, unknown> | null)?.['status'];
    if (Array.isArray(status)) return typeof status[1] === 'string' ? status[1] : null;
    const actual = (status as Record<string, unknown> | null | undefined)?.['current_value'];
    if (typeof actual === 'string') return actual;
  }
  return null;
}

/** (v-06): ¿trae la lista de etiquetas del evento esta etiqueta? (Sin mayúsculas ni espacios; lo que no es lista, no.) */
function conEtiqueta(etiquetas: unknown, buscada: string): boolean {
  return Array.isArray(etiquetas) && etiquetas.some((e) => typeof e === 'string' && e.trim().toLowerCase() === buscada);
}

/** la nota de voz de un adjunto de audio (URL http(s) de Chatwoot), o `null`. */
function notaDeVoz(adjunto: { file_type?: string; data_url?: string; content_type?: string; file_size?: number } | undefined): TrabajoTurno['audio'] {
  if (!adjunto || adjunto.file_type !== 'audio' || typeof adjunto.data_url !== 'string') return null;
  const url = adjunto.data_url.trim();
  if (!/^https?:\/\//i.test(url) || url.length > 2_048) return null;
  return {
    url,
    tipo: typeof adjunto.content_type === 'string' ? adjunto.content_type.slice(0, 80) : null,
    bytes: typeof adjunto.file_size === 'number' && Number.isFinite(adjunto.file_size) ? adjunto.file_size : null,
  };
}

/**
 * AGN INT-AG (parte 2; fase 2: también marca el adjunto): ¿es un sticker? En Chatwoot 4.17.1 un sticker de WhatsApp llega como `file_type` `image`
 * (`incoming_message_service_helpers.rb:46`: `return :image if %w[image sticker]`), sin marca propia; en otros canales,
 * el mensaje trae `content_type` `sticker` (`message.rb:101`). Criterio del encargo INT-AG: una imagen WebP sin texto es
 * un sticker y no se lee [VERIFICAR contra la documentación de Meta que las fotos de WhatsApp nunca llegan en WebP].
 */
function esSticker(evento: EventoChatwoot, adjunto: { content_type?: string } | undefined): boolean {
  const tipo = (typeof adjunto?.content_type === 'string' ? adjunto.content_type : '').split(';')[0]?.trim().toLowerCase();
  return evento.content_type === 'sticker' || tipo === 'image/webp';
}

/** Id de la PERSONA asignada a la conversación (`meta.assignee` con tipo `User`), o `null`. */
function personaAsignada(meta: { assignee?: { id?: number | string } | null; assignee_type?: string | null }): string | null {
  if (!meta.assignee || (meta.assignee_type && meta.assignee_type !== 'User')) return null;
  return texto(meta.assignee.id);
}

/** H5: `message_updated` de un saliente PROPIO del bot con error de WhatsApp; lo demás se ignora. */
function rechazo(evento: EventoChatwoot): Clasificacion {
  if (evento.message_type !== 'outgoing' || evento.private) return { tipo: 'ignorar', motivo: 'actualización de un mensaje que no es un saliente público' };
  if (evento.sender?.type !== 'agent_bot') return { tipo: 'ignorar', motivo: 'actualización de un mensaje que no es del bot' };
  const error = errorExterno(evento.content_attributes);
  // `status` no viene en v4.17.1; si una versión futura lo trae, tiene que ser `failed`.
  if (!error || (evento.status !== undefined && evento.status !== 'failed')) return { tipo: 'ignorar', motivo: 'actualización de estado sin error' };
  // WhatsApp rechazó una nota de voz del agente. Antes se ignoraba («el texto ya había salido»,
  // cierto); desde C-06 la nota de voz va SOLA y el cliente se quedaba sin respuesta. Es un
  // envío rechazado: el turno reenvía su texto (o, si no puede, pasa a una persona como cualquier rechazo, H5).
  const notaDeVoz = !(evento.content ?? '').trim() && Array.isArray(evento.attachments) && evento.attachments.some((a) => a?.file_type === 'audio');
  const mensajeId = texto(evento.id);
  const conversacionId = texto(evento.conversation?.id);
  if (!mensajeId || !conversacionId) return { tipo: 'ignorar', motivo: 'rechazo sin id o sin conversación' };
  return {
    tipo: 'envio_rechazado',
    trabajo: { mensajeId, conversacionId, estadoChatwoot: evento.conversation?.status ?? 'desconocido', error: error.slice(0, 200), ...(notaDeVoz ? { notaDeVoz: true } : {}) },
  };
}

/**
 * `content_attributes` como objeto. Llega como objeto en el webhook, pero
 * Chatwoot lo guarda como cadena JSON (a veces dos veces codificada): se
 * aceptan las dos formas. Lo ilegible es un objeto vacío.
 */
export function atributosDe(valor: unknown): Record<string, unknown> {
  // ANUNCIO: la misma lectura que el anuncio (anuncio.ts), en un solo sitio.
  return objetoJson(valor);
}

/** El error de WhatsApp de un mensaje (`content_attributes.external_error`), o `null`. */
export function errorExterno(contentAttributes: unknown): string | null {
  const valor = atributosDe(contentAttributes)['external_error'];
  if (valor === null || valor === undefined) return null;
  const limpio = String(valor).trim();
  return limpio || null;
}

/** `created_at` llega como ISO en el mensaje y como segundos Unix en otros payloads. */
function instante(valor: unknown): string | null {
  if (typeof valor === 'number' && Number.isFinite(valor)) return new Date(valor * 1000).toISOString();
  if (typeof valor === 'string' && valor.trim()) {
    const fecha = new Date(valor);
    return Number.isNaN(fecha.getTime()) ? null : fecha.toISOString();
  }
  return null;
}

function texto(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  const limpio = String(valor).trim();
  return limpio || null;
}
