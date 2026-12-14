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
  erroresRespuestaFranjasAgendaIa,
  resumenReglaServicioAgendaIa,
  validarReglaServicioAgendaIa,
  type NombreRol,
} from '../../contratos/src/index';
import { CasosAgendaIa } from '../src/modulos/agenda-ia/casos-agenda-ia';
import { MotorAgendaIa, type DatosMotor, type Intervalo, type ReglaMotor } from '../src/modulos/agenda-ia/motor-agenda-ia';
import { CasosReglasServicioAgendaIa, ControladorReglasServicioAgendaIa } from '../src/modulos/agenda-ia/reglas-servicio-agenda-ia';
import { FESTIVOS_NACIONALES } from '../src/modulos/protocolos/motor-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearProfesional, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * reglas de la Agenda de la IA por servicio: días, horas, duración del cupo y «solo
 * cuando atiende alguno de sus profesionales». Sin regla, la agenda es la de siempre. El motor puro, la 144, los casos
 * del panel, lo que reciben el agente (franjas, validar, apartar) y los permisos por HTTP con la guardia real (403 por
 * rol). PostgreSQL de verdad (PGlite); datos inventados.
 *
 * «Ahora» es el martes a las 07:00 del negocio: con 2 h de margen, la primera franja es la de las 09:00.
 */

const AHORA = '2026-11-03T12:00:00Z';
const MARTES = '2026-11-03';
const MIERCOLES = '2026-11-04';
const JUEVES = '2026-11-05';
const b = (fecha: string, hora: string) => `${fecha}T${hora}:00-05:00`;
const LUNES_A_SABADO = [1, 2, 3, 4, 5, 6].map(d => ({ diaSemana: d, activo: true, inicio: '08:00', fin: '17:00' }));

function motor(regla: ReglaMotor | null = null, ocupados: Intervalo[] = [], extra: Partial<DatosMotor> = {}): MotorAgendaIa {
  return new MotorAgendaIa({
    ajustes: { activo: true, capacidadFranja: 4, franjaMin: 60, margenMin: 120, horizonteDias: 14 },
    horario: LUNES_A_SABADO,
    bloqueos: [],
    ocupados,
    ahora: new Date(AHORA),
    festivos: FESTIVOS_NACIONALES,
    regla,
    ...extra,
  });
}
const sinLimite: ReglaMotor = { dias: null, desde: null, hasta: null, duracionMin: null, profesionales: null };
const ocupado = (inicio: string, minutos = 60): Intervalo => ({ inicio: new Date(inicio), fin: new Date(new Date(inicio).getTime() + minutos * 60_000) });
const horas = (m: MotorAgendaIa, fecha: string) => m.franjasValidas(fecha, 1).map(v => `${v.franja.desde}-${v.franja.hasta}`);

describe('motor: la regla del servicio', () => {
  it('sin regla, o con una regla que no limita, es exactamente el motor de antes', () => {
    const antes = motor();
    const igual = motor(sinLimite);
    for (const fecha of [MARTES, MIERCOLES]) {
      assert.deepEqual(igual.franjasValidas(fecha, 1).map(v => [v.franja.inicio.toISOString(), v.franja.fin.toISOString(), v.cupoLibre]), antes.franjasValidas(fecha, 1).map(v => [v.franja.inicio.toISOString(), v.franja.fin.toISOString(), v.cupoLibre]));
    }
    assert.equal(antes.duracionCita, 60);
    assert.equal(antes.regla, null);
  });

  it('días y horas: solo martes y jueves de 8:00 a 12:00 (la cita tiene que haber terminado a las 12:00)', () => {
    const m = motor({ ...sinLimite, dias: [2, 4], desde: '08:00', hasta: '12:00' });
    assert.deepEqual(horas(m, MIERCOLES), []);
    assert.equal(m.evaluar(new Date(b(MIERCOLES, '09:00'))).motivo, 'dia_off');
    assert.deepEqual(horas(m, JUEVES), ['08:00-09:00', '09:00-10:00', '10:00-11:00', '11:00-12:00']);
    assert.equal(m.evaluar(new Date(b(JUEVES, '12:00'))).motivo, 'fuera_de_horario');
    // Las alternativas también la respetan.
    assert.ok(m.alternativas(new Date(b(MIERCOLES, '09:00'))).every(v => [2, 4].includes(new Date(v.franja.inicio.getTime() - 5 * 3_600_000).getUTCDay())));
  });

  it('duración: 90 minutos con franjas de 60 ocupa dos franjas, cabe antes del cierre y cuenta el cupo de las dos', () => {
    const m = motor({ ...sinLimite, duracionMin: 90 });
    assert.equal(m.duracionCita, 90);
    const jueves = horas(m, JUEVES);
    assert.equal(jueves[0], '08:00-09:30');
    // La de las 16:00 terminaría a las 17:30, después del cierre.
    assert.equal(jueves.at(-1), '15:00-16:30');
    assert.equal(m.evaluar(new Date(b(JUEVES, '16:00'))).motivo, 'fuera_de_horario');
    // La franja de las 10:00 llena hace que la cita de las 09:00 (09:00-10:30) no quepa.
    const lleno = motor({ ...sinLimite, duracionMin: 90 }, [1, 2, 3, 4].map(() => ocupado(b(JUEVES, '10:00'))));
    assert.equal(lleno.evaluar(new Date(b(JUEVES, '09:00'))).motivo, 'lleno');
    assert.equal(lleno.evaluar(new Date(b(JUEVES, '11:00'))).motivo, null);
    // El cupo libre es el de la franja más llena que toca.
    const medio = motor({ ...sinLimite, duracionMin: 90 }, [ocupado(b(JUEVES, '10:00')), ocupado(b(JUEVES, '10:00'))]);
    assert.equal(medio.franjasValidas(JUEVES, 1).find(v => v.franja.desde === '09:00')?.cupoLibre, 2);
  });

  it('profesionales: solo cuando alguno está libre en toda la cita (jornada, ausencias puntuales y semanales)', () => {
    const vacaciones: Intervalo = { inicio: new Date(b(JUEVES, '00:00')), fin: new Date(b('2026-11-06', '00:00')) };
    const ana = { jornada: [{ diaSemana: 4, desde: '08:00', hasta: '12:00' }], puntuales: [], semanales: [{ diaSemana: 4, desde: '10:00', hasta: '11:00' }] };
    const m = motor({ ...sinLimite, profesionales: [ana] });
    assert.deepEqual(horas(m, JUEVES), ['08:00-09:00', '09:00-10:00', '11:00-12:00']);
    assert.equal(m.evaluar(new Date(b(MIERCOLES, '09:00'))).motivo, 'lleno');
    // Con otro profesional sin jornada cargada (cuenta en todo el horario) se ofrece todo; de vacaciones, nada ese día.
    const libre = { jornada: [], puntuales: [], semanales: [] };
    assert.equal(horas(motor({ ...sinLimite, profesionales: [ana, libre] }), JUEVES).length, 9);
    assert.deepEqual(horas(motor({ ...sinLimite, profesionales: [{ ...libre, puntuales: [vacaciones] }] }), JUEVES), []);
  });
});

describe('contrato: validar y resumir la regla', () => {
  it('valida días, horas, duración y que la cita quepa; los siete días es lo mismo que no limitar', () => {
    assert.deepEqual(validarReglaServicioAgendaIa({ dias: [0, 1, 2, 3, 4, 5, 6], desde: null, hasta: null, duracionMin: null, segunProfesionales: false }).valor?.dias, null);
    const mal = validarReglaServicioAgendaIa({ dias: [7], desde: '9', hasta: '08:00', duracionMin: 7, segunProfesionales: 'si', otro: 1 });
    assert.deepEqual(mal.detalles.map(d => d.campo).sort(), ['desde', 'dias', 'duracionMin', 'otro', 'segunProfesionales']);
    assert.equal(validarReglaServicioAgendaIa({ desde: '10:00', hasta: '09:00' }).detalles[0]?.campo, 'hasta');
    assert.equal(validarReglaServicioAgendaIa({ desde: '10:00', hasta: '11:00', duracionMin: 90 }).detalles[0]?.mensaje, 'La cita no cabe entre «Desde» y «Hasta».');
    assert.equal(validarReglaServicioAgendaIa({ dias: [] }).detalles[0]?.campo, 'dias');
  });

  it('resume en español llano, sin códigos', () => {
    assert.equal(
      resumenReglaServicioAgendaIa({ dias: [4, 2], desde: '08:00', hasta: '12:00', duracionMin: 90, segunProfesionales: true }),
      'Se ofrece los martes y jueves, de 8:00 a. m. a 12:00 p. m.; la cita dura 90 minutos; solo cuando atiende alguno de sus profesionales.',
    );
    assert.equal(resumenReglaServicioAgendaIa({ dias: [0, 6], desde: null, hasta: '13:30', duracionMin: null, segunProfesionales: false }), 'Se ofrece los sábados y domingos, hasta las 1:30 p. m.');
    assert.equal(resumenReglaServicioAgendaIa({ dias: null, desde: null, hasta: null, duracionMin: null, segunProfesionales: false }), null);
  });
});

let pg: PGlite;
let cuentaId: string;
let adminId: string;
let db: ReturnType<typeof baseConTransaccion>;
let auditor: Auditor;
let agenda: CasosAgendaIa;
let reglas: CasosReglasServicioAgendaIa;
let plan: string;
let limpieza: string;
const reloj = { ahora: new Date(AHORA) };
const ctx = () => contextoDe(cuentaId, adminId, 'user', 'Administradora inventada');

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  adminId = await crearUsuario(pg, cuentaId, 'Administradora inventada', ['ADMIN']);
  await pg.query(`UPDATE cuentas SET estado = 'archivada' WHERE estado = 'activa' AND id <> $1`, [cuentaId]);
  db = baseConTransaccion(pg);
  auditor = new Auditor(db as never);
  agenda = new CasosAgendaIa(db as never, auditor, () => reloj.ahora);
  reglas = new CasosReglasServicioAgendaIa(db as never, auditor);
  plan = await crearServicio(pg, cuentaId, 'Plan inventada');
  limpieza = await crearServicio(pg, cuentaId, 'Limpieza inventada');
  await crearServicio(pg, cuentaId, 'Demo inventada', { demo: true });
  for (const dia of [1, 2, 3, 4, 5, 6]) await agenda.cambiarHorario(ctx(), String(dia), { activo: true, inicio: '08:00', fin: '17:00' });
  await agenda.cambiarAjustes(ctx(), { activo: true });
});

after(async () => {
  await pg?.close();
});

describe('144: la tabla', () => {

});

describe('panel y agente con la regla', () => {
  it('sin regla: la lista trae los servicios activos (sin la demostración) y franjas no cambia de forma', async () => {
    const lista = await reglas.listar(ctx());
    assert.deepEqual(lista.map(r => r.servicio).sort(), ['Limpieza inventada', 'Plan inventada']);
    assert.ok(lista.every(r => !r.tieneRegla && r.dias === null && r.duracionMin === null));
    const r = await agenda.franjas({ desde: JUEVES, dias: '1', servicio: 'Plan inventada' });
    assert.equal('reglaServicio' in r, false);
    assert.deepEqual(erroresRespuestaFranjasAgendaIa(r), []);
    assert.equal(r.franjas.length, 9);
  });

  it('guardar: valida, audita y la IA solo ofrece lo que dice la regla (con su resumen para el agente)', async () => {
    await assert.rejects(reglas.guardar(ctx(), plan, { dias: [2, 4], desde: '12:00', hasta: '09:00' }), ErrorValidacion);
    await assert.rejects(reglas.guardar(ctx(), randomUUID(), { dias: [2] }), ErrorNoEncontrado);
    const guardada = await reglas.guardar(ctx(), plan, { dias: [2, 4], desde: '08:00', hasta: '12:00', duracionMin: 90, segunProfesionales: false });
    assert.equal(guardada.tieneRegla, true);
    assert.equal(guardada.actualizadoPor, 'Administradora inventada');
    assert.equal((await auditoriaDe(pg, 'agenda_ia_regla_servicio_cambiada')).length, 1);

    const r = await agenda.franjas({ desde: MIERCOLES, dias: '2', servicio: 'plan INVENTADA' });
    assert.deepEqual(erroresRespuestaFranjasAgendaIa(r), []);
    assert.equal(r.reglaServicio?.resumen, 'Se ofrece los martes y jueves, de 8:00 a. m. a 12:00 p. m.; la cita dura 90 minutos.');
    assert.deepEqual(r.franjas.map(f => [f.inicio, f.fin]), [
      [b(JUEVES, '08:00'), b(JUEVES, '09:30')],
      [b(JUEVES, '09:00'), b(JUEVES, '10:30')],
      [b(JUEVES, '10:00'), b(JUEVES, '11:30')],
    ]);
    // Otro servicio y la consulta sin servicio siguen como siempre.
    assert.equal((await agenda.franjas({ desde: MIERCOLES, dias: '1', servicio: 'Limpieza inventada' })).franjas.length, 9);
    assert.equal((await agenda.franjas({ desde: MIERCOLES, dias: '1' })).franjas.length, 9);
    // validar con el servicio: el miércoles no; sin él, sí.
    const v = await agenda.validar({ inicio: b(MIERCOLES, '09:00'), servicio: 'Plan inventada' });
    assert.equal(v.motivo, 'dia_off');
    assert.ok(v.alternativas.length > 0 && v.alternativas.every(a => a.inicio.startsWith(JUEVES) || a.inicio.startsWith('2026-11-10') || a.inicio.startsWith('2026-11-12')));
    assert.equal((await agenda.validar({ inicio: b(MIERCOLES, '09:00') })).valida, true);
  });

  it('apartar: con la duración de la regla, y el día que no se ofrece da sus alternativas', async () => {
    const no = await agenda.apartar({ inicio: b(MIERCOLES, '09:00'), conversacionId: '33701', idempotencia: `d337-${randomUUID().slice(0, 8)}`, servicio: 'Plan inventada' });
    assert.equal(no.ok, false);
    assert.ok(!no.ok && no.motivo === 'dia_off' && no.alternativas.length > 0);
    const si = await agenda.apartar({ inicio: b(JUEVES, '09:00'), conversacionId: '33702', idempotencia: `d337-${randomUUID().slice(0, 8)}`, servicio: 'Plan inventada' });
    assert.ok(si.ok);
    assert.equal(si.ok && si.fin, b(JUEVES, '10:30'));
  });

  it('«solo cuando atiende alguno de sus profesionales»: sin nadie en Servicios no limita; con su ausencia, no se ofrece', async () => {
    await reglas.guardar(ctx(), limpieza, { segunProfesionales: true });
    assert.equal((await agenda.franjas({ desde: JUEVES, dias: '1', servicio: 'Limpieza inventada' })).franjas.length, 9);
    const ana = await crearProfesional(pg, cuentaId, 'Profesional Inventada');
    await pg.query(`UPDATE usuarios SET estado = 'activo' WHERE id = (SELECT usuario_id FROM profesionales WHERE id = $1)`, [ana]);
    await pg.query(`INSERT INTO matriz_routing (id, cuenta_id, servicio_id, profesional_id) VALUES ($1, $2, $3, $4)`, [randomUUID(), cuentaId, limpieza, ana]);
    await pg.query(
      `INSERT INTO bloqueos_profesional (id, cuenta_id, profesional_id, clase, inicio, fin, tipo) VALUES ($1, $2, $3, 'puntual', $4, $5, 'vacaciones')`,
      [randomUUID(), cuentaId, ana, b(JUEVES, '00:00'), b('2026-11-06', '00:00')],
    );
    const r = await agenda.franjas({ desde: JUEVES, dias: '2', servicio: 'Limpieza inventada' });
    assert.ok(r.franjas.length > 0 && r.franjas.every(f => !f.inicio.startsWith(JUEVES)));
    assert.equal(r.reglaServicio?.resumen, 'Solo cuando atiende alguno de sus profesionales.');
    const fila = (await reglas.listar(ctx())).find(x => x.servicioId === limpieza);
    assert.deepEqual(fila?.profesionales, ['Profesional Inventada']);
  });

  it('quitar (o guardar una regla que no limita): vuelve a como los demás y queda en el historial', async () => {
    const quitada = await reglas.guardar(ctx(), limpieza, { dias: null, desde: null, hasta: null, duracionMin: null, segunProfesionales: false });
    assert.equal(quitada.tieneRegla, false);
    await reglas.quitar(ctx(), plan);
    assert.equal((await auditoriaDe(pg, 'agenda_ia_regla_servicio_quitada')).length, 2);
    // Quitar sin regla no hace nada.
    await reglas.quitar(ctx(), plan);
    assert.equal((await auditoriaDe(pg, 'agenda_ia_regla_servicio_quitada')).length, 2);
    assert.equal('reglaServicio' in (await agenda.franjas({ desde: JUEVES, dias: '1', servicio: 'Plan inventada' })), false);
  });
});

describe('por HTTP con la guardia real: ver con la agenda, cambiar solo quien administra sus reglas', () => {
  let app: INestApplication;
  let base = '';
  const personas: Record<string, { id: string; rol: NombreRol }> = {};
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const SOLO_VER = { supervisora: ['SUPERVISOR'], asesora: ['ASESOR'], recepcion: ['RECEPCION'], auditoria: ['AUDITORIA'] };
  const SIN_PERMISO = { profesional: ['PROFESIONAL'], auxiliar: ['AUXILIAR'], gestoraEtiquetas: ['ETIQUETAS'], gestoraIa: ['IA'], sinRol: [] as string[] };
  const REGLA = { dias: [2], desde: null, hasta: null, duracionMin: null, segunProfesionales: false };

  before(async () => {
    for (const [nombre, roles] of Object.entries({ admin: ['ADMIN'], ...SOLO_VER, ...SIN_PERMISO })) {
      personas[nombre] = { id: await crearUsuario(pg, cuentaId, `${nombre} [EJEMPLO]`, roles), rol: 'user' };
    }
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, db as never);
    @Module({
      controllers: [ControladorReglasServicioAgendaIa],
      providers: [
        { provide: CasosReglasServicioAgendaIa, useValue: reglas },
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

  async function pedir(metodo: string, nombre: string, ruta: string, cuerpo?: unknown): Promise<{ estado: number; json: any }> {
    const p = personas[nombre]!;
    const r = await fetch(`${base}/api/agenda-ia/servicios${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuentaId },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    return { estado: r.status, json: texto ? JSON.parse(texto) : null };
  }

  it('sin la Agenda de la IA: 403 en ver, guardar y quitar', async () => {
    for (const nombre of Object.keys(SIN_PERMISO)) {
      assert.equal((await pedir('GET', nombre, '')).estado, 403, nombre);
      assert.equal((await pedir('PUT', nombre, `/${plan}/regla`, REGLA)).estado, 403, nombre);
      assert.equal((await pedir('DELETE', nombre, `/${plan}/regla`)).estado, 403, nombre);
    }
  });

  it('quienes solo ven la agenda: 200 al ver, 403 al guardar y al quitar, sin cambiar nada', async () => {
    for (const nombre of Object.keys(SOLO_VER)) {
      assert.equal((await pedir('GET', nombre, '')).estado, 200, nombre);
      assert.equal((await pedir('PUT', nombre, `/${plan}/regla`, REGLA)).estado, 403, nombre);
      assert.equal((await pedir('DELETE', nombre, `/${plan}/regla`)).estado, 403, nombre);
    }
    assert.equal((await reglas.listar(ctx())).find(r => r.servicioId === plan)?.tieneRegla, false);
  });

  it('Gestión del negocio guarda y quita; una regla mal escrita da 422 y un servicio ajeno 404', async () => {
    const guardada = await pedir('PUT', 'admin', `/${plan}/regla`, REGLA);
    assert.equal(guardada.estado, 200);
    assert.deepEqual(guardada.json.dias, [2]);
    assert.equal((await pedir('PUT', 'admin', `/${plan}/regla`, { dias: [8] })).estado, 422);
    assert.equal((await pedir('PUT', 'admin', `/${randomUUID()}/regla`, REGLA)).estado, 404);
    const quitada = await pedir('DELETE', 'admin', `/${plan}/regla`);
    assert.equal(quitada.estado, 200);
    assert.equal(quitada.json.tieneRegla, false);
  });
});
