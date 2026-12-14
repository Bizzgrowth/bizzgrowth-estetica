import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { type INestApplication, Logger, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { BandejaChatwoot, ConversacionChatwootLeida, LectorChatwoot } from '../src/integraciones/lector-chatwoot';
import { CONTROLADORES_BOTONES_IA } from '../src/modulos/chatwoot-botones';
import { OPCIONES_BOTONES_IA } from '../src/modulos/chatwoot-botones/controlador-botones-ia';
import {
  errorDeMeta,
  estadoDelWebhook,
  idDeMeta,
  numeroE164,
  OPCIONES_NUMEROS_OFICIALES,
  opcionesNumerosOficiales,
  tokenDeMeta,
  type OpcionesNumerosOficiales,
} from '../src/modulos/chatwoot-botones/numeros-oficiales';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { esLineaOficialAdicional, lineasFijas, rotuloLineaOficial } from '../src/modulos/crm/bandejas-oficiales';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { auditoriaDe, baseConTransaccion, crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Números oficiales (API de Meta)» (`chatwoot-botones/numeros-oficiales.ts`) y la regla de qué
 * bandeja es una línea oficial adicional (`crm/bandejas-oficiales.ts`). Lo que se fija:
 * - la regla: Cloud API fuera de CHATWOOT_BANDEJAS_CRM y CRM_BANDEJAS_IA; sin CHATWOOT_BANDEJAS_CRM, ninguna;
 * - el sincronizador las lee sin tocar el `.env` y la ficha las ve como línea sin IA;
 * - el menú: solo el administrador permitido; lista solo las adicionales; conectar comprueba en Meta en SOLO LECTURA
 *   (GET, token en la cabecera), crea la bandeja en Chatwoot y deja el webhook registrado; nunca una WABA de la línea A o la
 * 304; estado (calidad, límite, webhook); actualizar el token conserva el provider_config; quitar con la lógica de;
 *   la 4 y la 6 no se tocan desde ninguna ruta;
 * - el token no sale en ninguna respuesta, ni en la auditoría, ni en el registro.
 * Ninguna prueba sale a la red: Chatwoot y la Graph API son servidores falsos en 127.0.0.1. Datos inventados ([EJEMPLO]).
 */

const TOKEN_CRM = 'token-admin-crm-de-prueba-0123456789';
const TOKEN_NUEVO = 'EAATOKENNUEVODEPRUEBANODEBESALIR0123456789abcdef';
const TOKEN_OTRO = 'EAATOKENDEOTRALINEANODEBESALIR0123456789abcdef';
const TOKEN_A = 'EAATOKENDELINEAANODEBESALIR0123456789abcdef';
const TOKEN_9 = 'EAATOKENDELA9NODEBESALIR0123456789abcdefgh';
const TOKEN_MALO = 'EAATOKENVENCIDONODEBESALIR0123456789abcdefgh';
const SECRETOS = [TOKEN_NUEVO, TOKEN_OTRO, TOKEN_A, TOKEN_9, TOKEN_MALO];
const NOMBRE_9 = 'WhatsApp · Sede norte [EJEMPLO]';
const FRONTEND = 'https://chat.ejemplo.invalid';

const sesion = (token: string) => ({ 'X-Cw-Access-Token': token, 'X-Cw-Client': 'cli', 'X-Cw-Uid': `${token}@ejemplo.invalid` });
const ADMIN_7 = sesion('tok-admin-7');
const ADMIN_8 = sesion('tok-admin-8');
const AGENTE = sesion('tok-agente');

// ── La regla ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('qué bandeja es una línea oficial adicional', () => {
  it('Cloud API fuera de CHATWOOT_BANDEJAS_CRM y CRM_BANDEJAS_IA; con la variable vacía o CRM_BANDEJAS_IA mal escrita, ninguna', () => {
    const fijas = lineasFijas({ CHATWOOT_BANDEJAS_CRM: '4,6', CRM_BANDEJAS_IA: '5,6' });
    assert.deepEqual([...fijas!].sort((a, b) => a - b), [4, 5, 6]);
    const cloud = (id: number) => ({ id, canal: 'Channel::Whatsapp', proveedor: 'whatsapp_cloud' });
    assert.equal(esLineaOficialAdicional(cloud(9), fijas), true);
    assert.equal(esLineaOficialAdicional(cloud(4), fijas), false, 'la línea A');
    assert.equal(esLineaOficialAdicional(cloud(6), fijas), false, 'la línea B');
    assert.equal(esLineaOficialAdicional({ id: 9, canal: 'Channel::Whatsapp', proveedor: 'default' }, fijas), false, '360dialog');
    assert.equal(esLineaOficialAdicional({ id: 9, canal: 'Channel::Api', proveedor: null }, fijas), false, 'una API o por QR');
    // Una línea nueva con IA la pone el equipo en CRM_BANDEJAS_IA: deja de ser adicional.
    assert.equal(esLineaOficialAdicional(cloud(9), lineasFijas({ CHATWOOT_BANDEJAS_CRM: '4,6', CRM_BANDEJAS_IA: '6,9' })), false);
    assert.equal(lineasFijas({}), null);
    assert.equal(lineasFijas({ CHATWOOT_BANDEJAS_CRM: ' , ' }), null);
    assert.equal(lineasFijas({ CHATWOOT_BANDEJAS_CRM: '4,6', CRM_BANDEJAS_IA: 'la 6' }), null);
    assert.equal(esLineaOficialAdicional(cloud(4), null), false, 'sin líneas fijas, ni la 4 ni ninguna');
    assert.deepEqual([...lineasFijas({ CHATWOOT_BANDEJAS_CRM: '4,6' })!], [4, 6]);
  });

  it('rótulo, número, ids y token: formas puras', () => {
    assert.equal(rotuloLineaOficial('Sede norte'), 'WhatsApp · Sede norte');
    assert.equal(rotuloLineaOficial('WhatsApp · Sede norte'), 'WhatsApp · Sede norte');
    assert.equal(rotuloLineaOficial('  '), 'WhatsApp');
    assert.equal(numeroE164('+57 300 111 0030'), '+573001110030');
    assert.equal(numeroE164('12-34'), null);
    assert.equal(idDeMeta(' 10987654321030 '), '10987654321030');
    assert.equal(idDeMeta('1030'), null, 'muy corto para un id de Meta');
    assert.equal(idDeMeta('12a4'), null);
    assert.equal(tokenDeMeta(` ${TOKEN_NUEVO} `), TOKEN_NUEVO);
    assert.equal(tokenDeMeta('EAA con espacios dentro 0123456789 0123456789'), null);
    assert.equal(tokenDeMeta('corto'), null);
  });

  it('el webhook: la URL que manda Meta (número > WABA > app) frente a la que espera Chatwoot', () => {
    const esperada = `${FRONTEND}/webhooks/whatsapp/+573001110030`;
    assert.equal(estadoDelWebhook({ expected_webhook_url: esperada, webhook_configuration: { phone_number: esperada, application: 'https://otra.invalid' } }), 'registrado');
    assert.equal(estadoDelWebhook({ expected_webhook_url: esperada, webhook_configuration: { application: `${esperada}/` } }), 'registrado');
    assert.equal(estadoDelWebhook({ expected_webhook_url: esperada, webhook_configuration: { application: 'https://otra.invalid/w' } }), 'otro');
    assert.equal(estadoDelWebhook({ expected_webhook_url: esperada }), 'desconocido');
  });

  it('los errores de Meta, en palabras y en su campo', () => {
    assert.ok(errorDeMeta({ error: { code: 190 } }, 401, 'phoneNumberId').token);
    assert.ok(errorDeMeta({ error: { code: 200 } }, 403, 'wabaId').token);
    assert.ok(errorDeMeta({ error: { code: 100, error_subcode: 33 } }, 400, 'phoneNumberId').phoneNumberId);
    assert.ok(errorDeMeta({ error: { code: 100 } }, 400, 'wabaId').wabaId);
    assert.ok(errorDeMeta({}, 500, 'wabaId').general);
  });

  it('el .env: apagado por defecto; encendido sin CHATWOOT_BANDEJAS_CRM o con una lista de usuarios mal escrita, apagado', () => {
    const cw = { url: 'http://cw', token: TOKEN_CRM, cuentaId: '1' } as never;
    assert.equal(opcionesNumerosOficiales(cw, {}).activo, false);
    assert.equal(opcionesNumerosOficiales(cw, { CRM_NUMEROS_OFICIALES: 'encendido', CHATWOOT_BANDEJAS_CRM: '4,6' }).activo, true);
    assert.equal(opcionesNumerosOficiales(cw, { CRM_NUMEROS_OFICIALES: 'encendido' }).activo, false);
    assert.equal(opcionesNumerosOficiales(cw, { CRM_NUMEROS_OFICIALES: 'encendido', CHATWOOT_BANDEJAS_CRM: '4,6', CRM_NUMEROS_QR_USUARIOS: '7,ocho' }).activo, false);
    assert.equal(opcionesNumerosOficiales(null, { CRM_NUMEROS_OFICIALES: 'encendido', CHATWOOT_BANDEJAS_CRM: '4,6' }).activo, false);
    assert.deepEqual(opcionesNumerosOficiales(cw, { CRM_NUMEROS_OFICIALES: 'encendido', CHATWOOT_BANDEJAS_CRM: '4,6', CRM_NUMEROS_QR_USUARIOS: '7' }).usuarios, [7]);
  });
});

// ── El sincronizador ────────────────────────────────────────────────────────────────────────────────────────────────

class LectorDoble {
  bandejasCuenta: BandejaChatwoot[] = [];
  conversaciones: ConversacionChatwootLeida[] = [];
  lecturasBandejas = 0;
  configurado() {
    return true;
  }
  cuenta() {
    return '1';
  }
  async bandejas() {
    this.lecturasBandejas += 1;
    return this.bandejasCuenta.map((b) => ({ ...b }));
  }
  async todasLasConversaciones() {
    return this.conversaciones;
  }
  async conversacionesActualizadas() {
    return [];
  }
  async mensajesDespuesDe() {
    return { mensajes: [], completo: true };
  }
  async idDelToken() {
    return null;
  }
}

const conv = (id: number, bandeja: number): ConversacionChatwootLeida =>
  ({
    id,
    inbox_id: bandeja,
    status: 'open',
    created_at: 1_793_000_000 + id,
    updated_at: 1_793_000_000 + id,
    last_activity_at: 1_793_000_000 + id,
    labels: [],
    custom_attributes: {},
    meta: { sender: { id: 9000 + id, phone_number: `+5730099${String(id).padStart(5, '0')}` } },
  }) as ConversacionChatwootLeida;

describe('el sincronizador lee las líneas oficiales adicionales sin tocar el .env', () => {
  const previo = { CHATWOOT_BANDEJAS_CRM: process.env.CHATWOOT_BANDEJAS_CRM, CRM_BANDEJAS_IA: process.env.CRM_BANDEJAS_IA };
  afterEach(() => {
    for (const [k, v] of Object.entries(previo)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function montar() {
    const lector = new LectorDoble();
    lector.bandejasCuenta = [
      { id: 4, name: 'WhatsApp A', channel_type: 'Channel::Whatsapp', webhook_url: null, provider: 'whatsapp_cloud' },
      { id: 5, name: 'WhatsApp CRM', channel_type: 'Channel::Api', webhook_url: null, provider: null },
      { id: 6, name: 'WhatsApp B', channel_type: 'Channel::Whatsapp', webhook_url: null, provider: 'whatsapp_cloud' },
      { id: 9, name: 'Sede norte', channel_type: 'Channel::Whatsapp', webhook_url: null, provider: 'whatsapp_cloud' },
    ];
    lector.conversaciones = [conv(1, 4), conv(2, 5), conv(3, 9), conv(4, 6)];
    const sinc = new SincronizadorChatwoot(lector as unknown as LectorChatwoot, { modoProceso: 'api' } as never, { hash: (t: string) => `h:${t}` } as never);
    (sinc as unknown as { log: { log(): void; warn(): void } }).log = { log: () => undefined, warn: () => undefined };
    return { sinc, lector };
  }

  it('con CHATWOOT_BANDEJAS_CRM=4,6 y CRM_BANDEJAS_IA=5,6: lee la 4, la 6 y la 9; la 9 es una línea sin IA con su rótulo', async () => {
    process.env.CHATWOOT_BANDEJAS_CRM = '4,6';
    process.env.CRM_BANDEJAS_IA = '5,6';
    const { sinc } = montar();
    await sinc.sincronizar(1_793_100_000_000);
    assert.deepEqual(sinc.todas().map((c) => [c.id, c.bandejaId]).sort(), [[1, 4], [3, 9], [4, 6]]);
    assert.deepEqual([...sinc.bandejasOficiales()], [9]);
    assert.deepEqual([...sinc.filtroBandejas()!].sort((a, b) => a - b), [4, 6, 9]);
    assert.equal(sinc.lineaOficial(9), 'WhatsApp · Sede norte');
    assert.equal(sinc.lineaSinIa(9), 'WhatsApp · Sede norte');
    assert.equal(sinc.lineaSinIa(4), null);
    assert.equal(sinc.lineaSinIa(6), null);
    assert.deepEqual([...(await sinc.lineasOficialesAlDia(1_793_100_010_000))], [9]);
  });

  it('con CHATWOOT_BANDEJAS_CRM vacía (modo antiguo: todas) no hay líneas adicionales: la 4 y la 6 no pasan a «sin IA»', async () => {
    delete process.env.CHATWOOT_BANDEJAS_CRM;
    const { sinc } = montar();
    await sinc.sincronizar(1_793_100_000_000);
    assert.equal(sinc.filtroBandejas(), null);
    assert.deepEqual([...sinc.bandejasOficiales()], []);
    assert.equal(sinc.lineaSinIa(4), null);
  });
});

// ── Chatwoot falso ──────────────────────────────────────────────────────────────────────────────────────────────────

interface Peticion {
  metodo: string;
  ruta: string;
  cuerpo: any;
}

interface ChatwootFalso {
  url: string;
  peticiones: Peticion[];
  bandejas: Record<string, any>[];
  conversaciones: { id: number; inbox_id: number; contacto: number }[];
  contactos: Set<number>;
  salud: Map<number, Record<string, any>>;
  saludRechazada: Set<number>;
  /** Un mensaje = responde 422 con él al crear la bandeja. */
  fallaCrear: string | null;
  /** true = el registro del webhook al crear la bandeja «falló» (Chatwoot lo deja en su log y sigue). */
  webhookAlCrear: boolean;
  cerrar(): Promise<void>;
}

const esperadaDe = (numero: string) => `${FRONTEND}/webhooks/whatsapp/${numero}`;

async function chatwootFalso(): Promise<ChatwootFalso> {
  const estado = {
    peticiones: [] as Peticion[],
    bandejas: [] as Record<string, any>[],
    conversaciones: [] as { id: number; inbox_id: number; contacto: number }[],
    contactos: new Set<number>(),
    salud: new Map<number, Record<string, any>>(),
    saludRechazada: new Set<number>(),
    fallaCrear: null as string | null,
    webhookAlCrear: false,
  };
  const servidor: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let crudo = '';
    req.on('data', (t) => (crudo += t));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const cuerpo = crudo ? JSON.parse(crudo) : undefined;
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
      estado.peticiones.push({ metodo: req.method ?? 'GET', ruta: `${ruta}${url.search}`, cuerpo });
      const conv = (c: { id: number; inbox_id: number; contacto: number }) => ({ id: c.id, inbox_id: c.inbox_id, meta: { sender: { id: c.contacto } } });
      if (req.method === 'GET' && ruta === '/inboxes') return responder(200, { payload: estado.bandejas });
      if (req.method === 'POST' && ruta === '/inboxes') {
        if (estado.fallaCrear) return responder(422, { message: estado.fallaCrear });
        const id = 30 + estado.bandejas.filter((b) => b.id >= 30).length;
        const ch = cuerpo.channel;
        const b = {
          id,
          name: cuerpo.name,
          channel_type: 'Channel::Whatsapp',
          provider: ch.provider,
          phone_number: ch.phone_number,
          provider_config: { ...ch.provider_config, webhook_verify_token: `verifica-${id}` },
        };
        estado.bandejas.push(b);
        estado.salud.set(id, salud(ch.phone_number, estado.webhookAlCrear));
        return responder(200, b);
      }
      let m = /^\/inboxes\/(\d+)(\/health|\/register_webhook)?$/.exec(ruta);
      if (m) {
        const id = Number(m[1]);
        const b = estado.bandejas.find((x) => x.id === id);
        if (!b) return responder(404, { error: 'no existe' });
        if (!m[2] && req.method === 'GET') return responder(200, b);
        if (!m[2] && req.method === 'PATCH') {
          if (cuerpo.name) b.name = cuerpo.name;
          // Chatwoot reemplaza el provider_config entero (y genera el token de verificación si falta).
          if (cuerpo.channel?.provider_config) b.provider_config = { webhook_verify_token: 'NUEVO-GENERADO', ...cuerpo.channel.provider_config };
          return responder(200, b);
        }
        if (!m[2] && req.method === 'DELETE') {
          estado.bandejas = estado.bandejas.filter((x) => x.id !== id);
          estado.conversaciones = estado.conversaciones.filter((c) => c.inbox_id !== id);
          return responder(200, { message: 'Inbox deletion has been initiated' });
        }
        if (m[2] === '/health' && req.method === 'GET') {
          if (estado.saludRechazada.has(id)) return responder(422, { error: { type: 'authorization', message: 'Error validating access token', http_status: 400, code: 190 } });
          return responder(200, estado.salud.get(id) ?? {});
        }
        if (m[2] === '/register_webhook' && req.method === 'POST') {
          const s = estado.salud.get(id);
          if (s) s.webhook_configuration = { ...s.webhook_configuration, phone_number: s.expected_webhook_url };
          return responder(200, { message: 'Webhook registered successfully' });
        }
      }
      if (req.method === 'GET' && ruta === '/conversations') {
        const bandeja = Number(url.searchParams.get('inbox_id'));
        const todas = estado.conversaciones.filter((c) => c.inbox_id === bandeja);
        const pagina = Number(url.searchParams.get('page') ?? '1');
        return responder(200, { data: { meta: { all_count: todas.length }, payload: todas.slice((pagina - 1) * 25, pagina * 25).map(conv) } });
      }
      m = /^\/contacts\/(\d+)\/conversations$/.exec(ruta);
      if (req.method === 'GET' && m) {
        const id = Number(m[1]);
        if (!estado.contactos.has(id)) return responder(404, {});
        return responder(200, { payload: estado.conversaciones.filter((c) => c.contacto === id).map(conv) });
      }
      m = /^\/contacts\/(\d+)$/.exec(ruta);
      if (req.method === 'DELETE' && m) {
        estado.contactos.delete(Number(m[1]));
        estado.conversaciones = estado.conversaciones.filter((c) => c.contacto !== Number(m![1]));
        return responder(200, {});
      }
      responder(404, { error: 'no existe' });
    });
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  return Object.assign(estado, {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    cerrar: () => new Promise<void>((listo) => servidor.close(() => listo())),
  });
}

/** Lo que devuelve `GET /inboxes/:id/health` de Chatwoot 4.17.1 (`format_phone_health_response`). */
function salud(numero: string, webhookPuesto = true): Record<string, any> {
  return {
    id: '1',
    display_phone_number: numero,
    verified_name: 'Negocio [EJEMPLO]',
    name_status: 'APPROVED',
    quality_rating: 'GREEN',
    messaging_limit_tier: 'TIER_1K',
    status: 'CONNECTED',
    account_mode: 'LIVE',
    code_verification_status: 'VERIFIED',
    webhook_configuration: webhookPuesto ? { phone_number: esperadaDe(numero), application: 'https://app.ejemplo.invalid/w' } : { application: 'https://app.ejemplo.invalid/w' },
    expected_webhook_url: esperadaDe(numero),
    is_on_biz_app: false,
    platform_type: 'CLOUD_API',
  };
}

// ── Graph API falsa (solo lectura) ──────────────────────────────────────────────────────────────────────────────────

interface GraphFalso {
  url: string;
  peticiones: { metodo: string; url: string; autorizacion: string }[];
  cerrar(): Promise<void>;
}

/** Números: `1030` (+57 300 111 0030, de la WABA 2030), `1009` (de la 9, WABA 2009), `1004` (la línea A, WABA 2004). */
async function graphFalso(): Promise<GraphFalso> {
  const estado = { peticiones: [] as { metodo: string; url: string; autorizacion: string }[] };
  const numeros: Record<string, { display: string }> = { '10987654321030': { display: '+57 300 111 0030' }, '10987654321031': { display: '+57 300 111 0031' }, '10987654321009': { display: '+57 300 111 0009' }, '10987654321004': { display: '+57 300 111 2222' } };
  const wabas: Record<string, string[]> = { '10987654322030': ['10987654321030'], '10987654322031': ['10987654321031'], '10987654322009': ['10987654321009'], '10987654322004': ['10987654321004'] };
  const validos = new Set([TOKEN_NUEVO, TOKEN_OTRO, TOKEN_9]);
  const servidor: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const autorizacion = String(req.headers.authorization ?? '');
    estado.peticiones.push({ metodo: req.method ?? '', url: req.url ?? '', autorizacion });
    const responder = (codigo: number, datos: unknown) => {
      res.writeHead(codigo, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(datos));
    };
    if (req.method !== 'GET') return responder(405, { error: { message: 'solo lectura en esta prueba' } });
    if (!validos.has(autorizacion.replace(/^Bearer /, ''))) return responder(401, { error: { message: 'Error validating access token', type: 'OAuthException', code: 190 } });
    let m = /^\/v\d+\.\d+\/(\d+)\/phone_numbers$/.exec(url.pathname);
    if (m) {
      const ids = wabas[m[1]!];
      if (!ids) return responder(400, { error: { message: 'Unsupported get request', code: 100, error_subcode: 33 } });
      return responder(200, { data: ids.map((id) => ({ id })) });
    }
    m = /^\/v\d+\.\d+\/(\d+)$/.exec(url.pathname);
    if (m && numeros[m[1]!]) return responder(200, { id: m[1], display_phone_number: numeros[m[1]!]!.display, verified_name: 'Negocio [EJEMPLO]', code_verification_status: 'VERIFIED', status: 'CONNECTED' });
    responder(400, { error: { message: 'Unsupported get request', code: 100, error_subcode: 33 } });
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  return Object.assign(estado, {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/v24.0`,
    cerrar: () => new Promise<void>((listo) => servidor.close(() => listo())),
  });
}

// ── Escenario ───────────────────────────────────────────────────────────────────────────────────────────────────────

let pg: PGlite;
let cuentaId: string;
let chatwoot: ChatwootFalso;
let graph: GraphFalso;
let foto: { bandejaId: number; contactoId: number | null; identidadHash: string | null }[] = [];
const registro: string[] = [];

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  chatwoot = await chatwootFalso();
  graph = await graphFalso();
  for (const nivel of ['log', 'warn', 'error'] as const) {
    mock.method(Logger.prototype, nivel, function (mensaje: unknown) {
      registro.push(String(mensaje));
    });
  }
});

after(async () => {
  mock.restoreAll();
  await chatwoot.cerrar();
  await graph.cerrar();
  await pg.close();
});

async function crearLead(hash: string, origen: string, bandejaId: number | null): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen) VALUES ($1,$2,'Persona [EJEMPLO]','+57300',$3,'whatsapp','nuevo',$4)`,
    [id, cuentaId, hash, origen],
  );
  await pg.query(`INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, despues) VALUES ($1,$2,NULL,'lead_creado','lead',$3,$4::jsonb)`, [
    randomUUID(),
    cuentaId,
    id,
    JSON.stringify({ estado: 'nuevo', utmOrigen: origen, origen: 'crm_chatwoot', ...(bandejaId ? { bandejaId } : {}) }),
  ]);
  return id;
}

const leads: Record<'L1' | 'L2' | 'L4', string> = { L1: '', L2: '', L4: '' };

/** La auditoría de cada prueba, antes de vaciarla (para la prueba de secretos). */
const auditorias: string[] = [];
afterEach(async () => {
  if (!pg) return;
  auditorias.push(...(await pg.query<{ t: string }>(`SELECT despues::text AS t FROM auditoria`)).rows.map((f) => f.t));
});

beforeEach(async () => {
  olvidarSesionesChatwoot();
  await pg.query(`DELETE FROM leads`);
  await pg.query(`ALTER TABLE auditoria DISABLE TRIGGER auditoria_no_update`);
  await pg.query(`DELETE FROM auditoria`);
  await pg.query(`ALTER TABLE auditoria ENABLE TRIGGER auditoria_no_update`);
  chatwoot.peticiones.length = 0;
  graph.peticiones.length = 0;
  chatwoot.fallaCrear = null;
  chatwoot.webhookAlCrear = false;
  chatwoot.saludRechazada.clear();
  chatwoot.bandejas = [
    { id: 4, name: 'WhatsApp 3001112222', channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud', phone_number: '+573001112222', provider_config: { api_key: TOKEN_A, phone_number_id: '10987654321004', business_account_id: '10987654322004', webhook_verify_token: 'v4' } },
    { id: 5, name: 'WhatsApp CRM [EJEMPLO]', channel_type: 'Channel::Api', provider: null },
    { id: 6, name: 'WhatsApp 3043334444', channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud', phone_number: '+573043334444', provider_config: { api_key: TOKEN_A, phone_number_id: '10987654321006', business_account_id: '10987654322006', webhook_verify_token: 'v6' } },
    {
      id: 9,
      name: NOMBRE_9,
      channel_type: 'Channel::Whatsapp',
      provider: 'whatsapp_cloud',
      phone_number: '+573001110009',
      provider_config: { api_key: TOKEN_9, phone_number_id: '10987654321009', business_account_id: '10987654322009', webhook_verify_token: 'v9', verification_pin: 123456 },
    },
    { id: 21, name: 'QR · Caja [EJEMPLO]', channel_type: 'Channel::Api', provider: null, webhook_url: 'https://evo.ejemplo.invalid/chatwoot/webhook/qr-0123456789abcdef' },
  ];
  chatwoot.salud = new Map([
    [9, salud('+573001110009')],
    [4, salud('+573001112222')],
  ]);
  // 101: solo en la 9 · 102: en la 9 y en la 4 · 104: solo en la 4.
  chatwoot.conversaciones = [
    { id: 1, inbox_id: 9, contacto: 101 },
    { id: 2, inbox_id: 9, contacto: 102 },
    { id: 3, inbox_id: 4, contacto: 102 },
    { id: 4, inbox_id: 4, contacto: 104 },
  ];
  chatwoot.contactos = new Set([101, 102, 104]);
  leads.L1 = await crearLead('hash-101', 'whatsapp', 9);
  leads.L2 = await crearLead('hash-102', 'whatsapp', 9);
  leads.L4 = await crearLead('hash-104', 'whatsapp', null);
  foto = [
    { bandejaId: 9, contactoId: 101, identidadHash: 'hash-101' },
    { bandejaId: 9, contactoId: 102, identidadHash: 'hash-102' },
    { bandejaId: 4, contactoId: 102, identidadHash: 'hash-102' },
    { bandejaId: 4, contactoId: 104, identidadHash: 'hash-104' },
  ];
});

function opcionesDePrueba(cambios: Partial<OpcionesNumerosOficiales> = {}): OpcionesNumerosOficiales {
  return { activo: true, cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM }, usuarios: [7], graphUrl: graph.url, fijas: () => new Set([4, 5, 6]), ...cambios };
}

async function levantar(opciones: OpcionesNumerosOficiales = opcionesDePrueba()): Promise<{ app: INestApplication; base: string }> {
  const db = baseConTransaccion(pg);
  const sincronizador = { estado: () => ({ ultimaSincronizacion: new Date().toISOString() }), todas: () => foto };
  @Module({
    controllers: CONTROLADORES_BOTONES_IA,
    providers: [
      { provide: OPCIONES_BOTONES_IA, useValue: { cuenta: null, lineas: [] } },
      { provide: OPCIONES_NUMEROS_OFICIALES, useValue: opciones },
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

const respuestas: string[] = [];
async function pedir(base: string, metodo: string, ruta: string, cabeceras: Record<string, string> = {}, cuerpo?: unknown) {
  const r = await fetch(`${base}/api/chatwoot-botones/numeros-oficiales${ruta}`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', ...cabeceras },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await r.text();
  respuestas.push(texto);
  return { status: r.status, cache: r.headers.get('cache-control'), json: (texto ? JSON.parse(texto) : null) as any };
}

const escrituras = () => chatwoot.peticiones.filter((p) => p.metodo !== 'GET');
const NUEVO = { nombre: 'WhatsApp · Recepción [EJEMPLO]', phoneNumberId: '10987654321030', wabaId: '10987654322030', token: TOKEN_NUEVO };

describe('Números oficiales · la puerta', () => {
  it('apagado: GET {activo:false} y las demás rutas 404, sin preguntar a nadie', async () => {
    const { app, base } = await levantar(opcionesDePrueba({ activo: false }));
    try {
      assert.deepEqual((await pedir(base, 'GET', '', ADMIN_7)).json, { activo: false });
      assert.equal((await pedir(base, 'POST', '', ADMIN_7, NUEVO)).status, 404);
      assert.equal((await pedir(base, 'GET', '/9/estado', ADMIN_7)).status, 404);
      assert.equal(chatwoot.peticiones.length + graph.peticiones.length, 0);
    } finally {
      await app.close();
    }
  });

  it('una asesora y un administrador fuera de la lista: GET {activo:false}; POST 403; sin sesión 401; nada creado', async () => {
    const { app, base } = await levantar();
    try {
      assert.deepEqual((await pedir(base, 'GET', '', AGENTE)).json, { activo: false });
      assert.deepEqual((await pedir(base, 'GET', '', ADMIN_8)).json, { activo: false });
      assert.equal((await pedir(base, 'POST', '', AGENTE, NUEVO)).status, 403);
      assert.equal((await pedir(base, 'POST', '', ADMIN_8, NUEVO)).status, 403);
      assert.equal((await pedir(base, 'POST', '/9/quitar', ADMIN_8, { confirmacion: NOMBRE_9 })).status, 403);
      assert.equal((await pedir(base, 'POST', '', {}, NUEVO)).status, 401);
      assert.equal(escrituras().length, 0);
      assert.equal(graph.peticiones.length, 0);
    } finally {
      await app.close();
    }
  });

  it('la lista: solo las líneas oficiales adicionales (ni la 4, ni la 6, ni la 5, ni la de QR), sin token; no-store', async () => {
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'GET', '', ADMIN_7);
      assert.equal(r.cache, 'no-store');
      assert.deepEqual(r.json, { activo: true, lineas: [{ bandejaId: 9, nombre: NOMBRE_9, numero: '+573001110009' }] });
      // Sin líneas fijas (CHATWOOT_BANDEJAS_CRM vacía): apagado, aunque esté encendido.
      const sin = await levantar(opcionesDePrueba({ fijas: () => null }));
      try {
        assert.deepEqual((await pedir(sin.base, 'GET', '', ADMIN_7)).json, { activo: false });
      } finally {
        await sin.app.close();
      }
    } finally {
      await app.close();
    }
  });
});

describe('Números oficiales · conectar', () => {
  it('comprueba en Meta en solo lectura, crea la bandeja Cloud API y deja el webhook registrado (lo repite si Chatwoot no pudo)', async () => {
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', '', ADMIN_7, NUEVO);
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.deepEqual(r.json.linea, { bandejaId: 30, nombre: NUEVO.nombre, numero: '+573001110030' });
      assert.equal(r.json.estado.conectado, true);
      assert.equal(r.json.estado.webhook, 'registrado');
      assert.deepEqual([r.json.estado.calidad, r.json.estado.limite], ['GREEN', 'TIER_1K']);
      // Meta: dos GET con el token en la cabecera, nunca en la URL.
      assert.deepEqual(graph.peticiones.map((p) => p.metodo), ['GET', 'GET']);
      assert.ok(graph.peticiones.every((p) => p.autorizacion === `Bearer ${TOKEN_NUEVO}` && !p.url.includes(TOKEN_NUEVO)));
      assert.match(graph.peticiones[0]!.url, /^\/v24\.0\/10987654321030\?fields=/);
      assert.match(graph.peticiones[1]!.url, /^\/v24\.0\/10987654322030\/phone_numbers/);
      // Chatwoot: la bandeja con su provider_config; el webhook no quedó al crear y se registró una vez.
      const crear = escrituras().find((p) => p.ruta === '/inboxes')!;
      assert.deepEqual(crear.cuerpo, {
        name: NUEVO.nombre,
        channel: { type: 'whatsapp', phone_number: '+573001110030', provider: 'whatsapp_cloud', provider_config: { api_key: TOKEN_NUEVO, phone_number_id: '10987654321030', business_account_id: '10987654322030' } },
      });
      assert.deepEqual(escrituras().map((p) => `${p.metodo} ${p.ruta}`), ['POST /inboxes', 'POST /inboxes/30/register_webhook']);
      const [fila] = await auditoriaDe(pg, 'numero_oficial_conectado');
      assert.deepEqual(fila!.despues, { chatwootUsuarioId: 7, bandejaId: 30 });
      // Y entra en la lista.
      assert.deepEqual((await pedir(base, 'GET', '', ADMIN_7)).json.lineas.map((l: any) => l.bandejaId), [30, 9]);
    } finally {
      await app.close();
    }
  });

  it('si Chatwoot ya dejó el webhook al crear, no lo vuelve a registrar', async () => {
    chatwoot.webhookAlCrear = true;
    const { app, base } = await levantar();
    try {
      assert.equal((await pedir(base, 'POST', '', ADMIN_7, NUEVO)).status, 201);
      assert.deepEqual(escrituras().map((p) => p.ruta), ['/inboxes']);
    } finally {
      await app.close();
    }
  });

  it('los datos que faltan o están mal: 422 por campo, sin llamar a nadie que escriba', async () => {
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', '', ADMIN_7, { nombre: 'WhatsApp · Caja [EJEMPLO]', phoneNumberId: 'abc', wabaId: '', token: 'con espacios' });
      assert.equal(r.status, 422);
      assert.deepEqual(Object.keys(r.json.errores).sort(), ['phoneNumberId', 'token', 'wabaId']);
      assert.equal((await pedir(base, 'POST', '', ADMIN_7, { ...NUEVO, nombre: NOMBRE_9 })).json.errores.nombre, 'Ya hay una línea con ese nombre en Chatwoot. Usa otro nombre.');
      assert.match((await pedir(base, 'POST', '', ADMIN_7, { ...NUEVO, phoneNumberId: '10987654321009', wabaId: '10987654322009' })).json.errores.phoneNumberId, /ya está conectado/);
      assert.equal(escrituras().length, 0);
      assert.equal(graph.peticiones.length, 0);
    } finally {
      await app.close();
    }
  });

  it('nunca un número de la WABA de la línea A o la línea B (Chatwoot volvería a suscribir esa WABA): 422 antes de llamar a Meta', async () => {
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', '', ADMIN_7, { ...NUEVO, phoneNumberId: '10987654321099', wabaId: '10987654322004' });
      assert.equal(r.status, 422);
      assert.match(r.json.errores.wabaId, /línea principal/);
      assert.equal(graph.peticiones.length, 0);
      assert.equal(escrituras().length, 0);
    } finally {
      await app.close();
    }
  });

  it('lo que dice Meta: token rechazado, número inexistente o de otra WABA; nada se crea', async () => {
    const { app, base } = await levantar();
    try {
      assert.match((await pedir(base, 'POST', '', ADMIN_7, { ...NUEVO, token: TOKEN_MALO })).json.errores.token, /no acepta ese token/);
      assert.match((await pedir(base, 'POST', '', ADMIN_7, { ...NUEVO, phoneNumberId: '10987654321777' })).json.errores.phoneNumberId, /no encuentra ese identificador/);
      assert.match((await pedir(base, 'POST', '', ADMIN_7, { ...NUEVO, wabaId: '10987654322031' })).json.errores.wabaId, /no es de esa cuenta/);
      assert.match((await pedir(base, 'POST', '', ADMIN_7, { ...NUEVO, wabaId: '10987654322777' })).json.errores.wabaId, /no encuentra esa cuenta/);
      assert.equal(escrituras().length, 0);
    } finally {
      await app.close();
    }
  });

  it('si Chatwoot no acepta las claves (422), lo dice sin el token aunque Chatwoot lo repita', async () => {
    chatwoot.fallaCrear = `Validation failed: Provider config Invalid Credentials ${TOKEN_NUEVO}`;
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', '', ADMIN_7, NUEVO);
      assert.equal(r.status, 422);
      assert.match(r.json.errores.general, /Chatwoot no aceptó el número/);
      assert.ok(!JSON.stringify(r.json).includes(TOKEN_NUEVO));
    } finally {
      await app.close();
    }
  });
});

describe('Números oficiales · estado, webhook y actualizar', () => {
  it('el estado: calidad, límite, webhook y si sigue en la app; la 4 y la 6 no se miran (422)', async () => {
    chatwoot.salud.get(9)!.quality_rating = 'YELLOW';
    chatwoot.salud.get(9)!.webhook_configuration = { application: 'https://app.ejemplo.invalid/w' };
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'GET', '/9/estado', ADMIN_7);
      assert.equal(r.status, 200);
      assert.deepEqual(
        [r.json.conectado, r.json.estado, r.json.calidad, r.json.limite, r.json.webhook, r.json.enAppWhatsapp, r.json.tokenRechazado],
        [false, 'CONNECTED', 'YELLOW', 'TIER_1K', 'otro', false, false],
      );
      assert.match(r.json.motivo, /Volver a registrar el webhook/);
      for (const id of [4, 6, 5, 21]) assert.equal((await pedir(base, 'GET', `/${id}/estado`, ADMIN_7)).status, 422, `bandeja ${id}`);
      assert.equal((await pedir(base, 'GET', '/77/estado', ADMIN_7)).status, 404);
      assert.ok(!chatwoot.peticiones.some((p) => /^\/inboxes\/[4-6]\/health/.test(p.ruta)));
      // «Volver a registrar el webhook».
      const w = await pedir(base, 'POST', '/9/webhook', ADMIN_7);
      assert.deepEqual([w.status, w.json.webhook, w.json.conectado], [200, 'registrado', true]);
      assert.equal((await pedir(base, 'POST', '/4/webhook', ADMIN_7)).status, 422);
      assert.deepEqual(escrituras().map((p) => p.ruta), ['/inboxes/9/register_webhook']);
    } finally {
      await app.close();
    }
  });

  it('un token que Meta ya rechaza: «actualízalo», sin el mensaje de Meta', async () => {
    chatwoot.saludRechazada.add(9);
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'GET', '/9/estado', ADMIN_7);
      assert.deepEqual([r.json.conectado, r.json.tokenRechazado], [false, true]);
      assert.match(r.json.motivo, /actualízalo/);
    } finally {
      await app.close();
    }
  });

  it('actualizar el token: lo comprueba en Meta, conserva el provider_config (token de verificación y PIN) y vuelve a registrar el webhook; no lo devuelve', async () => {
    const { app, base } = await levantar();
    try {
      const r = await pedir(base, 'POST', '/9/actualizar', ADMIN_7, { token: TOKEN_OTRO, nombre: 'WhatsApp · Sede norte 2 [EJEMPLO]' });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.deepEqual(r.json.linea, { bandejaId: 9, nombre: 'WhatsApp · Sede norte 2 [EJEMPLO]', numero: '+573001110009' });
      assert.ok(graph.peticiones.every((p) => p.autorizacion === `Bearer ${TOKEN_OTRO}`));
      const patch = escrituras().find((p) => p.metodo === 'PATCH')!;
      assert.deepEqual(patch.cuerpo, {
        name: 'WhatsApp · Sede norte 2 [EJEMPLO]',
        channel: { provider_config: { api_key: TOKEN_OTRO, phone_number_id: '10987654321009', business_account_id: '10987654322009', webhook_verify_token: 'v9', verification_pin: 123456 } },
      });
      assert.deepEqual(escrituras().map((p) => `${p.metodo} ${p.ruta}`), ['PATCH /inboxes/9', 'POST /inboxes/9/register_webhook']);
      assert.equal(chatwoot.bandejas.find((b) => b.id === 9)!.provider_config.webhook_verify_token, 'v9');
      const [fila] = await auditoriaDe(pg, 'numero_oficial_actualizado');
      assert.deepEqual(fila!.despues, { chatwootUsuarioId: 7, bandejaId: 9, nombreCambiado: true, tokenCambiado: true });
    } finally {
      await app.close();
    }
  });

  it('actualizar: un token que Meta rechaza no llega a Chatwoot; la 4 y la 6 no se tocan; sin nada que cambiar, 422', async () => {
    const { app, base } = await levantar();
    try {
      assert.match((await pedir(base, 'POST', '/9/actualizar', ADMIN_7, { token: TOKEN_MALO })).json.errores.token, /no acepta ese token/);
      assert.equal((await pedir(base, 'POST', '/6/actualizar', ADMIN_7, { token: TOKEN_OTRO })).status, 422);
      assert.equal((await pedir(base, 'POST', '/4/actualizar', ADMIN_7, { nombre: 'Otra cosa [EJEMPLO]' })).status, 422);
      assert.equal((await pedir(base, 'POST', '/9/actualizar', ADMIN_7, {})).status, 422);
      assert.equal(escrituras().length, 0);
    } finally {
      await app.close();
    }
  });
});

describe('Números oficiales · quitar', () => {
  it('el resumen cuenta; confirmar exige el nombre; quitar borra solo lo de la 9 y deja la 4 y lo que tiene otra línea', async () => {
    const { app, base } = await levantar();
    try {
      const resumen = await pedir(base, 'GET', '/9/quitar', ADMIN_7);
      assert.deepEqual(resumen.json, { bandejaId: 9, nombre: NOMBRE_9, conversaciones: 2, leads: 1, contactos: 1 });
      const mal = await pedir(base, 'POST', '/9/quitar', ADMIN_7, { confirmacion: 'otra' });
      assert.equal(mal.status, 422);
      assert.ok(mal.json.errores.confirmacion);
      assert.equal(escrituras().length, 0);
      const r = await pedir(base, 'POST', '/9/quitar', ADMIN_7, { confirmacion: NOMBRE_9.toUpperCase() });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.equal(r.json.completo, true);
      assert.deepEqual(r.json.pasos.map((p: any) => `${p.paso}=${p.estado}`), ['chatwoot=hecho', 'crm=hecho']);
      assert.deepEqual(r.json.conteos, { conversaciones: 2, contactosBorrados: 1, contactosConservados: 1, leadsBorrados: 1, leadsConservados: 1 });
      assert.deepEqual(escrituras().map((p) => `${p.metodo} ${p.ruta}`), ['DELETE /contacts/101', 'DELETE /inboxes/9']);
      const quedan = (await pg.query<{ id: string }>(`SELECT id FROM leads ORDER BY id`)).rows.map((f) => f.id).sort();
      assert.deepEqual(quedan, [leads.L2, leads.L4].sort());
      assert.equal((await auditoriaDe(pg, 'numero_oficial_quitado')).length, 1);
      assert.deepEqual((await auditoriaDe(pg, 'lead_eliminado'))[0]!.despues, { origen: 'numero_oficial_quitado', bandejaId: 9, chatwootUsuarioId: 7 });
      // Ya no está: 404.
      assert.equal((await pedir(base, 'GET', '/9/quitar', ADMIN_7)).status, 404);
    } finally {
      await app.close();
    }
  });

  it('la 4, la 6, la 5 y la de QR no se quitan desde aquí (422, nada borrado)', async () => {
    const { app, base } = await levantar();
    try {
      for (const [id, nombre] of [[4, 'WhatsApp 3001112222'], [6, 'WhatsApp 3043334444'], [5, 'WhatsApp CRM [EJEMPLO]'], [21, 'QR · Caja [EJEMPLO]']] as const) {
        assert.equal((await pedir(base, 'GET', `/${id}/quitar`, ADMIN_7)).status, 422, `resumen ${id}`);
        assert.equal((await pedir(base, 'POST', `/${id}/quitar`, ADMIN_7, { confirmacion: nombre })).status, 422, `quitar ${id}`);
      }
      assert.equal(escrituras().length, 0);
      assert.equal((await pg.query(`SELECT id FROM leads`)).rows.length, 3);
    } finally {
      await app.close();
    }
  });
});

describe('Números oficiales · secretos', () => {
  it('ningún token sale en una respuesta, en la auditoría ni en el registro', async () => {
    assert.ok(auditorias.some((t) => t.includes('"bandejaId"')), 'y auditoría');
    const todo = [...respuestas, ...auditorias, ...registro].join(String.fromCharCode(10));
    assert.ok(respuestas.length > 20, 'las pruebas de arriba dejaron respuestas');
    for (const s of SECRETOS) assert.ok(!todo.includes(s), 'un token salió');
  });
});
