import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ChatwootBot } from '../src/integraciones/chatwoot';
import { MemoriaHistorial } from '../src/llm/historial';
import type { Configuracion } from '../src/nucleo/configuracion';
import { leerMensajesChatwoot, planDelHistorial, textoDelMensaje, type MensajeHistorial } from '../src/turnos/historial-chatwoot';
import { motivoParaNoEnviar } from '../src/turnos/relectura';
import { redisEnMemoria } from './apoyo';

/**
 * H2: qué entra del historial de Chatwoot (función pura) y cómo se
 * lee (`GET /conversations/:id/messages`, Chatwoot v4.17.1:
 * app/views/api/v1/models/_message.json.jbuilder y app/finders/message_finder.rb).
 * Datos ficticios.
 */

const AHORA = Date.UTC(2026, 9, 12, 15, 0, 0);
const S = 1_000;
const m = (id: number, tipo: number, texto: string, cambios: Partial<MensajeHistorial> = {}): MensajeHistorial => ({
  id, tipo, privado: false, texto, creadoEnMs: AHORA - (1_000 - id) * S, remitenteTipo: tipo === 0 ? 'contact' : 'user', remitenteId: tipo === 0 ? '7' : '3', estado: 'sent', adjuntos: [], ...cambios,
});

describe('planDelHistorial (pura)', () => {
  const opciones = { actualId: 900, ultimoConocido: null, ahoraMs: AHORA };

  it('importa lo visible hasta la última salida, en orden; lo de después queda pendiente', () => {
    const plan = planDelHistorial([m(805, 0, 'y el precio?'), m(801, 0, 'hola'), m(802, 1, 'Hola, ¿qué zona?'), m(803, 0, 'frente'), m(804, 1, 'Te cuento')], opciones);
    assert.deepEqual(plan.importar.map((x) => [x.id, x.autor]), [[801, 'cliente'], [802, 'asesora'], [803, 'cliente'], [804, 'asesora']]);
    assert.deepEqual(plan.pendientes.map((x) => x.id), [805]);
    assert.equal(plan.asesoraEscribio, true);
  });

  it('nunca como mensaje: notas privadas, actividad, plantillas del widget ni salientes que WhatsApp rechazó', () => {
    const plan = planDelHistorial(
      [m(801, 1, 'nota', { privado: true }), m(802, 2, 'se asignó'), m(803, 3, 'encuesta'), m(804, 1, 'no salió', { estado: 'failed' }), m(805, 1, 'sí salió')],
      opciones,
    );
    // la nota privada de una persona del equipo entra, pero como «equipo» (un aviso del sistema para el
    // modelo, nunca un mensaje que ella leyó); la del bot o de un usuario técnico, no (`notas-equipo.test.ts`).
    assert.deepEqual(plan.importar.map((x) => [x.id, x.autor]), [[801, 'equipo'], [805, 'asesora']]);
    assert.deepEqual(planDelHistorial([m(801, 1, 'nota', { privado: true, remitenteTipo: 'agent_bot', remitenteId: '1' }), m(805, 1, 'sí salió')], opciones).importar.map((x) => x.id), [805]);
  });

  it('solo lo posterior al último id conocido, y nada del mensaje actual en adelante', () => {
    const plan = planDelHistorial([m(801, 0, 'a'), m(802, 1, 'b'), m(803, 0, 'c'), m(804, 1, 'd'), m(900, 0, 'actual'), m(901, 1, 'después')], { ...opciones, ultimoConocido: 802 });
    assert.deepEqual(plan.importar.map((x) => x.id), [803, 804]);
    assert.deepEqual(plan.pendientes, []);
  });

  it('ventana de 7 días y tope', () => {
    const viejo = m(801, 1, 'hace 8 días', { creadoEnMs: AHORA - 8 * 24 * 3_600_000 });
    assert.deepEqual(planDelHistorial([viejo, m(802, 1, 'hoy')], opciones).importar.map((x) => x.id), [802]);
    const muchos = Array.from({ length: 60 }, (_, i) => m(801 + i, 1, `n${i}`));
    const plan = planDelHistorial(muchos, opciones);
    assert.equal(plan.importar.length, 50);
    assert.equal(plan.importar.at(-1)?.id, 860, 'los más recientes');
  });

  it('autores: el bot es «agente», un usuario técnico es «automático» y no cuenta como asesora; un eco sin remitente es de una persona', () => {
    const plan = planDelHistorial(
      [m(801, 1, 'del bot', { remitenteTipo: 'agent_bot', remitenteId: '1' }), m(802, 1, 'recordatorio', { remitenteId: '40' }), m(803, 1, 'desde la app', { remitenteTipo: null, remitenteId: null })],
      { ...opciones, tecnicos: ['40'] },
    );
    assert.deepEqual(plan.importar.map((x) => x.autor), ['agente', 'automatico', 'asesora']);
    const soloTecnico = planDelHistorial([m(802, 1, 'recordatorio', { remitenteId: '40' })], { ...opciones, tecnicos: ['40'] });
    assert.equal(soloTecnico.asesoraEscribio, false);
  });

  it('los adjuntos se cuentan, no se abren; un mensaje sin texto ni adjunto no entra', () => {
    assert.equal(textoDelMensaje({ texto: '', adjuntos: ['image', 'image'], tipo: 0 }), '[envió una foto]');
    assert.equal(textoDelMensaje({ texto: 'mira', adjuntos: ['audio'], tipo: 1 }), 'mira [se le envió un audio]');
    assert.deepEqual(planDelHistorial([m(801, 1, '  ')], opciones).importar, []);
  });

  it('un id repetido (páginas que se solapan) entra una vez', () => {
    assert.equal(planDelHistorial([m(801, 1, 'a'), m(801, 1, 'a')], opciones).importar.length, 1);
  });
});

describe('leerMensajesChatwoot (formato de messages#index)', () => {
  it('lee el payload: tipo numérico, estado en texto, segundos, remitente y adjuntos', () => {
    const lista = leerMensajesChatwoot({
      meta: { labels: [] },
      payload: [
        { id: 10, content: 'hola', message_type: 0, status: 'sent', private: false, created_at: 1_791_800_000, sender: { id: 7, type: 'contact' } },
        { id: 11, content: null, message_type: 1, status: 'failed', private: false, created_at: 1_791_800_010, sender: { id: 3, type: 'user' }, attachments: [{ file_type: 'image' }] },
        { content: 'sin id', created_at: 1 },
      ],
    });
    assert.deepEqual(lista[1], { id: 11, tipo: 1, privado: false, texto: '', creadoEnMs: 1_791_800_010_000, remitenteTipo: 'user', remitenteId: '3', estado: 'failed', adjuntos: ['image'] });
    assert.equal(lista.length, 2);
    assert.deepEqual(leerMensajesChatwoot({}), []);
  });
});

describe('lectura con el usuario técnico (ChatwootBot.leerMensajes)', () => {
  const config = (tokenLectura: string | null) =>
    ({ chatwoot: { url: 'http://chatwoot:3000', cuentaId: '1', tokenBot: 'token-del-bot', tokenLectura, usuariosTecnicos: [] } }) as unknown as Configuracion;

  async function conFetch<T>(responder: (url: string, cabeceras: Record<string, string>) => unknown, f: () => Promise<T>): Promise<{ r: T; pedidos: { url: string; token: string }[] }> {
    const original = globalThis.fetch;
    const pedidos: { url: string; token: string }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const cabeceras = (init?.headers ?? {}) as Record<string, string>;
      pedidos.push({ url: String(url), token: cabeceras['api_access_token'] ?? '' });
      return new Response(JSON.stringify(responder(String(url), cabeceras)), { status: 200 });
    }) as typeof fetch;
    try {
      return { r: await f(), pedidos };
    } finally {
      globalThis.fetch = original;
    }
  }
  const pagina = (desde: number, hasta: number, creado = 1_791_800_000) => ({
    payload: Array.from({ length: hasta - desde + 1 }, (_, i) => ({ id: desde + i, content: `m${desde + i}`, message_type: 0, created_at: creado, sender: { type: 'contact' } })),
  });

  it('sin token de lectura no pide nada y devuelve null', async () => {
    const { r, pedidos } = await conFetch(() => ({}), () => new ChatwootBot(config(null)).leerMensajes('12', { ultimoConocido: null, desdeMs: 0, tope: 50, plazoMs: 1_000 }));
    assert.equal(r, null);
    assert.equal(pedidos.length, 0);
  });

  it('con el token de LECTURA (nunca el del bot), de lo más nuevo hacia atrás hasta llegar a lo conocido', async () => {
    const { r, pedidos } = await conFetch(
      (url) => (url.includes('before=81') ? pagina(61, 80) : pagina(81, 100)),
      () => new ChatwootBot(config('token-lectura')).leerMensajes('12', { ultimoConocido: 70, desdeMs: 0, tope: 50, plazoMs: 1_000 }),
    );
    assert.deepEqual(pedidos.map((p) => p.url.replace('http://chatwoot:3000/api/v1/accounts/1', '')), ['/conversations/12/messages', '/conversations/12/messages?before=81']);
    assert.ok(pedidos.every((p) => p.token === 'token-lectura'));
    assert.equal(r?.length, 40);
  });

  // Arreglo «teams»: Chatwoot v4.17.1 responde 500 a conversations#show con el token del bot si la
  // conversación tiene equipo (`_team.json.jbuilder:8`, `Current.user.teams` sobre un AgentBot; PR #15612, v4.18.0).
  it('arreglo «teams»: la relectura (conversations#show) va con el token de LECTURA; sin él, con el del bot', async () => {
    const show = { id: 12, status: 'pending', meta: {}, messages: [] };
    const con = await conFetch(() => show, () => new ChatwootBot(config('token-lectura')).conversacion('12'));
    assert.deepEqual(con.pedidos, [{ url: 'http://chatwoot:3000/api/v1/accounts/1/conversations/12', token: 'token-lectura' }]);
    const sin = await conFetch(() => show, () => new ChatwootBot(config(null)).conversacion('12'));
    assert.deepEqual(sin.pedidos.map((p) => p.token), ['token-del-bot']);
  });

  it('arreglo «teams» (regresión): con equipo, show con el bot da 500; con lectura la relectura ve que una persona respondió', async () => {
    const original = globalThis.fetch;
    const conEquipo = {
      id: 12,
      status: 'pending',
      meta: { assignee: { id: 3 }, assignee_type: 'User', team: { id: 1, name: 'contact center' } },
      messages: [{ id: 610, message_type: 1, private: false, sender: { id: 4, type: 'user' } }],
      last_non_activity_message: { id: 610, message_type: 1, private: false, sender: { id: 4, type: 'user' } },
    };
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const token = ((init?.headers ?? {}) as Record<string, string>)['api_access_token'];
      // Lo que hace v4.17.1: el bot no tiene `teams` y la vista revienta.
      if (token === 'token-del-bot') return new Response(JSON.stringify({ error: "undefined method `teams' for an instance of AgentBot" }), { status: 500 });
      return new Response(JSON.stringify(conEquipo), { status: 200 });
    }) as typeof fetch;
    try {
      await assert.rejects(new ChatwootBot(config(null)).conversacion('12'), 'con el token del bot falla (lo de antes del arreglo)');
      const estado = await new ChatwootBot(config('token-lectura')).conversacion('12');
      assert.equal(motivoParaNoEnviar(estado, '600', [], '3'), 'persona_respondio');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('para en el tope y al pasar la ventana', async () => {
    const tope = await conFetch((url) => {
      const antes = Number(/before=(\d+)/.exec(url)?.[1] ?? 1_001);
      return pagina(antes - 20, antes - 1);
    }, () => new ChatwootBot(config('t')).leerMensajes('12', { ultimoConocido: null, desdeMs: 0, tope: 50, plazoMs: 1_000 }));
    assert.equal(tope.pedidos.length, 3);
    const viejo = await conFetch(() => pagina(81, 100, 1_000), () => new ChatwootBot(config('t')).leerMensajes('12', { ultimoConocido: null, desdeMs: 5_000_000, tope: 50, plazoMs: 1_000 }));
    assert.equal(viejo.pedidos.length, 1);
  });
});

describe('historial del modelo: hasta dónde llega lo conocido (H2)', () => {
  it('ultimoConocido es el id más alto anotado (la respuesta del turno o lo importado); null si vacío o si Redis falla', async () => {
    const redis = redisEnMemoria();
    const h = new MemoriaHistorial(redis, { warn: () => undefined });
    assert.equal(await h.ultimoConocido('12'), null);
    await h.anotar('12', '501', [{ rol: 'user', texto: 'a' }], 1, 9001);
    await h.anotar('12', 'cw:486', [{ rol: 'assistant', texto: 'b' }], 0, 486);
    assert.equal(await h.ultimoConocido('12'), 9001);
    const roto = new MemoriaHistorial({ ...redis, hgetall: async () => Promise.reject(new Error('caído')) }, { warn: () => undefined });
    assert.equal(await roto.ultimoConocido('12'), null);
  });

  it('una entrada de antes de H2 (sin ultimoId) no cuenta como conocida; la importación la sustituye (sin duplicar la respuesta de entonces)', async () => {
    const redis = redisEnMemoria();
    const h = new MemoriaHistorial(redis, { warn: () => undefined });
    await h.anotar('12', '777', [{ rol: 'user', texto: 'a' }, { rol: 'assistant', texto: 'respuesta de entonces' }]);
    assert.equal(await h.ultimoConocido('12'), null);
    await h.importar('12', 'cw:778', [{ rol: 'user', texto: 'a' }, { rol: 'assistant', texto: 'respuesta de entonces' }], 1, 778);
    assert.deepEqual([...(redis.datos.get('agente:historial:12')?.keys() ?? [])], ['cw:778']);
    assert.equal((await h.leer('12')).filter((e) => e.texto === 'respuesta de entonces').length, 1);
    assert.equal(await h.ultimoConocido('12'), 778);
  });
});
