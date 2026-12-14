import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PERMISOS } from '../../contratos/src/permisos';
import { DIAS_MAXIMOS_RESUMEN_AGENDA, type ResumenAgenda } from '../../contratos/src/index';
import { CasosCalendario } from '../src/modulos/agenda/casos-calendario';
import { ControladorAgenda } from '../src/modulos/http/controladores';
import { FESTIVOS_NACIONALES } from '../src/modulos/protocolos/motor-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Resumen de la agenda para las vistas Mes y Año (`GET /api/agenda/resumen`):
 * cuántas citas tiene cada día y si es festivo, sin datos de clientes. Lo que
 * se prueba es el contrato del encargo: todos los días del rango (también los
 * de 0) en orden, festivos de la lista nacional, el mismo conteo que el
 * calendario, el mismo ámbito (un profesional solo lo suyo), 422 fuera de
 * rango, nada de clientes, y el cambio de mes, de año y el bisiesto.
 */

let pg: PGlite;

/** «Cifra» anteponiendo `enc:`, como en `agenda-calendario.test.ts`. */
const cifradorDePrueba = {
  cifrar: (texto: string) => `enc:${texto}`,
  descifrar: (texto: string) => texto.replace(/^enc:/u, ''),
  abrir: (texto: string | null) => (texto === null ? null : texto.replace(/^enc:/u, '')),
};

function casos(cifrador: typeof cifradorDePrueba = cifradorDePrueba): CasosCalendario {
  const db = baseConTransaccion(pg);
  return new CasosCalendario(db as never, new Auditor(db as never), cifrador as never);
}

// Dos semanas: del lunes 7 al domingo 20 de diciembre de 2026; el 8 es festivo nacional.
const LUNES = '2026-12-07';
const DOMINGO_SIGUIENTE = '2026-12-20';

async function asignarRol(usuarioId: string, codigo: string): Promise<void> {
  await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = $2`, [usuarioId, codigo]);
}

async function usuarioDe(profesionalId: string): Promise<string> {
  const fila = await pg.query<{ usuario_id: string }>(`SELECT usuario_id FROM profesionales WHERE id = $1`, [profesionalId]);
  return fila.rows[0]!.usuario_id;
}

async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const recepcion = await crearUsuario(pg, cuentaId, 'Recepción Prueba', ['RECEPCION']);
  const profesionalA = await crearProfesional(pg, cuentaId, 'Marcos Prueba');
  const otra = await crearProfesional(pg, cuentaId, 'Profesional Otra Prueba');
  const clienteId = await crearCliente(pg, cuentaId, { nombres: 'enc:Marta', primerApellido: 'enc:Gómez', telefono: '+573009998877' });
  return { cuentaId, recepcion, profesionalA, otra, clienteId, ctx: contextoDe(cuentaId, recepcion) };
}

/** Citas de un día según el resumen (falla si el día no viene). */
function citasDe(resumen: ResumenAgenda, fecha: string): number {
  const dia = resumen.dias.find(d => d.fecha === fecha);
  if (!dia) assert.fail(`el resumen no trae el ${fecha}`);
  return dia.citas;
}

/** Los días de `desde` a `hasta`, ambos incluidos, calculados aparte del código que se prueba. */
function diasEsperados(desde: string, hasta: string): string[] {
  const salida: string[] = [];
  for (let ms = Date.parse(`${desde}T12:00:00Z`); ms <= Date.parse(`${hasta}T12:00:00Z`); ms += 86_400_000) {
    salida.push(new Date(ms).toISOString().slice(0, 10));
  }
  return salida;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('AGENDA-RESUMEN · días del rango', () => {
  it('trae todos los días del rango en orden, también los de 0 citas', async () => {
    const { cuentaId, profesionalA, clienteId, ctx } = await escenario();
    // 10:00 del negocio del miércoles 9.
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-09T15:00:00Z' });

    const resumen = await casos().resumen(ctx, { desde: LUNES, hasta: DOMINGO_SIGUIENTE });
    assert.equal(resumen.desde, LUNES);
    assert.equal(resumen.hasta, DOMINGO_SIGUIENTE);
    assert.deepEqual(
      resumen.dias.map(d => d.fecha),
      diasEsperados(LUNES, DOMINGO_SIGUIENTE),
    );
    assert.equal(resumen.dias.length, 14);
    assert.equal(citasDe(resumen, '2026-12-09'), 1);
    assert.equal(resumen.dias.filter(d => d.citas === 0).length, 13);
    assert.ok(resumen.dias.every(d => Number.isInteger(d.citas)));
  });

  it('sin profesionales ni citas, todos los días van en 0', async () => {
    const cuentaId = await crearCuenta(pg);
    const recepcion = await crearUsuario(pg, cuentaId, 'Recepción Vacía', ['RECEPCION']);
    const resumen = await casos().resumen(contextoDe(cuentaId, recepcion), { desde: LUNES, hasta: DOMINGO_SIGUIENTE });
    assert.equal(resumen.dias.length, 14);
    assert.ok(resumen.dias.every(d => d.citas === 0));
  });

  it('marca los festivos de la lista nacional (FESTIVOS_NACIONALES) y solo esos', async () => {
    assert.ok(FESTIVOS_NACIONALES.has('2026-12-08'), 'la lista nacional trae el 8 de diciembre de 2026');
    assert.ok(FESTIVOS_NACIONALES.has('2026-12-25'), 'la lista nacional trae el 25 de diciembre de 2026');
    const { ctx } = await escenario();
    const resumen = await casos().resumen(ctx, { desde: '2026-12-01', hasta: '2026-12-31' });
    assert.equal(resumen.dias.find(d => d.fecha === '2026-12-08')?.festivo, true);
    assert.equal(resumen.dias.find(d => d.fecha === '2026-12-25')?.festivo, true);
    assert.equal(resumen.dias.find(d => d.fecha === '2026-12-07')?.festivo, false);
    for (const dia of resumen.dias) assert.equal(dia.festivo, FESTIVOS_NACIONALES.has(dia.fecha), dia.fecha);
  });
});

describe('AGENDA-RESUMEN · cuenta lo mismo que el calendario', () => {
  it('en un rango de 14 días, el conteo de cada día es el de las citas que trae el calendario de ese día', async () => {
    const { cuentaId, profesionalA, otra, clienteId, ctx } = await escenario();
    const retirada = await crearProfesional(pg, cuentaId, 'Profesional Retirada Prueba');
    await pg.query(`UPDATE usuarios SET estado = 'retirado' WHERE id = $1`, [await usuarioDe(retirada)]);

    const cita = (profesionalId: string, inicio: string, estado?: string) =>
      crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId, inicio, ...(estado ? { estado } : {}) });
    await cita(profesionalA, '2026-12-07T15:00:00Z'); // lunes 7, 10:00
    await cita(profesionalA, '2026-12-07T16:00:00Z'); // lunes 7, 11:00
    await cita(otra, '2026-12-07T15:00:00Z'); // lunes 7, 10:00, otro profesional
    await cita(profesionalA, '2026-12-09T14:00:00Z'); // miércoles 9, 09:00
    await cita(profesionalA, '2026-12-09T15:00:00Z', 'cancelada'); // no cuenta
    await cita(profesionalA, '2026-12-10T15:00:00Z', 'liberada'); // no cuenta
    await cita(profesionalA, '2026-12-11T15:00:00Z', 'asistio');
    await cita(profesionalA, '2026-12-11T17:00:00Z', 'no_asistio');
    await cita(profesionalA, '2026-12-14T04:45:00Z'); // domingo 13, 23:45 a 00:15 del lunes 14: toca los dos días
    await cita(otra, '2026-12-15T13:00:00Z'); // martes 15, 08:00
    await cita(profesionalA, '2026-12-20T23:00:00Z'); // domingo 20, 18:00
    await cita(retirada, '2026-12-08T15:00:00Z'); // profesional retirada: el calendario no la muestra
    await cita(profesionalA, '2026-12-06T15:00:00Z'); // fuera del rango
    await cita(profesionalA, '2026-12-21T15:00:00Z'); // fuera del rango

    const resumen = await casos().resumen(ctx, { desde: LUNES, hasta: DOMINGO_SIGUIENTE });
    for (const dia of resumen.dias) {
      const calendario = await casos().calendario(ctx, { desde: dia.fecha, hasta: dia.fecha });
      const delCalendario = calendario.profesionales.flatMap(e => e.citas).length;
      assert.equal(dia.citas, delCalendario, `el ${dia.fecha}`);
    }

    assert.equal(citasDe(resumen, '2026-12-07'), 3);
    assert.equal(citasDe(resumen, '2026-12-08'), 0);
    assert.equal(citasDe(resumen, '2026-12-09'), 1);
    assert.equal(citasDe(resumen, '2026-12-10'), 0);
    assert.equal(citasDe(resumen, '2026-12-11'), 2);
    assert.equal(citasDe(resumen, '2026-12-13'), 1);
    assert.equal(citasDe(resumen, '2026-12-14'), 1);
    assert.equal(citasDe(resumen, '2026-12-15'), 1);
    assert.equal(citasDe(resumen, '2026-12-20'), 1);

    // Sin la cita que cruza la medianoche, la suma es el total del calendario del rango.
    const total = (await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO_SIGUIENTE })).profesionales.flatMap(e => e.citas).length;
    assert.equal(resumen.dias.reduce((suma, d) => suma + d.citas, 0), total + 1);
  });

  it('con profesionalId, recepción cuenta solo las de ese profesional', async () => {
    const { cuentaId, profesionalA, otra, clienteId, ctx } = await escenario();
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-07T15:00:00Z' });
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: otra, inicio: '2026-12-07T15:00:00Z' });
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: otra, inicio: '2026-12-07T16:00:00Z' });

    assert.equal(citasDe(await casos().resumen(ctx, { desde: LUNES, hasta: LUNES }), LUNES), 3);
    assert.equal(citasDe(await casos().resumen(ctx, { desde: LUNES, hasta: LUNES, profesionalId: profesionalA }), LUNES), 1);
    assert.equal(citasDe(await casos().resumen(ctx, { desde: LUNES, hasta: LUNES, profesionalId: otra }), LUNES), 2);
  });

  it('un profesional que no está en la cuenta es 404, como en el calendario', async () => {
    const { ctx } = await escenario();
    await assert.rejects(casos().resumen(ctx, { desde: LUNES, hasta: LUNES, profesionalId: randomUUID() }), ErrorNoEncontrado);
  });
});

describe('AGENDA-RESUMEN · ámbito «propios»', () => {
  it('el profesional solo cuenta sus citas y no puede pedir las de otro (403, como el calendario)', async () => {
    const { cuentaId, profesionalA, otra, clienteId } = await escenario();
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-07T15:00:00Z' });
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: otra, inicio: '2026-12-07T15:00:00Z' });
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: otra, inicio: '2026-12-07T16:00:00Z' });
    const usuarioProfesionalA = await usuarioDe(profesionalA);
    await asignarRol(usuarioProfesionalA, 'PROFESIONAL');
    const ctxProfesionalA = contextoDe(cuentaId, usuarioProfesionalA);

    const propio = await casos().resumen(ctxProfesionalA, { desde: LUNES, hasta: DOMINGO_SIGUIENTE });
    assert.equal(citasDe(propio, LUNES), 1);
    assert.equal(propio.dias.reduce((suma, d) => suma + d.citas, 0), 1);

    await assert.rejects(casos().resumen(ctxProfesionalA, { desde: LUNES, hasta: DOMINGO_SIGUIENTE, profesionalId: otra }), ErrorProhibido);
  });

  it('con rol PROFESIONAL y sin ficha de profesional, todos los días van en 0', async () => {
    const { cuentaId, profesionalA, clienteId } = await escenario();
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-07T15:00:00Z' });
    const sinFicha = await crearUsuario(pg, cuentaId, 'Profesional sin ficha', ['PROFESIONAL']);
    const resumen = await casos().resumen(contextoDe(cuentaId, sinFicha), { desde: LUNES, hasta: DOMINGO_SIGUIENTE });
    assert.equal(resumen.dias.length, 14);
    assert.ok(resumen.dias.every(d => d.citas === 0));
  });
});

describe('AGENDA-RESUMEN · rango (422)', () => {
  it(`acepta hasta ${DIAS_MAXIMOS_RESUMEN_AGENDA} días contando el primero y el último, y rechaza uno más`, async () => {
    const { ctx } = await escenario();
    assert.equal(DIAS_MAXIMOS_RESUMEN_AGENDA, 366);
    // 2026 no es bisiesto: al 1-ene-2027 son 366 días.
    const tope = await casos().resumen(ctx, { desde: '2026-01-01', hasta: '2027-01-01' });
    assert.equal(tope.dias.length, 366);
    await assert.rejects(casos().resumen(ctx, { desde: '2026-01-01', hasta: '2027-01-02' }), ErrorValidacion);
  });

  it('rechaza fechas mal escritas, inexistentes, al revés o un profesional que no es un id', async () => {
    const { ctx } = await escenario();
    await assert.rejects(casos().resumen(ctx, { desde: '07-12-2026', hasta: DOMINGO_SIGUIENTE }), ErrorValidacion);
    await assert.rejects(casos().resumen(ctx, { desde: LUNES }), ErrorValidacion);
    await assert.rejects(casos().resumen(ctx, { desde: '2026-02-29', hasta: '2026-03-02' }), ErrorValidacion);
    await assert.rejects(casos().resumen(ctx, { desde: '2026-13-01', hasta: '2026-13-02' }), ErrorValidacion);
    await assert.rejects(casos().resumen(ctx, { desde: DOMINGO_SIGUIENTE, hasta: LUNES }), ErrorValidacion);
    await assert.rejects(casos().resumen(ctx, { desde: LUNES, hasta: DOMINGO_SIGUIENTE, profesionalId: 'no-es-uuid' }), ErrorValidacion);
  });

  it('el calendario Día/Semana sigue con su tope de 14 días', async () => {
    const { ctx } = await escenario();
    await assert.rejects(casos().calendario(ctx, { desde: LUNES, hasta: '2026-12-21' }), ErrorValidacion);
  });
});

describe('AGENDA-RESUMEN · sin datos de clientes', () => {
  it('solo trae fechas y números, no descifra nada y no deja auditoría', async () => {
    const { cuentaId, profesionalA, clienteId, ctx } = await escenario();
    const citaId = await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-07T15:00:00Z' });
    const abiertos: (string | null)[] = [];
    const espia = { ...cifradorDePrueba, abrir: (texto: string | null) => (abiertos.push(texto), cifradorDePrueba.abrir(texto)) };
    const contarAuditoria = async () =>
      Number((await pg.query<{ n: string }>(`SELECT count(*)::text AS n FROM auditoria WHERE cuenta_id = $1`, [cuentaId])).rows[0]!.n);
    const antes = await contarAuditoria();

    const resumen = await casos(espia).resumen(ctx, { desde: LUNES, hasta: DOMINGO_SIGUIENTE });

    assert.deepEqual(Object.keys(resumen).sort(), ['desde', 'dias', 'hasta']);
    for (const dia of resumen.dias) assert.deepEqual(Object.keys(dia).sort(), ['citas', 'fecha', 'festivo']);
    const texto = JSON.stringify(resumen);
    for (const prohibido of ['Marta', 'Gómez', 'enc:', '+573009998877', 'Asesoría', 'asesoria', clienteId, citaId, profesionalA]) {
      assert.ok(!texto.includes(prohibido), `la respuesta no lleva «${prohibido}»`);
    }
    assert.deepEqual(abiertos, []);
    assert.equal(await contarAuditoria(), antes);
  });
});

describe('AGENDA-RESUMEN · cambio de mes, de año y bisiesto', () => {
  it('cruza de diciembre a enero y pone cada cita en su día del negocio, no en el de UTC', async () => {
    const { cuentaId, profesionalA, clienteId, ctx } = await escenario();
    // 23:00 del negocio = 1-ene-2027 04:00 UTC: es del 31.
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2027-01-01T04:00:00Z' });
    // 1-ene-2027 00:30 del negocio.
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2027-01-01T05:30:00Z' });
    // 19:30 del negocio = 00:30 UTC: es de noviembre.
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-01T00:30:00Z' });

    const resumen = await casos().resumen(ctx, { desde: '2026-11-30', hasta: '2027-01-03' });
    assert.deepEqual(
      resumen.dias.map(d => d.fecha),
      diasEsperados('2026-11-30', '2027-01-03'),
    );
    assert.ok(resumen.dias.some(d => d.fecha === '2026-12-31'));
    assert.ok(resumen.dias.some(d => d.fecha === '2027-01-01'));
    assert.equal(citasDe(resumen, '2026-11-30'), 1);
    assert.equal(citasDe(resumen, '2026-12-01'), 0);
    assert.equal(citasDe(resumen, '2026-12-31'), 1);
    assert.equal(citasDe(resumen, '2027-01-01'), 1);
    assert.equal(resumen.dias.find(d => d.fecha === '2027-01-01')?.festivo, FESTIVOS_NACIONALES.has('2027-01-01'));
  });

  it('el año bisiesto trae el 29 de febrero y 366 días; el que no lo es, no', async () => {
    const { cuentaId, profesionalA, clienteId, ctx } = await escenario();
    // 29-feb-2028, 10:00 del negocio.
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2028-02-29T15:00:00Z' });

    const bisiesto = await casos().resumen(ctx, { desde: '2028-02-27', hasta: '2028-03-01' });
    assert.deepEqual(bisiesto.dias.map(d => d.fecha), ['2028-02-27', '2028-02-28', '2028-02-29', '2028-03-01']);
    assert.equal(citasDe(bisiesto, '2028-02-29'), 1);

    const comun = await casos().resumen(ctx, { desde: '2027-02-27', hasta: '2027-03-01' });
    assert.deepEqual(comun.dias.map(d => d.fecha), ['2027-02-27', '2027-02-28', '2027-03-01']);

    const anio = await casos().resumen(ctx, { desde: '2028-01-01', hasta: '2028-12-31' });
    assert.equal(anio.dias.length, 366);
    assert.equal(anio.dias[0]?.fecha, '2028-01-01');
    assert.equal(anio.dias[anio.dias.length - 1]?.fecha, '2028-12-31');
    assert.equal(citasDe(anio, '2028-02-29'), 1);
    assert.equal(anio.dias.reduce((suma, d) => suma + d.citas, 0), 1);
  });
});

describe('AGENDA-RESUMEN · ruta', () => {
  it('GET /api/agenda/resumen exige cita:leer, como el calendario', () => {
    const prototipo = ControladorAgenda.prototype as unknown as Record<string, unknown>;
    const manejador = prototipo.resumen;
    assert.equal(typeof manejador, 'function');
    assert.equal(Reflect.getMetadata(PATH_METADATA, manejador as object), 'resumen');
    assert.equal(RequestMethod[Reflect.getMetadata(METHOD_METADATA, manejador as object) as RequestMethod], 'GET');
    assert.equal(Reflect.getMetadata(PERMISO, manejador as object), 'cita:leer');
    assert.ok((PERMISOS as readonly string[]).includes('cita:leer'));
  });
});
