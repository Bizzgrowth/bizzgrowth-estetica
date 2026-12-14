/**
 * qué bandeja de Chatwoot es la de un número conectado por QR (Evolution API). Una sola
 * regla, pura, para todo el CRM: el panel «Números por QR» (`chatwoot-botones/numeros-qr.ts`), el sincronizador
 * (`crm/sincronizador-chatwoot.ts`) y lo que de él depende.
 *
 * **La fuente es Chatwoot** (`GET /inboxes`, que el sincronizador ya lee en cada pasada completa): una bandeja es de un
 * número por QR si es `Channel::Api` y su webhook es el de una instancia de este panel,
 * `<SERVER_URL>/chatwoot/webhook/qr-<16 hex>` (lo pone Evolution al crearla, `instance.controller.ts#L299` del tag 2.3.7;
 * Chatwoot v4.17.1 trae `webhook_url` de las bandejas API en la lista, `_inbox.json.jbuilder#L120-L123`). Ni Evolution
 * ni el `.env`: un número que se conecte mañana entra solo, y la bandeja 5 («WhatsApp CRM», `Channel::Api` sin webhook)
 * no lo es. Por qué así y no las instancias de Evolution, en.
 *
 * Lo que eso cambia: sus conversaciones entran al CRM como las de `CHATWOOT_BANDEJAS_CRM` (lead, ficha,
 * pipeline), con el origen `whatsapp_qr` y la línea a la vista, pero sin IA («Llenar con IA», «La IA continúa») y sin
 * nada hacia Meta (ni el hash ni el evento de la API de conversiones).
 */

/** El nombre de una instancia del panel: `qr-` y 16 hexadecimales (64 bits aleatorios; el webhook de Evolution no se autentica). */
export const PATRON_INSTANCIA = /^qr-[0-9a-f]{16}$/;

/** El final de la ruta del webhook de una bandeja de Evolution: `/chatwoot/webhook/<instancia>`. */
const RUTA_WEBHOOK_QR = /\/chatwoot\/webhook\/(qr-[0-9a-f]{16})\/?$/;

/** El canal de las bandejas que crea Evolution (y el de las de pruebas: por eso cuenta el webhook). */
export const CANAL_API = 'Channel::Api';

/** El origen del lead que nace en una línea por QR (`leads.utm_origen`, migración 090). */
export const ORIGEN_LEAD_QR = 'whatsapp_qr';

/** Lo que hace falta de una bandeja de Chatwoot: su canal y su webhook (`channel_type`, `webhook_url`). */
export interface BandejaConCanal {
  canal: string | null | undefined;
  webhook: string | null | undefined;
}

/** La instancia de Evolution de una bandeja (`qr-…`), o `null` si la bandeja no es de un número por QR. Pura. */
export function instanciaDeBandeja(b: BandejaConCanal): string | null {
  if (b.canal !== CANAL_API || typeof b.webhook !== 'string' || !b.webhook.trim()) return null;
  let ruta = b.webhook.trim();
  try {
    ruta = new URL(ruta).pathname;
  } catch {
    // Sin esquema: se mira tal cual.
  }
  const m = RUTA_WEBHOOK_QR.exec(ruta);
  return m ? m[1]! : null;
}

export function esBandejaQr(b: BandejaConCanal): boolean {
  return instanciaDeBandeja(b) !== null;
}

/**
 * Cómo se nombra la línea en pantalla: «WhatsApp QR · <nombre de la bandeja>». Si quien la creó ya la llamó «WhatsApp
 * QR …» (la 7 de producción se llama «WhatsApp QR · Prueba»), no se repite; si empieza por «WhatsApp · » (lo que sugiere
 * el panel «Números por QR» al crearla), se cambia por «WhatsApp QR · ». Pura.
 */
export function rotuloLineaQr(nombre: string | null | undefined): string {
  const limpio = (nombre ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!limpio) return 'WhatsApp QR';
  if (/^whatsapp\s+qr\b/i.test(limpio)) return limpio;
  const resto = limpio.replace(/^whatsapp\s*[·:\-–—]\s*/i, '').trim();
  return `WhatsApp QR · ${resto || limpio}`;
}
