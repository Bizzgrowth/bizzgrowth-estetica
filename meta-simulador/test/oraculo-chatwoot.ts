import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Oráculo: lo que hace Chatwoot v4.17.1 con lo que le da el simulador,
 * reescrito en TypeScript a partir del código leído en el contenedor de
 * producción. Cada función cita su origen. Las pruebas pasan el
 * payload del simulador por aquí: si Chatwoot no lo entendería, fallan.
 *
 * Es deliberadamente independiente de src/: no importa nada del simulador.
 */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** meta_token_verify_concern.rb:28-38: `sha256=` + HMAC hex del raw_post, comparado en tiempo constante. */
export function chatwootAceptaFirma(secretos: string[], cuerpoCrudo: string, cabecera: string | undefined): boolean {
  if (!cabecera?.startsWith('sha256=')) return false;
  return secretos.some((s) => {
    if (!s) return false;
    const esperada = Buffer.from(`sha256=${createHmac('sha256', s).update(cuerpoCrudo).digest('hex')}`);
    const dada = Buffer.from(cabecera);
    return esperada.length === dada.length && timingSafeEqual(esperada, dada);
  });
}

/**
 * webhook_channel_finder_service.rb:12-20 (+ whatsapp_events_job.rb:146-161):
 * con object whatsapp_business_account, canal = el del número `+<dígitos de
 * display_phone_number>` y solo si `phone_number_id` coincide.
 */
export function chatwootEncuentraCanal(payload: Json, canal: { numero: string; phoneNumberId: string }): boolean {
  if (payload.object !== 'whatsapp_business_account') return false;
  const metadata = payload.entry?.[0]?.changes?.[0]?.value?.metadata ?? {};
  const digitos = String(metadata.display_phone_number ?? '').replace(/[^0-9]/g, '');
  if (!digitos) return false;
  return `+${digitos}` === canal.numero && metadata.phone_number_id === canal.phoneNumberId;
}

export type Lectura =
  | { tipo: 'estado'; id: string; status: string; externalError: string | null }
  | {
      tipo: 'mensaje';
      sourceId: string;
      messageType: string;
      content: string | null;
      contacto: { nombre: string; telefono: string | null };
      inReplyToExternalId: string | null;
      /** Si hay adjunto: id de media que Chatwoot intentará descargar y su file_type. */
      adjunto: { id: string; fileType: string } | null;
    }
  | { tipo: 'ignorado'; motivo: string };

/** incoming_message_service_helpers.rb:45-53 */
function fileContentType(tipo: string): string {
  if (['image', 'sticker'].includes(tipo)) return 'image';
  if (['audio', 'voice'].includes(tipo)) return 'audio';
  if (tipo === 'video') return 'video';
  if (tipo === 'location') return 'location';
  if (tipo === 'contacts') return 'contact';
  return 'file';
}

/** incoming_message_service_helpers.rb:27-36 */
function messageContent(m: Json): string | null {
  if (m.interactive?.nfm_reply) return '(flow response)';
  return m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.name?.formatted_name ?? null;
}

/**
 * incoming_message_whatsapp_cloud_service.rb:7-9 y incoming_message_base_service.rb:10-18, 27-47,
 * 49-66, 100-105, 130-148, 163-194; identifier_helper.rb:122-188.
 */
export function chatwootLee(payload: Json): Lectura {
  const valor = payload.entry?.[0]?.changes?.[0]?.value;
  if (!valor) return { tipo: 'ignorado', motivo: 'sin entry[0].changes[0].value' };

  if (Array.isArray(valor.statuses) && valor.statuses.length) {
    const s = valor.statuses[0];
    const externalError = s.status === 'failed' && s.errors?.length ? `${s.errors[0].code}: ${s.errors[0].title}` : null;
    return { tipo: 'estado', id: s.id, status: s.status, externalError };
  }

  const mensajes = valor.messages ?? valor.message_echoes;
  if (!Array.isArray(mensajes) || !mensajes.length) return { tipo: 'ignorado', motivo: 'sin messages' };
  const m = mensajes[0];
  const tipo = m.type;
  if (['reaction', 'ephemeral', 'request_welcome'].includes(tipo)) return { tipo: 'ignorado', motivo: `tipo ${tipo}` };

  const contacto = valor.contacts?.[0];
  if (!contacto) return { tipo: 'ignorado', motivo: 'sin contacts[0]: Chatwoot no crea contacto' };
  const identificador = String(contacto.wa_id || m.from || '');
  const telefono = /^\d{1,15}$/.test(identificador) ? `+${identificador}` : null;
  const nombre = contacto.profile?.name || identificador;

  let content = messageContent(m);
  let adjunto: { id: string; fileType: string } | null = null;
  if (!['text', 'button', 'interactive', 'location', 'contacts'].includes(tipo)) {
    const carga = m[tipo] ?? {};
    content = content ?? carga.caption ?? null;
    adjunto = { id: carga.id, fileType: fileContentType(tipo) };
  }
  return {
    tipo: 'mensaje',
    sourceId: String(m.id),
    messageType: tipo,
    content,
    contacto: { nombre, telefono },
    inReplyToExternalId: m.context?.id ?? null,
    adjunto,
  };
}

/**
 * Descarga de un adjunto entrante (incoming_message_whatsapp_cloud_service.rb:11-28):
 * GET {base}/v13.0/{media_id} (whatsapp_cloud_service.rb:95-97) con las
 * cabeceras del canal; 401 → authorization_error!; luego Down.download(url)
 * con las mismas cabeceras. Nombre: Content-Disposition o la ruta
 * (down-5.4.0/lib/down/net_http.rb:382-384).
 */
export async function chatwootDescarga(base: string, mediaId: string, apiKey = '') {
  const cabeceras = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  const r = await fetch(`${base}/v13.0/${mediaId}`, { headers: cabeceras });
  if (r.status === 401) return { ok: false as const, motivo: 'authorization_error' };
  if (!r.ok) return { ok: false as const, motivo: `GET media ${r.status}` };
  const url = (await r.json()).url;
  if (typeof url !== 'string') return { ok: false as const, motivo: 'sin url' };
  const d = await fetch(url, { headers: cabeceras });
  if (!d.ok) return { ok: false as const, motivo: `descarga ${d.status}` };
  const disp = d.headers.get('content-disposition') ?? '';
  const nombre =
    decodeURIComponent(/filename\*=UTF-8''(\S+)/.exec(disp)?.[1] ?? /filename="([^"]*)"/.exec(disp)?.[1] ?? '') ||
    new URL(url).pathname.split('/').pop() ||
    null;
  return { ok: true as const, bytes: Buffer.from(await d.arrayBuffer()), contentType: d.headers.get('content-type'), nombre };
}

/** whatsapp_cloud_service.rb:47-62: recursión mientras haya paging.cursors.after. Tope 10 para detectar un bucle. */
export async function chatwootSincronizaPlantillas(base: string, wabaId: string, apiKey = '') {
  let llamadas = 0;
  const pedir = async (after?: string): Promise<Json[] | null> => {
    llamadas += 1;
    if (llamadas > 10) throw new Error('Chatwoot no terminaría: siempre hay paging.cursors.after');
    const url = new URL(`${base}/v14.0/${wabaId}/message_templates`);
    if (after) url.searchParams.set('after', after);
    const r = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
    if (!r.ok) return null;
    const cuerpo = await r.json();
    const siguiente = cuerpo?.paging?.cursors?.after;
    if (siguiente) {
      const resto = await pedir(siguiente);
      return [...cuerpo.data, ...(resto ?? [])];
    }
    return cuerpo.data;
  };
  const plantillas = await pedir();
  return { plantillas, llamadas };
}

/** whatsapp_cloud_service.rb:64-76 (alta de un canal: provider_config cambiado). */
export async function chatwootValidaCanal(base: string, cfg: { business_account_id: string; phone_number_id: string; api_key: string }) {
  const r = await fetch(`${base}/v14.0/${cfg.business_account_id}/message_templates?access_token=${cfg.api_key}`);
  if (!r.ok) return false;
  const t = await fetch(`${base}/v14.0/${cfg.business_account_id}/phone_numbers?fields=id&limit=100&access_token=${cfg.api_key}`);
  const cuerpo = await t.json().catch(() => null);
  const ids = cuerpo && typeof cuerpo === 'object' && Array.isArray(cuerpo.data) ? cuerpo.data : [];
  return t.ok && ids.some((n: Json) => n.id === String(cfg.phone_number_id));
}

/** template_processor_service.rb:21-27 */
export function chatwootEncuentraPlantilla(plantillas: Json[], nombre: string, idioma: string): Json | undefined {
  return plantillas.find((t) => t.name === nombre && t.language?.toLowerCase() === idioma.toLowerCase() && t.status?.toLowerCase() === 'approved');
}

/** base_service.rb:34-42 y :44-55: id del mensaje o el error que guarda como external_error. */
export function chatwootProcesaRespuesta(status: number, cuerpo: Json): { sourceId: string | null; externalError: string | null } {
  if (status >= 200 && status < 300 && !cuerpo?.error) return { sourceId: cuerpo.messages[0].id, externalError: null };
  return { sourceId: null, externalError: cuerpo?.error?.message ?? null };
}

/** Cuerpos que construye Chatwoot (whatsapp_cloud_service.rb y base_service.rb), para mandarlos al simulador. */
export const chatwootConstruye = {
  /** :128-142 (context nulo si no responde a nada, :233-240) */
  texto: (to: string, texto: string, respondeA?: string) => ({
    messaging_product: 'whatsapp',
    context: respondeA ? { message_id: respondeA } : null,
    to,
    text: { body: texto },
    type: 'text',
  }),
  /** :14-33 y :196-231 */
  plantilla: (to: string, nombre: string, idioma: string, componentes: Json[]) => ({
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to,
    type: 'template',
    template: { name: nombre, language: { policy: 'deterministic', code: idioma }, components: componentes },
  }),
  /** :242-257 + base_service.rb:71-119 (action como cadena JSON) */
  interactivo: (to: string, texto: string, items: { title: string; value: string }[]) => {
    const accion =
      items.length <= 3
        ? { buttons: items.map((i) => ({ type: 'reply', reply: { id: i.value, title: i.title } })) }
        : { button: 'Choose an item', sections: [{ rows: items.map((i) => ({ id: i.value, title: i.title })) }] };
    return {
      messaging_product: 'whatsapp',
      to,
      interactive: { type: items.length <= 3 ? 'button' : 'list', body: { text: texto }, action: JSON.stringify(accion) },
      type: 'interactive',
    };
  },
  /** :144-162 y :188-194 */
  adjunto: (to: string, tipo: 'image' | 'audio' | 'video' | 'document', link: string, pie?: string, nombre?: string) => {
    const contenido: Json = { link };
    if (tipo !== 'audio') contenido.caption = pie ?? '';
    if (tipo === 'document') contenido.filename = nombre;
    return { messaging_product: 'whatsapp', context: null, to, type: tipo, [tipo]: contenido };
  },
};
