import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { CONTROLADORES_BOTONES_IA, PROVEEDORES_BOTONES_IA } from '../src/modulos/chatwoot-botones';
import { OPCIONES_BOTONES_IA } from '../src/modulos/chatwoot-botones/controlador-botones-ia';
import { corsConBotonesIa } from '../src/modulos/chatwoot-botones/cors';
import {
  ControladorNumerosQr,
  digitosDeJid,
  OPCIONES_NUMEROS_QR,
  opcionesNumerosQr,
  validarNombreNumero,
  type OpcionesNumerosQr,
} from '../src/modulos/chatwoot-botones/numeros-qr';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { auditoriaDe, baseConTransaccion, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Números por QR», `/api/chatwoot-botones/numeros-qr` (`numeros-qr.ts`), lo que pide el panel que
 * el script del navegador pinta en Chatwoot. Lo que se fija (cada regla, una prueba que falla si se quita):
 * - apagado por defecto (`CRM_NUMEROS_QR`): `{activo:false}` y ni Chatwoot ni Evolution se enteran; lo demás, 404;
 * la sesión es la de Chatwoot: sin sesión de la cuenta, 401;: con su usuario de Chatwoot vinculado a uno del CRM,
 *   decide el permiso «Conexiones» del CRM (también para una asesora de Chatwoot; y quita la puerta aunque esté en la lista);
 *   sin vínculo, solo un administrador de `CRM_NUMEROS_QR_USUARIOS` (respaldo; vacía, nadie). Quien no puede ve
 *   `{activo:false}` en la lista y 403 en lo demás, sin que Evolution se entere;
 * - la lista solo trae instancias `qr-<16 hex>`, con el nombre y el id de su bandeja, el estado REAL (connectionState,
 *   no el guardado) y el número solo si está conectado;
 * - crear valida el nombre (422 `errores.nombre`), rechaza un nombre que ya existe (Evolution se engancharía) y manda a
 * Evolution exactamente la configuración de;
 * - una instancia mal formada es un 422 sin llamar a Evolution; el QR es el base64 de Evolution; conectado, no se pide;
 * - desconectar es el logout de Evolution;
 * - Evolution caído, con 5xx, JSON roto o clave rechazada: 502 en español, nunca 500;
 * - la API key de Evolution, el token de Chatwoot de Evolution y la clave de cada instancia no salen nunca (respuestas ni
 *   auditoría).
 * Ninguna prueba sale a la red: Chatwoot y Evolution son servidores falsos en 127.0.0.1. Datos inventados ([EJEMPLO], .invalid).
 */

const API_KEY = 'evolution-clave-de-prueba-NO-DEBE-SALIR-0123456789';
const TOKEN_CW_EVOLUTION = 'token-chatwoot-de-evolution-NO-DEBE-SALIR-0123456789';
const CLAVE_INSTANCIA = 'CLAVE-DE-INSTANCIA-NO-DEBE-SALIR';
const SECRETO_BANDEJA = 'secreto-de-bandeja-NO-DEBE-SALIR';
const TOKEN_CRM = 'token-admin-crm-de-prueba-0123456789';
const CHAT = 'https://chat.ejemplo.invalid';
const CW_DESDE_EVOLUTION = 'http://chatwoot-negocio-rails:3000';
const QR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const A = 'qr-0123456789abcdef';
const B = 'qr-fedcba9876543210';
const C = 'qr-00000000000000aa';

const sesion = (token: string) => ({ 'X-Cw-Access-Token': token, 'X-Cw-Client': 'cli', 'X-Cw-Uid': `${token}@ejemplo.invalid` });
const ADMIN_7 = sesion('tok-admin-7');
const ADMIN_8 = sesion('tok-admin-8');
const AGENTE = sesion('tok-agente');
const OTRA_CUENTA = sesion('tok-otra-cuenta');

// ── Chatwoot falso: el perfil de cada sesión y las bandejas (con el token del CRM) ──────────────────────────────────

interface ChatwootFalso {
  url: string;
  peticiones: string[];
  bandejas: Record<string, unknown>[];
  bandejasResponde: number;
  cerrar(): Promise<void>;
}

async function chatwootFalso(): Promise<ChatwootFalso> {
  const estado = { peticiones: [] as string[], bandejas: [] as Record<string, unknown>[], bandejasResponde: 200 };
  const servidor: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x');
    estado.peticiones.push(`${req.method} ${url.pathname}`);
    const responder = (codigo: number, datos: unknown) => {
      res.writeHead(codigo, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(datos));
    };
    if (url.pathname === '/api/v1/profile') {
      const t = String(req.headers['access-token'] ?? '');
      if (!req.headers.client || !req.headers.uid) return responder(401, { errors: ['no'] });
      if (t === 'tok-admin-7') return responder(200, { id: 7, available_name: 'Admin [EJEMPLO]', accounts: [{ id: 1, role: 'administrator' }] });
      if (t === 'tok-admin-8') return responder(200, { id: 8, available_name: 'Otro admin [EJEMPLO]', accounts: [{ id: 1, role: 'administrator' }] });
      if (t === 'tok-agente') return responder(200, { id: 9, available_name: 'Asesora [EJEMPLO]', accounts: [{ id: 1, role: 'agent' }] });
      if (t === 'tok-otra-cuenta') return responder(200, { id: 11, available_name: 'Otra [EJEMPLO]', accounts: [{ id: 2, role: 'administrator' }] });
      return responder(401, { errors: ['Invalid'] });
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/accounts/1/inboxes') {
      if (req.headers['api-access-token'] !== TOKEN_CRM) return responder(401, { error: 'Invalid Access Token' });
      if (estado.bandejasResponde !== 200) return responder(estado.bandejasResponde, { error: 'caído' });
      return responder(200, { payload: estado.bandejas });
    }
    responder(404, { error: 'no existe' });
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  return Object.assign(estado, {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    cerrar: () => new Promise<void>((listo) => servidor.close(() => listo())),
  });
}

// ── Evolution API 2.3.7 falso (las formas de respuesta del tag 2.3.7, citadas en numeros-qr.ts) ────────────────────

interface InstanciaFalsa {
  /** El estado en memoria (connectionState). */
  estado: 'open' | 'connecting' | 'close' | undefined;
  /** El `connectionStatus` guardado en la base (fetchInstances), que puede ir por detrás. */
  guardado: 'open' | 'connecting' | 'close';
  ownerJid: string | null;
  profileName: string | null;
  nameInbox: string | null;
}

interface EvolutionFalso {
  url: string;
  peticiones: { metodo: string; ruta: string; clave: string; cuerpo: unknown }[];
  instancias: Map<string, InstanciaFalsa>;
  /** null = normal; un código = responde ese código a todo; 'json' = 200 con un cuerpo que no es JSON. */
  falla: null | number | 'json';
  /** Lo que responde `connect` a una instancia en `close` (por defecto, el QR). */
  connect: 'qr' | 'error';
  cerrar(): Promise<void>;
}

async function evolutionFalso(): Promise<EvolutionFalso> {
  const estado: Omit<EvolutionFalso, 'url' | 'cerrar'> = { peticiones: [], instancias: new Map(), falla: null, connect: 'qr' };
  const servidor: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let crudo = '';
    req.on('data', (c) => (crudo += c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      estado.peticiones.push({ metodo: req.method ?? '', ruta: url.pathname, clave: String(req.headers.apikey ?? ''), cuerpo: crudo ? JSON.parse(crudo) : undefined });
      const responder = (codigo: number, datos: unknown) => {
        res.writeHead(codigo, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(datos));
      };
      // src/main.ts#L110-L116: `{status, error, response:{message}}`.
      const error = (codigo: number, mensaje: string) => responder(codigo, { status: codigo, error: 'Error', response: { message: [mensaje] } });
      if (estado.falla === 'json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('<html>no es json');
      }
      if (typeof estado.falla === 'number') return error(estado.falla, `falla ${API_KEY}`);
      let m = /^\/instance\/(connect|connectionState|logout)\/([^/]+)$/.exec(url.pathname);
      // instance.guard.ts: 404 antes de mirar la clave.
      if (m && !estado.instancias.has(m[2]!)) return error(404, `The "${m[2]}" instance does not exist`);
      if (req.headers.apikey !== API_KEY) return error(401, 'Unauthorized');
      if (req.method === 'GET' && url.pathname === '/instance/fetchInstances') {
        return responder(
          200,
          [...estado.instancias].map(([name, i]) => ({
            id: `id-${name}`,
            name,
            connectionStatus: i.guardado,
            ownerJid: i.ownerJid,
            profileName: i.profileName,
            token: CLAVE_INSTANCIA,
            Chatwoot: i.nameInbox === null ? null : { nameInbox: i.nameInbox, token: TOKEN_CW_EVOLUTION, url: CW_DESDE_EVOLUTION },
          })),
        );
      }
      if (req.method === 'POST' && url.pathname === '/instance/create') {
        const cuerpo = JSON.parse(crudo) as { instanceName: string; chatwootNameInbox: string; chatwootToken: string };
        estado.instancias.set(cuerpo.instanceName, { estado: 'close', guardado: 'close', ownerJid: null, profileName: null, nameInbox: cuerpo.chatwootNameInbox });
        return responder(201, { instance: { instanceName: cuerpo.instanceName, status: 'close' }, hash: CLAVE_INSTANCIA, chatwoot: { token: cuerpo.chatwootToken } });
      }
      if (!m) return error(404, 'Not Found');
      const nombre = m[2]!;
      const i = estado.instancias.get(nombre)!;
      if (req.method === 'GET' && m[1] === 'connectionState') return responder(200, { instance: { instanceName: nombre, state: i.estado } });
      if (req.method === 'GET' && m[1] === 'connect') {
        if (i.estado === 'open') return responder(200, { instance: { instanceName: nombre, state: 'open' } });
        if (i.estado === undefined || estado.connect === 'error') return responder(200, { error: true, message: `Error: no se pudo ${API_KEY}` });
        if (i.estado === 'close') {
          i.estado = 'connecting';
          i.guardado = 'connecting';
        }
        return responder(200, { pairingCode: null, code: '2@codigo-crudo', base64: QR, count: 1 });
      }
      if (req.method === 'DELETE' && m[1] === 'logout') {
        if (i.estado === 'close') return error(400, `The "${nombre}" instance is not connected`);
        i.estado = 'close';
        i.guardado = 'close';
        return responder(200, { status: 'SUCCESS', error: false, response: { message: 'Instance logged out' } });
      }
      error(404, 'Not Found');
    });
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  return Object.assign(estado, {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    cerrar: () => new Promise<void>((listo) => servidor.close(() => listo())),
  });
}

let pg: PGlite;
let cuentaId: string;
let chatwoot: ChatwootFalso;
let evolution: EvolutionFalso;
/** Todo lo que el CRM respondió en este archivo: ningún secreto puede aparecer ahí. */
const respondido: string[] = [];
const auditadasAntes: Record<string, number> = {};
const ACCIONES = ['numero_qr_creado', 'numero_qr_qr_pedido', 'numero_qr_desconectado'];
const auditadas = async (accion: string) => (await auditoriaDe(pg, accion)).slice(auditadasAntes[accion] ?? 0);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  chatwoot = await chatwootFalso();
  evolution = await evolutionFalso();
});

after(async () => {
  await chatwoot.cerrar();
  await evolution.cerrar();
  await pg.close();
});

beforeEach(async () => {
  olvidarSesionesChatwoot();
  chatwoot.peticiones.length = 0;
  chatwoot.bandejasResponde = 200;
  chatwoot.bandejas = [
    { id: 4, name: 'WhatsApp +57 300 [EJEMPLO]', channel_type: 'Channel::Whatsapp', provider_config: { api_key: SECRETO_BANDEJA } },
    { id: 21, name: 'QR · Recepción [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: `https://evo.ejemplo.invalid/chatwoot/webhook/${A}`, hmac_token: SECRETO_BANDEJA, secret: SECRETO_BANDEJA },
    { id: 22, name: 'QR · Caja [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: `https://evo.ejemplo.invalid/chatwoot/webhook/${B}`, secret: SECRETO_BANDEJA },
  ];
  evolution.peticiones.length = 0;
  evolution.falla = null;
  evolution.connect = 'qr';
  evolution.instancias = new Map<string, InstanciaFalsa>([
    // Conectada.
    [A, { estado: 'open', guardado: 'open', ownerJid: '573001112233@s.whatsapp.net', profileName: 'Negocio [EJEMPLO]', nameInbox: 'QR · Recepción [EJEMPLO]' }],
    // Agotó los QR: en memoria `close`, en la base sigue `connecting` (monitor.service.ts#L428-L447). Con un número viejo.
    [B, { estado: 'close', guardado: 'connecting', ownerJid: '573009998877@s.whatsapp.net', profileName: 'Viejo [EJEMPLO]', nameInbox: 'QR · Caja [EJEMPLO]' }],
    // Recién creada: la bandeja aún no existe en Chatwoot.
    [C, { estado: 'connecting', guardado: 'connecting', ownerJid: null, profileName: null, nameInbox: 'QR · Nueva [EJEMPLO]' }],
    // No es de este panel.
    ['otra-instancia', { estado: 'open', guardado: 'open', ownerJid: '573000000000@s.whatsapp.net', profileName: 'Ajena', nameInbox: 'Ajena [EJEMPLO]' }],
  ]);
  for (const a of ACCIONES) auditadasAntes[a] = (await auditoriaDe(pg, a)).length;
});

function opcionesDePrueba(cambios: Partial<OpcionesNumerosQr> = {}): OpcionesNumerosQr {
  return {
    activo: true,
    cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM },
    usuarios: [7],
    evolution: { url: evolution.url, apiKey: API_KEY, chatwootToken: TOKEN_CW_EVOLUTION, chatwootUrl: CW_DESDE_EVOLUTION },
    ...cambios,
  };
}

async function levantar(opciones: OpcionesNumerosQr | null): Promise<{ app: INestApplication; base: string }> {
  const db = baseConTransaccion(pg);
  @Module({
    controllers: CONTROLADORES_BOTONES_IA,
    providers: [
      { provide: OPCIONES_BOTONES_IA, useValue: { cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM }, lineas: [] } },
      ...(opciones ? [{ provide: OPCIONES_NUMEROS_QR, useValue: opciones }] : []),
      { provide: BaseDatos, useValue: db },
      { provide: Auditor, useFactory: () => new Auditor(db as never) },
    ],
  })
  class ModuloPrueba {}
  const app = await NestFactory.create(ModuloPrueba, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new FiltroErrores());
  app.enableCors(corsConBotonesIa({ origin: ['https://crm.ejemplo.invalid'] }, CHAT));
  await app.listen(0, '127.0.0.1');
  return { app, base: (await app.getUrl()).replace('[::1]', '127.0.0.1') };
}

async function pedir(base: string, metodo: string, ruta: string, cabeceras: Record<string, string> = {}, cuerpo?: unknown) {
  const r = await fetch(`${base}/api/chatwoot-botones/numeros-qr${ruta}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', ...cabeceras },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await r.text();
  respondido.push(texto);
  return { status: r.status, cache: r.headers.get('cache-control'), texto, json: (texto ? JSON.parse(texto) : null) as any };
}

const llamadasEvolution = () => evolution.peticiones.map((p) => `${p.metodo} ${p.ruta}`);

describe('Números por QR · opciones y registro', () => {
  it('las rutas son públicas para la guardia del CRM (la sesión es la de Chatwoot) y están en AppModule con sus opciones', () => {
    for (const ruta of ['listar', 'crear', 'qr', 'desconectar'] as const) {
      assert.equal(Reflect.getMetadata(PUBLICO, ControladorNumerosQr.prototype[ruta]), true, ruta);
    }
    assert.ok((Reflect.getMetadata('controllers', AppModule) as unknown[]).includes(ControladorNumerosQr));
    assert.ok((PROVEEDORES_BOTONES_IA as { provide?: unknown }[]).some((p) => p.provide === OPCIONES_NUMEROS_QR));
  });

  const cw = { url: 'http://chatwoot.invalid', token: 't', cuentaId: '1', inboxId: null, equipoRecepcionId: null } as never;
  const completo = {
    CRM_NUMEROS_QR: 'encendido',
    EVOLUTION_URL: 'http://evolution-api:8080/',
    EVOLUTION_API_KEY: API_KEY,
    EVOLUTION_CHATWOOT_TOKEN: TOKEN_CW_EVOLUTION,
    EVOLUTION_CHATWOOT_URL: CW_DESDE_EVOLUTION,
  };

  it('CRM_NUMEROS_QR: apagado por defecto; solo «encendido» enciende y solo con todo configurado', () => {
    assert.equal(opcionesNumerosQr(cw, {}).activo, false);
    assert.equal(opcionesNumerosQr(cw, { ...completo, CRM_NUMEROS_QR: 'apagado' }).activo, false);
    assert.equal(opcionesNumerosQr(cw, { ...completo, CRM_NUMEROS_QR: 'si' }).activo, false);
    const o = opcionesNumerosQr(cw, { ...completo, CRM_NUMEROS_QR: ' Encendido ' });
    assert.equal(o.activo, true);
    assert.deepEqual(o.usuarios, [], 'vacía: nadie sin vínculo');
    assert.equal(o.evolution?.url, 'http://evolution-api:8080', 'sin barra final');
    for (const falta of ['EVOLUTION_URL', 'EVOLUTION_API_KEY', 'EVOLUTION_CHATWOOT_TOKEN', 'EVOLUTION_CHATWOOT_URL']) {
      assert.equal(opcionesNumerosQr(cw, { ...completo, [falta]: '' }).activo, false, falta);
    }
    assert.equal(opcionesNumerosQr(null, completo).activo, false, 'sin Chatwoot en el CRM');
    assert.equal(opcionesNumerosQr(cw, { ...completo, EVOLUTION_URL: 'ftp://evolution' }).activo, false);
    assert.equal(opcionesNumerosQr(cw, { ...completo, EVOLUTION_URL: 'http://u:p@evolution-api:8080' }).activo, false);
  });

  it('CRM_NUMEROS_QR_MAX, 10 por defecto; de 1 a 50; mal escrito, 10', () => {
    assert.equal(opcionesNumerosQr(cw, completo).maximo, 10);
    assert.equal(opcionesNumerosQr(cw, { ...completo, CRM_NUMEROS_QR_MAX: '4' }).maximo, 4);
    for (const mal of ['0', '51', 'diez', '-3', '2.5']) assert.equal(opcionesNumerosQr(cw, { ...completo, CRM_NUMEROS_QR_MAX: mal }).maximo, 10, mal);
  });

  it('CRM_NUMEROS_QR_USUARIOS: ids separados por comas; algo que no es un id lo deja APAGADO (no abierto a todos)', () => {
    assert.deepEqual(opcionesNumerosQr(cw, { ...completo, CRM_NUMEROS_QR_USUARIOS: '7' }).usuarios, [7]);
    assert.deepEqual(opcionesNumerosQr(cw, { ...completo, CRM_NUMEROS_QR_USUARIOS: ' 7, 12 ,7' }).usuarios, [7, 12]);
    const mal = opcionesNumerosQr(cw, { ...completo, CRM_NUMEROS_QR_USUARIOS: 'siete' });
    assert.equal(mal.activo, false);
    assert.equal(opcionesNumerosQr(cw, { ...completo, CRM_NUMEROS_QR_USUARIOS: '7,' }).activo, false);
  });

  it('el nombre: 3–60 caracteres tras trim, sin saltos de línea; el número sale del ownerJid', () => {
    assert.equal(validarNombreNumero('  QR · Recepción  '), 'QR · Recepción');
    assert.equal(validarNombreNumero('abc'), 'abc');
    assert.equal(validarNombreNumero('ñ'.repeat(60)), 'ñ'.repeat(60));
    for (const malo of [undefined, 42, '', '   ', ' ab ', 'a'.repeat(61), 'uno\ndos', 'uno\rdos']) {
      assert.throws(() => validarNombreNumero(malo), (e: { errores?: { nombre?: string } }) => typeof e.errores?.nombre === 'string', String(malo));
    }
    assert.equal(digitosDeJid('573001112233@s.whatsapp.net'), '573001112233');
    assert.equal(digitosDeJid('573001112233:12@s.whatsapp.net'), '573001112233');
    assert.equal(digitosDeJid(null), null);
    assert.equal(digitosDeJid('basura'), null);
  });
});

describe('Números por QR · apagado', () => {
  for (const [caso, opciones] of [
    ['sin OPCIONES_NUMEROS_QR en el módulo', null],
    ['activo:false', 'apagado'],
  ] as const) {
    it(`${caso}: GET {activo:false}, lo demás 404; ni Chatwoot ni Evolution se enteran`, async () => {
      const { app, base } = await levantar(opciones === null ? null : opcionesDePrueba({ activo: false }));
      try {
        const r = await pedir(base, 'GET', '', ADMIN_7);
        assert.equal(r.status, 200);
        assert.equal(r.cache, 'no-store');
        assert.deepEqual(r.json, { activo: false });
        assert.equal((await pedir(base, 'POST', '', ADMIN_7, { nombre: 'QR · Prueba' })).status, 404);
        assert.equal((await pedir(base, 'GET', `/${A}/qr`, ADMIN_7)).status, 404);
        const d = await pedir(base, 'POST', `/${A}/desconectar`, ADMIN_7);
        assert.equal(d.status, 404);
        assert.equal(d.cache, 'no-store', 'también en los errores');
        assert.deepEqual(chatwoot.peticiones, []);
        assert.deepEqual(evolution.peticiones, []);
      } finally {
        await app.close();
      }
    });
  }
});

describe('Números por QR · encendido', () => {
  let app: INestApplication;
  let base = '';
  before(async () => {
    ({ app, base } = await levantar(opcionesDePrueba()));
  });
  after(async () => {
    await app.close();
  });

  it('sin sesión de Chatwoot, o de otra cuenta: 401 en todo y Evolution no se entera', async () => {
    for (const cabeceras of [{}, OTRA_CUENTA, sesion('tok-inventado')]) {
      assert.equal((await pedir(base, 'GET', '', cabeceras)).status, 401);
      assert.equal((await pedir(base, 'POST', '', cabeceras, { nombre: 'QR · Prueba' })).status, 401);
      assert.equal((await pedir(base, 'GET', `/${A}/qr`, cabeceras)).status, 401);
      const d = await pedir(base, 'POST', `/${A}/desconectar`, cabeceras);
      assert.equal(d.status, 401);
      assert.equal(d.cache, 'no-store');
    }
    assert.deepEqual(evolution.peticiones, []);
  });

  it('una asesora (agent): GET {activo:false}; crear, QR y desconectar 403; Evolution no se entera', async () => {
    assert.deepEqual((await pedir(base, 'GET', '', AGENTE)).json, { activo: false });
    const p = await pedir(base, 'POST', '', AGENTE, { nombre: 'QR · Prueba' });
    assert.equal(p.status, 403);
    assert.match(p.json.mensaje, /vinculado a un usuario del CRM con el permiso «Conexiones»/);
    assert.equal((await pedir(base, 'GET', `/${A}/qr`, AGENTE)).status, 403);
    assert.equal((await pedir(base, 'POST', `/${A}/desconectar`, AGENTE)).status, 403);
    assert.deepEqual(evolution.peticiones, []);
  });

  it('un administrador que no está en CRM_NUMEROS_QR_USUARIOS (8; la lista es [7]): GET {activo:false} y 403 en lo demás', async () => {
    assert.deepEqual((await pedir(base, 'GET', '', ADMIN_8)).json, { activo: false });
    const p = await pedir(base, 'POST', '', ADMIN_8, { nombre: 'QR · Prueba' });
    assert.equal(p.status, 403);
    assert.match(p.json.mensaje, /Pipeline › Asesoras en Chatwoot/);
    assert.equal((await pedir(base, 'GET', `/${A}/qr`, ADMIN_8)).status, 403);
    assert.equal((await pedir(base, 'POST', `/${A}/desconectar`, ADMIN_8)).status, 403);
    assert.deepEqual(evolution.peticiones, []);
  });

  it('el administrador permitido ve sus números: solo qr-*, nombre e id de la bandeja, estado real y número si está conectado', async () => {
    const r = await pedir(base, 'GET', '', ADMIN_7);
    assert.equal(r.status, 200);
    assert.equal(r.cache, 'no-store');
    assert.deepEqual(r.json, {
      activo: true,
      numeros: [
        { instancia: B, nombre: 'QR · Caja [EJEMPLO]', bandejaId: 22, estado: 'close', numero: null, perfil: null },
        { instancia: C, nombre: 'QR · Nueva [EJEMPLO]', bandejaId: null, estado: 'connecting', numero: null, perfil: null },
        { instancia: A, nombre: 'QR · Recepción [EJEMPLO]', bandejaId: 21, estado: 'open', numero: '573001112233', perfil: 'Negocio [EJEMPLO]' },
      ],
      maximo: 10,
    });
    assert.ok(llamadasEvolution().includes('GET /instance/fetchInstances'));
    assert.ok(!llamadasEvolution().includes('GET /instance/connectionState/otra-instancia'), 'las ajenas ni se miran');
    assert.ok(evolution.peticiones.every((p) => p.clave === API_KEY), 'la clave va en la cabecera apikey');
    assert.ok(llamadasEvolution().every((l) => l.startsWith('GET ')), 'la lista solo lee');
  });

  it('crear: un nombre que no vale es un 422 con errores.nombre y Evolution no crea nada', async () => {
    for (const nombre of [undefined, '', ' ab ', 'x'.repeat(61), 'uno\ndos']) {
      const r = await pedir(base, 'POST', '', ADMIN_7, nombre === undefined ? {} : { nombre });
      assert.equal(r.status, 422, String(nombre));
      assert.equal(typeof r.json.errores?.nombre, 'string');
      assert.equal(r.cache, 'no-store');
    }
    assert.ok(!llamadasEvolution().includes('POST /instance/create'));
  });

  it('crear: un nombre que ya existe en Chatwoot (sin importar mayúsculas) o pendiente en Evolution es un 422', async () => {
    for (const nombre of ['qr · recepción [ejemplo]', 'WhatsApp +57 300 [EJEMPLO]', 'QR · Nueva [EJEMPLO]']) {
      const r = await pedir(base, 'POST', '', ADMIN_7, { nombre });
      assert.equal(r.status, 422, nombre);
      assert.match(r.json.errores.nombre, /Ya hay una línea/);
    }
    assert.ok(!llamadasEvolution().includes('POST /instance/create'));
  });

  it('con el tope lleno (3 de 3) crear es un 409 en palabras simples y Evolution no crea nada', async () => {
    const { app, base: otra } = await levantar(opcionesDePrueba({ maximo: 3 }));
    try {
      const r = await pedir(otra, 'POST', '', ADMIN_7, { nombre: 'QR · Otra [EJEMPLO]' });
      assert.equal(r.status, 409);
      assert.match(r.json.mensaje, /Ya hay 3 de 3 números por QR/);
      assert.equal((await pedir(otra, 'GET', '', ADMIN_7)).json.maximo, 3);
      assert.ok(!llamadasEvolution().includes('POST /instance/create'));
    } finally {
      await app.close();
    }
  });

  it('crear: 201 {instancia qr-<16 hex>} con la configuración de ; auditado sin nombre ni secretos', async () => {
    const r = await pedir(base, 'POST', '', ADMIN_7, { nombre: '  QR · Prueba [EJEMPLO]  ' });
    assert.equal(r.status, 201);
    assert.equal(r.cache, 'no-store');
    assert.deepEqual(Object.keys(r.json), ['instancia']);
    assert.match(r.json.instancia, /^qr-[0-9a-f]{16}$/);
    const creadas = evolution.peticiones.filter((p) => p.ruta === '/instance/create');
    assert.equal(creadas.length, 1);
    assert.equal(creadas[0]!.metodo, 'POST');
    assert.equal(creadas[0]!.clave, API_KEY);
    assert.deepEqual(creadas[0]!.cuerpo, {
      instanceName: r.json.instancia,
      integration: 'WHATSAPP-BAILEYS',
      qrcode: true,
      groupsIgnore: true,
      rejectCall: false,
      alwaysOnline: false,
      readMessages: false,
      readStatus: false,
      syncFullHistory: false,
      chatwootAccountId: '1',
      chatwootToken: TOKEN_CW_EVOLUTION,
      chatwootUrl: CW_DESDE_EVOLUTION,
      chatwootSignMsg: false,
      chatwootReopenConversation: true,
      chatwootConversationPending: false,
      chatwootImportContacts: false,
      chatwootImportMessages: false,
      chatwootNameInbox: 'QR · Prueba [EJEMPLO]',
      chatwootAutoCreate: false, // : la bandeja nace al conectar (chatwoot-botones-numeros-qr-al-conectar.test.ts)
      chatwootOrganization: 'Negocio Ejemplo',
      chatwootMergeBrazilContacts: false,
    });
    const filas = await auditadas('numero_qr_creado');
    assert.equal(filas.length, 1);
    assert.equal(filas[0]!.despues.chatwootUsuarioId, 7);
    assert.equal(filas[0]!.despues.instancia, r.json.instancia);
    const todo = JSON.stringify(filas);
    for (const prohibido of ['Prueba', API_KEY, TOKEN_CW_EVOLUTION, CLAVE_INSTANCIA]) assert.ok(!todo.includes(prohibido), prohibido);

    const otra = await pedir(base, 'POST', '', ADMIN_7, { nombre: 'QR · Segunda [EJEMPLO]' });
    assert.notEqual(otra.json.instancia, r.json.instancia, 'cada instancia, un nombre aleatorio');
  });

  it('una instancia mal formada es un 422 y Evolution no se entera', async () => {
    for (const mala of ['qr-XYZ', 'qr-0123', 'qr-0123456789ABCDEF', 'otra-instancia', 'qr-0123456789abcdef0']) {
      assert.equal((await pedir(base, 'GET', `/${encodeURIComponent(mala)}/qr`, ADMIN_7)).status, 422, mala);
      assert.equal((await pedir(base, 'POST', `/${encodeURIComponent(mala)}/desconectar`, ADMIN_7)).status, 422, mala);
    }
    // `..` lo resuelve la URL antes de llegar a la ruta: 404 de Nest, tampoco llega a Evolution.
    assert.equal((await pedir(base, 'GET', '/../qr', ADMIN_7)).status, 404);
    assert.deepEqual(evolution.peticiones, []);
  });

  it('una instancia que no existe en Evolution: 404', async () => {
    assert.equal((await pedir(base, 'GET', '/qr-1111111111111111/qr', ADMIN_7)).status, 404);
    assert.equal((await pedir(base, 'POST', '/qr-1111111111111111/desconectar', ADMIN_7)).status, 404);
  });

  it('QR: desconectada, pide connect y devuelve el base64 de Evolution (connecting); auditado una vez por minuto', async () => {
    const r = await pedir(base, 'GET', `/${B}/qr`, ADMIN_7);
    assert.equal(r.status, 200);
    assert.equal(r.cache, 'no-store');
    assert.deepEqual(r.json, { estado: 'connecting', qr: QR });
    assert.ok(llamadasEvolution().includes(`GET /instance/connect/${B}`));
    const r2 = await pedir(base, 'GET', `/${B}/qr`, ADMIN_7);
    assert.deepEqual(r2.json, { estado: 'connecting', qr: QR }, 'esperando: el QR vigente');
    const filas = await auditadas('numero_qr_qr_pedido');
    assert.equal(filas.length, 1, 'como mucho una fila por instancia por minuto');
    assert.deepEqual(filas[0]!.despues, { chatwootUsuarioId: 7, instancia: B, estado: 'connecting', conQr: true });
  });

  it('QR: conectada, {estado:open, qr:null} sin pedir QR a Evolution', async () => {
    const r = await pedir(base, 'GET', `/${A}/qr`, ADMIN_7);
    assert.deepEqual(r.json, { estado: 'open', qr: null });
    assert.ok(!llamadasEvolution().some((l) => l.startsWith('GET /instance/connect/')));
  });

  it('QR: Evolution no puede conectar (200 con {error:true}) o devuelve algo que no es un PNG: 502', async () => {
    evolution.connect = 'error';
    const r = await pedir(base, 'GET', `/${B}/qr`, ADMIN_7);
    assert.equal(r.status, 502);
    assert.match(r.json.mensaje, /números por QR no pudo iniciar la conexión/);
  });

  it('desconectar: logout en Evolution → {estado:close}, auditado; si ya estaba desconectada, también close', async () => {
    const r = await pedir(base, 'POST', `/${A}/desconectar`, ADMIN_7);
    assert.equal(r.status, 200);
    assert.equal(r.cache, 'no-store');
    assert.deepEqual(r.json, { estado: 'close' });
    assert.deepEqual(llamadasEvolution(), [`DELETE /instance/logout/${A}`]);
    assert.equal(evolution.instancias.get(A)!.estado, 'close');

    const otra = await pedir(base, 'POST', `/${A}/desconectar`, ADMIN_7);
    assert.deepEqual(otra.json, { estado: 'close' }, 'Evolution da 400 «not connected»: se comprueba y vale');
    const filas = await auditadas('numero_qr_desconectado');
    assert.deepEqual(
      filas.map((f) => f.despues),
      [
        { chatwootUsuarioId: 7, instancia: A, resultado: 'desconectado' },
        { chatwootUsuarioId: 7, instancia: A, resultado: 'ya-desconectado' },
      ],
    );
  });

  it('Evolution con 5xx o JSON roto: 502 en español en las cuatro rutas, nunca 500', async () => {
    for (const falla of [500, 503, 'json'] as const) {
      evolution.falla = falla;
      const rutas = [
        await pedir(base, 'GET', '', ADMIN_7),
        await pedir(base, 'POST', '', ADMIN_7, { nombre: 'QR · Caída [EJEMPLO]' }),
        await pedir(base, 'GET', `/${B}/qr`, ADMIN_7),
        await pedir(base, 'POST', `/${A}/desconectar`, ADMIN_7),
      ];
      for (const r of rutas) {
        assert.equal(r.status, 502, `${falla}: ${r.texto}`);
        assert.match(r.json.mensaje, /servicio de números por QR/);
        assert.equal(r.cache, 'no-store');
      }
    }
  });

  it('Chatwoot no da las bandejas: 502 y no se crea nada a ciegas', async () => {
    chatwoot.bandejasResponde = 500;
    assert.equal((await pedir(base, 'GET', '', ADMIN_7)).status, 502);
    assert.equal((await pedir(base, 'POST', '', ADMIN_7, { nombre: 'QR · Sin Chatwoot [EJEMPLO]' })).status, 502);
    assert.ok(!llamadasEvolution().includes('POST /instance/create'));
  });
});

describe('Números por QR · Evolution inalcanzable o con otra clave', () => {
  it('sin Evolution (nadie escucha): 502 «no responde» en las cuatro rutas', async () => {
    const muerto = createServer();
    await new Promise<void>((listo) => muerto.listen(0, '127.0.0.1', () => listo()));
    const puerto = (muerto.address() as AddressInfo).port;
    await new Promise<void>((listo) => muerto.close(() => listo()));
    const { app, base } = await levantar(
      opcionesDePrueba({ evolution: { url: `http://127.0.0.1:${puerto}`, apiKey: API_KEY, chatwootToken: TOKEN_CW_EVOLUTION, chatwootUrl: CW_DESDE_EVOLUTION } }),
    );
    try {
      for (const r of [
        await pedir(base, 'GET', '', ADMIN_7),
        await pedir(base, 'POST', '', ADMIN_7, { nombre: 'QR · Sin red [EJEMPLO]' }),
        await pedir(base, 'GET', `/${B}/qr`, ADMIN_7),
        await pedir(base, 'POST', `/${A}/desconectar`, ADMIN_7),
      ]) {
        assert.equal(r.status, 502, r.texto);
        assert.match(r.json.mensaje, /números por QR no responde/);
      }
    } finally {
      await app.close();
    }
  });

  it('Evolution rechaza la clave: 502 que nombra la variable, no la clave', async () => {
    const otraClave = 'otra-clave-que-tampoco-sale-0123456789';
    const { app, base } = await levantar(
      opcionesDePrueba({ evolution: { url: evolution.url, apiKey: otraClave, chatwootToken: TOKEN_CW_EVOLUTION, chatwootUrl: CW_DESDE_EVOLUTION } }),
    );
    try {
      const r = await pedir(base, 'GET', '', ADMIN_7);
      assert.equal(r.status, 502);
      assert.match(r.json.mensaje, /no reconoce la clave del CRM/);
      assert.ok(!r.texto.includes(otraClave));
    } finally {
      await app.close();
    }
  });

  it('con CRM_NUMEROS_QR_USUARIOS vacía, un administrador sin vínculo ya NO puede (antes: cualquiera)', async () => {
    const { app, base } = await levantar(opcionesDePrueba({ usuarios: [] }));
    try {
      assert.deepEqual((await pedir(base, 'GET', '', ADMIN_8)).json, { activo: false });
      assert.equal((await pedir(base, 'POST', '', ADMIN_8, { nombre: 'QR · Prueba' })).status, 403);
      assert.deepEqual(evolution.peticiones, []);
    } finally {
      await app.close();
    }
  });

  it('con vínculo decide el permiso «Conexiones» del CRM: una asesora de Chatwoot con «Gestión del negocio» puede; el 7 de la lista, sin el rol, ya no', async () => {
    const gestion = await crearUsuario(pg, cuentaId, 'Gestión [EJEMPLO]', ['ADMIN']);
    const asesor = await crearUsuario(pg, cuentaId, 'Asesor [EJEMPLO]', ['ASESOR']);
    const vincular = (usuario: string, chatwootId: number) =>
      pg.query(`INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id) VALUES ($1, $2, $3)`, [cuentaId, usuario, chatwootId]);
    await vincular(gestion, 9);
    await vincular(asesor, 7);
    const { app, base } = await levantar(opcionesDePrueba({ usuarios: [7] }));
    try {
      // La 9 es `agent` en Chatwoot y no está en la lista: el CRM le da la puerta (paridad).
      assert.equal((await pedir(base, 'GET', '', AGENTE)).json.activo, true);
      const qr = await pedir(base, 'GET', `/${A}/qr`, AGENTE);
      assert.notEqual(qr.status, 403, qr.texto);
      // El 7 es administrador y está en la lista, pero su usuario del CRM no tiene «Conexiones»: manda el CRM.
      assert.deepEqual((await pedir(base, 'GET', '', ADMIN_7)).json, { activo: false });
      const p = await pedir(base, 'POST', '', ADMIN_7, { nombre: 'QR · Prueba' });
      assert.equal(p.status, 403);
      assert.match(p.json.mensaje, /no tiene el permiso «Conexiones»/);
      // Un usuario del CRM suspendido con el rol tampoco.
      await pg.query(`UPDATE usuarios SET estado = 'suspendido' WHERE id = $1`, [gestion]);
      assert.equal((await pedir(base, 'POST', '', AGENTE, { nombre: 'QR · Prueba' })).status, 403);
    } finally {
      await app.close();
      await pg.query(`DELETE FROM usuarios_chatwoot WHERE usuario_id = ANY($1::uuid[])`, [[gestion, asesor]]);
    }
  });
});

describe('Números por QR · secretos', () => {
  it('ninguna respuesta de este archivo lleva la API key, el token de Chatwoot de Evolution ni la clave de una instancia', () => {
    assert.ok(respondido.length > 50, `se revisaron ${respondido.length} respuestas`);
    const todo = respondido.join('\n');
    for (const secreto of [API_KEY, TOKEN_CW_EVOLUTION, CLAVE_INSTANCIA, SECRETO_BANDEJA, TOKEN_CRM, '2@codigo-crudo']) {
      assert.ok(!todo.includes(secreto), secreto);
    }
  });
});
