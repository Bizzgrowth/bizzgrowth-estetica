/**
 * AN-06: una conversación resuelta que el cliente reabre vuelve al flujo inicial de la IA.
 *
 * Chatwoot v4.17.1 (imagen oficial `chatwoot/chatwoot:v4.17.1-ce`, `app/models/message.rb:425-435`): en una bandeja con
 * el bot activo la resuelta pasa a `pending` y la asignación se queda. El agente recibe `conversation_status_changed`
 * (sin `changed_attributes`) y `conversation_updated` con `status: resolved → pending`; con este último quita a la
 * asesora de antes (o, con la IA apagada en ese chat, la abre para una persona). Todo con dobles; datos sintéticos.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { ControladorWebhook } from '../src/http/controladores';
import type { Colas } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import { CasosTurno } from '../src/turnos/casos-turno';
import { clasificar } from '../src/turnos/evento';
import { accionAlReabrir } from '../src/turnos/reabierta';
import type { Rafaga } from '../src/turnos/rafaga';

/** El `conversation_updated` que manda Chatwoot al reabrir (Conversation#webhook_data + changed_attributes). */
function reabierta(extra: { asignada?: number | null; tipo?: string; etiquetas?: string[] } = {}): Record<string, unknown> {
  return {
    event: 'conversation_updated',
    id: 501,
    inbox_id: 4,
    status: 'pending',
    labels: extra.etiquetas ?? ['lead'],
    meta: {
      sender: { id: 77, name: 'Cliente Prueba', phone_number: '+570000000000' },
      assignee: extra.asignada === null || extra.asignada === undefined ? null : { id: extra.asignada },
      assignee_type: extra.asignada ? (extra.tipo ?? 'User') : null,
    },
    changed_attributes: [{ status: { previous_value: 'resolved', current_value: 'pending' } }],
  };
}

describe('AN-06 · clasificar la resuelta que reabre el cliente', () => {
  it('resolved → pending con una asesora asignada: «reabierta» con quién la tenía', () => {
    assert.deepEqual(clasificar(reabierta({ asignada: 12 })), { tipo: 'reabierta', conversacionId: '501', persona: '12', iaApagada: false });
  });

  it('sin persona asignada, o asignada al bot: persona null', () => {
    assert.deepEqual(clasificar(reabierta()), { tipo: 'reabierta', conversacionId: '501', persona: null, iaApagada: false });
    assert.equal((clasificar(reabierta({ asignada: 3, tipo: 'AgentBot' })) as { persona: string | null }).persona, null);
  });

  it('con la etiqueta ia-apagada lo dice', () => {
    assert.equal((clasificar(reabierta({ asignada: 12, etiquetas: ['IA-Apagada'] })) as { iaApagada: boolean }).iaApagada, true);
  });

  it('otros cambios de estado siguen como antes (open → pending es «que siga la IA»; pending → open, nada)', () => {
    const deOpen = { ...reabierta({ asignada: 12 }), changed_attributes: [{ status: { previous_value: 'open', current_value: 'pending' } }] };
    assert.equal(clasificar(deOpen).tipo, 'devolver_al_bot');
    const aOpen = { ...reabierta({ asignada: 12 }), changed_attributes: [{ status: { previous_value: 'pending', current_value: 'open' } }] };
    assert.equal(clasificar(aOpen).tipo, 'ignorar');
  });

  it('el aviso de estado que llega a la vez (sin changed_attributes) sigue devolviéndola al bot sin mover la hora de la ráfaga', () => {
    assert.deepEqual(clasificar({ event: 'conversation_status_changed', id: 501, status: 'pending', changed_attributes: null }), {
      tipo: 'devolver_al_bot',
      conversacionId: '501',
      resuelta: false,
    });
  });
});

describe('AN-06 · qué se hace al reabrir', () => {
  it('accionAlReabrir: asesora → desasignar; usuario técnico o nadie → nada; IA apagada → abrir', () => {
    assert.equal(accionAlReabrir({ persona: '12', iaApagada: false }), 'desasignar');
    assert.equal(accionAlReabrir({ persona: '90', iaApagada: false }, ['90']), 'nada');
    assert.equal(accionAlReabrir({ persona: null, iaApagada: false }), 'nada');
    assert.equal(accionAlReabrir({ persona: '12', iaApagada: true }), 'abrir');
    assert.equal(accionAlReabrir({ persona: null, iaApagada: true }), 'abrir');
  });

  function casosConDobles(opciones: { sinDesasignar?: boolean } = {}) {
    const llamadas: string[] = [];
    const chatwoot = {
      abrir: async (id: string) => void llamadas.push(`abrir:${id}`),
      ...(opciones.sinDesasignar ? {} : { desasignar: async (id: string) => void llamadas.push(`desasignar:${id}`) }),
    };
    const yo = {
      configuracion: { chatwoot: { usuariosTecnicos: ['90'] } },
      chatwoot,
      devolverAlBot: async (id: string, resuelta: boolean) => void llamadas.push(`bot:${id}:${resuelta}`),
    };
    const reabrir = (r: { persona: string | null; iaApagada: boolean }) => CasosTurno.prototype.reabiertaPorElCliente.call(yo as unknown as CasosTurno, { conversacionId: '501', ...r });
    return { llamadas, reabrir };
  }

  it('con una asesora asignada: vuelve al bot (sin mover la hora de la ráfaga) y se le quita la asesora', async () => {
    const { llamadas, reabrir } = casosConDobles();
    assert.equal(await reabrir({ persona: '12', iaApagada: false }), 'desasignar');
    assert.deepEqual(llamadas, ['bot:501:false', 'desasignar:501']);
  });

  it('con la IA apagada en ese chat: se abre para quien la tenía, sin quitarle la asignación', async () => {
    const { llamadas, reabrir } = casosConDobles();
    assert.equal(await reabrir({ persona: '12', iaApagada: true }), 'abrir');
    assert.deepEqual(llamadas, ['bot:501:false', 'abrir:501']);
  });

  it('con un usuario técnico asignado, o un puerto sin «desasignar»: no se toca Chatwoot', async () => {
    const a = casosConDobles();
    assert.equal(await a.reabrir({ persona: '90', iaApagada: false }), 'nada');
    assert.deepEqual(a.llamadas, ['bot:501:false']);
    const b = casosConDobles({ sinDesasignar: true });
    assert.equal(await b.reabrir({ persona: '12', iaApagada: false }), 'nada');
    assert.deepEqual(b.llamadas, ['bot:501:false']);
  });
});

describe('AN-06 · el webhook', () => {
  const SECRETO = 'secreto-de-prueba';

  it('el conversation_updated firmado llega a CasosTurno y no encola ningún turno', async () => {
    const recibidas: unknown[] = [];
    const encoladas: unknown[] = [];
    const turnos = {
      reabiertaPorElCliente: async (r: unknown) => {
        recibidas.push(r);
        return 'desasignar';
      },
      devolverAlBot: async () => assert.fail('la reabierta no pasa por devolver_al_bot'),
    } as unknown as CasosTurno;
    const colas = { encolar: async (...a: unknown[]) => void encoladas.push(a) } as unknown as Colas;
    const rafaga = { anotar: async () => undefined } as unknown as Rafaga;
    const configuracion = { chatwoot: { secretoBot: SECRETO, usuariosTecnicos: [] }, bandejas: null, queSigaLaIa: true } as unknown as Configuracion;
    const controlador = new ControladorWebhook(configuracion, colas, turnos, rafaga);
    const crudo = JSON.stringify(reabierta({ asignada: 12 }));
    const ts = String(Math.floor(Date.now() / 1000));
    const firma = createHmac('sha256', SECRETO).update(`${ts}.${crudo}`).digest('hex');
    const r = await controlador.recibir(
      { rawBody: Buffer.from(crudo), headers: { 'x-chatwoot-signature': `sha256=${firma}`, 'x-chatwoot-timestamp': ts } } as never,
      JSON.parse(crudo),
    );
    assert.deepEqual(r, { procesado: true, motivo: 'conversación resuelta reabierta por el cliente (desasignar)' });
    assert.deepEqual(recibidas, [{ tipo: 'reabierta', conversacionId: '501', persona: '12', iaApagada: false }]);
    assert.deepEqual(encoladas, []);
  });
});
