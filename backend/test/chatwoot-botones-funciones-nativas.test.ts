import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { PROVEEDORES_BOTONES_IA } from '../src/modulos/chatwoot-botones';
import {
  ControladorFuncionesNativas,
  OPCIONES_FUNCIONES_NATIVAS,
  opcionesFuncionesNativas,
  type OpcionesFuncionesNativas,
} from '../src/modulos/chatwoot-botones/funciones-nativas';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';

/**
 * `GET /api/chatwoot-botones/funciones-nativas` (`funciones-nativas.ts`), lo que pregunta el script
 * `funciones-nativas.js` para saber si quien mira es técnico y ve Bots, Macros, Automatización, Integraciones, Captain y
 * «Añadir bandeja». Lo que se fija:
 * - `CRM_CHATWOOT_TECNICOS`: ids separados por comas; sin ella, vacía o mal escrita, nadie es técnico (falla cerrado);
 * - técnico = administrador de la cuenta con el id en la lista; un administrador fuera de la lista o una asesora, no;
 * - sesión que no es de la cuenta: 401; Chatwoot caído: 502; sin lista, ni se pregunta a Chatwoot;
 * - la ruta es pública para la guardia del CRM (la sesión es la de Chatwoot), está en AppModule y no se guarda en caché.
 * Ninguna prueba sale a la red: Chatwoot es un servidor falso en 127.0.0.1. Datos inventados ([EJEMPLO], .invalid).
 */

const sesion = (token: string) => ({ 'X-Cw-Access-Token': token, 'X-Cw-Client': 'cli', 'X-Cw-Uid': `${token}@ejemplo.invalid` });

let chatwoot: { url: string; peticiones: string[]; caido: boolean; servidor: Server };

before(async () => {
  const estado = { peticiones: [] as string[], caido: false };
  const servidor = createServer((req: IncomingMessage, res: ServerResponse) => {
    estado.peticiones.push(`${req.method} ${req.url}`);
    const responder = (codigo: number, datos: unknown) => {
      res.writeHead(codigo, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(datos));
    };
    if (estado.caido) return responder(503, { error: 'caído' });
    if (req.url !== '/api/v1/profile') return responder(404, {});
    const t = String(req.headers['access-token'] ?? '');
    if (t === 'tok-admin-7') return responder(200, { id: 7, accounts: [{ id: 1, role: 'administrator' }] });
    if (t === 'tok-admin-22') return responder(200, { id: 22, accounts: [{ id: 1, role: 'administrator' }] });
    if (t === 'tok-agente-12') return responder(200, { id: 12, accounts: [{ id: 1, role: 'agent' }] });
    if (t === 'tok-otra-cuenta') return responder(200, { id: 7, accounts: [{ id: 2, role: 'administrator' }] });
    return responder(401, { errors: ['Invalid'] });
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  chatwoot = Object.assign(estado, { url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`, servidor });
});

after(async () => {
  await new Promise<void>((listo) => chatwoot.servidor.close(() => listo()));
});

beforeEach(() => {
  olvidarSesionesChatwoot();
  chatwoot.peticiones.length = 0;
  chatwoot.caido = false;
});

async function levantar(opciones: OpcionesFuncionesNativas | null): Promise<{ app: INestApplication; base: string }> {
  @Module({
    controllers: [ControladorFuncionesNativas],
    providers: opciones ? [{ provide: OPCIONES_FUNCIONES_NATIVAS, useValue: opciones }] : [],
  })
  class ModuloPrueba {}
  const app = await NestFactory.create(ModuloPrueba, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new FiltroErrores());
  await app.listen(0, '127.0.0.1');
  return { app, base: (await app.getUrl()).replace('[::1]', '127.0.0.1') };
}

async function pedir(base: string, cabeceras: Record<string, string> = {}) {
  const r = await fetch(`${base}/api/chatwoot-botones/funciones-nativas`, { headers: cabeceras });
  const texto = await r.text();
  return { status: r.status, cache: r.headers.get('cache-control'), json: (texto ? JSON.parse(texto) : null) as any };
}

const cuenta = () => ({ baseUrl: chatwoot.url, accountId: '1', token: 'token-crm-de-prueba' });
const cw = { url: 'https://chat.ejemplo.invalid', cuentaId: '1', token: 't' } as never;

describe('Funciones nativas · CRM_CHATWOOT_TECNICOS', () => {
  it('ids separados por comas, sin repetidos', () => {
    assert.deepEqual(opcionesFuncionesNativas(cw, { CRM_CHATWOOT_TECNICOS: '7,12,19' }).tecnicos, [7, 12, 19]);
    assert.deepEqual(opcionesFuncionesNativas(cw, { CRM_CHATWOOT_TECNICOS: ' 7, 12 ,7' }).tecnicos, [7, 12]);
  });

  it('sin ella, vacía o con algo que no es un id: nadie es técnico (no se abre a todos por una errata)', () => {
    assert.deepEqual(opcionesFuncionesNativas(cw, {}).tecnicos, []);
    assert.deepEqual(opcionesFuncionesNativas(cw, { CRM_CHATWOOT_TECNICOS: '' }).tecnicos, []);
    assert.deepEqual(opcionesFuncionesNativas(cw, { CRM_CHATWOOT_TECNICOS: '7,siete' }).tecnicos, []);
    assert.deepEqual(opcionesFuncionesNativas(cw, { CRM_CHATWOOT_TECNICOS: '7,' }).tecnicos, []);
    assert.deepEqual(opcionesFuncionesNativas(cw, { CRM_CHATWOOT_TECNICOS: '0' }).tecnicos, []);
  });

  it('la ruta es pública para la guardia del CRM y está en AppModule con sus opciones', () => {
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorFuncionesNativas.prototype.consultar), true);
    assert.ok((Reflect.getMetadata('controllers', AppModule) as unknown[]).includes(ControladorFuncionesNativas));
    assert.ok((PROVEEDORES_BOTONES_IA as { provide?: unknown }[]).some((p) => p.provide === OPCIONES_FUNCIONES_NATIVAS));
  });
});

describe('Funciones nativas · GET /api/chatwoot-botones/funciones-nativas', () => {
  let app: INestApplication;
  let base: string;
  before(async () => {
    ({ app, base } = await levantar({ cuenta: cuenta(), tecnicos: [7, 12, 19] }));
  });
  after(async () => {
    await app.close();
  });

  it('un administrador en la lista (7): técnico, sin caché', async () => {
    const r = await pedir(base, sesion('tok-admin-7'));
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { tecnico: true });
    assert.equal(r.cache, 'no-store');
  });

  it('un administrador fuera de la lista (22, «Prueba - Administrador»): no es técnico', async () => {
    assert.deepEqual((await pedir(base, sesion('tok-admin-22'))).json, { tecnico: false });
  });

  it('una asesora (agent) con el id en la lista: no es técnico (hace falta ser administrador)', async () => {
    assert.deepEqual((await pedir(base, sesion('tok-agente-12'))).json, { tecnico: false });
  });

  it('sin sesión, o una sesión de otra cuenta: 401', async () => {
    assert.equal((await pedir(base)).status, 401);
    assert.equal((await pedir(base, sesion('tok-otra-cuenta'))).status, 401);
  });

  it('Chatwoot caído: 502, nunca técnico', async () => {
    chatwoot.caido = true;
    const r = await pedir(base, sesion('tok-admin-7'));
    assert.equal(r.status, 502);
    assert.equal(r.json?.tecnico, undefined);
  });
});

describe('Funciones nativas · sin lista', () => {
  it('con la lista vacía (o sin opciones), nadie es técnico y no se pregunta a Chatwoot', async () => {
    for (const opciones of [{ cuenta: cuenta(), tecnicos: [] }, null]) {
      const { app, base } = await levantar(opciones);
      try {
        assert.deepEqual((await pedir(base, sesion('tok-admin-7'))).json, { tecnico: false });
      } finally {
        await app.close();
      }
    }
    assert.deepEqual(chatwoot.peticiones, []);
  });
});
