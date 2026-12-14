import 'reflect-metadata';
import { AppModule } from '../src/app.module';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { CasosPanelEjecutivo, type SemaforoIntegraciones } from '../src/modulos/supervision/casos-panel-ejecutivo';
import { TIEMPO_SONDA_MS } from '../src/modulos/supervision/sondas-integraciones';
import { contextoDe } from './apoyo-casos';

/**
 * Semáforo de integraciones con sondas reales ( M6,
 * «incluido Chatwoot»; K-12).
 *
 * Sin red: cada servicio es un servidor HTTP falso en 127.0.0.1 (Chatwoot,
 * agente y pasarela).
 * Un servicio «caído» es un servidor que acepta la conexión y no contesta
 * nunca: el caso que más tarda en descubrirse.
 */

type Manejador = (peticion: IncomingMessage, respuesta: ServerResponse) => void;

interface Falso {
  url: string;
  peticiones: { ruta: string; token: string | undefined }[];
  manejar: Manejador;
  servidor: Server;
}

async function levantar(manejar: Manejador): Promise<Falso> {
  const falso = { peticiones: [], manejar } as unknown as Falso;
  falso.servidor = createServer((peticion, respuesta) => {
    falso.peticiones.push({ ruta: peticion.url ?? '', token: peticion.headers['api_access_token'] as string | undefined });
    falso.manejar(peticion, respuesta);
  });
  await new Promise<void>(resolver => falso.servidor.listen(0, '127.0.0.1', resolver));
  falso.url = `http://127.0.0.1:${(falso.servidor.address() as AddressInfo).port}`;
  return falso;
}

function json(respuesta: ServerResponse, status: number, cuerpo: unknown): void {
  respuesta.writeHead(status, { 'content-type': 'application/json' });
  respuesta.end(JSON.stringify(cuerpo));
}

/** Acepta y no contesta: el servicio «colgado». Se cierra al final con closeAllConnections. */
const colgado: Manejador = () => undefined;

const TOKEN_CHATWOOT = 'token-admin-de-prueba';
const TOKEN_LECTURA = 'token-lectura-de-prueba';
const TOKEN_AGENTE = 'x'.repeat(40);

const BANDEJAS = {
  payload: [
    { id: 1, name: 'WhatsApp CRM', channel_type: 'Channel::Api' },
    // provider_config no debe copiarse a ningún sitio (MT34).
    { id: 4, name: 'WhatsApp Negocio', channel_type: 'Channel::Whatsapp', provider_config: { api_key: 'SECRETO-META' } },
  ],
};

let chatwoot: Falso;
let agente: Falso;
let pasarela: Falso;
// la propia API del CRM (sus casos están en sonda-crm.test.ts).
let crm: Falso;
let cerrado: string;

const manejadorChatwoot: Manejador = (peticion, respuesta) => {
  if (peticion.url === '/api/v1/profile') return json(respuesta, 200, { id: 7 });
  if (peticion.url === '/api/v1/accounts/1/inboxes') return json(respuesta, 200, BANDEJAS);
  json(respuesta, 404, {});
};
const manejadorAgente: Manejador = (peticion, respuesta) =>
  peticion.url === '/salud' ? json(respuesta, 200, { estado: 'ok', servicio: 'agente-ia' }) : json(respuesta, 404, {});
const manejadorPasarela: Manejador = (peticion, respuesta) => {
  if (peticion.url !== '/health/liveliness') return json(respuesta, 404, {});
  respuesta.writeHead(200, { 'content-type': 'application/json' });
  respuesta.end('"I\'m alive!"');
};
const manejadorCrm: Manejador = (peticion, respuesta) =>
  peticion.url === '/api/salud' ? json(respuesta, 200, { estado: 'ok', servicio: 'crm' }) : json(respuesta, 404, {});

before(async () => {
  chatwoot = await levantar(manejadorChatwoot);
  agente = await levantar(manejadorAgente);
  pasarela = await levantar(manejadorPasarela);
  crm = await levantar(manejadorCrm);
  // Un puerto que estuvo abierto y ya no: «connection refused».
  const efimero = await levantar(colgado);
  cerrado = efimero.url;
  await new Promise<void>(resolver => efimero.servidor.close(() => resolver()));
});

after(async () => {
  for (const falso of [chatwoot, agente, pasarela, crm]) {
    falso.servidor.closeAllConnections();
    await new Promise<void>(resolver => falso.servidor.close(() => resolver()));
  }
});

function restablecer(): void {
  chatwoot.manejar = manejadorChatwoot;
  agente.manejar = manejadorAgente;
  pasarela.manejar = manejadorPasarela;
  crm.manejar = manejadorCrm;
  for (const falso of [chatwoot, agente, pasarela, crm]) falso.peticiones.length = 0;
}

interface Opciones {
  entorno?: Record<string, string | undefined>;
  chatwoot?: boolean;
  agenteToken?: string | null;
  base?: () => Promise<unknown>;
  tiempoMs?: number;
}

function entornoBase(): Record<string, string | undefined> {
  return {
    CHATWOOT_TOKEN_LECTURA: TOKEN_LECTURA,
    AGENTE_IA_URL: agente.url,
    CRM_SONDA_LLM_URL: pasarela.url,
    CRM_SONDA_API_URL: crm.url,
  };
}

function casos(opciones: Opciones = {}): { casos: CasosPanelEjecutivo } {
  const configuracion = {
    chatwoot: opciones.chatwoot === false ? null : { url: chatwoot.url, token: TOKEN_CHATWOOT, cuentaId: '1', inboxId: '4', equipoRecepcionId: null },
    agenteTokenServicio: opciones.agenteToken === undefined ? TOKEN_AGENTE : opciones.agenteToken,
  };
  const db = { query: opciones.base ?? (async () => ({ rows: [{ uno: 1 }], rowCount: 1 })) };
  const c = new CasosPanelEjecutivo(db as never, configuracion as never);
  c.entorno = { ...entornoBase(), ...(opciones.entorno ?? {}) };
  c.cacheMs = 0;
  if (opciones.tiempoMs !== undefined) c.tiempoSondaMs = opciones.tiempoMs;
  return { casos: c };
}

const contexto = () => contextoDe(randomUUID(), randomUUID(), 'admin');

function estados(semaforo: SemaforoIntegraciones): Record<string, string> {
  return Object.fromEntries(semaforo.items.map(i => [i.codigo, i.estado]));
}

function de(semaforo: SemaforoIntegraciones, codigo: string) {
  const encontrado = semaforo.items.find(i => i.codigo === codigo);
  assert.ok(encontrado, `falta ${codigo}`);
  return encontrado;
}

describe('semáforo de integraciones con sondas reales (K-12)', () => {
  it('con todo arriba: cada integración real en «ok», incluido Chatwoot, y Mercado Pago sigue «simulado»', async () => {
    restablecer();
    const { casos: c } = casos();
    const semaforo = await c.integraciones(contexto());
    assert.deepEqual(estados(semaforo), {
      'crm-api': 'ok',
      postgres: 'ok',
      chatwoot: 'ok',
      whatsapp: 'ok',
      'agente-ia': 'ok',
      'llm-gateway': 'ok',
      mercadopago: 'simulado',
    });
    assert.match(de(semaforo, 'whatsapp').detalle, /4 «WhatsApp Negocio»/);
    assert.equal(semaforo.tiempoMaximoMs, TIEMPO_SONDA_MS);
    assert.ok(!Number.isNaN(Date.parse(semaforo.comprobadoEn)));
    // Chatwoot se consulta con el token de lectura, como LectorChatwoot.
    assert.ok(chatwoot.peticiones.length >= 2);
    // (fila 18): además, UNA lectura de las bandejas con el de administración, para decir qué línea no lee el CRM.
    const conAdmin = chatwoot.peticiones.filter(p => p.token !== TOKEN_LECTURA);
    assert.deepEqual(conAdmin.map(p => [p.ruta, p.token]), [['/api/v1/accounts/1/inboxes', TOKEN_CHATWOOT]]);
    assert.ok(chatwoot.peticiones.filter(p => p.token !== TOKEN_CHATWOOT).every(p => p.token === TOKEN_LECTURA));
    assert.equal(de(semaforo, 'chatwoot').aviso, undefined, 'las dos ven las mismas bandejas: sin aviso');
    // La pasarela se sondea sin tocar ningún modelo.
    assert.deepEqual(pasarela.peticiones.map(p => p.ruta), ['/health/liveliness']);
    // La API del CRM, por su salud pública y sin token.
    assert.deepEqual(crm.peticiones.map(p => [p.ruta, p.token]), [['/api/salud', undefined]]);
  });

  it('nada del semáforo lleva un token, una URL ni lo que venía en provider_config', async () => {
    restablecer();
    const texto = JSON.stringify(await casos().casos.integraciones(contexto()));
    for (const secreto of [TOKEN_CHATWOOT, TOKEN_LECTURA, TOKEN_AGENTE, 'SECRETO-META', '127.0.0.1', 'http']) {
      assert.equal(texto.includes(secreto), false, secreto);
    }
  });

  it('un servicio colgado da «error» en ≤ 5 s con el tiempo máximo de fábrica, y no frena a los demás', async () => {
    restablecer();
    agente.manejar = colgado;
    const { casos: c } = casos();
    assert.equal(c.tiempoSondaMs, TIEMPO_SONDA_MS);
    const inicio = Date.now();
    const semaforo = await c.integraciones(contexto());
    const transcurrido = Date.now() - inicio;
    assert.ok(transcurrido < 5_000, `tardó ${transcurrido} ms`);
    assert.ok(transcurrido >= TIEMPO_SONDA_MS - 50, `no esperó al tope (${transcurrido} ms)`);
    assert.equal(de(semaforo, 'agente-ia').estado, 'error');
    assert.match(de(semaforo, 'agente-ia').detalle, /no respondió en 4 s/);
    assert.equal(de(semaforo, 'chatwoot').estado, 'ok');
    agente.servidor.closeAllConnections();
  });

  it('un puerto cerrado da «error» sin esperar al tope', async () => {
    restablecer();
    const { casos: c } = casos({ entorno: { CRM_SONDA_LLM_URL: cerrado } });
    const inicio = Date.now();
    const semaforo = await c.integraciones(contexto());
    assert.ok(Date.now() - inicio < 2_000);
    assert.equal(de(semaforo, 'llm-gateway').estado, 'error');
    assert.match(de(semaforo, 'llm-gateway').detalle, /no se pudo conectar/);
  });

  it('Chatwoot caído o que rechaza el token: Chatwoot y WhatsApp en «error», con el código', async () => {
    restablecer();
    chatwoot.manejar = (_p, r) => json(r, 401, { error: 'x' });
    const semaforo = await casos().casos.integraciones(contexto());
    assert.equal(de(semaforo, 'chatwoot').estado, 'error');
    assert.match(de(semaforo, 'chatwoot').detalle, /no acepta la conexión del CRM/);
    assert.equal(de(semaforo, 'whatsapp').estado, 'error');
    assert.match(de(semaforo, 'whatsapp').detalle, /401/);
  });

  it('sin Chatwoot configurado: «sin configurar», sin llamar a nada', async () => {
    restablecer();
    const semaforo = await casos({ chatwoot: false }).casos.integraciones(contexto());
    assert.equal(de(semaforo, 'chatwoot').estado, 'sin_configurar');
    assert.equal(de(semaforo, 'whatsapp').estado, 'sin_configurar');
    assert.equal(chatwoot.peticiones.length, 0);
  });

  it('WhatsApp: sin bandeja de WhatsApp, fuera de CHATWOOT_BANDEJAS_CRM o pidiendo reconectar → «error»', async () => {
    restablecer();
    chatwoot.manejar = (p, r) =>
      p.url === '/api/v1/profile' ? json(r, 200, { id: 7 }) : json(r, 200, { payload: [{ id: 1, name: 'API', channel_type: 'Channel::Api' }] });
    let semaforo = await casos().casos.integraciones(contexto());
    assert.equal(de(semaforo, 'whatsapp').estado, 'error');
    assert.match(de(semaforo, 'whatsapp').detalle, /ninguna línea de WhatsApp/);

    restablecer();
    semaforo = await casos({ entorno: { CHATWOOT_BANDEJAS_CRM: '1' } }).casos.integraciones(contexto());
    assert.equal(de(semaforo, 'whatsapp').estado, 'error');
    assert.match(de(semaforo, 'whatsapp').detalle, /entre las que lee el CRM/);

    restablecer();
    semaforo = await casos({ entorno: { CHATWOOT_BANDEJAS_CRM: '4' } }).casos.integraciones(contexto());
    assert.equal(de(semaforo, 'whatsapp').estado, 'ok');

    chatwoot.manejar = (p, r) =>
      p.url === '/api/v1/profile'
        ? json(r, 200, { id: 7 })
        : json(r, 200, { payload: [{ id: 4, name: 'WhatsApp Negocio', channel_type: 'Channel::Whatsapp', reauthorization_required: true }] });
    semaforo = await casos().casos.integraciones(contexto());
    assert.equal(de(semaforo, 'whatsapp').estado, 'error');
    assert.match(de(semaforo, 'whatsapp').detalle, /volver a conectar la línea 4/);
  });

  it('agente degradado (503) → «error»; sin AGENTE_TOKEN_SERVICIO, agente y pasarela «sin configurar» sin llamar', async () => {
    restablecer();
    agente.manejar = (_p, r) => json(r, 503, { estado: 'degradado', base: false, cola: true });
    let semaforo = await casos().casos.integraciones(contexto());
    assert.equal(de(semaforo, 'agente-ia').estado, 'error');
    assert.match(de(semaforo, 'agente-ia').detalle, /su base o su cola no contestan/);

    restablecer();
    semaforo = await casos({ agenteToken: null }).casos.integraciones(contexto());
    assert.equal(de(semaforo, 'agente-ia').estado, 'sin_configurar');
    assert.equal(de(semaforo, 'llm-gateway').estado, 'sin_configurar');
    assert.equal(agente.peticiones.length + pasarela.peticiones.length, 0);
  });

  it('una URL del agente o de la pasarela fuera de la red interna no se llama', async () => {
    restablecer();
    const semaforo = await casos({
      entorno: { AGENTE_IA_URL: 'https://agente.ejemplo.invalid', CRM_SONDA_LLM_URL: 'http://llm.ejemplo.invalid/ruta' },
    }).casos.integraciones(contexto());
    assert.equal(de(semaforo, 'agente-ia').estado, 'error');
    assert.match(de(semaforo, 'agente-ia').detalle, /dirección de la IA está mal configurada/);
    assert.equal(de(semaforo, 'llm-gateway').estado, 'error');
    assert.match(de(semaforo, 'llm-gateway').detalle, /servicio de la IA está mal configurada/);
  });

  it('la base de datos que falla o se cuelga → «error»', async () => {
    restablecer();
    let semaforo = await casos({
      base: async () => {
        throw new Error('caída');
      },
    }).casos.integraciones(contexto());
    assert.equal(de(semaforo, 'postgres').estado, 'error');

    semaforo = await casos({ base: () => new Promise(() => undefined), tiempoMs: 150 }).casos.integraciones(contexto());
    assert.equal(de(semaforo, 'postgres').estado, 'error');
    assert.match(de(semaforo, 'postgres').detalle, /no respondió/);
  });

  it('varias consultas seguidas comparten una comprobación mientras vale (cacheMs)', async () => {
    restablecer();
    const { casos: c } = casos();
    c.cacheMs = 60_000;
    const [a, b] = await Promise.all([c.integraciones(contexto()), c.integraciones(contexto())]);
    await c.integraciones(contexto());
    assert.equal(a, b);
    assert.equal(agente.peticiones.length, 1);
  });

  it('sin cuenta no hay semáforo (como antes)', async () => {
    restablecer();
    const sinCuenta = { ...contexto(), cuentaId: null };
    await assert.rejects(casos().casos.integraciones(sinCuenta as never));
  });
});

describe('inyección en producción (CasosPanelEjecutivo)', () => {
  it('cada parámetro del constructor lleva su token explícito y AppModule lo provee (sin tocar app.module.ts)', () => {
    const proveedores = (Reflect.getMetadata('providers', AppModule) as unknown[]).flat(3);
    const tokens = new Set(proveedores.map(p => (typeof p === 'function' ? p : (p as { provide?: unknown }).provide)));
    const propios = Reflect.getMetadata('self:paramtypes', CasosPanelEjecutivo) as { index: number; param: unknown }[];
    assert.equal(propios.length, CasosPanelEjecutivo.length, 'todos los parámetros con @Inject');
    for (const { index, param } of propios) assert.ok(tokens.has(param), `parámetro ${index} sin proveedor`);
    assert.ok(tokens.has(CasosPanelEjecutivo));
  });
});
