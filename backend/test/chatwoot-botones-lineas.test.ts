import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CONTROLADORES_BOTONES_IA } from '../src/modulos/chatwoot-botones';
import { ControladorBotonesIa, OPCIONES_BOTONES_IA, type OpcionesBotonesIa } from '../src/modulos/chatwoot-botones/controlador-botones-ia';
import { leerInterruptores } from '../src/modulos/chatwoot-botones/interruptores';
import {
  type Actividad,
  canalDe,
  estadoDeConexion,
  formatearNumero,
  MAX_CONVERSACIONES_POR_LINEA,
  medirActividad,
  REGLA_ESTADO_CONEXION,
  SIN_ACTIVIDAD_HORAS,
} from '../src/modulos/chatwoot-botones/lineas';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';

/**
 * Requerimiento 05 del negocio: «Líneas conectadas e IA por cuenta». `GET /api/chatwoot-botones/lineas`
 * y la comprobación del requerimiento («se cambia la activación de IA de una línea y se demuestra que las demás mantienen
 * su configuración»), contra un Chatwoot HTTP falso en 127.0.0.1 con la forma de 4.17.1 (ninguna prueba sale a la red).
 *
 * Lo que se fija:
 * - la puerta es la misma del panel: sesión de Chatwoot de la cuenta (401 sin ella); la ve una asesora, sin poder cambiar;
 * - cada línea con interruptor sale con su nombre, número, canal, agente de IA (o ninguno), interruptor y estado de
 * conexión con la regla escrita;: SOLO las de CRM_INTERRUPTORES_IA (las de IA), las demás
 *   bandejas (la de pruebas, la línea A cuando sale del interruptor, las de QR) ni se miden;
 * - al navegador no sale `provider_config` (la clave de Meta), ni contactos, ni contenido de mensajes; a Chatwoot, solo GET;
 * - apagar o encender una línea no cambia el bot, las conversaciones ni el estado de la otra (en los dos sentidos);
 * - la regla de conexión, caso por caso, y la medida del último entrante y saliente con lo mínimo de llamadas.
 * Datos inventados ([EJEMPLO], .invalid).
 */

const TOKEN_CRM = 'token-admin-crm-de-prueba-0123456789';
const SESION_ADMIN = { 'X-Cw-Access-Token': 'tok-admin', 'X-Cw-Client': 'cli-a', 'X-Cw-Uid': 'admin@ejemplo.invalid' };
const SESION_AGENTE = { 'X-Cw-Access-Token': 'tok-agente', 'X-Cw-Client': 'cli-b', 'X-Cw-Uid': 'asesora@ejemplo.invalid' };
const CLAVE_META = 'clave-secreta-de-meta-EJEMPLO-no-debe-salir';
const CLIENTE = 'Cliente Secreta [EJEMPLO]';
const TEXTO = 'quiero una asesoría, mi cédula es [EJEMPLO]';

interface Mensaje {
  message_type: number;
  created_at: number;
  status?: string;
  private?: boolean;
}
interface Conv {
  id: number;
  inbox_id: number;
  status: string;
  team?: number;
  mensajes: Mensaje[];
}

const AHORA = Math.floor(Date.now() / 1000);
const HORA = 3600;

let chatwoot: Server;
let urlChatwoot = '';
let bots: Record<string, number | null>;
let convs: Conv[];
let peticiones: string[];
let reautorizar304: boolean;
let fallaMensajes: number | null;
/** Bandeja cuyo GET …/agent_bot responde 500. */
let fallaBot: string | null;

function responder(res: import('node:http').ServerResponse, datos: unknown, codigo = 200): void {
  res.writeHead(codigo, { 'Content-Type': 'application/json' });
  res.end(datos === undefined ? '' : JSON.stringify(datos));
}

const ultimaActividad = (c: Conv) => Math.max(0, ...c.mensajes.map((m) => m.created_at));

function bandejas() {
  return [
    {
      id: 6,
      name: 'WhatsApp 3043334444',
      channel_type: 'Channel::Whatsapp',
      provider: 'whatsapp_cloud',
      phone_number: '+573043334444',
      provider_config: { api_key: CLAVE_META, phone_number_id: '111', business_account_id: '222' },
      reauthorization_required: reautorizar304,
      message_templates: [{ name: 'plantilla [EJEMPLO]' }],
    },
    {
      id: 4,
      name: 'WhatsApp 3001112222',
      channel_type: 'Channel::Whatsapp',
      provider: 'whatsapp_cloud',
      phone_number: '+573001112222',
      provider_config: { api_key: CLAVE_META, phone_number_id: '333', business_account_id: '222' },
      reauthorization_required: false,
      message_templates: [],
    },
    { id: 5, name: 'WhatsApp CRM', channel_type: 'Channel::Api', phone_number: null, provider: null, hmac_token: 'hmac-secreto-EJEMPLO', secret: 'secreto-api-EJEMPLO' },
  ];
}

before(async () => {
  chatwoot = createServer((req, res) => {
    let crudo = '';
    req.on('data', (c: Buffer) => (crudo += c.toString()));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const metodo = req.method ?? 'GET';
      const cuerpo = (crudo ? JSON.parse(crudo) : {}) as Record<string, unknown>;
      peticiones.push(`${metodo} ${url.pathname}${url.search}`);
      if (url.pathname === '/api/v1/profile') {
        const t = req.headers['access-token'];
        if (!req.headers.client || !req.headers.uid) return responder(res, { errors: ['no'] }, 401);
        if (t === 'tok-admin') return responder(res, { id: 5, available_name: 'Admin [EJEMPLO]', accounts: [{ id: 1, role: 'administrator' }] });
        if (t === 'tok-agente') return responder(res, { id: 9, available_name: 'Asesora [EJEMPLO]', accounts: [{ id: 1, role: 'agent' }] });
        return responder(res, { errors: ['Invalid'] }, 401);
      }
      if (req.headers['api-access-token'] !== TOKEN_CRM) return responder(res, { error: 'Invalid Access Token' }, 401);
      const r = url.pathname.replace('/api/v1/accounts/1', '');
      if (r === '/inboxes' && metodo === 'GET') return responder(res, { payload: bandejas() });
      let m = /^\/inboxes\/(\d+)\/agent_bot$/.exec(r);
      if (m && metodo === 'GET') {
        if (fallaBot === m[1]) return responder(res, { error: 'caído' }, 500);
        return responder(res, { agent_bot: bots[m[1]!] ? { id: bots[m[1]!], name: 'Agente IA CRM Negocio' } : {} });
      }
      m = /^\/inboxes\/(\d+)\/set_agent_bot$/.exec(r);
      if (m && metodo === 'POST') {
        bots[m[1]!] = (cuerpo.agent_bot as number | null) ?? null;
        return responder(res, undefined);
      }
      if (r === '/conversations' && metodo === 'GET') {
        const estado = url.searchParams.get('status');
        const bandeja = Number(url.searchParams.get('inbox_id'));
        const payload = convs
          .filter((c) => (estado === 'all' || c.status === estado) && c.inbox_id === bandeja)
          .sort((a, b) => ultimaActividad(b) - ultimaActividad(a))
          .slice(0, 25)
          .map((c) => ({ id: c.id, inbox_id: c.inbox_id, status: c.status, last_activity_at: ultimaActividad(c), meta: { sender: { name: CLIENTE } }, messages: [{ content: TEXTO }] }));
        return responder(res, { data: { meta: {}, payload } });
      }
      m = /^\/conversations\/(\d+)\/messages$/.exec(r);
      if (m && metodo === 'GET') {
        if (fallaMensajes !== null) return responder(res, { error: 'caído' }, fallaMensajes);
        const c = convs.find((x) => x.id === Number(m![1]));
        if (!c) return responder(res, {}, 404);
        const filtrar = url.searchParams.get('filter_internal_messages') === 'true';
        // MessageFinder#messages_latest: los 20 últimos (sin notas ni actividad si se filtra), en orden ascendente.
        const visibles = c.mensajes.filter((x) => !filtrar || (!x.private && x.message_type !== 2));
        const payload = [...visibles]
          .sort((a, b) => b.created_at - a.created_at)
          .slice(0, 20)
          .reverse()
          .map((x, i) => ({ id: i + 1, content: TEXTO, message_type: x.message_type, created_at: x.created_at, status: x.status ?? 'sent', private: !!x.private, sender: { name: CLIENTE } }));
        return responder(res, { meta: { contact: { name: CLIENTE } }, payload });
      }
      m = /^\/conversations\/(\d+)\/toggle_status$/.exec(r);
      if (m && metodo === 'POST') {
        const c = convs.find((x) => x.id === Number(m![1]));
        if (!c) return responder(res, {}, 404);
        c.status = String(cuerpo.status);
        return responder(res, { payload: { success: true } });
      }
      m = /^\/conversations\/(\d+)\/assignments$/.exec(r);
      if (m && metodo === 'POST') {
        const c = convs.find((x) => x.id === Number(m![1]));
        if (!c) return responder(res, {}, 404);
        c.team = Number(cuerpo.team_id);
        return responder(res, {});
      }
      return responder(res, { error: 'no existe' }, 404);
    });
  });
  await new Promise<void>((listo) => chatwoot.listen(0, '127.0.0.1', () => listo()));
  urlChatwoot = `http://127.0.0.1:${(chatwoot.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((listo) => chatwoot.close(() => listo()));
});

beforeEach(() => {
  olvidarSesionesChatwoot();
  bots = { '4': 1, '5': 1, '6': 1 };
  reautorizar304 = false;
  fallaMensajes = null;
  fallaBot = null;
  convs = [
    // 304: muy activa. La 601 tiene lo último (entrante y respuesta de la IA); la 602 es más vieja.
    { id: 601, inbox_id: 6, status: 'pending', mensajes: [{ message_type: 0, created_at: AHORA - 120 }, { message_type: 1, created_at: AHORA - 100, status: 'delivered' }, { message_type: 1, created_at: AHORA - 90, status: 'read' }] },
    { id: 602, inbox_id: 6, status: 'pending', mensajes: [{ message_type: 0, created_at: AHORA - 2 * HORA }, { message_type: 1, created_at: AHORA - 2 * HORA + 30, status: 'read' }] },
    // 300: tranquila, lo último hace 30 h.
    { id: 401, inbox_id: 4, status: 'pending', mensajes: [{ message_type: 0, created_at: AHORA - 30 * HORA }, { message_type: 1, created_at: AHORA - 30 * HORA + 20, status: 'read' }] },
    { id: 402, inbox_id: 4, status: 'open', mensajes: [{ message_type: 0, created_at: AHORA - 40 * HORA }] },
  ];
  peticiones = [];
});

async function levantar(opciones: () => OpcionesBotonesIa): Promise<{ app: INestApplication; base: string }> {
  @Module({ controllers: CONTROLADORES_BOTONES_IA, providers: [{ provide: OPCIONES_BOTONES_IA, useFactory: opciones }] })
  class ModuloPrueba {}
  const app = await NestFactory.create(ModuloPrueba, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new FiltroErrores());
  await app.listen(0, '127.0.0.1');
  return { app, base: (await app.getUrl()).replace('[::1]', '127.0.0.1') };
}

const cuenta = () => ({ baseUrl: urlChatwoot, accountId: '1', token: TOKEN_CRM });
/** Las dos líneas de producción (CRM_INTERRUPTORES_IA): la 5 (API, pruebas) no tiene interruptor. */
const opciones = (cacheLineasMs = 0): OpcionesBotonesIa => ({
  cuenta: cuenta(),
  lineas: leerInterruptores('4:1:WhatsApp +57 300 111 2222:1,6:1:WhatsApp +57 304 333 4444:1'),
  cacheLineasMs,
});

interface LineaRespuesta {
  bandeja: string;
  nombre: string;
  nombreBandeja: string;
  numero: string | null;
  canal: string;
  agenteIa: string | null;
  interruptor: { encendido: boolean } | null;
  conexion: { estado: string; motivo: string; ultimoEntrante: number | null; ultimoSaliente: number | null; desde: number | null; exacta: boolean };
}
interface Respuesta {
  puedeCambiar: boolean;
  medidoEn: number;
  regla: string;
  lineas: LineaRespuesta[];
}

describe('Req. 05 · GET /api/chatwoot-botones/lineas', () => {
  let app: INestApplication;
  let base = '';
  before(async () => {
    ({ app, base } = await levantar(() => opciones()));
  });
  after(async () => {
    await app.close();
  });
  const pedir = (metodo: string, ruta: string, cabeceras: Record<string, string> = {}, cuerpo?: unknown) =>
    fetch(`${base}/api/chatwoot-botones${ruta}`, { method: metodo, headers: { 'Content-Type': 'application/json', ...cabeceras }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  const leer = async (cab = SESION_ADMIN) => {
    const r = await pedir('GET', '/lineas', cab);
    assert.equal(r.status, 200);
    return (await r.json()) as Respuesta;
  };
  const linea = (j: Respuesta, b: string) => j.lineas.find((l) => l.bandeja === b)!;

  it('es pública para la guardia del CRM (la sesión es la de Chatwoot) y sin sesión válida responde 401 sin leer nada', async () => {
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorBotonesIa.prototype.lineas), true);
    for (const cab of [{}, { 'X-Cw-Access-Token': 'tok-falso', 'X-Cw-Client': 'c', 'X-Cw-Uid': 'u@ejemplo.invalid' }]) {
      assert.equal((await pedir('GET', '/lineas', cab)).status, 401);
    }
    assert.deepEqual(peticiones.filter((x) => !x.startsWith('GET /api/v1/profile')), []);
  });

  it('cada línea con interruptor: identificación, canal, número, agente de IA, interruptor y conexión con la regla', async () => {
    const r = await pedir('GET', '/lineas', SESION_ADMIN);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const j = (await r.json()) as Respuesta;
    assert.equal(j.puedeCambiar, true);
    assert.equal(j.regla, REGLA_ESTADO_CONEXION);
    assert.ok(Math.abs(j.medidoEn - AHORA) < 120);
    assert.deepEqual(j.lineas.map((l) => l.bandeja), ['4', '6'], 'en orden de bandeja; : la 5 no tiene interruptor y no sale');
    const l300 = linea(j, '4');
    assert.deepEqual(
      { ...l300, conexion: undefined },
      {
        bandeja: '4',
        nombre: 'WhatsApp +57 300 111 2222',
        nombreBandeja: 'WhatsApp 3001112222',
        numero: '+57 300 111 2222',
        canal: 'WhatsApp Cloud API (claves de Meta)',
        agenteIa: 'Agente IA CRM Negocio',
        interruptor: { encendido: true },
        conexion: undefined,
      },
    );
    // La 300: lo último entró hace 30 h → «Sin actividad desde» esa hora (exacta).
    assert.equal(l300.conexion.estado, 'sin-actividad');
    assert.equal(l300.conexion.desde, AHORA - 30 * HORA);
    assert.equal(l300.conexion.ultimoSaliente, AHORA - 30 * HORA + 20);
    assert.equal(l300.conexion.exacta, true);
    // La 304: entrante hace 2 min y la IA respondió → conectada.
    const l304 = linea(j, '6');
    assert.equal(l304.conexion.estado, 'conectada');
    assert.equal(l304.conexion.ultimoEntrante, AHORA - 120);
    assert.equal(l304.conexion.ultimoSaliente, AHORA - 90);
    assert.equal(l304.numero, '+57 304 333 4444');
    // la 5 (API, pruebas) no está en CRM_INTERRUPTORES_IA: ni sale ni se le pregunta nada a Chatwoot.
    assert.equal(linea(j, '5'), undefined);
    assert.ok(!peticiones.some((p) => p.includes('/inboxes/5/') || p.includes('inbox_id=5')), peticiones.join(' | '));
  });

  it('la IA solo en la línea B: con el interruptor de producción (solo la 6) el menú enseña solo la línea B', async () => {
    const solo304 = await levantar(() => ({ cuenta: cuenta(), lineas: leerInterruptores('6:1:WhatsApp +57 304 333 4444:1'), bandejasIa: ['5', '6'], cacheLineasMs: 0 }));
    try {
      peticiones = [];
      const r = await fetch(`${solo304.base}/api/chatwoot-botones/lineas`, { headers: SESION_AGENTE });
      assert.equal(r.status, 200);
      const j = (await r.json()) as Respuesta;
      assert.deepEqual(j.lineas.map((l) => [l.bandeja, l.nombre, l.numero]), [['6', 'WhatsApp +57 304 333 4444', '+57 304 333 4444']]);
      assert.deepEqual(j.lineas[0]!.interruptor, { encendido: true });
      for (const otra of ['4', '5']) {
        assert.ok(!peticiones.some((p) => p.includes(`/inboxes/${otra}/`) || p.includes(`inbox_id=${otra}`)), `la ${otra} no se mide`);
      }
    } finally {
      await solo304.app.close();
    }
  });

  it('al navegador no sale la clave de Meta, ni secretos del canal, ni contactos, ni contenido; a Chatwoot solo GET', async () => {
    const texto = await (await pedir('GET', '/lineas', SESION_ADMIN)).text();
    for (const prohibido of [CLAVE_META, 'provider_config', 'api_key', 'hmac-secreto', 'secreto-api', CLIENTE, TEXTO, 'phone_number_id', 'plantilla [EJEMPLO]']) {
      assert.ok(!texto.includes(prohibido), `no debe salir «${prohibido}»`);
    }
    assert.deepEqual(peticiones.filter((p) => !p.startsWith('GET ')), []);
    assert.ok(peticiones.some((p) => p.includes('filter_internal_messages=true')), 'los mensajes se piden sin notas ni actividad');
  });

  it('una asesora la ve (sin poder cambiar); quien cambia sigue siendo solo el administrador', async () => {
    const j = await leer(SESION_AGENTE);
    assert.equal(j.puedeCambiar, false);
    assert.equal(j.lineas.length, 2);
    assert.equal((await pedir('POST', '/interruptores/6', SESION_AGENTE, { encendido: false })).status, 403);
    assert.equal(bots['6'], 1);
  });

  it('agente de IA: sin bot conectado sale «ninguno» (null) y la línea, apagada', async () => {
    bots['6'] = null;
    const l = linea(await leer(), '6');
    assert.equal(l.agenteIa, null);
    assert.deepEqual(l.interruptor, { encendido: false });
  });

  it('si no se puede leer el bot: no dice «ninguno» ni enseña un interruptor con un estado que no se sabe', async () => {
    fallaBot = '6';
    const j = await leer();
    const l = linea(j, '6');
    assert.equal(l.agenteIa, null);
    assert.match((l as LineaRespuesta & { agenteIaError?: string }).agenteIaError ?? '', /^No se pudo leer \(Chatwoot GET \/inboxes\/6\/agent_bot respondió 500\)$/);
    assert.equal(l.interruptor, null);
    assert.deepEqual(linea(j, '4').interruptor, { encendido: true }, 'la otra línea, igual');
  });

  it('Chatwoot pide reautorizar (reauthorization_required) → «revisar», aunque haya actividad', async () => {
    reautorizar304 = true;
    const l = linea(await leer(), '6');
    assert.equal(l.conexion.estado, 'revisar');
    assert.match(l.conexion.motivo, /reautorizar|volver a autorizar/);
  });

  it('los 2 últimos envíos fallidos → «revisar»; uno solo fallido no', async () => {
    convs[0]!.mensajes[2]!.status = 'failed';
    assert.equal(linea(await leer(), '6').conexion.estado, 'conectada', 'un fallo suelto (p. ej. un cliente que bloqueó) no es la línea');
    convs[0]!.mensajes[1]!.status = 'failed';
    const l = linea(await leer(), '6');
    assert.equal(l.conexion.estado, 'revisar');
    assert.match(l.conexion.motivo, /2 últimos mensajes enviados/);
  });

  it('si falla la medida de una bandeja, esa sale «sin-medida» con el motivo y las demás también se enseñan', async () => {
    fallaMensajes = 500;
    const j = await leer();
    assert.equal(j.lineas.length, 2);
    assert.equal(linea(j, '6').conexion.estado, 'sin-medida');
    assert.match(linea(j, '6').conexion.motivo, /No se pudo medir: Chatwoot GET .*messages respondió 500/);
    assert.equal(linea(j, '4').conexion.estado, 'sin-medida', 'la línea A también lee mensajes');
  });

  describe('comprobación del req. 05: cambiar una línea no modifica la otra', () => {
    it('apagar la línea B deja la línea A encendida, con su bot y sus conversaciones; encenderla apaga la línea A y no la de pruebas', async () => {
      const antes = await leer();
      assert.deepEqual(linea(antes, '4').interruptor, { encendido: true });
      assert.deepEqual(linea(antes, '6').interruptor, { encendido: true });

      peticiones = [];
      const r = await pedir('POST', '/interruptores/6', SESION_ADMIN, { encendido: false });
      assert.equal(r.status, 200);
      assert.equal(((await r.json()) as { abiertas: number }).abiertas, 2, 'las 2 pendientes de la línea B');
      // Solo se escribió en la 6.
      const escrituras = peticiones.filter((p) => !p.startsWith('GET '));
      assert.ok(escrituras.length > 0);
      assert.ok(escrituras.every((p) => p.includes('/inboxes/6/') || /\/conversations\/60\d\//.test(p)), escrituras.join(' | '));
      assert.equal(bots['4'], 1, 'la línea A sigue con su bot');
      assert.equal(bots['5'], 1, 'la 5 tampoco se toca');
      assert.equal(bots['6'], null);
      assert.equal(convs.find((c) => c.id === 401)!.status, 'pending', 'la conversación de la línea A que lleva la IA sigue con la IA');

      const despues = await leer();
      assert.deepEqual(linea(despues, '4').interruptor, { encendido: true });
      assert.equal(linea(despues, '4').agenteIa, 'Agente IA CRM Negocio');
      assert.deepEqual(linea(despues, '6').interruptor, { encendido: false });
      assert.equal(linea(despues, '6').agenteIa, null);

      // una sola línea de WhatsApp con la IA; la de pruebas (5, API) no cuenta.
      const encendida = await pedir('POST', '/interruptores/6', SESION_ADMIN, { encendido: true });
      assert.equal(encendida.status, 200);
      assert.deepEqual(((await encendida.json()) as { apagadas: string[] }).apagadas, ['4']);
      const otra = await leer();
      assert.deepEqual(linea(otra, '4').interruptor, { encendido: false });
      assert.deepEqual(linea(otra, '6').interruptor, { encendido: true });
      assert.equal(bots['5'], 1, 'la de pruebas sigue con su bot');
      // Lo deja como estaba para las pruebas que siguen.
      bots['4'] = 1;
    });

    it('y al revés: apagar la línea A deja la línea B encendida y sus pendientes con la IA', async () => {
      assert.equal((await pedir('POST', '/interruptores/4', SESION_ADMIN, { encendido: false })).status, 200);
      assert.equal(bots['6'], 1);
      assert.deepEqual(convs.filter((c) => c.inbox_id === 6).map((c) => c.status), ['pending', 'pending']);
      const j = await leer();
      assert.deepEqual(linea(j, '4').interruptor, { encendido: false });
      assert.deepEqual(linea(j, '6').interruptor, { encendido: true });
      assert.equal(linea(j, '6').conexion.estado, 'conectada', 'la conexión no depende de la IA');
    });
  });
});

describe('Req. 05 · caché de la medida', () => {
  it('30 s para todos: dos lecturas seguidas miden una vez; cambiar un interruptor la tira', async () => {
    const { app, base } = await levantar(() => opciones(30_000));
    try {
      const get = () => fetch(`${base}/api/chatwoot-botones/lineas`, { headers: SESION_ADMIN });
      await get();
      await get();
      assert.equal(peticiones.filter((p) => p.startsWith('GET /api/v1/accounts/1/inboxes?') || p === 'GET /api/v1/accounts/1/inboxes').length, 1);
      await fetch(`${base}/api/chatwoot-botones/interruptores/6`, { method: 'POST', headers: { ...SESION_ADMIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ encendido: false }) });
      const j = (await (await get()).json()) as Respuesta;
      assert.equal(peticiones.filter((p) => p === 'GET /api/v1/accounts/1/inboxes').length, 2);
      assert.deepEqual(j.lineas.find((l) => l.bandeja === '6')!.interruptor, { encendido: false }, 'lo medido tras el cambio, no lo de antes');
    } finally {
      await app.close();
    }
  });
});

describe('Req. 05 · medirActividad (lo mínimo de llamadas)', () => {
  const llamadasMensajes = () => peticiones.filter((p) => p.includes('/messages')).length;

  it('con lo último en una conversación (entrante y 2 envíos), lee solo esa', async () => {
    const a = await medirActividad(cuenta(), '6');
    assert.equal(llamadasMensajes(), 1);
    assert.deepEqual(a, {
      ultimoEntrante: AHORA - 120,
      ultimoSaliente: AHORA - 90,
      ultimosFallidos: [false, false],
      entranteExacto: true,
      salientesExactos: true,
      cota: null,
      conversacionesLeidas: 1,
    });
  });

  it('si otra conversación tuvo actividad después del entrante encontrado, también la lee (el entrante puede estar allí)', async () => {
    // La 601 acaba con una respuesta a las −90, pero su entrante es de −120; la 603 tuvo actividad a las −100.
    convs.push({ id: 603, inbox_id: 6, status: 'open', mensajes: [{ message_type: 0, created_at: AHORA - 100 }] });
    const a = await medirActividad(cuenta(), '6');
    assert.equal(a.ultimoEntrante, AHORA - 100);
    assert.equal(llamadasMensajes(), 2);
    assert.equal(a.entranteExacto, true);
  });

  it('una conversación con la ventana llena (20 envíos seguidos) no basta: lo más viejo sin leer puede tener el entrante', async () => {
    convs = [
      { id: 701, inbox_id: 6, status: 'open', mensajes: [{ message_type: 0, created_at: AHORA - 500 }, ...Array.from({ length: 20 }, (_, i) => ({ message_type: 1, created_at: AHORA - 400 + i, status: 'read' }))] },
      { id: 702, inbox_id: 6, status: 'open', mensajes: [{ message_type: 0, created_at: AHORA - 600 }] },
    ];
    const a = await medirActividad(cuenta(), '6');
    // El entrante de −500 queda fuera de la ventana de la 701: se sabe que no hay ninguno sin leer después de −400.
    assert.equal(a.ultimoEntrante, AHORA - 600);
    assert.equal(a.entranteExacto, false);
    assert.equal(a.cota, AHORA - 400);
    const c = estadoDeConexion(false, a, AHORA);
    assert.equal(c.estado, 'conectada', 'hubo un entrante en 24 h: eso sí es seguro');
  });

  it(`tope de ${MAX_CONVERSACIONES_POR_LINEA} conversaciones: no lee más y lo dice (exacta = false)`, async () => {
    convs = Array.from({ length: MAX_CONVERSACIONES_POR_LINEA + 4 }, (_, i) => ({
      id: 800 + i,
      inbox_id: 6,
      status: 'open',
      // Solo envíos (una campaña): el entrante nunca aparece.
      mensajes: [{ message_type: 1, created_at: AHORA - 60 * (i + 1), status: 'read' }],
    }));
    const a = await medirActividad(cuenta(), '6');
    assert.equal(llamadasMensajes(), MAX_CONVERSACIONES_POR_LINEA);
    assert.equal(a.ultimoEntrante, null);
    assert.equal(a.entranteExacto, false);
    const c = estadoDeConexion(false, a, AHORA);
    assert.equal(c.estado, 'sin-medida', 'no se puede decir «sin actividad»: puede haber entrantes más abajo');
    assert.equal(c.exacta, false);
  });

  it('las notas privadas y la actividad no cuentan (filter_internal_messages y, por si acaso, private)', async () => {
    convs = [{ id: 901, inbox_id: 6, status: 'open', mensajes: [{ message_type: 1, created_at: AHORA - 10, private: true }, { message_type: 2, created_at: AHORA - 5 }, { message_type: 0, created_at: AHORA - 50 }] }];
    const a = await medirActividad(cuenta(), '6');
    assert.equal(a.ultimoSaliente, null);
    assert.equal(a.ultimoEntrante, AHORA - 50);
  });
});

describe('Req. 05 · la regla del estado de conexión', () => {
  const act = (p: Partial<Actividad>): Actividad => ({
    ultimoEntrante: AHORA - HORA,
    ultimoSaliente: AHORA - HORA + 10,
    ultimosFallidos: [false, false],
    entranteExacto: true,
    salientesExactos: true,
    cota: null,
    conversacionesLeidas: 1,
    ...p,
  });

  it('conectada: un entrante en las últimas 24 h, sin reautorizar ni 2 fallidos', () => {
    const c = estadoDeConexion(false, act({}), AHORA);
    assert.equal(c.estado, 'conectada');
    assert.equal(c.desde, null);
    assert.equal(estadoDeConexion(false, act({ ultimoEntrante: AHORA - SIN_ACTIVIDAD_HORAS * HORA }), AHORA).estado, 'conectada', 'justo 24 h: todavía');
  });

  it('revisar gana a todo: reautorizar, o 2 fallidos seguidos medidos con certeza', () => {
    assert.equal(estadoDeConexion(true, act({ ultimoEntrante: null }), AHORA).estado, 'revisar');
    assert.equal(estadoDeConexion(false, act({ ultimosFallidos: [true, true] }), AHORA).estado, 'revisar');
    assert.equal(estadoDeConexion(false, act({ ultimosFallidos: [true, false] }), AHORA).estado, 'conectada');
    assert.equal(estadoDeConexion(false, act({ ultimosFallidos: [true] }), AHORA).estado, 'conectada', 'un solo envío en toda la línea no son 2');
    assert.equal(estadoDeConexion(false, act({ ultimosFallidos: [true, true], salientesExactos: false, cota: AHORA }), AHORA).estado, 'conectada', 'si no es seguro que sean los últimos, no se afirma');
  });

  it('sin actividad: más de 24 h sin entrantes, con la hora si es exacta; sin ninguno, lo dice', () => {
    const c = estadoDeConexion(false, act({ ultimoEntrante: AHORA - 25 * HORA }), AHORA);
    assert.equal(c.estado, 'sin-actividad');
    assert.equal(c.desde, AHORA - 25 * HORA);
    const nunca = estadoDeConexion(false, act({ ultimoEntrante: null, ultimoSaliente: null, ultimosFallidos: [] }), AHORA);
    assert.equal(nunca.estado, 'sin-actividad');
    assert.equal(nunca.desde, null);
    assert.equal(nunca.motivo, 'Esta línea no tiene ningún mensaje entrante.');
    // No exacta, pero lo que queda sin leer es de hace más de 24 h: sin actividad, sin hora.
    const cota = estadoDeConexion(false, act({ ultimoEntrante: null, entranteExacto: false, cota: AHORA - 30 * HORA }), AHORA);
    assert.equal(cota.estado, 'sin-actividad');
    assert.equal(cota.desde, null);
  });

  it('la regla escrita dice los mismos umbrales que el código', () => {
    assert.match(REGLA_ESTADO_CONEXION, new RegExp(`últimas ${SIN_ACTIVIDAD_HORAS} h`));
    assert.match(REGLA_ESTADO_CONEXION, /2 últimos/);
    assert.match(REGLA_ESTADO_CONEXION, /sin consultar a Meta/);
  });
});

describe('Req. 05 · identificación', () => {
  it('formatearNumero y canalDe', () => {
    assert.equal(formatearNumero('+573001112222'), '+57 300 111 2222');
    assert.equal(formatearNumero('+14155550100'), '+14155550100');
    assert.equal(formatearNumero(null), null);
    assert.equal(formatearNumero(''), null);
    assert.equal(canalDe({ channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud' }), 'WhatsApp Cloud API (claves de Meta)');
    assert.equal(canalDe({ channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud', provider_config: { source: 'embedded_signup' } }), 'WhatsApp Cloud API (registro insertado de Meta)');
    assert.equal(canalDe({ channel_type: 'Channel::Whatsapp', provider: 'default' }), 'WhatsApp por 360dialog');
    assert.equal(canalDe({ channel_type: 'Channel::TwilioSms', medium: 'whatsapp' }), 'WhatsApp por Twilio');
    assert.equal(canalDe({ channel_type: 'Channel::Api' }), 'API (canal propio, sin Meta)');
    assert.equal(canalDe({ channel_type: 'Channel::Telegram' }), 'Telegram');
  });
});
