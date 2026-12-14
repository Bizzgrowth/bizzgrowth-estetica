import { Injectable } from '@nestjs/common';
import { Configuracion } from '../nucleo/configuracion';

/**
 * Lectura de Chatwoot para el CRM (demo, frente A).
 *
 * Solo lee. Las formas y los parámetros están verificados contra el código de
 * Chatwoot v4.17.1 que corre en producción (leído del contenedor
 * `chatwoot-negocio-rails`):
 *
 *  - `GET /conversations?status=all&page=N&sort_by=created_at_asc` →
 *    `{ data: { meta, payload: [...] } }`, 25 por página
 *    (`ConversationFinder#conversations`, `CONVERSATION_RESULTS_PER_PAGE`).
 *    Por fecha de creación ascendente: una conversación nueva cae al final y no
 *    corre las páginas que se están leyendo.
 *  - `GET /conversations?status=all&updated_within=S` → las actualizadas en
 *    los últimos S segundos, **sin paginar** (misma clase). Un mensaje nuevo
 *    toca `updated_at` (`Message#set_conversation_activity`).
 *  - `GET /conversations/:id/messages?after=X` → hasta 100 mensajes con id > X,
 *    en orden de creación (`MessageFinder#messages_after`).
 *  - `GET /inboxes` → `{ payload: [...] }`.
 *  - `GET /api/v1/profile` → el usuario dueño del token.
 *
 * El `id` de una conversación en la API es su `display_id`, el mismo de la URL
 * del panel de Chatwoot (`_conversation.json.jbuilder`).
 *
 * Token: `CHATWOOT_TOKEN_LECTURA` si está; si no, `CHATWOOT_TOKEN` (el de
 * administración, que ve todas las bandejas: `User#assigned_inboxes`). Un token
 * de rol agente solo ve las bandejas de las que es miembro.
 */

export interface ConversacionChatwootLeida {
  id: number;
  inbox_id: number;
  status: string;
  created_at: number;
  updated_at?: number;
  last_activity_at?: number;
  labels?: string[];
  /** Lo que pone el agente: `ficha_crm`, `interes` y, desde PIPELINE-AUTO, `paso_agenda`. */
  custom_attributes?: Record<string, unknown> | null;
  /** Atributos adicionales de la conversación (`_conversation.json.jbuilder:41`), p. ej. para reconocer los DM de Instagram. */
  additional_attributes?: Record<string, unknown> | null;
  meta?: {
    sender?: { id?: number; phone_number?: string | null } | null;
    /**
     * PIPELINE-AUTO: a quién está asignada. Chatwoot v4.17.1
     * (`app/views/api/v1/conversations/partials/_conversation.json.jbuilder:5-20`,
     * leído en producción) pone `meta.assignee` y
     * `meta.assignee_type` ('User' o 'AgentBot'). Solo se lee el id y el tipo.
     */
    assignee?: { id?: number } | null;
    assignee_type?: string | null;
  } | null;
}

export interface MensajeChatwootLeido {
  id: number;
  content: string | null;
  /** 0 entrante, 1 saliente, 2 actividad, 3 plantilla (`Message.message_types`). */
  message_type: number;
  private?: boolean;
  created_at: number;
  sender?: { id?: number; name?: string; available_name?: string; type?: string } | null;
  /**
   * a qué mensaje responde. Chatwoot v4.17.1 lo devuelve en `/messages`
   * (`app/views/api/v1/models/_message.json.jbuilder:9`). Una respuesta de
   * botón de plantilla llega como mensaje entrante con `content` = texto del
   * botón (`app/services/whatsapp/incoming_message_service_helpers.rb:32`),
   * `in_reply_to` = id en Chatwoot del mensaje de plantilla, si lo encuentra en
   * esa conversación, e `in_reply_to_external_id` = su wamid (`context.id` de
   * Meta; mismo archivo, l.79-86, e `incoming_message_base_service.rb:179-180`).
   * CRM-ANUNCIO: `referral`, el anuncio de clic a WhatsApp; el
   * conjunto puede llegar como texto JSON (así está en la base): ver
   * `referral-chatwoot.ts`.
   */
  content_attributes?: { in_reply_to?: number | string | null; in_reply_to_external_id?: string | null; referral?: unknown } | string | null;
  /** Los mensajes de WhatsApp llevan el wamid. */
  source_id?: string | null;
}

export interface BandejaChatwoot {
  id: number;
  name: string;
  /**
   * el canal (`Channel::Whatsapp`, `Channel::Api`…) y el webhook de una bandeja API, para reconocer
   * las de los números por QR (`modulos/crm/bandejas-qr.ts`). Opcionales: los dobles de las pruebas no los traen.
   */
  channel_type?: string | null;
  webhook_url?: string | null;
  /**
   * el proveedor de una bandeja de WhatsApp (`whatsapp_cloud` = API oficial de Meta), para reconocer
   * las líneas oficiales adicionales (`modulos/crm/bandejas-oficiales.ts`). Opcional, como los dos de arriba.
   */
  provider?: string | null;
}

/** Conversaciones por página de `GET /conversations` (`CONVERSATION_RESULTS_PER_PAGE` de Chatwoot, 25 por defecto; sin definir en producción, medido). */
export const POR_PAGINA = 25;

/**
 * Tope de SEGURIDAD de una lista completa: 50.000 conversaciones.
 * Hasta entonces el tope eran 80 páginas, es decir, 1.975 conversaciones en toda la cuenta. La cuenta tenía 160
 * y crece unas 165 al día (medido), así que hacia la pasada completa habría fallado siempre. Ahora la lectura es
 * la misma página a página, sin tope fijo de trabajo: la frenan este tope (memoria) y {@link LISTA_TIEMPO_MAXIMO_MS}
 * (carga de Chatwoot).
 */
export const CONVERSACIONES_MAXIMAS = 50_000;
/** {@link CONVERSACIONES_MAXIMAS} en páginas de {@link POR_PAGINA}: 2.000. */
export const PAGINAS_MAXIMAS = CONVERSACIONES_MAXIMAS / POR_PAGINA;

/**
 * Corte por tiempo de una lista completa: 5 min. Una página tardó entre 176 y 515 ms en producción (160
 * conversaciones). A 0,4 s por página caben unas 750 páginas, ~18.700 conversaciones. Si se pasa, la lista falla con su
 * motivo. El sincronizador sigue con la lectura incremental y espera para reintentar (`sincronizador-chatwoot.ts`).
 */
export const LISTA_TIEMPO_MAXIMO_MS = 5 * 60_000;

/** Lo que cuenta la lista completa (lo rellena `todasLasConversaciones`). */
export interface InformeLista {
  paginas: number;
  /** Milisegundos que lleva la lista, de reloj real. Se rellena también si falla: el sincronizador espera en proporción. */
  ms?: number;
}

export interface OpcionesLista {
  informe?: InformeLista;
  /** Tope de páginas. Por defecto {@link PAGINAS_MAXIMAS}; las pruebas lo bajan. */
  paginasMaximas?: number;
  /** Corte por tiempo. Por defecto {@link LISTA_TIEMPO_MAXIMO_MS}; las pruebas lo bajan. */
  tiempoMaximoMs?: number;
}

/**
 * Solo los campos de {@link ConversacionChatwootLeida}, que son los únicos que leen el sincronizador y la exportación.
 * Una conversación de la lista ocupa unos 3,1-3,5 KB (medido), porque trae el contacto, el último mensaje
 * y más. Sin esos datos, la lista que se guarda en memoria es varias veces menor. Copia solo las claves
 * presentes, sin inventar `undefined`.
 */
export function proyectar(c: ConversacionChatwootLeida): ConversacionChatwootLeida {
  const fuente = c as unknown as Record<string, unknown>;
  const r: Record<string, unknown> = {};
  for (const k of ['id', 'inbox_id', 'status', 'created_at', 'updated_at', 'last_activity_at', 'labels', 'custom_attributes', 'additional_attributes']) {
    if (k in fuente) r[k] = fuente[k];
  }
  if ('meta' in fuente) {
    const meta = fuente['meta'];
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      const m = meta as Record<string, unknown>;
      const rm: Record<string, unknown> = {};
      if ('sender' in m) rm['sender'] = solo(m['sender'], ['id', 'phone_number']);
      if ('assignee' in m) rm['assignee'] = solo(m['assignee'], ['id']);
      if ('assignee_type' in m) rm['assignee_type'] = m['assignee_type'];
      r['meta'] = rm;
    } else {
      r['meta'] = meta;
    }
  }
  return r as unknown as ConversacionChatwootLeida;
}

function solo(valor: unknown, claves: readonly string[]): unknown {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return valor;
  const v = valor as Record<string, unknown>;
  const r: Record<string, unknown> = {};
  for (const k of claves) if (k in v) r[k] = v[k];
  return r;
}

/** Tope de mensajes por conversación y pasada: 10 llamadas de 100. */
export const LLAMADAS_MENSAJES_MAXIMAS = 10;

@Injectable()
export class LectorChatwoot {
  constructor(private readonly configuracion: Configuracion) {}

  /** Hay URL, token y cuenta. */
  configurado(): boolean {
    return this.configuracion.chatwoot !== null;
  }

  cuenta(): string | null {
    return this.configuracion.chatwoot?.cuentaId ?? null;
  }

  async bandejas(): Promise<BandejaChatwoot[]> {
    const respuesta = await this.llamar<{ payload?: BandejaChatwoot[] }>('/inboxes');
    // Solo id, nombre, canal, webhook y proveedor: nunca `hmac_token`, `secret` ni `provider_config` (lleva la clave de
    // Meta), que Chatwoot da a un administrador.
    return (respuesta.payload ?? []).map(b => ({
      id: Number(b.id),
      name: String(b.name ?? ''),
      channel_type: typeof b.channel_type === 'string' ? b.channel_type : null,
      webhook_url: typeof b.webhook_url === 'string' && b.webhook_url.trim() ? b.webhook_url.trim() : null,
      provider: typeof b.provider === 'string' && b.provider.trim() ? b.provider.trim() : null,
    }));
  }

  /**
   * Todas las conversaciones de la cuenta (todas las bandejas y estados), por páginas, con solo los campos que lee el CRM
   * ({@link proyectar}).
   *
   * **Sin tope fijo.** Las llamadas son las de siempre: `created_at_asc`,
   * página a página, hasta una página vacía. Las frenan dos límites de seguridad: {@link PAGINAS_MAXIMAS} (memoria)
   * y {@link LISTA_TIEMPO_MAXIMO_MS} (carga de Chatwoot). Al pasarse de cualquiera, la lista lanza con su motivo. Hasta
   * 1.975 conversaciones, el resultado y las llamadas son los de antes.
   *
   */
  async todasLasConversaciones(opciones: OpcionesLista = {}): Promise<ConversacionChatwootLeida[]> {
    const { informe } = opciones;
    const paginasMaximas = opciones.paginasMaximas ?? PAGINAS_MAXIMAS;
    const tiempoMaximoMs = opciones.tiempoMaximoMs ?? LISTA_TIEMPO_MAXIMO_MS;
    const inicio = Date.now();
    let paginas = 0;
    const pedir = async (consulta: string): Promise<ConversacionChatwootLeida[]> => {
      const transcurrido = Date.now() - inicio;
      if (informe) informe.ms = transcurrido;
      if (transcurrido > tiempoMaximoMs) {
        throw new Error(
          `La lista de conversaciones de Chatwoot pasó de ${Math.round(tiempoMaximoMs / 1000)} s (${paginas} páginas leídas): se corta para no cargar a Chatwoot.`,
        );
      }
      paginas += 1;
      if (informe) informe.paginas = paginas;
      const respuesta = await this.llamar<{ data?: { payload?: ConversacionChatwootLeida[] } }>(`/conversations?${consulta}`);
      if (informe) informe.ms = Date.now() - inicio;
      return (respuesta.data?.payload ?? []).map(proyectar);
    };
    const todas: ConversacionChatwootLeida[] = [];
    for (let pagina = 1; pagina <= paginasMaximas; pagina++) {
      const lote = await pedir(`status=all&assignee_type=all&sort_by=created_at_asc&page=${pagina}`);
      todas.push(...lote);
      if (lote.length === 0) return todas;
      if (pagina === paginasMaximas) {
        throw new Error(`Más de ${paginasMaximas} páginas de conversaciones (${paginasMaximas * POR_PAGINA}): el tope de seguridad de la lectura en memoria.`);
      }
    }
    return todas;
  }

  /**
   * La bandeja de una conversación (`inbox_id` de `conversations#show`), o `null` si no la trae. Lo usa la entrada al
   * pipeline estandarizado de un lead recién creado (`pipeline-asesoras/pipeline-estandar.ts`) cuando la foto del
   * sincronizador todavía no tiene esa conversación. Solo el número de la bandeja: nada del cliente.
   */
  async bandejaDe(conversacion: number): Promise<number | null> {
    const respuesta = await this.llamar<{ inbox_id?: unknown }>(`/conversations/${encodeURIComponent(String(conversacion))}`);
    const bandeja = Number(respuesta.inbox_id);
    return Number.isSafeInteger(bandeja) && bandeja > 0 ? bandeja : null;
  }

  /**
   * Un contacto (`contacts#show`, su `payload`): nombre, teléfono y `contact_inboxes`, que solo trae este endpoint
   * (`api/v1/models/_contact.json.jbuilder` de v4.17.1, leído en producción). Lo usa el alta desde Chatwoot
   * (`interno/alta-desde-chatwoot.ts`, decisión 3 «El CRM crea la ficha») para comprobar que el teléfono es el de
   * su WhatsApp en la bandeja antes de abrir un lead. `null` si Chatwoot no trae un objeto.
   */
  async contacto(id: number): Promise<Record<string, unknown> | null> {
    const respuesta = await this.llamar<{ payload?: unknown }>(`/contacts/${encodeURIComponent(String(id))}`);
    const p = respuesta.payload;
    return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
  }

  /** Las conversaciones actualizadas en los últimos `segundos`. */
  async conversacionesActualizadas(segundos: number): Promise<ConversacionChatwootLeida[]> {
    const ventana = Math.max(1, Math.ceil(segundos));
    const respuesta = await this.llamar<{ data?: { payload?: ConversacionChatwootLeida[] } }>(
      `/conversations?status=all&assignee_type=all&updated_within=${ventana}`,
    );
    return respuesta.data?.payload ?? [];
  }

  /** Mensajes con id mayor que `despuesDe`, en orden, hasta agotar o llegar al tope. */
  async mensajesDespuesDe(conversacion: number, despuesDe: number): Promise<{ mensajes: MensajeChatwootLeido[]; completo: boolean }> {
    const mensajes: MensajeChatwootLeido[] = [];
    let cursor = despuesDe;
    for (let llamada = 0; llamada < LLAMADAS_MENSAJES_MAXIMAS; llamada++) {
      const respuesta = await this.llamar<{ payload?: MensajeChatwootLeido[] }>(`/conversations/${conversacion}/messages?after=${cursor}`);
      const lote = (respuesta.payload ?? []).filter(m => Number(m.id) > cursor).sort((a, b) => a.id - b.id);
      mensajes.push(...lote);
      if (lote.length < 100) return { mensajes, completo: true };
      cursor = lote[lote.length - 1]!.id;
    }
    return { mensajes, completo: false };
  }

  /**
   * los mensajes de una conversación desde el de id `desde` (incluido), en UNA llamada
   * (`?after=desde-1`, hasta 100; `MessageFinder#messages_after`, v4.17.1 `app/finders/message_finder.rb:89-91`). Es
   * lo que usa el trabajo de entregas de campañas para leer el `status` y el `external_error` de cada mensaje de
   * campaña. No lanza por la respuesta de Chatwoot: devuelve el código HTTP (`ok` falso con 404, 429, 5xx…) para que el
   * trabajo decida si sigue, espera o se salta la conversación. Sí lanza si la red falla.
   */
  async mensajesDesde(conversacion: number, desde: number): Promise<{ ok: true; mensajes: unknown[] } | { ok: false; http: number; reintentarEnMs: number | null }> {
    const ruta = `/conversations/${encodeURIComponent(String(conversacion))}/messages?after=${Math.max(0, desde - 1)}`;
    const respuesta = await this.pedir(ruta);
    if (!respuesta.ok) {
      await respuesta.body?.cancel().catch(() => undefined);
      const espera = Number(respuesta.headers.get('retry-after'));
      return { ok: false, http: respuesta.status, reintentarEnMs: Number.isFinite(espera) && espera > 0 ? Math.min(espera, 600) * 1000 : null };
    }
    const cuerpo = (await respuesta.json().catch(() => ({}))) as { payload?: unknown };
    return { ok: true, mensajes: Array.isArray(cuerpo.payload) ? cuerpo.payload : [] };
  }

  /** Id del usuario dueño de un token (para reconocer al usuario técnico del CRM). */
  async idDelToken(token: string): Promise<number | null> {
    const config = this.configuracion.chatwoot;
    if (!config) return null;
    const respuesta = await fetch(`${config.url}/api/v1/profile`, {
      headers: { api_access_token: token },
      signal: AbortSignal.timeout(10_000),
    });
    if (!respuesta.ok) return null;
    const perfil = (await respuesta.json().catch(() => ({}))) as { id?: number };
    return typeof perfil.id === 'number' ? perfil.id : null;
  }

  private token(): string {
    const lectura = (process.env.CHATWOOT_TOKEN_LECTURA ?? '').trim();
    return lectura || (this.configuracion.chatwoot?.token ?? '');
  }

  private pedir(ruta: string): Promise<Response> {
    const config = this.configuracion.chatwoot;
    if (!config) return Promise.reject(new Error('Chatwoot no está conectado al CRM.'));
    return fetch(`${config.url}/api/v1/accounts/${config.cuentaId}${ruta}`, {
      headers: { api_access_token: this.token() },
      signal: AbortSignal.timeout(10_000),
    });
  }

  private async llamar<T>(ruta: string): Promise<T> {
    const respuesta = await this.pedir(ruta);
    if (!respuesta.ok) {
      // Sin el cuerpo: puede traer datos de la conversación. El código basta para saber qué pasó.
      throw new Error(`Chatwoot respondió ${respuesta.status} a GET ${ruta.split('?')[0]}`);
    }
    return (await respuesta.json()) as T;
  }
}
