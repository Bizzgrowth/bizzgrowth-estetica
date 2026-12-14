import { Inject, Injectable } from '@nestjs/common';
import { cambiarEtiquetasPorDelta, etiquetasDeRespuesta, type CandadoEtiquetas, type OpcionesDelta } from '../../comun/contratos';
import { candadoEtiquetasDelProceso } from '../../integraciones/candado-etiquetas';
import { ErrorProveedorSaturado } from '../../integraciones/puertos';
import { Configuracion } from '../../nucleo/configuracion';

/**
 * Lo que «Cargar base a Chatwoot» le pide a Chatwoot, y nada más. **Ninguna llamada envía un WhatsApp**:
 *
 *  - no se crea ningún mensaje público. La única escritura de mensajes es `notaPrivada`, con `private: true` fijo: Chatwoot
 *    v4.17.1 no manda al canal un mensaje privado (`app/services/base/send_on_channel_service.rb`, `invalid_message?`:
 *    «private notes aren't send to the channels»; descargado de github.com/chatwoot/chatwoot en la etiqueta v4.17.1 el
 * );
 *  - `POST /conversations` va SIN `message` (`conversations_controller.rb#create`: solo con `params[:message]` crea uno).
 *
 * Tokens (H4): todo lo que escribe en la conversación va con el del usuario técnico de envío «CRM (automático)»
 * (`CHATWOOT_TOKEN_ENVIO`, rol agente, miembro de la bandeja de la línea): es el AUTOR de la nota, el que el agente
 * reconoce (`CHATWOOT_AUTOR_NOTAS_CAMPANA`). Con el del administrador técnico (`CHATWOOT_TOKEN`) van solo: leer la bandeja,
 * crear etiquetas del catálogo (`label_policy.rb`: solo administrador), sumarlas por `bulk_actions` dentro del candado
 * por conversación que comparte toda la plataforma, esperando a verlas puestas (no pisa las que pone otro a la vez:
 * `contratos/src/etiquetas-chatwoot.ts`) y abrir una conversación en el modo «abiertas» de una bandeja con bot
 * (`toggle_status` de un administrador no se la asigna a él: `conversations_controller.rb#handle_human_open`,
 * `@conversation.assignee = Current.user if Current.user.agent?`).
 *
 * Errores: un 429, un 5xx o la red son `ErrorProveedorSaturado` (espera y reintento; `Retry-After` si viene); cualquier
 * otro rechazo es `ErrorChatwootCarga` con el código y la ruta sin ids. Ninguno lleva el cuerpo de la respuesta ni el
 * teléfono.
 */

/** Chatwoot rechazó la petición (4xx que no es 429). Sin datos de la persona. */
export class ErrorChatwootCarga extends Error {
  constructor(
    readonly estado: number,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

export interface BandejaCargaBase {
  id: string;
  nombre: string;
  /** `Channel::Whatsapp`, `Channel::Api`… */
  canal: string;
  /** `lock_to_single_conversation`: la respuesta cae en la última conversación aunque esté resuelta. */
  unaSola: boolean;
}

/** Una conversación del contacto (`GET /contacts/:id/conversations`, `_conversation.json.jbuilder`). */
export interface ConversacionDelContacto {
  id: number;
  bandeja: string;
  estado: string;
  /** La persona asignada (un agent bot no cuenta), o `null`. */
  asignada: number | null;
  ultimaActividad: number;
}

export interface MensajeReciente {
  id: number;
  privado: boolean;
  texto: string;
}

/** El puerto. En producción, `ChatwootCargaBaseHttp`; en las pruebas, un Chatwoot falso por HTTP. */
export interface PuertoChatwootCargaBase {
  /** El id del usuario técnico de envío (el autor de las notas): `GET /api/v1/profile` con su token. */
  perfilEnvio(): Promise<number | null>;
  bandeja(id: string): Promise<BandejaCargaBase>;
  buscarContacto(telefono: string): Promise<number | null>;
  /** Lo crea con el teléfono y el nombre; si ya existía (Chatwoot exige teléfono único por cuenta), devuelve el que hay. */
  crearContacto(telefono: string, nombre: string): Promise<{ id: number; creado: boolean }>;
  conversaciones(contactoId: number): Promise<ConversacionDelContacto[]>;
  crearConversacion(p: { contactoId: number; bandeja: string; telefono: string; estado: 'snoozed' | 'open'; equipo: string | null }): Promise<{ id: number; estado: string }>;
  abrir(conversacionId: number): Promise<void>;
  notaPrivada(conversacionId: number, texto: string): Promise<number | null>;
  mensajesRecientes(conversacionId: number): Promise<MensajeReciente[]>;
  sumarEtiquetas(conversacionId: number, etiquetas: readonly string[]): Promise<void>;
  asegurarEtiqueta(titulo: string, descripcion: string): Promise<void>;
}

export const PUERTO_CHATWOOT_CARGA_BASE = Symbol('PUERTO_CHATWOOT_CARGA_BASE');

type Objeto = Record<string, unknown>;
const objeto = (v: unknown): Objeto => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Objeto) : {});

/** `/contacts/12/conversations?x` → `/contacts/:id/conversations`: el error dice qué falló sin repetir ids. */
function rutaSinIds(ruta: string): string {
  return ruta.split('?')[0]!.replace(/\/\d+/g, '/:id');
}

export interface ConfiguracionChatwootCargaBase {
  url: string;
  cuentaId: string;
  tokenAdministracion: string;
  tokenEnvio: string;
  /** Plazo de cada llamada (ms). */
  plazoMs?: number;
}

@Injectable()
export class ChatwootCargaBaseHttp implements PuertoChatwootCargaBase {
  constructor(@Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'chatwoot'>) {}

  /** La configuración que hace falta, o `null` (sin Chatwoot o sin el token de envío). */
  config(): ConfiguracionChatwootCargaBase | null {
    const cw = this.configuracion.chatwoot as ({ tokenEnvio?: string | null } & NonNullable<Configuracion['chatwoot']>) | null;
    const envio = (cw?.tokenEnvio ?? process.env.CHATWOOT_TOKEN_ENVIO ?? '').trim();
    if (!cw || !envio) return null;
    return { url: cw.url, cuentaId: cw.cuentaId, tokenAdministracion: cw.token, tokenEnvio: envio };
  }

  async perfilEnvio(): Promise<number | null> {
    const perfil = objeto(await this.llamar('envio', 'GET', '/api/v1/profile', undefined, false));
    const id = Number(perfil['id']);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  async bandeja(id: string): Promise<BandejaCargaBase> {
    const b = objeto(await this.llamar('administracion', 'GET', `/inboxes/${id}`));
    return {
      id: String(b['id'] ?? id),
      nombre: typeof b['name'] === 'string' ? b['name'] : `Bandeja ${id}`,
      canal: typeof b['channel_type'] === 'string' ? b['channel_type'] : '',
      unaSola: b['lock_to_single_conversation'] === true,
    };
  }

  async buscarContacto(telefono: string): Promise<number | null> {
    const r = objeto(await this.llamar('envio', 'GET', `/contacts/search?q=${encodeURIComponent(telefono)}`));
    const lista = Array.isArray(r['payload']) ? (r['payload'] as Objeto[]) : [];
    // La búsqueda es por coincidencia parcial (`ILIKE %q%`, contacts_controller.rb#search): se exige el teléfono exacto.
    const exacto = lista.find(c => objeto(c)['phone_number'] === telefono);
    const id = Number(exacto?.['id']);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  async crearContacto(telefono: string, nombre: string): Promise<{ id: number; creado: boolean }> {
    try {
      const r = objeto(await this.llamar('envio', 'POST', '/contacts', { name: nombre.trim() || telefono, phone_number: telefono }));
      const id = Number(objeto(objeto(r['payload'])['contact'])['id']);
      if (!Number.isInteger(id) || id <= 0) throw new ErrorChatwootCarga(0, 'Chatwoot creó el contacto pero no devolvió su id.');
      return { id, creado: true };
    } catch (error) {
      // 422: otro proceso (o una persona) lo creó entre la búsqueda y aquí (`contact.rb`: teléfono único por cuenta).
      if (error instanceof ErrorChatwootCarga && error.estado === 422) {
        const id = await this.buscarContacto(telefono);
        if (id) return { id, creado: false };
      }
      throw error;
    }
  }

  async conversaciones(contactoId: number): Promise<ConversacionDelContacto[]> {
    const r = objeto(await this.llamar('envio', 'GET', `/contacts/${contactoId}/conversations`));
    const lista = Array.isArray(r['payload']) ? (r['payload'] as unknown[]) : [];
    return lista.map(objeto).filter(c => Number.isInteger(Number(c['id']))).map(c => {
      const meta = objeto(c['meta']);
      const asignado = objeto(meta['assignee']);
      const persona = meta['assignee_type'] === 'User' && Number.isInteger(Number(asignado['id'])) ? Number(asignado['id']) : null;
      return {
        id: Number(c['id']),
        bandeja: String(c['inbox_id'] ?? ''),
        estado: String(c['status'] ?? ''),
        asignada: persona,
        ultimaActividad: Number(c['last_activity_at'] ?? c['timestamp'] ?? 0),
      };
    });
  }

  async crearConversacion(p: { contactoId: number; bandeja: string; telefono: string; estado: 'snoozed' | 'open'; equipo: string | null }): Promise<{ id: number; estado: string }> {
    // `source_id` = las cifras del teléfono, sin «+»: es el `wa_id` con el que llega la respuesta de WhatsApp
    // (`contact_inbox_builder.rb#wa_source_id`: `@contact.phone_number.delete('+')`). Dado explícito, el `contact_inbox` es
    // el mismo que buscará el mensaje entrante. Sin `message`: no se crea ni se envía nada.
    const r = objeto(
      await this.llamar('envio', 'POST', '/conversations', {
        inbox_id: Number(p.bandeja),
        contact_id: p.contactoId,
        source_id: p.telefono.replace(/^\+/, ''),
        status: p.estado,
        ...(p.equipo ? { team_id: Number(p.equipo) } : {}),
      }),
    );
    const id = Number(r['id']);
    if (!Number.isInteger(id) || id <= 0) throw new ErrorChatwootCarga(0, 'Chatwoot creó la conversación pero no devolvió su id.');
    return { id, estado: String(r['status'] ?? '') };
  }

  async abrir(conversacionId: number): Promise<void> {
    await this.llamar('administracion', 'POST', `/conversations/${conversacionId}/toggle_status`, { status: 'open' });
  }

  async notaPrivada(conversacionId: number, texto: string): Promise<number | null> {
    const r = objeto(
      await this.llamar('envio', 'POST', `/conversations/${conversacionId}/messages`, {
        content: texto,
        message_type: 'outgoing',
        content_type: 'text',
        // Fijo: una nota privada nunca sale por WhatsApp.
        private: true,
      }),
    );
    const id = Number(r['id']);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  async mensajesRecientes(conversacionId: number): Promise<MensajeReciente[]> {
    const r = objeto(await this.llamar('envio', 'GET', `/conversations/${conversacionId}/messages`));
    const lista = Array.isArray(r['payload']) ? (r['payload'] as unknown[]) : [];
    return lista.map(objeto).map(m => ({ id: Number(m['id']), privado: m['private'] === true, texto: typeof m['content'] === 'string' ? m['content'] : '' }));
  }

  /** Candado de etiquetas por conversación: el compartido del proceso, o el que pongan las pruebas. */
  candadoEtiquetas: CandadoEtiquetas | null = null;

  /** Cuánto se espera a ver puestas las etiquetas (las pruebas lo acortan). */
  esperaEtiquetas: OpcionesDelta = {};

  /** Suma sin quitar ninguna: dentro del candado de la conversación, el delta de `bulk_actions` y la relectura hasta verlo. */
  async sumarEtiquetas(conversacionId: number, etiquetas: readonly string[]): Promise<void> {
    if (etiquetas.length === 0) return;
    const config = this.config();
    if (!config) throw new ErrorChatwootCarga(0, 'Chatwoot no está conectado al CRM para cargar.');
    const candado = this.candadoEtiquetas ?? candadoEtiquetasDelProceso(config.cuentaId);
    await candado.en(conversacionId, async () => {
      await cambiarEtiquetasPorDelta(
        async () => etiquetasDeRespuesta(await this.llamar('administracion', 'GET', `/conversations/${conversacionId}/labels`)),
        async (_quitar, poner) => {
          await this.llamar('administracion', 'POST', '/bulk_actions', { type: 'Conversation', ids: [conversacionId], labels: { add: poner } });
        },
        [],
        etiquetas,
        this.esperaEtiquetas,
      );
    });
  }

  async asegurarEtiqueta(titulo: string, descripcion: string): Promise<void> {
    try {
      await this.llamar('administracion', 'POST', '/labels', { title: titulo, description: descripcion.slice(0, 250), color: '#6B7280', show_on_sidebar: true });
    } catch (error) {
      // 422: ya existe (`label.rb`, título único por cuenta). Se usa la que hay.
      if (error instanceof ErrorChatwootCarga && error.estado === 422) return;
      throw error;
    }
  }

  private async llamar(token: 'envio' | 'administracion', metodo: 'GET' | 'POST', ruta: string, cuerpo?: unknown, deCuenta = true): Promise<unknown> {
    const config = this.config();
    if (!config) throw new ErrorChatwootCarga(0, 'Chatwoot no está conectado al CRM para cargar.');
    const url = deCuenta ? `${config.url}/api/v1/accounts/${config.cuentaId}${ruta}` : `${config.url}${ruta}`;
    let respuesta: Response;
    try {
      respuesta = await fetch(url, {
        method: metodo,
        headers: { 'Content-Type': 'application/json', api_access_token: token === 'envio' ? config.tokenEnvio : config.tokenAdministracion },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(config.plazoMs ?? 15_000),
      });
    } catch (error) {
      // La red o el plazo: lo mismo que un 5xx, se espera y se reintenta.
      throw new ErrorProveedorSaturado('Chatwoot no respondió: lo intentamos de nuevo en un momento.', null);
    }
    if (respuesta.status === 429 || respuesta.status >= 500) {
      const segundos = Number(respuesta.headers.get('retry-after') ?? '');
      throw new ErrorProveedorSaturado(
        'Chatwoot está ocupado: lo intentamos de nuevo en un momento.',
        Number.isFinite(segundos) && segundos > 0 ? Math.min(segundos, 600) * 1000 : null,
      );
    }
    if (!respuesta.ok) throw new ErrorChatwootCarga(respuesta.status, `Chatwoot respondió ${respuesta.status} a ${metodo} ${rutaSinIds(ruta)}.`);
    return respuesta.json().catch(() => ({}));
  }
}
