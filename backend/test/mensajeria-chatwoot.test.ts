import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import {
  elegirPlantilla,
  MensajeriaChatwoot,
  parametrosDePlantilla,
  variablesDelTexto,
  type ParametrosPlantilla,
  type PlantillaWhatsapp,
} from '../src/integraciones/chatwoot';
import type { Configuracion } from '../src/nucleo/configuracion';
import { analizarEnvio } from '../../meta-simulador/src/meta/envio';
import { PLANTILLAS } from '../../meta-simulador/src/meta/plantillas';
import { chatwootConstruye } from '../../meta-simulador/test/oraculo-chatwoot';

/**
 * Avisos a clientes por Chatwoot.
 *
 * Nace de un fallo medido: los recordatorios pasaban el
 * teléfono y el conector lo usaba como id de conversación. Aquí se fija el
 * camino completo contra una API de Chatwoot falsa: buscar o crear el
 * contacto, reutilizar o abrir la conversación, dejarla en manos de Recepción
 * y no pisar las etiquetas que ya tenga.
 *
 * Plan de Chatwoot, tanda 1: H4 (todo con el token del usuario
 * técnico de envío, nunca con el del administrador), H7 (etiquetas en cola,
 * relectura y un reintento) y C16a (plantillas reales: aprobada, su idioma, su
 * categoría y `processed_params`).
 */

Logger.overrideLogger(false);

const TOKEN_ADMIN = 'token-del-administrador';
const TOKEN_ENVIO = 'token-del-usuario-tecnico';
const CONFIG = {
  chatwoot: { url: 'http://chatwoot:3000', token: TOKEN_ADMIN, tokenEnvio: TOKEN_ENVIO, cuentaId: '1', inboxId: '1', equipoRecepcionId: '7' },
} as unknown as Configuracion;
const SIN_ENVIO = { chatwoot: { ...(CONFIG.chatwoot as object), tokenEnvio: null } } as unknown as Configuracion;

type Llamada = { metodo: string; ruta: string; cuerpo: unknown; token: string };
let llamadas: Llamada[] = [];
let respuestas: Record<string, unknown> = {};
/** Etiquetas por conversación: POST /labels REEMPLAZA el conjunto, como Chatwoot. */
let etiquetas = new Map<string, string[]>();
/** Si está, se ejecuta después de cada POST de etiquetas (otro escritor que pisa). */
let trasEscribirEtiquetas: ((conversacion: string) => void) | null = null;
let fallarLecturaEtiquetas = false;
const original = globalThis.fetch;
const anteriorEnv = process.env.CHATWOOT_TOKEN_ENVIO;

beforeEach(() => {
  llamadas = [];
  respuestas = {};
  etiquetas = new Map();
  trasEscribirEtiquetas = null;
  fallarLecturaEtiquetas = false;
  delete process.env.CHATWOOT_TOKEN_ENVIO;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const ruta = String(url).replace('http://chatwoot:3000/api/v1/accounts/1', '');
    const metodo = init?.method ?? 'GET';
    const cuerpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    const token = ((init?.headers ?? {}) as Record<string, string>)['api_access_token'] ?? '';
    llamadas.push({ metodo, ruta, cuerpo, token });
    const etiquetasDe = /^\/conversations\/(\d+)\/labels$/.exec(ruta.split('?')[0] ?? '');
    if (etiquetasDe) {
      const conv = etiquetasDe[1] ?? '';
      if (metodo === 'GET') {
        if (fallarLecturaEtiquetas) return new Response('{}', { status: 502 });
        return new Response(JSON.stringify({ payload: etiquetas.get(conv) ?? [] }), { status: 200 });
      }
      etiquetas.set(conv, (cuerpo as { labels: string[] }).labels);
      trasEscribirEtiquetas?.(conv);
      return new Response(JSON.stringify({ payload: etiquetas.get(conv) }), { status: 200 });
    }
    const clave = `${metodo} ${ruta.split('?')[0]}`;
    return new Response(JSON.stringify(respuestas[clave] ?? {}), { status: 200 });
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = original;
  if (anteriorEnv === undefined) delete process.env.CHATWOOT_TOKEN_ENVIO;
  else process.env.CHATWOOT_TOKEN_ENVIO = anteriorEnv;
});

const AVISO = {
  destinatario: '+573001112233',
  nombre: 'Laura',
  texto: 'Te recordamos tu cita',
  equipo: 'recepcion' as const,
  etiqueta: 'recordatorio-cita',
  referencia: 'cita:1:confirmacion',
};

const CONVERSACION_41 = {
  'GET /contacts/search': { payload: [{ id: 5, phone_number: '+5730011122330' }, { id: 9, phone_number: '+573001112233' }] },
  'GET /contacts/9/conversations': {
    payload: [
      { id: 40, inbox_id: 1, status: 'resolved', last_activity_at: 50 },
      { id: 41, inbox_id: 1, status: 'pending', last_activity_at: 10 },
      { id: 42, inbox_id: 2, status: 'open', last_activity_at: 99 },
    ],
  },
  'POST /conversations/41/messages': { id: 777 },
};

describe('avisos por Chatwoot', () => {
  it('reutiliza la conversación activa, la pasa a Recepción y suma la etiqueta (con relectura, H7)', async () => {
    respuestas = { ...CONVERSACION_41 };
    etiquetas.set('41', ['precio']);
    const enviado = await new MensajeriaChatwoot(CONFIG).enviar(AVISO);
    // también devuelve la conversación (evidencia por envío de campaña).
    assert.deepEqual(enviado, { idExterno: '777', estado: 'enviado', conversacionId: '41' });
    const pasos = llamadas.map(l => `${l.metodo} ${l.ruta.split('?')[0]}`);
    assert.deepEqual(pasos, [
      'GET /contacts/search',
      'GET /contacts/9/conversations',
      'POST /conversations/41/assignments',
      'POST /conversations/41/toggle_status',
      'POST /conversations/41/assignments',
      'GET /conversations/41/labels',
      'POST /conversations/41/labels',
      'GET /conversations/41/labels',
      'POST /conversations/41/messages',
    ]);
    assert.deepEqual(llamadas[2]?.cuerpo, { team_id: 7 });
    assert.deepEqual(llamadas[3]?.cuerpo, { status: 'open' }, 'en pending lo contestaría el bot');
    assert.deepEqual(llamadas[4]?.cuerpo, { assignee_id: null }, 'H4: abrirla como usuario técnico se la asigna a él; se desasigna');
    assert.deepEqual(llamadas[6]?.cuerpo, { labels: ['precio', 'recordatorio-cita'] }, 'no pisa etiquetas');
    assert.equal((llamadas[8]?.cuerpo as { private: boolean }).private, false);
  });

  it('H4: si la tenía una asesora, al abrirla se le devuelve; si ya estaba abierta, no se toca su estado ni su asignación', async () => {
    const conAsesora = (status: string) => ({
      ...CONVERSACION_41,
      'GET /contacts/9/conversations': { payload: [{ id: 41, inbox_id: 1, status, last_activity_at: 10, meta: { assignee: { id: 3 }, assignee_type: 'User' } }] },
    });
    respuestas = conAsesora('pending');
    await new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, equipo: undefined });
    assert.deepEqual(llamadas.filter(l => l.ruta.endsWith('/assignments')).map(l => l.cuerpo), [{ assignee_id: 3 }]);
    llamadas = [];
    respuestas = conAsesora('open');
    await new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, equipo: undefined });
    assert.ok(!llamadas.some(l => l.ruta.endsWith('/toggle_status') || l.ruta.endsWith('/assignments')), 'abierta: ni toggle ni asignación');
  });

  /**
   * Respuesta de POST /conversations (create.json.jbuilder → _conversation): en una bandeja con el
   * bot activo, Chatwoot ignora el `status` pedido y la crea en «pending» con el agent bot asignado
   * (conversation.rb:138 y :318-325; medido en vps2: conversaciones 127 y 130).
   */
  const CREACION = (creada: Record<string, unknown>) => ({
    'GET /contacts/search': { payload: [] },
    'POST /contacts': { payload: { contact: { id: 12 } } },
    'GET /contacts/12/conversations': { payload: [] },
    'POST /contacts/12/contact_inboxes': { source_id: 'abc' },
    'POST /conversations': { id: 55, ...creada },
    'POST /conversations/55/messages': { id: 900 },
  });

  it('bandeja con bot: Chatwoot la crea en pending con el bot asignado → se abre y se desasigna (la respuesta es para Recepción)', async () => {
    respuestas = CREACION({ status: 'pending', meta: { assignee: { id: 3, name: 'Agente IA' }, assignee_type: 'AgentBot' } });
    const enviado = await new MensajeriaChatwoot(CONFIG).enviar(AVISO);
    assert.equal(enviado.idExterno, '900');
    const creacion = llamadas.find(l => l.metodo === 'POST' && l.ruta === '/conversations');
    assert.deepEqual(creacion?.cuerpo, { source_id: 'abc', inbox_id: 1, contact_id: 12, status: 'open' });
    assert.deepEqual(llamadas.find(l => l.ruta === '/contacts')?.cuerpo, { name: 'Laura', phone_number: '+573001112233' });
    const pasos = llamadas.filter(l => /^\/conversations\/55\/(toggle_status|assignments)$/.test(l.ruta)).map(l => [l.ruta.split('/').pop(), l.cuerpo]);
    assert.deepEqual(pasos, [
      ['assignments', { team_id: 7 }],
      ['toggle_status', { status: 'open' }],
      ['assignments', { assignee_id: null }],
    ], 'abierta y sin asignar: ni el bot ni el usuario técnico');
  });

  it('bandeja sin bot: Chatwoot la crea abierta y sin asignar → no se toca su estado ni su asignación', async () => {
    respuestas = CREACION({ status: 'open', meta: {} });
    await new MensajeriaChatwoot(CONFIG).enviar(AVISO);
    assert.ok(!llamadas.some(l => l.ruta.endsWith('/toggle_status')));
    assert.deepEqual(llamadas.filter(l => l.ruta.endsWith('/assignments')).map(l => l.cuerpo), [{ team_id: 7 }]);
  });

  it('si la respuesta de la creación no trae el estado, se abre igual (no se da por abierta)', async () => {
    respuestas = CREACION({});
    await new MensajeriaChatwoot(CONFIG).enviar(AVISO);
    assert.ok(llamadas.some(l => l.ruta === '/conversations/55/toggle_status'));
  });

  /**
   * Decisiones del equipo: a una campaña le contesta la IA («La IA») y la
   * confirmación al agendar sigue con la IA («Sigue con la IA»). En v4.17.1-ce escribir como usuario
   * en una conversación `pending` no la abre ni le quita el bot (`message.rb:413-423`); lo que la saca
   * del bot es `toggle_status` a `open` (`conversations_controller.rb:92`, `handle_human_open`).
   */
  it('`conversacion: como_esta` en una conversación pending con el bot: ni toggle_status ni asignaciones; etiqueta y mensaje, y nada más', async () => {
    respuestas = {
      ...CONVERSACION_41,
      'GET /contacts/9/conversations': { payload: [{ id: 41, inbox_id: 1, status: 'pending', last_activity_at: 10, meta: { assignee: { id: 3 }, assignee_type: 'AgentBot' } }] },
    };
    const enviado = await new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, equipo: undefined, conversacion: 'como_esta', etiqueta: 'campana' });
    assert.deepEqual(enviado, { idExterno: '777', estado: 'enviado', conversacionId: '41' });
    assert.deepEqual(llamadas.map(l => `${l.metodo} ${l.ruta.split('?')[0]}`), [
      'GET /contacts/search',
      'GET /contacts/9/conversations',
      'GET /conversations/41/labels',
      'POST /conversations/41/labels',
      'GET /conversations/41/labels',
      'POST /conversations/41/messages',
    ]);
  });

  it('`conversacion: como_esta` sin conversación: la pide sin estado (Chatwoot la crea en pending con el bot) y no la abre ni la asigna', async () => {
    respuestas = CREACION({ status: 'pending', meta: { assignee: { id: 3, name: 'Agente IA' }, assignee_type: 'AgentBot' } });
    await new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, equipo: undefined, conversacion: 'como_esta' });
    assert.deepEqual(llamadas.find(l => l.metodo === 'POST' && l.ruta === '/conversations')?.cuerpo, { source_id: 'abc', inbox_id: 1, contact_id: 12 });
    assert.ok(!llamadas.some(l => /\/(toggle_status|assignments)$/.test(l.ruta)), 'sigue en pending con el bot');
    assert.ok(llamadas.some(l => l.ruta === '/conversations/55/messages'));
  });

  it('`conversacion: como_esta` con `equipo`: no se combina; no se llama a Chatwoot', async () => {
    await assert.rejects(new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, conversacion: 'como_esta' }), /no puede pasar la conversación a un equipo/);
    assert.equal(llamadas.length, 0);
  });

  it('rechaza un destinatario que no es teléfono, como el id de conversación de antes', async () => {
    await assert.rejects(new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, destinatario: '41' }), /E\.164/);
    assert.equal(llamadas.length, 0);
  });
});

describe('H4 · el CRM escribe con el usuario técnico de envío, nunca con el administrador', () => {
  it('todas las llamadas de un envío llevan el token de envío', async () => {
    respuestas = { ...CONVERSACION_41 };
    await new MensajeriaChatwoot(CONFIG).enviar(AVISO);
    assert.ok(llamadas.length > 0);
    assert.deepEqual([...new Set(llamadas.map(l => l.token))], [TOKEN_ENVIO]);
  });

  it('sin CHATWOOT_TOKEN_ENVIO no envía nada (error claro) y no se declara disponible', async () => {
    await assert.rejects(new MensajeriaChatwoot(SIN_ENVIO).enviar(AVISO), /Falta el usuario con el que el CRM escribe en Chatwoot/);
    assert.equal(llamadas.length, 0, 'ni con el token del administrador');
    assert.equal(await new MensajeriaChatwoot(SIN_ENVIO).disponible(), false);
  });

  it('lo lee del entorno (CHATWOOT_TOKEN_ENVIO en /opt/crm-negocio/.env)', async () => {
    process.env.CHATWOOT_TOKEN_ENVIO = ' token-del-entorno ';
    respuestas = { ...CONVERSACION_41 };
    await new MensajeriaChatwoot(SIN_ENVIO).enviar(AVISO);
    assert.deepEqual([...new Set(llamadas.map(l => l.token))], ['token-del-entorno']);
  });
});

describe('H7 · etiquetas sin pisarse (la API reemplaza el conjunto)', () => {
  it('si otro escritor (el agente) la pisa justo después, la relectura lo ve y reintenta una vez', async () => {
    respuestas = { ...CONVERSACION_41 };
    let pisar = 1;
    trasEscribirEtiquetas = conv => {
      if (pisar-- > 0) etiquetas.set(conv, ['riesgo-vital']);
    };
    await new MensajeriaChatwoot(CONFIG).enviar(AVISO);
    assert.deepEqual(etiquetas.get('41'), ['riesgo-vital', 'recordatorio-cita'], 'ni la del agente ni la del CRM se pierden');
  });

  it('si sigue faltando tras el reintento: un solo reintento, y el aviso al cliente sale igual', async () => {
    respuestas = { ...CONVERSACION_41 };
    trasEscribirEtiquetas = conv => etiquetas.set(conv, []);
    assert.equal((await new MensajeriaChatwoot(CONFIG).enviar(AVISO)).idExterno, '777');
    assert.equal(llamadas.filter(l => l.metodo === 'POST' && l.ruta.endsWith('/labels')).length, 2);
    assert.ok(llamadas.some(l => l.ruta.endsWith('/messages')));
  });

  it('si la lectura falla, no escribe (no borra lo que puso el agente) y el aviso sale igual', async () => {
    respuestas = { ...CONVERSACION_41 };
    etiquetas.set('41', ['riesgo-vital']);
    fallarLecturaEtiquetas = true;
    assert.equal((await new MensajeriaChatwoot(CONFIG).enviar(AVISO)).idExterno, '777');
    assert.ok(!llamadas.some(l => l.metodo === 'POST' && l.ruta.endsWith('/labels')));
    assert.deepEqual(etiquetas.get('41'), ['riesgo-vital']);
  });

  it('dos envíos a la misma conversación a la vez: en cola, ninguna etiqueta se pierde', async () => {
    respuestas = { ...CONVERSACION_41 };
    const m = new MensajeriaChatwoot(CONFIG);
    await Promise.all([m.enviar(AVISO), m.enviar({ ...AVISO, etiqueta: 'campana' })]);
    assert.deepEqual([...(etiquetas.get('41') ?? [])].sort(), ['campana', 'recordatorio-cita']);
    assert.equal(llamadas.filter(l => l.metodo === 'POST' && l.ruta.endsWith('/labels')).length, 2, 'una escritura por envío: sin cola se cruzan y hace falta reintentar');
  });
});

// ---------------------------------------------------------------------------
// C16a · plantillas desde el CRM
// ---------------------------------------------------------------------------

/**
 * Oráculo de Chatwoot v4.17.1 (Whatsapp::TemplateProcessorService, leído en
 * app/services/whatsapp/template_processor_service.rb y
 * template_parameter_converter_service.rb): qué `components` manda a Meta para
 * un `template_params`. Si no encuentra la plantilla (nombre + idioma sin
 * mayúsculas + approved), manda la plantilla SIN parámetros (30-33).
 */
function chatwootProcesa(plantillas: readonly PlantillaWhatsapp[], tp: Record<string, unknown>): { nombre: string; idioma: string; componentes: Record<string, unknown>[] | null } {
  const nombre = String(tp['name']);
  const idioma = String(tp['language']);
  const t = plantillas.find(p => p.name === nombre && p.language?.toLowerCase() === idioma.toLowerCase() && p.status?.toLowerCase() === 'approved');
  if (!t) return { nombre, idioma, componentes: null };
  let pp = tp['processed_params'] as Record<string, unknown> | undefined;
  const mejorado = pp && typeof pp === 'object' && !Array.isArray(pp) && Object.keys(pp).some(k => ['body', 'header', 'footer', 'buttons'].includes(k));
  if (!mejorado) pp = pp && typeof pp === 'object' && Object.keys(pp).length ? { body: pp } : {};
  const nombrada = t.parameter_format === 'NAMED';
  const param = (k: string, v: string) => (nombrada ? { type: 'text', parameter_name: k, text: v } : { type: 'text', text: v });
  const componentes: Record<string, unknown>[] = [];
  const header = (pp as Record<string, Record<string, string>>)['header'];
  if (header && Object.keys(header).length) {
    const ps = Object.entries(header).filter(([, v]) => v).map(([k, v]) => param(k, v));
    if (ps.length) componentes.push({ type: 'header', parameters: ps });
  }
  const body = (pp as Record<string, Record<string, string>>)['body'];
  if (body && Object.keys(body).length) {
    let pares = Object.entries(body);
    if (!nombrada) pares = pares.sort(([a], [b]) => Number(a) - Number(b));
    const ps = pares.filter(([, v]) => v).map(([k, v]) => param(k, v));
    if (ps.length) componentes.push({ type: 'body', parameters: ps });
  }
  return { nombre, idioma, componentes };
}

/** Lo que el simulador de Meta haría con lo que construye Chatwoot. */
function metaAcepta(plantillas: typeof PLANTILLAS, tp: Record<string, unknown>) {
  const { nombre, idioma, componentes } = chatwootProcesa(plantillas as unknown as PlantillaWhatsapp[], tp);
  const cuerpo = chatwootConstruye.plantilla('573909990101', nombre, idioma, componentes ?? []);
  return analizarEnvio(cuerpo, { plantillas, esSintetico: () => true, mediaExiste: () => false, linkPermitido: () => false });
}

const BANDEJA_WHATSAPP = { id: 1, name: 'WhatsApp SIMULADOR', channel_type: 'Channel::Whatsapp', message_templates: PLANTILLAS };

/**
 * las plantillas de cita que se crearon en la WABA de la +57 300, tal
 * como se enviaron a Meta (`fixtures/plantillas-meta-creadas.json`), como
 * si ya estuvieran APROBADAS (el seguían en PENDING).
 */
const PLANTILLAS_NEGOCIO = (() => {
  const creadas = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'plantillas-meta-creadas.json'), 'utf8'),
  ) as { corridas: { intentos?: { nombre: string; enviado: Record<string, unknown>; respuesta: { id: string } }[] }[] };
  return creadas.corridas
    .flatMap(c => c.intentos ?? [])
    .filter(i => i.nombre === 'recordatorio_cita_v1' || i.nombre === 'confirmacion_cita_v1')
    .map(i => ({ ...i.enviado, status: 'APPROVED', id: i.respuesta.id })) as unknown as typeof PLANTILLAS;
})();
const BANDEJA_NEGOCIO = { id: 1, name: 'WhatsApp 3001112222', channel_type: 'Channel::Whatsapp', message_templates: PLANTILLAS_NEGOCIO };

describe('C16a · plantillas: la real de la bandeja, aprobada, con su idioma, su categoría y processed_params', () => {
  it('arma processed_params del cuerpo y del encabezado; Chatwoot la encuentra y el simulador de Meta la acepta', async () => {
    respuestas = { ...CONVERSACION_41, 'GET /inboxes/1': BANDEJA_WHATSAPP };
    await new MensajeriaChatwoot(CONFIG).enviar({
      ...AVISO,
      plantilla: 'sim_recordatorio_cita',
      variables: { body: ['Ana', 'asesoría', 'lunes 12 de octubre', '10:00 a. m.'] },
    });
    const tp = (llamadas.find(l => l.ruta === '/conversations/41/messages')?.cuerpo as { template_params: ParametrosPlantilla }).template_params;
    assert.deepEqual(tp, {
      name: 'sim_recordatorio_cita',
      category: 'UTILITY',
      language: 'es',
      processed_params: { body: { '1': 'Ana', '2': 'asesoría', '3': 'lunes 12 de octubre', '4': '10:00 a. m.' } },
    });
    const r = metaAcepta(PLANTILLAS, tp as unknown as Record<string, unknown>);
    assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
    if (r.ok && r.envio.mensaje.tipo === 'plantilla') assert.match(r.envio.mensaje.plantilla.texto, /^Hola Ana, te recordamos tu cita de asesoría el lunes 12 de octubre a las 10:00/);
  });

  it('lo de antes (UTILITY fija, idioma «es» fijo, sin processed_params) Meta lo rechaza: por eso se arma', () => {
    const r = metaAcepta(PLANTILLAS, { name: 'sim_recordatorio_cita', category: 'UTILITY', language: 'es' });
    assert.equal(r.ok, false);
  });

  it('la categoría es la de la plantilla (MARKETING en una campaña)', async () => {
    respuestas = { ...CONVERSACION_41, 'GET /inboxes/1': BANDEJA_WHATSAPP };
    await new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, etiqueta: 'campana', plantilla: 'sim_novedades_mes', variables: { body: ['Ana'] } });
    const tp = (llamadas.find(l => l.ruta.endsWith('/messages'))?.cuerpo as { template_params: ParametrosPlantilla }).template_params;
    assert.equal(tp.category, 'MARKETING');
    assert.ok(metaAcepta(PLANTILLAS, tp as unknown as Record<string, unknown>).ok);
  });

  it('plantilla inexistente o no aprobada: error claro y NADA más (ni contacto, ni conversación, ni mensaje)', async () => {
    const pendiente = { ...PLANTILLAS[1], status: 'PENDING' };
    respuestas = { ...CONVERSACION_41, 'GET /inboxes/1': { ...BANDEJA_WHATSAPP, message_templates: [PLANTILLAS[0], pendiente] } };
    await assert.rejects(new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, plantilla: 'no_existe' }), /«no_existe» no existe en la línea.*sim_recordatorio_cita/);
    await assert.rejects(new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, plantilla: 'sim_confirmacion_cita' }), /no está APROBADA por Meta \(es: PENDING\)/);
    assert.deepEqual(llamadas.map(l => `${l.metodo} ${l.ruta}`), ['GET /inboxes/1', 'GET /inboxes/1']);
  });

  it('falta una variable: error antes de enviar', async () => {
    respuestas = { ...CONVERSACION_41, 'GET /inboxes/1': BANDEJA_WHATSAPP };
    await assert.rejects(
      new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, plantilla: 'sim_recordatorio_cita', variables: { body: ['Ana', 'asesoría'] } }),
      /necesita la variable \{\{3\}\} del cuerpo/,
    );
    assert.ok(!llamadas.some(l => l.ruta.endsWith('/messages')));
  });

  it('una bandeja que no es de WhatsApp (sin message_templates) no puede enviar plantillas', async () => {
    respuestas = { ...CONVERSACION_41, 'GET /inboxes/1': { id: 1, name: 'WhatsApp CRM', channel_type: 'Channel::Api' } };
    await assert.rejects(new MensajeriaChatwoot(CONFIG).enviar({ ...AVISO, plantilla: 'sim_recordatorio_cita' }), /no es una línea oficial de WhatsApp/);
  });

  it('sin plantilla no se lee la bandeja (como antes)', async () => {
    respuestas = { ...CONVERSACION_41 };
    await new MensajeriaChatwoot(CONFIG).enviar(AVISO);
    assert.ok(!llamadas.some(l => l.ruta.startsWith('/inboxes')));
    assert.equal('template_params' in (llamadas.find(l => l.ruta.endsWith('/messages'))?.cuerpo as object), false);
  });
});

describe('C16a · funciones puras de plantillas', () => {
  const base = (cambios: Partial<PlantillaWhatsapp> = {}): PlantillaWhatsapp => ({
    name: 'aviso', language: 'es_CO', status: 'APPROVED', category: 'UTILITY', parameter_format: 'POSITIONAL',
    components: [{ type: 'HEADER', format: 'TEXT', text: 'Hola {{1}}' }, { type: 'BODY', text: 'Tu cita es el {{1}} a las {{2}}. {{1}}' }],
    ...cambios,
  });

  it('variablesDelTexto: en orden y sin repetir', () => {
    assert.deepEqual(variablesDelTexto('a {{2}} b {{1}} c {{ 2 }} {{nombre}}'), ['2', '1', 'nombre']);
    assert.deepEqual(variablesDelTexto(undefined), []);
  });

  it('elige el idioma: el único aprobado; con varios, el español de Colombia primero; sin español, error', () => {
    assert.equal(elegirPlantilla([base({ language: 'en_US', status: 'REJECTED' }), base({ language: 'es' })], 'aviso').language, 'es');
    assert.equal(elegirPlantilla([base({ language: 'es' }), base({ language: 'es_CO' })], 'aviso').language, 'es_CO');
    assert.throws(() => elegirPlantilla([base({ language: 'en_US' }), base({ language: 'pt_BR' })], 'aviso'), /varios idiomas \(en_US, pt_BR\)/);
    assert.equal(elegirPlantilla([base({ status: 'approved' })], 'aviso').language, 'es_CO', 'el estado sin distinguir mayúsculas, como Chatwoot');
  });

  it('encabezado y cuerpo posicionales; una plantilla sin variables lleva processed_params vacío', () => {
    const p = parametrosDePlantilla(base() as PlantillaWhatsapp & { name: string; language: string }, { header: ['Ana'], body: ['lunes', '10:00'] });
    assert.deepEqual(p, { name: 'aviso', category: 'UTILITY', language: 'es_CO', processed_params: { header: { '1': 'Ana' }, body: { '1': 'lunes', '2': '10:00' } } });
    const sin = parametrosDePlantilla(base({ components: [{ type: 'BODY', text: 'Gracias por escribirnos.' }] }) as PlantillaWhatsapp & { name: string; language: string });
    assert.deepEqual(sin.processed_params, {});
  });

  it('NAMED: por nombre; una lista no sirve para una plantilla nombrada', () => {
    const nombrada = base({ parameter_format: 'NAMED', components: [{ type: 'BODY', text: 'Hola {{nombre}}' }] }) as PlantillaWhatsapp & { name: string; language: string };
    assert.deepEqual(parametrosDePlantilla(nombrada, { body: { nombre: 'Ana' } }).processed_params, { body: { nombre: 'Ana' } });
    assert.throws(() => parametrosDePlantilla(nombrada, { body: ['Ana'] }), /\{\{nombre\}\}/);
  });

  it('encabezado multimedia o botón con parámetro: no soportado, error claro', () => {
    const imagen = base({ components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'x' }] }) as PlantillaWhatsapp & { name: string; language: string };
    assert.throws(() => parametrosDePlantilla(imagen), /encabezado IMAGE/);
    const boton = base({ components: [{ type: 'BODY', text: 'x' }, { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://x/{{1}}' }] }] }) as PlantillaWhatsapp & { name: string; language: string };
    assert.throws(() => parametrosDePlantilla(boton), /botón con parámetro/);
  });

  it('una variable vacía cuenta como falta', () => {
    assert.throws(() => parametrosDePlantilla(base() as PlantillaWhatsapp & { name: string; language: string }, { header: ['Ana'], body: ['lunes', '  '] }), /\{\{2\}\}/);
  });
});

describe('H4 · un recordatorio sin configuración de envío no queda «fallido» para siempre', () => {
  it('sin CHATWOOT_TOKEN_ENVIO no se envía nada, el aviso no queda guardado y la siguiente pasada (ya configurado) lo envía', async () => {
    const { aplicar, baseNueva, migracionesDelMigrador } = await import('./apoyo-pglite');
    const { baseConTransaccion, cifradorTransparente, crearCitaDirecta, crearCuenta, crearProfesional, crearCliente, publicarDireccionNegocio } = await import('./apoyo-casos');
    const { CasosConfirmaciones } = await import('../src/modulos/agenda/casos-confirmaciones');
    const { Auditor } = await import('../src/nucleo/auditor');
    const pg = await baseNueva();
    try {
      await aplicar(pg, await migracionesDelMigrador());
      const db = baseConTransaccion(pg);
      const cuentaId = await crearCuenta(pg);
      // {{4}} de la confirmación es la dirección del negocio (la de «Datos del negocio»).
      await publicarDireccionNegocio(pg, cuentaId, 'Cl. 1 # 2-3, zona del negocio');
      const clienteId = await crearCliente(pg, cuentaId, { telefono: '+573001234599', documento: null });
      const profesionalId = await crearProfesional(pg, cuentaId);
      const citaId = await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId, inicio: new Date(Date.now() + 20 * 3_600_000).toISOString() });
      // Los avisos a clientes salen apagados por defecto: aquí, encendidos.
      const casos = (config: Configuracion) =>
        new CasosConfirmaciones(db as never, cifradorTransparente as never, new Auditor(db as never), new MensajeriaChatwoot(config), { recordatorio: true, confirmacion: true });
      const avisos = async () => (await pg.query<{ estado: string }>(`SELECT estado FROM recordatorios_cita WHERE cita_id = $1`, [citaId])).rows.map(f => f.estado);

      assert.equal(await casos(SIN_ENVIO).enviarAviso(cuentaId, citaId, 'confirmacion'), false);
      assert.equal(llamadas.length, 0, 'sin token de envío no se llama a Chatwoot');
      assert.deepEqual(await avisos(), [], 'no queda «fallido»: se reintenta');

      // Bandeja sin la plantilla (o sin aprobar): tampoco se escribe nada en Chatwoot y se reintenta.
      respuestas = { 'GET /inboxes/1': { ...BANDEJA_WHATSAPP, message_templates: PLANTILLAS } };
      assert.equal(await casos(CONFIG).enviarAviso(cuentaId, citaId, 'confirmacion'), false);
      assert.deepEqual(llamadas.map(l => `${l.metodo} ${l.ruta}`), ['GET /inboxes/1'], 'solo se leyó la bandeja');
      assert.deepEqual(await avisos(), [], 'no queda «fallido»: se reintenta');

      respuestas = {
        'GET /inboxes/1': BANDEJA_NEGOCIO,
        'GET /contacts/search': { payload: [] },
        'POST /contacts': { payload: { contact: { id: 12 } } },
        'GET /contacts/12/conversations': { payload: [] },
        'POST /contacts/12/contact_inboxes': { source_id: 'abc' },
        'POST /conversations': { id: 55, status: 'open', meta: {} },
        'POST /conversations/55/messages': { id: 900 },
      };
      assert.equal(await casos(CONFIG).enviarAviso(cuentaId, citaId, 'confirmacion'), true);
      assert.deepEqual(await avisos(), ['enviado']);

      // Un fallo que NO es de configuración (Chatwoot rechaza el envío) sí queda «fallido», como antes.
      const otra = await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId, inicio: new Date(Date.now() + 22 * 3_600_000).toISOString() });
      respuestas = { 'GET /inboxes/1': BANDEJA_NEGOCIO };
      assert.equal(await casos(CONFIG).enviarAviso(cuentaId, otra, 'confirmacion'), false);
      assert.deepEqual((await pg.query<{ estado: string }>(`SELECT estado FROM recordatorios_cita WHERE cita_id = $1`, [otra])).rows.map(f => f.estado), ['fallido']);
    } finally {
      await pg.close();
    }
  });
});

describe('recordatorio y confirmación de cita: lo que el CRM le pide a Chatwoot y lo que Meta recibe', () => {
  it('template_params exacto de recordatorio_cita_v1 y confirmacion_cita_v1; el simulador de Meta los acepta con las plantillas creadas', async () => {
    const { aplicar, baseNueva, migracionesDelMigrador } = await import('./apoyo-pglite');
    const { baseConTransaccion, cifradorTransparente, crearCitaDirecta, crearCuenta, crearProfesional, crearCliente, publicarDireccionNegocio } = await import('./apoyo-casos');
    const { CasosConfirmaciones } = await import('../src/modulos/agenda/casos-confirmaciones');
    const { diaCita, horaCita } = await import('../src/modulos/agenda/reglas-avisos-cita');
    const { Auditor } = await import('../src/nucleo/auditor');
    const pg = await baseNueva();
    try {
      await aplicar(pg, await migracionesDelMigrador());
      const db = baseConTransaccion(pg);
      const cuentaId = await crearCuenta(pg);
      await publicarDireccionNegocio(pg, cuentaId, 'Cl. 1 # 2-3, zona del negocio');
      const clienteId = await crearCliente(pg, cuentaId, { nombres: 'ana maría', telefono: '+573001112233', documento: null });
      const profesionalId = await crearProfesional(pg, cuentaId);
      // Reloj fijo a las 10:00 del negocio (EVAL-ANDRES, auditoría): con el reloj real, de 0:00 a 6:59 el
      // recordatorio no sale (HORA_MINIMA_RECORDATORIOS) y la prueba fallaba según la hora.
      const ahora = new Date('2026-11-04T15:00:00.000Z');
      const inicio = new Date(ahora.getTime() + 20 * 3_600_000);
      const citaId = await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId, inicio: inicio.toISOString() });
      const casos = new CasosConfirmaciones(
        db as never,
        cifradorTransparente as never,
        new Auditor(db as never),
        new MensajeriaChatwoot(CONFIG),
        { recordatorio: true, confirmacion: true },
        () => ahora,
      );
      const hora = horaCita(inicio).replace(/\.$/, '');

      respuestas = { ...CONVERSACION_41, 'GET /inboxes/1': BANDEJA_NEGOCIO, 'POST /conversations/41/messages': { id: 901 } };
      assert.equal(await casos.enviarAviso(cuentaId, citaId, 'confirmacion'), true);
      const confirmacion = llamadas.find(l => l.ruta === '/conversations/41/messages')!.cuerpo as Record<string, unknown> & { template_params: ParametrosPlantilla };
      assert.deepEqual(confirmacion.template_params, {
        name: 'confirmacion_cita_v1',
        category: 'UTILITY',
        language: 'es',
        processed_params: { body: { '1': 'Ana', '2': diaCita(inicio), '3': hora, '4': 'Cl. 1 # 2-3, zona del negocio' } },
      });
      assert.equal(confirmacion.private, false);
      assert.match(String(confirmacion.content), /^Hola Ana, tu cita de asesoría en Negocio Ejemplo quedó agendada para el /);
      assert.ok(
        !llamadas.some(l => /\/(toggle_status|assignments)$/.test(l.ruta)),
        'la confirmación no abre la conversación (pending) ni la asigna: sigue con la IA («Sigue con la IA»)',
      );
      const meta1 = metaAcepta(PLANTILLAS_NEGOCIO, confirmacion.template_params as unknown as Record<string, unknown>);
      assert.ok(meta1.ok, JSON.stringify(!meta1.ok && meta1.error));
      if (meta1.ok && meta1.envio.mensaje.tipo === 'plantilla') {
        assert.doesNotMatch(meta1.envio.mensaje.plantilla.texto, /\.\./, 'nunca «a. m..»');
        assert.match(meta1.envio.mensaje.plantilla.texto, /Te esperamos en Cl\. 1 # 2-3, zona del negocio\.\n/);
      }

      llamadas = [];
      respuestas = { ...CONVERSACION_41, 'GET /inboxes/1': BANDEJA_NEGOCIO, 'POST /conversations/41/messages': { id: 902 } };
      assert.equal(await casos.enviarAviso(cuentaId, citaId, 'recordatorio_1'), true);
      const recordatorio = llamadas.find(l => l.ruta === '/conversations/41/messages')!.cuerpo as Record<string, unknown> & { template_params: ParametrosPlantilla };
      assert.deepEqual(recordatorio.template_params, {
        name: 'recordatorio_cita_v1',
        category: 'UTILITY',
        language: 'es',
        processed_params: { body: { '1': 'Ana', '2': diaCita(inicio), '3': hora } },
      });
      assert.ok(llamadas.some(l => l.ruta === '/conversations/41/assignments' && (l.cuerpo as { team_id?: number }).team_id === 7), 'el recordatorio queda en recepción («Recepción»)');
      assert.ok(llamadas.some(l => l.ruta === '/conversations/41/toggle_status'), 'y la abre: la respuesta es para una persona');
      const meta2 = metaAcepta(PLANTILLAS_NEGOCIO, recordatorio.template_params as unknown as Record<string, unknown>);
      assert.ok(meta2.ok, JSON.stringify(!meta2.ok && meta2.error));
      if (meta2.ok && meta2.envio.mensaje.tipo === 'plantilla') assert.doesNotMatch(meta2.envio.mensaje.plantilla.texto, /\.\./);
    } finally {
      await pg.close();
    }
  });
});
