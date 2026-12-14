import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { DIAS_MAXIMOS_BLOQUEO_PUNTUAL } from '../src/comun/contratos';
import { CasosCalendario } from '../src/modulos/agenda/casos-calendario';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearProfesional, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Bloqueos de la agenda de un profesional (AGENDA-CALENDARIO, tabla de la
 * 067): puntuales (congreso, vacaciones) o semanales (el almuerzo). Se prueba
 * que solo hay una clase por bloqueo, que el fin va después del inicio, el
 * tipo y el tope del motivo, y que crear y eliminar quedan en auditoría.
 */

let pg: PGlite;

function casos(): CasosCalendario {
  const db = baseConTransaccion(pg);
  return new CasosCalendario(db as never, new Auditor(db as never), cifradorTransparente as never);
}

async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const admin = await crearUsuario(pg, cuentaId, 'Administración Prueba', ['ADMIN']);
  const profesionalId = await crearProfesional(pg, cuentaId, 'Profesional Bloqueos Prueba');
  return { cuentaId, admin, profesionalId, ctx: contextoDe(cuentaId, admin) };
}

async function auditorias(cuentaId: string, accion: string) {
  const filas = await pg.query<{ actor_id: string; recurso_id: string; antes: Record<string, unknown> | null; despues: Record<string, unknown> | null }>(
    `SELECT actor_id, recurso_id, antes, despues FROM auditoria WHERE cuenta_id = $1 AND accion = $2 ORDER BY ocurrido_en`,
    [cuentaId, accion],
  );
  return filas.rows;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('AGENDA-CALENDARIO · crear bloqueos', () => {
  it('crea un bloqueo semanal y lo deja en auditoría sin el motivo', async () => {
    const { cuentaId, admin, profesionalId, ctx } = await escenario();
    const bloqueo = await casos().crearBloqueo(ctx, {
      profesionalId,
      diaSemana: 1,
      horaInicio: '12:00',
      horaFin: '13:00',
      tipo: 'almuerzo',
      motivo: '  Almuerzo  ',
    });
    assert.equal(bloqueo.clase, 'semanal');
    assert.equal(bloqueo.diaSemana, 1);
    assert.equal(bloqueo.horaInicio, '12:00');
    assert.equal(bloqueo.horaFin, '13:00');
    assert.equal(bloqueo.inicio, null);
    assert.equal(bloqueo.motivo, 'Almuerzo');

    const registros = await auditorias(cuentaId, 'bloqueo_profesional_creado');
    assert.equal(registros.length, 1);
    assert.equal(registros[0]!.actor_id, admin);
    assert.equal(registros[0]!.recurso_id, bloqueo.id);
    assert.equal(registros[0]!.despues?.tipo, 'almuerzo');
    assert.equal(registros[0]!.despues?.clase, 'semanal');
    assert.equal('motivo' in (registros[0]!.despues ?? {}), false);
  });

  it('crea un bloqueo puntual con sus instantes', async () => {
    const { profesionalId, ctx } = await escenario();
    const bloqueo = await casos().crearBloqueo(ctx, {
      profesionalId,
      inicio: '2026-12-10T13:00:00Z',
      fin: '2026-12-11T23:00:00Z',
      tipo: 'congreso',
    });
    assert.equal(bloqueo.clase, 'puntual');
    assert.equal(bloqueo.inicio, '2026-12-10T13:00:00.000Z');
    assert.equal(bloqueo.fin, '2026-12-11T23:00:00.000Z');
    assert.equal(bloqueo.diaSemana, null);
    assert.equal(bloqueo.motivo, null);
  });

  it('exige una sola clase: ni las dos ni ninguna', async () => {
    const { profesionalId, ctx } = await escenario();
    await assert.rejects(
      casos().crearBloqueo(ctx, {
        profesionalId,
        tipo: 'otro',
        inicio: '2026-12-10T13:00:00Z',
        fin: '2026-12-10T15:00:00Z',
        diaSemana: 3,
        horaInicio: '12:00',
        horaFin: '13:00',
      }),
      ErrorValidacion,
    );
    await assert.rejects(casos().crearBloqueo(ctx, { profesionalId, tipo: 'otro' }), ErrorValidacion);
  });

  it('el fin va después del inicio, en las dos clases', async () => {
    const { profesionalId, ctx } = await escenario();
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, tipo: 'otro', inicio: '2026-12-10T15:00:00Z', fin: '2026-12-10T15:00:00Z' }),
      ErrorValidacion,
    );
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, tipo: 'otro', diaSemana: 2, horaInicio: '13:00', horaFin: '12:00' }),
      ErrorValidacion,
    );
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, tipo: 'otro', diaSemana: 7, horaInicio: '12:00', horaFin: '13:00' }),
      ErrorValidacion,
    );
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, tipo: 'otro', inicio: 'mañana', fin: '2026-12-10T15:00:00Z' }),
      ErrorValidacion,
    );
  });

  it('valida el tipo y el tope de 200 caracteres del motivo', async () => {
    const { profesionalId, ctx } = await escenario();
    const semanal = { profesionalId, diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' };
    await assert.rejects(casos().crearBloqueo(ctx, { ...semanal, tipo: 'siesta' }), ErrorValidacion);
    await assert.rejects(casos().crearBloqueo(ctx, { ...semanal, tipo: 'otro', motivo: 'x'.repeat(201) }), ErrorValidacion);
    const justo = await casos().crearBloqueo(ctx, { ...semanal, tipo: 'otro', motivo: 'x'.repeat(200) });
    assert.equal(justo.motivo?.length, 200);
  });

  it('el profesional tiene que ser de la cuenta', async () => {
    const { ctx } = await escenario();
    const ajena = await escenario();
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId: ajena.profesionalId, tipo: 'otro', diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' }),
      ErrorNoEncontrado,
    );
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId: randomUUID(), tipo: 'otro', diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' }),
      ErrorNoEncontrado,
    );
  });

  it('el bloqueo de un profesional de demostración queda marcado como demostración', async () => {
    const { profesionalId, ctx } = await escenario();
    await pg.query(`UPDATE profesionales SET es_demo = true WHERE id = $1`, [profesionalId]);
    const bloqueo = await casos().crearBloqueo(ctx, { profesionalId, tipo: 'otro', diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' });
    const fila = await pg.query<{ es_demo: boolean }>(`SELECT es_demo FROM bloqueos_profesional WHERE id = $1`, [bloqueo.id]);
    assert.equal(fila.rows[0]?.es_demo, true);
  });
});

describe('AGENDA-CALENDARIO · listar y eliminar bloqueos', () => {
  it('lista las reglas sin expandir y filtra por profesional', async () => {
    const { cuentaId, profesionalId, ctx } = await escenario();
    const otra = await crearProfesional(pg, cuentaId, 'Profesional Otra Prueba');
    await casos().crearBloqueo(ctx, { profesionalId, tipo: 'almuerzo', diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' });
    await casos().crearBloqueo(ctx, { profesionalId: otra, tipo: 'vacaciones', inicio: '2026-12-20T05:00:00Z', fin: '2026-12-27T05:00:00Z' });

    const todos = await casos().listarBloqueos(ctx);
    assert.equal(todos.items.length, 2);
    const deUna = await casos().listarBloqueos(ctx, profesionalId);
    assert.deepEqual(deUna.items.map(b => [b.profesionalId, b.tipo, b.clase]), [[profesionalId, 'almuerzo', 'semanal']]);
    await assert.rejects(casos().listarBloqueos(ctx, 'no-es-uuid'), ErrorValidacion);
  });

  it('un profesional limitado a lo suyo solo lista sus reglas y no puede pedir las de otro', async () => {
    const { cuentaId, profesionalId, ctx } = await escenario();
    const otra = await crearProfesional(pg, cuentaId, 'Profesional Otra Prueba');
    await casos().crearBloqueo(ctx, { profesionalId, tipo: 'almuerzo', diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' });
    await casos().crearBloqueo(ctx, { profesionalId: otra, tipo: 'otro', motivo: 'Cita médica personal', diaSemana: 2, horaInicio: '08:00', horaFin: '09:00' });

    const fila = await pg.query<{ usuario_id: string }>(`SELECT usuario_id FROM profesionales WHERE id = $1`, [profesionalId]);
    const usuario = fila.rows[0]!.usuario_id;
    await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = 'PROFESIONAL'`, [usuario]);
    const ctxProfesional = contextoDe(cuentaId, usuario);

    const propias = await casos().listarBloqueos(ctxProfesional);
    assert.deepEqual(propias.items.map(b => b.profesionalId), [profesionalId]);
    await assert.rejects(casos().listarBloqueos(ctxProfesional, otra), ErrorProhibido);
  });

  it('un profesional limitado a lo suyo bloquea y desbloquea solo su propia agenda', async () => {
    const { cuentaId, profesionalId, ctx } = await escenario();
    const otra = await crearProfesional(pg, cuentaId, 'Profesional Otra Prueba');
    const ajeno = await casos().crearBloqueo(ctx, { profesionalId: otra, tipo: 'vacaciones', inicio: '2026-12-20T05:00:00Z', fin: '2026-12-27T05:00:00Z' });

    const fila = await pg.query<{ usuario_id: string }>(`SELECT usuario_id FROM profesionales WHERE id = $1`, [profesionalId]);
    const usuario = fila.rows[0]!.usuario_id;
    await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = 'PROFESIONAL'`, [usuario]);
    const ctxProfesional = contextoDe(cuentaId, usuario);

    const propio = await casos().crearBloqueo(ctxProfesional, { profesionalId, tipo: 'congreso', motivo: 'Congreso', inicio: '2026-12-10T13:00:00Z', fin: '2026-12-10T22:00:00Z' });
    assert.equal(propio.profesionalId, profesionalId);
    await assert.rejects(
      casos().crearBloqueo(ctxProfesional, { profesionalId: otra, tipo: 'otro', diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' }),
      ErrorProhibido,
    );
    await assert.rejects(casos().eliminarBloqueo(ctxProfesional, ajeno.id), ErrorProhibido);
    assert.deepEqual(await casos().eliminarBloqueo(ctxProfesional, propio.id), { eliminado: true });
    const quedan = await pg.query(`SELECT id FROM bloqueos_profesional WHERE id = $1`, [ajeno.id]);
    assert.equal(quedan.rows.length, 1);
  });

  it('elimina un bloqueo, lo deja en auditoría y no borra el de otra cuenta', async () => {
    const { cuentaId, admin, profesionalId, ctx } = await escenario();
    const bloqueo = await casos().crearBloqueo(ctx, { profesionalId, tipo: 'congreso', inicio: '2026-12-10T13:00:00Z', fin: '2026-12-10T22:00:00Z' });

    const ajena = await escenario();
    await assert.rejects(casos().eliminarBloqueo(ajena.ctx, bloqueo.id), ErrorNoEncontrado);

    assert.deepEqual(await casos().eliminarBloqueo(ctx, bloqueo.id), { eliminado: true });
    const fila = await pg.query(`SELECT id FROM bloqueos_profesional WHERE id = $1`, [bloqueo.id]);
    assert.equal(fila.rows.length, 0);

    const registros = await auditorias(cuentaId, 'bloqueo_profesional_eliminado');
    assert.equal(registros.length, 1);
    assert.equal(registros[0]!.actor_id, admin);
    assert.equal(registros[0]!.recurso_id, bloqueo.id);
    assert.equal(registros[0]!.antes?.tipo, 'congreso');
    assert.equal(registros[0]!.antes?.inicio, '2026-12-10T13:00:00.000Z');

    await assert.rejects(casos().eliminarBloqueo(ctx, bloqueo.id), ErrorNoEncontrado);
    await assert.rejects(casos().eliminarBloqueo(ctx, 'no-es-uuid'), ErrorNoEncontrado);
  });
});

describe('AGENDA-CALENDARIO · quién bloquea agendas ajenas', () => {
  const semanal = { tipo: 'otro', diaSemana: 1, horaInicio: '12:00', horaFin: '13:00' };

  it('el Asesor comercial (Agenda «lo suyo») no bloquea ni desbloquea la agenda de un profesional', async () => {
    const { cuentaId, profesionalId, ctx } = await escenario();
    const asesor = await crearUsuario(pg, cuentaId, 'Asesor Prueba', ['ASESOR']);
    const ctxAsesor = contextoDe(cuentaId, asesor);
    await assert.rejects(
      casos().crearBloqueo(ctxAsesor, { ...semanal, profesionalId }),
      (e: unknown) => e instanceof ErrorProhibido && /propia agenda/.test(e.message),
    );
    const ajeno = await casos().crearBloqueo(ctx, { ...semanal, profesionalId });
    await assert.rejects(casos().eliminarBloqueo(ctxAsesor, ajeno.id), ErrorProhibido);
    const quedan = await pg.query(`SELECT id FROM bloqueos_profesional WHERE profesional_id = $1`, [profesionalId]);
    assert.equal(quedan.rows.length, 1);
  });

  it('un Asesor que además tiene ficha de profesional bloquea solo la suya', async () => {
    const { cuentaId, profesionalId } = await escenario();
    const fila = await pg.query<{ usuario_id: string }>(`SELECT usuario_id FROM profesionales WHERE id = $1`, [profesionalId]);
    const usuario = fila.rows[0]!.usuario_id;
    await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = 'ASESOR'`, [usuario]);
    const otra = await crearProfesional(pg, cuentaId, 'Profesional Otra Prueba');
    const ctxPropio = contextoDe(cuentaId, usuario);
    const propio = await casos().crearBloqueo(ctxPropio, { ...semanal, profesionalId });
    assert.equal(propio.profesionalId, profesionalId);
    await assert.rejects(casos().crearBloqueo(ctxPropio, { ...semanal, profesionalId: otra }), ErrorProhibido);
  });

  for (const rol of ['RECEPCION', 'AUXILIAR', 'SUPERVISOR']) {
    it(`${rol} (Agenda «todos») bloquea la agenda de cualquier profesional`, async () => {
      const { cuentaId, profesionalId } = await escenario();
      const persona = await crearUsuario(pg, cuentaId, `${rol} Prueba`, [rol]);
      const creado = await casos().crearBloqueo(contextoDe(cuentaId, persona), { ...semanal, profesionalId });
      assert.equal(creado.profesionalId, profesionalId);
    });
  }

  it('quien no tiene el módulo Agenda no bloquea', async () => {
    const { cuentaId, profesionalId } = await escenario();
    const sinAgenda = await crearUsuario(pg, cuentaId, 'IA Prueba', ['IA']);
    await assert.rejects(casos().crearBloqueo(contextoDe(cuentaId, sinAgenda), { ...semanal, profesionalId }), ErrorProhibido);
  });
});

describe('AGENDA-CALENDARIO · fechas reales y tope de un bloqueo puntual', () => {
  const puntual = (inicio: string, fin: string) => ({ tipo: 'vacaciones', inicio, fin });
  const mensajeDe = (campo: string, texto: RegExp) => (e: unknown) =>
    e instanceof ErrorValidacion && e.detalles.some(d => d.campo === campo && texto.test(d.mensaje));

  it('un día que no existe (30 de febrero, 31 de abril) es 422 y no se corre al mes siguiente', async () => {
    const { profesionalId, ctx } = await escenario();
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, ...puntual('2026-02-30T10:00:00Z', '2026-02-30T11:00:00Z') }),
      mensajeDe('inicio', /no existe/),
    );
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, ...puntual('2026-04-30T10:00:00Z', '2026-04-31T11:00:00Z') }),
      mensajeDe('fin', /no existe/),
    );
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, ...puntual('2027-02-29T10:00:00Z', '2027-03-01T10:00:00Z') }),
      mensajeDe('inicio', /no existe/),
    );
    const bisiesto = await casos().crearBloqueo(ctx, { profesionalId, ...puntual('2028-02-29T10:00:00Z', '2028-02-29T11:00:00Z') });
    assert.equal(bisiesto.inicio, '2028-02-29T10:00:00.000Z');
    const filas = await pg.query(`SELECT id FROM bloqueos_profesional WHERE profesional_id = $1`, [profesionalId]);
    assert.equal(filas.rows.length, 1);
  });

  it('exige hora real y zona horaria; acepta el desfase del negocio y las milésimas', async () => {
    const { profesionalId, ctx } = await escenario();
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, ...puntual('2026-12-10T25:00:00Z', '2026-12-10T26:00:00Z') }),
      mensajeDe('inicio', /hora no existe/),
    );
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, ...puntual('2026-12-10T10:00:00', '2026-12-10T11:00:00') }),
      ErrorValidacion,
    );
    const conDesfase = await casos().crearBloqueo(ctx, { profesionalId, ...puntual('2026-12-10T08:00:00-05:00', '2026-12-10T09:00:00.000-05:00') });
    assert.equal(conDesfase.inicio, '2026-12-10T13:00:00.000Z');
    assert.equal(conDesfase.fin, '2026-12-10T14:00:00.000Z');
  });

  it(`dura como máximo ${DIAS_MAXIMOS_BLOQUEO_PUNTUAL} días: un bloqueo de 10 años es 422`, async () => {
    const { profesionalId, ctx } = await escenario();
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, ...puntual('2026-12-22T13:00:00Z', '2036-12-22T13:00:00Z') }),
      mensajeDe('fin', /como máximo/),
    );
    await assert.rejects(
      casos().crearBloqueo(ctx, { profesionalId, ...puntual('2026-12-22T13:00:00Z', '2027-12-23T13:00:01Z') }),
      mensajeDe('fin', /como máximo/),
    );
    const justo = await casos().crearBloqueo(ctx, { profesionalId, ...puntual('2026-12-22T13:00:00Z', '2027-12-23T13:00:00Z') });
    assert.equal(justo.fin, '2027-12-23T13:00:00.000Z');
  });
});
