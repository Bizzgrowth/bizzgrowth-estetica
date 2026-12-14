import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosAgenda } from '../src/modulos/agenda/casos-agenda';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import {
  auditoriaDe,
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCuenta,
  crearProfesional,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * AGENDA-CALENDARIO, punto 8: al crear, validar sin guardar y
 * reprogramar, el backend comprueba el cruce con otra cita del profesional.
 * Y el ámbito «propios» del rol PROFESIONAL al listar citas. Todo contra
 * PostgreSQL de verdad (PGlite).
 *
 * cuando el personal agenda o
 * reprograma a mano, lo único que se impide es agendar a un profesional que
 * ya está ocupado (otra cita que se cruza), con 422 `regla_negocio` «Ese
 * horario ya está ocupado.». Estas pruebas antes fijaban que la jornada (con
 * la hora de desborde), los bloqueos propios del profesional (almuerzo,
 * congreso) rechazaban la cita; ahora fijan que se
 * crea y se mueve igual, y que el cruce se sigue rechazando. Los festivos y
 * los bloqueos de la agenda de la IA (`agenda_ia_bloqueos`) ya no contaban
 * desde la corrección del PR #1.
 *
 * Fechas de 2027 en hora del negocio (lejos de hoy, para que «no mover al
 * pasado» no interfiera): miércoles 3 y jueves 4 de marzo, hábiles; viernes 5
 * de marzo con cierre del negocio en la agenda de la IA; viernes 1 de enero,
 * festivo; sábado 6 de marzo, sin jornada. Datos inventados ([EJEMPLO]).
 */

const b = (fecha: string, hora: string) => new Date(`${fecha}T${hora}:00-05:00`).toISOString();
const MIERCOLES = '2027-03-03';
const JUEVES = '2027-03-04';

let pg: PGlite;
let telefonos = 0;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

interface Montaje {
  cuentaId: string;
  asesora: string;
  profesionalId: string;
  clienteId: string;
  agenda: CasosAgenda;
  ctx: ReturnType<typeof contextoDe>;
}

/** Cuenta con un profesional de lunes a viernes 08:00–12:00 y 14:00–18:00. */
async function montar(opciones: { sinJornada?: boolean } = {}): Promise<Montaje> {
  const cuentaId = await crearCuenta(pg);
  const asesora = await crearUsuario(pg, cuentaId, '[EJEMPLO] Asesora', ['ASESOR']);
  const profesionalId = await crearProfesional(pg, cuentaId, '[EJEMPLO] Profesional Agenda');
  if (!opciones.sinJornada) await jornada(cuentaId, profesionalId);
  telefonos += 1;
  const clienteId = await crearCliente(pg, cuentaId, { nombres: '[EJEMPLO] Cliente', telefono: `+5731600${String(telefonos).padStart(5, '0')}` });
  // La asesora tiene Clientes y Agenda con «lo suyo»: el cliente es suya porque ella la creó.
  await pg.query(`UPDATE clientes SET creado_por = $1 WHERE id = $2`, [asesora, clienteId]);
  const db = baseConTransaccion(pg);
  const agenda = new CasosAgenda(db as never, new Auditor(db as never), cifradorTransparente as never);
  return { cuentaId, asesora, profesionalId, clienteId, agenda, ctx: contextoDe(cuentaId, asesora) };
}

async function jornada(cuentaId: string, profesionalId: string): Promise<void> {
  for (const dia of [1, 2, 3, 4, 5]) {
    for (const [desde, hasta] of [['08:00', '12:00'], ['14:00', '18:00']] as const) {
      await pg.query(
        `INSERT INTO disponibilidad (id, cuenta_id, profesional_id, dia_semana, hora_inicio, hora_fin, tipo) VALUES ($1,$2,$3,$4,$5,$6,'habitual')`,
        [randomUUID(), cuentaId, profesionalId, dia, desde, hasta],
      );
    }
  }
}

function cuerpo(m: Montaje, inicio: string, minutos = 30, profesionalId = m.profesionalId) {
  return {
    clienteId: m.clienteId,
    profesionalId,
    tipo: 'asesoria',
    motivo: '[EJEMPLO] Asesoría',
    inicio,
    fin: new Date(Date.parse(inicio) + minutos * 60_000).toISOString(),
  };
}

/** Un cruce: 422 `regla_negocio` («Ese horario ya está ocupado»), con el detalle que cumple el patrón. */
async function rechazaCruce(promesa: Promise<unknown>, patron: RegExp = /ya está ocupado en ese horario/): Promise<void> {
  await assert.rejects(promesa, (error: unknown) => {
    assert.ok(error instanceof ErrorReglaNegocio, `se esperaba ErrorReglaNegocio y llegó ${String(error)}`);
    assert.equal(error.codigo, 'regla_negocio');
    assert.equal(error.estadoHttp, 422);
    assert.equal(error.message, 'Ese horario ya está ocupado.');
    assert.match(error.detalles[0]?.mensaje ?? '', patron);
    return true;
  });
}

/** Un bloqueo de la agenda de la IA (042): día entero si no hay horas. */
async function bloqueoIa(cuentaId: string, fecha: string, desde: string | null = null, hasta: string | null = null): Promise<void> {
  await pg.query(
    `INSERT INTO agenda_ia_bloqueos (id, cuenta_id, fecha, desde, hasta, tipo, motivo) VALUES ($1, $2, $3, $4, $5, $6, '[EJEMPLO] Bloqueo de la IA')`,
    [randomUUID(), cuentaId, fecha, desde, hasta, desde ? 'bloqueo' : 'cierre'],
  );
}

/** Falla con 422 (`ErrorValidacion`) y un mensaje que cumple el patrón. */
async function rechaza422(promesa: Promise<unknown>, patron: RegExp): Promise<void> {
  await assert.rejects(promesa, (error: unknown) => {
    assert.ok(error instanceof ErrorValidacion, `se esperaba ErrorValidacion y llegó ${String(error)}`);
    assert.equal(error.estadoHttp, 422);
    assert.match(error.message, patron);
    return true;
  });
}

async function contarCitas(cuentaId: string): Promise<number> {
  return (await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM citas WHERE cuenta_id = $1`, [cuentaId])).rows[0]!.n;
}

describe('crearCita · validación de agenda', () => {
  it('crea dentro de la jornada; la misma hora otra vez es un cruce (422 regla_negocio, como antes del PR)', async () => {
    const m = await montar();
    const cita = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    assert.equal(cita.inicio, b(MIERCOLES, '09:00'));
    await rechazaCruce(m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:15'))));
    assert.equal(await contarCitas(m.cuentaId), 1);
  });

  it('fuera de la jornada, un día sin jornada y antes de «llenar el día desde» se crea igual; el cruce se sigue rechazando', async () => {
    const m = await montar();
    await pg.query(`UPDATE profesionales SET preferencias_agenda = '{"llenarDesde":"10:00"}' WHERE id = $1`, [m.profesionalId]);
    // Entre las dos franjas (12:00–14:00), un sábado sin jornada, antes de «llenar el día desde» las 10:00 y de noche.
    for (const inicio of [b(MIERCOLES, '12:30'), b('2027-03-06', '09:00'), b(MIERCOLES, '08:00'), b(MIERCOLES, '20:00')]) {
      const cita = await m.agenda.crearCita(m.ctx, cuerpo(m, inicio));
      assert.equal(cita.inicio, inicio);
    }
    // Cabe (a mano se puede), pero quien agenda lo ve: el aviso amarillo dice que ese día no atiende.
    assert.deepEqual(
      await m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b('2027-03-06', '18:00'), fin: b('2027-03-06', '18:30') }),
      {
        valida: true,
        motivo: null,
        mensaje: null,
        aviso: 'Fuera del horario de [EJEMPLO] Profesional Agenda: los sábados no atiende. Se puede agendar igual: confírmalo con el profesional.',
      },
    );
    // Entre las dos franjas del miércoles, con el horario de ese día; dentro de la jornada, sin aviso.
    const almuerzo = await m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b(MIERCOLES, '13:30'), fin: b(MIERCOLES, '13:45') });
    assert.match(almuerzo.aviso ?? '', /^Fuera del horario de \[EJEMPLO\] Profesional Agenda: ese día atiende de /);
    assert.equal(almuerzo.valida, true);
    await rechazaCruce(m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '12:45'))));
    assert.equal(await contarCitas(m.cuentaId), 4);
  });

  it('encima de un almuerzo semanal o de un congreso del profesional se crea igual; el cruce se sigue rechazando', async () => {
    const m = await montar();
    await pg.query(
      `INSERT INTO bloqueos_profesional (id, cuenta_id, profesional_id, clase, dia_semana, hora_inicio, hora_fin, tipo)
       VALUES ($1, $2, $3, 'semanal', 3, '11:00', '12:00', 'almuerzo')`,
      [randomUUID(), m.cuentaId, m.profesionalId],
    );
    await pg.query(
      `INSERT INTO bloqueos_profesional (id, cuenta_id, profesional_id, clase, inicio, fin, tipo, motivo)
       VALUES ($1, $2, $3, 'puntual', $4, $5, 'congreso', '[EJEMPLO] Congreso')`,
      [randomUUID(), m.cuentaId, m.profesionalId, b(JUEVES, '00:00'), b('2027-03-05', '00:00')],
    );
    const enAlmuerzo = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '11:30')));
    assert.equal(enAlmuerzo.inicio, b(MIERCOLES, '11:30'));
    const enCongreso = await m.agenda.crearCita(m.ctx, cuerpo(m, b(JUEVES, '09:00')));
    assert.equal(enCongreso.inicio, b(JUEVES, '09:00'));
    // Validar sin guardar avisa del bloqueo (sin el motivo), pero la cita cabe.
    assert.deepEqual(
      await m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b(MIERCOLES, '11:00'), fin: b(MIERCOLES, '11:30') }),
      {
        valida: true,
        motivo: null,
        mensaje: null,
        aviso: 'Ese horario está bloqueado en la agenda del profesional (almuerzo). Se puede agendar igual: confírmalo con el profesional.',
      },
    );
    const congreso = await m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b(JUEVES, '15:00'), fin: b(JUEVES, '15:30') });
    assert.equal(congreso.valida, true);
    assert.match(congreso.aviso ?? '', /\(congreso\)/u);
    assert.doesNotMatch(congreso.aviso ?? '', /EJEMPLO/u);
    // Fuera del bloqueo no hay aviso.
    assert.deepEqual(
      await m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b(MIERCOLES, '14:00'), fin: b(MIERCOLES, '14:30') }),
      { valida: true, motivo: null, mensaje: null },
    );
    // Encima de la cita del almuerzo: cruce, y el mensaje habla de «ocupado», no del almuerzo.
    await rechazaCruce(m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '11:45'))));
    assert.equal(await contarCitas(m.cuentaId), 2);
  });

  it('en un festivo y en un día o franja bloqueados en la agenda de la IA se crea igual; el cruce se sigue rechazando', async () => {
    const m = await montar();
    await bloqueoIa(m.cuentaId, '2027-03-05');
    await bloqueoIa(m.cuentaId, MIERCOLES, '09:00', '11:00');
    const festivo = await m.agenda.crearCita(m.ctx, cuerpo(m, b('2027-01-01', '09:00')));
    assert.equal(festivo.inicio, b('2027-01-01', '09:00'));
    const cierreIa = await m.agenda.crearCita(m.ctx, cuerpo(m, b('2027-03-05', '09:00')));
    assert.equal(cierreIa.inicio, b('2027-03-05', '09:00'));
    const franjaIa = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:30')));
    assert.equal(franjaIa.inicio, b(MIERCOLES, '09:30'));
    assert.deepEqual(
      await m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b('2027-01-01', '10:00'), fin: b('2027-01-01', '10:30') }),
      { valida: true, motivo: null, mensaje: null },
    );
    // El mismo festivo, a la misma hora: cruce.
    await rechazaCruce(m.agenda.crearCita(m.ctx, cuerpo(m, b('2027-01-01', '09:00'))));
    assert.equal(await contarCitas(m.cuentaId), 3);
  });

  it('sin jornada cargada tampoco se rechaza por horario, pero sí por cruce', async () => {
    const m = await montar({ sinJornada: true });
    await m.agenda.crearCita(m.ctx, cuerpo(m, b('2027-03-06', '20:00')));
    await rechazaCruce(m.agenda.crearCita(m.ctx, cuerpo(m, b('2027-03-06', '20:00'))));
  });
});

describe('validarCita · la misma regla sin guardar', () => {
  it('dice si cabe y por qué no, sin escribir nada', async () => {
    const m = await montar();
    await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    const antes = await contarCitas(m.cuentaId);
    const cruce = await m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b(MIERCOLES, '09:00'), fin: b(MIERCOLES, '09:30') });
    assert.deepEqual(cruce, { valida: false, motivo: 'cruce_cita', mensaje: 'El profesional ya está ocupado en ese horario.' });
    const libre = await m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b(MIERCOLES, '09:30'), fin: b(MIERCOLES, '10:30') });
    assert.deepEqual(libre, { valida: true, motivo: null, mensaje: null });
    assert.equal(await contarCitas(m.cuentaId), antes);
  });

  it('con citaId, la propia cita no cuenta como cruce', async () => {
    const m = await montar();
    const cita = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    const r = await m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b(MIERCOLES, '09:15'), fin: b(MIERCOLES, '09:45'), citaId: cita.id });
    assert.equal(r.valida, true);
  });

  it('un cuerpo mal formado es un 422 de validación, no «no válida»', async () => {
    const m = await montar();
    await assert.rejects(m.agenda.validarCita(m.ctx, { profesionalId: 'x', inicio: b(MIERCOLES, '09:00'), fin: b(MIERCOLES, '09:30') }), ErrorValidacion);
    await assert.rejects(
      m.agenda.validarCita(m.ctx, { profesionalId: m.profesionalId, inicio: b(MIERCOLES, '09:30'), fin: b(MIERCOLES, '09:00') }),
      ErrorValidacion,
    );
  });
});

describe('reprogramarCita', () => {
  it('mueve la cita a un hueco libre, lo audita y recepción recibe el aviso de reagendada', async () => {
    const m = await montar();
    const cita = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    const movida = await m.agenda.reprogramarCita(m.ctx, cita.id, { inicio: b(JUEVES, '15:00'), fin: b(JUEVES, '16:00') });
    assert.equal(movida.inicio, b(JUEVES, '15:00'));
    assert.equal(movida.fin, b(JUEVES, '16:00'));
    assert.equal(movida.estado, 'propuesta', 'mover no cambia el estado');
    const auditoria = (await auditoriaDe(pg, 'cita_reprogramada')).filter(a => a.recurso_id === cita.id);
    assert.equal(auditoria.length, 1);
    assert.equal(auditoria[0]!.antes.inicio, b(MIERCOLES, '09:00'));
    assert.equal(auditoria[0]!.despues.inicio, b(JUEVES, '15:00'));
    const avisos = await pg.query(`SELECT 1 FROM avisos_agenda WHERE cita_id = $1 AND evento = 'cita_reagendada'`, [cita.id]);
    assert.equal(avisos.rows.length, 1);
  });

  it('se puede correr unos minutos sobre su propia hora; no sobre la de otra cita', async () => {
    const m = await montar();
    const primera = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '10:00')));
    await m.agenda.reprogramarCita(m.ctx, primera.id, { inicio: b(MIERCOLES, '09:15'), fin: b(MIERCOLES, '09:45') });
    await rechazaCruce(m.agenda.reprogramarCita(m.ctx, primera.id, { inicio: b(MIERCOLES, '09:45'), fin: b(MIERCOLES, '10:15') }));
  });

  it('se mueve a un festivo y a un día bloqueado en la agenda de la IA; no sobre otra cita de ese día', async () => {
    const m = await montar();
    await bloqueoIa(m.cuentaId, '2027-03-05');
    const cita = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    const aFestivo = await m.agenda.reprogramarCita(m.ctx, cita.id, { inicio: b('2027-01-01', '10:00'), fin: b('2027-01-01', '10:30') });
    assert.equal(aFestivo.inicio, b('2027-01-01', '10:00'));
    const aCierreIa = await m.agenda.reprogramarCita(m.ctx, cita.id, { inicio: b('2027-03-05', '10:00'), fin: b('2027-03-05', '10:30') });
    assert.equal(aCierreIa.inicio, b('2027-03-05', '10:00'));
    const otra = await m.agenda.crearCita(m.ctx, cuerpo(m, b('2027-03-05', '11:00')));
    await rechazaCruce(m.agenda.reprogramarCita(m.ctx, otra.id, { inicio: b('2027-03-05', '10:15'), fin: b('2027-03-05', '10:45') }));
  });

  it('se mueve fuera de la jornada, encima de un almuerzo y con una duración que no es múltiplo del intervalo; no sobre otra cita', async () => {
    const m = await montar();
    const cita = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    await pg.query(
      `INSERT INTO bloqueos_profesional (id, cuenta_id, profesional_id, clase, dia_semana, hora_inicio, hora_fin, tipo)
       VALUES ($1, $2, $3, 'semanal', 4, '12:00', '14:00', 'almuerzo')`,
      [randomUUID(), m.cuentaId, m.profesionalId],
    );
    const fuera = await m.agenda.reprogramarCita(m.ctx, cita.id, { inicio: b(MIERCOLES, '18:00'), fin: b(MIERCOLES, '18:30') });
    assert.equal(fuera.inicio, b(MIERCOLES, '18:00'));
    const enAlmuerzo = await m.agenda.reprogramarCita(m.ctx, cita.id, { inicio: b(JUEVES, '11:30'), fin: b(JUEVES, '12:30') });
    assert.equal(enAlmuerzo.inicio, b(JUEVES, '11:30'));
    const de45 = await m.agenda.reprogramarCita(m.ctx, cita.id, { inicio: b(JUEVES, '09:00'), fin: b(JUEVES, '09:45') });
    assert.equal(de45.fin, b(JUEVES, '09:45'));
    const otra = await m.agenda.crearCita(m.ctx, cuerpo(m, b(JUEVES, '12:30')));
    await rechazaCruce(m.agenda.reprogramarCita(m.ctx, otra.id, { inicio: b(JUEVES, '09:30'), fin: b(JUEVES, '10:00') }));
  });

  it('a otro profesional: cambia de agenda aunque sea fuera de su jornada, y el cruce se valida contra la suya', async () => {
    const m = await montar();
    const otra = await crearProfesional(pg, m.cuentaId, '[EJEMPLO] Dr. Tarde');
    await pg.query(
      `INSERT INTO disponibilidad (id, cuenta_id, profesional_id, dia_semana, hora_inicio, hora_fin, tipo) VALUES ($1,$2,$3,3,'14:00','18:00','habitual')`,
      [randomUUID(), m.cuentaId, otra],
    );
    const cita = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '15:00'), 30, otra));
    // Las 09:00 están fuera de la jornada del Dr. Tarde (14–18): se mueve igual.
    const movida = await m.agenda.reprogramarCita(m.ctx, cita.id, { inicio: b(MIERCOLES, '09:00'), fin: b(MIERCOLES, '09:30'), profesionalId: otra });
    assert.equal(movida.profesionalId, otra);
    await rechazaCruce(
      m.agenda.reprogramarCita(m.ctx, cita.id, { inicio: b(MIERCOLES, '15:15'), fin: b(MIERCOLES, '15:45'), profesionalId: otra }),
    );
  });

  it('no mueve a una hora pasada, ni una cita cancelada', async () => {
    const m = await montar();
    const cita = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    await rechaza422(
      m.agenda.reprogramarCita(m.ctx, cita.id, { inicio: '2020-01-01T14:00:00.000Z', fin: '2020-01-01T14:30:00.000Z' }),
      /Revisa la nueva hora/,
    );

    const cancelada = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '10:00')));
    await pg.query(`UPDATE citas SET estado = 'cancelada' WHERE id = $1`, [cancelada.id]);
    await assert.rejects(
      m.agenda.reprogramarCita(m.ctx, cancelada.id, { inicio: b(JUEVES, '10:00'), fin: b(JUEVES, '10:30') }),
      ErrorReglaNegocio,
    );
    // Ninguno de los intentos movió nada.
    const filas = await pg.query<{ inicio: Date }>(`SELECT inicio FROM citas WHERE id = ANY($1::uuid[]) ORDER BY inicio`, [[cita.id, cancelada.id]]);
    assert.deepEqual(filas.rows.map(f => new Date(f.inicio).toISOString()), [b(MIERCOLES, '09:00'), b(MIERCOLES, '10:00')]);
  });
});

describe('listarCitas · ámbito «propios» del profesional', () => {
  it('un usuario con solo el rol PROFESIONAL ve sus citas; la asesora, las que agendó y no las ajenas', async () => {
    const m = await montar();
    const usuarioProfesional = await crearUsuario(pg, m.cuentaId, '[EJEMPLO] Profesional Propia', ['PROFESIONAL']);
    const propia = randomUUID();
    await pg.query(`INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible) VALUES ($1, $2, $3, '[EJEMPLO] Profesional Propia')`, [
      propia,
      m.cuentaId,
      usuarioProfesional,
    ]);
    await jornada(m.cuentaId, propia);
    const primera = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    const suya = await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00'), 30, propia));
    // Una cita que agenda recepción para otro cliente no es de la asesora ni del profesional.
    const recepcion = contextoDe(m.cuentaId, await crearUsuario(pg, m.cuentaId, '[EJEMPLO] Recepción', ['RECEPCION']));
    const otroCliente = await crearCliente(pg, m.cuentaId, { nombres: '[EJEMPLO] Otra', telefono: '+573169999001' });
    const ajena = await m.agenda.crearCita(recepcion, { ...cuerpo(m, b(MIERCOLES, '10:00')), clienteId: otroCliente });

    const desde = b(MIERCOLES, '00:00');
    const hasta = b(JUEVES, '00:00');
    const deLaAsesora = await m.agenda.listarCitas(m.ctx, desde, hasta);
    assert.deepEqual(new Set(deLaAsesora.items.map(c => c.id)), new Set([primera.id, suya.id]));
    const delProfesional = await m.agenda.listarCitas(contextoDe(m.cuentaId, usuarioProfesional), desde, hasta);
    assert.deepEqual(delProfesional.items.map(c => c.id), [suya.id]);
    const deRecepcion = await m.agenda.listarCitas(recepcion, desde, hasta);
    assert.deepEqual(new Set(deRecepcion.items.map(c => c.id)), new Set([primera.id, suya.id, ajena.id]));
  });

  // Una cuenta, un rol: ya nadie suma PROFESIONAL y RECEPCIÓN; RECEPCIÓN sola da la agenda completa.
  it('con un rol que da la agenda completa (RECEPCIÓN), ve todas', async () => {
    const m = await montar();
    const doble = await crearUsuario(pg, m.cuentaId, '[EJEMPLO] Recepcionista', ['RECEPCION']);
    await m.agenda.crearCita(m.ctx, cuerpo(m, b(MIERCOLES, '09:00')));
    const lista = await m.agenda.listarCitas(contextoDe(m.cuentaId, doble), b(MIERCOLES, '00:00'), b(JUEVES, '00:00'));
    assert.equal(lista.items.length, 1);
  });
});
