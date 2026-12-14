import { Inject, Injectable } from '@nestjs/common';
import { Configuracion } from '../../nucleo/configuracion';

/**
 * El cuerpo de una nota privada de Chatwoot. `private: true` va fijo y no se
 * puede pedir otra cosa: la vigilancia de traspasos nunca le escribe a la
 * cliente (decisión: «El cliente no recibe nada nuevo»).
 *
 * Chatwoot no manda al canal un mensaje privado
 * (`app/services/base/send_on_channel_service.rb:47-50`, «private notes aren't
 * send to the channels»; leído en la copia local de Chatwoot,, el
 * no en la v4.17.1 de producción [VERIFICAR]), y el agente de IA
 * ignora las notas privadas (`agente-ia/src/turnos/evento.ts`: «nota privada»).
 */
export function cuerpoNotaPrivada(texto: string): { content: string; message_type: 'outgoing'; private: true; content_type: 'text' } {
  return { content: texto, message_type: 'outgoing', private: true, content_type: 'text' };
}

/**
 * Notas privadas en Chatwoot para la vigilancia de traspasos.
 *
 * Usa `CHATWOOT_TOKEN`, el del administrador técnico «Sistema · CRM
 * administración» (el mismo de `AdministracionChatwoot`), que ve todas las
 * bandejas; el de envío solo es miembro de `CHATWOOT_INBOX_ID`. Vive en este
 * módulo y no en `integraciones/chatwoot.ts` para no tocar el conector de
 * otros frentes.
 *
 * Solo sabe escribir notas privadas: no hay método para un mensaje público.
 */
@Injectable()
export class NotasPrivadasChatwoot {
  constructor(@Inject(Configuracion) private readonly configuracion: Configuracion) {}

  configurada(): boolean {
    return this.configuracion.chatwoot !== null;
  }

  /** Crea la nota y devuelve su id (o null si Chatwoot no lo devolvió). El error no lleva el cuerpo. */
  async notaPrivada(conversacionId: number, texto: string): Promise<number | null> {
    const config = this.configuracion.chatwoot;
    if (!config) throw new Error('Chatwoot no está conectado al CRM.');
    let respuesta: Response;
    try {
      respuesta = await fetch(`${config.url}/api/v1/accounts/${config.cuentaId}/conversations/${conversacionId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', api_access_token: config.token },
        body: JSON.stringify(cuerpoNotaPrivada(texto)),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new Error(`Chatwoot no respondió a POST /conversations/:id/messages: ${(error as Error).message}`);
    }
    if (!respuesta.ok) throw new Error(`Chatwoot respondió ${respuesta.status} a POST /conversations/:id/messages`);
    const creado = (await respuesta.json().catch(() => ({}))) as { id?: unknown };
    return typeof creado.id === 'number' ? creado.id : null;
  }
}
