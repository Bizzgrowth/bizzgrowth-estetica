import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Firma de Meta para los webhooks: `X-Hub-Signature-256: sha256=<hex>`, un
 * HMAC-SHA256 del cuerpo crudo con el app secret
 * (meta/fuentes/webhooks_create-webhook-endpoint.md:56-81).
 *
 * Chatwoot la verifica igual (meta_token_verify_concern.rb:28-42): hex en
 * minúsculas, prefijo `sha256=` y sobre `request.raw_post`. Por eso se firma
 * la cadena exacta que se envía, nunca un objeto que se serialice después.
 */
export const CABECERA_FIRMA = 'X-Hub-Signature-256';
const PREFIJO = 'sha256=';

export function firmar(appSecret: string, cuerpoCrudo: string): string {
  return PREFIJO + createHmac('sha256', appSecret).update(cuerpoCrudo, 'utf8').digest('hex');
}

/** Lo mismo que hace Chatwoot al recibir; lo usan las pruebas como oráculo. */
export function firmaValida(appSecret: string, cuerpoCrudo: string, recibida: string | undefined): boolean {
  if (!recibida || !recibida.startsWith(PREFIJO)) return false;
  const esperada = Buffer.from(firmar(appSecret, cuerpoCrudo), 'utf8');
  const dada = Buffer.from(recibida, 'utf8');
  return esperada.length === dada.length && timingSafeEqual(esperada, dada);
}
