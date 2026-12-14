import type { Configuracion } from './configuracion';
import { CABECERA_FIRMA, firmar } from './meta/firma';

export type Fetch = typeof fetch;
export type Dormir = (ms: number) => Promise<void>;

export interface ResultadoEntrega {
  ok: boolean;
  /** Código HTTP de la última respuesta; `null` si no hubo respuesta (red). */
  codigo: number | null;
  intentos: number;
  detalle?: string;
}

export const dormirReal: Dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Entrega de webhooks a Chatwoot, firmados como Meta.
 *
 * Firma la cadena exacta que envía. Reintenta con las esperas de
 * `REINTENTOS_WEBHOOK_MS` (3 por defecto) y se rinde: Meta reintenta hasta 7
 * días (webhooks_overview.md:107-111), el simulador nunca para siempre. Un 4xx
 * (salvo 429) no se reintenta: una firma rechazada o un número inactivo no se
 * arreglan repitiendo.
 */
export class Emisor {
  constructor(
    private readonly conf: Configuracion,
    private readonly fetchFn: Fetch = fetch,
    private readonly dormir: Dormir = dormirReal,
  ) {}

  async enviar(cuerpoCrudo: string): Promise<ResultadoEntrega> {
    const firma = firmar(this.conf.negocio.appSecret, cuerpoCrudo);
    const esperas = this.conf.reintentosWebhookMs;
    let codigo: number | null = null;
    let detalle: string | undefined;
    for (let intento = 1; intento <= esperas.length + 1; intento++) {
      try {
        const r = await this.fetchFn(this.conf.urlWebhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [CABECERA_FIRMA]: firma, 'User-Agent': 'meta-simulador/0.1' },
          body: cuerpoCrudo,
          signal: AbortSignal.timeout(10_000),
        });
        codigo = r.status;
        detalle = undefined;
        if (r.status === 200) return { ok: true, codigo, intentos: intento };
        detalle = (await r.text().catch(() => '')).slice(0, 200) || undefined;
        if (r.status >= 400 && r.status < 500 && r.status !== 429) return { ok: false, codigo, intentos: intento, detalle };
      } catch (error) {
        codigo = null;
        detalle = (error as Error).message;
      }
      if (intento <= esperas.length) await this.dormir(esperas[intento - 1]!);
    }
    return { ok: false, codigo, intentos: esperas.length + 1, detalle };
  }
}
