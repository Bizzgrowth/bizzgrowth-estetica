import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  MATRIZ_ROLES,
  PERMISO_CONEXIONES,
  ROLES_NEGOCIO,
  RolAdmin,
  RolOwner,
  claveDeMeta,
  idDeMetaDesdeTexto,
  validarEntradaNumeroOficial,
  type EstadoConexiones,
  type NombreRol,
} from '../../contratos/src/index';
import { CasosConexiones, OPCIONES_CONEXIONES, origenPublico, tipoDeLinea } from '../src/modulos/conexiones/casos-conexiones';
import { ControladorConexiones } from '../src/modulos/conexiones/controlador-conexiones';
import { configMeta } from '../src/modulos/redes-sociales/entorno-redes';
import { AlmacenPaginaMeta } from '../src/modulos/redes-sociales/pagina-meta';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * el módulo «Conexiones». Contra PostgreSQL real (PGlite, con la 140 del migrador), la guardia real
 * y HTTP; Chatwoot y la Graph API de Meta son servidores falsos. Comprueba: 403 por rol en cada ruta sin llegar al caso
 * de uso; las líneas de WhatsApp salen de Chatwoot (oficial, QR y otro proveedor; ni la web ni una API propia) con la IA
 * del interruptor que ya existía; agregar un número oficial prueba antes y la clave va solo a Chatwoot; la clave de la
 * página se prueba, se guarda cifrada y nunca vuelve. Datos [EJEMPLO].
 */

let pg: PGlite;
let cuenta: string;
const personas: Record<string, { id: string; rol: NombreRol }> = {};

async function persona(nombre: string, rolesNegocio: string[], plataforma: NombreRol = 'user') {
  const id = await crearUsuario(pg, cuenta, `${nombre} [EJEMPLO]`, rolesNegocio);
  if (plataforma !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, plataforma]);
  personas[nombre] = { id, rol: plataforma };
}

/** Cada rol de negocio con su persona; quién tiene el módulo sale de la matriz (`MATRIZ_ROLES`), no de una lista a mano. */
const POR_ROL: Record<string, string[]> = Object.fromEntries(ROLES_NEGOCIO.map((r) => [r.toLowerCase(), [r]]));
const CON_PERMISO = [...ROLES_NEGOCIO.filter((r) => MATRIZ_ROLES[r][PERMISO_CONEXIONES]).map((r) => r.toLowerCase()), 'plataformaAdmin', 'plataformaOwner'];
const SIN_PERMISO = [...ROLES_NEGOCIO.filter((r) => !MATRIZ_ROLES[r][PERMISO_CONEXIONES]).map((r) => r.toLowerCase()), 'sinRol'];

// Claves inventadas con la forma de las de Meta.
const CLAVE_PAGINA = `EAAPAGINA${'p'.repeat(40)}`;
const CLAVE_VENCIDA = `EAAVENCIDA${'v'.repeat(40)}`;
const CLAVE_USUARIO = `EAAUSUARIO${'u'.repeat(40)}`;
const CLAVE_WHATSAPP = `EAAWHATS${'w'.repeat(40)}`;

// ── Chatwoot falso ───────────────────────────────────────────────────────────
const chatwoot = {
  bot: null as number | null,
  creadas: [] as Record<string, unknown>[],
  cuerpos: [] as string[],
};
const BANDEJAS = [
  { id: 4, name: 'WhatsApp B [EJEMPLO]', channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud', phone_number: '+573000000304', reauthorization_required: false, provider_config: { api_key: 'NO-SALE-NUNCA-1234567890' } },
  { id: 7, name: 'WhatsApp QR · Sede [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: 'http://evolution:8080/chatwoot/webhook/qr-0123456789abcdef' },
  { id: 8, name: 'WhatsApp 360 [EJEMPLO]', channel_type: 'Channel::Whatsapp', provider: 'default', phone_number: '+573000000008' },
  { id: 2, name: 'Chat de la web', channel_type: 'Channel::WebWidget' },
  { id: 9, name: 'API propia', channel_type: 'Channel::Api', webhook_url: 'https://otra.ejemplo/entrada' },
];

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
  chatwoot.cuerpos.push(cuerpo);
  const url = new URL(req.url ?? '/', 'http://x');
  const ruta = url.pathname.replace('/api/v1/accounts/1', '');
  if (req.method === 'GET' && ruta === '/inboxes') return responder(res, 200, { payload: [...BANDEJAS, ...chatwoot.creadas] });
  if (req.method === 'POST' && ruta === '/inboxes') {
    const c = JSON.parse(cuerpo) as { name: string; channel: Record<string, unknown> };
    const nueva = { id: 20, name: c.name, channel_type: 'Channel::Whatsapp', provider: c.channel.provider, phone_number: c.channel.phone_number };
    chatwoot.creadas.push(nueva);
    return responder(res, 200, nueva);
  }
  if (req.method === 'GET' && ruta === '/conversations') return responder(res, 200, { data: { payload: [] } });
  if (req.method === 'GET' && ruta === '/inboxes/4/agent_bot') return responder(res, 200, { agent_bot: chatwoot.bot ? { id: chatwoot.bot, name: 'Asistente' } : null });
  if (req.method === 'POST' && ruta === '/inboxes/4/set_agent_bot') {
    chatwoot.bot = (JSON.parse(cuerpo) as { agent_bot: number | null }).agent_bot;
    return responder(res, 200, {});
  }
  if (req.method === 'GET' && ruta === '/inboxes/20/health') {
    const u = 'https://chat.ejemplo/webhooks/whatsapp/+573010000020';
    return responder(res, 200, { status: 'CONNECTED', expected_webhook_url: u, webhook_configuration: { phone_number: u }, account_mode: 'LIVE' });
  }
  return responder(res, 404, { error: 'no' });
});

// ── Graph API falsa ──────────────────────────────────────────────────────────
const servidorGraph: Server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const clave = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (url.pathname === '/me') {
    if (clave === CLAVE_PAGINA) return responder(res, 200, { id: '1000', name: 'Negocio [EJEMPLO]', instagram_business_account: { id: '2000', username: 'negocio_ejemplo' } });
    if (clave === CLAVE_USUARIO) return responder(res, 400, { error: { code: 100, message: 'nonexisting field' } });
    return responder(res, 400, { error: { code: 190 } });
  }
  if (clave !== CLAVE_WHATSAPP) return responder(res, 400, { error: { code: 190 } });
  if (url.pathname === '/555000111222') return responder(res, 200, { id: '555000111222', display_phone_number: '+57 301 000 0020', verified_name: 'Negocio [EJEMPLO]' });
  if (url.pathname === '/666000111222/phone_numbers') return responder(res, 200, { data: [{ id: '555000111222' }] });
  return responder(res, 404, { error: { code: 100 } });
});

const urlDe = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

before(async () => {
  await new Promise<void>((ok) => servidorChatwoot.listen(0, '127.0.0.1', ok));
  await new Promise<void>((ok) => servidorGraph.listen(0, '127.0.0.1', ok));
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuenta = await crearCuenta(pg);
  for (const [nombre, roles] of Object.entries(POR_ROL)) await persona(nombre, roles);
  await persona('sinRol', []);
  await persona('plataformaAdmin', [], 'admin');
  await persona('plataformaOwner', [], 'owner');
});

after(async () => {
  await pg.close();
  servidorChatwoot.close();
  servidorGraph.close();
});

describe('sin base', () => {
  it('el permiso: Dirección y Administración (plataforma) y Gestión del negocio; nadie más', () => {
    assert.ok(new RolOwner().puede(PERMISO_CONEXIONES));
    assert.ok(new RolAdmin().puede(PERMISO_CONEXIONES));
    assert.deepEqual(ROLES_NEGOCIO.filter((r) => MATRIZ_ROLES[r][PERMISO_CONEXIONES]), ['ADMIN']);
    for (const metodo of ['leer', 'ia', 'probarOficial', 'conectarOficial', 'probarMeta', 'guardarMeta', 'quitarMeta']) {
      assert.equal(Reflect.getMetadata(PERMISO, ControladorConexiones.prototype[metodo as keyof ControladorConexiones]), PERMISO_CONEXIONES, metodo);
    }
  });

  it('el atajo: el identificador solo, en un enlace o en un texto; la clave sin «Bearer» ni comillas', () => {
    assert.equal(idDeMetaDesdeTexto('123456789012'), '123456789012');
    assert.equal(idDeMetaDesdeTexto('https://business.facebook.com/wa/manage/phone-numbers/?waba_id=666000111222&business_id=9999999', ['waba_id']), '666000111222');
    assert.equal(idDeMetaDesdeTexto('Identificador del número de teléfono: 555000111222'), '555000111222');
    assert.equal(idDeMetaDesdeTexto('1234567 y 7654321'), null, 'dos números: no se adivina');
    assert.equal(idDeMetaDesdeTexto('hola'), null);
    assert.equal(claveDeMeta(`Bearer ${CLAVE_PAGINA}`), CLAVE_PAGINA);
    assert.equal(claveDeMeta(`"${CLAVE_PAGINA}"`), CLAVE_PAGINA);
    assert.equal(claveDeMeta('corta'), null);
    const v = validarEntradaNumeroOficial({ phoneNumberId: '555000111222', wabaId: '555000111222', clave: CLAVE_WHATSAPP });
    assert.deepEqual(v.detalles.map((d) => d.campo), ['wabaId'], 'el mismo número en los dos');
    assert.equal(validarEntradaNumeroOficial({ nombre: '  ', phoneNumberId: '555000111222', wabaId: '666000111222', clave: CLAVE_WHATSAPP }).valor?.nombre, null);
  });

  it('el tipo de cada bandeja y el enlace público de Chatwoot', () => {
    assert.deepEqual(BANDEJAS.map((b) => tipoDeLinea(b)), ['oficial', 'qr', 'otro', null, null]);
    assert.equal(origenPublico('https://chat.ejemplo.co/'), 'https://chat.ejemplo.co');
    assert.equal(origenPublico('javascript:alert(1)'), null);
    assert.equal(origenPublico(undefined), null);
  });
});

describe('por HTTP con la guardia real', () => {
  let app: INestApplication;
  let base = '';
  let llamadas = 0;
  let almacen: AlmacenPaginaMeta;
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const oficiales = { activo: false, cuenta: null as unknown, usuarios: [], graphUrl: '', fijas: () => new Set([4]) as ReadonlySet<number> };

  before(async () => {
    const db = comoBaseDatos(pg);
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, db as never);
    const cuentaCw = { baseUrl: urlDe(servidorChatwoot), accountId: '1', token: 'token-crm' };
    oficiales.cuenta = cuentaCw;
    oficiales.graphUrl = urlDe(servidorGraph);
    almacen = new AlmacenPaginaMeta(db as never, new Cifrador({ cifradoClave: randomBytes(32) } as never));
    const casos = new CasosConexiones(
      { graphUrl: urlDe(servidorGraph), chatwootPublico: 'https://chat.ejemplo.co', entorno: {}, cacheMs: 0 },
      { cuenta: cuentaCw, lineas: [{ bandeja: '4', botId: 1, nombre: 'B', equipo: 1 }] },
      new Auditor(db as never),
      almacen,
      oficiales as never,
      db as never,
      { estado: () => ({}), todas: () => [] } as never,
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

  const RUTAS: [string, string, unknown?][] = [
    ['GET', ''],
    ['PUT', '/whatsapp/4/ia', { encendido: true }],
    ['POST', '/whatsapp-oficial/probar', { phoneNumberId: '555000111222', wabaId: '666000111222', clave: CLAVE_WHATSAPP }],
    ['POST', '/whatsapp-oficial', { phoneNumberId: '555000111222', wabaId: '666000111222', clave: CLAVE_WHATSAPP }],
    ['POST', '/meta/probar', { clave: CLAVE_PAGINA }],
    ['PUT', '/meta', { clave: CLAVE_PAGINA }],
    ['DELETE', '/meta'],
  ];

  it('sin «Conexiones» (Supervisión, Asesoría, Recepción, Auditoría, IA, Etiquetas…): 403 en las siete rutas, sin llegar al caso de uso', async () => {
    assert.ok(SIN_PERMISO.includes('supervisor') && SIN_PERMISO.includes('auditoria'));
    for (const nombre of SIN_PERMISO) {
      for (const [metodo, ruta, cuerpo] of RUTAS) {
        const r = await pedir(metodo, nombre, ruta, cuerpo);
        assert.equal(r.estado, 403, `${nombre} ${metodo} ${ruta}`);
        assert.equal(r.json.codigo, 'prohibido');
      }
    }
    assert.equal(llamadas, 0);
    assert.equal(chatwoot.bot, null, 'nadie tocó la IA');
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM conexiones_meta_pagina`)).rows[0]!.n, 0);
  });

  it('con el permiso: las líneas de WhatsApp de Chatwoot (oficial, QR y otro), con la IA del interruptor y el enlace; sin claves', async () => {
    for (const nombre of CON_PERMISO) {
      const r = await pedir('GET', nombre);
      assert.equal(r.estado, 200, nombre);
      const e = r.json as EstadoConexiones;
      assert.equal(e.whatsapp.chatwoot, 'conectado');
      assert.deepEqual(e.whatsapp.lineas.map((l) => [l.bandejaId, l.tipo, l.numero, l.ia.disponible, l.ia.encendida]), [
        [4, 'oficial', '+57 300 000 0304', true, false],
        [7, 'qr', null, false, null],
        [8, 'otro', '+57 300 000 0008', false, null],
      ]);
      assert.equal(e.whatsapp.lineas[0]!.enlaceChatwoot, 'https://chat.ejemplo.co/app/accounts/1/settings/inboxes/4');
      assert.equal(e.whatsapp.enlaceChatwoot, 'https://chat.ejemplo.co/app/accounts/1/settings/inboxes/list');
      assert.deepEqual(e.whatsapp.agregarOficial, { activo: false, motivo: 'Agregar números oficiales está apagado en el servidor.' });
      assert.deepEqual(e.meta, {
        pagina: null,
        paginas: [],
        bandejas: [],
        chatwoot: 'sin_bandejas',
        origen: null,
        // la aplicación de Meta la pega el negocio en «Conexiones» (sin nada del equipo técnico).
        faltaTecnico: ['Pegar los datos de la aplicación de Meta en «Conexiones»'],
        app: { configurada: false, appIdFinal: null, appNombre: null, secretoTermina: null, guardadaEn: null, guardadaPor: null, chatwoot: 'sin_dato', webhook: null },
        cuentas: [],
      });
      assert.ok(!r.texto.includes('NO-SALE-NUNCA'), 'la clave de Meta que guarda Chatwoot no sale');
    }
  });

  it('la IA por línea: el interruptor que ya existía, medido después y en la auditoría', async () => {
    const encendida = await pedir('PUT', 'admin', '/whatsapp/4/ia', { encendido: true });
    assert.equal(encendida.estado, 200, encendida.texto);
    assert.equal(chatwoot.bot, 1);
    assert.equal((encendida.json as EstadoConexiones).whatsapp.lineas[0]!.ia.encendida, true);
    const apagada = await pedir('PUT', 'plataformaOwner', '/whatsapp/4/ia', { encendido: false });
    assert.equal(apagada.estado, 200);
    assert.equal(chatwoot.bot, null);
    assert.equal((await pedir('PUT', 'admin', '/whatsapp/7/ia', { encendido: true })).estado, 404, 'la QR no tiene interruptor');
    assert.equal((await pedir('PUT', 'admin', '/whatsapp/4/ia', { encendido: 'si' })).estado, 422);
    const acciones = (await pg.query<{ accion: string }>(`SELECT accion FROM auditoria WHERE recurso = 'linea_whatsapp' ORDER BY ocurrido_en, id`)).rows.map((f) => f.accion);
    assert.deepEqual(acciones, ['ia_linea_encendida', 'ia_linea_apagada']);
  });

  it('agregar un número oficial: apagado da 409; encendido, prueba sin crear, conecta y la clave va solo a Chatwoot', async () => {
    const datos = { phoneNumberId: 'https://business.facebook.com/x/?phone_number_id=555000111222', wabaId: '666000111222', clave: CLAVE_WHATSAPP };
    assert.equal((await pedir('POST', 'admin', '/whatsapp-oficial/probar', datos)).estado, 409);
    oficiales.activo = true;
    const mal = await pedir('POST', 'admin', '/whatsapp-oficial/probar', { ...datos, clave: CLAVE_VENCIDA });
    assert.equal(mal.estado, 422);
    assert.deepEqual(mal.json.detalles.map((d: { campo: string }) => d.campo), ['token']);
    assert.equal((await pedir('POST', 'admin', '/whatsapp-oficial/probar', { ...datos, wabaId: 'no sé' })).json.detalles[0].campo, 'wabaId');
    const prueba = await pedir('POST', 'admin', '/whatsapp-oficial/probar', datos);
    assert.equal(prueba.estado, 200, prueba.texto);
    assert.deepEqual(prueba.json, { numero: '+57 301 000 0020', nombreVerificado: 'Negocio [EJEMPLO]', nombrePropuesto: 'WhatsApp +57 301 000 0020' });
    assert.equal(chatwoot.creadas.length, 0, 'probar no crea nada');
    const hecho = await pedir('POST', 'admin', '/whatsapp-oficial', datos);
    assert.equal(hecho.estado, 201, hecho.texto);
    assert.deepEqual(hecho.json.linea, { bandejaId: 20, nombre: 'WhatsApp +57 301 000 0020', numero: '+573010000020' });
    assert.equal(hecho.json.estado.conectado, true);
    assert.ok(!hecho.texto.includes(CLAVE_WHATSAPP), 'la clave no vuelve');
    const enviado = JSON.parse(chatwoot.cuerpos.find((c) => c.includes('"provider":"whatsapp_cloud"'))!);
    assert.deepEqual(enviado.channel, {
      type: 'whatsapp',
      phone_number: '+573010000020',
      provider: 'whatsapp_cloud',
      provider_config: { api_key: CLAVE_WHATSAPP, phone_number_id: '555000111222', business_account_id: '666000111222' },
    });
    const otraVez = await pedir('POST', 'admin', '/whatsapp-oficial/probar', datos);
    assert.equal(otraVez.estado, 422, 'ya está conectado');
    const auditoria = (await pg.query<{ despues: string }>(`SELECT despues::text FROM auditoria WHERE accion = 'numero_oficial_conectado'`)).rows;
    assert.equal(auditoria.length, 1);
    assert.ok(!auditoria[0]!.despues.includes(CLAVE_WHATSAPP));
    oficiales.activo = false;
  });

  it('la página de Facebook: prueba, guarda cifrada, la usa el CRM, nunca vuelve al panel y se quita', async () => {
    const vencida = await pedir('POST', 'admin', '/meta/probar', { clave: CLAVE_VENCIDA });
    assert.equal(vencida.estado, 422);
    assert.deepEqual(vencida.json.detalles.map((d: { campo: string }) => d.campo), ['clave']);
    assert.match((await pedir('PUT', 'admin', '/meta', { clave: CLAVE_USUARIO })).json.mensaje, /no es de una página/);
    assert.equal((await pedir('POST', 'admin', '/meta/probar', {})).estado, 409, 'sin clave ni página guardada');
    const prueba = await pedir('POST', 'admin', '/meta/probar', { clave: ` Bearer ${CLAVE_PAGINA} ` });
    assert.deepEqual(prueba.json, { paginaId: '1000', paginaNombre: 'Negocio [EJEMPLO]', instagramId: '2000', instagramUsuario: 'negocio_ejemplo' });
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM conexiones_meta_pagina`)).rows[0]!.n, 0, 'probar no guarda');

    const guardada = await pedir('PUT', 'plataformaAdmin', '/meta', { clave: CLAVE_PAGINA });
    assert.equal(guardada.estado, 200, guardada.texto);
    assert.equal(guardada.json.origen, 'crm');
    assert.equal(guardada.json.pagina.paginaNombre, 'Negocio [EJEMPLO]');
    assert.equal(guardada.json.pagina.instagramUsuario, 'negocio_ejemplo');
    assert.equal(guardada.json.pagina.claveTermina, CLAVE_PAGINA.slice(-4));
    assert.ok(!guardada.texto.includes(CLAVE_PAGINA));
    const fila = (await pg.query<{ clave_cifrada: string }>(`SELECT clave_cifrada FROM conexiones_meta_pagina`)).rows[0]!;
    assert.ok(fila.clave_cifrada.startsWith('v1.') && !fila.clave_cifrada.includes(CLAVE_PAGINA), 'cifrada');
    // El CRM la usa para los comentarios: manda sobre el `.env`.
    const c = configMeta({ CRM_META_TOKEN_PAGINA: 'del-servidor', CRM_META_PAGINA_ID: '1' }, almacen.actual());
    assert.deepEqual([c.tokenPagina, c.paginaId, c.instagramId], [CLAVE_PAGINA, '1000', '2000']);
    const leida = await pedir('GET', 'admin');
    assert.ok(!leida.texto.includes(CLAVE_PAGINA));
    assert.equal((await pedir('POST', 'admin', '/meta/probar', {})).estado, 200, 'prueba la guardada');
    const auditoria = (await pg.query<{ accion: string; despues: string | null }>(`SELECT accion, despues::text FROM auditoria WHERE recurso = 'conexion_meta'`)).rows;
    assert.deepEqual(auditoria.map((f) => f.accion), ['meta_pagina_conectada']);
    assert.ok(!auditoria[0]!.despues!.includes(CLAVE_PAGINA));

    const quitada = await pedir('DELETE', 'admin', '/meta');
    assert.equal(quitada.estado, 200);
    assert.equal(quitada.json.pagina, null);
    assert.equal(almacen.actual(), null);
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM conexiones_meta_pagina`)).rows[0]!.n, 0);
  });
});
