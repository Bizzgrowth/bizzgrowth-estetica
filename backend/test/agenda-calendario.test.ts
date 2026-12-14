import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PERMISOS } from '../../contratos/src/permisos';
import { colorProfesional } from '../../contratos/src/index';
import { CasosCalendario, iniciales } from '../src/modulos/agenda/casos-calendario';
import { ControladorAgenda } from '../src/modulos/http/controladores';
import { FESTIVOS_NACIONALES } from '../src/modulos/protocolos/motor-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import {
  baseConTransaccion,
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
 * Calendario de la agenda, fase 1 (AGENDA-CALENDARIO): una sola
 * respuesta con profesionales, jornada, bloqueos, citas vivas, cierres de la
 * negocio, festivos y reservas de la IA. Lo que se prueba es lo que decidió el
 * usuario: rango de 14 días como mucho, cada profesional ve solo lo suyo,
 * sin canceladas ni liberadas, semanales expandidos, festivos, reservas de la
 * IA, nombre del cliente descifrado y la lectura en auditoría.
 */

let pg: PGlite;

/** «Cifra» anteponiendo `enc:`: así la prueba ve que el nombre sale descifrado y no tal cual de la base. */
const cifradorDePrueba = {
  cifrar: (texto: string) => `enc:${texto}`,
  descifrar: (texto: string) => texto.replace(/^enc:/u, ''),
  abrir: (texto: string | null) => (texto === null ? null : texto.replace(/^enc:/u, '')),
};

function casos(): CasosCalendario {
  const db = baseConTransaccion(pg);
  return new CasosCalendario(db as never, new Auditor(db as never), cifradorDePrueba as never);
}

// Semana del lunes 7 al domingo 13 de diciembre de 2026; el 8 es festivo nacional.
const LUNES = '2026-12-07';
const DOMINGO = '2026-12-13';
/** 10:00 del lunes en la zona del negocio (UTC−5). */
const LUNES_10 = '2026-12-07T15:00:00.000Z';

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
  const clienteId = await crearCliente(pg, cuentaId, { nombres: 'enc:Marta', primerApellido: 'enc:Gómez' });
  return { cuentaId, recepcion, profesionalA, otra, clienteId, ctx: contextoDe(cuentaId, recepcion) };
}

async function auditoriasDeCuenta(cuentaId: string, accion: string) {
  const filas = await pg.query<{ actor_id: string; recurso_id: string | null; despues: Record<string, unknown> }>(
    `SELECT actor_id, recurso_id, despues FROM auditoria WHERE cuenta_id = $1 AND accion = $2`,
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

describe('AGENDA-CALENDARIO · rango', () => {
  it('rechaza más de 14 días con 422 y acepta exactamente 14, contando el primero y el último', async () => {
    const { ctx } = await escenario();
    await assert.rejects(casos().calendario(ctx, { desde: LUNES, hasta: '2026-12-21' }), ErrorValidacion);
    const catorce = await casos().calendario(ctx, { desde: LUNES, hasta: '2026-12-20' });
    assert.equal(catorce.desde, LUNES);
    assert.equal(catorce.hasta, '2026-12-20');
  });

  it('rechaza fechas mal escritas, inexistentes o al revés', async () => {
    const { ctx } = await escenario();
    await assert.rejects(casos().calendario(ctx, { desde: '07-12-2026', hasta: DOMINGO }), ErrorValidacion);
    await assert.rejects(casos().calendario(ctx, { desde: '2026-02-30', hasta: '2026-03-02' }), ErrorValidacion);
    await assert.rejects(casos().calendario(ctx, { desde: DOMINGO, hasta: LUNES }), ErrorValidacion);
    await assert.rejects(casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO, profesionalId: 'no-es-uuid' }), ErrorValidacion);
  });
});

describe('AGENDA-CALENDARIO · ámbito «propios»', () => {
  it('el profesional solo recibe su columna y no puede pedir la de otro', async () => {
    const { cuentaId, profesionalA, otra, clienteId } = await escenario();
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: LUNES_10 });
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: otra, inicio: LUNES_10 });
    const usuarioProfesionalA = await usuarioDe(profesionalA);
    await asignarRol(usuarioProfesionalA, 'PROFESIONAL');
    const ctxProfesionalA = contextoDe(cuentaId, usuarioProfesionalA);

    const propio = await casos().calendario(ctxProfesionalA, { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(propio.profesionales.map(e => e.id), [profesionalA]);
    // El panel dice «Tu agenda» en vez de «Todos los profesionales».
    assert.equal(propio.soloPropia, true);
    assert.equal(propio.profesionales[0]!.citas.length, 1);

    await assert.rejects(casos().calendario(ctxProfesionalA, { desde: LUNES, hasta: DOMINGO, profesionalId: otra }), ErrorProhibido);
  });

  it('recepción (ámbito «todos») ve a todos y puede filtrar uno', async () => {
    const { profesionalA, otra, ctx } = await escenario();
    const todos = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(new Set(todos.profesionales.map(e => e.id)), new Set([profesionalA, otra]));
    const uno = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO, profesionalId: otra });
    assert.deepEqual(uno.profesionales.map(e => e.id), [otra]);
  });

  it('con rol PROFESIONAL y sin ficha de profesional no ve ninguna columna', async () => {
    const { cuentaId } = await escenario();
    const sinFicha = await crearUsuario(pg, cuentaId, 'Profesional sin ficha', ['PROFESIONAL']);
    const vista = await casos().calendario(contextoDe(cuentaId, sinFicha), { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(vista.profesionales, []);
  });

  it('la misma regla que GET /agenda/citas: con ficha de profesional y un rol que da toda la agenda, o solo ASESOR con ficha, ven a todos', async () => {
    const { cuentaId, profesionalA, otra } = await escenario();
    // Una cuenta, un rol: ya no hay PROFESIONAL + otro rol. Con ficha y RECEPCIÓN (cita:leer de todos), ve a todos.
    const usuarioProfesionalA = await usuarioDe(profesionalA);
    await asignarRol(usuarioProfesionalA, 'RECEPCION');
    const conOtroRol = await casos().calendario(contextoDe(cuentaId, usuarioProfesionalA), { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(new Set(conOtroRol.profesionales.map(e => e.id)), new Set([profesionalA, otra]));

    // Solo ASESOR, aunque tenga ficha de profesional: su «propios» no limita la agenda.
    const usuarioOtra = await usuarioDe(otra);
    await asignarRol(usuarioOtra, 'ASESOR');
    const soloAsesora = await casos().calendario(contextoDe(cuentaId, usuarioOtra), { desde: LUNES, hasta: DOMINGO, profesionalId: profesionalA });
    assert.deepEqual(soloAsesora.profesionales.map(e => e.id), [profesionalA]);
  });

  it('un profesional real con el usuario retirado no sale', async () => {
    const { profesionalA, otra, ctx } = await escenario();
    await pg.query(`UPDATE usuarios SET estado = 'retirado' WHERE id = $1`, [await usuarioDe(otra)]);
    const vista = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(vista.profesionales.map(e => e.id), [profesionalA]);
  });
});

describe('AGENDA-CALENDARIO · citas', () => {
  it('no devuelve canceladas ni liberadas, y el nombre del cliente sale descifrado', async () => {
    const { cuentaId, profesionalA, clienteId, ctx } = await escenario();
    const viva = await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: LUNES_10 });
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-07T16:00:00Z', estado: 'cancelada' });
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-07T17:00:00Z', estado: 'liberada' });
    // Fuera del rango: el domingo anterior.
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-06T15:00:00Z' });

    const vista = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO, profesionalId: profesionalA });
    const citas = vista.profesionales[0]!.citas;
    assert.deepEqual(citas.map(c => c.id), [viva]);
    assert.equal(citas[0]!.clienteNombre, 'Marta Gómez');
    assert.equal(citas[0]!.estado, 'propuesta');
    assert.equal(citas[0]!.inicio, LUNES_10);
    assert.equal(citas[0]!.llegadaEn, null);
    assert.equal(citas[0]!.atencionCerradaEn, null);
  });

  it('la lectura con citas queda en auditoría sin nombres; sin citas no se audita', async () => {
    const { cuentaId, recepcion, profesionalA, clienteId, ctx } = await escenario();
    await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    assert.equal((await auditoriasDeCuenta(cuentaId, 'agenda_calendario_leido')).length, 0);

    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: LUNES_10 });
    await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    const registros = await auditoriasDeCuenta(cuentaId, 'agenda_calendario_leido');
    assert.equal(registros.length, 1);
    assert.equal(registros[0]!.actor_id, recepcion);
    assert.equal(registros[0]!.despues.citas, 1);
    assert.equal(registros[0]!.despues.desde, LUNES);
    assert.ok(!JSON.stringify(registros[0]!.despues).includes('Marta'));
  });
});

describe('AGENDA-CALENDARIO · nombre del cliente solo con cliente:leer (protección de datos)', () => {
  /**
   * Dos clientes con cita el lunes con el profesional A: Marta (la de `escenario`) y
   * Lucía. Ver la cita (`cita:leer`) no es ver al cliente: el nombre va
   * solo si el ámbito de `cliente:leer` del rol lo cubre; si no, `null`.
   */
  async function dosClientes() {
    const base = await escenario();
    const lucia = await crearCliente(pg, base.cuentaId, { nombres: 'enc:Lucía', primerApellido: 'enc:Rojas', telefono: '+573001119999' });
    const citaMarta = await crearCitaDirecta(pg, { cuentaId: base.cuentaId, clienteId: base.clienteId, profesionalId: base.profesionalA, inicio: LUNES_10 });
    const citaLucia = await crearCitaDirecta(pg, { cuentaId: base.cuentaId, clienteId: lucia, profesionalId: base.profesionalA, inicio: '2026-12-07T16:00:00Z' });
    return { ...base, lucia, citaMarta, citaLucia };
  }

  async function nombresQueVe(ctx: ReturnType<typeof contextoDe>): Promise<Map<string, string | null>> {
    const vista = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    return new Map(vista.profesionales.flatMap(e => e.citas).map(c => [c.id, c.clienteNombre]));
  }

  it('PROFESIONAL: en su columna todas son sus clientes y ve el nombre', async () => {
    const m = await dosClientes();
    const usuarioProfesionalA = await usuarioDe(m.profesionalA);
    await asignarRol(usuarioProfesionalA, 'PROFESIONAL');
    const nombres = await nombresQueVe(contextoDe(m.cuentaId, usuarioProfesionalA));
    assert.equal(nombres.get(m.citaMarta), 'Marta Gómez');
    assert.equal(nombres.get(m.citaLucia), 'Lucía Rojas');
  });

  it('AUXILIAR: ve todas las citas (cita:leer «todos») pero solo el nombre de sus clientes (cliente:leer «propios»)', async () => {
    const m = await dosClientes();
    const auxiliar = await crearUsuario(pg, m.cuentaId, 'Auxiliar Prueba', ['AUXILIAR']);
    const antes = await nombresQueVe(contextoDe(m.cuentaId, auxiliar));
    assert.equal(antes.size, 2, 've las dos citas');
    assert.equal(antes.get(m.citaMarta), null);
    assert.equal(antes.get(m.citaLucia), null);

    // Emitió la orden de servicio de Marta: Marta pasa a ser suya.
    await pg.query(
      `INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado, emitida_en, emitida_por)
       VALUES ($1, $2, $3, $4, 'emitida', now(), $5)`,
      [randomUUID(), m.cuentaId, m.clienteId, m.profesionalA, auxiliar],
    );
    const despues = await nombresQueVe(contextoDe(m.cuentaId, auxiliar));
    assert.equal(despues.get(m.citaMarta), 'Marta Gómez');
    assert.equal(despues.get(m.citaLucia), null);
  });

  it('ASESOR: ve la agenda de todos, pero el nombre solo de los clientes que agendó o de sus leads', async () => {
    const m = await dosClientes();
    const asesora = await crearUsuario(pg, m.cuentaId, 'Asesora Prueba', ['ASESOR']);
    const sinNada = await nombresQueVe(contextoDe(m.cuentaId, asesora));
    assert.equal(sinNada.get(m.citaMarta), null);
    assert.equal(sinNada.get(m.citaLucia), null);

    // Ella agendó la cita de Marta; Lucía viene de un lead que tiene asignado.
    await pg.query(`UPDATE citas SET creada_por = $2 WHERE id = $1`, [m.citaMarta, asesora]);
    const lead = await crearLead(pg, m.cuentaId, m.lucia);
    await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [lead, asesora]);
    const suyas = await nombresQueVe(contextoDe(m.cuentaId, asesora));
    assert.equal(suyas.get(m.citaMarta), 'Marta Gómez');
    assert.equal(suyas.get(m.citaLucia), 'Lucía Rojas');

    // Otra asesora, sin relación con ninguna, sigue sin ver nombres.
    const otra = await crearUsuario(pg, m.cuentaId, 'Otra Asesora', ['ASESOR']);
    const deOtra = await nombresQueVe(contextoDe(m.cuentaId, otra));
    assert.deepEqual([...deOtra.values()], [null, null]);
    // Y la cita dice por qué: es de otra persona del equipo (el panel pinta «Cliente de otra asesora»).
    const vista = await casos().calendario(contextoDe(m.cuentaId, otra), { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(vista.profesionales.flatMap(e => e.citas).map(c => c.sinNombre), ['otra_persona', 'otra_persona']);
    assert.equal(vista.soloPropia, undefined, 'la asesora ve la agenda de todos');
    // La suya va con nombre y sin la marca.
    const propia = await casos().calendario(contextoDe(m.cuentaId, asesora), { desde: LUNES, hasta: DOMINGO });
    assert.equal(propia.profesionales.flatMap(e => e.citas).find(c => c.id === m.citaMarta)?.sinNombre, undefined);
  });

  it('AUXILIAR sin el cliente: «sin_permiso» (puede ver la cita, no a ella)', async () => {
    const m = await dosClientes();
    const auxiliar = await crearUsuario(pg, m.cuentaId, 'Auxiliar Dos', ['AUXILIAR']);
    const vista = await casos().calendario(contextoDe(m.cuentaId, auxiliar), { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(vista.profesionales.flatMap(e => e.citas).map(c => c.sinNombre), ['sin_permiso', 'sin_permiso']);
  });

  it('admin: el de plataforma y el rol de negocio ADMIN (ámbito «todos») ven todos los nombres', async () => {
    const m = await dosClientes();
    const plataforma = await nombresQueVe(contextoDe(m.cuentaId, randomUUID(), 'admin'));
    assert.equal(plataforma.get(m.citaMarta), 'Marta Gómez');
    assert.equal(plataforma.get(m.citaLucia), 'Lucía Rojas');

    const admin = await crearUsuario(pg, m.cuentaId, 'Admin Prueba', ['ADMIN']);
    const negocioRol = await nombresQueVe(contextoDe(m.cuentaId, admin));
    assert.equal(negocioRol.get(m.citaMarta), 'Marta Gómez');
    assert.equal(negocioRol.get(m.citaLucia), 'Lucía Rojas');
  });

  it('el nombre que no se puede ver no se descifra, y la auditoría dice cuántas citas llevaron nombre', async () => {
    const m = await dosClientes();
    const auxiliar = await crearUsuario(pg, m.cuentaId, 'Auxiliar Prueba', ['AUXILIAR']);
    const abiertos: (string | null)[] = [];
    const db = baseConTransaccion(pg);
    const espia = { ...cifradorDePrueba, abrir: (texto: string | null) => (abiertos.push(texto), cifradorDePrueba.abrir(texto)) };
    const vista = await new CasosCalendario(db as never, new Auditor(db as never), espia as never).calendario(contextoDe(m.cuentaId, auxiliar), {
      desde: LUNES,
      hasta: DOMINGO,
    });
    assert.equal(vista.profesionales.flatMap(e => e.citas).length, 2);
    assert.deepEqual(abiertos, []);
    const registro = (await auditoriasDeCuenta(m.cuentaId, 'agenda_calendario_leido')).find(r => r.actor_id === auxiliar);
    assert.equal(registro?.despues.nombresClientes, 'propias');
    assert.equal(registro?.despues.citasConNombre, 0);
  });
});

describe('AGENDA-CALENDARIO · bloqueos, festivos y reservas de la IA', () => {
  it('un bloqueo semanal se repite en cada día del rango que le toca, con el id de la regla', async () => {
    const { cuentaId, profesionalA, ctx } = await escenario();
    const almuerzo = randomUUID();
    await pg.query(
      `INSERT INTO bloqueos_profesional (id, cuenta_id, profesional_id, clase, dia_semana, hora_inicio, hora_fin, tipo, motivo)
       VALUES ($1, $2, $3, 'semanal', 1, '12:00', '13:00', 'almuerzo', NULL)`,
      [almuerzo, cuentaId, profesionalA],
    );
    const congreso = randomUUID();
    await pg.query(
      `INSERT INTO bloqueos_profesional (id, cuenta_id, profesional_id, clase, inicio, fin, tipo, motivo)
       VALUES ($1, $2, $3, 'puntual', '2026-12-10T13:00:00Z', '2026-12-11T23:00:00Z', 'congreso', 'Congreso de dermatología')`,
      [congreso, cuentaId, profesionalA],
    );

    // Dos semanas: dos lunes.
    const vista = await casos().calendario(ctx, { desde: LUNES, hasta: '2026-12-20', profesionalId: profesionalA });
    const bloqueos = vista.profesionales[0]!.bloqueos;
    const almuerzos = bloqueos.filter(b => b.id === almuerzo);
    assert.deepEqual(
      almuerzos.map(b => [b.inicio, b.fin]),
      [
        ['2026-12-07T17:00:00.000Z', '2026-12-07T18:00:00.000Z'],
        ['2026-12-14T17:00:00.000Z', '2026-12-14T18:00:00.000Z'],
      ],
    );
    assert.ok(almuerzos.every(b => b.tipo === 'almuerzo' && b.origen === 'profesional'));
    const puntual = bloqueos.find(b => b.id === congreso);
    assert.equal(puntual?.inicio, '2026-12-10T13:00:00.000Z');
    assert.equal(puntual?.motivo, 'Congreso de dermatología');
  });

  it('los festivos nacionales y los cierres del negocio van en bloqueosNegocio', async () => {
    assert.ok(FESTIVOS_NACIONALES.has('2026-12-08'), 'la lista nacional trae el 8 de diciembre de 2026');
    const { cuentaId, ctx } = await escenario();
    await pg.query(
      `INSERT INTO agenda_ia_bloqueos (id, cuenta_id, fecha, tipo, motivo) VALUES ($1, $2, '2026-12-10', 'cierre', 'Inventario')`,
      [randomUUID(), cuentaId],
    );
    await pg.query(
      `INSERT INTO agenda_ia_bloqueos (id, cuenta_id, fecha, desde, hasta, tipo) VALUES ($1, $2, '2026-12-11', '14:00', '16:00', 'bloqueo')`,
      [randomUUID(), cuentaId],
    );

    const vista = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    const festivos = vista.bloqueosNegocio.filter(b => b.origen === 'festivo');
    const esperados = [...FESTIVOS_NACIONALES].filter(dia => dia >= LUNES && dia <= DOMINGO);
    assert.equal(festivos.length, esperados.length);
    const ocho = festivos.find(b => b.inicio === '2026-12-08T05:00:00.000Z');
    assert.equal(ocho?.fin, '2026-12-09T05:00:00.000Z');
    assert.equal(ocho?.id, null);
    assert.equal(ocho?.tipo, 'festivo');

    const negocio = vista.bloqueosNegocio.filter(b => b.origen === 'negocio');
    assert.deepEqual(
      negocio.map(b => [b.tipo, b.inicio, b.fin]),
      [
        ['cierre', '2026-12-10T05:00:00.000Z', '2026-12-11T05:00:00.000Z'],
        ['bloqueo', '2026-12-11T19:00:00.000Z', '2026-12-11T21:00:00.000Z'],
      ],
    );
  });

  it('las reservas de la IA que ocupan cupo salen; las liberadas y rechazadas no', async () => {
    const { cuentaId, ctx } = await escenario();
    const reserva = async (estado: string, inicio: string) => {
      const id = randomUUID();
      await pg.query(
        `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, idempotencia)
         VALUES ($1, $2, $3::timestamptz, $3::timestamptz + interval '1 hour', $4, '123', $5)`,
        [id, cuentaId, inicio, estado, `prueba-${id}`],
      );
      return id;
    };
    const apartada = await reserva('apartada', '2026-12-09T14:00:00Z');
    const confirmada = await reserva('confirmada', '2026-12-09T16:00:00Z');
    await reserva('liberada', '2026-12-09T18:00:00Z');
    await reserva('rechazada', '2026-12-09T19:00:00Z');
    await reserva('apartada', '2026-12-20T14:00:00Z'); // fuera del rango

    const vista = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(vista.reservasIa.map(r => [r.id, r.estado]), [
      [apartada, 'apartada'],
      [confirmada, 'confirmada'],
    ]);
  });
});

describe('AGENDA-CALENDARIO · columnas', () => {
  it('cada profesional trae color calculado, iniciales, foto e intervalo (30)', async () => {
    const { cuentaId, profesionalA, otra, ctx } = await escenario();
    const vista = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    const columnaProfesionalA = vista.profesionales.find(e => e.id === profesionalA)!;
    const columnaOtra = vista.profesionales.find(e => e.id === otra)!;
    assert.equal(columnaProfesionalA.intervaloMinutos, 30);
    assert.equal(columnaOtra.intervaloMinutos, 30);
    assert.equal(columnaProfesionalA.color, colorProfesional(profesionalA));
    assert.equal(columnaProfesionalA.iniciales, 'MP');
    assert.equal(columnaProfesionalA.foto, null);
    assert.equal(columnaProfesionalA.nombre, 'Marcos Prueba');
  });

  it('las iniciales saltan el tratamiento y toman el último apellido', () => {
    assert.equal(iniciales('Ana Pérez'), 'AP');
    assert.equal(iniciales('Dr Andrés Felipe Gómez'), 'AG');
    assert.equal(iniciales('Prof. Ana Pérez'), 'AP');
    assert.equal(iniciales('Ing. Luis Mora'), 'LM');
    assert.equal(iniciales('Laura'), 'L');
    // Los signos no dan iniciales: «Profesional Laura (demo)» no es «L(».
    assert.equal(iniciales('Profesional Laura (demo)'), 'L');
    assert.equal(iniciales('Marcela Ruiz [EJEMPLO]'), 'MR');
  });

  it('los profesionales de demostración no salen: la agenda y «Horario de los profesionales» muestran los mismos', async () => {
    const { cuentaId, profesionalA, otra, ctx } = await escenario();
    await pg.query(`UPDATE profesionales SET es_demo = true, usuario_id = NULL WHERE id = $1`, [otra]);
    const vista = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(vista.profesionales.map(e => e.id), [profesionalA]);
    assert.ok(cuentaId);
  });

  it('la rejilla va de la primera franja a la última, 07:00–18:00 sin franjas, y se amplía para una cita fuera de jornada', async () => {
    const { cuentaId, profesionalA, clienteId, ctx } = await escenario();
    const sinFranjas = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(sinFranjas.horario, { inicio: '07:00', fin: '18:00' });

    await pg.query(
      `INSERT INTO disponibilidad (id, cuenta_id, profesional_id, dia_semana, hora_inicio, hora_fin) VALUES
         ($1, $3, $4, 1, '08:30', '12:00'), ($2, $3, $4, 2, '14:00', '17:30')`,
      [randomUUID(), randomUUID(), cuentaId, profesionalA],
    );
    const conFranjas = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(conFranjas.horario, { inicio: '08:00', fin: '18:00' });
    assert.deepEqual(
      conFranjas.profesionales.find(e => e.id === profesionalA)!.franjas,
      [
        { diaSemana: 1, horaInicio: '08:30', horaFin: '12:00' },
        { diaSemana: 2, horaInicio: '14:00', horaFin: '17:30' },
      ],
    );

    // 18:30 a 19:00 del negocio: fuera de la jornada, pero tiene que verse.
    await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesionalA, inicio: '2026-12-07T23:30:00Z' });
    const conCitaTarde = await casos().calendario(ctx, { desde: LUNES, hasta: DOMINGO });
    assert.deepEqual(conCitaTarde.horario, { inicio: '08:00', fin: '19:00' });
  });
});

describe('AGENDA-CALENDARIO · rutas', () => {
  function rutas(): Map<string, string | undefined> {
    const salida = new Map<string, string | undefined>();
    const prototipo = ControladorAgenda.prototype as unknown as Record<string, unknown>;
    for (const propiedad of Object.getOwnPropertyNames(prototipo)) {
      const manejador = prototipo[propiedad];
      if (propiedad === 'constructor' || typeof manejador !== 'function') continue;
      const camino = Reflect.getMetadata(PATH_METADATA, manejador) as string | undefined;
      if (camino === undefined) continue;
      const metodo = RequestMethod[Reflect.getMetadata(METHOD_METADATA, manejador) as RequestMethod];
      salida.set(`${metodo} /api/agenda/${camino}`, Reflect.getMetadata(PERMISO, manejador) as string | undefined);
    }
    return salida;
  }

  const ESPERADAS: [string, string][] = [
    ['GET /api/agenda/calendario', 'cita:leer'],
    ['POST /api/agenda/citas/validar', 'cita:leer'],
    ['PATCH /api/agenda/citas/:id', 'cita:leer'],
    ['POST /api/agenda/citas/:id/cerrar-atencion', 'cita:leer'],
    ['GET /api/agenda/bloqueos', 'cita:leer'],
    // Bloquear la agenda de un profesional es parte del módulo Agenda, como su horario (un permiso por módulo).
    ['POST /api/agenda/bloqueos', 'cita:leer'],
    ['DELETE /api/agenda/bloqueos/:id', 'cita:leer'],
  ];

  for (const [ruta, permiso] of ESPERADAS) {
    it(`${ruta} exige ${permiso}`, () => {
      assert.equal(rutas().get(ruta), permiso);
      assert.ok((PERMISOS as readonly string[]).includes(permiso));
    });
  }
});
