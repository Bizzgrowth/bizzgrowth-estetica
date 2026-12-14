import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { VerificadorFirma } from '../src/nucleo/firma';
import { ControladorWebhook } from '../src/http/controladores';
import type { Colas } from '../src/nucleo/colas';
import { idsDeUsuarios, type Configuracion } from '../src/nucleo/configuracion';
import type { CasosTurno } from '../src/turnos/casos-turno';
import type { Rafaga } from '../src/turnos/rafaga';
import { atributosDe, clasificar, errorExterno } from '../src/turnos/evento';

/** Forma de un `message_created` del agent bot en Chatwoot v4.17.1. */
const entrante = {
  event: 'message_created',
  id: 345,
  content: 'Hola, quiero información',
  message_type: 'incoming',
  private: false,
  conversation: { id: 12, status: 'pending' },
  inbox: { id: 3, name: 'WhatsApp negocio' },
  sender: { id: 7, name: 'Laura', phone_number: '+573001112233' },
};

describe('clasificación de eventos de Chatwoot', () => {
  it('un mensaje entrante produce un turno con lo justo', () => {
    const c = clasificar(entrante);
    assert.equal(c.tipo, 'turno');
    if (c.tipo !== 'turno') return;
    assert.deepEqual(c.trabajo, {
      mensajeId: '345',
      conversacionId: '12',
      texto: 'Hola, quiero información',
      estadoChatwoot: 'pending',
      inboxId: '3',
      telefono: '+573001112233',
      contactoId: '7',
      nombre: 'Laura',
      creadoEn: null,
    });
  });

  it('H3: guarda la persona asignada al llegar (meta.assignee de Conversation#webhook_data); sin meta, no la guarda', () => {
    const conMeta = (meta: unknown) => clasificar({ ...entrante, conversation: { id: 12, status: 'pending', meta } });
    const leer = (c: ReturnType<typeof clasificar>) => (c.tipo === 'turno' ? c.trabajo.asignadoAlLlegar : 'no es turno');
    assert.equal(leer(conMeta({ assignee: { id: 3, name: 'Asesora' }, assignee_type: 'User' })), '3');
    assert.equal(leer(conMeta({ assignee: null })), null);
    assert.equal(leer(conMeta({ assignee: { id: 1 }, assignee_type: 'AgentBot' })), null, 'un bot no es una persona');
    const sinMeta = clasificar(entrante);
    assert.equal(sinMeta.tipo === 'turno' && 'asignadoAlLlegar' in sinMeta.trabajo, false);
  });

  it('sin inbox en el evento, el turno va sin inbox (el modelo no redacta en modo pruebas)', () => {
    const { inbox: _inbox, ...sinInbox } = entrante;
    const c = clasificar(sinInbox);
    assert.equal(c.tipo === 'turno' && c.trabajo.inboxId, null);
  });

  it('lo que envía el propio bot no es un turno: se respondería a sí mismo', () => {
    assert.equal(clasificar({ ...entrante, message_type: 'outgoing' }).tipo, 'ignorar');
  });

  it('notas privadas y otros eventos se ignoran (también un message_updated de un entrante)', () => {
    assert.equal(clasificar({ ...entrante, private: true }).tipo, 'ignorar');
    assert.equal(clasificar({ ...entrante, event: 'message_updated' }).tipo, 'ignorar');
    assert.equal(clasificar(null).tipo, 'ignorar');
  });

  it('resolver la conversación la devuelve al bot', () => {
    assert.deepEqual(clasificar({ event: 'conversation_resolved', id: 12, status: 'resolved' }), { tipo: 'devolver_al_bot', conversacionId: '12', resuelta: true });
    assert.deepEqual(clasificar({ event: 'conversation_status_changed', id: 12, status: 'resolved' }), { tipo: 'devolver_al_bot', conversacionId: '12', resuelta: true });
    // el paso a «pending» con que Chatwoot reabre al llegar un mensaje (message.rb:425-433) no es una resolución.
    assert.deepEqual(clasificar({ event: 'conversation_status_changed', id: 12, status: 'pending' }), { tipo: 'devolver_al_bot', conversacionId: '12', resuelta: false });
    assert.equal(clasificar({ event: 'conversation_status_changed', id: 12, status: 'open' }).tipo, 'ignorar');
  });

  it('vuelta a la IA tras una asesora (sandbox): Chatwoot v4.17.1 manda el estado anterior solo en conversation_updated', () => {
    const cuerpo = {
      id: 199,
      status: 'pending',
      inbox_id: 1,
      labels: [],
      meta: { sender: { id: 9, name: 'Cliente [EJEMPLO]', phone_number: '+573909990000' }, assignee: null, assignee_type: null },
      messages: [{ id: 1860, message_type: 0, private: false, content: 'el martes en la tarde me sirve, después de las 3', created_at: Math.floor(Date.now() / 1000) }],
    };
    // Lo que llega de verdad: el aviso de estado SIN changed_attributes (no se sabe que venía de open) → sin turno.
    assert.deepEqual(clasificar({ ...cuerpo, event: 'conversation_status_changed', changed_attributes: null }), { tipo: 'devolver_al_bot', conversacionId: '199', resuelta: false });
    // Y justo después el conversation_updated con open → pending: de ahí sale el turno que retoma, con la llave del mensaje.
    const c = clasificar({ ...cuerpo, event: 'conversation_updated', changed_attributes: [{ updated_at: { previous_value: 'x', current_value: 'y' } }, { status: { previous_value: 'open', current_value: 'pending' } }] });
    assert.equal(c.tipo, 'devolver_al_bot');
    const r = (c as { retomar?: { mensajeId: string; retomaDe: number } }).retomar;
    assert.ok(r, 'retoma lo que el cliente escribió mientras la atendía la asesora');
    assert.equal(r.mensajeId, '-1860');
    // Lo último es de la asesora (saliente): vuelve al bot, pero no hay nada que responder.
    const sinPendiente = clasificar({ ...cuerpo, event: 'conversation_updated', messages: [{ id: 1861, message_type: 1, private: false, content: 'Te espero el martes' }], changed_attributes: [{ status: { previous_value: 'open', current_value: 'pending' } }] });
    assert.deepEqual(sinPendiente, { tipo: 'devolver_al_bot', conversacionId: '199', resuelta: false });
    // Otros conversation_updated (etiquetas, de pending a open, resolver) no son una vuelta al bot.
    assert.equal(clasificar({ ...cuerpo, event: 'conversation_updated', changed_attributes: [{ label_list: { previous_value: [], current_value: ['x'] } }] }).tipo, 'ignorar');
    assert.equal(clasificar({ ...cuerpo, event: 'conversation_updated', changed_attributes: [{ status: { previous_value: 'pending', current_value: 'open' } }] }).tipo, 'ignorar');
  });
});

describe('firma del webhook (formato de Webhooks::Trigger, v4.17.1)', () => {
  const secreto = 'secreto-del-bot';
  const cuerpo = JSON.stringify(entrante);
  const ts = String(Math.floor(Date.now() / 1000));
  const firma = createHmac('sha256', secreto).update(`${ts}.${cuerpo}`).digest('hex');

  it('acepta la firma que calcula Chatwoot', () => {
    assert.doesNotThrow(() => new VerificadorFirma(secreto).verificar({ cuerpoCrudo: cuerpo, firma, marcaTiempo: ts }));
  });

  it('rechaza cuerpo alterado, otro secreto o una marca de tiempo vieja', () => {
    assert.throws(() => new VerificadorFirma(secreto).verificar({ cuerpoCrudo: cuerpo + ' ', firma, marcaTiempo: ts }));
    assert.throws(() => new VerificadorFirma('otro').verificar({ cuerpoCrudo: cuerpo, firma, marcaTiempo: ts }));
    const viejo = String(Number(ts) - 3600);
    const firmaVieja = createHmac('sha256', secreto).update(`${viejo}.${cuerpo}`).digest('hex');
    assert.throws(() => new VerificadorFirma(secreto).verificar({ cuerpoCrudo: cuerpo, firma: firmaVieja, marcaTiempo: viejo }), /ventana/);
  });
});

describe('respuesta de una persona del equipo', () => {
  const saliente = {
    event: 'message_created',
    id: 500,
    content: 'Hola Laura, te ayudo con tu asesoría',
    message_type: 'outgoing',
    private: false,
    created_at: '2026-10-09T15:00:00.000Z',
    conversation: { id: 12, status: 'open' },
    sender: { id: 3, name: 'Asesora', type: 'user' },
  };

  it('un saliente de una persona es una respuesta humana con su hora', () => {
    assert.deepEqual(clasificar(saliente), {
      tipo: 'respuesta_humana',
      trabajo: { mensajeId: '500', conversacionId: '12', respondidoEn: '2026-10-09T15:00:00.000Z' },
    });
  });

  it('acepta la hora en segundos Unix, como en otros payloads de Chatwoot', () => {
    const c = clasificar({ ...saliente, created_at: 1791565200 });
    assert.equal(c.tipo === 'respuesta_humana' && c.trabajo.respondidoEn, new Date(1791565200 * 1000).toISOString());
  });

  it('lo que envía el bot, una plantilla o una nota no cuentan como respuesta humana', () => {
    assert.equal(clasificar({ ...saliente, sender: { id: 1, type: 'agent_bot' } }).tipo, 'ignorar');
    assert.equal(clasificar({ ...saliente, message_type: 'template', sender: undefined }).tipo, 'ignorar');
    assert.equal(clasificar({ ...saliente, private: true }).tipo, 'ignorar');
  });
});

describe('H13 · un entrante solo con adjunto es un turno sin texto (antes se descartaba)', () => {
  // Forma de Attachment#push_event_data (v4.17.1): file_type image|audio|video|file|location|…; un sticker llega como image.
  const conAdjunto = (file_type: string, cambios: Record<string, unknown> = {}) => ({
    ...entrante,
    content: null,
    attachments: [{ id: 1, message_id: 345, file_type, data_url: 'https://chat.ejemplo/rails/active_storage/x' }],
    ...cambios,
  });

  it('foto, audio, documento, video, sticker y ubicación: turno sin texto con el tipo del adjunto', () => {
    for (const tipo of ['image', 'audio', 'file', 'video', 'location']) {
      const c = clasificar(conAdjunto(tipo));
      assert.equal(c.tipo, 'turno', tipo);
      if (c.tipo !== 'turno') return;
      assert.equal(c.trabajo.texto, '');
      assert.deepEqual(c.trabajo.adjunto, [tipo]);
      assert.equal(c.trabajo.mensajeId, '345');
    }
  });

  it('texto vacío o solo espacios sin adjuntos en el payload: también pasa a personas (tipo desconocido)', () => {
    const c = clasificar({ ...entrante, content: '   ' });
    assert.equal(c.tipo === 'turno' && c.trabajo.adjunto?.join(), 'desconocido');
  });

  it('un mensaje que WhatsApp no deja leer (is_unsupported, con el texto que pone Chatwoot) no es texto del cliente', () => {
    const c = clasificar({ ...entrante, content: 'Este mensaje no está disponible.', content_attributes: { is_unsupported: true } });
    assert.equal(c.tipo, 'turno');
    if (c.tipo !== 'turno') return;
    assert.equal(c.trabajo.texto, '');
    assert.deepEqual(c.trabajo.adjunto, ['no_soportado']);
  });

  it('una foto con texto (caption) sigue siendo un turno de texto, sin la marca de adjunto', () => {
    const c = clasificar(conAdjunto('image', { content: 'Hola, ¿esto es normal?' }));
    assert.equal(c.tipo === 'turno' && c.trabajo.texto, 'Hola, ¿esto es normal?');
    assert.equal(c.tipo === 'turno' && 'adjunto' in c.trabajo, false);
  });

  it('un adjunto saliente (de una asesora o del bot) no es un turno', () => {
    assert.equal(clasificar(conAdjunto('image', { message_type: 'outgoing', sender: { id: 1, type: 'agent_bot' } })).tipo, 'ignorar');
  });
});

describe('H5 · message_updated de un saliente propio que WhatsApp rechazó', () => {
  // Message#webhook_data (v4.17.1, message.rb:181-194): sin `status`; el error en content_attributes.external_error.
  const rechazado = {
    event: 'message_updated',
    id: 9001,
    content: 'El plan premium relaja los músculos de expresión.',
    message_type: 'outgoing',
    private: false,
    content_attributes: { external_error: '131047: Re-engagement message' },
    conversation: { id: 12, status: 'pending' },
    sender: { id: 1, name: 'Agente IA', type: 'agent_bot' },
  };

  it('es un envío rechazado, con el id del mensaje, la conversación, su estado y el error', () => {
    assert.deepEqual(clasificar(rechazado), {
      tipo: 'envio_rechazado',
      trabajo: { mensajeId: '9001', conversacionId: '12', estadoChatwoot: 'pending', error: '131047: Re-engagement message' },
    });
  });

  it('content_attributes como cadena JSON (y doblemente codificada, como lo guarda Chatwoot) también vale', () => {
    const una = JSON.stringify({ external_error: '131047: Re-engagement message' });
    for (const forma of [una, JSON.stringify(una)]) {
      const c = clasificar({ ...rechazado, content_attributes: forma });
      assert.equal(c.tipo === 'envio_rechazado' && c.trabajo.error, '131047: Re-engagement message');
    }
    assert.equal(errorExterno('no es json'), null);
    assert.deepEqual(atributosDe('"[1,2]"'), {});
  });

  it('con `status` en el payload (versión futura), solo `failed` cuenta', () => {
    assert.equal(clasificar({ ...rechazado, status: 'failed' }).tipo, 'envio_rechazado');
    assert.equal(clasificar({ ...rechazado, status: 'delivered' }).tipo, 'ignorar');
  });

  it('sin error (entregado, leído, source_id) se ignora: llega un message_updated por cada cambio de estado', () => {
    assert.equal(clasificar({ ...rechazado, content_attributes: {} }).tipo, 'ignorar');
    assert.equal(clasificar({ ...rechazado, content_attributes: { external_error: '  ' } }).tipo, 'ignorar');
  });

  it('de una asesora, de una nota privada o de un entrante no es del agente: se ignora', () => {
    assert.equal(clasificar({ ...rechazado, sender: { id: 3, type: 'user' } }).tipo, 'ignorar');
    assert.equal(clasificar({ ...rechazado, private: true }).tipo, 'ignorar');
    assert.equal(clasificar({ ...rechazado, message_type: 'incoming', sender: { id: 7, type: 'contact' } }).tipo, 'ignorar');
  });

  it('el error se recorta a 200 caracteres', () => {
    const c = clasificar({ ...rechazado, content_attributes: { external_error: 'x'.repeat(500) } });
    assert.equal(c.tipo === 'envio_rechazado' && c.trabajo.error.length, 200);
  });
});

describe('H4 · los usuarios técnicos no son personas', () => {
  const saliente = {
    event: 'message_created', id: 501, content: 'Te recordamos tu cita', message_type: 'outgoing', private: false,
    created_at: '2026-10-12T15:00:00.000Z', conversation: { id: 12, status: 'open' }, sender: { id: 40, name: 'CRM (automático)', type: 'user' },
  };

  it('un saliente del usuario técnico del CRM no es una respuesta humana (no cuenta para)', () => {
    assert.deepEqual(clasificar(saliente, { tecnicos: ['40', '41'] }), { tipo: 'ignorar', motivo: 'saliente de un usuario técnico' });
  });

  it('el de una persona sí, aunque haya usuarios técnicos configurados', () => {
    assert.equal(clasificar({ ...saliente, sender: { id: 3, type: 'user' } }, { tecnicos: ['40'] }).tipo, 'respuesta_humana');
    assert.equal(clasificar(saliente).tipo, 'respuesta_humana', 'sin lista, como antes');
  });

  it('CHATWOOT_USUARIOS_TECNICOS: ids separados por comas; un valor que no es un id no arranca', () => {
    assert.deepEqual(idsDeUsuarios(' 40, 41,,40 '), ['40', '41']);
    assert.deepEqual(idsDeUsuarios(''), []);
    assert.throws(() => idsDeUsuarios('40,crm'), /CHATWOOT_USUARIOS_TECNICOS/);
  });
});

describe('el webhook con los cambios de la tanda 1 (H4, H5, H13)', () => {
  const SECRETO = 'secreto-del-bot';
  function montar() {
    const encolados: { tipo: string; id: string; datos: Record<string, unknown> }[] = [];
    const apuntados: string[] = [];
    const configuracion = { chatwoot: { secretoBot: SECRETO, usuariosTecnicos: ['40'] } } as unknown as Configuracion;
    const colas = { encolar: async (tipo: string, datos: Record<string, unknown>, id: string) => void encolados.push({ tipo, id, datos }) } as unknown as Colas;
    const rafaga = { anotar: async (_c: string, id: string) => void apuntados.push(id) } as unknown as Rafaga;
    const controlador = new ControladorWebhook(configuracion, colas, {} as CasosTurno, rafaga);
    const recibir = (cuerpo: Record<string, unknown>) => {
      const crudo = JSON.stringify(cuerpo);
      const ts = String(Math.floor(Date.now() / 1000));
      const firma = createHmac('sha256', SECRETO).update(`${ts}.${crudo}`).digest('hex');
      return controlador.recibir({ rawBody: Buffer.from(crudo), headers: { 'x-chatwoot-signature': `sha256=${firma}`, 'x-chatwoot-timestamp': ts } }, JSON.parse(crudo));
    };
    return { recibir, encolados, apuntados };
  }

  it('H4: el saliente del usuario técnico del CRM no se encola como respuesta humana', async () => {
    const m = montar();
    const r = await m.recibir({ event: 'message_created', id: 700, content: 'Recordatorio', message_type: 'outgoing', private: false, created_at: 1_791_800_000, conversation: { id: 12 }, sender: { id: 40, type: 'user' } });
    assert.deepEqual(r, { procesado: false, motivo: 'saliente de un usuario técnico' });
    assert.equal(m.encolados.length, 0);
    await m.recibir({ event: 'message_created', id: 701, content: 'Hola', message_type: 'outgoing', private: false, created_at: 1_791_800_000, conversation: { id: 12 }, sender: { id: 3, type: 'user' } });
    assert.deepEqual(m.encolados.map((e) => e.tipo), ['respuesta-humana']);
  });

  it('H5: un rechazo de WhatsApp se encola como envio-rechazado, con el id del mensaje como llave', async () => {
    const m = montar();
    await m.recibir({ event: 'message_updated', id: 9001, message_type: 'outgoing', private: false, content_attributes: '{"external_error":"131047: Re-engagement message"}', conversation: { id: 12, status: 'pending' }, sender: { id: 1, type: 'agent_bot' } });
    assert.deepEqual(m.encolados.map((e) => [e.tipo, e.id]), [['envio-rechazado', 'envio-rechazado-9001']]);
  });

  it('H13: un adjunto sin texto se encola como turno pero no se apunta en la ráfaga', async () => {
    const m = montar();
    await m.recibir({ ...entrante, content: null, attachments: [{ file_type: 'audio' }] });
    assert.deepEqual(m.encolados.map((e) => [e.tipo, (e.datos as { adjunto?: string[] }).adjunto]), [['turno', ['audio']]]);
    assert.deepEqual(m.apuntados, []);
  });
});
