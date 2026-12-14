import 'reflect-metadata';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PGlite } from '@electric-sql/pglite';
import { type INestApplication, Module, type Provider } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { corsConBotonesIa } from '../src/modulos/chatwoot-botones/cors';
import { CasosFichaContacto } from '../src/modulos/chatwoot-botones/ficha-contacto';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { CasosIaContinua, ClienteAgenteIaContinua, CLIENTE_IA_CONTINUA } from '../src/modulos/chatwoot-botones/ia-continua';
import { CONTROLADORES_PANEL_CHATWOOT } from '../src/modulos/chatwoot-botones/panel';
import { OPCIONES_PANEL_CHATWOOT, type OpcionesPanelChatwoot } from '../src/modulos/chatwoot-botones/panel-comun';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../src/nucleo/cifrador';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { baseConTransaccion, cifradorTransparente } from './apoyo-casos';

/**
 * Apoyo de las pruebas del panel de Chatwoot del CRM («La IA continúa» y la ficha del panel «Contacto»):
 * un Chatwoot HTTP falso y un agente HTTP falso en 127.0.0.1 (ninguna prueba sale a la red) y el módulo de Nest con
 * los controladores de verdad. Datos inventados ([EJEMPLO], .invalid).
 */

export const TOKEN_CRM = 'token-admin-crm-de-prueba-0123456789';
export const TOKEN_AGENTE = 'token-servicio-agente-de-prueba-0123456789';
export const CHAT = 'https://chat.ejemplo.invalid';
export const SESION_AGENTE = { 'X-Cw-Access-Token': 'tok-agente', 'X-Cw-Client': 'cli-b', 'X-Cw-Uid': 'asesora@ejemplo.invalid' };
export const SESION_ADMIN = { 'X-Cw-Access-Token': 'tok-admin', 'X-Cw-Client': 'cli-a', 'X-Cw-Uid': 'admin@ejemplo.invalid' };
export const SESION_OTRA_CUENTA = { 'X-Cw-Access-Token': 'tok-otra-cuenta', 'X-Cw-Client': 'cli-c', 'X-Cw-Uid': 'otra@ejemplo.invalid' };

/** El hash de búsqueda, transparente (como `consulta-chatwoot.test.ts`): la prueba mira la regla, no el HMAC. */
export const sellador = { hash: (texto: string) => `h:${texto}` };

export interface ConvFalsa {
  id: number;
  inbox_id: number;
  status: string;
  telefono: string | null;
  nombre?: string;
  interes?: string;
  /** Más atributos de la conversación (`custom_attributes`), p. ej. `anuncio` y `anuncio_id` del agente (CRM-ANUNCIO). */
  atributos?: Record<string, unknown>;
  /** Las etiquetas de la conversación (`labels` de `conversations#show`). */
  etiquetas?: string[];
  /** El id del contacto en Chatwoot (por defecto, 5000 + id de la conversación). */
  contactoId?: number;
  /**
   * Los `contact_inboxes` del contacto (`contacts#show`). Por defecto, el de WhatsApp de su bandeja con el wa_id de su
   * teléfono (lo que crea Chatwoot al recibir el mensaje). Para simular un teléfono cambiado a mano, otro `source_id`.
   */
  contactInboxes?: { source_id: string; inbox: { id: number; channel_type: string } }[];
  /** Código con que responde `contacts#show` (por defecto, 200). */
  contactoResponde?: number;
  /** el `identifier` del contacto (el JID que pone Evolution en una línea por QR, `<dígitos>@s.whatsapp.net`). */
  identificador?: string;
  /** `messages#index` (de lo más viejo a lo más nuevo). */
  mensajes?: Record<string, unknown>[];
}

export interface ChatwootFalso {
  url: string;
  peticiones: string[];
  convs: ConvFalsa[];
  /** Bandejas con el Agent Bot conectado. */
  bots: Set<number>;
  /** Bandejas de cada usuario agente (el administrador ve todas). */
  bandejasDe: Record<string, number[]>;
  cerrar(): Promise<void>;
}

function responder(res: ServerResponse, datos: unknown, codigo = 200): void {
  res.writeHead(codigo, { 'Content-Type': 'application/json' });
  res.end(datos === undefined ? '' : JSON.stringify(datos));
}

/** Chatwoot v4.17.1 de mentira: perfil, conversación y mensajes con la sesión de quien mira; el bot de la bandeja con el token del CRM. */
export async function chatwootFalso(): Promise<ChatwootFalso> {
  const estado: Omit<ChatwootFalso, 'url' | 'cerrar'> = { peticiones: [], convs: [], bots: new Set([4]), bandejasDe: { 'tok-agente': [4] } };
  const servidor: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x');
    estado.peticiones.push(`${req.method} ${url.pathname}${url.search}`);
    const t = String(req.headers['access-token'] ?? '');
    if (url.pathname === '/api/v1/profile') {
      if (!req.headers.client || !req.headers.uid) return responder(res, { errors: ['no'] }, 401);
      if (t === 'tok-admin') return responder(res, { id: 5, available_name: 'Admin [EJEMPLO]', accounts: [{ id: 1, role: 'administrator' }] });
      if (t === 'tok-agente') return responder(res, { id: 9, available_name: 'Asesora [EJEMPLO]', accounts: [{ id: 1, role: 'agent' }] });
      if (t === 'tok-otra-cuenta') return responder(res, { id: 11, available_name: 'Otra [EJEMPLO]', accounts: [{ id: 2, role: 'administrator' }] });
      return responder(res, { errors: ['Invalid'] }, 401);
    }
    const r = url.pathname.replace('/api/v1/accounts/1', '');
    let m = /^\/inboxes\/(\d+)\/agent_bot$/.exec(r);
    if (m) {
      if (req.headers['api-access-token'] !== TOKEN_CRM) return responder(res, { error: 'Invalid Access Token' }, 401);
      return responder(res, { agent_bot: estado.bots.has(Number(m[1])) ? { id: 1, name: 'Agente IA' } : null });
    }
    // el token de administración del CRM (`api-access-token`) lee como un administrador (el trabajo sin sesión).
    const comoCrm = req.headers['api-access-token'] === TOKEN_CRM;
    m = /^\/contacts\/(\d+)$/.exec(r);
    if (m && req.method === 'GET') {
      // ContactPolicy#show? es true para cualquier agente de la cuenta: con su sesión, ve cualquier contacto.
      if (!comoCrm && (!['tok-admin', 'tok-agente'].includes(t) || !req.headers.client || !req.headers.uid)) return responder(res, { errors: ['no'] }, 401);
      const c = estado.convs.find((x) => (x.contactoId ?? 5000 + x.id) === Number(m![1]));
      if (!c) return responder(res, { error: 'Resource could not be found' }, 404);
      if (c.contactoResponde && c.contactoResponde !== 200) return responder(res, { error: 'falla' }, c.contactoResponde);
      const contactInboxes = c.contactInboxes ?? (c.telefono ? [{ source_id: c.telefono.replace(/^\+/, ''), inbox: { id: c.inbox_id, channel_type: 'Channel::Whatsapp' } }] : []);
      return responder(res, {
        payload: {
          id: c.contactoId ?? 5000 + c.id,
          name: c.nombre ?? 'Contacto [EJEMPLO]',
          phone_number: c.telefono,
          ...(c.identificador ? { identifier: c.identificador } : {}),
          contact_inboxes: contactInboxes,
        },
      });
    }
    m = /^\/conversations\/(\d+)(\/messages)?$/.exec(r);
    if (m && req.method === 'GET') {
      if (!comoCrm && (!['tok-admin', 'tok-agente'].includes(t) || !req.headers.client || !req.headers.uid)) return responder(res, { errors: ['no'] }, 401);
      const c = estado.convs.find((x) => x.id === Number(m![1]));
      // ConversationPolicy: un agente solo ve las de sus bandejas; Chatwoot responde 404.
      if (!c || (t === 'tok-agente' && !(estado.bandejasDe[t] ?? []).includes(c.inbox_id))) return responder(res, { error: 'Resource could not be found' }, 404);
      if (m[2]) {
        const todos = c.mensajes ?? [];
        const antes = Number(url.searchParams.get('before') ?? Infinity);
        return responder(res, { meta: {}, payload: todos.filter((x) => Number(x['id']) < antes).slice(-20) });
      }
      return responder(res, {
        id: c.id,
        inbox_id: c.inbox_id,
        status: c.status,
        created_at: 1_760_000_000,
        custom_attributes: { ...(c.interes ? { interes: c.interes } : {}), ...(c.atributos ?? {}) },
        labels: c.etiquetas ?? [],
        meta: { sender: { id: c.contactoId ?? 5000 + c.id, name: c.nombre ?? 'Contacto [EJEMPLO]', phone_number: c.telefono } },
      });
    }
    return responder(res, { error: 'no existe' }, 404);
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  return Object.assign(estado, {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    cerrar: () => new Promise<void>((listo) => servidor.close(() => listo())),
  });
}

export interface AgenteFalso {
  url: string;
  pedidos: { autorizacion: string; cuerpo: Record<string, unknown> }[];
  /** Lo que responde: código y cuerpo. */
  respuesta: { codigo: number; cuerpo: unknown };
  cerrar(): Promise<void>;
}

/** El agente de mentira: `POST /interno/ia-continua` con el token de servicio. */
export async function agenteFalso(): Promise<AgenteFalso> {
  const estado = {
    pedidos: [] as AgenteFalso['pedidos'],
    respuesta: { codigo: 200, cuerpo: { conversacion: '42', resultado: 'respondera', mensaje: 'La IA atiende ya el último mensaje del cliente.' } as unknown },
  };
  const servidor = createServer((req, res) => {
    let crudo = '';
    req.on('data', (c: Buffer) => (crudo += c.toString()));
    req.on('end', () => {
      if (req.url !== '/interno/ia-continua' || req.method !== 'POST') return responder(res, { message: 'Cannot POST' }, 404);
      if (req.headers.authorization !== `Bearer ${TOKEN_AGENTE}`) return responder(res, { message: 'Token de servicio inválido.' }, 401);
      estado.pedidos.push({ autorizacion: String(req.headers.authorization), cuerpo: JSON.parse(crudo || '{}') as Record<string, unknown> });
      return responder(res, estado.respuesta.cuerpo, estado.respuesta.codigo);
    });
  });
  await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
  return Object.assign(estado, {
    url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`,
    cerrar: () => new Promise<void>((listo) => servidor.close(() => listo())),
  });
}

/**
 * El módulo con los controladores de verdad, sobre PGlite, el Chatwoot falso y el agente falso. `extras.cifrador`: el
 * cifrador de verdad (la ficha v2 comprueba que guarda cifrado); por defecto, el transparente.
 */
export async function levantarPanel(
  pg: PGlite,
  chatwoot: ChatwootFalso,
  agente: AgenteFalso | null,
  opciones: Partial<OpcionesPanelChatwoot> = {},
  extras: { cifrador?: unknown; proveedores?: Provider[] } = {},
): Promise<{ app: INestApplication; base: string }> {
  const db = baseConTransaccion(pg);
  const o: OpcionesPanelChatwoot = { cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM }, iaContinua: true, ficha: true, ...opciones };
  @Module({
    controllers: CONTROLADORES_PANEL_CHATWOOT,
    providers: [
      { provide: OPCIONES_PANEL_CHATWOOT, useValue: o },
      {
        provide: CLIENTE_IA_CONTINUA,
        useFactory: () => Object.assign(new ClienteAgenteIaContinua({ agenteTokenServicio: TOKEN_AGENTE }), { entorno: { AGENTE_IA_URL: agente?.url ?? 'http://127.0.0.1:9' } }),
      },
      { provide: BaseDatos, useValue: db },
      { provide: Auditor, useFactory: () => new Auditor(db as never) },
      { provide: Cifrador, useValue: extras.cifrador ?? cifradorTransparente },
      { provide: SelladorBusqueda, useValue: sellador },
      CasosIaContinua,
      // Con fábrica: tsx no emite los metadatos de los decoradores y CasosCrm no lleva @Inject (en el CRM compilado, sí).
      { provide: CasosCrm, inject: [BaseDatos, Cifrador, SelladorBusqueda, Auditor], useFactory: (d: never, c: never, s: never, a: Auditor) => new CasosCrm(d, c, s, a) },
      CasosFichaContacto,
      ...(extras.proveedores ?? []),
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
