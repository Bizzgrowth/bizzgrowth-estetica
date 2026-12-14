import { Inject, Injectable } from '@nestjs/common';
import { Configuracion } from '../../nucleo/configuracion';

/** Lo que el envío por chat necesita de Chatwoot: escribirle al cliente y dejar una nota para el equipo. */
export interface PuertoChatwootDocumental {
  configurado(): boolean;
  /** Mensaje público al cliente en esa conversación. Devuelve el id del mensaje (o null si Chatwoot no lo dio). */
  enviar(conversacionId: number, texto: string): Promise<number | null>;
  /** Nota privada para el equipo (no le llega al cliente). */
  nota(conversacionId: number, texto: string): Promise<void>;
}

export const CHATWOOT_DOCUMENTAL = Symbol('ChatwootDocumental');

/** Respuesta de Chatwoot que no es 2xx; `estado` para decidir si se reintenta con el otro usuario. */
class ErrorChatwoot extends Error {
  constructor(readonly estado: number | null, mensaje: string) {
    super(mensaje);
  }
}

/**
 * Escribe en una conversación de Chatwoot (`POST /api/v1/accounts/{cuenta}/conversations/{id}/messages`).
 *
 * El mensaje al cliente sale con el usuario técnico de envío del CRM (`CHATWOOT_TOKEN_ENVIO`, «CRM (automático)»),
 * que no cuenta como una asesora: no le quita la conversación a la IA ni a nadie. Si ese usuario no es miembro de la
 * línea de la conversación (Chatwoot responde 401, 403 o 404), sale con el usuario de administración del CRM
 * (`CHATWOOT_TOKEN`), que ve todas las líneas. Las notas privadas van siempre con el de administración, como las de la
 * vigilancia de traspasos.
 */
@Injectable()
export class ChatwootEnvioDocumental implements PuertoChatwootDocumental {
  constructor(@Inject(Configuracion) private readonly configuracion: Configuracion) {}

  configurado(): boolean {
    return this.configuracion.chatwoot !== null;
  }

  async enviar(conversacionId: number, texto: string): Promise<number | null> {
    const config = this.exigir();
    const cuerpo = { content: texto, message_type: 'outgoing', content_type: 'text', private: false };
    const tokenEnvio = (process.env.CHATWOOT_TOKEN_ENVIO ?? '').trim();
    if (tokenEnvio) {
      try {
        return await this.escribir(config, tokenEnvio, conversacionId, cuerpo);
      } catch (error) {
        if (!(error instanceof ErrorChatwoot) || ![401, 403, 404].includes(error.estado ?? 0)) throw error;
      }
    }
    return this.escribir(config, config.token, conversacionId, cuerpo);
  }

  async nota(conversacionId: number, texto: string): Promise<void> {
    const config = this.exigir();
    await this.escribir(config, config.token, conversacionId, { content: texto, message_type: 'outgoing', content_type: 'text', private: true });
  }

  private exigir(): NonNullable<Configuracion['chatwoot']> {
    const config = this.configuracion.chatwoot;
    if (!config) throw new ErrorChatwoot(null, 'Chatwoot no está conectado al CRM.');
    return config;
  }

  /** El error no lleva el cuerpo (el texto lleva el enlace). */
  private async escribir(
    config: NonNullable<Configuracion['chatwoot']>,
    token: string,
    conversacionId: number,
    cuerpo: Record<string, unknown>,
  ): Promise<number | null> {
    let respuesta: Response;
    try {
      respuesta = await fetch(`${config.url}/api/v1/accounts/${config.cuentaId}/conversations/${conversacionId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', api_access_token: token },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new ErrorChatwoot(null, `Chatwoot no respondió: ${(error as Error).message}`);
    }
    if (!respuesta.ok) throw new ErrorChatwoot(respuesta.status, `Chatwoot respondió ${respuesta.status}`);
    const creado = (await respuesta.json().catch(() => ({}))) as { id?: unknown };
    return typeof creado.id === 'number' ? creado.id : null;
  }
}
