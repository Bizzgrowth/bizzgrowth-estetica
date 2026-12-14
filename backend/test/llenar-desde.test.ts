import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CalendarioZona } from '../src/agenda/calendario';
import { GeneradorHuecos } from '../src/agenda/generador-huecos';
import { filtrarLlenarDesde, llenarDesdeDe } from '../src/agenda/llenar-desde';
import { CasosAgenda } from '../src/modulos/agenda/casos-agenda';
import { CasosProfesionalesAgenda } from '../src/modulos/agenda/casos-profesionales-agenda';
import { CasosAgendaIa } from '../src/modulos/agenda-ia/casos-agenda-ia';
import { MotorAgendaIa, type ProfesionalMotor, type Intervalo, type ReglaMotor } from '../src/modulos/agenda-ia/motor-agenda-ia';
import { CasosReglasServicioAgendaIa } from '../src/modulos/agenda-ia/reglas-servicio-agenda-ia';
import { FESTIVOS_NACIONALES } from '../src/modulos/protocolos/motor-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Llenar el día desde» por profesional: «comiénceme la agenda desde las 9; si ya se llena, póngame las 8». Las horas
 * de antes solo salen cuando ese mismo día ya no queda ninguna libre desde esa hora. Se guarda con el horario del
 * profesional y lo usan la siguiente hora libre de la agenda, la Agenda de la IA . PostgreSQL de
 * verdad (PGlite); datos inventados.
 *
 * «Ahora» es el martes a las 07:00 del negocio.
 */

const AHORA = '2026-11-03T12:00:00Z';
const JUEVES = '2026-11-05';
const VIERNES = '2026-11-06';
const b = (fecha: string, hora: string) => `${fecha}T${hora}:00-05:00`;

describe('llenar el día desde · la regla pura', () => {
  it('por día: antes de la hora solo si ese día no queda nada desde la hora; sin hora (o mal escrita), no cambia nada', () => {
    const cupos = [
      { dia: JUEVES, m: 8 * 60 },
      { dia: JUEVES, m: 9 * 60 },
      { dia: VIERNES, m: 8 * 60 },
    ];
    const filtrar = (h: string | null) => filtrarLlenarDesde(cupos, h, c => c.dia, c => c.m);
    assert.deepEqual(filtrar('09:00'), [cupos[1], cupos[2]]);
    assert.deepEqual(filtrar(null), cupos);
    assert.deepEqual(filtrar('9:00'), cupos);
    assert.equal(llenarDesdeDe({ llenarDesde: '14:00', inicioBase: '09:00' }), '14:00');
    assert.equal(llenarDesdeDe({ inicioBase: '09:00', inicioDesborde: '08:00' }), null);
  });

  it('la siguiente hora libre de la agenda: el jueves con 9 a 12 libres no ofrece las 8; el viernes, lleno desde las 9, sí', () => {
    const calendario = new CalendarioZona('America/Bogota');
    const ocupadas = ['09:00', '10:00', '11:00'].map(h => ({ inicio: new Date(b(VIERNES, h)), fin: new Date(new Date(b(VIERNES, h)).getTime() + 3_600_000) }));
    const huecos = new GeneradorHuecos(calendario).generar({
      desde: JUEVES,
      hasta: VIERNES,
      duracionMinutos: 60,
      llenarDesde: '09:00',
      franjas: [4, 5].map(diaSemana => ({ diaSemana, horaInicio: '08:00', horaFin: '12:00' })),
      ocupadas,
    });
    assert.deepEqual(
      huecos.map(h => [h.inicio, h.desborde]),
      [
        [new Date(b(JUEVES, '09:00')).toISOString(), false],
        [new Date(b(JUEVES, '10:00')).toISOString(), false],
        [new Date(b(JUEVES, '11:00')).toISOString(), false],
        [new Date(b(VIERNES, '08:00')).toISOString(), true],
      ],
    );
  });
});

describe('llenar el día desde · motor de la Agenda de la IA', () => {
  const sinLimite: ReglaMotor = { dias: null, desde: null, hasta: null, duracionMin: null, profesionales: null };
  const ana: ProfesionalMotor = { nombre: 'Profesional Ana [EJEMPLO]', jornada: [{ diaSemana: 4, desde: '08:00', hasta: '12:00' }], puntuales: [], semanales: [], llenarDesde: '09:00' };
  const motor = (profesionales: ProfesionalMotor[], ocupados: Intervalo[] = [], capacidad = 1) =>
    new MotorAgendaIa({
      ajustes: { activo: true, capacidadFranja: capacidad, franjaMin: 60, margenMin: 120, horizonteDias: 14 },
      horario: [1, 2, 3, 4, 5, 6].map(d => ({ diaSemana: d, activo: true, inicio: '08:00', fin: '17:00' })),
      bloqueos: [],
      ocupados,
      ahora: new Date(AHORA),
      festivos: FESTIVOS_NACIONALES,
      regla: { ...sinLimite, profesionales },
    });
  const horas = (m: MotorAgendaIa) => m.franjasValidas(JUEVES, 1).map(v => v.franja.desde);
  const ocupado = (hora: string): Intervalo => ({ inicio: new Date(b(JUEVES, hora)), fin: new Date(new Date(b(JUEVES, hora)).getTime() + 3_600_000) });

  it('empieza a las 9; las 8 se abren solo cuando de 9 a 12 ya no hay cupo; otro profesional sin orden sí da las 8', () => {
    assert.deepEqual(horas(motor([ana])), ['09:00', '10:00', '11:00']);
    assert.equal(motor([ana]).evaluar(new Date(b(JUEVES, '08:00'))).motivo, 'lleno');
    const lleno = motor([ana], ['09:00', '10:00', '11:00'].map(ocupado));
    assert.deepEqual(horas(lleno), ['08:00']);
    assert.equal(lleno.evaluar(new Date(b(JUEVES, '08:00'))).motivo, null);
    // Con un hueco libre a las 11, las 8 siguen cerradas.
    assert.deepEqual(horas(motor([ana], ['09:00', '10:00'].map(ocupado))), ['11:00']);
    const libre: ProfesionalMotor = { ...ana, nombre: 'Profesional Bea [EJEMPLO]', llenarDesde: null };
    assert.deepEqual(horas(motor([ana, libre])), ['08:00', '09:00', '10:00', '11:00']);
  });
});

describe('llenar el día desde · se guarda con el horario y lo usan la agenda y la IA', () => {
  let pg: PGlite;
  let cuentaId: string;
  let profesional: string;
  let agenda: CasosAgenda;
  let agendaIa: CasosAgendaIa;
  let lista: CasosProfesionalesAgenda;
  let ctx: () => ReturnType<typeof contextoDe>;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    await pg.query(`UPDATE cuentas SET estado = 'archivada' WHERE estado = 'activa' AND id <> $1`, [cuentaId]);
    const adminId = await crearUsuario(pg, cuentaId, 'Administradora inventada', ['ADMIN']);
    ctx = () => contextoDe(cuentaId, adminId, 'user', 'Administradora inventada');
    const db = baseConTransaccion(pg);
    const auditor = new Auditor(db as never);
    agenda = new CasosAgenda(db as never, auditor, cifradorTransparente as never);
    agendaIa = new CasosAgendaIa(db as never, auditor, () => new Date(AHORA));
    lista = new CasosProfesionalesAgenda(db as never, auditor);
    const reglas = new CasosReglasServicioAgendaIa(db as never, auditor);
    const peeling = await crearServicio(pg, cuentaId, 'Servicio H inventado');
    for (const dia of [1, 2, 3, 4, 5, 6]) await agendaIa.cambiarHorario(ctx(), String(dia), { activo: true, inicio: '08:00', fin: '17:00' });
    await agendaIa.cambiarAjustes(ctx(), { activo: true, capacidadFranja: 1 });
    profesional = await crearProfesional(pg, cuentaId, 'Profesional Inventada Madrugadora');
    await pg.query(`UPDATE usuarios SET estado = 'activo' WHERE id = (SELECT usuario_id FROM profesionales WHERE id = $1)`, [profesional]);
    await pg.query(`INSERT INTO matriz_routing (id, cuenta_id, servicio_id, profesional_id) VALUES ($1, $2, $3, $4)`, [randomUUID(), cuentaId, peeling, profesional]);
    await reglas.guardar(ctx(), peeling, { segunProfesionales: true });
  });

  after(async () => {
    await pg?.close();
  });

  const JORNADA = { dias: [4, 5].map(diaSemana => ({ diaSemana, horaInicio: '08:00', horaFin: '12:00' })) };
  const franjasIa = async (fecha: string) => (await agendaIa.franjas({ desde: fecha, dias: '1', servicio: 'Servicio H inventado' })).franjas.map(f => f.inicio);

  it('valida la hora, la guarda en sus preferencias, sale en la lista de profesionales y queda en el historial; sin el campo no cambia', async () => {
    await assert.rejects(agenda.reemplazarJornada(ctx(), profesional, { ...JORNADA, llenarDesde: '9 am' }));
    await agenda.reemplazarJornada(ctx(), profesional, { ...JORNADA, llenarDesde: '09:00' });
    const prefs = (await pg.query<{ p: Record<string, unknown> }>(`SELECT preferencias_agenda AS p FROM profesionales WHERE id = $1`, [profesional])).rows[0]!.p;
    assert.equal(prefs['llenarDesde'], '09:00');
    assert.equal((await lista.listar(ctx())).items.find(e => e.id === profesional)?.llenarDesde, '09:00');
    const ultimo = (await auditoriaDe(pg, 'jornada_profesional_cambiada')).at(-1)!;
    assert.deepEqual([ultimo.antes.llenarDesde, ultimo.despues.llenarDesde], [null, '09:00']);
    await agenda.reemplazarJornada(ctx(), profesional, JORNADA);
    assert.equal((await lista.listar(ctx())).items.find(e => e.id === profesional)?.llenarDesde, '09:00');
  });

  it('la IA y la siguiente hora libre empiezan a las 9; con 9 a 12 ocupadas abren las 8; al quitarlo, el día sin orden', async () => {
    assert.deepEqual(await franjasIa(JUEVES), [b(JUEVES, '09:00'), b(JUEVES, '10:00'), b(JUEVES, '11:00')]);
    const ap = await agendaIa.apartar({ inicio: b(JUEVES, '08:00'), conversacionId: '9101', idempotencia: `llenar-${randomUUID().slice(0, 12)}`, servicio: 'Servicio H inventado' });
    assert.ok(!ap.ok && ap.motivo === 'lleno' && ap.alternativas[0]?.inicio === b(JUEVES, '09:00'), JSON.stringify(ap));
    const clienteId = await crearCliente(pg, cuentaId);
    for (const hora of ['09:00', '10:00', '11:00']) await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: profesional, inicio: b(JUEVES, hora), estado: 'confirmada_local' });
    assert.deepEqual(await franjasIa(JUEVES), [b(JUEVES, '08:00')]);
    // El viernes sigue empezando a las 9.
    assert.deepEqual(await franjasIa(VIERNES), [b(VIERNES, '09:00'), b(VIERNES, '10:00'), b(VIERNES, '11:00')]);
    const { huecos } = await agenda.huecos(ctx(), { profesionalId: profesional, desde: JUEVES, hasta: VIERNES, duracionMinutos: 60 });
    assert.deepEqual(
      huecos.filter(h => h.inicio < new Date(b(VIERNES, '00:00')).toISOString()).map(h => [h.inicio, h.desborde]),
      [[new Date(b(JUEVES, '08:00')).toISOString(), true]],
    );
    await agenda.reemplazarJornada(ctx(), profesional, { ...JORNADA, llenarDesde: null });
    assert.equal((await lista.listar(ctx())).items.find(e => e.id === profesional)?.llenarDesde, null);
    assert.deepEqual(await franjasIa(VIERNES), ['08:00', '09:00', '10:00', '11:00'].map(h => b(VIERNES, h)));
  });
});
