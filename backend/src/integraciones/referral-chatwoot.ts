/**
 * El `referral` de Meta (anuncio de clic a WhatsApp) en los mensajes de Chatwoot. Funciones puras: sin red ni base.
 *
 * Chatwoot v4.17.1 lo guarda en `content_attributes.referral` del mensaje entrante
 * (`app/services/whatsapp/incoming_message_base_service.rb:178-183`, `incoming_message_service_helpers.rb:93-97`) y la
 * API lo devuelve en `content_attributes` (`app/views/api/v1/models/_message.json.jbuilder:9`). Formas medidas el
 * en producción (solo claves y tipos):
 *  - en la base, `messages.content_attributes` (columna `json`) guarda el JSON entero como TEXTO
 *    (`json_typeof` = `string`) y, dentro, `referral` es un objeto;
 *  - `GET …/conversations/816/messages?after=0` lo da como objeto, con `referral` objeto.
 * Claves del `referral`: body, ctwa_clid, headline, media_type, source_id, source_type, source_url, thumbnail_url,
 * video_url, welcome_message. Se aceptan `content_attributes` y `referral` como objeto o como texto JSON, para no
 * depender del camino (API, webhook o lectura directa) ni de una versión de Chatwoot.
 *
 * Lo usan el clic de la API de conversiones (`meta-capi/reglas-meta-capi.ts`, `clicDeAnuncio`) y el origen del lead
 * (`crm/anuncio-derivado.ts`). Este archivo no guarda nada: quien lo llama decide qué conserva (el `ctwa_clid`, nada:
 * ).
 */

/** Tope del texto JSON que se interpreta (un `content_attributes` real mide ~2 KB). Más largo: se ignora. */
const LARGO_MAXIMO_JSON = 64_000;

type Objeto = Record<string, unknown>;

/** Un objeto JSON, venga como objeto o como texto JSON. Cualquier otra cosa (lista, número, texto que no es un objeto): `null`. */
export function objetoJson(valor: unknown): Objeto | null {
  if (valor && typeof valor === 'object' && !Array.isArray(valor)) return valor as Objeto;
  if (typeof valor !== 'string' || valor.length > LARGO_MAXIMO_JSON) return null;
  const texto = valor.trim();
  if (!texto.startsWith('{')) return null;
  try {
    const leido: unknown = JSON.parse(texto);
    return leido && typeof leido === 'object' && !Array.isArray(leido) ? (leido as Objeto) : null;
  } catch {
    return null;
  }
}

/** El `referral` de un mensaje (`content_attributes.referral`), con las dos capas en objeto o en texto JSON; si no, `null`. */
export function referralDe(mensaje: unknown): Objeto | null {
  const m = objetoJson(mensaje);
  if (!m) return null;
  const atributos = objetoJson(m['content_attributes']);
  return atributos ? objetoJson(atributos['referral']) : null;
}

/** Entrante y público: `message_type` 0 (la API) o `incoming` (los webhooks), y no es una nota privada. */
export function esEntrantePublico(mensaje: Objeto): boolean {
  return (mensaje['message_type'] === 0 || mensaje['message_type'] === 'incoming') && mensaje['private'] !== true;
}

export interface ReferralEntrante {
  /** El id del mensaje en Chatwoot. */
  mensajeId: number;
  /** `created_at` del mensaje en ms epoch (Chatwoot da segundos), o `null` si no lo trae. */
  creadoEn: number | null;
  referral: Objeto;
}

/**
 * Los `referral` de los mensajes entrantes y públicos, del más viejo al más nuevo (por id). Acepta lo que devuelve
 * `GET /conversations/:id/messages?after=0` (los 100 primeros, en orden) u otra lista de mensajes; lo que no sea una
 * lista, `[]`.
 */
export function referralsEntrantes(mensajes: unknown): ReferralEntrante[] {
  if (!Array.isArray(mensajes)) return [];
  const salida: ReferralEntrante[] = [];
  for (const crudo of mensajes) {
    const m = objetoJson(crudo);
    if (!m || !esEntrantePublico(m)) continue;
    const referral = referralDe(m);
    if (!referral) continue;
    const id = Number(m['id']);
    const creado = Number(m['created_at']);
    salida.push({
      mensajeId: Number.isSafeInteger(id) ? id : Number.MAX_SAFE_INTEGER,
      creadoEn: Number.isFinite(creado) && creado > 0 ? (creado < 1e12 ? creado * 1000 : creado) : null,
      referral,
    });
  }
  return salida.sort((a, b) => a.mensajeId - b.mensajeId);
}
