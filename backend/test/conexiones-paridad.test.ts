import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { MATRIZ_ROLES, PERMISO_CONEXIONES, ROLES_NEGOCIO, type EstadoConexiones, type NombreRol } from '../../contratos/src/index';
import { cambiarLineaExclusiva } from '../src/modulos/chatwoot-botones/interruptores';
import type { OpcionesNumerosQr } from '../src/modulos/chatwoot-botones/numeros-qr';
import { CasosConexiones, OPCIONES_CONEXIONES, entradaAlCrm, tipoDeLinea } from '../src/modulos/conexiones/casos-conexiones';
import { ControladorConexiones } from '../src/modulos/conexiones/controlador-conexiones';
import { AlmacenPaginaMeta } from '../src/modulos/redes-sociales/pagina-meta';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * paridad de «Conexiones» con Chatwoot. Contra PostgreSQL real (PGlite con las migraciones del
 * migrador), la guardia real y HTTP; Chatwoot y Evolution son servidores falsos con las CINCO bandejas que tiene hoy
 * producción (datos inventados): 4 y 6 de la API oficial (la 4 sin IA, la 6 con IA), 5 de pruebas (API de Chatwoot, con
 * IA), 7 por QR de prueba (celular sin conectar) y 8 por QR real (conectada). Comprueba:
 *  · la lista de «Líneas de WhatsApp» muestra las cinco con su tipo, su estado, la IA y si entran al CRM;
 *  · quién puede conectar números (el permiso «Conexiones», con su vínculo a Chatwoot) y el respaldo del servidor;
 *  · «Registrar en el CRM» hace miembro de la bandeja al usuario de lectura del CRM (lo guarda Chatwoot) y solo en una
 *    línea por QR o una oficial adicional;
 * «Quitar esta línea» usa el mismo flujo de Chatwoot, pide el nombre y nunca toca una línea principal;
 *  · 403 por rol en las rutas nuevas, sin llegar al caso de uso.
 */

let pg: PGlite;
let cuenta: string;
const personas: Record<string, { id: string; rol: NombreRol }> = {};

async function persona(nombre: string, rolesNegocio: string[], plataforma: NombreRol = 'user') {
  const id = await crearUsuario(pg, cuenta, `${nombre} [EJEMPLO]`, rolesNegocio);
  if (plataforma !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, plataforma]);
  personas[nombre] = { id, rol: plataforma };
}

const POR_ROL: Record<string, string[]> = Object.fromEntries(ROLES_NEGOCIO.map((r) => [r.toLowerCase(), [r]]));
const SIN_PERMISO = [...ROLES_NEGOCIO.filter((r) => !MATRIZ_ROLES[r][PERMISO_CONEXIONES]).map((r) => r.toLowerCase()), 'sinRol'];

const TOKEN_ADMIN = 'token-crm-admin-ejemplo';
const TOKEN_LECTURA = 'token-crm-lectura-ejemplo';
const USUARIO_LECTURA = 11;
const QR_7 = 'qr-00000000000000a7';
const QR_8 = 'qr-00000000000000a8';
const ahora = () => Math.floor(Date.now() / 1000);

// ── Chatwoot falso: las cinco bandejas de producción ─────────────────────────
const cw = {
  bandejas: [] as Record<string, unknown>[],
  /** Las bandejas de las que es miembro el usuario de lectura (producción: 4, 5 y 6). */
  lectura: new Set<number>(),
  bots: new Map<number, number | null>(),
  peticiones: [] as string[],
  borradas: [] as number[],
};
function reiniciarChatwoot() {
  cw.bandejas = [
    { id: 4, name: 'WhatsApp 3001112222 [EJEMPLO]', channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud', phone_number: '+573000000004' },
    { id: 5, name: 'WhatsApp CRM', channel_type: 'Channel::Api', webhook_url: '' },
    { id: 6, name: 'WhatsApp 3043334444 [EJEMPLO]', channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud', phone_number: '+573000000006' },
    { id: 7, name: 'WhatsApp QR · Prueba', channel_type: 'Channel::Api', webhook_url: `http://evolution-api:8080/chatwoot/webhook/${QR_7}` },
    { id: 8, name: 'WhatsApp · LINEA Ventas', channel_type: 'Channel::Api', webhook_url: `http://evolution-api:8080/chatwoot/webhook/${QR_8}` },
  ];
  cw.lectura = new Set([4, 5, 6]);
  cw.bots = new Map([
    [5, 1],
    [6, 1],
  ]);
  cw.peticiones.length = 0;
  cw.borradas.length = 0;
}

function responder(res: ServerResponse, estado: number, cuerpo: unknown) {
  res.writeHead(estado, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(cuerpo));
}
function leerCuerpo(req: IncomingMessage): Promise<string> {
  return new Promise((ok) => {
    let t = '';
    req.on('data', (c) => (t += c));
    req.on('end', () => ok(t));
  });
}

const servidorChatwoot: Server = createServer(async (req, res) => {
  const cuerpo = await leerCuerpo(req);
  const url = new URL(req.url ?? '/', 'http://x');
  const token = String(req.headers['api-access-token'] ?? '');
  cw.peticiones.push(`${req.method} ${url.pathname} ${token === TOKEN_LECTURA ? 'lectura' : token === TOKEN_ADMIN ? 'admin' : '?'}`);
  if (url.pathname === '/api/v1/profile') return token === TOKEN_LECTURA ? responder(res, 200, { id: USUARIO_LECTURA }) : responder(res, 401, {});
  if (token !== TOKEN_ADMIN && token !== TOKEN_LECTURA) return responder(res, 401, {});
  const ruta = url.pathname.replace('/api/v1/accounts/1', '');
  if (req.method === 'GET' && ruta === '/inboxes') {
    const vistas = token === TOKEN_ADMIN ? cw.bandejas : cw.bandejas.filter((b) => cw.lectura.has(Number(b.id)));
    return responder(res, 200, { payload: vistas });
  }
  if (ruta === '/inbox_members' && (req.method === 'POST' || req.method === 'DELETE')) {
    if (token !== TOKEN_ADMIN) return responder(res, 401, {});
    const c = JSON.parse(cuerpo) as { inbox_id: number; user_ids: number[] };
    assert.deepEqual(c.user_ids, [USUARIO_LECTURA], 'solo el usuario de lectura del CRM');
    if (req.method === 'POST') cw.lectura.add(c.inbox_id);
    else cw.lectura.delete(c.inbox_id);
    return responder(res, 200, { payload: [] });
  }
  const fijar = /^\/inboxes\/(\d+)\/set_agent_bot$/.exec(ruta);
  if (req.method === 'POST' && fijar) {
    cw.bots.set(Number(fijar[1]), (JSON.parse(cuerpo) as { agent_bot: number | null }).agent_bot);
    return responder(res, 200, {});
  }
  const una = /^\/inboxes\/(\d+)$/.exec(ruta);
  if (una && (req.method === 'GET' || req.method === 'PATCH')) {
    const b = cw.bandejas.find((x) => x.id === Number(una[1]));
    if (!b) return responder(res, 404, {});
    if (req.method === 'PATCH') Object.assign(b, { name: (JSON.parse(cuerpo) as { name?: string }).name ?? b.name });
    return responder(res, 200, b);
  }
  const bot = /^\/inboxes\/(\d+)\/agent_bot$/.exec(ruta);
  if (req.method === 'GET' && bot) {
    const id = cw.bots.get(Number(bot[1])) ?? null;
    return responder(res, 200, { agent_bot: id ? { id, name: 'Asistente' } : null });
  }
  if (req.method === 'GET' && ruta === '/conversations') {
    const bandeja = Number(url.searchParams.get('inbox_id'));
    // La 8 tiene una conversación con un mensaje entrante de hace una hora; las demás, ninguna.
    const primera = Number(url.searchParams.get('page') ?? '1') === 1;
    const payload = bandeja === 8 && primera && cw.bandejas.some((b) => b.id === 8) ? [{ id: 801, inbox_id: 8, last_activity_at: ahora() - 3600, meta: { sender: { id: 501 } } }] : [];
    return responder(res, 200, { data: { meta: { all_count: bandeja === 8 && cw.bandejas.some((b) => b.id === 8) ? 1 : 0 }, payload } });
  }
  if (req.method === 'GET' && ruta === '/conversations/801/messages') return responder(res, 200, { payload: [{ id: 1, message_type: 0, created_at: ahora() - 3600 }] });
  if (req.method === 'GET' && ruta === '/contacts/501/conversations') return responder(res, 200, { payload: [{ id: 801, inbox_id: 8 }] });
  if (req.method === 'DELETE' && ruta === '/contacts/501') return responder(res, 200, {});
  const borrar = /^\/inboxes\/(\d+)$/.exec(ruta);
  if (req.method === 'DELETE' && borrar) {
    const id = Number(borrar[1]);
    cw.borradas.push(id);
    cw.bandejas = cw.bandejas.filter((b) => b.id !== id);
    return responder(res, 200, {});
  }
  return responder(res, 404, { error: 'no' });
});

// ── Evolution falso ──────────────────────────────────────────────────────────
const evo = { peticiones: [] as string[], instancias: new Map<string, string>() };
const servidorEvolution: Server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  evo.peticiones.push(`${req.method} ${url.pathname}`);
  const estado = /^\/instance\/connectionState\/(qr-[0-9a-f]{16})$/.exec(url.pathname);
  if (estado) {
    const e = evo.instancias.get(estado[1]!);
    return e ? responder(res, 200, { instance: { instanceName: estado[1], state: e } }) : responder(res, 404, {});
  }
  if (url.pathname === '/instance/fetchInstances') {
    return responder(res, 200, [...evo.instancias].map(([name, e]) => ({ name, connectionStatus: e, Chatwoot: { nameInbox: name === QR_8 ? 'WhatsApp · LINEA Ventas' : 'WhatsApp QR · Prueba' } })));
  }
  const logout = /^\/instance\/logout\/(qr-[0-9a-f]{16})$/.exec(url.pathname);
  if (req.method === 'DELETE' && logout) {
    evo.instancias.set(logout[1]!, 'close');
    return responder(res, 200, { status: 'SUCCESS' });
  }
  const borrar = /^\/instance\/delete\/(qr-[0-9a-f]{16})$/.exec(url.pathname);
  if (req.method === 'DELETE' && borrar) {
    evo.instancias.delete(borrar[1]!);
    return responder(res, 200, { status: 'SUCCESS' });
  }
  return responder(res, 404, {});
});

const urlDe = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

before(async () => {
  await new Promise<void>((ok) => servidorChatwoot.listen(0, '127.0.0.1', ok));
  await new Promise<void>((ok) => servidorEvolution.listen(0, '127.0.0.1', ok));
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuenta = await crearCuenta(pg);
  for (const [nombre, roles] of Object.entries(POR_ROL)) await persona(nombre, roles);
  await persona('sinRol', []);
  await persona('plataformaOwner', [], 'owner');
  await persona('gestionSinVincular', ['ADMIN']);
  // «admin» (Gestión del negocio) está vinculado al usuario 24 de Chatwoot; una asesora, al 30.
  await pg.query(`INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id) VALUES ($1, $2, 24), ($1, $3, 30)`, [cuenta, personas['admin']!.id, personas['asesor']!.id]);
});

after(async () => {
  await pg.close();
  servidorChatwoot.close();
  servidorEvolution.close();
});

beforeEach(() => {
  reiniciarChatwoot();
  evo.peticiones.length = 0;
  evo.instancias = new Map([
    [QR_7, 'connecting'],
    [QR_8, 'open'],
  ]);
});

describe('sin HTTP', () => {
  it('el tipo de las cinco bandejas de producción: 4 y 6 oficiales, 5 de pruebas, 7 y 8 por QR; una API propia no es una línea', () => {
    reiniciarChatwoot();
    const conIa = new Set([5, 6]);
    assert.deepEqual(cw.bandejas.map((b) => tipoDeLinea(b, conIa.has(Number(b.id)))), ['oficial', 'pruebas', 'oficial', 'qr', 'qr']);
    assert.equal(tipoDeLinea({ id: 9, name: 'Integración propia', channel_type: 'Channel::Api', webhook_url: 'https://otra.ejemplo/entrada' }), null);
  });

  it('entra al CRM: 4 y 6 siempre (CHATWOOT_BANDEJAS_CRM), 5 nunca, las QR si el usuario de lectura las ve', () => {
    reiniciarChatwoot();
    const entorno = { CHATWOOT_BANDEJAS_CRM: '4,6', CRM_BANDEJAS_IA: '5,6' };
    const leidas = new Set([4, 5, 6]);
    assert.deepEqual(cw.bandejas.map((b) => entradaAlCrm(b, tipoDeLinea(b, [5, 6].includes(Number(b.id)))!, leidas, entorno)), ['fija', 'nunca', 'fija', 'no', 'no']);
    assert.equal(entradaAlCrm(cw.bandejas[4]!, 'qr', new Set([4, 5, 6, 8]), entorno), 'si');
    assert.equal(entradaAlCrm(cw.bandejas[4]!, 'qr', null, entorno), 'si', 'sin token de lectura propio, el CRM lo lee todo');
    // Una oficial nueva, fuera de las fijas: entra si la lectura la ve.
    const nueva = { id: 20, channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud' };
    assert.equal(entradaAlCrm(nueva, 'oficial', leidas, entorno), 'no');
  });
});

describe('una sola línea con la IA (contra el Chatwoot falso)', () => {
  it('encender la 4 apaga antes la 6 (la que la tenía) y deja la de pruebas (5) como estaba; apagar no toca a las demás', async () => {
    const cuentaCw = { baseUrl: urlDe(servidorChatwoot), accountId: '1', token: TOKEN_ADMIN };
    const lineas = [
      { bandeja: '4', botId: 1, nombre: 'A', equipo: 1 },
      { bandeja: '5', botId: 1, nombre: 'Pruebas', equipo: 1 },
      { bandeja: '6', botId: 1, nombre: 'B', equipo: 1 },
    ];
    const hecho = await cambiarLineaExclusiva(cuentaCw, lineas, lineas[0]!, true);
    assert.equal(hecho.encendido, true);
    assert.deepEqual(hecho.apagadas, ['6']);
    assert.deepEqual([cw.bots.get(4), cw.bots.get(5), cw.bots.get(6)], [1, 1, null]);
    const apagada = await cambiarLineaExclusiva(cuentaCw, lineas, lineas[0]!, false);
    assert.deepEqual(apagada.apagadas, []);
    assert.deepEqual([cw.bots.get(4), cw.bots.get(5), cw.bots.get(6)], [null, 1, null]);
  });
});

describe('por HTTP con la guardia real', () => {
  let app: INestApplication;
  let base = '';
  let llamadas = 0;
  let almacen: AlmacenPaginaMeta;
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };

  before(async () => {
    const db = baseConTransaccion(pg);
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, db as never);
    const cuentaCw = { baseUrl: urlDe(servidorChatwoot), accountId: '1', token: TOKEN_ADMIN };
    const qr: OpcionesNumerosQr = {
      activo: true,
      cuenta: cuentaCw,
      usuarios: [7, 24, 25],
      evolution: { url: urlDe(servidorEvolution), apiKey: 'clave-evolution-ejemplo', chatwootToken: 'token-evolution-ejemplo', chatwootUrl: 'http://chatwoot:3000' },
    };
    const oficiales = { activo: true, cuenta: cuentaCw, usuarios: [7, 24, 25], graphUrl: 'http://graph.invalid', fijas: () => new Set([4, 5, 6]) as ReadonlySet<number> };
    almacen = new AlmacenPaginaMeta(db as never, new Cifrador({ cifradoClave: randomBytes(32) } as never));
    const casos = new CasosConexiones(
      { graphUrl: 'http://graph.invalid', chatwootPublico: 'https://chat.ejemplo.co', entorno: { CHATWOOT_BANDEJAS_CRM: '4,6', CRM_BANDEJAS_IA: '5,6', CHATWOOT_TOKEN_LECTURA: TOKEN_LECTURA }, cacheMs: 0 },
      {
        cuenta: cuentaCw,
        lineas: [
          { bandeja: '5', botId: 1, nombre: 'Pruebas', equipo: 1 },
          { bandeja: '6', botId: 1, nombre: 'B', equipo: 1 },
        ],
      },
      new Auditor(db as never),
      almacen,
      oficiales as never,
      db as never,
      { estado: () => ({ ultimaSincronizacion: new Date() }), todas: () => [] } as never,
      qr,
    );
    const contador = new Proxy(casos, {
      get(objetivo, prop, receptor) {
        const v = Reflect.get(objetivo, prop, receptor);
        if (typeof v !== 'function') return v;
        return (...args: unknown[]) => {
          llamadas += 1;
          return (v as (...a: unknown[]) => unknown).apply(objetivo, args);
        };
      },
    });
    @Module({
      controllers: [ControladorConexiones],
      providers: [
        { provide: CasosConexiones, useValue: contador },
        { provide: OPCIONES_CONEXIONES, useValue: {} },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
  });

  beforeEach(() => {
    llamadas = 0;
  });

  async function pedir(metodo: string, nombre: string, ruta = '', cuerpo?: unknown): Promise<{ estado: number; json: any; texto: string }> {
    const p = personas[nombre];
    assert.ok(p, nombre);
    const r = await fetch(`${base}/api/conexiones${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuenta },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    return { estado: r.status, json: texto ? JSON.parse(texto) : null, texto };
  }

  it('las rutas nuevas llevan el permiso del módulo', () => {
    for (const metodo of ['crm', 'resumenQuitar', 'quitar']) {
      assert.equal(Reflect.getMetadata(PERMISO, ControladorConexiones.prototype[metodo as keyof ControladorConexiones]), PERMISO_CONEXIONES, metodo);
    }
  });

  it('sin «Conexiones» (también Supervisión y Auditoría): 403 en registrar y quitar, sin llegar al caso de uso ni a Chatwoot', async () => {
    assert.ok(SIN_PERMISO.includes('supervisor') && SIN_PERMISO.includes('auditoria'));
    const rutas: [string, string, unknown?][] = [
      ['PUT', '/whatsapp/8/crm', { incluir: true }],
      ['GET', '/whatsapp/8/quitar'],
      ['POST', '/whatsapp/8/quitar', { confirmacion: 'WhatsApp · LINEA Ventas' }],
    ];
    for (const nombre of SIN_PERMISO) {
      for (const [metodo, ruta, cuerpo] of rutas) {
        const r = await pedir(metodo, nombre, ruta, cuerpo);
        assert.equal(r.estado, 403, `${nombre} ${metodo} ${ruta}`);
      }
    }
    assert.equal(llamadas, 0);
    assert.deepEqual(cw.peticiones, []);
    assert.deepEqual(evo.peticiones, []);
  });

  it('las cinco líneas de producción, con su tipo, su estado, la IA, si entran al CRM y si se pueden quitar', async () => {
    const r = await pedir('GET', 'admin');
    assert.equal(r.estado, 200, r.texto);
    const e = r.json as EstadoConexiones;
    assert.deepEqual(
      e.whatsapp.lineas.map((l) => [l.bandejaId, l.tipo, l.conexion.estado, l.ia.disponible, l.ia.encendida, l.crm.entrada, l.crm.cambiable, l.quitar.disponible]),
      [
        [4, 'oficial', 'sin-actividad', false, null, 'fija', false, false],
        [5, 'pruebas', 'sin-actividad', true, true, 'nunca', false, false],
        [6, 'oficial', 'sin-actividad', true, true, 'fija', false, false],
        [7, 'qr', 'revisar', false, null, 'no', true, true],
        [8, 'qr', 'conectada', false, null, 'no', true, true],
      ],
    );
    assert.match(e.whatsapp.lineas[3]!.conexion.motivo, /no está conectado/);
    assert.match(e.whatsapp.lineas[0]!.quitar.motivo ?? '', /líneas principales/);
    assert.ok(!r.texto.includes(TOKEN_ADMIN) && !r.texto.includes(TOKEN_LECTURA));
  });

  it('quién puede conectar números: el permiso «Conexiones», con su vínculo a Chatwoot; el respaldo cuenta solo a quien no está vinculado', async () => {
    const e = (await pedir('GET', 'plataformaOwner')).json as EstadoConexiones;
    const q = e.whatsapp.quienConecta;
    const de = (nombre: string) => q.personas.find((p) => p.nombre === `${nombre} [EJEMPLO]`);
    assert.deepEqual(de('admin'), { nombre: 'admin [EJEMPLO]', rol: 'Gestión del negocio', chatwoot: 'vinculada' });
    assert.equal(de('gestionSinVincular')?.chatwoot, 'sin_vincular');
    assert.equal(de('plataformaOwner')?.chatwoot, 'plataforma');
    assert.equal(de('asesor'), undefined, 'vinculada a Chatwoot pero sin el permiso: no sale');
    assert.equal(de('supervisor'), undefined, 'Supervisión no tiene «Conexiones»');
    assert.equal(q.respaldo, 2, 'de 7, 24 y 25, el 24 está vinculado: el respaldo deja a 7 y 25');
  });

  it('«Registrar en el CRM» en la 8: el usuario de lectura pasa a ser miembro (en Chatwoot) y la línea entra; al quitarlo, sale', async () => {
    const r = await pedir('PUT', 'admin', '/whatsapp/8/crm', { incluir: true });
    assert.equal(r.estado, 200, r.texto);
    assert.ok(cw.lectura.has(8));
    assert.ok(cw.peticiones.includes('POST /api/v1/accounts/1/inbox_members admin'), 'lo hace el token de administración');
    assert.deepEqual((r.json as EstadoConexiones).whatsapp.lineas.find((l) => l.bandejaId === 8)?.crm, { entrada: 'si', cambiable: true });
    const fuera = await pedir('PUT', 'admin', '/whatsapp/8/crm', { incluir: false });
    assert.equal(fuera.estado, 200);
    assert.ok(!cw.lectura.has(8));
    const acciones = (await pg.query<{ accion: string; actor_id: string; despues: { bandeja: string } }>(`SELECT accion, actor_id, despues FROM auditoria WHERE accion LIKE 'linea_crm_%' ORDER BY ocurrido_en, id`)).rows;
    assert.deepEqual(acciones.map((f) => [f.accion, f.actor_id, f.despues.bandeja]), [
      ['linea_crm_incluida', personas['admin']!.id, '8'],
      ['linea_crm_excluida', personas['admin']!.id, '8'],
    ]);
  });

  it('«Registrar en el CRM» no toca una línea principal (4), la de pruebas (5) ni una que no existe; el cuerpo se valida', async () => {
    assert.equal((await pedir('PUT', 'admin', '/whatsapp/4/crm', { incluir: false })).estado, 409);
    assert.equal((await pedir('PUT', 'admin', '/whatsapp/5/crm', { incluir: true })).estado, 409);
    assert.equal((await pedir('PUT', 'admin', '/whatsapp/99/crm', { incluir: true })).estado, 404);
    assert.equal((await pedir('PUT', 'admin', '/whatsapp/8/crm', { incluir: 'si' })).estado, 422);
    assert.ok(!cw.peticiones.some((p) => p.includes('inbox_members')));
  });

  it('«Quitar esta línea» (8, por QR): enseña lo que se borra, pide el nombre y quita con el flujo de Chatwoot', async () => {
    const resumen = await pedir('GET', 'admin', '/whatsapp/8/quitar');
    assert.equal(resumen.estado, 200, resumen.texto);
    assert.deepEqual(resumen.json, { bandejaId: 8, nombre: 'WhatsApp · LINEA Ventas', tipo: 'qr', conversaciones: 1, leads: 0, contactos: 1 });
    assert.deepEqual(cw.borradas, [], 'el resumen no borra nada');

    const mal = await pedir('POST', 'admin', '/whatsapp/8/quitar', { confirmacion: 'LINEA Ventas' });
    assert.equal(mal.estado, 422);
    assert.match(mal.json.mensaje, /escribe el nombre del número tal cual/);
    assert.deepEqual(evo.peticiones.filter((p) => p.startsWith('DELETE')), []);

    const hecho = await pedir('POST', 'admin', '/whatsapp/8/quitar', { confirmacion: 'whatsapp · linea ventas' });
    assert.equal(hecho.estado, 200, hecho.texto);
    assert.equal(hecho.json.completo, true);
    assert.deepEqual(hecho.json.pasos.map((p: { paso: string; estado: string }) => [p.paso, p.estado]), [
      ['desconectar', 'hecho'],
      ['chatwoot', 'hecho'],
      ['crm', 'ya_estaba'],
      ['evolution', 'hecho'],
    ]);
    assert.deepEqual(cw.borradas, [8]);
    assert.ok(!evo.instancias.has(QR_8));
    const audit = (await pg.query<{ actor_id: string; despues: Record<string, unknown> }>(`SELECT actor_id, despues FROM auditoria WHERE accion = 'numero_qr_quitado'`)).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.actor_id, personas['admin']!.id, 'la auditoría dice qué usuario del CRM la quitó');
    assert.equal(audit[0]!.despues.desde, 'conexiones');
    assert.ok(!JSON.stringify(audit).includes('LINEA Ventas'), 'sin el nombre de la línea');
  });

  it('«Quitar esta línea» nunca toca una línea principal (4, 6) ni la de pruebas (5): 409 sin llamar a Chatwoot para borrar', async () => {
    for (const id of [4, 5, 6]) {
      assert.equal((await pedir('GET', 'admin', `/whatsapp/${id}/quitar`)).estado, 409, `resumen ${id}`);
      assert.equal((await pedir('POST', 'admin', `/whatsapp/${id}/quitar`, { confirmacion: 'x' })).estado, 409, `quitar ${id}`);
    }
    assert.deepEqual(cw.borradas, []);
    assert.equal((await pedir('GET', 'admin', '/whatsapp/99/quitar')).estado, 404);
  });

  it('403 por rol también en editar una línea oficial y quitar una página', async () => {
    for (const nombre of SIN_PERMISO) {
      assert.equal((await pedir('PUT', nombre, '/whatsapp-oficial/9', { nombre: 'Otra' })).estado, 403, nombre);
      assert.equal((await pedir('DELETE', nombre, '/meta/1000')).estado, 403, nombre);
    }
    assert.equal(llamadas, 0);
    for (const metodo of ['editarOficial', 'quitarPagina']) {
      assert.equal(Reflect.getMetadata(PERMISO, ControladorConexiones.prototype[metodo as keyof ControladorConexiones]), PERMISO_CONEXIONES, metodo);
    }
  });

  it('cuántas líneas hay en uso: por QR con su tope (10), de la API oficial sin tope', async () => {
    const e = (await pedir('GET', 'admin')).json as EstadoConexiones;
    assert.deepEqual(e.whatsapp.limites, { qr: { enUso: 2, maximo: 10 }, oficial: { enUso: 2 } });
    assert.deepEqual(
      e.whatsapp.lineas.map((l) => [l.bandejaId, l.editar.disponible]),
      [[4, false], [5, false], [6, false], [7, false], [8, false]],
      'las principales, la de pruebas y las QR no se editan',
    );
  });

  it('«Editar» el nombre de una línea oficial que se agregó después; una principal, no (409)', async () => {
    cw.bandejas.push({ id: 9, name: 'WhatsApp Sede [EJEMPLO]', channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud', phone_number: '+573000000009' });
    const antes = (await pedir('GET', 'admin')).json as EstadoConexiones;
    assert.deepEqual(antes.whatsapp.lineas.find((l) => l.bandejaId === 9)?.editar, { disponible: true, motivo: null });
    const r = await pedir('PUT', 'admin', '/whatsapp-oficial/9', { nombre: 'WhatsApp Sede Norte [EJEMPLO]' });
    assert.equal(r.estado, 200, r.texto);
    assert.equal((r.json as EstadoConexiones).whatsapp.lineas.find((l) => l.bandejaId === 9)?.nombre, 'WhatsApp Sede Norte [EJEMPLO]');
    assert.equal((await pedir('PUT', 'admin', '/whatsapp-oficial/4', { nombre: 'Otra [EJEMPLO]' })).estado, 409);
    assert.equal((await pedir('PUT', 'admin', '/whatsapp-oficial/9', {})).estado, 422);
    assert.equal((await pedir('PUT', 'admin', '/whatsapp-oficial/9', { clave: 'corta' })).estado, 422);
    const audit = (await pg.query<{ actor_id: string }>(`SELECT actor_id FROM auditoria WHERE accion = 'numero_oficial_actualizado'`)).rows;
    assert.deepEqual(audit.map((f) => f.actor_id), [personas['admin']!.id]);
  });

  it('Facebook e Instagram: las bandejas de Chatwoot como ocupadas y varias páginas, con la IA preparada y apagada', async () => {
    let e = (await pedir('GET', 'admin')).json as EstadoConexiones;
    assert.equal(e.meta.chatwoot, 'sin_bandejas', 'hoy Chatwoot no tiene ninguna: falta su aplicación de Meta');
    cw.bandejas.push({ id: 10, name: 'Messenger Negocio [EJEMPLO]', channel_type: 'Channel::FacebookPage' }, { id: 11, name: 'Instagram Negocio [EJEMPLO]', channel_type: 'Channel::Instagram' });
    await almacen.guardar(cuenta, { paginaId: '1000', paginaNombre: 'Negocio [EJEMPLO]', instagramId: '2000', instagramUsuario: 'negocio_ejemplo' }, `EAAPRIMERA${'p'.repeat(40)}`, personas['admin']!.id);
    await almacen.guardar(cuenta, { paginaId: '1001', paginaNombre: 'Sede [EJEMPLO]', instagramId: null, instagramUsuario: null }, `EAASEGUNDA${'s'.repeat(40)}`, personas['admin']!.id);
    e = (await pedir('GET', 'admin')).json as EstadoConexiones;
    assert.equal(e.meta.chatwoot, 'con_bandejas');
    assert.deepEqual(e.meta.bandejas.map((b) => [b.bandejaId, b.red, b.ia.disponible, b.ia.encendida, b.ia.nota]), [
      [10, 'facebook', false, false, 'Disponible pronto'],
      [11, 'instagram', false, false, 'Disponible pronto'],
    ]);
    assert.deepEqual(e.meta.paginas.map((p) => [p.paginaId, p.ia.encendida]), [['1000', false], ['1001', false]]);
    assert.equal(e.meta.pagina?.paginaId, '1000', 'la primera es la de los comentarios');
    assert.equal(almacen.actual()?.paginaId, '1000');
    assert.equal(await almacen.iaActivaEn(cuenta, '1001'), false);
    // Volver a conectar la primera con otra clave la actualiza sin cambiar el orden.
    await almacen.guardar(cuenta, { paginaId: '1000', paginaNombre: 'Negocio nueva [EJEMPLO]', instagramId: '2000', instagramUsuario: 'negocio_ejemplo' }, `EAANUEVA${'n'.repeat(40)}`, personas['admin']!.id);
    assert.deepEqual((await almacen.vistas(cuenta)).map((p) => [p.paginaId, p.paginaNombre]), [['1000', 'Negocio nueva [EJEMPLO]'], ['1001', 'Sede [EJEMPLO]']]);
    // Quitar una sola.
    assert.equal((await pedir('DELETE', 'admin', '/meta/9999')).estado, 404);
    const quitada = await pedir('DELETE', 'admin', '/meta/1000');
    assert.equal(quitada.estado, 200, quitada.texto);
    assert.deepEqual(quitada.json.paginas.map((p: { paginaId: string }) => p.paginaId), ['1001']);
    assert.equal(almacen.actual()?.paginaId, '1001');
    assert.ok(!quitada.texto.includes('EAASEGUNDA'), 'ninguna clave vuelve');
    await almacen.quitar(cuenta);
  });
});
