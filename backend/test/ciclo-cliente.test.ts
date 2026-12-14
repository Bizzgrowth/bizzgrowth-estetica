import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  ACCIONES_DE_ROL,
  ACCIONES_RESERVADAS,
  AJUSTES_PROTOCOLOS_122,
  MATRIZ_ROLES,
  ROLES_NEGOCIO,
  esRolSoloLectura,
  type CodigoPermiso,
  type CodigoRolNegocio,
} from '../../contratos/src/index';
import { ControladorProtocolos } from '../src/modulos/http/controladores';
import { CasosProtocolos } from '../src/modulos/protocolos/casos-protocolos';
import { PROTOCOLOS_SEMILLA } from '../src/modulos/protocolos/protocolos-semilla';
import { sembrarProtocolos } from '../src/modulos/protocolos/sembrar-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (M5 «Seguimiento activo»): el ciclo del cliente, configurable desde el CRM y precargado con
 * valores propuestos. Aquí: la semilla (mantenimiento 4/8/12/16 meses, a quién se escala cada paso), la 122 (pone al día solo
 * lo que el negocio no tocó), «Confirmar», y los permisos iguales en el panel y en la API para los roles de negocio.
 * Datos inventados.
 */

const RAIZ = join(__dirname, '..', '..');
const leerPanel = (ruta: string) => readFileSync(join(RAIZ, 'frontend-crm', 'src', 'app', ruta), 'utf8');
const MANTENIMIENTO = PROTOCOLOS_SEMILLA.find(p => p.codigo === 'mantenimiento')!;

/** Lo que enseña el panel (`puedeEscribir`) y deja pasar la API. */
function deja(rol: CodigoRolNegocio, permiso: CodigoPermiso, escribe: boolean): boolean {
  return MATRIZ_ROLES[rol][permiso] !== undefined && (!escribe || !esRolSoloLectura(rol));
}

describe('la semilla', () => {
  it('mantenimiento: días 1-3, control a los 21 días y avisos de nueva visita en los meses 4, 8, 12 y 16', () => {
    assert.deepEqual(MANTENIMIENTO.hitos.map(h => h.diasDesdeServicio), [1, 2, 3, 21, 120, 240, 360, 480]);
    assert.deepEqual(MANTENIMIENTO.hitos.map(h => h.orden), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.match(MANTENIMIENTO.fuente, /Propuesto: por confirmar por el negocio/);
  });

  it('cada paso dice a quién se escala: seguimientos y controles al profesional, avisos a la asesora comercial', () => {
    for (const protocolo of PROTOCOLOS_SEMILLA) {
      for (const hito of protocolo.hitos) {
        assert.equal(hito.escalarA, hito.tipo === 'reactivacion' ? 'asesor' : 'profesional', `${protocolo.codigo} · ${hito.nombre}`);
      }
    }
  });

  it('controles y dos controles se enganchan al servicio del catálogo que exista (el primero de su lista)', async () => {
    const pg = await baseNueva();
    try {
      await aplicar(pg, await migracionesDelMigrador());
      const cuentaId = await crearCuenta(pg);
      const seisControles = await crearServicio(pg, cuentaId, 'Servicio con seis controles');
      const dosControles = await crearServicio(pg, cuentaId, 'Servicio con dos controles');
      await sembrarProtocolos(comoBaseDatos(pg) as never, cuentaId);
      const filas = (await pg.query<{ codigo: string; servicio_id: string | null; confirmado_por_negocio: boolean }>(
        `SELECT codigo, servicio_id, confirmado_por_negocio FROM protocolos WHERE cuenta_id = $1 AND codigo IN ('controles', 'dos_controles') ORDER BY codigo`,
        [cuentaId],
      )).rows;
      assert.deepEqual(filas, [
        { codigo: 'controles', servicio_id: seisControles, confirmado_por_negocio: false },
        { codigo: 'dos_controles', servicio_id: dosControles, confirmado_por_negocio: false },
      ]);
    } finally {
      await pg.close();
    }
  });
});



describe('confirmar, editar y escalar', () => {
  let pg: PGlite;
  let cuentaId: string;
  let casos: CasosProtocolos;
  let ctx: ReturnType<typeof contextoDe>;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    await crearServicio(pg, cuentaId, 'Servicio con mantenimiento');
    await sembrarProtocolos(comoBaseDatos(pg) as never, cuentaId);
    const base = baseConTransaccion(pg);
    casos = new CasosProtocolos(base as never, cifradorTransparente as never, new Auditor(base as never));
    ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gestión inventada', ['ADMIN']));
  });
  after(async () => {
    await pg?.close();
  });

  it('todo entra como propuesto y cada paso trae a quién se escala', async () => {
    const lista = await casos.listar(ctx);
    assert.ok(lista.items.length >= 6);
    assert.ok(lista.items.every(p => !p.confirmadoPorNegocio));
    const mantenimiento = lista.items.find(p => p.codigo === 'mantenimiento')!;
    assert.deepEqual(mantenimiento.hitos.map(h => h.escalarA), MANTENIMIENTO.hitos.map(h => h.escalarA));
  });

  it('«Confirmar» deja la misma versión, la marca confirmada y queda en la auditoría una sola vez', async () => {
    const mantenimiento = (await casos.listar(ctx)).items.find(p => p.codigo === 'mantenimiento')!;
    const confirmado = await casos.confirmar(ctx, mantenimiento.id);
    assert.equal(confirmado.confirmadoPorNegocio, true);
    assert.equal(confirmado.version, mantenimiento.version);
    await casos.confirmar(ctx, mantenimiento.id);
    const eventos = await pg.query(`SELECT actor_id FROM auditoria WHERE accion = 'protocolo_confirmado' AND recurso_id = $1`, [mantenimiento.id]);
    assert.deepEqual(eventos.rows, [{ actor_id: ctx.actor.id }]);
    await assert.rejects(casos.confirmar(ctx, randomUUID()), /No encontramos ese protocolo/);
  });

  it('cambiar a quién se escala un paso es cambiar los pasos: nace una versión nueva; un valor raro no pasa', async () => {
    const dosControles = (await casos.listar(ctx)).items.find(p => p.codigo === 'dos_controles')!;
    const cuerpo = (escalarA: string) => ({
      nombre: dosControles.nombre,
      descripcion: dosControles.descripcion,
      servicioId: null,
      confirmadoPorNegocio: false,
      hitos: dosControles.hitos.map((h, i) => ({ ...h, escalarA: i === 3 ? escalarA : h.escalarA })),
    });
    await assert.rejects(casos.guardar(ctx, dosControles.id, cuerpo('la-directora')), /Revisa el protocolo/);
    const guardado = await casos.guardar(ctx, dosControles.id, cuerpo('auxiliar'));
    assert.equal(guardado.version, dosControles.version + 1);
    assert.equal(guardado.hitos[3]!.escalarA, 'auxiliar');
    // Un panel anterior que no manda `escalarA`: queda el profesional.
    const sinCampo = await casos.guardar(ctx, guardado.id, {
      ...cuerpo('auxiliar'),
      hitos: guardado.hitos.map(({ escalarA: _fuera, ...h }) => h),
    });
    assert.ok(sinCampo.hitos.every(h => h.escalarA === 'profesional'));
  });
});

describe('Seguimiento: el panel y la API piden lo mismo', () => {
  it('`protocolo:configurar` es la acción reservada de «Seguimiento», solo de ADMIN, y Usuarios la nombra', () => {
    assert.equal(ACCIONES_RESERVADAS['protocolo:configurar'], 'protocolo:leer');
    assert.deepEqual(ROLES_NEGOCIO.filter(r => 'protocolo:configurar' in MATRIZ_ROLES[r]), ['ADMIN']);
    assert.ok(ACCIONES_DE_ROL.some(a => a.permiso === 'protocolo:configurar'));
  });

  it('cada ruta pide el permiso con el que el panel enseña su botón', () => {
    const rutas: [string, CodigoPermiso][] = [
      ['listar', 'protocolo:leer'],
      ['guardar', 'protocolo:configurar'],
      ['confirmar', 'protocolo:configurar'],
      ['completar', 'protocolo:leer'],
      ['escalar', 'protocolo:leer'],
      // crear y borrar protocolos, la misma acción reservada que editar.
      ['crear', 'protocolo:configurar'],
      ['borrar', 'protocolo:configurar'],
    ];
    for (const [metodo, permiso] of rutas) {
      const manejador = (ControladorProtocolos.prototype as unknown as Record<string, object>)[metodo]!;
      assert.equal(Reflect.getMetadata(PERMISO, manejador), permiso, metodo);
    }
    const ts = leerPanel('paginas/panel/seguimiento/seguimiento.component.ts');
    assert.match(ts, /puedeAdministrar = puedeEscribir\(this\.sesion, 'protocolo:configurar'\)/);
    assert.match(ts, /puedeEjecutar = puedeEscribir\(this\.sesion, 'protocolo:leer'\)/);
    const html = leerPanel('paginas/panel/seguimiento/seguimiento.component.html');
    // confirmar, editar y borrar van juntos en un solo bloque `@if (puedeAdministrar)` (confirmar, además, solo
    // si el protocolo no está confirmado); «Nuevo protocolo» también va dentro de `puedeAdministrar`.
    const acciones = /@if \(puedeAdministrar\) \{\s*<(?:span|div) class="protocolo__acciones">([\s\S]*?)<\/(?:span|div)>\s*\}/.exec(html);
    assert.ok(acciones, 'las acciones del protocolo van dentro de @if (puedeAdministrar)');
    assert.match(acciones[1], /@if \(!protocolo\.confirmadoPorNegocio\)[\s\S]{0,600}data-prueba="confirmar-protocolo"/);
    assert.match(acciones[1], /data-prueba="editar-protocolo"/);
    assert.match(acciones[1], /data-prueba="borrar-protocolo"/);
    assert.match(html, /@if \(puedeAdministrar\) \{\s*<button[^>]*data-prueba="nuevo-protocolo"/);
    for (const boton of ['confirmar-protocolo', 'editar-protocolo', 'borrar-protocolo', 'nuevo-protocolo']) {
      assert.equal(html.split(`data-prueba="${boton}"`).length - 1, 1, `${boton} aparece una sola vez`);
    }
  });
});

describe('por HTTP con la guardia real: 403 exactamente donde el panel esconde', () => {
  let pg: PGlite;
  let cuenta: string;
  const personas = new Map<CodigoRolNegocio, string>();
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
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuenta = await crearCuenta(pg);
    for (const rol of ROLES_NEGOCIO) personas.set(rol, await crearUsuario(pg, cuenta, `${rol} [EJEMPLO]`, [rol]));
    Reflect.defineMetadata('design:paramtypes', [CasosProtocolos], ControladorProtocolos);
    const guardia = new GuardiaAcceso(
      new Reflector(),
      { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never,
      comoBaseDatos(pg) as never,
    );
    @Module({
      controllers: [ControladorProtocolos],
      providers: [
        {
          provide: CasosProtocolos,
          useValue: {
            listar: anota('listar'),
            guardar: anota('guardar'),
            confirmar: anota('confirmar'),
            agenda: anota('agenda'),
            completar: anota('completar'),
            escalar: anota('escalar'),
          },
        },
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

  async function llamar(metodo: string, ruta: string, rol: CodigoRolNegocio): Promise<number> {
    const r = await fetch(`${base}/api/${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${personas.get(rol)!}:user`, 'X-Cuenta-Id': cuenta },
      ...(metodo === 'GET' ? {} : { body: '{}' }),
    });
    await r.text();
    return r.status;
  }

  /** [método, ruta, caso, permiso, ¿escribe?]. */
  const RUTAS: [string, string, string, CodigoPermiso, boolean][] = [
    ['GET', 'protocolos', 'listar', 'protocolo:leer', false],
    ['GET', 'protocolos/agenda', 'agenda', 'protocolo:leer', false],
    ['PATCH', `protocolos/${ID}`, 'guardar', 'protocolo:configurar', true],
    ['POST', `protocolos/${ID}/confirmar`, 'confirmar', 'protocolo:configurar', true],
    ['POST', `protocolos/tareas/${ID}/completar`, 'completar', 'protocolo:leer', true],
    ['POST', `protocolos/tareas/${ID}/escalar`, 'escalar', 'protocolo:leer', true],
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

  it('solo ADMIN edita y confirma; AUDITORÍA ve sin cambiar nada', () => {
    assert.deepEqual(ROLES_NEGOCIO.filter(r => deja(r, 'protocolo:configurar', true)), ['ADMIN']);
    assert.ok(deja('AUDITORIA', 'protocolo:leer', false));
    assert.ok(!deja('AUDITORIA', 'protocolo:leer', true));
  });
});
