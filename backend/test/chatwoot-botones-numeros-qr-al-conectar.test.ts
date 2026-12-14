import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CONTROLADORES_BOTONES_IA } from '../src/modulos/chatwoot-botones';
import { OPCIONES_BOTONES_IA } from '../src/modulos/chatwoot-botones/controlador-botones-ia';
import {
  ControladorNumerosQr,
  minutosAbandono,
  OPCIONES_NUMEROS_QR,
  opcionesNumerosQr,
  type OpcionesNumerosQr,
} from '../src/modulos/chatwoot-botones/numeros-qr';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { auditoriaDe, baseConTransaccion, crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * la bandeja de Chatwoot de un número por QR nace SOLO cuando el número queda conectado (`open`), y un
 * número que no se conecta se borra (al momento con «Cancelar», solo a los N minutos). Lo que se fija:
 * - crear manda a Evolution `chatwootAutoCreate: false` con el nombre elegido: Chatwoot no recibe ninguna bandeja;
 * - conectar → UNA sola bandeja con ese nombre y el webhook de la instancia (`POST /chatwoot/set/:i`, autoCreate true),
 *   aunque el QR, la lista y el vigilante lo vean a la vez; el vigilante la crea si se cerró el panel al escanear;
 * - abandonar → a los N minutos (30 por defecto) el vigilante borra la instancia; antes, no; con 0, nunca. Una instancia
 *   de antes del arreglo con bandeja vacía (como «WhatsApp QR · Prueba», bandeja 7) se va con su bandeja; con
 *   conversaciones, no se toca y no se borra ningún contacto;
 * - cancelar → se borra al momento (auditado); un número que ya se conectó es un 409 y no se toca;
 * - una línea ya conectada (como la LINEA Ventas, bandeja 8) o que se conectó alguna vez no se toca nunca;
 * - el vigilante no corre en el worker; `CRM_NUMEROS_QR_ABANDONO_MIN` mal escrita usa 30.
 * Ninguna prueba sale a la red: Chatwoot y Evolution son servidores falsos en 127.0.0.1. Datos inventados ([EJEMPLO]).
 */

const API_KEY = 'evolution-clave-de-prueba-NO-DEBE-SALIR-0123456789';
const TOKEN_CW_EVOLUTION = 'token-chatwoot-de-evolution-NO-DEBE-SALIR-0123456789';
const TOKEN_CRM = 'token-admin-crm-de-prueba-0123456789';
const CW_DESDE_EVOLUTION = 'http://chatwoot-negocio-rails:3000';
const SERVER_URL = 'https://evo.ejemplo.invalid';
const QR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const MIN = 60_000;

/** Conectada desde antes del arreglo, con su bandeja 8 y conversaciones (la LINEA Ventas). */
const QR_VENTAS = 'qr-0000000000000aaa';
/** De antes del arreglo, nunca conectada, con su bandeja 7 vacía («WhatsApp QR · Prueba»). */
const PRUEBA = 'qr-0000000000000bbb';
/** Se conectó alguna vez y ahora está desconectada (con su bandeja). */
const VIEJA = 'qr-0000000000000ccc';

const sesion = (token: string) => ({ 'X-Cw-Access-Token': token, 'X-Cw-Client': 'cli', 'X-Cw-Uid': `${token}@ejemplo.invalid` });
const ADMIN_7 = sesion('tok-admin-7');
const ADMIN_8 = sesion('tok-admin-8');
const AGENTE = sesion('tok-agente');

// ── Chatwoot falso ──────────────────────────────────────────────────────────────────────────────────────────────────

interface Bandeja {
  id: number;
  name: string;
  channel_type: string;
  webhook_url?: string;
}

interface ChatwootFalso {
  url: string;
  peticiones: string[];
  bandejas: Bandeja[];
  conversaciones: { id: number; inbox_id: number; contacto: number }[];
  siguienteId: number;
  cerrar(): Promise<void>;
}

async function chatwootFalso(): Promise<ChatwootFalso> {
  const estado = { peticiones: [] as string[], bandejas: [] as Bandeja[], conversaciones: [] as ChatwootFalso['conversaciones'], siguienteId: 30 };
  const servidor: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x');
    estado.peticiones.push(`${req.method} ${url.pathname}`);
    const responder = (codigo: number, datos: unknown) => {
      res.writeHead(codigo, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(datos));
    };
    if (url.pathname === '/api/v1/profile') {
      const t = String(req.headers['access-token'] ?? '');
      if (t === 'tok-admin-7') return responder(200, { id: 7, accounts: [{ id: 1, role: 'administrator' }] });
      if (t === 'tok-admin-8') return responder(200, { id: 8, accounts: [{ id: 1, role: 'administrator' }] });
      if (t === 'tok-agente') return responder(200, { id: 9, accounts: [{ id: 1, role: 'agent' }] });
      return responder(401, { errors: ['Invalid'] });
    }
    if (!url.pathname.startsWith('/api/v1/accounts/1/')) return responder(404, {});
    if (req.headers['api-access-token'] !== TOKEN_CRM) return responder(401, { error: 'Invalid Access Token' });
    const ruta = url.pathname.slice('/api/v1/accounts/1'.length);
    if (req.method === 'GET' && ruta === '/inboxes') return responder(200, { payload: estado.bandejas });
    if (req.method === 'GET' && ruta === '/conversations') {
      const todas = estado.conversaciones.filter((c) => c.inbox_id === Number(url.searchParams.get('inbox_id')));
      const conv = todas.map((c) => ({ id: c.id, inbox_id: c.inbox_id, meta: { sender: { id: c.contacto } } }));
      return responder(200, { data: { meta: { all_count: todas.length }, payload: conv } });
    }
    const m = /^\/inboxes\/(\d+)$/.exec(ruta);
    if (req.method === 'DELETE' && m) {
      const id = Number(m[1]);
      if (!estado.bandejas.some((b) => b.id === id)) return responder(404, { error: 'no existe' });
      estado.bandejas = estado.bandejas.filter((b) => b.id !== id);
      return responder(200, { message: 'Inbox deletion has been initiated' });
    }
    responder(404, { error: 'no existe' });
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  return Object.assign(estado, {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    cerrar: () => new Promise<void>((listo) => servidor.close(() => listo())),
  });
}

// ── Evolution falso (lo que hace el código de producción, citado en numeros-qr.ts) ───────────────────────────────────

interface InstanciaFalsa {
  estado: 'open' | 'connecting' | 'close';
  ownerJid: string | null;
  nameInbox: string;
  createdAt: string;
}

interface EvolutionFalso {
  url: string;
  peticiones: { metodo: string; ruta: string; cuerpo: any }[];
  instancias: Map<string, InstanciaFalsa>;
  cerrar(): Promise<void>;
}

async function evolutionFalso(cw: ChatwootFalso): Promise<EvolutionFalso> {
  const estado = { peticiones: [] as EvolutionFalso['peticiones'], instancias: new Map<string, InstanciaFalsa>() };
  const servidor: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let crudo = '';
    req.on('data', (c) => (crudo += c));
    req.on('end', async () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const cuerpo = crudo ? JSON.parse(crudo) : undefined;
      estado.peticiones.push({ metodo: req.method ?? '', ruta: url.pathname, cuerpo });
      const responder = (codigo: number, datos: unknown) => {
        res.writeHead(codigo, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(datos));
      };
      const error = (codigo: number, mensaje: string) => responder(codigo, { status: codigo, error: 'Error', response: { message: [mensaje] } });
      const m = /^\/(instance\/connect|instance\/connectionState|instance\/logout|instance\/delete|chatwoot\/set)\/([^/]+)$/.exec(url.pathname);
      if (m && !estado.instancias.has(m[2]!)) return error(404, `The "${m[2]}" instance does not exist`);
      if (req.headers.apikey !== API_KEY) return error(401, 'Unauthorized');
      if (req.method === 'GET' && url.pathname === '/instance/fetchInstances') {
        return responder(
          200,
          [...estado.instancias].map(([name, i]) => ({ name, connectionStatus: i.estado, ownerJid: i.ownerJid, createdAt: i.createdAt, Chatwoot: { nameInbox: i.nameInbox, token: TOKEN_CW_EVOLUTION } })),
        );
      }
      if (req.method === 'POST' && url.pathname === '/instance/create') {
        // IC#L231-L248 → CS#L113-L131: con chatwootAutoCreate false solo se guarda la configuración.
        estado.instancias.set(cuerpo.instanceName, { estado: 'connecting', ownerJid: null, nameInbox: cuerpo.chatwootNameInbox, createdAt: new Date().toISOString() });
        if (cuerpo.chatwootAutoCreate !== false) crearBandeja(cuerpo.instanceName, cuerpo.chatwootNameInbox);
        return responder(201, { instance: { instanceName: cuerpo.instanceName, status: 'connecting' }, hash: 'clave' });
      }
      if (!m) return error(404, 'Not Found');
      const nombre = m[2]!;
      const i = estado.instancias.get(nombre)!;
      if (req.method === 'POST' && m[1] === 'chatwoot/set') {
        // Un poco de espera, como el viaje real a Chatwoot: deja ver si el CRM llama dos veces a la vez.
        await new Promise((r) => setTimeout(r, 50));
        i.nameInbox = cuerpo.nameInbox;
        if (cuerpo.autoCreate) crearBandeja(nombre, cuerpo.nameInbox);
        return responder(201, { ...cuerpo, webhook_url: `${SERVER_URL}/chatwoot/webhook/${nombre}` });
      }
      if (req.method === 'GET' && m[1] === 'instance/connectionState') return responder(200, { instance: { instanceName: nombre, state: i.estado } });
      if (req.method === 'GET' && m[1] === 'instance/connect') {
        if (i.estado === 'open') return responder(200, { instance: { instanceName: nombre, state: 'open' } });
        i.estado = 'connecting';
        return responder(200, { pairingCode: null, code: '2@x', base64: QR, count: 1 });
      }
      if (req.method === 'DELETE' && m[1] === 'instance/logout') {
        if (i.estado === 'close') return error(400, `The "${nombre}" instance is not connected`);
        i.estado = 'close';
        return responder(200, { status: 'SUCCESS', error: false, response: { message: 'Instance logged out' } });
      }
      if (req.method === 'DELETE' && m[1] === 'instance/delete') {
        estado.instancias.delete(nombre);
        return responder(200, { status: 'SUCCESS', error: false, response: { message: 'Instance deleted' } });
      }
      error(404, 'Not Found');
    });
  });
  /** CS#L184-L222: si ya hay una bandeja con ese nombre exacto se engancha a ella; si no, crea una `Channel::Api` con el webhook. */
  function crearBandeja(instancia: string, nombre: string): void {
    if (cw.bandejas.some((b) => b.name === nombre)) return;
    cw.bandejas.push({ id: cw.siguienteId++, name: nombre, channel_type: 'Channel::Api', webhook_url: `${SERVER_URL}/chatwoot/webhook/${instancia}` });
  }
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  return Object.assign(estado, {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    cerrar: () => new Promise<void>((listo) => servidor.close(() => listo())),
  });
}

// ── Escenario ───────────────────────────────────────────────────────────────────────────────────────────────────────

let pg: PGlite;
let chatwoot: ChatwootFalso;
let evolution: EvolutionFalso;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  await crearCuenta(pg);
  chatwoot = await chatwootFalso();
  evolution = await evolutionFalso(chatwoot);
});

after(async () => {
  await chatwoot.cerrar();
  await evolution.cerrar();
  await pg.close();
});

const hace = (minutos: number) => new Date(Date.now() - minutos * MIN).toISOString();

beforeEach(async () => {
  olvidarSesionesChatwoot();
  await pg.query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_no_update`);
  await pg.query(`DELETE FROM auditoria`);
  await pg.query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_no_update`);
  chatwoot.peticiones.length = 0;
  chatwoot.siguienteId = 30;
  chatwoot.bandejas = [
    { id: 4, name: 'WhatsApp +57 300 [EJEMPLO]', channel_type: 'Channel::Whatsapp' },
    { id: 7, name: 'WhatsApp QR · Prueba [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: `${SERVER_URL}/chatwoot/webhook/${PRUEBA}` },
    { id: 8, name: 'WhatsApp · LINEA Ventas [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: `${SERVER_URL}/chatwoot/webhook/${QR_VENTAS}` },
    { id: 9, name: 'WhatsApp · Vieja [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: `${SERVER_URL}/chatwoot/webhook/${VIEJA}` },
  ];
  chatwoot.conversaciones = [
    { id: 1, inbox_id: 8, contacto: 101 },
    { id: 2, inbox_id: 9, contacto: 102 },
  ];
  evolution.peticiones.length = 0;
  evolution.instancias = new Map<string, InstanciaFalsa>([
    [QR_VENTAS, { estado: 'open', ownerJid: '573001112233@s.whatsapp.net', nameInbox: 'WhatsApp · LINEA Ventas [EJEMPLO]', createdAt: hace(60 * 24 * 6) }],
    [PRUEBA, { estado: 'connecting', ownerJid: null, nameInbox: 'WhatsApp QR · Prueba [EJEMPLO]', createdAt: hace(60 * 24 * 13) }],
    [VIEJA, { estado: 'close', ownerJid: '573009998877@s.whatsapp.net', nameInbox: 'WhatsApp · Vieja [EJEMPLO]', createdAt: hace(60 * 24 * 10) }],
  ]);
});

function opcionesDePrueba(cambios: Partial<OpcionesNumerosQr> = {}): OpcionesNumerosQr {
  return {
    activo: true,
    cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM },
    usuarios: [7],
    evolution: { url: evolution.url, apiKey: API_KEY, chatwootToken: TOKEN_CW_EVOLUTION, chatwootUrl: CW_DESDE_EVOLUTION },
    abandonoMin: 30,
    // El vigilante de verdad (setInterval) no corre en las pruebas: se llama a `vigilar()` a mano.
    vigilante: false,
    ...cambios,
  };
}

async function levantar(opciones: OpcionesNumerosQr = opcionesDePrueba()): Promise<{ app: INestApplication; base: string; ctl: ControladorNumerosQr }> {
  const db = baseConTransaccion(pg);
  @Module({
    controllers: CONTROLADORES_BOTONES_IA,
    providers: [
      { provide: OPCIONES_BOTONES_IA, useValue: { cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM }, lineas: [] } },
      { provide: OPCIONES_NUMEROS_QR, useValue: opciones },
      { provide: BaseDatos, useValue: db },
      { provide: Auditor, useFactory: () => new Auditor(db as never) },
      { provide: SincronizadorChatwoot, useValue: { estado: () => ({ ultimaSincronizacion: new Date().toISOString() }), todas: () => [] } },
    ],
  })
  class ModuloPrueba {}
  const app = await NestFactory.create(ModuloPrueba, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new FiltroErrores());
  await app.listen(0, '127.0.0.1');
  return { app, base: (await app.getUrl()).replace('[::1]', '127.0.0.1'), ctl: app.get(ControladorNumerosQr) };
}

async function pedir(base: string, metodo: string, ruta: string, cabeceras: Record<string, string> = {}, cuerpo?: unknown) {
  const r = await fetch(`${base}/api/chatwoot-botones/numeros-qr${ruta}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', ...cabeceras },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await r.text();
  return { status: r.status, cache: r.headers.get('cache-control'), texto, json: (texto ? JSON.parse(texto) : null) as any };
}

const llamadas = (prefijo: string) => evolution.peticiones.filter((p) => `${p.metodo} ${p.ruta}`.startsWith(prefijo));
const bandejasCon = (nombre: string) => chatwoot.bandejas.filter((b) => b.name === nombre);
/** Lo que se hizo sobre una instancia (cualquier ruta que la nombre), sin las lecturas. */
const tocada = (instancia: string) => evolution.peticiones.filter((p) => p.ruta.endsWith(`/${instancia}`) && p.metodo !== 'GET');

/** El administrador crea un número con el panel; devuelve la instancia. */
async function crearNumero(base: string, nombre: string): Promise<string> {
  const r = await pedir(base, 'POST', '', ADMIN_7, { nombre });
  assert.equal(r.status, 201, r.texto);
  return r.json.instancia as string;
}

/** La persona escanea y WhatsApp vincula: Evolution escribe `ownerJid` y queda `open` (whatsapp.baileys.service.ts#L490-L498). */
function conectar(instancia: string): void {
  const i = evolution.instancias.get(instancia)!;
  i.estado = 'open';
  i.ownerJid = '573005554433@s.whatsapp.net';
}

describe('opciones', () => {
  it('la ruta cancelar es pública para la guardia del CRM (la sesión es la de Chatwoot)', () => {
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorNumerosQr.prototype.cancelar), true);
  });

  it('CRM_NUMEROS_QR_ABANDONO_MIN: 30 por defecto, 0/apagado = nunca, de 15 a 1440; lo demás, 30', () => {
    assert.equal(minutosAbandono(undefined), 30);
    assert.equal(minutosAbandono(' '), 30);
    assert.equal(minutosAbandono('0'), 0);
    assert.equal(minutosAbandono('Apagado'), 0);
    assert.equal(minutosAbandono('15'), 15);
    assert.equal(minutosAbandono('1440'), 1440);
    const errores: string[] = [];
    for (const malo of ['5', '1441', 'media hora', '30.5', '-30']) assert.equal(minutosAbandono(malo, { error: (t: string) => errores.push(t) } as never), 30, malo);
    assert.equal(errores.length, 5, 'cada valor mal escrito queda en el log');
  });

  it('el vigilante corre en la API y no en el worker', () => {
    const cw = { url: 'http://chatwoot.invalid', token: 't', cuentaId: '1', inboxId: null, equipoRecepcionId: null } as never;
    const env = { CRM_NUMEROS_QR: 'encendido', EVOLUTION_URL: 'http://evolution-api:8080', EVOLUTION_API_KEY: API_KEY, EVOLUTION_CHATWOOT_TOKEN: TOKEN_CW_EVOLUTION, EVOLUTION_CHATWOOT_URL: CW_DESDE_EVOLUTION };
    const api = opcionesNumerosQr(cw, env);
    assert.equal(api.vigilante, true);
    assert.equal(api.abandonoMin, 30);
    assert.equal(opcionesNumerosQr(cw, { ...env, MODO_PROCESO: 'worker' }).vigilante, false);
    assert.equal(opcionesNumerosQr(cw, { ...env, CRM_NUMEROS_QR_ABANDONO_MIN: '45' }).abandonoMin, 45);
  });
});

describe('la bandeja nace al conectar', () => {
  let app: INestApplication;
  let base = '';
  let ctl: ControladorNumerosQr;
  before(async () => {
    ({ app, base, ctl } = await levantar());
  });
  after(async () => {
    await app.close();
  });

  it('crear: Evolution recibe chatwootAutoCreate false con el nombre, y en Chatwoot no aparece ninguna bandeja', async () => {
    const antes = chatwoot.bandejas.length;
    const instancia = await crearNumero(base, 'WhatsApp · Ejemplo [EJEMPLO]');
    const creada = llamadas('POST /instance/create')[0]!;
    assert.equal(creada.cuerpo.chatwootAutoCreate, false);
    assert.equal(creada.cuerpo.chatwootNameInbox, 'WhatsApp · Ejemplo [EJEMPLO]');
    assert.equal(chatwoot.bandejas.length, antes, 'ninguna bandeja nueva');
    // Mientras no se conecte, ni el QR ni la lista ni el vigilante la crean.
    assert.equal((await pedir(base, 'GET', `/${instancia}/qr`, ADMIN_7)).json.estado, 'connecting');
    const lista = await pedir(base, 'GET', '', ADMIN_7);
    assert.deepEqual(lista.json.numeros.find((n: any) => n.instancia === instancia), {
      instancia,
      nombre: 'WhatsApp · Ejemplo [EJEMPLO]',
      bandejaId: null,
      estado: 'connecting',
      numero: null,
      perfil: null,
    });
    // (El vigilante, de paso, borra la de prueba de hace 13 días: eso se prueba abajo.)
    await ctl.vigilar(Date.parse(evolution.instancias.get(instancia)!.createdAt) + MIN);
    assert.deepEqual(llamadas('POST /chatwoot/set'), []);
    assert.deepEqual(bandejasCon('WhatsApp · Ejemplo [EJEMPLO]'), []);
    assert.ok(chatwoot.bandejas.every((b) => b.id < 30), 'ninguna bandeja nueva');
    assert.ok(evolution.instancias.has(instancia), 'recién creada: no se borra');
  });

  it('conectar: el QR ve `open` y se crea UNA sola bandeja con el nombre y el webhook de la instancia', async () => {
    const instancia = await crearNumero(base, 'WhatsApp · Sede norte [EJEMPLO]');
    conectar(instancia);
    // El panel pide el QR y la lista a la vez, y el vigilante pasa en ese momento.
    const [q1, q2, l1] = await Promise.all([pedir(base, 'GET', `/${instancia}/qr`, ADMIN_7), pedir(base, 'GET', `/${instancia}/qr`, ADMIN_7), pedir(base, 'GET', '', ADMIN_7), ctl.vigilar()]);
    assert.deepEqual(q1.json, { estado: 'open', qr: null });
    assert.deepEqual(q2.json, { estado: 'open', qr: null });
    assert.equal(l1.status, 200);
    await pedir(base, 'GET', `/${instancia}/qr`, ADMIN_7);
    await ctl.vigilar();
    const sets = llamadas('POST /chatwoot/set');
    assert.equal(sets.length, 1, 'una sola llamada a Evolution');
    assert.equal(sets[0]!.ruta, `/chatwoot/set/${instancia}`);
    assert.deepEqual(sets[0]!.cuerpo, {
      enabled: true,
      accountId: '1',
      token: TOKEN_CW_EVOLUTION,
      url: CW_DESDE_EVOLUTION,
      signMsg: false,
      reopenConversation: true,
      conversationPending: false,
      importContacts: false,
      importMessages: false,
      mergeBrazilContacts: false,
      nameInbox: 'WhatsApp · Sede norte [EJEMPLO]',
      autoCreate: true,
      organization: 'Negocio Ejemplo',
    });
    const nuevas = bandejasCon('WhatsApp · Sede norte [EJEMPLO]');
    assert.equal(nuevas.length, 1, 'una sola bandeja');
    assert.equal(nuevas[0]!.webhook_url, `${SERVER_URL}/chatwoot/webhook/${instancia}`);
    const lista = await pedir(base, 'GET', '', ADMIN_7);
    assert.equal(lista.json.numeros.find((n: any) => n.instancia === instancia).bandejaId, nuevas[0]!.id);
    const filas = await auditoriaDe(pg, 'numero_qr_bandeja_creada');
    assert.equal(filas.length, 1);
    assert.deepEqual(filas[0]!.despues, { chatwootUsuarioId: 7, instancia, bandejaId: nuevas[0]!.id });
    assert.ok(!JSON.stringify(filas).includes(TOKEN_CW_EVOLUTION), 'sin el token');
  });

  it('se cerró el panel justo al escanear: el vigilante crea la bandeja (una) al minuto siguiente', async () => {
    const instancia = await crearNumero(base, 'WhatsApp · Carolina [EJEMPLO]');
    conectar(instancia);
    assert.deepEqual((await ctl.vigilar()).bandejas, [instancia]);
    assert.deepEqual((await ctl.vigilar()).bandejas, [], 'la segunda vuelta ya la encuentra');
    assert.equal(bandejasCon('WhatsApp · Carolina [EJEMPLO]').length, 1);
    const filas = await auditoriaDe(pg, 'numero_qr_bandeja_creada');
    assert.equal(filas[0]!.despues.chatwootUsuarioId, null, 'lo hizo el vigilante, no una persona');
  });

  it('conectado, pero alguien creó en Chatwoot otra bandeja con ese nombre: no se engancha a ella (no se llama a Evolution)', async () => {
    const instancia = await crearNumero(base, 'WhatsApp · Choque [EJEMPLO]');
    chatwoot.bandejas.push({ id: 50, name: 'WhatsApp · Choque [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: '' });
    conectar(instancia);
    await pedir(base, 'GET', `/${instancia}/qr`, ADMIN_7);
    await ctl.vigilar();
    assert.deepEqual(llamadas('POST /chatwoot/set'), []);
  });

  it('una línea conectada desde antes (LINEA Ventas) no se toca: ni bandeja nueva, ni logout, ni borrado', async () => {
    await pedir(base, 'GET', `/${QR_VENTAS}/qr`, ADMIN_7);
    await pedir(base, 'GET', '', ADMIN_7);
    await ctl.vigilar(Date.now() + 365 * 24 * 60 * MIN);
    assert.deepEqual(tocada(QR_VENTAS), []);
    assert.equal(bandejasCon('WhatsApp · LINEA Ventas [EJEMPLO]').length, 1);
  });
});

describe('un número que no se conecta se borra', () => {
  let app: INestApplication;
  let base = '';
  let ctl: ControladorNumerosQr;
  before(async () => {
    ({ app, base, ctl } = await levantar());
  });
  after(async () => {
    await app.close();
  });

  it('abandonar: a los 29 min sigue; a los 30 el vigilante la borra en Evolution (auditado); las conectadas alguna vez, no', async () => {
    const instancia = await crearNumero(base, 'WhatsApp · Olvidada [EJEMPLO]');
    const creadaEn = Date.parse(evolution.instancias.get(instancia)!.createdAt);
    const r29 = await ctl.vigilar(creadaEn + 29 * MIN);
    assert.ok(!r29.borrados.includes(instancia));
    assert.ok(evolution.instancias.has(instancia));
    const r30 = await ctl.vigilar(creadaEn + 30 * MIN);
    assert.ok(r30.borrados.includes(instancia));
    assert.ok(!evolution.instancias.has(instancia), 'borrada en Evolution');
    assert.deepEqual(tocada(instancia).map((p) => `${p.metodo} ${p.ruta}`), [`DELETE /instance/logout/${instancia}`, `DELETE /instance/delete/${instancia}`]);
    const filas = await auditoriaDe(pg, 'numero_qr_abandonado');
    const mia = filas.find((f) => f.despues.instancia === instancia)!;
    assert.deepEqual(mia.despues, { chatwootUsuarioId: null, instancia, completo: true, bandejaId: null, minutos: 30 });
    assert.ok((await auditoriaDe(pg, 'numero_qr_quitado')).some((f) => f.despues.instancia === instancia), 'con el mismo servicio de «Quitar número»');
    // La que se conectó alguna vez (ownerJid) y la conectada no se tocan, por viejas que sean.
    assert.deepEqual(tocada(VIEJA), []);
    assert.deepEqual(tocada(QR_VENTAS), []);
    assert.ok(chatwoot.bandejas.some((b) => b.id === 9) && chatwoot.bandejas.some((b) => b.id === 8));
  });

  it('una de antes del arreglo, nunca conectada y con su bandeja vacía («WhatsApp QR · Prueba», 7): se va con su bandeja, sin borrar contactos', async () => {
    const r = await ctl.vigilar();
    assert.ok(r.borrados.includes(PRUEBA));
    assert.ok(!evolution.instancias.has(PRUEBA));
    assert.ok(!chatwoot.bandejas.some((b) => b.id === 7), 'la bandeja 7 se borró');
    assert.ok(chatwoot.peticiones.includes('DELETE /api/v1/accounts/1/inboxes/7'));
    assert.ok(!chatwoot.peticiones.some((p) => p.startsWith('DELETE /api/v1/accounts/1/contacts/')), 'ningún contacto');
    assert.ok(chatwoot.bandejas.some((b) => b.id === 8), 'la LINEA Ventas sigue');
  });

  it('si esa bandeja tuviera conversaciones, no se toca', async () => {
    chatwoot.conversaciones.push({ id: 3, inbox_id: 7, contacto: 103 });
    const r = await ctl.vigilar();
    assert.ok(!r.borrados.includes(PRUEBA));
    assert.deepEqual(tocada(PRUEBA), []);
    assert.ok(chatwoot.bandejas.some((b) => b.id === 7));
    assert.ok(!chatwoot.peticiones.some((p) => p.startsWith('DELETE')));
  });
});

describe('con CRM_NUMEROS_QR_ABANDONO_MIN=0 no se borra nada solo', () => {
  it('ni la de prueba de hace 13 días', async () => {
    const { app, ctl } = await levantar(opcionesDePrueba({ abandonoMin: 0 }));
    try {
      assert.deepEqual(await ctl.vigilar(Date.now() + 365 * 24 * 60 * MIN), { bandejas: [], borrados: [] });
      assert.ok(!evolution.peticiones.some((p) => p.metodo === 'DELETE'));
    } finally {
      await app.close();
    }
  });
});

describe('«Cancelar» en la vista del QR', () => {
  let app: INestApplication;
  let base = '';
  before(async () => {
    ({ app, base } = await levantar());
  });
  after(async () => {
    await app.close();
  });

  it('sin sesión 401; una asesora o un administrador fuera de la lista 403; nada se borra', async () => {
    const instancia = await crearNumero(base, 'WhatsApp · Puerta [EJEMPLO]');
    evolution.peticiones.length = 0;
    assert.equal((await pedir(base, 'POST', `/${instancia}/cancelar`)).status, 401);
    assert.equal((await pedir(base, 'POST', `/${instancia}/cancelar`, AGENTE)).status, 403);
    assert.equal((await pedir(base, 'POST', `/${instancia}/cancelar`, ADMIN_8)).status, 403);
    assert.deepEqual(evolution.peticiones, []);
    assert.ok(evolution.instancias.has(instancia));
  });

  it('cancelar: se borra al momento en Evolution, sin bandeja que borrar, y queda en la auditoría', async () => {
    const antes = chatwoot.bandejas.length;
    const instancia = await crearNumero(base, 'WhatsApp · Cancelada [EJEMPLO]');
    await pedir(base, 'GET', `/${instancia}/qr`, ADMIN_7);
    const r = await pedir(base, 'POST', `/${instancia}/cancelar`, ADMIN_7);
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.cache, 'no-store');
    assert.deepEqual(r.json, { cancelado: true });
    assert.ok(!evolution.instancias.has(instancia));
    assert.equal(chatwoot.bandejas.length, antes);
    assert.ok(!chatwoot.peticiones.some((p) => p.startsWith('DELETE')), 'nada que borrar en Chatwoot');
    const filas = await auditoriaDe(pg, 'numero_qr_cancelado');
    assert.deepEqual(filas.at(-1)!.despues, { chatwootUsuarioId: 7, instancia, completo: true, bandejaId: null });
    assert.equal((await pedir(base, 'POST', `/${instancia}/cancelar`, ADMIN_7)).status, 404, 'otra vez: ya no existe');
  });

  it('un número que ya se conectó (LINEA Ventas, o uno que se conectó y se desconectó) es un 409 y no se toca', async () => {
    for (const instancia of [QR_VENTAS, VIEJA]) {
      const r = await pedir(base, 'POST', `/${instancia}/cancelar`, ADMIN_7);
      assert.equal(r.status, 409, instancia);
      assert.match(r.json.mensaje, /Quitar número/);
      assert.deepEqual(tocada(instancia), []);
    }
    const instancia = await crearNumero(base, 'WhatsApp · Tarde [EJEMPLO]');
    conectar(instancia);
    assert.equal((await pedir(base, 'POST', `/${instancia}/cancelar`, ADMIN_7)).status, 409, 'escaneó justo antes de cancelar');
    assert.ok(evolution.instancias.has(instancia));
  });

  it('una instancia mal formada es un 422 sin llamar a Evolution', async () => {
    evolution.peticiones.length = 0;
    assert.equal((await pedir(base, 'POST', '/otra-instancia/cancelar', ADMIN_7)).status, 422);
    assert.deepEqual(evolution.peticiones, []);
  });
});
