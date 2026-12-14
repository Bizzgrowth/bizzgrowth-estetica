import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { MATRIZ_ROLES, ROLES_NEGOCIO, esRolSoloLectura, type CodigoPermiso, type CodigoRolNegocio } from '../../contratos/src/index';
import { CasosCargaClientes } from '../src/modulos/carga-clientes/casos-carga-clientes';
import { ControladorCargaClientes } from '../src/modulos/carga-clientes/controlador-carga-clientes';
import { ControladorLeads, ControladorScoring } from '../src/modulos/http/controladores';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso, puedeEfectivo } from '../src/nucleo/guardia';
import { contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * punto D del encargo: los permisos de lo que toca y de «Cargar clientes» (el Excel de la
 * negocio), iguales en el panel y en la API, para los 10 roles de negocio de la matriz (los 9 de personas y `ETIQUETAS`).
 *
 * La regla, una sola para los dos lados: el rol tiene el permiso de la ruta en `MATRIZ_ROLES` (la matriz que siembran las
 * migraciones; aquí se comprueba contra la base) y, si la ruta escribe, el rol no es de solo lectura (AUDITORÍA). El panel
 * la aplica con `puedeEscribir(sesion, permiso)` (`frontend-crm/.../sesion.service.ts`); su prueba con cada rol es
 * `frontend-crm/src/app/paginas/panel/clientes/clientes-permisos.component.spec.ts`. Aquí:
 *  1. la base da a cada rol lo mismo que `MATRIZ_ROLES` para estos permisos;
 *  2. cada ruta pide el permiso que usa el panel para enseñar su botón (se lee el código del panel);
 *  3. por HTTP con la guardia real, cada rol recibe 403 exactamente donde el panel esconde el botón, y no llega al caso
 *     de uso; donde lo enseña, pasa;
 *  4. «Pasar a cliente» exige además el módulo Clientes dentro del caso (`cliente:leer`), igual que el botón.
 * Datos inventados.
 */

const RAIZ = join(__dirname, '..', '..');
const leerPanel = (ruta: string) => readFileSync(join(RAIZ, 'frontend-crm', 'src', 'app', ruta), 'utf8');

/** Lo que enseña el panel (`puedeEscribir`) y deja pasar la API. */
function deja(rol: CodigoRolNegocio, permiso: CodigoPermiso, escribe: boolean): boolean {
  return MATRIZ_ROLES[rol][permiso] !== undefined && (!escribe || !esRolSoloLectura(rol));
}

let pg: PGlite;
let cuenta: string;
const personas = new Map<CodigoRolNegocio, string>();

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuenta = await crearCuenta(pg);
  for (const rol of ROLES_NEGOCIO) personas.set(rol, await crearUsuario(pg, cuenta, `${rol} [EJEMPLO]`, [rol]));
});

after(async () => {
  await pg.close();
});

describe('la base y el panel piden lo mismo', () => {
  it('la base da a cada rol lo mismo que MATRIZ_ROLES en cliente:eliminar, cliente:leer y lead:leer', async () => {
    for (const permiso of ['cliente:eliminar', 'cliente:leer', 'lead:leer'] as CodigoPermiso[]) {
      const enBase = (
        await pg.query<{ codigo: string }>(
          `SELECT r.codigo FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_codigo = $1 ORDER BY 1`,
          [permiso],
        )
      ).rows.map(f => f.codigo);
      const enMatriz = ROLES_NEGOCIO.filter(r => MATRIZ_ROLES[r][permiso] !== undefined).sort();
      assert.deepEqual(enBase, enMatriz, permiso);
    }
  });

  it('cargar clientes: solo Gestión del negocio (ADMIN), por la matriz', () => {
    assert.deepEqual(ROLES_NEGOCIO.filter(r => deja(r, 'cliente:eliminar', true)), ['ADMIN']);
  });

  it('cada ruta pide el permiso con el que el panel enseña su botón', () => {
    const rutas: [Function, string, CodigoPermiso][] = [
      [ControladorCargaClientes, 'revisar', 'cliente:eliminar'],
      [ControladorCargaClientes, 'listar', 'cliente:eliminar'],
      [ControladorCargaClientes, 'iniciar', 'cliente:eliminar'],
      [ControladorCargaClientes, 'detalle', 'cliente:eliminar'],
      [ControladorCargaClientes, 'cancelar', 'cliente:eliminar'],
      [ControladorScoring, 'reclasificar', 'lead:leer'],
      [ControladorScoring, 'volverAAutomatica', 'lead:leer'],
      [ControladorLeads, 'pasarACliente', 'lead:leer'],
    ];
    for (const [controlador, metodo, permiso] of rutas) {
      const manejador = (controlador.prototype as Record<string, unknown>)[metodo] as object;
      assert.equal(Reflect.getMetadata(PERMISO, manejador), permiso, `${controlador.name}.${metodo}`);
    }
    // El panel: el botón «Cargar clientes», cambiar la temperatura (ficha y tablero) y «Pasar a cliente».
    assert.match(leerPanel('paginas/panel/clientes/clientes.component.ts'), /puedeCargar = puedeEscribir\(this\.sesion, 'cliente:eliminar'\)/);
    assert.match(leerPanel('paginas/panel/clientes/clientes.component.html'), /@if \(puedeCargar\)[\s\S]{0,200}data-accion="cargar-clientes"/);
    assert.match(leerPanel('paginas/panel/leads/ficha-lead.component.ts'), /puedeReclasificar = puedeEscribir\(this\.sesion, 'lead:leer'\)/);
    assert.match(leerPanel('paginas/panel/leads/ficha-lead.component.ts'), /puedePasarCliente = puedeEscribir\(this\.sesion, 'cliente:leer'\)/);
    assert.match(leerPanel('paginas/panel/leads/vista-temperatura/vista-temperatura.component.ts'), /puedeReclasificar = puedeEscribir\(this\.sesion, 'lead:leer'\)/);
    // Sesión del panel: `puedeEscribir` = tiene el permiso y no es de solo lectura (la misma regla de `deja`).
    assert.match(leerPanel('core/shared/services/sesion.service.ts'), /return sesion\.puede\(permiso\) && sesion\.soloLectura\?\.\(\) !== true;/);
  });
});

describe('por HTTP con la guardia real: 403 exactamente donde el panel esconde', () => {
  let app: INestApplication;
  let base = '';
  const llamadas: string[] = [];
  const anota = (nombre: string) => async () => {
    llamadas.push(nombre);
    return { ok: nombre };
  };
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const ID = '00000000-0000-4000-8000-000000000001';

  before(async () => {
    // tsx no emite `design:paramtypes`: los controladores sin @Inject lo necesitan (como en permiso-enviar-campanas.test.ts).
    Reflect.defineMetadata('design:paramtypes', [CasosScoring], ControladorScoring);
    Reflect.defineMetadata('design:paramtypes', [CasosCrm], ControladorLeads);
    const guardia = new GuardiaAcceso(
      new Reflector(),
      { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never,
      comoBaseDatos(pg) as never,
    );
    @Module({
      controllers: [ControladorCargaClientes, ControladorScoring, ControladorLeads],
      providers: [
        {
          provide: CasosCargaClientes,
          useValue: { revisar: anota('revisar'), listar: anota('listar'), iniciar: anota('iniciar'), detalle: anota('detalle'), cancelar: anota('cancelar') },
        },
        { provide: CasosScoring, useValue: { reclasificar: anota('reclasificar'), volverAAutomatica: anota('automatica') } },
        { provide: CasosCrm, useValue: { pasarACliente: anota('pasar') } },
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

  async function llamar(metodo: 'GET' | 'POST', ruta: string, rol: CodigoRolNegocio): Promise<number> {
    const id = personas.get(rol)!;
    const r = await fetch(`${base}/api/${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${id}:user`, 'X-Cuenta-Id': cuenta },
      ...(metodo === 'POST' ? { body: '{}' } : {}),
    });
    await r.text();
    return r.status;
  }

  /** [método, ruta, caso, permiso, ¿escribe para la guardia? (`@SoloLee` no)]. */
  const RUTAS: ['GET' | 'POST', string, string, CodigoPermiso, boolean][] = [
    ['POST', 'carga-clientes/revisar', 'revisar', 'cliente:eliminar', false],
    ['GET', 'carga-clientes', 'listar', 'cliente:eliminar', false],
    ['POST', 'carga-clientes', 'iniciar', 'cliente:eliminar', true],
    ['GET', `carga-clientes/${ID}`, 'detalle', 'cliente:eliminar', false],
    ['POST', `carga-clientes/${ID}/cancelar`, 'cancelar', 'cliente:eliminar', true],
    ['POST', `scoring/leads/${ID}/reclasificar`, 'reclasificar', 'lead:leer', true],
    ['POST', `scoring/leads/${ID}/temperatura-automatica`, 'automatica', 'lead:leer', true],
    ['POST', `leads/${ID}/pasar-a-cliente`, 'pasar', 'lead:leer', true],
  ];

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: cada ruta pasa si y solo si el panel enseña su botón`, async () => {
      for (const [metodo, ruta, caso, permiso, escribe] of RUTAS) {
        llamadas.length = 0;
        const estado = await llamar(metodo, ruta, rol);
        if (deja(rol, permiso, escribe)) {
          assert.equal(estado, metodo === 'POST' ? 201 : 200, `${rol} ${metodo} ${ruta}`);
          assert.deepEqual(llamadas, [caso], `${rol} ${ruta}`);
        } else {
          assert.equal(estado, 403, `${rol} ${metodo} ${ruta}`);
          assert.deepEqual(llamadas, [], `${rol} ${ruta}: no llega al caso de uso`);
        }
      }
    });
  }

  it('«Revisar» el archivo (`@SoloLee`) tampoco lo ve nadie más que ADMIN: el panel esconde todo el diálogo', () => {
    assert.deepEqual(ROLES_NEGOCIO.filter(r => deja(r, 'cliente:eliminar', false)), ['ADMIN']);
  });
});

describe('«Pasar a cliente» dentro del caso: el módulo Clientes', () => {
  it('cada rol con lead:leer pasa a cliente solo si tiene cliente:leer (lo que mira CasosCrm y el botón del panel)', async () => {
    for (const rol of ROLES_NEGOCIO) {
      const ctx = { ...contextoDe(cuenta, personas.get(rol)!), cuentaId: cuenta };
      const puede = await puedeEfectivo(comoBaseDatos(pg) as never, ctx, 'cliente:leer');
      assert.equal(puede, MATRIZ_ROLES[rol]['cliente:leer'] !== undefined, rol);
    }
    const crm = readFileSync(join(__dirname, '..', 'src', 'modulos', 'crm', 'casos-crm.ts'), 'utf8');
    assert.match(crm, /private async exigirModuloClientes[\s\S]{0,200}puedeEfectivo\(this\.db, contexto, 'cliente:leer'\)/);
  });
});
