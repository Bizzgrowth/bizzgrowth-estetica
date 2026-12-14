import { referralsEntrantes } from '../../integraciones/referral-chatwoot';

/**
 * El anuncio de clic a WhatsApp por el que llegó una conversación (CRM-ANUNCIO, del
 * «el cliente vino de esta publicidad, debo obtener todos los datos de por donde vino»). Funciones puras.
 *
 * Sale del `referral` de Meta del PRIMER mensaje entrante que lo trae con `source_type = 'ad'`
 * (`integraciones/referral-chatwoot.ts`). Solo se quedan los datos del anuncio: el id (`source_id`), el titular
 * (`headline`), el enlace (`source_url`), el tipo de medio (`media_type`) y cuándo escribió (datos del anuncio; en el
 * lead dicen por qué anuncio llegó esa persona: dato personal no sensible [VERIFICAR]; se borran con el
 * lead; el trigger impide cambiarlos con UPDATE).
 *
 * NO se quedan, a propósito:
 * `ctwa_clid`: Meta lo define como «a personal identifier, unique per click»; mandarlo a Meta es (abierta) y el
 * CRM no lo guarda (`meta-capi/mensajes-chatwoot.ts`: «lo manda y lo descarta»). Chatwoot ya lo conserva: si lo
 *    pide, se lee de allí en el momento del envío;
 *  - `body` (el texto del anuncio, ~700 caracteres), `thumbnail_url` y `video_url` (enlaces firmados de la CDN de Meta
 *    que caducan) y `welcome_message`: no los pidió nadie y no ayudan a la asesora.
 * Un `referral` de `source_type = 'post'` (una publicación, no un anuncio) no es un anuncio y no cuenta.
 */
export interface AnuncioDerivado {
  /** `source_id`: el id del anuncio en Meta (dígitos; 18 en el medido). */
  id: string;
  /** `headline`, sin caracteres de control y con {@link LARGO_TITULAR} como mucho; `null` si no trae. */
  titular: string | null;
  /** `source_url`, solo `https://` (la ficha lo pinta como enlace); `null` si no trae o no es https. */
  url: string | null;
  /** `media_type` (`video`, `image`…), en minúsculas; `null` si no trae o es raro. */
  tipoMedio: string | null;
  /** `created_at` del mensaje que trajo el anuncio, en ms epoch: el primer contacto por ese anuncio. */
  en: number;
  /** El id del mensaje en Chatwoot (la traza: de dónde salió). */
  mensajeId: number;
}

export const LARGO_TITULAR = 200;
export const LARGO_URL = 500;
/** Los ids de Meta son números (Graph API); con margen. */
export const ID_ANUNCIO_VALIDO = /^\d{1,30}$/;
const TIPO_MEDIO_VALIDO = /^[a-z_]{1,20}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g;

const texto = (valor: unknown): string | null => (typeof valor === 'string' && valor.trim() ? valor.trim() : null);

/** Un titular legible: sin caracteres de control ni de dirección, espacios simples, {@link LARGO_TITULAR} como mucho. */
export function titularLimpio(valor: unknown): string | null {
  const t = texto(valor)?.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  return t.length > LARGO_TITULAR ? `${t.slice(0, LARGO_TITULAR - 1)}…` : t;
}

/**
 * Solo una URL `https://` válida, en minúsculas como la pide el CHECK de la 058 (auditoría A-3), y de {@link LARGO_URL}
 * como mucho (nunca `javascript:`, `data:` ni `http:`).
 */
export function urlSegura(valor: unknown): string | null {
  const t = texto(valor);
  if (!t || t.length > LARGO_URL || /\s/.test(t)) return null;
  try {
    return new URL(t).protocol === 'https:' && t.startsWith('https://') ? t : null;
  } catch {
    return null;
  }
}

/** El anuncio de un `referral`, o `null` si no es de un anuncio (`source_type` distinto de `ad`) o no trae un id válido. */
export function anuncioDeReferral(referral: Record<string, unknown>, mensajeId: number, en: number): AnuncioDerivado | null {
  const tipo = texto(referral['source_type'])?.toLowerCase();
  const id = texto(referral['source_id']);
  if (tipo !== 'ad' || !id || !ID_ANUNCIO_VALIDO.test(id)) return null;
  const medio = texto(referral['media_type'])?.toLowerCase() ?? null;
  return {
    id,
    titular: titularLimpio(referral['headline']),
    url: urlSegura(referral['source_url']),
    tipoMedio: medio && TIPO_MEDIO_VALIDO.test(medio) ? medio : null,
    en,
    mensajeId,
  };
}

/**
 * El anuncio del PRIMER mensaje entrante y público que trae uno (por id), entre estos mensajes de Chatwoot; o `null`.
 * Un mensaje sin fecha no cuenta: sin ella no hay primer contacto que comparar.
 */
export function primerAnuncio(mensajes: unknown): AnuncioDerivado | null {
  for (const r of referralsEntrantes(mensajes)) {
    if (r.creadoEn === null) continue;
    const anuncio = anuncioDeReferral(r.referral, r.mensajeId, r.creadoEn);
    if (anuncio) return anuncio;
  }
  return null;
}
