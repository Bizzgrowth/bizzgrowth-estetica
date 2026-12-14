import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol, PERMISOS, esPermisoDePlataforma, type NombreRol, ACCIONES_RESERVADAS } from '../../contratos/src/index';
import { ControladorCampanas } from '../src/modulos/http/controladores';
import { CasosPlantillasWhatsapp } from '../src/modulos/plantillas-whatsapp/casos-plantillas-whatsapp';
import { ControladorPlantillasWhatsapp } from '../src/modulos/plantillas-whatsapp/controlador-plantillas-whatsapp';
import { CasosCargaBase } from '../src/modulos/carga-base/casos-carga-base';
import { ControladorCargaBase } from '../src/modulos/carga-base/controlador-carga-base';
import { CasosCampanas } from '../src/modulos/supervision/casos-campanas';
import { CasosEnvioCampanas } from '../src/modulos/supervision/casos-envio-campanas';
import { ControladorEnvioCampanas } from '../src/modulos/supervision/controlador-envio-campanas';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Quién hace qué en Campañas, por rol (migración 111, el
 * responsable):
 *
 * - ver (`campana:leer`): Gestión, Supervisión, Asesor comercial y Auditoría;
 * - preparar, aprobar (nunca la propia), pausar, plantillas, bajas y carga de
 *   base (`campana:administrar`): Gestión y Supervisión;
 * - poner en marcha y reanudar el envío (`campana:enviar`): Gestión y
 *   Supervisión (hasta la 111, solo Gestión: «las plantillas solo las puede
 * enviar el administrador»);
 * - Recepción, Profesional, Auxiliar e Inteligencia artificial: nada.
 *
 * Contra PostgreSQL real (PGlite) con las migraciones del migrador y la guardia
 * real, por HTTP (Nest con la guardia y el filtro de errores de producción). Los
 * casos de uso son dobles que anotan la llamada: aquí solo se prueba quién pasa
 * la puerta, y que quien no pasa no llega al caso de uso.
 */

let pg: PGlite;
let cuenta: string;
const personas: Record<string, { id: string; rol: NombreRol }> = {};

async function persona(nombre: string, rolesNegocio: string[], plataforma: NombreRol = 'user') {
  const id = await crearUsuario(pg, cuenta, `${nombre} [EJEMPLO]`, rolesNegocio);
  if (plataforma !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, plataforma]);
  personas[nombre] = { id, rol: plataforma };
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuenta = await crearCuenta(pg);
  await persona('admin', ['ADMIN']);
  await persona('supervisora', ['SUPERVISOR']);
  await persona('asesora', ['ASESOR']);
  await persona('auditoria', ['AUDITORIA']);
  await persona('recepcion', ['RECEPCION']);
  await persona('profesional', ['PROFESIONAL']);
  await persona('auxiliar', ['AUXILIAR']);
  await persona('ia', ['IA']);
  await persona('sinRol', []);
  await persona('plataformaAdmin', [], 'admin');
  await persona('plataformaOwner', [], 'owner');
  // Auditoría: un ADMIN suspendido tiene campana:enviar por su rol, pero la guardia lo rechaza antes (401).
  await persona('adminSuspendido', ['ADMIN']);
  await pg.query(`UPDATE usuarios SET estado = 'suspendido' WHERE id = $1`, [personas['adminSuspendido']!.id]);
});

after(async () => {
  await pg.close();
});

describe('campana:enviar · catálogo y matriz', () => {
  it('existe, no es de plataforma, lo tiene la plataforma admin/owner y no `user`', () => {
    assert.ok((PERMISOS as readonly string[]).includes('campana:enviar'));
    assert.equal(esPermisoDePlataforma('campana:enviar'), false);
    assert.equal(FabricaRol.desde('admin').puede('campana:enviar'), true);
    assert.equal(FabricaRol.desde('owner').puede('campana:enviar'), true);
    assert.equal(FabricaRol.desde('user').puede('campana:enviar'), false);
    // Es una acción reservada (la excepción escrita a «un permiso por módulo»), dentro de Campañas.
    assert.equal(ACCIONES_RESERVADAS['campana:enviar'], 'campana:leer');
  });

  it('en la base (111): enviar y administrar, ADMIN y SUPERVISOR; ver, además ASESOR y AUDITORÍA', async () => {
    const roles = async (permiso: string) =>
      (
        await pg.query<{ codigo: string }>(
          `SELECT r.codigo FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_codigo = $1 ORDER BY 1`,
          [permiso],
        )
      ).rows.map(f => f.codigo);
    assert.deepEqual(await roles('campana:enviar'), ['ADMIN', 'SUPERVISOR']);
    assert.deepEqual(await roles('campana:administrar'), ['ADMIN', 'SUPERVISOR']);
    assert.deepEqual(await roles('campana:leer'), ['ADMIN', 'ASESOR', 'AUDITORIA', 'SUPERVISOR']);
    assert.deepEqual(await roles('campana:aprobar'), [], 'la 080 lo fundió en Campañas');
  });

  it('enviar y reanudar piden campana:enviar; preparar, aprobar, pausar, bajas y plantillas, campana:administrar', () => {
    const esperado: [Function, string, string][] = [
      [ControladorCampanas, 'enviar', 'campana:enviar'],
      // «Enviar» la campaña entera en segundo plano, mismo permiso que enviar un lote.
      [ControladorCampanas, 'iniciarEnvio', 'campana:enviar'],
      [ControladorEnvioCampanas, 'reanudar', 'campana:enviar'],
      [ControladorCampanas, 'listar', 'campana:leer'],
      [ControladorCampanas, 'crear', 'campana:administrar'],
      [ControladorCampanas, 'preparar', 'campana:administrar'],
      [ControladorCampanas, 'aprobar', 'campana:administrar'],
      [ControladorEnvioCampanas, 'detener', 'campana:administrar'],
      [ControladorEnvioCampanas, 'levantarBaja', 'campana:administrar'],
      [ControladorEnvioCampanas, 'bajas', 'campana:leer'],
      [ControladorPlantillasWhatsapp, 'listar', 'campana:leer'],
      [ControladorPlantillasWhatsapp, 'crear', 'campana:administrar'],
      [ControladorPlantillasWhatsapp, 'enviarAMeta', 'campana:administrar'],
      [ControladorPlantillasWhatsapp, 'sincronizar', 'campana:administrar'],
      [ControladorPlantillasWhatsapp, 'importarDeBandeja', 'campana:administrar'],
      [ControladorPlantillasWhatsapp, 'retirarImportadas', 'campana:administrar'],
      [ControladorCargaBase, 'iniciar', 'campana:administrar'],
      [ControladorCargaBase, 'pausar', 'campana:administrar'],
      [ControladorCargaBase, 'cancelar', 'campana:administrar'],
    ];
    for (const [controlador, metodo, permiso] of esperado) {
      const manejador = (controlador.prototype as Record<string, unknown>)[metodo] as object;
      assert.equal(Reflect.getMetadata(PERMISO, manejador), permiso, `${controlador.name}.${metodo}`);
      assert.equal(Reflect.getMetadata(PUBLICO, manejador), undefined, `${controlador.name}.${metodo}`);
    }
  });
});

describe('campana:enviar · por HTTP con la guardia real', () => {
  let app: INestApplication;
  let base = '';
  const llamadas: string[] = [];
  const anota = (nombre: string) => async () => {
    llamadas.push(nombre);
    return { ok: nombre };
  };
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const CAMPANA = '00000000-0000-4000-8000-000000000001';

  before(async () => {
    // tsx no emite `design:paramtypes`: ControladorCampanas no lleva @Inject (como en agenda-ia-http.test.ts).
    Reflect.defineMetadata('design:paramtypes', [CasosCampanas], ControladorCampanas);
    const guardia = new GuardiaAcceso(
      new Reflector(),
      { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never,
      comoBaseDatos(pg) as never,
    );
    @Module({
      controllers: [ControladorCampanas, ControladorEnvioCampanas, ControladorPlantillasWhatsapp, ControladorCargaBase],
      providers: [
        {
          provide: CasosCampanas,
          useValue: { enviar: anota('enviar'), iniciarEnvio: anota('iniciar'), aprobar: anota('aprobar'), crear: anota('crear'), listar: anota('listar') },
        },
        { provide: CasosEnvioCampanas, useValue: { reanudar: anota('reanudar'), detener: anota('detener'), levantarBaja: anota('levantar') } },
        { provide: CasosPlantillasWhatsapp, useValue: { importarDeBandeja: anota('importar'), enviarAMeta: anota('meta'), listar: anota('plantillas') } },
        { provide: CasosCargaBase, useValue: { iniciar: anota('cargar'), pausar: anota('pausarCarga'), listar: anota('cargas') } },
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

  async function post(ruta: string, nombre: string): Promise<number> {
    const p = personas[nombre];
    assert.ok(p, nombre);
    const r = await fetch(`${base}/api/${ruta}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuenta },
      body: '{}',
    });
    await r.text();
    return r.status;
  }

  async function get(ruta: string, nombre: string): Promise<number> {
    const p = personas[nombre];
    assert.ok(p, nombre);
    const r = await fetch(`${base}/api/${ruta}`, { headers: { Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuenta } });
    await r.text();
    return r.status;
  }

  const ENVIAR = `campanas/${CAMPANA}/enviar`;
  const REANUDAR = `envio-campanas/campanas/${CAMPANA}/reanudar`;

  it('Gestión, Supervisión (111) y la plataforma admin/owner pueden enviar y reanudar', async () => {
    for (const nombre of ['admin', 'supervisora', 'plataformaAdmin', 'plataformaOwner']) {
      llamadas.length = 0;
      assert.equal(await post(ENVIAR, nombre), 201, `${nombre} enviar`);
      assert.equal(await post(REANUDAR, nombre), 201, `${nombre} reanudar`);
      assert.deepEqual(llamadas, ['enviar', 'reanudar'], nombre);
    }
  });

  it('un ADMIN suspendido no envía ni reanuda (401) y no llega al caso de uso', async () => {
    llamadas.length = 0;
    assert.equal(await post(ENVIAR, 'adminSuspendido'), 401);
    assert.equal(await post(REANUDAR, 'adminSuspendido'), 401);
    assert.deepEqual(llamadas, []);
  });

  it('Asesor comercial, Auditoría y el resto: 403 al enviar y al reanudar, y no llegan al caso de uso', async () => {
    for (const nombre of ['asesora', 'auditoria', 'recepcion', 'profesional', 'auxiliar', 'ia', 'sinRol']) {
      llamadas.length = 0;
      assert.equal(await post(ENVIAR, nombre), 403, `${nombre} enviar`);
      assert.equal(await post(REANUDAR, nombre), 403, `${nombre} reanudar`);
      assert.deepEqual(llamadas, [], nombre);
    }
  });

  /** Lo que escribe en Campañas sin enviar por WhatsApp (`campana:administrar`). */
  const ADMINISTRAR: [string, string][] = [
    ['campanas', 'crear'],
    [`campanas/${CAMPANA}/aprobar`, 'aprobar'],
    [`envio-campanas/campanas/${CAMPANA}/detener`, 'detener'],
    [`envio-campanas/bajas/${CAMPANA}/levantar`, 'levantar'],
    [`plantillas-whatsapp/${CAMPANA}/enviar-a-meta`, 'meta'],
    ['plantillas-whatsapp/importar-de-bandeja', 'importar'],
    ['carga-base', 'cargar'],
    [`carga-base/${CAMPANA}/pausar`, 'pausarCarga'],
  ];

  it('Gestión y Supervisión: crear, aprobar, pausar, bajas, plantillas (también a Meta) y cargar base', async () => {
    for (const nombre of ['admin', 'supervisora', 'plataformaAdmin']) {
      llamadas.length = 0;
      for (const [ruta] of ADMINISTRAR) assert.equal(await post(ruta, nombre), 201, `${nombre} ${ruta}`);
      assert.deepEqual(llamadas, ADMINISTRAR.map(([, caso]) => caso), nombre);
    }
  });

  it('Asesor comercial y Auditoría ven Campañas, plantillas y cargas, pero no cambian nada (403, sin llegar al caso de uso)', async () => {
    for (const nombre of ['asesora', 'auditoria']) {
      llamadas.length = 0;
      assert.equal(await get('campanas', nombre), 200, `${nombre} ve las campañas`);
      assert.equal(await get('plantillas-whatsapp', nombre), 200, `${nombre} ve las plantillas`);
      assert.equal(await get('carga-base', nombre), 200, `${nombre} ve las cargas`);
      assert.deepEqual(llamadas, ['listar', 'plantillas', 'cargas'], nombre);
      llamadas.length = 0;
      for (const [ruta] of ADMINISTRAR) assert.equal(await post(ruta, nombre), 403, `${nombre} ${ruta}`);
      assert.deepEqual(llamadas, [], nombre);
    }
  });

  it('Recepción, Profesional, Auxiliar e Inteligencia artificial no tienen Campañas: 403 en todo', async () => {
    for (const nombre of ['recepcion', 'profesional', 'auxiliar', 'ia', 'sinRol']) {
      llamadas.length = 0;
      assert.equal(await get('campanas', nombre), 403, `${nombre} ver`);
      assert.equal(await get('plantillas-whatsapp', nombre), 403, `${nombre} plantillas`);
      for (const [ruta] of ADMINISTRAR) assert.equal(await post(ruta, nombre), 403, `${nombre} ${ruta}`);
      assert.deepEqual(llamadas, [], nombre);
    }
  });
});

describe('migración 052', () => {





});
