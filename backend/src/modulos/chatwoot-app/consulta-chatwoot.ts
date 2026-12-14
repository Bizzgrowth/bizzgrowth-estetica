import { Injectable } from '@nestjs/common';
import type { ConversacionChatwootLeida } from '../../integraciones/lector-chatwoot';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorAplicacion, ErrorNoEncontrado } from '../../nucleo/errores-http';

/**
 * Chatwoot no respondió o no está configurado. 502 y no 500: el CRM está
 * sano, falla el servicio del que depende, y la asesora lo ve dicho así.
 */
export class ErrorChatwootNoDisponible extends ErrorAplicacion {
  readonly codigo = 'error_interno' as const;
  readonly estadoHttp = 502;
  constructor(mensaje = 'No pudimos consultar Chatwoot. Vuelve a abrir la pestaña en un momento.') {
    super(mensaje);
  }
}

/** Tiempo máximo de la consulta: la ficha vive en una pestaña que la asesora está mirando. */
const TIEMPO_MAXIMO_MS = 5_000;

/**
 * Una conversación de Chatwoot por su número, para la ficha de la Dashboard App.
 *
 * Es UNA lectura (`GET /conversations/:id`) que el lector del frente A
 * (`integraciones/lector-chatwoot.ts`) no ofrece: él lee listas para su caché
 * y su caché puede ir hasta una pasada por detrás de una conversación recién
 * abierta. Si el lector gana un `conversacion(id)`, esta clase sobra (dudas
 * del frente B).
 *
 * La identidad de la conversación sale de aquí, del servidor de Chatwoot con
 * el token del CRM, y NUNCA de lo que manda el iframe: el contexto que
 * Chatwoot pasa por `postMessage` no va firmado (v4.17.1
 * `components/widgets/DashboardApp/Frame.vue:33-46,76-77`), así que del
 * navegador solo se acepta el número de la conversación.
 *
 * Cabecera `api-access-token` con guion: Chatwoot la lee igual que la de
 * guion bajo (`access_token_auth_helper.rb:10`, `HTTP_API_ACCESS_TOKEN`), y
 * un proxy como Caddy descarta las cabeceras con guion bajo (medido el
 * 401 por Caddy).
 */
@Injectable()
export class ConsultaChatwoot {
  constructor(private readonly configuracion: Configuracion) {}

  async conversacion(id: number): Promise<ConversacionChatwootLeida> {
    const config = this.configuracion.chatwoot;
    if (!config) throw new ErrorChatwootNoDisponible('Chatwoot no está conectado al CRM.');
    let respuesta: Response;
    try {
      respuesta = await fetch(`${config.url}/api/v1/accounts/${config.cuentaId}/conversations/${id}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'api-access-token': config.token },
        signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
      });
    } catch {
      // Red, DNS o tiempo agotado: lo mismo para la asesora. Sin reintento
      // aquí: ella vuelve a abrir la pestaña, que es un reintento con criterio.
      throw new ErrorChatwootNoDisponible();
    }
    if (respuesta.status === 404) throw new ErrorNoEncontrado('Esa conversación no existe en Chatwoot.');
    if (!respuesta.ok) throw new ErrorChatwootNoDisponible(`Chatwoot respondió ${respuesta.status} al consultar la conversación.`);
    let cuerpo: unknown;
    try {
      cuerpo = await respuesta.json();
    } catch {
      throw new ErrorChatwootNoDisponible('Chatwoot respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
    }
    if (!cuerpo || typeof cuerpo !== 'object' || (cuerpo as { id?: unknown }).id !== id) {
      throw new ErrorChatwootNoDisponible('Chatwoot devolvió una conversación que no es la pedida.');
    }
    return cuerpo as ConversacionChatwootLeida;
  }

  /**
   * un contacto de Chatwoot por su id (`GET /contacts/:id`; v4.17.1 lo devuelve dentro de `payload`). Solo lo usa
   * «Probar» del envío a Meta, y solo con los ids del equipo (`CRM_META_CAPI_PRUEBA_CONTACTOS`).
   */
  async contacto(id: number): Promise<{ id: number; phone_number?: unknown; email?: unknown; name?: unknown; additional_attributes?: unknown }> {
    const config = this.configuracion.chatwoot;
    if (!config) throw new ErrorChatwootNoDisponible('Chatwoot no está conectado al CRM.');
    let respuesta: Response;
    try {
      respuesta = await fetch(`${config.url}/api/v1/accounts/${config.cuentaId}/contacts/${id}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'api-access-token': config.token },
        signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
      });
    } catch {
      throw new ErrorChatwootNoDisponible();
    }
    if (respuesta.status === 404) throw new ErrorNoEncontrado('Ese contacto no existe en Chatwoot.');
    if (!respuesta.ok) throw new ErrorChatwootNoDisponible(`Chatwoot respondió ${respuesta.status} al consultar el contacto.`);
    let cuerpo: unknown;
    try {
      cuerpo = await respuesta.json();
    } catch {
      throw new ErrorChatwootNoDisponible('Chatwoot respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
    }
    const c = cuerpo && typeof cuerpo === 'object' && 'payload' in cuerpo ? (cuerpo as { payload: unknown }).payload : cuerpo;
    if (!c || typeof c !== 'object' || Number((c as { id?: unknown }).id) !== id) throw new ErrorChatwootNoDisponible('Chatwoot devolvió un contacto que no es el pedido.');
    return c as { id: number };
  }
}
