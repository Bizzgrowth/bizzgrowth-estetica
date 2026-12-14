import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { MAX_DESTINATARIOS_AVISOS, PERMISO_CONEXIONES, correoAvisoDesde, leerDestinatariosAvisos } from '../../contratos/src/index';
import { CasosAvisosPlataforma } from '../src/modulos/conectores-servicios/avisos-plataforma';
import { AvisosMarketing, MAX_INTENTOS_AVISO_MARKETING } from '../src/modulos/conectores-servicios/avisos-marketing';
import { CasosCopiaExterna } from '../src/modulos/conectores-servicios/copia-externa';
import {
  ControladorAvisosMarketing,
  ControladorAvisosPlataforma,
  ControladorInternoRespaldo,
  GuardiaRespaldo,
  VARIABLE_TOKEN_RESPALDO,
} from '../src/modulos/conectores-servicios/controlador-conectores';
import { CONTROLADORES_CONECTORES, PROVEEDORES_CONECTORES } from '../src/modulos/conectores-servicios';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO, PUBLICO, SIN_CUENTA } from '../src/nucleo/decoradores';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Avisos de la plataforma (migración 162): los correos que reciben los avisos del monitoreo del servidor.
 * PostgreSQL real (PGlite) con las migraciones del migrador y, para las rutas, Nest por HTTP en 127.0.0.1. Lo que se fija:
 * - la validación compartida: forma de correo, minúsculas, sin repetidos, como mucho 10; la lista vacía vale;
 * - guardar reemplaza la lista, dice quién y cuándo, y la auditoría no guarda los correos (cuántos y los dominios);
 * - `GET|PUT /api/conexiones/avisos-plataforma`: solo con `conexiones:administrar` (ADMIN), también al leer;
 * - `GET /api/interno/respaldo/avisos-destinatarios`: sin token o con otro, 404; con el token, exactamente
 *   `{ destinatarios, actualizadoEn }` (el contrato del script del servidor).
 * Correos de `@ejemplo.test`; ninguna llamada sale de la máquina.
 */

const TOKEN = 't'.repeat(48);
const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

let pg: PGlite;
let app: INestApplication;
let base: string;
let cuentaId: string;
let admin: string;
let asesora: string;
let auditora: string;

const casos = () => new CasosAvisosPlataforma(comoBaseDatos(pg) as never, new Auditor(baseConTransaccion(pg) as never));
const ctx = () => contextoDe(cuentaId, admin, 'user', 'Administración [EJEMPLO]');
const marketing = () => new AvisosMarketing(comoBaseDatos(pg) as never, new Auditor(baseConTransaccion(pg) as never));

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  admin = await crearUsuario(pg, cuentaId, 'Administración [EJEMPLO]', ['ADMIN']);
  asesora = await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]', ['ASESOR']);
  auditora = await crearUsuario(pg, cuentaId, 'Auditoría [EJEMPLO]', ['AUDITORIA']);

  const db = baseConTransaccion(pg);
  const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
  @Module({
    controllers: [ControladorAvisosPlataforma, ControladorAvisosMarketing, ControladorInternoRespaldo],
    providers: [
      { provide: CasosAvisosPlataforma, useValue: new CasosAvisosPlataforma(comoBaseDatos(pg) as never, new Auditor(db as never)) },
      { provide: AvisosMarketing, useValue: marketing() },
      // La ruta interna de la copia externa no se prueba aquí: basta con que el controlador tenga su dependencia.
      { provide: CasosCopiaExterna, useValue: {} },
      GuardiaRespaldo,
      { provide: 'ENTORNO_GUARDIA_RESPALDO', useValue: { [VARIABLE_TOKEN_RESPALDO]: TOKEN } },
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
  await pg?.close();
});

beforeEach(async () => {
  await pg.query('DELETE FROM avisos_plataforma');
  await pg.query('DELETE FROM avisos_marketing');
  await pg.query('DELETE FROM avisos_marketing_envios');
});

async function panel(metodo: 'GET' | 'PUT', usuario: string, cuerpo?: unknown) {
  const r = await fetch(`${base}/api/conexiones/avisos-plataforma`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${usuario}`, 'X-Cuenta-Id': cuentaId },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await r.text();
  return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
}

async function interna(token: string | null, ruta = 'avisos-destinatarios', cuerpo?: unknown) {
  const r = await fetch(`${base}/api/interno/respaldo/${ruta}`, {
    method: cuerpo === undefined ? 'GET' : 'POST',
    headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), 'Content-Type': 'application/json' },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  const texto = await r.text();
  return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any, cache: r.headers.get('cache-control') };
}

describe('validación compartida (contratos)', () => {
  it('correo: limpia espacios y mayúsculas; rechaza lo que no es correo', () => {
    assert.equal(correoAvisoDesde('  Guardia@Ejemplo.TEST '), 'guardia@ejemplo.test');
    assert.equal(correoAvisoDesde('ops+avisos@sub.ejemplo.test'), 'ops+avisos@sub.ejemplo.test');
    for (const malo of ['', 'sin-arroba', 'a@b', 'a@@ejemplo.test', '.a@ejemplo.test', 'a.@ejemplo.test', 'a..b@ejemplo.test', 'a b@ejemplo.test', 'a@ejemplo.test; rm', 'a@-ejemplo.test', `${'x'.repeat(65)}@ejemplo.test`]) {
      assert.equal(correoAvisoDesde(malo), null, malo);
    }
  });

  it('lista: vacía vale; minúsculas; repetidos, más de 10 o algo que no es lista, con un motivo para personas', () => {
    assert.deepEqual(leerDestinatariosAvisos([]), { ok: true, destinatarios: [] });
    assert.deepEqual(leerDestinatariosAvisos(['A@Ejemplo.test', 'b@ejemplo.test']), { ok: true, destinatarios: ['a@ejemplo.test', 'b@ejemplo.test'] });
    const repetido = leerDestinatariosAvisos(['a@ejemplo.test', 'A@EJEMPLO.TEST']);
    assert.ok(!repetido.ok && /repetido/.test(repetido.motivo));
    const muchos = leerDestinatariosAvisos(Array.from({ length: MAX_DESTINATARIOS_AVISOS + 1 }, (_, i) => `p${i}@ejemplo.test`));
    assert.ok(!muchos.ok && /como mucho 10/.test(muchos.motivo));
    const malo = leerDestinatariosAvisos(['no-es-correo']);
    assert.ok(!malo.ok && /«no-es-correo» no parece un correo/.test(malo.motivo));
    assert.equal(leerDestinatariosAvisos('a@ejemplo.test').ok, false);
    assert.equal(leerDestinatariosAvisos([42]).ok, false);
  });
});

describe('casos', () => {
  it('sin fila: lista vacía y nadie la ha cambiado; el servidor recibe actualizadoEn null', async () => {
    assert.deepEqual(await casos().vista(), { destinatarios: [], actualizadoEn: null, actualizadoPor: null, maximo: 10 });
    assert.deepEqual(await casos().paraElServidor(), { destinatarios: [], actualizadoEn: null });
  });

  it('guardar reemplaza la lista (en minúsculas), dice quién y cuándo; la auditoría solo cuenta y dice los dominios', async () => {
    const c = casos();
    await c.guardar(ctx(), { destinatarios: ['uno@ejemplo.test'] });
    const v = await c.guardar(ctx(), { destinatarios: ['Guardia@Ejemplo.test', 'otra@soporte.ejemplo.test', 'tres@ejemplo.test'] });
    assert.deepEqual(v.destinatarios, ['guardia@ejemplo.test', 'otra@soporte.ejemplo.test', 'tres@ejemplo.test']);
    assert.equal(v.actualizadoPor, 'Administración [EJEMPLO]');
    assert.ok(v.actualizadoEn && Math.abs(Date.parse(v.actualizadoEn) - Date.now()) < 60_000);
    const registros = await auditoriaDe(pg, 'avisos_plataforma_cambiados');
    const ultimo = registros.at(-1)!;
    assert.equal(ultimo.actor_id, admin);
    assert.deepEqual(ultimo.antes, { cuantos: 1, dominios: ['ejemplo.test'] });
    assert.deepEqual(ultimo.despues, { cuantos: 3, dominios: ['ejemplo.test', 'soporte.ejemplo.test'] });
    assert.ok(!JSON.stringify(registros).includes('guardia@'), 'la auditoría no guarda los correos');
    const filas = await pg.query<{ n: number }>('SELECT count(*)::int AS n FROM avisos_plataforma');
    assert.equal(filas.rows[0]!.n, 1, 'una sola fila');
  });

  it('la lista vacía se guarda (nadie recibirá avisos) y el servidor la recibe vacía con fecha', async () => {
    const c = casos();
    await c.guardar(ctx(), { destinatarios: ['uno@ejemplo.test'] });
    const v = await c.guardar(ctx(), { destinatarios: [] });
    assert.deepEqual(v.destinatarios, []);
    const s = await c.paraElServidor();
    assert.deepEqual(s.destinatarios, []);
    assert.equal(typeof s.actualizadoEn, 'string');
  });

  it('lo inválido no guarda nada: ErrorValidacion con el motivo en «destinatarios»', async () => {
    const c = casos();
    for (const cuerpo of [{ destinatarios: ['malo'] }, { destinatarios: ['a@ejemplo.test', 'a@ejemplo.test'] }, { destinatarios: 'a@ejemplo.test' }, {}, null]) {
      await assert.rejects(c.guardar(ctx(), cuerpo), (e: unknown) => e instanceof ErrorValidacion, JSON.stringify(cuerpo));
    }
    await assert.rejects(c.guardar(ctx(), { destinatarios: ['malo'] }), (e: any) => e.detalles?.[0]?.campo === 'destinatarios');
    assert.deepEqual((await c.vista()).destinatarios, []);
  });
});

describe('rutas', () => {
  it('registro: las del panel con el permiso de «Conexiones» y sin cuenta; la interna, pública con su guardia; ambas montadas', () => {
    assert.equal(Reflect.getMetadata(PERMISO, ControladorAvisosPlataforma.prototype.vista), PERMISO_CONEXIONES);
    assert.equal(Reflect.getMetadata(PERMISO, ControladorAvisosPlataforma.prototype.guardar), PERMISO_CONEXIONES);
    assert.equal(Reflect.getMetadata(SIN_CUENTA, ControladorAvisosPlataforma), true);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorInternoRespaldo), true);
    assert.deepEqual(Reflect.getMetadata('__guards__', ControladorInternoRespaldo), [GuardiaRespaldo]);
    assert.ok(CONTROLADORES_CONECTORES.includes(ControladorAvisosPlataforma as never));
    assert.ok(PROVEEDORES_CONECTORES.includes(CasosAvisosPlataforma));
  });

  it('panel: ADMIN lee y guarda; ASESOR y AUDITORIA, 403 también al leer; lo inválido, 422 con un texto para personas', async () => {
    assert.equal((await panel('GET', admin)).estado, 200);
    for (const u of [asesora, auditora]) {
      assert.equal((await panel('GET', u)).estado, 403);
      assert.equal((await panel('PUT', u, { destinatarios: ['a@ejemplo.test'] })).estado, 403);
    }
    const ok = await panel('PUT', admin, { destinatarios: ['Guardia@ejemplo.test'] });
    assert.equal(ok.estado, 200);
    assert.deepEqual(ok.json.destinatarios, ['guardia@ejemplo.test']);
    assert.equal(ok.json.actualizadoPor, 'Administración [EJEMPLO]');
    const malo = await panel('PUT', admin, { destinatarios: ['guardia@ejemplo.test', 'GUARDIA@ejemplo.test'] });
    assert.equal(malo.estado, 422);
    assert.match(JSON.stringify(malo.json), /está repetido/);
  });

  it('interna: sin token o con otro, 404; con el token, exactamente { destinatarios, actualizadoEn }', async () => {
    assert.equal((await interna(null)).estado, 404);
    assert.equal((await interna('otro-token')).estado, 404);
    const vacia = await interna(TOKEN);
    assert.equal(vacia.estado, 200);
    assert.deepEqual(vacia.json, { destinatarios: [], actualizadoEn: null });
    assert.equal(vacia.cache, 'no-store');
    await casos().guardar(ctx(), { destinatarios: ['uno@ejemplo.test', 'dos@ejemplo.test'] });
    const llena = await interna(TOKEN);
    assert.equal(llena.estado, 200);
    assert.deepEqual(Object.keys(llena.json).sort(), ['actualizadoEn', 'destinatarios']);
    assert.deepEqual(llena.json.destinatarios, ['uno@ejemplo.test', 'dos@ejemplo.test']);
    assert.match(llena.json.actualizadoEn, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('interna: sin la variable del token en el servidor, la ruta no existe (404) aunque llegue un token', () => {
    const peticion = { switchToHttp: () => ({ getRequest: () => ({ socket: { remoteAddress: '127.0.0.1' }, headers: { authorization: `Bearer ${TOKEN}` } }) }) } as never;
    assert.throws(() => new GuardiaRespaldo({}).canActivate(peticion), (e: any) => e?.estadoHttp === 404);
  });
});

describe('avisos de marketing (168): la segunda lista y la cola de correos al apagar el envío a Meta', () => {
  it('la lista de marketing es aparte: mismas reglas, su propia fila y su propia auditoría; la de la plataforma no cambia', async () => {
    const v = await casos().guardar(ctx(), { destinatarios: ['Mercadeo@Ejemplo.test'] }, 'marketing');
    assert.deepEqual(v.destinatarios, ['mercadeo@ejemplo.test']);
    assert.deepEqual((await casos().vista()).destinatarios, [], 'la de la plataforma sigue vacía');
    assert.deepEqual(await casos().paraElServidor(), { destinatarios: [], actualizadoEn: null }, 'el monitoreo no la confunde con la suya');
    assert.deepEqual((await auditoriaDe(pg, 'avisos_marketing_cambiados')).at(-1)!.despues, { cuantos: 1, dominios: ['ejemplo.test'] });
    await assert.rejects(casos().guardar(ctx(), { destinatarios: ['malo'] }, 'marketing'), ErrorValidacion);
    assert.equal(Reflect.getMetadata(PERMISO, ControladorAvisosMarketing.prototype.guardar), PERMISO_CONEXIONES);
    assert.ok(CONTROLADORES_CONECTORES.includes(ControladorAvisosMarketing as never));
    assert.ok(PROVEEDORES_CONECTORES.includes(AvisosMarketing));
    const r = await fetch(`${base}/api/conexiones/avisos-marketing`, { headers: { Authorization: `Bearer ${asesora}`, 'X-Cuenta-Id': cuentaId } });
    assert.equal(r.status, 403);
  });

  it('cola: el monitoreo recibe el correo redactado (con el motivo) solo con el token; enviado sale de la cola y queda en la auditoría', async () => {
    await casos().guardar(ctx(), { destinatarios: ['mercadeo@ejemplo.test'] }, 'marketing');
    const encolado = await marketing().apagadoMeta(ctx(), cuentaId, { alcance: 'cuenta' }, 'Cambio de la página web');
    assert.equal(encolado.destinatarios, 1);
    assert.equal((await interna('otro-token', 'avisos-marketing')).estado, 404);
    const r = await interna(TOKEN, 'avisos-marketing');
    assert.equal(r.estado, 200);
    assert.equal(r.cache, 'no-store');
    const [aviso] = r.json.avisos;
    assert.equal(aviso.id, encolado.id);
    assert.equal(aviso.asunto, 'Se apagó el envío de conversiones a Meta');
    assert.deepEqual(aviso.destinatarios, ['mercadeo@ejemplo.test']);
    assert.deepEqual(aviso.filas.map((f: string[]) => f[0]), ['Qué se apagó', 'Quién', 'Cuándo', 'Motivo']);
    assert.deepEqual(aviso.filas[3], ['Motivo', 'Cambio de la página web']);
    assert.equal(aviso.filas[1][1], 'Administración [EJEMPLO]');
    assert.equal((await interna(TOKEN, `avisos-marketing/${encolado.id}`, { enviado: true })).json.estado, 'enviado');
    assert.deepEqual((await interna(TOKEN, 'avisos-marketing')).json.avisos, []);
    assert.equal((await interna(TOKEN, `avisos-marketing/${encolado.id}`, { enviado: true })).estado, 404, 'ya no está pendiente');
    const evento = (await auditoriaDe(pg, 'aviso_marketing_enviado')).at(-1)!;
    assert.equal(evento.recurso_id, encolado.id);
    assert.deepEqual(evento.despues, { estado: 'enviado', intentos: 1, destinatarios: 1, error: null });
  });

  it('un correo que no sale se reintenta; tras los intentos queda «fallido» y en la auditoría; el error guardado no lleva texto libre', async () => {
    await casos().guardar(ctx(), { destinatarios: ['mercadeo@ejemplo.test'] }, 'marketing');
    const { id } = await marketing().apagadoMeta(ctx(), cuentaId, { alcance: 'linea', linea: 'WhatsApp Sede [EJEMPLO]' }, 'Línea en revisión');
    for (let i = 1; i < MAX_INTENTOS_AVISO_MARKETING; i += 1) {
      assert.deepEqual(await marketing().resultado(id, { enviado: false, error: 'SMTPAuthenticationError <correo@x>' }), { estado: 'pendiente', intentos: i });
    }
    assert.deepEqual(await marketing().resultado(id, { enviado: false, error: 'timeout' }), { estado: 'fallido', intentos: MAX_INTENTOS_AVISO_MARKETING });
    const fila = (await pg.query<{ estado: string; ultimo_error: string }>('SELECT estado, ultimo_error FROM avisos_marketing_envios WHERE id = $1', [id])).rows[0]!;
    assert.deepEqual([fila.estado, fila.ultimo_error], ['fallido', 'timeout']);
    assert.equal((await auditoriaDe(pg, 'aviso_marketing_fallido')).at(-1)!.recurso_id, id);
    await assert.rejects(marketing().resultado('no-es-un-id', { enviado: true }), (e: any) => e?.estadoHttp === 404);
  });
});
