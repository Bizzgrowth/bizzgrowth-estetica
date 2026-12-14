/**
 * (latencia percibida): el indicador «escribiendo…» mientras el agente piensa.
 *
 * Investigado contra Chatwoot v4.17.1 (la imagen fijada, `chatwoot/chatwoot:v4.17.1-ce`), código fuente del tag:
 *  · `POST /api/v1/accounts/:cuenta/conversations/:id/toggle_typing_status` (`typing_status: on|off`) SÍ lo admite el
 *    token del agent bot (`AccessTokenAuthHelper::BOT_ACCESSIBLE_ENDPOINTS` incluye `toggle_typing_status`);
 *  · pero `Conversations::TypingStatusManager` solo despacha el evento `CONVERSATION_TYPING_ON`, y en v4.17.1 solo lo
 *    escuchan `ActionCableListener` (el panel de Chatwoot) y `WebhookListener` (webhooks de la cuenta y bandejas API).
 *    `Whatsapp::Providers::WhatsappCloudService` no tiene ningún método de «escribiendo» ni de «leído». Es decir: con
 *    Chatwoot, el «escribiendo…» lo ven las asesoras en el panel, NO el cliente en WhatsApp.
 *  · Para que lo vea el cliente hay que llamar a la API de WhatsApp Cloud directamente: `POST /<número>/messages` con
 *    `{ messaging_product: "whatsapp", status: "read", message_id: <wamid del mensaje entrante>, typing_indicator:
 *    { type: "text" } }`. Marca el mensaje como leído y muestra «escribiendo…» hasta que sale la respuesta o pasan 25 s
 * (documentación de 360dialog sobre la misma API, consultada; `[VERIFICAR]` contra la de Meta y la
 *    versión del Graph antes de encenderlo). Necesita el token de WhatsApp Cloud de la bandeja y el id del número: hoy
 * los tiene solo Chatwoot. `[]`: darle al agente ese token (un secreto más) o no.
 *
 * `AGENTE_ESCRIBIENDO`: `apagado` (por defecto: como hoy), `chatwoot` (el panel) o `whatsapp` (el cliente; exige
 * `WHATSAPP_TOKEN` y `WHATSAPP_NUMERO_ID`; `WHATSAPP_GRAPH_URL` por defecto `https://graph.facebook.com/v23.0`). Nunca
 * bloquea el turno: se lanza sin esperar y un fallo solo deja una línea de log (una vez por proceso).
 */
import { Logger } from '@nestjs/common';

export type ModoEscribiendo = 'apagado' | 'chatwoot' | 'whatsapp';

export interface ConfiguracionEscribiendo {
  modo: ModoEscribiendo;
  whatsapp: { token: string; numeroId: string; graphUrl: string } | null;
}

export const GRAPH_URL_POR_DEFECTO = 'https://graph.facebook.com/v23.0';

/** Lee `AGENTE_ESCRIBIENDO` y lo de WhatsApp. Sin lo necesario para el modo pedido, apagado (y el aviso). Pura salvo `avisar`. */
export function configuracionEscribiendo(entorno: Readonly<Record<string, string | undefined>>, avisar: (t: string) => void = () => undefined): ConfiguracionEscribiendo {
  const crudo = (entorno['AGENTE_ESCRIBIENDO'] ?? '').trim().toLowerCase();
  if (!crudo || crudo === 'apagado') return { modo: 'apagado', whatsapp: null };
  if (crudo === 'chatwoot') return { modo: 'chatwoot', whatsapp: null };
  if (crudo === 'whatsapp') {
    const token = (entorno['WHATSAPP_TOKEN'] ?? '').trim();
    const numeroId = (entorno['WHATSAPP_NUMERO_ID'] ?? '').trim();
    if (!token || !/^\d{5,20}$/.test(numeroId)) {
      avisar('AGENTE_ESCRIBIENDO=whatsapp sin WHATSAPP_TOKEN o WHATSAPP_NUMERO_ID válidos: indicador apagado.');
      return { modo: 'apagado', whatsapp: null };
    }
    const graphUrl = ((entorno['WHATSAPP_GRAPH_URL'] ?? '').trim() || GRAPH_URL_POR_DEFECTO).replace(/\/+$/, '');
    return { modo: 'whatsapp', whatsapp: { token, numeroId, graphUrl } };
  }
  avisar('AGENTE_ESCRIBIENDO no es apagado, chatwoot ni whatsapp: indicador apagado.');
  return { modo: 'apagado', whatsapp: null };
}

/** Lo que el indicador necesita de Chatwoot (el puerto de siempre, opcional). */
export interface ChatwootEscribiendo {
  escribiendo?(conversacionId: string, encendido: boolean): Promise<void>;
}

/** El cuerpo de WhatsApp Cloud para «leído + escribiendo» de un mensaje entrante. Pura. */
export function cuerpoEscribiendoWhatsapp(wamid: string): Record<string, unknown> {
  return { messaging_product: 'whatsapp', status: 'read', message_id: wamid, typing_indicator: { type: 'text' } };
}

export class IndicadorEscribiendo {
  private avisado = false;
  /** El `fetch` (las pruebas lo cambian). */
  pedir: typeof fetch = (url, init) => fetch(url, init);

  constructor(
    readonly config: ConfiguracionEscribiendo,
    private readonly chatwoot: ChatwootEscribiendo,
    private readonly log: Pick<Logger, 'warn'> = new Logger('Escribiendo'),
  ) {}

  get activo(): boolean {
    return this.config.modo !== 'apagado';
  }

  /**
   * Enciende el indicador del turno. `wamid`: el id de WhatsApp del mensaje entrante (`source_id` en Chatwoot); sin él, en
   * modo `whatsapp` no hace nada. Nunca lanza ni se espera.
   */
  encender(conversacionId: string, wamid: string | null | undefined): void {
    if (this.config.modo === 'chatwoot') void this.seguro(() => this.chatwoot.escribiendo?.(conversacionId, true) ?? Promise.resolve());
    else if (this.config.modo === 'whatsapp' && wamid && this.config.whatsapp) {
      const w = this.config.whatsapp;
      void this.seguro(async () => {
        const r = await this.pedir(`${w.graphUrl}/${w.numeroId}/messages`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${w.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(cuerpoEscribiendoWhatsapp(wamid)),
          signal: AbortSignal.timeout(3_000),
        });
        if (!r.ok) throw new Error(`WhatsApp respondió ${r.status}`);
      });
    }
  }

  /** Apaga el de Chatwoot (el de WhatsApp se apaga solo al salir la respuesta). Nunca lanza ni se espera. */
  apagar(conversacionId: string): void {
    if (this.config.modo === 'chatwoot') void this.seguro(() => this.chatwoot.escribiendo?.(conversacionId, false) ?? Promise.resolve());
  }

  private async seguro(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      if (this.avisado) return;
      this.avisado = true;
      // Sin el detalle: podría llevar la URL con ids. Una vez por proceso.
      this.log.warn(`El indicador «escribiendo…» (${this.config.modo}) falló; el turno sigue: ${String((error as Error)?.message ?? error).slice(0, 80)}`);
    }
  }
}
