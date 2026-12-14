import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { hoyColombia, sumarDias } from '../../contratos/src/index';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { CasosTareasContacto } from '../src/modulos/crm/casos-tareas-contacto';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import {
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  crearProfesional,
  crearLead,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Tareas con fecha por contacto (171): crear y cerrar desde la ficha, la lista «Para hoy» con vencidas y hoy según el
 * ámbito de quien mira, la tarea que deja una llamada «volver a llamar», y la tarea automática y la reincidencia de
 * quien no asistió a su cita. Con PostgreSQL real (PGlite) y las migraciones del migrador.
 */

let pg: PGlite;

function tareas(): CasosTareasContacto {
  const db = baseConTransaccion(pg);
  return new CasosTareasContacto(db as never, cifradorTransparente as never, new Auditor(db as never));
}

function crm(): CasosCrm {
  const db = baseConTransaccion(pg);
  return new CasosCrm(db as never, cifradorTransparente as never, { hash: (t: string) => t } as never, new Auditor(db as never));
}

async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const asesoraId = await crearUsuario(pg, cuentaId, 'Paola Asesora', ['ASESOR']);
  const otraId = await crearUsuario(pg, cuentaId, 'Laura Asesora', ['ASESOR']);
  const supervisoraId = await crearUsuario(pg, cuentaId, 'Coordinadora', ['SUPERVISOR']);
  const recepcionId = await crearUsuario(pg, cuentaId, 'Recepción', ['RECEPCION']);
  const profesionalId = await crearProfesional(pg, cuentaId);
  const clienteId = await crearCliente(pg, cuentaId);
  const leadId = await crearLead(pg, cuentaId);
  // El cliente llegó por un lead de la asesora: es suya con el ámbito «propios» de Clientes (`ambito-propios.ts`).
  await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [await crearLead(pg, cuentaId, clienteId), asesoraId]);
  return {
    cuentaId,
    asesoraId,
    otraId,
    supervisoraId,
    profesionalId,
    clienteId,
    leadId,
    asesora: contextoDe(cuentaId, asesoraId, 'user', 'Paola Asesora'),
    otra: contextoDe(cuentaId, otraId, 'user', 'Laura Asesora'),
    supervisora: contextoDe(cuentaId, supervisoraId, 'user', 'Coordinadora'),
    recepcion: contextoDe(cuentaId, recepcionId, 'user', 'Recepción'),
  };
}

const hoy = () => hoyColombia();

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('tareas con fecha en la ficha', () => {
  it('crea «llamar el jueves» de quien la crea, la ficha la muestra y al marcarla hecha queda quién y cuándo', async () => {
    const e = await escenario();
    const manana = sumarDias(hoy(), 1);
    const creada = await tareas().crear(e.asesora, 'lead', e.leadId, { titulo: '  Llamar   para confirmar ', fecha: manana, hora: '10:30' });
    assert.equal(creada.titulo, 'Llamar para confirmar');
    assert.equal(creada.fecha, manana);
    assert.equal(creada.hora, '10:30');
    assert.deepEqual(creada.responsable, { id: e.asesoraId, nombre: 'Paola Asesora' });
    assert.equal(creada.persona.tipo, 'lead');
    assert.equal(creada.estado, 'pendiente');
    assert.equal(creada.vencida, false);

    const hecha = await tareas().cambiar(e.asesora, 'lead', e.leadId, creada.id, { estado: 'hecha' });
    assert.equal(hecha.estado, 'hecha');
    assert.equal(hecha.cerradaPorNombre, 'Paola Asesora');
    assert.ok(hecha.cerradaEn);

    const ficha = await tareas().deLaPersona(e.asesora, 'lead', e.leadId);
    assert.deepEqual(ficha.tareas.map((t) => [t.id, t.estado]), [[creada.id, 'hecha']]);

    const reabierta = await tareas().cambiar(e.asesora, 'lead', e.leadId, creada.id, { estado: 'pendiente' });
    assert.equal(reabierta.cerradaEn, null);
  });

  it('no acepta un día pasado, una hora mal escrita ni un responsable que no es del equipo', async () => {
    const e = await escenario();
    await assert.rejects(tareas().crear(e.asesora, 'lead', e.leadId, { titulo: 'Llamar', fecha: sumarDias(hoy(), -1) }), ErrorValidacion);
    await assert.rejects(tareas().crear(e.asesora, 'lead', e.leadId, { titulo: 'Llamar', fecha: hoy(), hora: '25:00' }), ErrorValidacion);
    await assert.rejects(tareas().crear(e.asesora, 'lead', e.leadId, { titulo: '', fecha: hoy() }), ErrorValidacion);
    const ajena = await crearCuenta(pg);
    const deOtroNegocio = await crearUsuario(pg, ajena, 'Ajena', ['ASESOR']);
    await assert.rejects(tareas().crear(e.asesora, 'lead', e.leadId, { titulo: 'Llamar', fecha: hoy(), responsableId: deOtroNegocio }), ErrorValidacion);
    await assert.rejects(tareas().crear(e.asesora, 'lead', '00000000-0000-4000-8000-000000000000', { titulo: 'Llamar', fecha: hoy() }), ErrorNoEncontrado);
  });

  it('la tarea de un cliente solo la cambia quien tiene el módulo Clientes', async () => {
    const e = await escenario();
    const sinClientesId = await crearUsuario(pg, e.cuentaId, 'Sin Clientes', ['ETIQUETAS']);
    const tarea = await tareas().crear(e.asesora, 'cliente', e.clienteId, { titulo: 'Llamar', fecha: hoy() });
    // Sin el módulo: 403, como la guardia (no dice nada del cliente).
    await assert.rejects(tareas().cambiar(contextoDe(e.cuentaId, sinClientesId), 'cliente', e.clienteId, tarea.id, { estado: 'hecha' }), ErrorProhibido);
    // Otra asesora, con el módulo, sobre un cliente que no es suya: 404.
    await assert.rejects(tareas().cambiar(e.otra, 'cliente', e.clienteId, tarea.id, { estado: 'hecha' }), ErrorNoEncontrado);
    // Por la ruta del lead tampoco: la tarea tiene que ser de esa persona.
    await assert.rejects(tareas().cambiar(e.asesora, 'lead', e.leadId, tarea.id, { estado: 'hecha' }), ErrorNoEncontrado);
  });
});

describe('«Para hoy»', () => {
  it('trae vencidas y de hoy; la asesora ve las suyas y las sin responsable, la coordinación también las de las demás', async () => {
    const e = await escenario();
    const vencida = await tareas().crear(e.asesora, 'lead', e.leadId, { titulo: 'Vencida', fecha: hoy() });
    await pg.query(`UPDATE tareas_contacto SET fecha = fecha - 2 WHERE id = $1`, [vencida.id]);
    const deHoy = await tareas().crear(e.asesora, 'cliente', e.clienteId, { titulo: 'Hoy', fecha: hoy(), hora: '09:00' });
    const sinResponsable = await tareas().crear(e.otra, 'lead', e.leadId, { titulo: 'Del equipo', fecha: hoy(), responsableId: null });
    const deLaOtra = await tareas().crear(e.otra, 'lead', e.leadId, { titulo: 'De Laura', fecha: hoy() });
    await tareas().crear(e.asesora, 'lead', e.leadId, { titulo: 'Mañana', fecha: sumarDias(hoy(), 1) });

    const mia = await tareas().paraHoy(e.asesora, 'todas');
    assert.equal(mia.alcance, 'mias', 'sin ámbito «todos» no ve las de las demás aunque lo pida');
    assert.equal(mia.puedeVerTodas, false);
    assert.deepEqual(mia.vencidas.map((t) => t.id), [vencida.id]);
    assert.ok(mia.vencidas[0]!.vencida);
    assert.deepEqual(new Set(mia.deHoy.map((t) => t.id)), new Set([deHoy.id, sinResponsable.id]));

    const todas = await tareas().paraHoy(e.supervisora, 'todas');
    assert.equal(todas.alcance, 'todas');
    assert.ok(todas.deHoy.some((t) => t.id === deLaOtra.id));

    // Recepción tiene Clientes y no Leads: solo las tareas de clientes.
    const recepcion = await tareas().paraHoy(e.recepcion, 'todas');
    assert.ok(recepcion.deHoy.every((t) => t.persona.tipo === 'cliente'));
    assert.ok(recepcion.deHoy.some((t) => t.id === deHoy.id));
  });

  it('sin Leads ni Clientes, 403', async () => {
    const e = await escenario();
    const nadaId = await crearUsuario(pg, e.cuentaId, 'Sin módulos', []);
    await assert.rejects(tareas().paraHoy(contextoDe(e.cuentaId, nadaId), undefined), ErrorProhibido);
  });
});

describe('llamada «volver a llamar»', () => {
  it('registra la llamada y deja la tarea de llamar ese día, de quien la registró', async () => {
    const e = await escenario();
    const jueves = sumarDias(hoy(), 3);
    const llamada = await crm().registrarInteraccion(e.asesora, 'lead', e.leadId, {
      tipo: 'llamada_saliente',
      resultado: 'volver_a_llamar',
      nota: 'Pide que la llamen el jueves',
      volverEl: jueves,
    });
    assert.equal(llamada.resultado, 'volver_a_llamar');
    const ficha = await tareas().deLaPersona(e.asesora, 'lead', e.leadId);
    assert.equal(ficha.tareas.length, 1);
    assert.equal(ficha.tareas[0]!.origen, 'llamada');
    assert.equal(ficha.tareas[0]!.fecha, jueves);
    assert.equal(ficha.tareas[0]!.responsable?.id, e.asesoraId);
  });

  it('un día pasado no deja ni la llamada ni la tarea; el día solo va con «volver a llamar»', async () => {
    const e = await escenario();
    await assert.rejects(
      crm().registrarInteraccion(e.asesora, 'lead', e.leadId, { tipo: 'llamada_saliente', resultado: 'volver_a_llamar', volverEl: sumarDias(hoy(), -1) }),
      ErrorValidacion,
    );
    await assert.rejects(
      crm().registrarInteraccion(e.asesora, 'lead', e.leadId, { tipo: 'llamada_saliente', resultado: 'no_interesa', volverEl: hoy() }),
      ErrorValidacion,
    );
    const llamadas = await pg.query(`SELECT 1 FROM interacciones WHERE lead_id = $1`, [e.leadId]);
    assert.equal(llamadas.rowCount, 0);
    assert.equal((await tareas().deLaPersona(e.asesora, 'lead', e.leadId)).tareas.length, 0);
    const otra = await crm().registrarInteraccion(e.asesora, 'lead', e.leadId, { tipo: 'llamada_entrante', resultado: 'no_interesa' });
    assert.equal(otra.resultado, 'no_interesa');
  });
});

describe('no asistió', () => {
  it('al marcar la cita crea sola la tarea de llamar para la asesora del lead, una sola vez, y la cancela si se corrige', async () => {
    const e = await escenario();
    const leadDelCliente = await crearLead(pg, e.cuentaId, e.clienteId);
    await pg.query(`UPDATE leads SET asignado_a = $1 WHERE id = $2`, [e.asesoraId, leadDelCliente]);
    const citaId = await crearCitaDirecta(pg, {
      cuentaId: e.cuentaId,
      clienteId: e.clienteId,
      profesionalId: e.profesionalId,
      estado: 'confirmada_local',
      inicio: new Date(Date.now() - 2 * 3600_000).toISOString(),
    });

    await pg.query(`UPDATE citas SET estado = 'no_asistio' WHERE id = $1`, [citaId]);
    await pg.query(`UPDATE citas SET estado = 'no_asistio' WHERE id = $1`, [citaId]);
    let ficha = await tareas().deLaPersona(e.asesora, 'cliente', e.clienteId);
    assert.equal(ficha.tareas.length, 1);
    const tarea = ficha.tareas[0]!;
    assert.equal(tarea.origen, 'no_asistio');
    assert.equal(tarea.citaId, citaId);
    assert.equal(tarea.fecha, hoy());
    assert.equal(tarea.responsable?.id, e.asesoraId);
    assert.match(tarea.titulo, /^Llamar: no asistió a su cita del /);
    assert.ok((await tareas().paraHoy(e.asesora, undefined)).deHoy.some((t) => t.id === tarea.id));

    // Recepción la corrige: ya no hay a quién llamar por eso.
    await pg.query(`UPDATE citas SET estado = 'asistio' WHERE id = $1`, [citaId]);
    ficha = await tareas().deLaPersona(e.asesora, 'cliente', e.clienteId);
    assert.equal(ficha.tareas[0]!.estado, 'cancelada');
  });

  it('una cita de hace más de una semana no crea tarea; dos citas sin asistir marcan la reincidencia', async () => {
    const e = await escenario();
    // Su lead sin asesora (la regla de la 171 de abajo); la ficha la mira la coordinación, que ve todos los clientes.
    await pg.query(`UPDATE leads SET asignado_a = NULL WHERE cliente_id = $1`, [e.clienteId]);
    const vieja = await crearCitaDirecta(pg, {
      cuentaId: e.cuentaId,
      clienteId: e.clienteId,
      profesionalId: e.profesionalId,
      inicio: new Date(Date.now() - 20 * 86_400_000).toISOString(),
    });
    await pg.query(`UPDATE citas SET estado = 'no_asistio' WHERE id = $1`, [vieja]);
    let ficha = await tareas().deLaPersona(e.supervisora, 'cliente', e.clienteId);
    assert.equal(ficha.tareas.length, 0);
    assert.equal(ficha.noAsistio, 1);
    assert.equal(ficha.reincide, false);

    const nueva = await crearCitaDirecta(pg, {
      cuentaId: e.cuentaId,
      clienteId: e.clienteId,
      profesionalId: e.profesionalId,
      inicio: new Date(Date.now() - 3600_000).toISOString(),
      creadaPor: e.otraId,
    });
    await pg.query(`UPDATE citas SET estado = 'no_asistio' WHERE id = $1`, [nueva]);
    ficha = await tareas().deLaPersona(e.supervisora, 'cliente', e.clienteId);
    assert.equal(ficha.noAsistio, 2);
    assert.equal(ficha.reincide, true);
    // Sin asesora en un lead, la tarea queda de quien creó la cita.
    assert.equal(ficha.tareas[0]!.responsable?.id, e.otraId);
    assert.equal(ficha.tareas[0]!.noAsistio, 2);
  });
});
