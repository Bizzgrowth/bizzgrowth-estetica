import { Inject, Injectable } from '@nestjs/common';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorNoEncontrado } from '../../nucleo/errores-http';

/** Tiempo máximo de la lectura. */
export const TIEMPO_MENSAJES_MS = 10_000;

/** Lo que el ejecutor necesita para buscar el clic del anuncio. Las pruebas usan un doble. */
export interface PuertoMensajes {
  /** Los primeros mensajes de la conversación (hasta 100), tal cual los da Chatwoot. */
  primerosMensajes(conversacionId: number): Promise<unknown[]>;
}

/** Mensajes por página sin `after` (`MessageFinder#messages_latest` y `#messages_before`: `limit(20)`). */
export const MENSAJES_POR_PAGINA = 20;

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal: AbortSignal }) => Promise<{
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
}>;

/**
 * `GET /api/v1/accounts/{cuenta}/conversations/{id}/messages?after=0`: los 100
 * primeros mensajes, del más viejo al más nuevo (`MessageFinder#messages_after`
 * de Chatwoot 4.17.1), cada uno con su `content_attributes`, donde Chatwoot
 * guarda el `referral` del anuncio de clic a WhatsApp (ver `clicDeAnuncio`).
 *
 * Lo usa el ejecutor de Meta, y solo con `CRM_META_CAPI_WABA` puesta. No
 * guarda nada: el ejecutor saca el `ctwa_clid`, lo manda y lo descarta. El
 * retorno a Chatwoot usa {@link LectorMensajesChatwoot.mensajesAnteriores}
 * para buscar su propia nota; tampoco guarda nada.
 * Cabecera `api-access-token` con guion, como `ConsultaChatwoot` (un proxy como
 * Caddy descarta las cabeceras con guion bajo). Errores sin el cuerpo de
 * Chatwoot (podría traer mensajes del cliente).
 */
@Injectable()
export class LectorMensajesChatwoot implements PuertoMensajes {
  /** Las pruebas lo cambian por un doble: ninguna sale a la red. */
  hacerFetch: Fetch = (url, init) => fetch(url, init) as never;

  constructor(@Inject(Configuracion) private readonly configuracion: Configuracion) {}

  async primerosMensajes(conversacionId: number): Promise<unknown[]> {
    return this.leer(conversacionId, '?after=0');
  }

  /**
   * Una página de {@link MENSAJES_POR_PAGINA} mensajes, del más viejo al más
   * nuevo: sin `antesDe`, los últimos (`MessageFinder#messages_latest`); con
   * él, los anteriores a ese id (`?before=`, `#messages_before`). Chatwoot
   * 4.17.1, `app/finders/message_finder.rb` de la copia local. Lo
   * usa el retorno a Chatwoot para saber si ya dejó la nota de un envío.
   */
  async mensajesAnteriores(conversacionId: number, antesDe: number | null): Promise<unknown[]> {
    if (antesDe !== null && (!Number.isSafeInteger(antesDe) || antesDe <= 0)) throw new Error('Id de mensaje no válido.');
    return this.leer(conversacionId, antesDe === null ? '' : `?before=${antesDe}`);
  }

  private async leer(conversacionId: number, consulta: string): Promise<unknown[]> {
    const config = this.configuracion.chatwoot;
    if (!config) throw new Error('Chatwoot no está conectado al CRM.');
    if (!Number.isSafeInteger(conversacionId) || conversacionId <= 0) throw new Error('Número de conversación no válido.');
    let respuesta: Awaited<ReturnType<Fetch>>;
    try {
      respuesta = await this.hacerFetch(`${config.url}/api/v1/accounts/${config.cuentaId}/conversations/${conversacionId}/messages${consulta}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'api-access-token': config.token },
        signal: AbortSignal.timeout(TIEMPO_MENSAJES_MS),
      });
    } catch {
      throw new Error(`Chatwoot no respondió al leer los mensajes (red o más de ${TIEMPO_MENSAJES_MS / 1000} s).`);
    }
    if (respuesta.status === 404) throw new ErrorNoEncontrado('Esa conversación no existe en Chatwoot.');
    if (!respuesta.ok) throw new Error(`Chatwoot respondió ${respuesta.status} al leer los mensajes.`);
    const cuerpo = (await respuesta.json().catch(() => null)) as { payload?: unknown } | null;
    if (!cuerpo || !Array.isArray(cuerpo.payload)) throw new Error('Chatwoot devolvió los mensajes en una forma inesperada.');
    return cuerpo.payload;
  }
}
