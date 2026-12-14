import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { leerEstadoConversacion, leerMensaje, motivoParaNoEnviar, type EstadoChatwoot } from '../src/turnos/relectura';

/**
 * H3: lectura de `GET /conversations/:id` y la decisión pura de no enviar.
 * Forma de la respuesta: Chatwoot v4.17.1,
 * app/views/api/v1/conversations/partials/_conversation.json.jbuilder
 * (meta.assignee/assignee_type, messages = [último], last_non_activity_message,
 * status) con Message#push_event_data (message_type numérico, sender.type).
 */

/** Una respuesta de conversations#show recortada a lo que importa (datos ficticios). */
function show(cambios: Record<string, unknown> = {}) {
  return {
    meta: { sender: { id: 7, name: 'Cliente de prueba', type: 'contact' }, channel: 'Channel::Api', hmac_verified: false },
    id: 12,
    messages: [{ id: 501, content: 'hola', message_type: 0, private: false, sender_type: 'Contact', sender_id: 7, sender: { id: 7, type: 'contact' }, created_at: 1_791_800_000 }],
    status: 'pending',
    last_non_activity_message: { id: 501, message_type: 0, private: false, sender: { id: 7, type: 'contact' } },
    ...cambios,
  };
}

describe('leerEstadoConversacion (conversations#show)', () => {
  it('lee el estado, quién la tiene asignada y los mensajes recientes', () => {
    const e = leerEstadoConversacion(
      show({
        status: 'open',
        meta: { assignee: { id: 3, name: 'Asesora' }, assignee_type: 'User' },
        last_non_activity_message: { id: 502, message_type: 1, private: false, sender: { id: 3, type: 'user' } },
      }),
    );
    assert.equal(e.estado, 'open');
    assert.deepEqual(e.asignada, { tipo: 'User', id: '3' });
    assert.deepEqual(e.recientes.map((m) => [m.id, m.saliente, m.remitenteTipo]), [['501', false, 'contact'], ['502', true, 'user']]);
  });

  it('sin asignación ni mensajes: asignada null y lista vacía; un bot asignado se lee como AgentBot', () => {
    assert.deepEqual(leerEstadoConversacion({ status: 'pending', meta: {}, messages: [] }), { estado: 'pending', asignada: null, recientes: [] });
    assert.deepEqual(leerEstadoConversacion(show({ meta: { assignee: { id: 1 }, assignee_type: 'AgentBot' } })).asignada, { tipo: 'AgentBot', id: '1' });
  });

  it('sin estado lanza: no se puede decidir con una respuesta rota', () => {
    assert.throws(() => leerEstadoConversacion({}), /estado/);
    assert.throws(() => leerEstadoConversacion(null), /estado/);
  });

  it('un mensaje con sender_type de la base y sin sender también se entiende', () => {
    assert.deepEqual(leerMensaje({ id: 9, message_type: 'outgoing', sender_type: 'User', sender_id: 4 }), {
      id: '9', saliente: true, privado: false, remitenteTipo: 'user', remitenteId: '4',
    });
    assert.equal(leerMensaje({ message_type: 1 }), null);
  });
});

describe('motivoParaNoEnviar', () => {
  const base: EstadoChatwoot = { estado: 'pending', asignada: null, recientes: [] };
  const humano = (id: string, cambios: Partial<EstadoChatwoot['recientes'][number]> = {}) => ({ id, saliente: true, privado: false, remitenteTipo: 'user', remitenteId: '3', ...cambios });

  it('sigue del bot: null', () => {
    assert.equal(motivoParaNoEnviar(base, '501'), null);
  });

  it('cualquier estado que no sea pending', () => {
    for (const estado of ['open', 'resolved', 'snoozed']) assert.equal(motivoParaNoEnviar({ ...base, estado }, '501'), `estado_${estado}`);
  });

  it('asignada a una persona (no técnica) DESPUÉS de que llegara el mensaje', () => {
    const asignada = { ...base, asignada: { tipo: 'User', id: '3' } };
    assert.equal(motivoParaNoEnviar(asignada, '501', [], null), 'asignada_a_persona', 'nadie al llegar, una persona ahora');
    assert.equal(motivoParaNoEnviar(asignada, '501', [], '7'), 'asignada_a_persona', 'otra persona ahora');
    assert.equal(motivoParaNoEnviar(asignada, '501', [], '3'), null, 'la misma de antes: la devolvió a pending sin desasignarse');
    assert.equal(motivoParaNoEnviar(asignada, '501'), null, 'trabajo de antes, sin el dato: la asignación no se mira');
    assert.equal(motivoParaNoEnviar({ ...base, asignada: { tipo: 'User', id: '40' } }, '501', ['40'], null), null);
    assert.equal(motivoParaNoEnviar({ ...base, asignada: { tipo: 'AgentBot', id: '1' } }, '501', [], null), null);
  });

  it('un saliente público de una persona posterior al mensaje del turno', () => {
    assert.equal(motivoParaNoEnviar({ ...base, recientes: [humano('502')] }, '501'), 'persona_respondio');
    assert.equal(motivoParaNoEnviar({ ...base, recientes: [humano('500')] }, '501'), null, 'anterior al mensaje');
    assert.equal(motivoParaNoEnviar({ ...base, recientes: [humano('502', { privado: true })] }, '501'), null, 'nota privada');
    assert.equal(motivoParaNoEnviar({ ...base, recientes: [humano('502', { remitenteTipo: 'agent_bot' })] }, '501'), null, 'el propio bot');
    assert.equal(motivoParaNoEnviar({ ...base, recientes: [humano('502', { remitenteId: '40' })] }, '501', ['40']), null, 'usuario técnico');
    assert.equal(motivoParaNoEnviar({ ...base, recientes: [humano('502', { saliente: false, remitenteTipo: 'contact' })] }, '501'), null, 'el cliente');
  });
});
