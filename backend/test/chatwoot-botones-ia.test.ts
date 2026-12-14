import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { CONTROLADORES_BOTONES_IA, opcionesBotonesIa } from '../src/modulos/chatwoot-botones';
import { ControladorBotonesIa, OPCIONES_BOTONES_IA, type OpcionesBotonesIa } from '../src/modulos/chatwoot-botones/controlador-botones-ia';
import { corsConBotonesIa, origenChatwootDe } from '../src/modulos/chatwoot-botones/cors';
import { atajosDeLaBandeja } from '../src/modulos/chatwoot-botones/atajos-bandeja';
import { leerBandejasIa, lineasConIa } from '../src/modulos/chatwoot-botones/bandejas-ia';
import { leerInterruptores } from '../src/modulos/chatwoot-botones/interruptores';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';

/**
 * «IA de WhatsApp», el apagado general desde el menú de Chatwoot,
 * `GET/POST /api/chatwoot-botones/interruptores`, contra un Chatwoot HTTP falso en 127.0.0.1
 * (ninguna prueba sale a la red). Portado de abogados (`extensiones.test.ts`).
 *
 * Lo que se fija:
 * - la sesión se comprueba contra Chatwoot (`/api/v1/profile` con las cabeceras de la sesión): sin
 *   ella, con una que Chatwoot rechaza o de otra cuenta, 401; Chatwoot caído, 502;
 * - un agente ve el estado (200, `puedeCambiar: false`) y no lo cambia (403, sin tocar Chatwoot);
 * - apagar (administrador): bot desconectado de la bandeja, las `pending` de ESA bandeja pasan a
 *   `open` y al equipo 1; las de otras bandejas y las abiertas no se tocan; el estado se mide después;
 * - encender: bot conectado, nada se reabre; error de Chatwoot o Chatwoot que no cambia: 502;
 * - CORS solo para el origen de Chatwoot y solo en estas rutas; el resto del CRM, como estaba;
 * - `CRM_INTERRUPTORES_IA` mal escrita no tumba el CRM: queda sin líneas.
 * `CRM_BANDEJAS_IA` dice qué líneas tienen IA; un interruptor de otra bandeja se descarta y
 *   `GET /interruptores` la devuelve (`bandejasIa`) para las pestañas de Chatwoot.
 * Datos inventados ([EJEMPLO], .invalid).
 */

const TOKEN_CRM = 'token-admin-crm-de-prueba-0123456789';
const CHAT = 'https://chat.ejemplo.invalid';
const CRM = 'https://crm.ejemplo.invalid';
const SESION_ADMIN = { 'X-Cw-Access-Token': 'tok-admin', 'X-Cw-Client': 'cli-a', 'X-Cw-Uid': 'admin@ejemplo.invalid' };
const SESION_AGENTE = { 'X-Cw-Access-Token': 'tok-agente', 'X-Cw-Client': 'cli-b', 'X-Cw-Uid': 'asesora@ejemplo.invalid' };

interface Conv {
  id: number;
  inbox_id: number;
  status: string;
  team?: number;
}

let chatwoot: Server;
let urlChatwoot = '';
let bots: Record<string, number | null>;
/** el canal de la bandeja 1 en la lista de Chatwoot (la de pruebas, salvo en la prueba de «una sola con IA»). */
let canalDeLa1 = 'Channel::Api';
let convs: Conv[];
let peticiones: string[];
let perfiles: number;
let falla: { setBot?: number; perfil?: number; ignorarSetBot?: boolean };

function responder(res: import('node:http').ServerResponse, datos: unknown, codigo = 200): void {
  res.writeHead(codigo, { 'Content-Type': 'application/json' });
  res.end(datos === undefined ? '' : JSON.stringify(datos));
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
        perfiles++;
        if (falla.perfil) return responder(res, { error: 'caído' }, falla.perfil);
        const t = req.headers['access-token'];
        if (!req.headers.client || !req.headers.uid) return responder(res, { errors: ['no'] }, 401);
        if (t === 'tok-admin') return responder(res, { id: 5, available_name: 'Admin [EJEMPLO]', accounts: [{ id: 1, role: 'administrator' }] });
        if (t === 'tok-agente') return responder(res, { id: 9, available_name: 'Asesora [EJEMPLO]', accounts: [{ id: 1, role: 'agent' }] });
        if (t === 'tok-otra-cuenta') return responder(res, { id: 11, accounts: [{ id: 2, role: 'administrator' }] });
        return responder(res, { errors: ['Invalid'] }, 401);
      }
      if (req.headers['api-access-token'] !== TOKEN_CRM) return responder(res, { error: 'Invalid Access Token' }, 401);
      const r = url.pathname.replace('/api/v1/accounts/1', '');
      // la 1 («WhatsApp CRM») es la de pruebas (API de Chatwoot): no cuenta para «una sola línea con IA».
      if (r === '/inboxes' && metodo === 'GET') return responder(res, { payload: [{ id: 4, channel_type: 'Channel::Whatsapp' }, { id: 1, channel_type: canalDeLa1 }] });
      let m = /^\/inboxes\/(\d+)\/agent_bot$/.exec(r);
      if (m && metodo === 'GET') return responder(res, { agent_bot: bots[m[1]!] ? { id: bots[m[1]!], name: 'Agente IA CRM Negocio' } : {} });
      m = /^\/inboxes\/(\d+)\/set_agent_bot$/.exec(r);
      if (m && metodo === 'POST') {
        if (falla.setBot) return responder(res, { error: 'no' }, falla.setBot);
        if (!falla.ignorarSetBot) bots[m[1]!] = (cuerpo.agent_bot as number | null) ?? null;
        return responder(res, undefined);
      }
      if (r === '/conversations' && metodo === 'GET') {
        const estado = url.searchParams.get('status');
        const bandeja = Number(url.searchParams.get('inbox_id'));
        const payload = convs.filter((c) => c.status === estado && c.inbox_id === bandeja).slice(0, 25);
        return responder(res, { data: { meta: {}, payload } });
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
  bots = { '4': 1, '1': 1 };
  convs = [
    { id: 101, inbox_id: 4, status: 'pending' },
    { id: 102, inbox_id: 4, status: 'pending' },
    { id: 103, inbox_id: 4, status: 'open' },
    { id: 201, inbox_id: 1, status: 'pending' },
  ];
  peticiones = [];
  perfiles = 0;
  falla = {};
});

async function levantar(opciones: () => OpcionesBotonesIa, origen: string | null = CHAT): Promise<{ app: INestApplication; base: string }> {
  @Module({ controllers: CONTROLADORES_BOTONES_IA, providers: [{ provide: OPCIONES_BOTONES_IA, useFactory: opciones }] })
  class ModuloPrueba {}
  const app = await NestFactory.create(ModuloPrueba, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new FiltroErrores());
  app.enableCors(corsConBotonesIa({ origin: [CRM], allowedHeaders: ['Authorization', 'Content-Type', 'X-Cuenta-Id'], exposedHeaders: ['X-Solicitud-Id'] }, origen));
  await app.listen(0, '127.0.0.1');
  return { app, base: (await app.getUrl()).replace('[::1]', '127.0.0.1') };
}

const opcionesDePrueba = (): OpcionesBotonesIa => ({
  cuenta: { baseUrl: urlChatwoot, accountId: '1', token: TOKEN_CRM },
  lineas: leerInterruptores('4:1:WhatsApp +57 300 111 2222:1,1:1:WhatsApp CRM [EJEMPLO]'),
});

describe('interruptor general (servidor)', () => {
  let app: INestApplication;
  let base = '';

  before(async () => {
    ({ app, base } = await levantar(opcionesDePrueba));
  });
  after(async () => {
    await app.close();
  });

  const pedir = (metodo: string, ruta: string, cabeceras: Record<string, string> = {}, cuerpo?: unknown) =>
    fetch(`${base}/api/chatwoot-botones${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', ...cabeceras },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });

  it('las rutas son públicas para la guardia del CRM (la sesión es la de Chatwoot) y están registradas en AppModule', () => {
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorBotonesIa.prototype.estado), true);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorBotonesIa.prototype.cambiar), true);
    const controladores = Reflect.getMetadata('controllers', AppModule) as unknown[];
    assert.ok(controladores.includes(ControladorBotonesIa));
  });

  it('administrador con sesión válida: 200, el estado medido en Chatwoot y puedeCambiar', async () => {
    const r = await pedir('GET', '/interruptores', SESION_ADMIN);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), {
      puedeCambiar: true,
      lineas: [
        { bandeja: '4', nombre: 'WhatsApp +57 300 111 2222', encendido: true },
        { bandeja: '1', nombre: 'WhatsApp CRM [EJEMPLO]', encendido: true },
      ],
      bandejasIa: null,
      atajos: atajosDeLaBandeja(),
      bandeja: { orden: 'last_activity_at_desc', fichaAbierta: true, carpetas: 'apagado' }, // : lo propuesto, sin base
    });
    bots['4'] = null;
    const otra = (await (await pedir('GET', '/interruptores', SESION_ADMIN)).json()) as { lineas: { encendido: boolean }[] };
    assert.equal(otra.lineas[0]!.encendido, false, 'el estado no se recuerda: se pregunta cada vez');
  });

  it('sin sesión, con una que Chatwoot rechaza o de otra cuenta: 401 sin tocar nada', async () => {
    for (const cab of [{}, { 'X-Cw-Access-Token': 'tok-falso', 'X-Cw-Client': 'c', 'X-Cw-Uid': 'u@ejemplo.invalid' }, { ...SESION_ADMIN, 'X-Cw-Access-Token': 'tok-otra-cuenta' }, { 'X-Cw-Access-Token': 'tok-admin' }]) {
      const r = await pedir('GET', '/interruptores', cab);
      assert.equal(r.status, 401, JSON.stringify(cab));
      const p = await pedir('POST', '/interruptores/4', cab, { encendido: false });
      assert.equal(p.status, 401);
    }
    assert.equal(peticiones.filter((x) => !x.startsWith('GET /api/v1/profile')).length, 0);
    assert.equal(bots['4'], 1);
  });

  it('Chatwoot caído al comprobar la sesión: 502', async () => {
    falla.perfil = 500;
    const r = await pedir('GET', '/interruptores', SESION_ADMIN);
    assert.equal(r.status, 502);
  });

  it('agente: ve el estado (200, puedeCambiar false) y no puede cambiarlo (403, Chatwoot intacto)', async () => {
    const r = await pedir('GET', '/interruptores', SESION_AGENTE);
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { puedeCambiar: boolean }).puedeCambiar, false);
    peticiones = [];
    const p = await pedir('POST', '/interruptores/4', SESION_AGENTE, { encendido: false });
    assert.equal(p.status, 403);
    assert.deepEqual(peticiones.filter((x) => !x.startsWith('GET /api/v1/profile')), []);
    assert.equal(bots['4'], 1);
    assert.equal(convs.find((c) => c.id === 101)!.status, 'pending');
  });

  it('apagar: desconecta el bot, las pending de ESA bandeja pasan a open y al equipo 1; las demás no se tocan', async () => {
    const r = await pedir('POST', '/interruptores/4', SESION_ADMIN, { encendido: false });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { bandeja: '4', nombre: 'WhatsApp +57 300 111 2222', encendido: false, abiertas: 2, apagadas: [] });
    assert.equal(bots['4'], null);
    assert.equal(bots['1'], 1, 'la otra bandeja sigue con el bot');
    assert.deepEqual(convs.map((c) => [c.id, c.status, c.team ?? null]), [
      [101, 'open', 1],
      [102, 'open', 1],
      [103, 'open', null],
      [201, 'pending', null],
    ]);
    assert.ok(peticiones.includes('POST /api/v1/accounts/1/inboxes/4/set_agent_bot'));
  });

  it('encender una línea apaga antes la otra de WhatsApp que tenía la IA (una sola a la vez)', async () => {
    canalDeLa1 = 'Channel::Whatsapp';
    try {
      bots['4'] = null;
      bots['1'] = 1;
      const r = await pedir('POST', '/interruptores/4', SESION_ADMIN, { encendido: true });
      assert.equal(r.status, 200);
      assert.deepEqual(((await r.json()) as { apagadas: string[] }).apagadas, ['1']);
      assert.deepEqual([bots['4'], bots['1']], [1, null]);
    } finally {
      canalDeLa1 = 'Channel::Api';
      bots['1'] = 1;
    }
  });

  it('encender: conecta el bot y no reabre ni asigna nada', async () => {
    bots['4'] = null;
    const r = await pedir('POST', '/interruptores/4', SESION_ADMIN, { encendido: true });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { bandeja: '4', nombre: 'WhatsApp +57 300 111 2222', encendido: true, abiertas: 0, apagadas: [] });
    assert.equal(bots['4'], 1);
    assert.equal(bots['1'], 1, 'la de pruebas sigue con la IA');
    assert.equal(peticiones.filter((x) => x.includes('toggle_status') || x.includes('assignments')).length, 0);
    assert.equal(convs.find((c) => c.id === 101)!.status, 'pending');
  });

  it('error de Chatwoot al cambiar, o Chatwoot que no cambia: 502 con el motivo', async () => {
    falla.setBot = 500;
    const r = await pedir('POST', '/interruptores/4', SESION_ADMIN, { encendido: false });
    assert.equal(r.status, 502);
    assert.match(((await r.json()) as { mensaje: string }).mensaje, /set_agent_bot respondió 500/);
    falla = { ignorarSetBot: true };
    const r2 = await pedir('POST', '/interruptores/4', SESION_ADMIN, { encendido: false });
    assert.equal(r2.status, 502);
    assert.match(((await r2.json()) as { mensaje: string }).mensaje, /no quedó apagado/);
  });

  it('bandeja sin interruptor: 404; sin «encendido» booleano: 422', async () => {
    assert.equal((await pedir('POST', '/interruptores/9', SESION_ADMIN, { encendido: false })).status, 404);
    assert.equal((await pedir('POST', '/interruptores/4', SESION_ADMIN, { encendido: 'no' })).status, 422);
    assert.equal((await pedir('POST', '/interruptores/4', SESION_ADMIN, {})).status, 422);
    assert.equal(bots['4'], 1);
  });

  it('la sesión verificada se recuerda un minuto: no se pregunta a Chatwoot en cada clic', async () => {
    await pedir('GET', '/interruptores', SESION_ADMIN);
    await pedir('GET', '/interruptores', SESION_ADMIN);
    assert.equal(perfiles, 1);
  });

  it('CORS: solo el origen de Chatwoot, solo en estas rutas, con las cabeceras X-Cw-* y sin cookies', async () => {
    const pre = (ruta: string, origen: string) =>
      fetch(`${base}${ruta}`, { method: 'OPTIONS', headers: { Origin: origen, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-cw-access-token,x-cw-client,x-cw-uid' } });
    const bien = await pre('/api/chatwoot-botones/interruptores/4', CHAT);
    assert.equal(bien.status, 204);
    assert.equal(bien.headers.get('access-control-allow-origin'), CHAT);
    assert.match(bien.headers.get('access-control-allow-headers') ?? '', /X-Cw-Access-Token/);
    assert.equal(bien.headers.get('access-control-allow-credentials'), null);
    assert.equal((await pre('/api/chatwoot-botones/interruptores', 'https://otro.ejemplo.invalid')).headers.get('access-control-allow-origin'), null);
    assert.equal((await pre('/api/sesion', CHAT)).headers.get('access-control-allow-origin'), null, 'el resto del CRM no acepta el origen de Chatwoot');
    const crm = await pre('/api/sesion', CRM);
    assert.equal(crm.headers.get('access-control-allow-origin'), CRM, 'el CORS de siempre sigue igual');
    assert.doesNotMatch(crm.headers.get('access-control-allow-headers') ?? '', /X-Cw/);
  });
});

describe('configuración', () => {
  it('leerInterruptores: bandeja:bot:nombre[:equipo]; mal escrita o repetida, lanza', () => {
    assert.deepEqual(leerInterruptores(''), []);
    assert.deepEqual(leerInterruptores(undefined), []);
    assert.deepEqual(leerInterruptores(' 4:1:WhatsApp +57 300 111 2222:1 , 1:1:Pruebas '), [
      { bandeja: '4', botId: 1, nombre: 'WhatsApp +57 300 111 2222', equipo: 1 },
      { bandeja: '1', botId: 1, nombre: 'Pruebas' },
    ]);
    assert.throws(() => leerInterruptores('4:WhatsApp'), /no es «bandeja:bot:nombre\[:equipo\]»/);
    assert.throws(() => leerInterruptores('4:1:A,4:1:B'), /dos veces/);
  });

  it('CRM_INTERRUPTORES_IA mal escrita no tumba el CRM: el interruptor queda sin líneas', () => {
    const o = opcionesBotonesIa({ url: 'http://chatwoot:3000', token: 't', cuentaId: '1', inboxId: null, equipoRecepcionId: null }, { CRM_INTERRUPTORES_IA: 'basura' });
    assert.deepEqual(o.lineas, []);
    assert.deepEqual(o.cuenta, { baseUrl: 'http://chatwoot:3000', accountId: '1', token: 't' });
    assert.equal(opcionesBotonesIa(null, {}).cuenta, null);
  });

  it('leerBandejasIa: lista de ids sin repetir y en orden; vacía, null; mal escrita, lanza', () => {
    assert.equal(leerBandejasIa(undefined), null);
    assert.equal(leerBandejasIa('  '), null);
    assert.deepEqual(leerBandejasIa(' 6, 5 ,6'), ['5', '6']);
    assert.deepEqual(leerBandejasIa('06'), ['6']);
    for (const malo of ['5;6', '5,,6', 'cuatro', '0', '5, x', '1234567']) assert.throws(() => leerBandejasIa(malo), /CRM_BANDEJAS_IA debe ser una lista/, malo);
  });

  it('la IA solo en la línea con IA (y la de pruebas): el interruptor de otra línea se descarta y se dice en el registro', () => {
    const errores: string[] = [];
    const registro = { error: (m: string) => void errores.push(m) };
    const r = lineasConIa({ CRM_BANDEJAS_IA: '5,6', CRM_INTERRUPTORES_IA: '4:1:WhatsApp +57 300 111 2222:1,6:1:WhatsApp +57 304 333 4444:1' }, registro);
    assert.deepEqual(r.bandejasIa, ['5', '6']);
    assert.deepEqual(r.interruptores, [{ bandeja: '6', botId: 1, nombre: 'WhatsApp +57 304 333 4444', equipo: 1 }]);
    assert.equal(errores.length, 1);
    assert.match(errores[0]!, /la bandeja 4, que no está en CRM_BANDEJAS_IA \(5,6\): sin interruptor/);
    // Lo habitual: la línea con IA sola en el interruptor, sin avisos.
    errores.length = 0;
    const prod = lineasConIa({ CRM_BANDEJAS_IA: '5,6', CRM_INTERRUPTORES_IA: '6:1:WhatsApp +57 304 333 4444:1' }, registro);
    assert.deepEqual(prod.interruptores.map((l) => l.bandeja), ['6']);
    assert.deepEqual(errores, []);
  });

  it('sin CRM_BANDEJAS_IA no se restringe nada (como antes); mal escrita, ninguna línea con IA ni interruptor', () => {
    const errores: string[] = [];
    const registro = { error: (m: string) => void errores.push(m) };
    const sin = lineasConIa({ CRM_INTERRUPTORES_IA: '4:1:A,6:1:B' }, registro);
    assert.equal(sin.bandejasIa, null);
    assert.deepEqual(sin.interruptores.map((l) => l.bandeja), ['4', '6']);
    assert.deepEqual(errores, []);
    const mal = lineasConIa({ CRM_BANDEJAS_IA: '5;6', CRM_INTERRUPTORES_IA: '6:1:B' }, registro);
    assert.deepEqual(mal.bandejasIa, []);
    assert.deepEqual(mal.interruptores, []);
    assert.match(errores.join(' | '), /ninguna bandeja tiene IA para el CRM/);
    // opcionesBotonesIa usa lo mismo.
    const o = opcionesBotonesIa(null, { CRM_BANDEJAS_IA: '5,6', CRM_INTERRUPTORES_IA: '4:1:A:1,6:1:B:1' });
    assert.deepEqual(o.bandejasIa, ['5', '6']);
    assert.deepEqual(o.lineas.map((l) => l.bandeja), ['6']);
    assert.equal(opcionesBotonesIa(null, {}).bandejasIa, null);
  });

  it('GET /interruptores devuelve las bandejas con IA (las pestañas de Chatwoot las usan)', async () => {
    const { app, base } = await levantar(() => ({
      cuenta: { baseUrl: urlChatwoot, accountId: '1', token: TOKEN_CRM },
      lineas: leerInterruptores('6:1:WhatsApp +57 304 333 4444:1'),
      bandejasIa: ['5', '6'],
    }));
    bots['6'] = 1;
    try {
      const r = await fetch(`${base}/api/chatwoot-botones/interruptores`, { headers: SESION_AGENTE });
      assert.equal(r.status, 200);
      const cuerpo = (await r.json()) as Record<string, unknown>;
      assert.deepEqual({ ...cuerpo, atajos: undefined, bandeja: undefined }, { puedeCambiar: false, lineas: [{ bandeja: '6', nombre: 'WhatsApp +57 304 333 4444', encendido: true }], bandejasIa: ['5', '6'], atajos: undefined, bandeja: undefined });
      assert.deepEqual(cuerpo.atajos, atajosDeLaBandeja(), 'los atajos de la bandeja van con el estado');
      assert.equal((await fetch(`${base}/api/chatwoot-botones/interruptores/4`, { method: 'POST', headers: { ...SESION_ADMIN, 'Content-Type': 'application/json' }, body: '{"encendido":true}' })).status, 404, 'la línea A ya no tiene interruptor');
      assert.equal(bots['4'], 1, 'no se tocó la bandeja 4');
    } finally {
      await app.close();
    }
  });

  it('atajos propuestos: comportamiento siempre; la temperatura solo con CRM_ETIQUETAS_TEMPERATURA=encendido', () => {
    const id = (a: { tipo: string; etiqueta?: string; clave: string }) => (a.tipo === 'etiqueta' ? a.etiqueta : a.clave);
    const apagada = atajosDeLaBandeja({ CRM_ETIQUETAS_TEMPERATURA: 'apagado' });
    assert.deepEqual(apagada.map(id), ['sin-responder', 'pendientes-gestion', 'pago-por-verificar', 'agendar-asesoria', 'cita-agendada', 'agenda-asesora', 'pide-humano', 'abiertas', 'resueltas']);
    assert.deepEqual(atajosDeLaBandeja({}).map(id), apagada.map(id), 'sin la variable, apagada');
    const encendida = atajosDeLaBandeja({ CRM_ETIQUETAS_TEMPERATURA: 'encendido' });
    assert.deepEqual(encendida.map(id), ['sin-responder', 'pendientes-gestion', 'pago-por-verificar', 'agendar-asesoria', 'cita-agendada', 'calientes-sin-agendar', 'caliente', 'agenda-asesora', 'pide-humano', 'abiertas', 'resueltas', 'tibio', 'frio']);
    assert.deepEqual(encendida.map((a) => a.nombre), ['Sin responder', 'Pendientes de gestión', 'Pagos por validar', 'Agendó con la IA', 'Agendó una asesora', 'Calientes sin agendar', 'Calientes', 'Agenda una asesora', 'Pide una persona', 'Abiertas', 'Resueltas', 'Tibios', 'Fríos']);
    for (const a of encendida) {
      if (a.etiqueta) assert.match(a.etiqueta, /^[a-z0-9_-]+$/, 'como la guarda Chatwoot');
      assert.ok(a.titulo.length > 10 && !/[`_]|label|status|pending/i.test(a.titulo), `sin jerga: ${a.titulo}`);
    }
    // Copias: quien la recibe no cambia el catálogo.
    encendida[0]!.nombre = 'otro';
    assert.equal(atajosDeLaBandeja({ CRM_ETIQUETAS_TEMPERATURA: 'encendido' })[0]!.nombre, 'Sin responder');
  });

  it('CRM_CHATWOOT_ORIGEN: solo un origen exacto (sin ruta ni barra final)', () => {
    assert.equal(origenChatwootDe({ CRM_CHATWOOT_ORIGEN: 'https://chat.ejemplo.test' }), 'https://chat.ejemplo.test');
    for (const malo of ['', 'chat.ejemplo.invalid', 'https://chat.ejemplo.invalid/', 'https://chat.ejemplo.invalid/app', '*']) {
      assert.equal(origenChatwootDe({ CRM_CHATWOOT_ORIGEN: malo }), null, malo);
    }
  });

  it('sin Chatwoot configurado en el CRM: 502, sin llamar a nadie', async () => {
    const { app, base } = await levantar(() => ({ cuenta: null, lineas: leerInterruptores('4:1:X') }));
    try {
      const r = await fetch(`${base}/api/chatwoot-botones/interruptores`, { headers: SESION_ADMIN });
      assert.equal(r.status, 502);
    } finally {
      await app.close();
    }
  });
});
