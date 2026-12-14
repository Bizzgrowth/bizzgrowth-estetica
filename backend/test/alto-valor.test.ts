import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { MATRIZ_ROLES, ROLES_NEGOCIO, esRolSoloLectura, type CodigoPermiso, type CodigoRolNegocio } from '../../contratos/src/index';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { ControladorServicios } from '../src/modulos/http/controladores';
import { CasosRouting } from '../src/modulos/scoring/casos-routing';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { CRITERIOS_INICIALES, sembrarScoring } from '../src/modulos/scoring/criterios-iniciales';
import { calcular, type Criterio } from '../src/modulos/scoring/motor-scoring';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * paso 2: «Servicio de alto valor», un interruptor por servicio en «Servicios» que
 * usa el criterio «ticket» del scoring en vez de los precios internos. La propuesta de arranque de la 122, la auditoría,
 * que la marca no lleva el precio, y el permiso igual en el panel y en la API para los roles de negocio. Datos inventados.
 */

const RAIZ = join(__dirname, '..', '..');
const leerPanel = (ruta: string) => readFileSync(join(RAIZ, 'frontend-crm', 'src', 'app', ruta), 'utf8');

function deja(rol: CodigoRolNegocio, permiso: CodigoPermiso, escribe: boolean): boolean {
  return MATRIZ_ROLES[rol][permiso] !== undefined && (!escribe || !esRolSoloLectura(rol));
}

describe('el motor y la semilla', () => {
  const ticket: Criterio = { codigo: 'ticket', nombre: 'Servicio de alto valor', tipo: 'ticket_potencial', peso: 25 };
  const base = { texto: '', precioMaximoCop: 5_000_000, canal: 'whatsapp', horasDesdeIngreso: 0 };
  const umbrales = { umbralTibio: 40, umbralCaliente: 70 };

  it('el criterio suma por la marca, sin importar el precio', () => {
    assert.equal(calcular([ticket], umbrales, { ...base, precioServicioCop: 100_000, altoValor: true }).score, 100);
    assert.equal(calcular([ticket], umbrales, { ...base, precioServicioCop: 5_000_000, altoValor: false }).score, 0);
    assert.equal(calcular([ticket], umbrales, { ...base, precioServicioCop: null, altoValor: null }).score, 0);
  });

  it('la semilla del criterio ya no habla de precios', () => {
    const criterio = CRITERIOS_INICIALES.find(c => c.codigo === 'ticket')!;
    assert.equal(criterio.nombre, 'Servicio de alto valor');
    assert.doesNotMatch(criterio.descripcion, /precios internos/);
  });
});

describe('con la base', () => {
  let pg: PGlite;
  let cuentaId: string;
  let ctx: ReturnType<typeof contextoDe>;
  let barato: string;
  let caro: string;
  const sinConversaciones = { todas: () => [], alCambiar: () => {} };
  const sinReenrutar = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gestión inventada', ['ADMIN']));
    await sembrarScoring(baseConTransaccion(pg) as never, cuentaId);
    barato = await crearServicio(pg, cuentaId, 'Servicio H inventado');
    caro = await crearServicio(pg, cuentaId, 'Servicio F inventado');
    await pg.query(`UPDATE servicios SET precio_referencia_cop = 200000 WHERE id = $1`, [barato]);
    await pg.query(`UPDATE servicios SET precio_referencia_cop = 6000000 WHERE id = $1`, [caro]);
  });
  after(async () => {
    await pg?.close();
  });

  const crm = () => {
    const base = baseConTransaccion(pg);
    return new CasosCrm(base as never, cifradorTransparente as never, null as never, new Auditor(base as never));
  };

  it('marcar el interruptor deja de ser propuesta, queda en la auditoría y la respuesta no lleva el precio', async () => {
    const vista = await crm().marcarAltoValor(ctx, barato, { altoValor: true });
    assert.equal(vista.altoValor, true);
    assert.equal(vista.altoValorPropuesto, false);
    assert.equal(vista.precioReferenciaCop, undefined);
    const evento = await pg.query<{ antes: { altoValor: boolean }; despues: { altoValor: boolean } }>(
      `SELECT antes, despues FROM auditoria WHERE accion = 'servicio_alto_valor' AND recurso_id = $1`,
      [barato],
    );
    assert.deepEqual([evento.rows[0]!.antes.altoValor, evento.rows[0]!.despues.altoValor], [false, true]);
    assert.doesNotMatch(JSON.stringify(evento.rows), /200000/);
    await assert.rejects(crm().marcarAltoValor(ctx, barato, { altoValor: 'sí' }), /Revisa el servicio/);
    // De otra cuenta, no existe.
    await assert.rejects(crm().marcarAltoValor(contextoDe(await crearCuenta(pg), ctx.actor.id), barato, { altoValor: true }));
  });

  it('el scoring suma «alto valor» por la marca: el barato marcado suma y el caro sin marcar no', async () => {
    const lead = async (notas: string) => {
      const id = randomUUID();
      await pg.query(
        `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, notas)
         VALUES ($1,$2,'Lead [EJEMPLO]','+573000000000',$3,'whatsapp','nuevo',$4)`,
        [id, cuentaId, randomUUID(), notas],
      );
      return id;
    };
    const conBarato = await lead('quiero el servicio h inventado');
    const conCaro = await lead('quiero la servicio f inventado');
    const base = baseConTransaccion(pg);
    await new CasosScoring(base as never, cifradorTransparente as never, new Auditor(base as never), sinConversaciones as never, sinReenrutar as never).recalcular(ctx);
    const aporte = async (id: string) =>
      (await pg.query<{ detalle: { codigo: string; aporte: number }[] }>(`SELECT detalle FROM lead_scores WHERE lead_id = $1`, [id])).rows[0]!.detalle.find(
        d => d.codigo === 'ticket',
      )?.aporte ?? 0;
    assert.ok((await aporte(conBarato)) > 0, 'el marcado suma');
    assert.equal(await aporte(conCaro), 0, 'el caro sin marcar no suma: no se miran precios');
  });


});

describe('el panel y la API piden lo mismo', () => {
  it('la ruta pide administrar Servicios, igual que la casilla del panel (que va dentro del formulario editable)', () => {
    assert.equal(Reflect.getMetadata(PERMISO, ControladorServicios.prototype.altoValor), 'servicio:administrar');
    const ts = leerPanel('paginas/panel/servicios/servicios.component.ts');
    assert.match(ts, /puedeAdministrar = puedeEscribir\(this\.sesion, 'servicio:administrar'\)/);
    assert.match(ts, /editable: this\.puedeAdministrar/);
    const formulario = leerPanel('paginas/panel/servicios/formulario-servicio.component.ts');
    assert.match(formulario, /if \(!this\.datos\.editable\) \{\s*this\.formulario\.disable\(\);/);
    const html = leerPanel('paginas/panel/servicios/formulario-servicio.component.html');
    assert.match(html, /formControlName="altoValor"[\s\S]{0,400}<app-ayuda/);
  });
});

describe('por HTTP: «Servicio de alto valor» da 403 a quien no administra Servicios', () => {
  let pg: PGlite;
  let cuenta: string;
  const personas = new Map<CodigoRolNegocio, string>();
  let app: INestApplication;
  let base = '';
  const llamadas: string[] = [];
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const ID = '00000000-0000-4000-8000-000000000002';

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuenta = await crearCuenta(pg);
    for (const rol of ROLES_NEGOCIO) personas.set(rol, await crearUsuario(pg, cuenta, `${rol} [EJEMPLO]`, [rol]));
    Reflect.defineMetadata('design:paramtypes', [CasosCrm, CasosRouting], ControladorServicios);
    const guardia = new GuardiaAcceso(
      new Reflector(),
      { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never,
      comoBaseDatos(pg) as never,
    );
    const anotar = async () => {
      llamadas.push('alto-valor');
      return { ok: true };
    };
    @Module({
      controllers: [ControladorServicios],
      providers: [
        { provide: CasosCrm, useValue: { marcarAltoValor: anotar } },
        { provide: CasosRouting, useValue: {} },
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

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: PATCH /servicios/:id/alto-valor pasa si y solo si el panel deja marcar la casilla`, async () => {
      llamadas.length = 0;
      const r = await fetch(`${base}/api/servicios/${ID}/alto-valor`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${personas.get(rol)!}:user`, 'X-Cuenta-Id': cuenta },
        body: JSON.stringify({ altoValor: true }),
      });
      await r.text();
      if (deja(rol, 'servicio:administrar', true)) {
        assert.equal(r.status, 200, rol);
        assert.deepEqual(llamadas, ['alto-valor']);
      } else {
        assert.equal(r.status, 403, rol);
        assert.deepEqual(llamadas, []);
      }
    });
  }
});
