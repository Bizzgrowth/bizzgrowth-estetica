/**
 * el candado de bandejas del agente (`AGENTE_BANDEJAS`, `src/turnos/bandejas-agente.ts`).
 *
 * Ni por error el agente responde en una bandeja que no es suya (las de los números por QR, aunque alguien les
 * pegue el bot a mano): el webhook no encola nada (ni turno, ni respuesta humana, ni rechazo, ni la vuelta al bot), deja
 * una línea de registro sin datos de la persona y la cuenta; «La IA continúa» no toca la conversación. Sin la variable,
 * todas, como antes.
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { beforeEach, describe, it } from 'node:test';
import { ControladorWebhook } from '../src/http/controladores';
import type { Colas } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import {
  bandejaDelEvento,
  bandejaPermitida,
  bandejasDelAgente,
  estadoBandejas,
  reiniciarDescartes,
  VARIABLE_BANDEJAS_AGENTE,
} from '../src/turnos/bandejas-agente';
import type { CasosTurno } from '../src/turnos/casos-turno';
import { IaContinua, MENSAJE_BANDEJA_SIN_IA } from '../src/turnos/ia-continua';
import type { PuertoChatwoot } from '../src/turnos/puertos';
import type { Rafaga } from '../src/turnos/rafaga';

const SECRETO = 'secreto-del-bot';

describe('AGENTE_BANDEJAS', () => {
  it('sin definir o vacía: todas (null); una lista de ids: esas; otra cosa no arranca', () => {
    assert.equal(bandejasDelAgente({}), null);
    assert.equal(bandejasDelAgente({ [VARIABLE_BANDEJAS_AGENTE]: '  ' }), null);
    assert.deepEqual([...bandejasDelAgente({ [VARIABLE_BANDEJAS_AGENTE]: ' 4, 5,6 ' })!], [4, 5, 6]);
    for (const malo of ['4,qr', '4,,6', '0', '4;6', '-4']) {
      assert.throws(() => bandejasDelAgente({ [VARIABLE_BANDEJAS_AGENTE]: malo }), /AGENTE_BANDEJAS/, malo);
    }
  });

  it('la bandeja del evento: inbox.id (mensaje), inbox_id (conversación) o conversation.inbox_id', () => {
    assert.equal(bandejaDelEvento({ event: 'message_created', inbox: { id: 7, name: 'WhatsApp QR · Prueba' }, conversation: { id: 1, inbox_id: 7 } }), 7);
    assert.equal(bandejaDelEvento({ event: 'conversation_status_changed', id: 9, inbox_id: '6' }), 6);
    assert.equal(bandejaDelEvento({ event: 'message_updated', conversation: { id: 9, inbox_id: 4 } }), 4);
    assert.equal(bandejaDelEvento({ event: 'message_created' }), null);
    assert.equal(bandejaDelEvento(null), null);
  });

  it('con lista, una bandeja que no está o que no se sabe no pasa; sin lista, todo pasa', () => {
    const lista = new Set([4, 5, 6]);
    assert.equal(bandejaPermitida(lista, 4), true);
    assert.equal(bandejaPermitida(lista, 7), false);
    assert.equal(bandejaPermitida(lista, null), false);
    assert.equal(bandejaPermitida(null, 7), true);
    assert.equal(bandejaPermitida(undefined, null), true);
  });
});

describe('el webhook con el candado', () => {
  beforeEach(() => reiniciarDescartes());

  function montar(bandejas: ReadonlySet<number> | null) {
    const encolados: string[] = [];
    const apuntados: string[] = [];
    const devueltas: string[] = [];
    const avisos: string[] = [];
    const configuracion = { chatwoot: { secretoBot: SECRETO, usuariosTecnicos: [] }, bandejas, queSigaLaIa: true } as unknown as Configuracion;
    const colas = { encolar: async (tipo: string) => void encolados.push(tipo) } as unknown as Colas;
    const rafaga = { anotar: async (_c: string, id: string) => void apuntados.push(id) } as unknown as Rafaga;
    const turnos = { devolverAlBot: async (id: string) => void devueltas.push(id) } as unknown as CasosTurno;
    const controlador = new ControladorWebhook(configuracion, colas, turnos, rafaga);
    (controlador as unknown as { log: { warn: (m: string) => void } }).log = { warn: (m: string) => void avisos.push(m) };
    const recibir = (cuerpo: Record<string, unknown>, firma?: string) => {
      const crudo = JSON.stringify(cuerpo);
      const ts = String(Math.floor(Date.now() / 1000));
      const buena = createHmac('sha256', SECRETO).update(`${ts}.${crudo}`).digest('hex');
      return controlador.recibir({ rawBody: Buffer.from(crudo), headers: { 'x-chatwoot-signature': `sha256=${firma ?? buena}`, 'x-chatwoot-timestamp': ts } }, JSON.parse(crudo));
    };
    return { recibir, encolados, apuntados, devueltas, avisos };
  }

  const entrante = (bandeja: number) => ({
    event: 'message_created',
    id: 8100 + bandeja,
    content: 'Hola, me llamo Ana y mi número es 3001234567',
    message_type: 'incoming',
    private: false,
    created_at: 1_791_800_000,
    inbox: { id: bandeja, name: 'Línea' },
    conversation: { id: 900 + bandeja, status: 'pending', inbox_id: bandeja },
    sender: { id: 77, name: 'Ana', phone_number: '+573001234567', type: 'contact' },
  });

  it('un mensaje de la bandeja 7 (QR) no encola nada ni se apunta en la ráfaga; se registra sin datos y se cuenta', async () => {
    const m = montar(new Set([4, 5, 6]));
    const r = await m.recibir(entrante(7));
    assert.deepEqual(r, { procesado: false, motivo: 'bandeja fuera de AGENTE_BANDEJAS' });
    assert.deepEqual(m.encolados, []);
    assert.deepEqual(m.apuntados, []);
    assert.equal(m.avisos.length, 1);
    assert.match(m.avisos[0]!, /bandeja 7, message_created, conversación 907/);
    // Ni el nombre, ni el teléfono, ni el texto.
    assert.doesNotMatch(m.avisos[0]!, /Ana|3001234567|Hola/);
    assert.deepEqual(estadoBandejas(new Set([4, 5, 6])), { permitidas: [4, 5, 6], descartados: 1, porBandeja: { '7': 1 } });
  });

  it('tampoco la vuelta al bot, la respuesta de una persona ni un rechazo de WhatsApp en la 7', async () => {
    const m = montar(new Set([4, 5, 6]));
    await m.recibir({ event: 'conversation_status_changed', id: 907, status: 'pending', inbox_id: 7 });
    await m.recibir({ event: 'conversation_resolved', id: 907, inbox_id: 7 });
    await m.recibir({ ...entrante(7), id: 8201, message_type: 'outgoing', sender: { id: 3, type: 'user' } });
    await m.recibir({ event: 'message_updated', id: 8202, message_type: 'outgoing', content_attributes: '{"external_error":"131047"}', inbox: { id: 7 }, conversation: { id: 907, status: 'pending' } });
    assert.deepEqual(m.encolados, []);
    assert.deepEqual(m.devueltas, []);
    assert.equal(estadoBandejas(null).descartados, 4);
  });

  it('con la lista puesta, un evento que no dice su bandeja tampoco pasa', async () => {
    const m = montar(new Set([4]));
    const { inbox: _i, conversation: _c, ...sinBandeja } = entrante(4);
    await m.recibir({ ...sinBandeja, conversation: { id: 904, status: 'pending' } });
    assert.deepEqual(m.encolados, []);
    assert.deepEqual(estadoBandejas(new Set([4])).porBandeja, { sin_bandeja: 1 });
  });

  it('las bandejas de la lista siguen igual (la 4 y la 5 encolan su turno)', async () => {
    const m = montar(new Set([4, 5, 6]));
    await m.recibir(entrante(4));
    await m.recibir(entrante(5));
    assert.deepEqual(m.encolados, ['turno', 'turno']);
    assert.equal(estadoBandejas(new Set([4, 5, 6])).descartados, 0);
  });

  it('sin AGENTE_BANDEJAS, todas como antes (también la 7)', async () => {
    const m = montar(null);
    await m.recibir(entrante(7));
    assert.deepEqual(m.encolados, ['turno']);
    assert.equal(estadoBandejas(null).permitidas, 'todas');
  });

  it('un DM de Instagram o Facebook (bandejas 11 y 12) con la IA apagada para las redes no encola nada, aunque el asistente esté pegado', async () => {
    // Producción: AGENTE_BANDEJAS=5,6 (solo WhatsApp). Las bandejas de redes no entran hasta que el equipo las añada.
    const m = montar(new Set([5, 6]));
    for (const [bandeja, canal] of [[11, 'Channel::Instagram'], [12, 'Channel::FacebookPage']] as const) {
      const evento = entrante(bandeja);
      const r = await m.recibir({ ...evento, sender: { id: 78, name: 'Ana', type: 'contact' }, conversation: { ...evento.conversation, channel: canal } });
      assert.deepEqual(r, { procesado: false, motivo: 'bandeja fuera de AGENTE_BANDEJAS' });
    }
    assert.deepEqual(m.encolados, []);
    assert.deepEqual(estadoBandejas(new Set([5, 6])).porBandeja, { '11': 1, '12': 1 });
  });

  it('la firma se comprueba antes que la bandeja: un evento sin firma válida sigue siendo 401', async () => {
    const m = montar(new Set([4]));
    await assert.rejects(() => m.recibir(entrante(7), 'ff'.repeat(32)));
    assert.equal(estadoBandejas(null).descartados, 0);
  });
});

describe('«La IA continúa» en una bandeja que no es del agente', () => {
  beforeEach(() => reiniciarDescartes());

  it('no quita la etiqueta, no la pasa a pendiente, no deja nota ni encola: lo dice', async () => {
    const llamadas: string[] = [];
    const puerto = {
      conversacionCruda: async () => {
        llamadas.push('conversacionCruda');
        return { id: 907, status: 'open', labels: ['ia-apagada'], inbox_id: 7, meta: {}, messages: [] };
      },
      pasarAPendiente: async () => void llamadas.push('pasarAPendiente'),
      quitarEtiqueta: async () => void llamadas.push('quitarEtiqueta'),
      nota: async () => void llamadas.push('nota'),
      leerMensajes: async () => (llamadas.push('leerMensajes'), []),
    } as unknown as PuertoChatwoot;
    const encolados: string[] = [];
    const devueltas: string[] = [];
    const ia = new IaContinua(
      puerto,
      { query: async () => ({ rows: [] }) } as never,
      { encolar: async (t: string) => void encolados.push(t) } as never,
      { devolverAlBot: async (id: string) => void devueltas.push(id) } as never,
      { bandejas: new Set([4, 5, 6]) },
    );
    (ia as unknown as { log: { warn: (m: string) => void; log: (m: string) => void } }).log = { warn: () => undefined, log: () => undefined };
    await assert.rejects(() => ia.continuar('907', { chatwootUsuarioId: 3, nombre: 'Asesora' }), new RegExp(MENSAJE_BANDEJA_SIN_IA));
    assert.deepEqual(llamadas, ['conversacionCruda']);
    assert.deepEqual(encolados, []);
    assert.deepEqual(devueltas, []);
    assert.deepEqual(estadoBandejas(null).porBandeja, { '7': 1 });
  });
});
