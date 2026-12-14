import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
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
  decidirRespuesta,
  esperaAlAzar,
  finalDeAppId,
  reglaQueAplica,
  resultadoDeRegla,
  siguienteVariante,
  validarEntradaAppMeta,
  validarEntradaRegla,
  type EstadoConexiones,
  type EstadoMetaConexion,
  type EstadoRedesSociales,
  type NombreRol,
  type RedSocial,
  type ResultadoSimulador,
} from '../../contratos/src/index';
import { CasosConexiones, OPCIONES_CONEXIONES } from '../src/modulos/conexiones/casos-conexiones';
import { ControladorConexiones } from '../src/modulos/conexiones/controlador-conexiones';
import { cuentasDesdeBandejas } from '../src/modulos/conexiones/meta-cuentas';
import { nombreDeContactoRed } from '../src/modulos/crm/bandejas-redes';
import { AlmacenAppMeta, lineasParaChatwoot } from '../src/modulos/redes-sociales/app-meta';
import type { ComentarioRecibido } from '../src/modulos/redes-sociales/aviso-meta';
import { CasosRedes, ENTORNO_REDES, inicioDelDiaBogota } from '../src/modulos/redes-sociales/casos-redes';
import { ControladorRedes } from '../src/modulos/redes-sociales/controladores-redes';
import { AlmacenPaginaMeta } from '../src/modulos/redes-sociales/pagina-meta';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { cifradorTransparente, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Facebook e Instagram de punta a punta desde el CRM. Contra PostgreSQL real (PGlite, con la
 * 150 del migrador), la guardia real y HTTP; Chatwoot y la Graph API de Meta son servidores falsos. Comprueba: 403 por rol
 * en cada ruta nueva sin llegar al caso de uso; la aplicación se prueba en Meta, se guarda cifrada, nunca vuelve y se mide
 * si Chatwoot ya la tiene; las cuentas crean y quitan la bandeja en Chatwoot, y lo que se borra allí desaparece aquí; las
 * reglas responden solo un porcentaje, turnan sus versiones, respetan el tope del día, una por persona, las exclusiones y
 * la espera; el simulador no envía nada. Datos [EJEMPLO].
 */

let pg: PGlite;
let cuenta: string;
const personas: Record<string, { id: string; rol: NombreRol }> = {};
const sellar = (t: string) => createHmac('sha256', 'prueba').update(t).digest('hex');

async function persona(nombre: string, rolesNegocio: string[], plataforma: NombreRol = 'user') {
  const id = await crearUsuario(pg, cuenta, `${nombre} [EJEMPLO]`, rolesNegocio);
  if (plataforma !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, plataforma]);
  personas[nombre] = { id, rol: plataforma };
}

const POR_ROL: Record<string, string[]> = Object.fromEntries(ROLES_NEGOCIO.map((r) => [r.toLowerCase(), [r]]));
const SIN_PERMISO = [...ROLES_NEGOCIO.filter((r) => !MATRIZ_ROLES[r][PERMISO_CONEXIONES]).map((r) => r.toLowerCase()), 'sinRol'];

const APP_ID = '1234567890';
const SECRETO = 'a'.repeat(31) + 'b';
const CLAVE_PAGINA = `EAAPAGINA${'p'.repeat(40)}`;
const CLAVE_SIN_IG = `EAASINIG${'s'.repeat(40)}`;
const CLAVE_USUARIO = `EAAUSUARIO${'u'.repeat(40)}`;
const CLAVE_USUARIO_LARGA = `EAALARGA${'l'.repeat(40)}`;
const CLAVE_PAGINA_LARGA = `EAAPAGLARGA${'g'.repeat(40)}`;

// ── Chatwoot falso ───────────────────────────────────────────────────────────
const cw = {
  bandejas: [] as Record<string, unknown>[],
  registros: [] as Record<string, unknown>[],
  borradas: [] as number[],
  appId: '',
  siguiente: 30,
};

function responder(res: ServerResponse, estado: number, cuerpo: unknown, tipo = 'application/json') {
  res.writeHead(estado, { 'Content-Type': tipo });
  res.end(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo));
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
  if (url.pathname === '/app/login') return responder(res, 200, `<script>window.chatwootConfig = { fbAppId: '${cw.appId}', instagramAppId: '' }</script>`, 'text/html');
  const ruta = url.pathname.replace('/api/v1/accounts/1', '');
  if (req.method === 'GET' && ruta === '/inboxes') return responder(res, 200, { payload: cw.bandejas });
  if (req.method === 'POST' && ruta === '/callbacks/register_facebook_page') {
    const c = JSON.parse(cuerpo) as Record<string, unknown>;
    cw.registros.push(c);
    const nueva = { id: cw.siguiente++, name: c.inbox_name, channel_type: 'Channel::FacebookPage', page_id: c.page_id, reauthorization_required: false };
    cw.bandejas.push(nueva);
    return responder(res, 200, { id: nueva.id, name: nueva.name, channel_type: nueva.channel_type, page_id: nueva.page_id });
  }
  const borrar = /^\/inboxes\/(\d+)$/.exec(ruta);
  if (req.method === 'DELETE' && borrar) {
    cw.borradas.push(Number(borrar[1]));
    cw.bandejas = cw.bandejas.filter((b) => b.id !== Number(borrar[1]));
    return responder(res, 200, { message: 'ok' });
  }
  return responder(res, 404, { error: 'no' });
});

// ── Graph API falsa ──────────────────────────────────────────────────────────
const graph = { suscripciones: [] as string[] };
const servidorGraph: Server = createServer(async (req, res) => {
  const cuerpo = await leerCuerpo(req);
  const url = new URL(req.url ?? '/', 'http://x');
  const clave = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (url.pathname === '/oauth/access_token') {
    const p = url.searchParams;
    if (p.get('client_id') !== APP_ID) return responder(res, 400, { error: { code: 101, message: 'Error validating application. Invalid application ID.' } });
    if (p.get('client_secret') !== SECRETO) return responder(res, 400, { error: { code: 1, message: 'Error validating client secret.' } });
    if (p.get('grant_type') === 'fb_exchange_token') {
      return p.get('fb_exchange_token') === CLAVE_USUARIO ? responder(res, 200, { access_token: CLAVE_USUARIO_LARGA, token_type: 'bearer', expires_in: 5183944 }) : responder(res, 400, { error: { code: 190 } });
    }
    return responder(res, 200, { access_token: `${APP_ID}|token-de-app`, token_type: 'bearer' });
  }
  if (url.pathname === '/me/accounts') {
    if (clave !== CLAVE_USUARIO_LARGA) return responder(res, 400, { error: { code: 190 } });
    return responder(res, 200, { data: [{ id: '1002', name: 'Sede norte [EJEMPLO]', access_token: CLAVE_PAGINA_LARGA }] });
  }
  if (url.pathname === `/${APP_ID}`) return responder(res, 200, { id: APP_ID, name: 'App del negocio [EJEMPLO]' });
  if (url.pathname === '/me') {
    if (clave === CLAVE_PAGINA) return responder(res, 200, { id: '1000', name: 'Negocio [EJEMPLO]', instagram_business_account: { id: '2000', username: 'negocio_ejemplo' } });
    if (clave === CLAVE_SIN_IG) return responder(res, 200, { id: '1001', name: 'Sede [EJEMPLO]' });
    if (clave === CLAVE_PAGINA_LARGA) return responder(res, 200, { id: '1002', name: 'Sede norte [EJEMPLO]' });
    if (clave === CLAVE_USUARIO) return responder(res, 400, { error: { code: 100, message: 'nonexisting field instagram_business_account' } });
    return responder(res, 400, { error: { code: 190 } });
  }
  if (/^\/\d+\/subscribed_apps$/.test(url.pathname)) {
    graph.suscripciones.push(new URLSearchParams(cuerpo).get('subscribed_fields') ?? '');
    return responder(res, 200, { success: true });
  }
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
});

after(async () => {
  await pg.close();
  servidorChatwoot.close();
  servidorGraph.close();
});

const reglaBase = {
  nombre: 'Precio [EJEMPLO]',
  redes: ['instagram'],
  palabras: ['precio'],
  respuestasPublicas: ['A1', 'A2', 'A3'],
};

describe('sin base', () => {
  it('la regla nace apagada y con los valores seguros; sin palabras solo con publicaciones; versiones sin repetir', () => {
    const v = validarEntradaRegla(reglaBase).valor!;
    assert.deepEqual(
      [v.activa, v.porcentaje, v.topeDiario, v.esperaMinima, v.esperaMaxima, v.unaPorPersona, v.cuentas, v.publicaciones, v.exclusiones],
      [false, 30, 20, 60, 300, true, [], [], []],
    );
    const campos = (c: unknown) => validarEntradaRegla(c).detalles.map((d) => d.campo);
    assert.deepEqual(campos({ ...reglaBase, palabras: [] }), ['palabras']);
    assert.ok(validarEntradaRegla({ ...reglaBase, palabras: [], publicaciones: ['1000_9'] }).valor, 'sin palabras, con publicación');
    assert.deepEqual(validarEntradaRegla({ ...reglaBase, respuestasPublicas: ['Hola', ' Hola ', 'Otra'] }).valor!.respuestasPublicas, ['Hola', 'Otra']);
    assert.deepEqual(campos({ ...reglaBase, respuestasPublicas: ['1', '2', '3', '4', '5', '6'] }), ['respuestasPublicas']);
    assert.deepEqual(campos({ ...reglaBase, respuestasPublicas: [], mensajesPrivados: [] }), ['respuestasPublicas']);
    assert.deepEqual(campos({ ...reglaBase, porcentaje: 0 }), ['porcentaje']);
    assert.deepEqual(campos({ ...reglaBase, esperaMinima: 300, esperaMaxima: 60 }), ['esperaMaxima']);
    assert.deepEqual(campos({ ...reglaBase, cuentas: ['abc'] }), ['cuentas']);
  });

  it('qué regla aplica: red, cuenta, publicación, exclusiones y palabra completa', () => {
    const r = { ...validarEntradaRegla({ ...reglaBase, activa: true, cuentas: ['2000'], exclusiones: ['estafa'] }).valor!, id: 'a' };
    assert.equal(resultadoDeRegla('¿PRECIO?', 'instagram', r, { cuenta: '2000' }).resultado, 'aplica');
    assert.equal(resultadoDeRegla('precio', 'facebook', r).resultado, 'otra_red');
    assert.equal(resultadoDeRegla('precio', 'instagram', r, { cuenta: '2001' }).resultado, 'otra_cuenta');
    assert.equal(resultadoDeRegla('precio, es una estafa', 'instagram', r, { cuenta: '2000' }).resultado, 'excluida');
    assert.equal(resultadoDeRegla('preciosa', 'instagram', r, { cuenta: '2000' }).resultado, 'sin_palabra');
    const solo = { ...validarEntradaRegla({ ...reglaBase, activa: true, palabras: [], publicaciones: ['55'] }).valor!, id: 'b' };
    assert.equal(reglaQueAplica('qué linda', 'instagram', [solo], { publicacion: '55' })?.palabra, null, 'cualquier comentario de esa publicación');
    assert.equal(reglaQueAplica('qué linda', 'instagram', [solo], { publicacion: '56' }), null);
    assert.equal(resultadoDeRegla('precio', 'instagram', { ...r, activa: false }, { cuenta: '2000' }).resultado, 'apagada');
  });

  it('el porcentaje, el tope, una por persona, las versiones en turno y la espera', () => {
    const r = { porcentaje: 30, topeDiario: 2, unaPorPersona: true };
    assert.deepEqual(decidirRespuesta(r, { azar: 0.29, respondidasHoy: 0, yaSeLeRespondioHoy: false }), { responder: true, motivo: null });
    assert.deepEqual(decidirRespuesta(r, { azar: 0.3, respondidasHoy: 0, yaSeLeRespondioHoy: false }), { responder: false, motivo: 'porcentaje' });
    assert.equal(decidirRespuesta(r, { azar: 0, respondidasHoy: 2, yaSeLeRespondioHoy: false }).motivo, 'tope');
    assert.equal(decidirRespuesta(r, { azar: 0, respondidasHoy: 0, yaSeLeRespondioHoy: true }).motivo, 'repetido');
    assert.equal(decidirRespuesta({ ...r, unaPorPersona: false }, { azar: 0, respondidasHoy: 0, yaSeLeRespondioHoy: true }).responder, true);
    assert.equal(siguienteVariante(0, null), null);
    let ultima: number | null = null;
    const salidas: number[] = [];
    for (let i = 0; i < 7; i += 1) salidas.push((ultima = siguienteVariante(3, ultima))!);
    assert.deepEqual(salidas, [0, 1, 2, 0, 1, 2, 0]);
    assert.ok(salidas.every((x, i) => i === 0 || x !== salidas[i - 1]), 'nunca la misma dos veces seguidas');
    assert.deepEqual([esperaAlAzar(60, 300, 0), esperaAlAzar(60, 300, 1), esperaAlAzar(60, 300, 0.5)], [60, 300, 180]);
    // 22:00 en la zona del negocio (03:00 UTC): el día empezó el 23 a las 00:00 del negocio (05:00 UTC).
    assert.equal(inicioDelDiaBogota(Date.parse('2026-11-24T03:00:00Z')).toISOString(), '2026-11-23T05:00:00.000Z');
  });

  it('la aplicación: el App ID y la clave secreta de Meta; lo que se pasa a Chatwoot', () => {
    assert.deepEqual(validarEntradaAppMeta({ appId: ' 1234 567890 ', appSecret: SECRETO.toUpperCase() }).valor, { appId: APP_ID, appSecret: SECRETO });
    assert.deepEqual(validarEntradaAppMeta({ appId: 'abc', appSecret: 'corta' }).detalles.map((d) => d.campo), ['appId', 'appSecret']);
    assert.equal(finalDeAppId(APP_ID), '7890');
    assert.equal(lineasParaChatwoot(null), 'SIN_APP=1\n');
    const t = lineasParaChatwoot({ appId: APP_ID, secreto: SECRETO, verificacion: { crm: 'c'.repeat(32), fb: 'f'.repeat(32), ig: 'i'.repeat(32) }, version: 3 });
    assert.match(t, /^VERSION_CRM=3:1234567890\nFB_APP_ID=1234567890\nFB_APP_SECRET=a{31}b\nFB_VERIFY_TOKEN=f{32}\nIG_VERIFY_TOKEN=i{32}\nFACEBOOK_API_VERSION=v24\.0\n$/);
  });

  it('las cuentas salen de las bandejas de Chatwoot; la que se borró allí queda «huérfana»', () => {
    const paginas = [
      { paginaId: '1000', paginaNombre: 'Negocio', instagramId: '2000', instagramUsuario: 'negocio', claveTermina: 'pppp', bandejaId: 30, canal: 'facebook' as const },
      { paginaId: '1001', paginaNombre: 'Sede', instagramId: null, instagramUsuario: null, claveTermina: 'ssss', bandejaId: 99, canal: 'facebook' as const },
      { paginaId: '1002', paginaNombre: 'Vieja', instagramId: null, instagramUsuario: null, claveTermina: 'vvvv', bandejaId: null, canal: null },
    ];
    const bandejas = [
      { id: 31, name: 'Instagram · @otra', channel_type: 'Channel::Instagram', instagram_id: '3000' },
      { id: 30, name: 'Facebook · Negocio', channel_type: 'Channel::FacebookPage', page_id: '1000', reauthorization_required: true },
      { id: 4, name: 'WhatsApp', channel_type: 'Channel::Whatsapp' },
    ];
    const { cuentas, huerfanas } = cuentasDesdeBandejas(bandejas, paginas, () => ({ ia: { disponible: false, encendida: null }, enlaceChatwoot: null }));
    assert.deepEqual(
      cuentas.map((c) => [c.id, c.canal, c.origen, c.estado, c.claveTermina]),
      [
        ['30', 'facebook', 'crm', 'revisar', 'pppp'],
        ['31', 'instagram', 'chatwoot', 'conectada', null],
        ['pagina-1002', 'facebook', 'crm', 'solo_comentarios', 'vvvv'],
      ],
    );
    assert.deepEqual(huerfanas.map((p) => p.paginaId), ['1001']);
  });

  it('el nombre de quien escribe por Instagram o Facebook: el real o «@usuario»', () => {
    assert.deepEqual(nombreDeContactoRed({ name: 'John Doe', additional_attributes: { social_instagram_user_name: 'maria.ej' } }), { nombre: '@maria.ej', renombrar: true });
    assert.deepEqual(nombreDeContactoRed({ name: '', additional_attributes: { social_profiles: { instagram: '@ana_ej' } } }), { nombre: '@ana_ej', renombrar: true });
    assert.deepEqual(nombreDeContactoRed({ name: 'Ana Pérez [EJEMPLO]', additional_attributes: { social_instagram_user_name: 'ana' } }), { nombre: 'Ana Pérez [EJEMPLO]', renombrar: false });
    assert.deepEqual(nombreDeContactoRed({ name: '' }), { nombre: null, renombrar: false });
  });
});

describe('por HTTP con la guardia real', () => {
  let app: INestApplication;
  let base = '';
  let llamadas = 0;
  let redes: CasosRedes;
  let almacenApp: AlmacenAppMeta;
  let almacenPagina: AlmacenPaginaMeta;
  const entorno: NodeJS.ProcessEnv = { CRM_PANEL_URL: 'https://crm.ejemplo.co' };
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const enviados: { tipo: 'publico' | 'privado'; red: RedSocial; comentario: string; texto: string; cuenta: string | null | undefined }[] = [];
  let azares: number[] = [];
  let ahora = Date.parse('2026-11-24T15:00:00Z');

  before(async () => {
    const db = comoBaseDatos(pg);
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, db as never);
    const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
    const cuentaCw = { baseUrl: urlDe(servidorChatwoot), accountId: '1', token: 'token-crm' };
    almacenApp = new AlmacenAppMeta(db as never, cifrador);
    almacenPagina = new AlmacenPaginaMeta(db as never, cifrador);
    const conexiones = new CasosConexiones(
      { graphUrl: urlDe(servidorGraph), chatwootPublico: 'https://chat.ejemplo.co', entorno, cacheMs: 0 },
      { cuenta: cuentaCw, lineas: [] },
      new Auditor(db as never),
      almacenPagina,
      null,
      db as never,
      null,
      null,
      almacenApp,
    );
    const doble = {
      responderPublico: async (red: RedSocial, comentario: string, texto: string, c?: string | null) => void enviados.push({ tipo: 'publico', red, comentario, texto, cuenta: c }),
      responderPrivado: async (red: RedSocial, comentario: string, texto: string, c?: string | null) => void enviados.push({ tipo: 'privado', red, comentario, texto, cuenta: c }),
    };
    redes = new CasosRedes(db as never, new Auditor(db as never), { hash: sellar }, cifradorTransparente, doble, null, null, entorno, almacenPagina, almacenApp);
    redes.azar = () => azares.shift() ?? 0;
    redes.reloj = () => ahora;
    const contar = <T extends object>(o: T): T =>
      new Proxy(o, {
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
      controllers: [ControladorConexiones, ControladorRedes],
      providers: [
        { provide: CasosConexiones, useValue: contar(conexiones) },
        { provide: CasosRedes, useValue: contar(redes) },
        { provide: OPCIONES_CONEXIONES, useValue: {} },
        { provide: ENTORNO_REDES, useValue: entorno },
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
    enviados.length = 0;
  });

  async function pedir(metodo: string, nombre: string, ruta: string, cuerpo?: unknown): Promise<{ estado: number; json: any; texto: string }> {
    const p = personas[nombre];
    assert.ok(p, nombre);
    const r = await fetch(`${base}/api${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuenta },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    return { estado: r.status, json: texto ? JSON.parse(texto) : null, texto };
  }

  const comentario = (id: string, texto: string, autor: string, cuentaRed = '2000'): ComentarioRecibido => ({
    red: 'instagram',
    comentarioId: id,
    autorId: autor,
    propio: false,
    texto,
    respuesta: false,
    cuentaRed,
    publicacionId: '77',
  });

  it('sin el permiso «Conexiones» (Supervisión, Auditoría, IA…): 403 en cada ruta nueva, sin llegar al caso de uso', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const rutas: [string, string, unknown?][] = [
      ['PUT', '/conexiones/meta/app', { appId: APP_ID, appSecret: SECRETO }],
      ['POST', '/conexiones/meta/app/probar', {}],
      ['DELETE', '/conexiones/meta/app'],
      ['POST', '/conexiones/meta/cuentas', { canal: 'facebook', tokenPagina: CLAVE_PAGINA }],
      ['DELETE', '/conexiones/meta/cuentas/30'],
      ['POST', '/redes-sociales/simular', { red: 'instagram', texto: 'precio' }],
      ['GET', '/redes-sociales/publicaciones?cuenta=1000'],
      ['PUT', `/redes-sociales/reglas/${id}/activa`, { activa: true }],
      ['POST', `/redes-sociales/reglas/${id}/duplicar`, {}],
    ];
    for (const nombre of SIN_PERMISO) {
      for (const [metodo, ruta, cuerpo] of rutas) {
        const r = await pedir(metodo, nombre, ruta, cuerpo);
        assert.equal(r.estado, 403, `${nombre} ${metodo} ${ruta}`);
      }
    }
    assert.equal(llamadas, 0);
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM conexiones_meta_app`)).rows[0]!.n, 0);
  });

  it('la aplicación: sin ella no se conecta ninguna cuenta; se prueba en Meta, se guarda cifrada, nunca vuelve y se mide en Chatwoot', async () => {
    assert.equal((await pedir('POST', 'admin', '/conexiones/meta/cuentas', { canal: 'facebook', tokenPagina: CLAVE_PAGINA })).estado, 409, 'sin aplicación');
    const mala = await pedir('PUT', 'admin', '/conexiones/meta/app', { appId: APP_ID, appSecret: 'c'.repeat(32) });
    assert.equal(mala.estado, 422);
    assert.deepEqual(mala.json.detalles.map((d: { campo: string }) => d.campo), ['appSecret']);
    const otra = await pedir('PUT', 'admin', '/conexiones/meta/app', { appId: '999999', appSecret: SECRETO });
    assert.deepEqual(otra.json.detalles.map((d: { campo: string }) => d.campo), ['appId']);

    const r = await pedir('PUT', 'admin', '/conexiones/meta/app', { appId: APP_ID, appSecret: SECRETO });
    assert.equal(r.estado, 200, r.texto);
    const meta = r.json as EstadoMetaConexion;
    assert.deepEqual([meta.app.configurada, meta.app.appIdFinal, meta.app.appNombre, meta.app.secretoTermina, meta.app.chatwoot], [true, '7890', 'App del negocio [EJEMPLO]', 'aaab', 'pendiente']);
    assert.equal(meta.app.webhook?.url, 'https://crm.ejemplo.co/api/webhooks/meta');
    assert.match(meta.app.webhook!.tokenVerificacion, /^[A-Za-z0-9_-]{32}$/);
    assert.deepEqual(meta.faltaTecnico, []);
    assert.ok(!r.texto.includes(SECRETO), 'la clave secreta no vuelve');
    const fila = JSON.stringify((await pg.query(`SELECT * FROM conexiones_meta_app`)).rows);
    assert.ok(!fila.includes(SECRETO), 'cifrada en la base');
    assert.ok(!JSON.stringify((await pg.query(`SELECT antes, despues FROM auditoria WHERE accion = 'meta_app_guardada'`)).rows).includes(SECRETO));
    // Lo que se lleva la tarea del servidor a Chatwoot, y el receptor de Meta: la misma aplicación.
    assert.match(lineasParaChatwoot(await almacenApp.leerDeLaBase()), new RegExp(`FB_APP_SECRET=${SECRETO}`));
    assert.equal(almacenApp.actual()?.verificacion.crm, meta.app.webhook!.tokenVerificacion);
    // Cuando Chatwoot ya la tiene, se ve «aplicada». Cambiar solo la clave conserva el texto de verificación y sube la versión.
    cw.appId = APP_ID;
    const leida = (await pedir('GET', 'admin', '/conexiones')).json as EstadoConexiones;
    assert.equal(leida.meta.app.chatwoot, 'aplicada');
    await pedir('PUT', 'admin', '/conexiones/meta/app', { appId: APP_ID, appSecret: SECRETO });
    assert.equal(almacenApp.actual()?.verificacion.crm, meta.app.webhook!.tokenVerificacion);
    assert.equal(almacenApp.actual()?.version, 2);
    assert.equal((await pedir('POST', 'admin', '/conexiones/meta/app/probar', {})).json.appIdFinal, '7890', 'prueba la guardada');
  });

  it('las cuentas: crea la bandeja en Chatwoot, la suscribe a mensajes y comentarios, la quita en los dos lados; lo borrado en Chatwoot desaparece', async () => {
    const sinIg = await pedir('POST', 'admin', '/conexiones/meta/cuentas', { canal: 'instagram', tokenPagina: CLAVE_SIN_IG });
    assert.equal(sinIg.estado, 422);
    assert.deepEqual(sinIg.json.detalles.map((d: { campo: string }) => d.campo), ['tokenPagina']);

    const r = await pedir('POST', 'admin', '/conexiones/meta/cuentas', { canal: 'facebook', tokenPagina: CLAVE_PAGINA });
    assert.equal(r.estado, 201, r.texto);
    assert.deepEqual(cw.registros.at(-1), { page_id: '1000', page_access_token: CLAVE_PAGINA, user_access_token: CLAVE_PAGINA, inbox_name: 'Facebook · Negocio [EJEMPLO]' });
    assert.match(graph.suscripciones.at(-1)!, /messages.*feed/);
    const meta = r.json as EstadoMetaConexion;
    assert.deepEqual(meta.cuentas.map((c) => [c.id, c.canal, c.origen, c.estado, c.paginaId, c.claveTermina]), [['30', 'facebook', 'crm', 'conectada', '1000', 'pppp']]);
    assert.ok(!r.texto.includes(CLAVE_PAGINA), 'la clave de la página no vuelve');
    // Lo mismo otra vez no crea otra bandeja.
    await pedir('POST', 'admin', '/conexiones/meta/cuentas', { canal: 'facebook', tokenPagina: CLAVE_PAGINA });
    assert.equal(cw.registros.length, 1);

    // Una bandeja de Instagram conectada en Chatwoot aparece aquí.
    cw.bandejas.push({ id: 40, name: 'Instagram · @otra [EJEMPLO]', channel_type: 'Channel::Instagram', instagram_id: '3000' });
    let e = (await pedir('GET', 'admin', '/conexiones')).json as EstadoConexiones;
    assert.deepEqual(e.meta.cuentas.map((c) => [c.id, c.canal, c.origen]), [['30', 'facebook', 'crm'], ['40', 'instagram', 'chatwoot']]);

    // Quitar desde aquí: se borra en Chatwoot y en el CRM.
    const quitada = await pedir('DELETE', 'admin', '/conexiones/meta/cuentas/30');
    assert.equal(quitada.estado, 200, quitada.texto);
    assert.deepEqual(cw.borradas, [30]);
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM conexiones_meta_pagina WHERE pagina_id = '1000'`)).rows[0]!.n, 0);
    assert.equal((await pedir('DELETE', 'admin', '/conexiones/meta/cuentas/30')).estado, 404);

    // Conectada desde aquí y borrada en Chatwoot: también desaparece del CRM.
    await pedir('POST', 'admin', '/conexiones/meta/cuentas', { canal: 'instagram', tokenPagina: CLAVE_PAGINA });
    assert.equal(cw.registros.at(-1)!.inbox_name, 'Instagram · @negocio_ejemplo');
    const nueva = cw.bandejas.at(-1)!.id as number;
    cw.bandejas = cw.bandejas.filter((b) => b.id !== nueva);
    e = (await pedir('GET', 'admin', '/conexiones')).json as EstadoConexiones;
    assert.deepEqual(e.meta.cuentas.map((c) => c.id), ['40']);
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM conexiones_meta_pagina`)).rows[0]!.n, 0);
    const auditoria = (await pg.query<{ despues: { desde?: string } }>(`SELECT despues FROM auditoria WHERE accion = 'meta_cuenta_quitada' ORDER BY ocurrido_en`)).rows.map((f) => f.despues?.desde);
    assert.deepEqual(auditoria.slice(0, 2), ['conexiones', 'chatwoot']);
    // Con la clave del USUARIO (la del explorador de Meta): el CRM la cambia por la de su página, que no vence, y la guarda.
    const deUsuario = await pedir('POST', 'admin', '/conexiones/meta/cuentas', { canal: 'facebook', tokenPagina: CLAVE_USUARIO });
    assert.equal(deUsuario.estado, 201, deUsuario.texto);
    assert.deepEqual(cw.registros.at(-1), { page_id: '1002', page_access_token: CLAVE_PAGINA_LARGA, user_access_token: CLAVE_PAGINA_LARGA, inbox_name: 'Facebook · Sede norte [EJEMPLO]' });
    assert.equal((deUsuario.json as EstadoMetaConexion).cuentas.find((c) => c.paginaId === '1002')?.claveTermina, 'gggg');
    await pedir('DELETE', 'admin', `/conexiones/meta/cuentas/${cw.bandejas.at(-1)!.id}`);
    // Para lo que sigue: la página conectada de nuevo (con su Instagram 2000).
    await pedir('POST', 'admin', '/conexiones/meta/cuentas', { canal: 'facebook', tokenPagina: CLAVE_PAGINA });
  });

  it('las reglas: porcentaje, versiones en turno, una por persona, tope, exclusiones y espera; con la clave de la página dueña', async () => {
    Object.assign(entorno, { CRM_REDES_COMENTARIOS: 'encendido' });
    assert.equal((await pedir('PUT', 'admin', '/redes-sociales/interruptores', { red: 'instagram', que: 'comentarios', encendido: true })).estado, 200);
    const creada = await pedir('POST', 'admin', '/redes-sociales/reglas', { ...reglaBase, porcentaje: 50, topeDiario: 3, esperaMinima: 0, esperaMaxima: 0, exclusiones: ['estafa'] });
    assert.equal(creada.estado, 201, creada.texto);
    const regla = (creada.json as EstadoRedesSociales).reglas[0]!;
    assert.equal(regla.activa, false, 'nace apagada');
    // Apagada: ningún comentario se responde.
    azares = [0];
    assert.deepEqual(await redes.procesarComentarios([comentario('1', 'precio?', '501')]), ['sin_regla']);
    assert.equal((await pedir('PUT', 'admin', `/redes-sociales/reglas/${regla.id}/activa`, { activa: true })).json.reglas[0].activa, true);

    // Persona 502 (azar 0,1 < 50 %): sale A1. Otra vez la 502: «ya se le respondió hoy». 503 con azar 0,9: no le toca.
    azares = [0.1, 0];
    assert.deepEqual(await redes.procesarComentarios([comentario('2', 'PRECIO', '502')]), ['programado']);
    azares = [0];
    assert.deepEqual(await redes.procesarComentarios([comentario('3', 'precio', '502')]), ['omitido']);
    azares = [0.9];
    assert.deepEqual(await redes.procesarComentarios([comentario('4', 'precio', '503')]), ['omitido']);
    azares = [0, 0, 0, 0];
    assert.deepEqual(await redes.procesarComentarios([comentario('5', 'precio', '504'), comentario('6', 'precio', '505')]), ['programado', 'programado']);
    // Tope de 3 en el día: la cuarta no sale. Con una palabra excluida, no aplica.
    azares = [0];
    assert.deepEqual(await redes.procesarComentarios([comentario('7', 'precio', '506'), comentario('8', 'precio, estafa', '507')]), ['omitido', 'sin_regla']);
    assert.deepEqual(
      enviados.map((x) => [x.tipo, x.comentario, x.texto, x.cuenta]),
      [
        ['publico', '2', 'A1', '2000'],
        ['publico', '5', 'A2', '2000'],
        ['publico', '6', 'A3', '2000'],
      ],
    );
    const motivos = (await pg.query<{ comentario_id: string; accion: string; motivo: string | null; autor_cifrado: string | null }>(`SELECT comentario_id, accion, motivo, autor_cifrado FROM redes_comentarios ORDER BY comentario_id`)).rows;
    assert.deepEqual(motivos.map((f) => [f.comentario_id, f.accion, f.motivo]), [
      ['1', 'sin_regla', null],
      ['2', 'respondido', null],
      ['3', 'omitido', 'repetido'],
      ['4', 'omitido', 'porcentaje'],
      ['5', 'respondido', null],
      ['6', 'respondido', null],
      ['7', 'omitido', 'tope'],
      ['8', 'sin_regla', null],
    ]);
    assert.ok(motivos.every((f) => f.autor_cifrado === null), 'quien comentó no queda guardado al cerrar la fila');
    const lead = (await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM leads WHERE telefono_hash = $1`, [sellar('instagram:502')])).rows[0]!.n;
    assert.equal(lead, 1, 'el lead de quien recibió respuesta');
  });

  it('la espera: la respuesta sale cuando toca y la siguiente de la misma regla, después; apagada antes de salir, no sale', async () => {
    const e = await pedir('POST', 'admin', '/redes-sociales/reglas', { nombre: 'Info [EJEMPLO]', redes: ['instagram'], palabras: ['info'], respuestasPublicas: ['B1'], mensajesPrivados: ['Hola'], porcentaje: 100, esperaMinima: 60, esperaMaxima: 60, activa: true, orden: 5 });
    const regla = (e.json as EstadoRedesSociales).reglas.find((r) => r.nombre === 'Info [EJEMPLO]')!;
    azares = [0, 0, 0, 0];
    assert.deepEqual(await redes.procesarComentarios([comentario('20', 'info', '601'), comentario('21', 'info', '602')]), ['programado', 'programado']);
    const horas = (await pg.query<{ programado_para: Date }>(`SELECT programado_para FROM redes_comentarios WHERE comentario_id IN ('20','21') ORDER BY comentario_id`)).rows.map((f) => new Date(f.programado_para).getTime() - ahora);
    assert.deepEqual(horas, [60_000, 120_000], 'la segunda, un minuto después de la primera');
    assert.equal(await redes.procesarProgramados(), 0, 'todavía no toca');
    ahora += 61_000;
    assert.equal(await redes.procesarProgramados(), 1);
    assert.deepEqual(enviados.map((x) => [x.tipo, x.comentario, x.texto]), [['publico', '20', 'B1'], ['privado', '20', 'Hola']]);
    await pedir('PUT', 'admin', `/redes-sociales/reglas/${regla.id}/activa`, { activa: false });
    ahora += 60_000;
    assert.equal(await redes.procesarProgramados(), 0);
    assert.equal((await pg.query<{ accion: string }>(`SELECT accion FROM redes_comentarios WHERE comentario_id = '21'`)).rows[0]!.accion, 'apagado');
  });

  it('el simulador: qué regla aplica, la probabilidad, la versión que saldría y qué hace la IA, sin enviar ni guardar nada', async () => {
    const antes = (await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM redes_comentarios`)).rows[0]!.n;
    const r = await pedir('POST', 'admin', '/redes-sociales/simular', { red: 'instagram', cuenta: '2000', publicacion: null, texto: '¿Precio de la asesoría?' });
    assert.equal(r.estado, 200, r.texto);
    const s = r.json as ResultadoSimulador;
    assert.equal(s.regla?.nombre, 'Precio [EJEMPLO]');
    assert.equal(s.responderia, 'no', 'ya llegó al tope de hoy');
    assert.match(s.motivo, /tope/);
    ahora += 24 * 3_600_000; // otro día
    const manana = (await pedir('POST', 'admin', '/redes-sociales/simular', { red: 'instagram', cuenta: '2000', publicacion: null, texto: 'precio' })).json as ResultadoSimulador;
    assert.deepEqual([manana.responderia, manana.probabilidad, manana.respuestaPublica, manana.respondidasHoy], ['a_veces', 50, 'A1', 0], 'después de A3 vuelve A1');
    assert.match(manana.ia.texto, /La IA no contesta comentarios/);
    const excluida = (await pedir('POST', 'admin', '/redes-sociales/simular', { red: 'instagram', cuenta: null, publicacion: null, texto: 'precio estafa' })).json as ResultadoSimulador;
    assert.equal(excluida.responderia, 'no');
    assert.equal(excluida.reglas.find((x) => x.nombre === 'Precio [EJEMPLO]')?.resultado, 'excluida');
    assert.equal((await pedir('POST', 'admin', '/redes-sociales/simular', { red: 'instagram', texto: '' })).estado, 422);
    assert.equal(enviados.length, 0);
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM redes_comentarios`)).rows[0]!.n, antes);
  });

  it('duplicar deja una copia apagada al final; las cuentas para las reglas salen de las páginas conectadas', async () => {
    const e = (await pedir('GET', 'admin', '/redes-sociales')).json as EstadoRedesSociales;
    const original = e.reglas.find((r) => r.nombre === 'Precio [EJEMPLO]')!;
    const d = (await pedir('POST', 'admin', `/redes-sociales/reglas/${original.id}/duplicar`, {})).json as EstadoRedesSociales;
    const copia = d.reglas.find((r) => r.nombre === 'Precio [EJEMPLO] (copia)')!;
    assert.deepEqual([copia.activa, copia.respuestasPublicas, copia.porcentaje], [false, ['A1', 'A2', 'A3'], 50]);
    assert.ok(copia.orden > Math.max(...e.reglas.map((r) => r.orden)));
    assert.deepEqual(d.cuentas.map((c) => [c.id, c.red, c.nombre]), [['1000', 'facebook', 'Negocio [EJEMPLO]'], ['2000', 'instagram', '@negocio_ejemplo']]);
    assert.equal((await pedir('GET', 'admin', '/redes-sociales/publicaciones?cuenta=9')).estado, 404);
  });
});
