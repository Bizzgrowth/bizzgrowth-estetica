import { randomBytes, randomInt } from 'node:crypto';

/**
 * Payloads de webhook con la forma de Meta, para lo que lee Chatwoot v4.17.1.
 *
 * Envoltura y mensaje de texto: copia de la forma del ejemplo primario
 * (meta/fuentes/webhooks_overview.md:10-50). El resto de tipos y los estados
 * se escriben con los campos que lee Chatwoot (README ) y llevan
 * [VERIFICAR] contra la referencia de `messages`, que no se descargó: se
 * omiten `conversation` y `pricing` de los estados.
 */

export interface Negocio {
  wabaId: string;
  phoneNumberId: string;
  /** Solo dígitos, como `metadata.display_phone_number` del ejemplo de Meta. */
  numeroVisible: string;
}

export interface Contacto {
  /** Solo dígitos (wa_id). */
  waId: string;
  nombre: string;
}

export interface MediaRef {
  id: string;
  mimeType: string;
  sha256: string;
}

export type MensajeEntrante =
  | { tipo: 'texto'; texto: string }
  | { tipo: 'imagen'; media: MediaRef; pie?: string }
  | { tipo: 'audio'; media: MediaRef; voz: boolean }
  | { tipo: 'documento'; media: MediaRef; nombreArchivo: string; pie?: string }
  /** Botón de respuesta rápida de una PLANTILLA (Chatwoot lee `button.text`). */
  | { tipo: 'boton'; respondeA: string; texto: string; payload: string }
  /** Respuesta a un mensaje interactivo (Chatwoot lee `interactive.*_reply.title`). */
  | {
      tipo: 'respuesta_interactiva';
      respondeA: string;
      respuesta: { tipo: 'button_reply' | 'list_reply'; id: string; titulo: string; descripcion?: string };
    };

export type EstadoMeta = 'sent' | 'delivered' | 'read' | 'failed';

export interface ErrorEstado {
  code: number;
  title: string;
  details: string;
}

/** `wamid.` + base64, como los ids de la Cloud API; «SIM» dentro para reconocerlos. */
export function nuevoWamid(): string {
  return `wamid.${Buffer.from(`SIM.${randomBytes(18).toString('hex')}`).toString('base64')}`;
}

/** Ids de media numéricos, como los de Meta, con prefijo 99 (ficticios). */
export function nuevoMediaId(): string {
  return `99${randomInt(10 ** 7, 10 ** 8 - 1)}${randomInt(10 ** 5, 10 ** 6 - 1)}`;
}

export function marcaUnix(fecha: Date = new Date()): string {
  return String(Math.floor(fecha.getTime() / 1000));
}

function envolver(negocio: Negocio, valor: Record<string, unknown>) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: negocio.wabaId,
        changes: [
          {
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: negocio.numeroVisible, phone_number_id: negocio.phoneNumberId },
              ...valor,
            },
            field: 'messages',
          },
        ],
      },
    ],
  };
}

function cuerpoMensaje(m: MensajeEntrante): [string, Record<string, unknown>] {
  switch (m.tipo) {
    case 'texto':
      return ['text', { body: m.texto }];
    case 'imagen':
      return ['image', conPie({ mime_type: m.media.mimeType, sha256: m.media.sha256, id: m.media.id }, m.pie)];
    case 'audio':
      return ['audio', { mime_type: m.media.mimeType, sha256: m.media.sha256, id: m.media.id, voice: m.voz }];
    case 'documento':
      return ['document', conPie({ filename: m.nombreArchivo, mime_type: m.media.mimeType, sha256: m.media.sha256, id: m.media.id }, m.pie)];
    case 'boton':
      return ['button', { payload: m.payload, text: m.texto }];
    case 'respuesta_interactiva': {
      const r: Record<string, unknown> = { id: m.respuesta.id, title: m.respuesta.titulo };
      if (m.respuesta.tipo === 'list_reply' && m.respuesta.descripcion) r.description = m.respuesta.descripcion;
      return ['interactive', { type: m.respuesta.tipo, [m.respuesta.tipo]: r }];
    }
  }
}

function conPie(objeto: Record<string, unknown>, pie?: string): Record<string, unknown> {
  return pie ? { caption: pie, ...objeto } : objeto;
}

/** Mensaje de un cliente al negocio (field `messages`, array `messages`). */
export function payloadEntrante(negocio: Negocio, contacto: Contacto, wamid: string, marca: string, m: MensajeEntrante) {
  const [tipo, contenido] = cuerpoMensaje(m);
  const mensaje: Record<string, unknown> = {};
  if (m.tipo === 'boton' || m.tipo === 'respuesta_interactiva') {
    // Respuesta a un mensaje del negocio: Chatwoot la enlaza por `context.id`
    // (incoming_message_service_helpers.rb:79-87).
    mensaje.context = { from: negocio.numeroVisible, id: m.respondeA };
  }
  Object.assign(mensaje, { from: contacto.waId, id: wamid, timestamp: marca, type: tipo, [tipo]: contenido });
  return envolver(negocio, {
    contacts: [{ profile: { name: contacto.nombre }, wa_id: contacto.waId }],
    messages: [mensaje],
  });
}

/** Estado de un mensaje del negocio (sent, delivered, read, failed). */
export function payloadEstado(negocio: Negocio, wamid: string, estado: EstadoMeta, destinatario: string, marca: string, error?: ErrorEstado) {
  const s: Record<string, unknown> = { id: wamid, status: estado, timestamp: marca, recipient_id: destinatario };
  if (estado === 'failed' && error) {
    s.errors = [{ code: error.code, title: error.title, message: error.title, error_data: { details: error.details } }];
  }
  return envolver(negocio, { statuses: [s] });
}
