import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CONTROLADORES_BOTONES_IA } from '../src/modulos/chatwoot-botones';
import { OPCIONES_BOTONES_IA } from '../src/modulos/chatwoot-botones/controlador-botones-ia';
import { ControladorNumerosQr, leadsQueSeBorran, OPCIONES_NUMEROS_QR, type OpcionesNumerosQr } from '../src/modulos/chatwoot-botones/numeros-qr';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { auditoriaDe, baseConTransaccion, crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Quitar número» de «Números por QR» (`numeros-qr.ts`, rutas `/:instancia/quitar`). Lo que se fija:
 * - solo el administrador permitido (401/403 sin tocar nada); una bandeja que no es la línea por QR de la instancia
 *   (la 5, `Channel::Api` sin webhook) es un 422 y no se borra nada;
 * - el resumen da los conteos reales (conversaciones de la bandeja, leads que se borran, contactos que se borran);
 * - confirmar exige escribir el nombre del número (422 `errores.confirmacion`, nada borrado);
 * - el orden y el alcance: logout y borrado de la instancia en Evolution; en Chatwoot SOLO los contactos sin otra
 *   conversación y la bandeja del número; en el CRM SOLO los leads que nacieron en ella sin actividad en otra línea, con
 *   sus fichas y gestiones, y un `lead_eliminado` por cada uno; `numero_qr_quitado` con los conteos y sin nombres;
 * - si algo falla a mitad, el informe lo dice, el número sigue y repetir termina el trabajo (también sin la bandeja);
 * - sin la foto de Chatwoot del sincronizador no se borra ningún lead a ciegas (503).
 * Ninguna prueba sale a la red: Chatwoot y Evolution son servidores falsos en 127.0.0.1. Datos inventados ([EJEMPLO]).
 */

const API_KEY = 'evolution-clave-de-prueba-NO-DEBE-SALIR-0123456789';
const TOKEN_CW_EVOLUTION = 'token-chatwoot-de-evolution-NO-DEBE-SALIR-0123456789';
const TOKEN_CRM = 'token-admin-crm-de-prueba-0123456789';
const A = 'qr-0123456789abcdef';
const B = 'qr-fedcba9876543210';
const D = 'qr-00000000000000dd';
const NOMBRE_A = 'QR · Recepción [EJEMPLO]';

const sesion = (token: string) => ({ 'X-Cw-Access-Token': token, 'X-Cw-Client': 'cli', 'X-Cw-Uid': `${token}@ejemplo.invalid` });
const ADMIN_7 = sesion('tok-admin-7');
const ADMIN_8 = sesion('tok-admin-8');
const AGENTE = sesion('tok-agente');

// ── Chatwoot falso ──────────────────────────────────────────────────────────────────────────────────────────────────

interface ConversacionFalsa {
  id: number;
  inbox_id: number;
  contacto: number;
}

interface ChatwootFalso {
  url: string;
  peticiones: string[];
  bandejas: Record<string, unknown>[];
  conversaciones: ConversacionFalsa[];
  contactos: Set<number>;
  /** Un código = responde eso al DELETE de la bandeja. */
  fallaBorrarBandeja: number | null;
  cerrar(): Promise<void>;
}

async function chatwootFalso(): Promise<ChatwootFalso> {
  const estado = { peticiones: [] as string[], bandejas: [] as Record<string, unknown>[], conversaciones: [] as ConversacionFalsa[], contactos: new Set<number>(), fallaBorrarBandeja: null as number | null };
  const servidor: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x');
    estado.peticiones.push(`${req.method} ${url.pathname}`);
    const responder = (codigo: number, datos: unknown) => {
      res.writeHead(codigo, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(datos));
    };
    const conv = (c: ConversacionFalsa) => ({ id: c.id, inbox_id: c.inbox_id, meta: { sender: { id: c.contacto, name: 'Persona [EJEMPLO]' } } });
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
      // conversation_finder.rb: sin status=all solo las abiertas; 25 por página.
      if (url.searchParams.get('status') !== 'all' || url.searchParams.get('assignee_type') !== 'all') return responder(200, { data: { meta: { all_count: 0 }, payload: [] } });
      const bandeja = Number(url.searchParams.get('inbox_id'));
      const todas = estado.conversaciones.filter((c) => c.inbox_id === bandeja);
      const pagina = Number(url.searchParams.get('page') ?? '1');
      return responder(200, { data: { meta: { all_count: todas.length }, payload: todas.slice((pagina - 1) * 25, pagina * 25).map(conv) } });
    }
    let m = /^\/contacts\/(\d+)\/conversations$/.exec(ruta);
    if (req.method === 'GET' && m) {
      const id = Number(m[1]);
      if (!estado.contactos.has(id)) return responder(404, { error: 'no existe' });
      return responder(200, { payload: estado.conversaciones.filter((c) => c.contacto === id).slice(0, 20).map(conv) });
    }
    m = /^\/contacts\/(\d+)$/.exec(ruta);
    if (req.method === 'DELETE' && m) {
      const id = Number(m[1]);
      if (!estado.contactos.has(id)) return responder(404, { error: 'no existe' });
      estado.contactos.delete(id);
      estado.conversaciones = estado.conversaciones.filter((c) => c.contacto !== id);
      res.writeHead(200);
      return res.end();
    }
    m = /^\/inboxes\/(\d+)$/.exec(ruta);
    if (req.method === 'DELETE' && m) {
      const id = Number(m[1]);
      if (estado.fallaBorrarBandeja) return responder(estado.fallaBorrarBandeja, { error: 'caído' });
      if (!estado.bandejas.some((b) => b.id === id)) return responder(404, { error: 'no existe' });
      estado.bandejas = estado.bandejas.filter((b) => b.id !== id);
      estado.conversaciones = estado.conversaciones.filter((c) => c.inbox_id !== id);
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

// ── Evolution API 2.3.7 falso (las formas de respuesta del tag 2.3.7, citadas en numeros-qr.ts) ────────────────────

interface EvolutionFalso {
  url: string;
  peticiones: string[];
  instancias: Map<string, { estado: 'open' | 'close'; nameInbox: string }>;
  fallaBorrar: number | null;
  cerrar(): Promise<void>;
}

async function evolutionFalso(): Promise<EvolutionFalso> {
  const estado = { peticiones: [] as string[], instancias: new Map<string, { estado: 'open' | 'close'; nameInbox: string }>(), fallaBorrar: null as number | null };
  const servidor: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x');
    estado.peticiones.push(`${req.method} ${url.pathname}`);
    const responder = (codigo: number, datos: unknown) => {
      res.writeHead(codigo, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(datos));
    };
    const error = (codigo: number, mensaje: string) => responder(codigo, { status: codigo, error: 'Error', response: { message: [mensaje] } });
    const m = /^\/instance\/(connectionState|logout|delete)\/([^/]+)$/.exec(url.pathname);
    if (m && !estado.instancias.has(m[2]!)) return error(404, `The "${m[2]}" instance does not exist`);
    if (req.headers.apikey !== API_KEY) return error(401, 'Unauthorized');
    if (req.method === 'GET' && url.pathname === '/instance/fetchInstances') {
      return responder(200, [...estado.instancias].map(([name, i]) => ({ name, connectionStatus: i.estado, Chatwoot: { nameInbox: i.nameInbox, token: TOKEN_CW_EVOLUTION } })));
    }
    if (!m) return error(404, 'Not Found');
    const i = estado.instancias.get(m[2]!)!;
    if (req.method === 'GET' && m[1] === 'connectionState') return responder(200, { instance: { instanceName: m[2], state: i.estado } });
    if (req.method === 'DELETE' && m[1] === 'logout') {
      if (i.estado === 'close') return error(400, `The "${m[2]}" instance is not connected`);
      i.estado = 'close';
      return responder(200, { status: 'SUCCESS', error: false, response: { message: 'Instance logged out' } });
    }
    if (req.method === 'DELETE' && m[1] === 'delete') {
      if (estado.fallaBorrar) return error(estado.fallaBorrar, 'falla');
      estado.instancias.delete(m[2]!);
      return responder(200, { status: 'SUCCESS', error: false, response: { message: 'Instance deleted' } });
    }
    error(404, 'Not Found');
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  return Object.assign(estado, {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    cerrar: () => new Promise<void>((listo) => servidor.close(() => listo())),
  });
}

// ── Escenario ───────────────────────────────────────────────────────────────────────────────────────────────────────

let pg: PGlite;
let cuentaId: string;
let chatwoot: ChatwootFalso;
let evolution: EvolutionFalso;
/** La foto del sincronizador (lo que el CRM sabe de las conversaciones de Chatwoot). */
let foto: { bandejaId: number; contactoId: number | null; identidadHash: string | null }[] = [];
let fotoLista = true;
/** true: el siguiente `DELETE FROM leads` falla (un fallo del CRM a mitad). */
let fallarBorradoLead = false;
const leads: Record<'L1' | 'L2' | 'L3' | 'L4', string> = { L1: '', L2: '', L3: '', L4: '' };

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

async function crearLeadQr(hash: string, origen: string, bandejaId: number | null): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen) VALUES ($1,$2,'Persona [EJEMPLO]','+57300',$3,'whatsapp','nuevo',$4)`,
    [id, cuentaId, hash, origen],
  );
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, despues) VALUES ($1,$2,NULL,'lead_creado','lead',$3,$4::jsonb)`,
    [randomUUID(), cuentaId, id, JSON.stringify({ estado: 'nuevo', utmOrigen: origen, origen: 'crm_chatwoot', ...(bandejaId ? { bandejaId } : {}) })],
  );
  await pg.query(`INSERT INTO ficha_ia_campos (cuenta_id, persona_tipo, persona_id, campo, valor_cifrado, fuente) VALUES ($1,'lead',$2,'servicio','x','equipo')`, [cuentaId, id]);
  await pg.query(`INSERT INTO interacciones (id, cuenta_id, lead_id, tipo, resultado) VALUES ($1,$2,$3,'llamada_saliente','contesto')`, [randomUUID(), cuentaId, id]);
  return id;
}

beforeEach(async () => {
  olvidarSesionesChatwoot();
  fotoLista = true;
  fallarBorradoLead = false;
  await pg.query(`DELETE FROM interacciones`);
  await pg.query(`DELETE FROM ficha_ia_campos`);
  await pg.query(`DELETE FROM leads`);
  // Cada prueba empieza sin el rastro de la anterior (un `numero_qr_quitar_iniciado` viejo cambiaría lo que se prueba).
  // La auditoría es inmutable (001, trigger): solo aquí, en una base de prueba, se vacía.
  await pg.query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_no_update`);
  await pg.query(`DELETE FROM auditoria`);
  await pg.query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_no_update`);
  chatwoot.peticiones.length = 0;
  chatwoot.fallaBorrarBandeja = null;
  chatwoot.bandejas = [
    { id: 4, name: 'WhatsApp +57 300 [EJEMPLO]', channel_type: 'Channel::Whatsapp' },
    { id: 5, name: 'WhatsApp CRM [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: '' },
    { id: 21, name: NOMBRE_A, channel_type: 'Channel::Api', webhook_url: `https://evo.ejemplo.invalid/chatwoot/webhook/${A}` },
    { id: 22, name: 'QR · Caja [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: `https://evo.ejemplo.invalid/chatwoot/webhook/${B}` },
  ];
  // 101: solo en la 21 (dos conversaciones) · 102: en la 21 y en la 4 · 103: solo en la 22 · 104: solo en la 4.
  chatwoot.conversaciones = [
    { id: 1, inbox_id: 21, contacto: 101 },
    { id: 2, inbox_id: 21, contacto: 101 },
    { id: 3, inbox_id: 21, contacto: 102 },
    { id: 4, inbox_id: 4, contacto: 102 },
    { id: 5, inbox_id: 22, contacto: 103 },
    { id: 6, inbox_id: 4, contacto: 104 },
  ];
  chatwoot.contactos = new Set([101, 102, 103, 104]);
  evolution.peticiones.length = 0;
  evolution.fallaBorrar = null;
  evolution.instancias = new Map([
    [A, { estado: 'open' as const, nameInbox: NOMBRE_A }],
    [B, { estado: 'open' as const, nameInbox: 'QR · Caja [EJEMPLO]' }],
    // Evolution la llama como la bandeja 5, que NO es una línea por QR (sin webhook): no se toca.
    [D, { estado: 'close' as const, nameInbox: 'WhatsApp CRM [EJEMPLO]' }],
  ]);
  // L1 nació en la 21 (contacto 101) · L2 nació en la 21 pero escribe también por la 4 (102) · L3 nació en la 22 ·
  // L4 nació en la 4 (origen whatsapp).
  leads.L1 = await crearLeadQr('hash-101', 'whatsapp_qr', 21);
  leads.L2 = await crearLeadQr('hash-102', 'whatsapp_qr', 21);
  leads.L3 = await crearLeadQr('hash-103', 'whatsapp_qr', 22);
  leads.L4 = await crearLeadQr('hash-104', 'whatsapp', null);
  foto = [
    { bandejaId: 21, contactoId: 101, identidadHash: 'hash-101' },
    { bandejaId: 21, contactoId: 102, identidadHash: 'hash-102' },
    { bandejaId: 4, contactoId: 102, identidadHash: 'hash-102' },
    { bandejaId: 22, contactoId: 103, identidadHash: 'hash-103' },
    { bandejaId: 4, contactoId: 104, identidadHash: 'hash-104' },
  ];
});

function opcionesDePrueba(cambios: Partial<OpcionesNumerosQr> = {}): OpcionesNumerosQr {
  return {
    activo: true,
    cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM },
    usuarios: [7],
    evolution: { url: evolution.url, apiKey: API_KEY, chatwootToken: TOKEN_CW_EVOLUTION, chatwootUrl: 'http://chatwoot-negocio-rails:3000' },
    ...cambios,
  };
}

async function levantar(opciones: OpcionesNumerosQr = opcionesDePrueba()): Promise<{ app: INestApplication; base: string }> {
  const base = baseConTransaccion(pg);
  const db = {
    ...base,
    transaccion: <T>(trabajo: (cliente: any) => Promise<T>) =>
      base.transaccion((cliente: any) =>
        trabajo({
          query: async (sql: string, valores: unknown[]) => {
            if (fallarBorradoLead && sql.startsWith('DELETE FROM leads')) {
              fallarBorradoLead = false;
              throw new Error('la base se cayó [prueba]');
            }
            return cliente.query(sql, valores);
          },
        }),
      ),
  };
  const sincronizador = {
    estado: () => ({ ultimaSincronizacion: fotoLista ? new Date().toISOString() : null }),
    todas: () => (fotoLista ? foto : []),
  };
  @Module({
    controllers: CONTROLADORES_BOTONES_IA,
    providers: [
      { provide: OPCIONES_BOTONES_IA, useValue: { cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM }, lineas: [] } },
      { provide: OPCIONES_NUMEROS_QR, useValue: opciones },
      { provide: BaseDatos, useValue: db },
      { provide: Auditor, useFactory: () => new Auditor(db as never) },
      { provide: SincronizadorChatwoot, useValue: sincronizador },
    ],
  })
  class ModuloPrueba {}
  const app = await NestFactory.create(ModuloPrueba, { logger: false });
  app.setGlobalPrefix('api');
  app.useGlobalFilters(new FiltroErrores());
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
  return { status: r.status, cache: r.headers.get('cache-control'), texto, json: (texto ? JSON.parse(texto) : null) as any };
}

const existentes = async () => new Set((await pg.query<{ id: string }>(`SELECT id FROM leads`)).rows.map((f) => f.id));
const borradosEnChatwoot = () => chatwoot.peticiones.filter((p) => p.startsWith('DELETE'));
const destructivasEnEvolution = () => evolution.peticiones.filter((p) => p.startsWith('DELETE'));

describe('Quitar número · reglas puras y registro', () => {
  it('las dos rutas son públicas para la guardia del CRM (la sesión es la de Chatwoot)', () => {
    for (const ruta of ['resumenQuitar', 'quitar'] as const) assert.equal(Reflect.getMetadata(PUBLICO, ControladorNumerosQr.prototype[ruta]), true, ruta);
  });

  it('leadsQueSeBorran: se queda el lead con su teléfono en otra bandeja o con su contacto conservado', () => {
    const fotoPura = [
      { bandejaId: 21, contactoId: 1, identidadHash: 'h1' },
      { bandejaId: 21, contactoId: 2, identidadHash: 'h2' },
      { bandejaId: 6, contactoId: 9, identidadHash: 'h2' },
      { bandejaId: 21, contactoId: 3, identidadHash: 'h3' },
    ];
    const candidatos = [
      { id: 'a', telefonoHash: 'h1' },
      { id: 'b', telefonoHash: 'h2' },
      { id: 'c', telefonoHash: 'h3' },
      { id: 'd', telefonoHash: null },
    ];
    assert.deepEqual(leadsQueSeBorran(candidatos, 21, fotoPura, new Set([3])), { borrar: ['a', 'd'], conservados: 2 });
    assert.deepEqual(leadsQueSeBorran(candidatos, 21, fotoPura, new Set()), { borrar: ['a', 'c', 'd'], conservados: 1 });
  });
});

describe('Quitar número · puerta', () => {
  it('sin sesión 401; una asesora y un administrador fuera de la lista, 403; nadie borra nada', async () => {
    const { app, base } = await levantar();
    try {
      for (const metodo of ['GET', 'POST']) {
        assert.equal((await pedir(base, metodo, `/${A}/quitar`, {}, metodo === 'POST' ? { confirmacion: NOMBRE_A } : undefined)).status, 401);
        assert.equal((await pedir(base, metodo, `/${A}/quitar`, AGENTE, metodo === 'POST' ? { confirmacion: NOMBRE_A } : undefined)).status, 403);
        assert.equal((await pedir(base, metodo, `/${A}/quitar`, ADMIN_8, metodo === 'POST' ? { confirmacion: NOMBRE_A } : undefined)).status, 403);
      }
      assert.deepEqual(borradosEnChatwoot(), []);
      assert.deepEqual(evolution.peticiones, []);
      assert.equal((await existentes()).size, 4);
    } finally {
      await app.close();
    }
  });

  it('apagado: 404 y nadie se entera', async () => {
    const { app, base } = await levantar(opcionesDePrueba({ activo: false }));
    try {
      assert.equal((await pedir(base, 'GET', `/${A}/quitar`, ADMIN_7)).status, 404);
      assert.equal((await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, { confirmacion: NOMBRE_A })).status, 404);
      assert.deepEqual(chatwoot.peticiones, []);
      assert.deepEqual(evolution.peticiones, []);
    } finally {
      await app.close();
    }
  });

  it('una bandeja que no es la línea por QR de la instancia (la 5): 422 y no se toca nada; una instancia mal formada o inexistente, 422/404', async () => {
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', `/${D}/quitar`, ADMIN_7, { confirmacion: 'WhatsApp CRM [EJEMPLO]' });
      assert.equal(r.status, 422, r.texto);
      assert.equal(r.cache, 'no-store');
      assert.equal((await pedir(base, 'GET', `/${D}/quitar`, ADMIN_7)).status, 422);
      assert.equal((await pedir(base, 'POST', `/4/quitar`, ADMIN_7, { confirmacion: 'x' })).status, 422);
      assert.equal((await pedir(base, 'POST', `/qr-0000000000000099/quitar`, ADMIN_7, { confirmacion: 'x' })).status, 404);
      assert.deepEqual(borradosEnChatwoot(), []);
      assert.deepEqual(destructivasEnEvolution(), []);
      assert.ok(chatwoot.bandejas.some((b) => b.id === 5));
    } finally {
      await app.close();
    }
  });
});

describe('Quitar número · resumen y confirmación', () => {
  it('el resumen da los conteos reales y no borra nada', async () => {
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'GET', `/${A}/quitar`, ADMIN_7);
      assert.equal(r.status, 200, r.texto);
      assert.equal(r.cache, 'no-store');
      // 3 conversaciones en la 21; L1 se borra (L2 escribe también por la 4); 101 se borra (102 tiene otra conversación).
      assert.deepEqual(r.json, { instancia: A, nombre: NOMBRE_A, bandejaId: 21, conversaciones: 3, leads: 1, contactos: 1 });
      assert.deepEqual(borradosEnChatwoot(), []);
      assert.deepEqual(destructivasEnEvolution(), []);
    } finally {
      await app.close();
    }
  });

  it('sin la foto de Chatwoot en el CRM y con leads en juego: 503, no se borra ningún lead a ciegas', async () => {
    fotoLista = false;
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'GET', `/${A}/quitar`, ADMIN_7);
      assert.equal(r.status, 503, r.texto);
      assert.match(r.json.mensaje, /todavía no ha leído/);
    } finally {
      await app.close();
    }
  });

  it('confirmar sin el nombre exacto (sin contar mayúsculas): 422 errores.confirmacion y nada borrado', async () => {
    const { app, base } = await levantar();
    try {
      for (const cuerpo of [{}, { confirmacion: 'Recepción' }, { confirmacion: 42 }]) {
        const r = await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, cuerpo);
        assert.equal(r.status, 422, r.texto);
        assert.match(r.json.errores.confirmacion, /escribe el nombre del número/);
      }
      assert.deepEqual(borradosEnChatwoot(), []);
      assert.deepEqual(destructivasEnEvolution(), []);
      assert.equal((await existentes()).size, 4);
    } finally {
      await app.close();
    }
  });
});

describe('Quitar número · borrar', () => {
  it('borra solo lo de ese número, en orden, y lo deja auditado sin nombres', async () => {
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, { confirmacion: ` ${NOMBRE_A.toUpperCase()} ` });
      assert.equal(r.status, 200, r.texto);
      assert.equal(r.json.completo, true);
      assert.deepEqual(
        r.json.pasos.map((p: any) => `${p.paso}=${p.estado}`),
        ['desconectar=hecho', 'chatwoot=hecho', 'crm=hecho', 'evolution=hecho'],
      );
      assert.deepEqual(r.json.conteos, { conversaciones: 3, contactosBorrados: 1, contactosConservados: 1, leadsBorrados: 1, leadsConservados: 1 });
      // Evolution: logout y después borrar la instancia, y nada sobre las demás.
      assert.deepEqual(destructivasEnEvolution(), [`DELETE /instance/logout/${A}`, `DELETE /instance/delete/${A}`]);
      assert.ok(!evolution.instancias.has(A) && evolution.instancias.has(B));
      // Chatwoot: solo el contacto 101 y la bandeja 21.
      assert.deepEqual(borradosEnChatwoot(), ['DELETE /api/v1/accounts/1/contacts/101', 'DELETE /api/v1/accounts/1/inboxes/21']);
      assert.deepEqual(chatwoot.bandejas.map((b) => b.id), [4, 5, 22]);
      // CRM: solo L1, con su ficha y sus gestiones.
      const quedan = await existentes();
      assert.ok(!quedan.has(leads.L1) && quedan.has(leads.L2) && quedan.has(leads.L3) && quedan.has(leads.L4));
      assert.equal((await pg.query(`SELECT 1 FROM ficha_ia_campos WHERE persona_id = $1`, [leads.L1])).rows.length, 0);
      assert.equal((await pg.query(`SELECT 1 FROM interacciones WHERE lead_id = $1`, [leads.L1])).rows.length, 0);
      assert.equal((await pg.query(`SELECT 1 FROM interacciones`)).rows.length, 3);
      // Auditoría.
      const eliminados = await auditoriaDe(pg, 'lead_eliminado');
      assert.deepEqual(eliminados.map((f) => f.recurso_id), [leads.L1]);
      assert.equal(eliminados[0]!.despues.origen, 'numero_qr_quitado');
      const [quitado] = await auditoriaDe(pg, 'numero_qr_quitado');
      assert.ok(quitado);
      assert.equal(quitado.despues.chatwootUsuarioId, 7);
      assert.equal(quitado.despues.instancia, A);
      assert.equal(quitado.despues.bandejaId, 21);
      assert.equal(quitado.despues.leadsBorrados, 1);
      assert.equal(quitado.despues.conversaciones, 3);
      const filas = JSON.stringify(await pg.query(`SELECT despues FROM auditoria WHERE accion LIKE 'numero_qr_%'`));
      assert.ok(!filas.includes('Recepción') && !filas.includes('hash-'), 'sin nombre de la bandeja ni identidades');
      // Repetirlo cuando ya no queda nada: 404 (ni instancia ni bandeja), nada más se borra.
      chatwoot.peticiones.length = 0;
      assert.equal((await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, { confirmacion: NOMBRE_A })).status, 404);
      assert.deepEqual(borradosEnChatwoot(), []);
    } finally {
      await app.close();
    }
  });

  it('Chatwoot falla al borrar la bandeja: el informe lo dice, el número sigue en la lista y repetir termina', async () => {
    chatwoot.fallaBorrarBandeja = 500;
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, { confirmacion: NOMBRE_A });
      assert.equal(r.status, 200, r.texto);
      assert.equal(r.json.completo, false);
      assert.deepEqual(r.json.pasos.map((p: any) => `${p.paso}=${p.estado}`), ['desconectar=hecho', 'chatwoot=fallo', 'crm=pendiente', 'evolution=pendiente']);
      assert.match(r.json.pasos[1].detalle, /Chatwoot respondió 500/);
      assert.ok(evolution.instancias.has(A), 'la instancia sigue: el número sigue en la lista');
      assert.ok((await existentes()).has(leads.L1));
      assert.equal((await auditoriaDe(pg, 'numero_qr_quitar_incompleto')).length, 1);
      const lista = await pedir(base, 'GET', '', ADMIN_7);
      assert.ok(lista.json.numeros.some((n: any) => n.instancia === A));

      chatwoot.fallaBorrarBandeja = null;
      const otra = await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, { confirmacion: NOMBRE_A });
      assert.equal(otra.json.completo, true, otra.texto);
      // Ya estaba desconectado (400 de Evolution) y el contacto 101 ya no estaba.
      assert.equal(otra.json.pasos[0].estado, 'ya_estaba');
      assert.ok(!(await existentes()).has(leads.L1));
      assert.ok(!evolution.instancias.has(A));
    } finally {
      await app.close();
    }
  });

  it('el CRM falla tras borrar la bandeja: repetir borra los leads del plan anterior aunque la bandeja ya no esté', async () => {
    fallarBorradoLead = true;
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, { confirmacion: NOMBRE_A });
      assert.equal(r.json.completo, false, r.texto);
      assert.deepEqual(r.json.pasos.map((p: any) => p.estado), ['hecho', 'hecho', 'fallo', 'pendiente']);
      assert.ok(!chatwoot.bandejas.some((b) => b.id === 21));
      assert.ok((await existentes()).has(leads.L1));

      // Sin la bandeja, el nombre a escribir es el que Evolution conoce (el mismo que enseña la lista).
      const resumen = await pedir(base, 'GET', `/${A}/quitar`, ADMIN_7);
      assert.deepEqual(resumen.json, { instancia: A, nombre: NOMBRE_A, bandejaId: 21, conversaciones: 0, leads: 1, contactos: 0 });
      const otra = await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, { confirmacion: NOMBRE_A });
      assert.equal(otra.json.completo, true, otra.texto);
      assert.deepEqual(otra.json.pasos.map((p: any) => p.estado), ['ya_estaba', 'ya_estaba', 'hecho', 'hecho']);
      const quedan = await existentes();
      assert.ok(!quedan.has(leads.L1) && quedan.has(leads.L2) && quedan.has(leads.L3) && quedan.has(leads.L4));
      assert.equal((await auditoriaDe(pg, 'lead_eliminado')).length, 1);
    } finally {
      await app.close();
    }
  });

  it('Evolution falla al borrar la instancia: lo demás queda hecho y repetir solo borra la instancia', async () => {
    evolution.fallaBorrar = 500;
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, { confirmacion: NOMBRE_A });
      assert.deepEqual(r.json.pasos.map((p: any) => p.estado), ['hecho', 'hecho', 'hecho', 'fallo'], r.texto);
      evolution.fallaBorrar = null;
      chatwoot.peticiones.length = 0;
      const otra = await pedir(base, 'POST', `/${A}/quitar`, ADMIN_7, { confirmacion: NOMBRE_A });
      assert.equal(otra.json.completo, true, otra.texto);
      assert.deepEqual(otra.json.pasos.map((p: any) => p.estado), ['ya_estaba', 'ya_estaba', 'ya_estaba', 'hecho']);
      assert.deepEqual(borradosEnChatwoot(), []);
      assert.ok(!evolution.instancias.has(A));
    } finally {
      await app.close();
    }
  });
});
