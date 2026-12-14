import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { IA_POR_DEFECTO, textoAvisoDatosIa, validarSeccionIa, type NombreRol } from '../../contratos/src/index';
import { CasosAgenda } from '../src/modulos/agenda/casos-agenda';
import { CasosConfirmaciones } from '../src/modulos/agenda/casos-confirmaciones';
import { CasosAgendaIa } from '../src/modulos/agenda-ia/casos-agenda-ia';
import { ControladorAgendaIaPanel } from '../src/modulos/agenda-ia/controlador-agenda-ia';
import { profesionalesSinHorario, MotorAgendaIa, type ReglaMotor } from '../src/modulos/agenda-ia/motor-agenda-ia';
import { CasosReglasServicioAgendaIa } from '../src/modulos/agenda-ia/reglas-servicio-agenda-ia';
import { ControladorProfesionales } from '../src/modulos/http/controladores';
import { CasosIaAgente, huellaOperacionAgente } from '../src/modulos/modulo-ia/casos-ia-agente';
import { FESTIVOS_NACIONALES } from '../src/modulos/protocolos/motor-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearProfesional, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * («siempre ajustable en el CRM, no fijo así por así»): lo que seguía fijo en el código o en
 * variables del servidor pasa al CRM con los valores de siempre. Aquí lo del CRM: el aviso de datos, el horario de las
 * personas y el seguimiento (contrato), el margen y la caducidad que recibe el agente y la huella de `/contexto`, la
 * opción «contar como disponible a un profesional sin horario» (148) con su aviso y lo que recibe el agente, el horario
 * de los profesionales en «Agenda», la dirección de la plantilla de Meta desde «Datos del negocio», y los 403 por rol de
 * las rutas nuevas con la guardia real. PostgreSQL de verdad (PGlite); datos inventados.
 */

const AHORA = '2026-11-03T12:00:00Z';
const JUEVES = '2026-11-05';
const b = (fecha: string, hora: string) => `${fecha}T${hora}:00-05:00`;

describe('contrato: aviso de datos, horario de las personas y seguimiento', () => {
  it('el aviso de siempre es literalmente el que tenía el agente en el código', () => {
    assert.equal(textoAvisoDatosIa(null), 'Al escribir por este chat se acepta la política de datos de Negocio Ejemplo: https://ejemplo.com/politica-de-datos');
    assert.equal(textoAvisoDatosIa({ avisoDatos: 'Al seguir aceptas el tratamiento de tus datos:', enlacePolitica: null }), `Al seguir aceptas el tratamiento de tus datos: ${IA_POR_DEFECTO.datosPersonales.enlacePolitica}`);
  });

  it('la plantilla del aviso usa el nombre del negocio, el enlace y el contacto de privacidad', () => {
    const datos = { avisoDatos: 'Escribe a {{contactoPrivacidad}} por tus datos en {{nombreNegocio}}. Política: {{enlacePolitica}}', enlacePolitica: 'https://mi.negocio/datos', contactoPrivacidad: 'privacidad@mi.negocio' };
    assert.equal(textoAvisoDatosIa(datos, 'Mi Negocio'), 'Escribe a privacidad@mi.negocio por tus datos en Mi Negocio. Política: https://mi.negocio/datos');
    assert.deepEqual(validarSeccionIa('datosPersonales', { avisoDatos: 'Hola {{otraMarca}}, al escribir aceptas los datos' }).detalles.map((d) => d.campo), ['avisoDatos']);
  });

  it('valida el aviso (sin enlace dentro) y el enlace (https, sin espacios)', () => {
    const bien = validarSeccionIa('datosPersonales', { plazoRespuestaDiasHabiles: 10, avisoDatos: 'Al escribir aquí se acepta nuestra política:', enlacePolitica: 'https://negocio.example/politica' });
    assert.deepEqual(bien.detalles, []);
    assert.equal(bien.valor?.enlacePolitica, 'https://negocio.example/politica');
    const mal = validarSeccionIa('datosPersonales', { avisoDatos: 'Mira https://otra.example antes de seguir', enlacePolitica: 'http://inseguro.example' });
    assert.deepEqual(mal.detalles.map(d => d.campo).sort(), ['avisoDatos', 'enlacePolitica']);
    // Sin los campos nuevos, la sección es la de antes (un documento anterior sigue valiendo).
    assert.deepEqual(validarSeccionIa('datosPersonales', { plazoRespuestaDiasHabiles: null }).valor, { plazoRespuestaDiasHabiles: null, avisoDatos: null, enlacePolitica: null, contactoPrivacidad: null });
  });

  it('el horario de las personas: los siete días, desde antes de hasta, y festivos sí o no', () => {
    const dias = IA_POR_DEFECTO.horarios.atencionPersonas.dias;
    assert.equal(dias.find(d => d.dia === 6)?.hasta, '13:00');
    const bien = validarSeccionIa('horarios', { rafagaEsperaS: null, atencionAgente: null, atencionPersonas: { dias, atiendeFestivos: true } });
    assert.deepEqual(bien.detalles, []);
    assert.equal(bien.valor?.atencionPersonas?.atiendeFestivos, true);
    const seis = validarSeccionIa('horarios', { atencionPersonas: { dias: dias.slice(1), atiendeFestivos: false } });
    assert.equal(seis.detalles[0]?.campo, 'atencionPersonas.dias');
    const alReves = validarSeccionIa('horarios', { atencionPersonas: { dias: dias.map(d => (d.dia === 1 ? { ...d, desde: '18:00', hasta: '08:00' } : d)), atiendeFestivos: false } });
    assert.equal(alReves.detalles[0]?.campo, 'atencionPersonas.dias[1]');
  });

  it('el seguimiento: texto, espera de 30 a 600 minutos y hasta menos de 24 horas, con tiempo después de la espera', () => {
    assert.deepEqual(IA_POR_DEFECTO.horarios.seguimiento, { texto: '¿Pudiste ver la información? Si quieres, te cuento cómo es la asesoría 💕', esperaMin: 180, hastaHoras: 22 });
    assert.deepEqual(validarSeccionIa('horarios', { seguimiento: { texto: null, esperaMin: 45, hastaHoras: 20 } }).detalles, []);
    assert.deepEqual(validarSeccionIa('horarios', { seguimiento: { esperaMin: 10, hastaHoras: 24 } }).detalles.map(d => d.campo).sort(), ['seguimiento.esperaMin', 'seguimiento.hastaHoras']);
    assert.equal(validarSeccionIa('horarios', { seguimiento: { esperaMin: 600, hastaHoras: 5 } }).detalles[0]?.campo, 'seguimiento.hastaHoras');
    // Todo vacío es el de siempre.
    assert.equal(validarSeccionIa('horarios', { seguimiento: { texto: null, esperaMin: null, hastaHoras: null } }).valor?.seguimiento, undefined);
  });
});

describe('motor: profesional sin horario cargado', () => {
  const sinLimite: ReglaMotor = { dias: null, desde: null, hasta: null, duracionMin: null, profesionales: null };
  const libre = { nombre: 'Profesional Sin Horario', jornada: [], puntuales: [], semanales: [] };
  const conHorario = { nombre: 'Profesional Con Horario', jornada: [{ diaSemana: 4, desde: '08:00', hasta: '10:00' }], puntuales: [], semanales: [] };
  const motor = (regla: ReglaMotor) =>
    new MotorAgendaIa({
      ajustes: { activo: true, capacidadFranja: 4, franjaMin: 60, margenMin: 120, horizonteDias: 14 },
      horario: [1, 2, 3, 4, 5, 6].map(d => ({ diaSemana: d, activo: true, inicio: '08:00', fin: '17:00' })),
      bloqueos: [],
      ocupados: [],
      ahora: new Date(AHORA),
      festivos: FESTIVOS_NACIONALES,
      regla,
    });
  const horas = (m: MotorAgendaIa) => m.franjasValidas(JUEVES, 1).map(v => v.franja.desde);

  it('por defecto (o sin decirlo) cuenta como disponible en todo el horario, como antes', () => {
    assert.equal(horas(motor({ ...sinLimite, profesionales: [libre] })).length, 9);
    assert.equal(horas(motor({ ...sinLimite, profesionales: [libre], sinHorarioDisponible: true })).length, 9);
    assert.equal(profesionalesSinHorario({ ...sinLimite, profesionales: [libre], sinHorarioDisponible: true }), null);
  });

  it('con la opción en No: no cuenta; si nadie tiene horario, el servicio se queda sin cupos y se sabe por qué', () => {
    const solo = { ...sinLimite, profesionales: [libre], sinHorarioDisponible: false };
    assert.deepEqual(horas(motor(solo)), []);
    assert.deepEqual(profesionalesSinHorario(solo), ['Profesional Sin Horario']);
    const mixto = { ...sinLimite, profesionales: [libre, conHorario], sinHorarioDisponible: false };
    assert.deepEqual(horas(motor(mixto)), ['08:00', '09:00']);
    assert.equal(profesionalesSinHorario(mixto), null);
    // Sin profesionales marcados, la opción no limita.
    assert.equal(profesionalesSinHorario({ ...sinLimite, profesionales: null, sinHorarioDisponible: false }), null);
  });
});

let pg: PGlite;
let cuentaId: string;
let adminId: string;
let db: ReturnType<typeof baseConTransaccion>;
let auditor: Auditor;
let agendaIa: CasosAgendaIa;
let reglas: CasosReglasServicioAgendaIa;
let agenda: CasosAgenda;
let peeling: string;
let profesional: string;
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
  agendaIa = new CasosAgendaIa(db as never, auditor, () => reloj.ahora);
  reglas = new CasosReglasServicioAgendaIa(db as never, auditor);
  agenda = new CasosAgenda(db as never, auditor, cifradorTransparente as never);
  peeling = await crearServicio(pg, cuentaId, 'Servicio H inventado');
  for (const dia of [1, 2, 3, 4, 5, 6]) await agendaIa.cambiarHorario(ctx(), String(dia), { activo: true, inicio: '08:00', fin: '17:00' });
  await agendaIa.cambiarAjustes(ctx(), { activo: true });
  profesional = await crearProfesional(pg, cuentaId, 'Profesional Inventada Sin Horario');
  await pg.query(`UPDATE usuarios SET estado = 'activo' WHERE id = (SELECT usuario_id FROM profesionales WHERE id = $1)`, [profesional]);
  await pg.query(`INSERT INTO matriz_routing (id, cuenta_id, servicio_id, profesional_id) VALUES ($1, $2, $3, $4)`, [randomUUID(), cuentaId, peeling, profesional]);
  await reglas.guardar(ctx(), peeling, { segunProfesionales: true });
});

after(async () => {
  await pg?.close();
});

describe('148: la opción en la base', () => {

});

describe('profesional sin horario: aviso, lo que recibe el agente y el horario en «Agenda»', () => {
  it('con Sí, el servicio se ofrece en todo el horario y el aviso dice qué pasaría con No', async () => {
    const r = await agendaIa.franjas({ desde: JUEVES, dias: '1', servicio: 'Servicio H inventado' });
    assert.equal(r.franjas.length, 9);
    assert.equal('sinHorarioProfesionales' in r, false);
    const aviso = await agendaIa.avisoSinHorario(ctx());
    assert.equal(aviso.profesionalSinHorarioDisponible, true);
    assert.deepEqual(aviso.profesionales.map(e => e.nombre), ['Profesional Inventada Sin Horario']);
    assert.deepEqual(aviso.servicios.map(p => p.nombre), ['Servicio H inventado']);
  });

  it('con No: sin cupos para ese servicio y franjas dice por qué (para el traspaso del agente); se audita', async () => {
    await agendaIa.cambiarAjustes(ctx(), { profesionalSinHorarioDisponible: false });
    assert.equal((await auditoriaDe(pg, 'agenda_ia_ajustes_cambiados')).some(a => (a.despues as Record<string, unknown>)['profesionalSinHorarioDisponible'] === false), true);
    const r = await agendaIa.franjas({ desde: JUEVES, dias: '2', servicio: 'Servicio H inventado' });
    assert.deepEqual(r.franjas, []);
    assert.deepEqual(r.sinHorarioProfesionales, { servicio: 'Servicio H inventado', profesionales: ['Profesional Inventada Sin Horario'] });
    // La IA nunca ofrece una hora en que no atiende nadie: tampoco sin servicio (cuenta todo el negocio). Con No y
    // nadie con horario, no hay cupos; con Sí (abajo) vuelven a ser todo el horario del negocio.
    assert.equal((await agendaIa.franjas({ desde: JUEVES, dias: '1' })).franjas.length, 0);
    await assert.rejects(agendaIa.cambiarAjustes(ctx(), { profesionalSinHorarioDisponible: 'no' }));
  });

  it('al cargar su horario en «Agenda» vuelve a tener cupos (solo en ese horario) y sale del aviso', async () => {
    const jornada = await agenda.reemplazarJornada(ctx(), profesional, { dias: [{ diaSemana: 4, horaInicio: '08:00', horaFin: '11:00' }] });
    assert.deepEqual(jornada.items.map(f => [f.diaSemana, f.horaInicio, f.horaFin, f.tipo]), [[4, '08:00', '11:00', 'habitual']]);
    assert.equal((await auditoriaDe(pg, 'jornada_profesional_cambiada')).length, 1);
    const r = await agendaIa.franjas({ desde: JUEVES, dias: '1', servicio: 'Servicio H inventado' });
    assert.deepEqual(r.franjas.map(f => f.inicio), [b(JUEVES, '08:00'), b(JUEVES, '09:00'), b(JUEVES, '10:00')]);
    assert.equal('sinHorarioProfesionales' in r, false);
    const aviso = await agendaIa.avisoSinHorario(ctx());
    assert.deepEqual([aviso.profesionales, aviso.servicios], [[], []]);
    // Sin servicio (o uno sin regla), también solo cuando atiende alguien del negocio.
    assert.deepEqual((await agendaIa.franjas({ desde: JUEVES, dias: '1' })).franjas.map(f => f.inicio), [b(JUEVES, '08:00'), b(JUEVES, '09:00'), b(JUEVES, '10:00')]);
    // Reemplazar con una lista vacía lo deja sin horario; las horas al revés no valen.
    await assert.rejects(agenda.reemplazarJornada(ctx(), profesional, { dias: [{ diaSemana: 4, horaInicio: '11:00', horaFin: '08:00' }] }));
    await agenda.reemplazarJornada(ctx(), profesional, { dias: [] });
    assert.deepEqual((await agendaIa.franjas({ desde: JUEVES, dias: '1', servicio: 'Servicio H inventado' })).franjas, []);
    await agendaIa.cambiarAjustes(ctx(), { profesionalSinHorarioDisponible: true });
    assert.equal((await agendaIa.franjas({ desde: JUEVES, dias: '1' })).franjas.length, 9);
  });

  it('un día con varias franjas (mañana partida y tarde) se guarda y se lee entero; dos que se pisan no valen', async () => {
    const tres = [
      { diaSemana: 4, horaInicio: '08:00', horaFin: '09:00' },
      { diaSemana: 4, horaInicio: '09:00', horaFin: '12:00' },
      { diaSemana: 4, horaInicio: '14:00', horaFin: '16:00' },
    ];
    const jornada = await agenda.reemplazarJornada(ctx(), profesional, { dias: tres });
    assert.deepEqual(jornada.items.map(f => [f.horaInicio, f.horaFin]), [['08:00', '09:00'], ['09:00', '12:00'], ['14:00', '16:00']]);
    await assert.rejects(
      agenda.reemplazarJornada(ctx(), profesional, { dias: [...tres, { diaSemana: 4, horaInicio: '11:00', horaFin: '15:00' }] }),
      (e: { detalles?: { mensaje: string }[] }) => !!e.detalles?.some(d => /se pueden pisar/.test(d.mensaje)),
    );
    // Las franjas que se tocan cuentan como una para la IA: 8:00 a 12:00 y 14:00 a 16:00 (la de las 13 queda fuera).
    await agendaIa.cambiarAjustes(ctx(), { profesionalSinHorarioDisponible: false });
    const r = await agendaIa.franjas({ desde: JUEVES, dias: '1', servicio: 'Servicio H inventado' });
    assert.deepEqual(r.franjas.map(f => f.inicio), ['08:00', '09:00', '10:00', '11:00', '14:00', '15:00'].map(h => b(JUEVES, h)));
    await agendaIa.cambiarAjustes(ctx(), { profesionalSinHorarioDisponible: true });
    await agenda.reemplazarJornada(ctx(), profesional, { dias: [] });
  });
});

describe('lo que recibe el agente y la dirección de la plantilla de Meta', () => {
  it('/ia trae el margen y la caducidad de la agenda, y el aviso, el horario de las personas y el seguimiento (null: los de siempre)', async () => {
    const { cuerpo } = await new CasosIaAgente(db as never).configuracion(cuentaId, 'publicada');
    assert.deepEqual(cuerpo.agenda, { margenMin: 120, caducidadHoras: 24, iaConfirma: false });
    assert.deepEqual([cuerpo.datosPersonales.avisoDatos, cuerpo.datosPersonales.enlacePolitica], [null, null]);
    assert.deepEqual([cuerpo.horarios.atencionPersonas, cuerpo.horarios.seguimiento], [null, null]);
  });

  it('la huella de /contexto cambia cuando cambia el margen (el agente lo relee sin otra versión publicada)', async () => {
    const antes = await huellaOperacionAgente(db as never, cuentaId);
    assert.equal(await huellaOperacionAgente(db as never, cuentaId), antes);
    await agendaIa.cambiarAjustes(ctx(), { margenMin: 90 });
    assert.notEqual(await huellaOperacionAgente(db as never, cuentaId), antes);
    assert.equal((await new CasosIaAgente(db as never).marca(cuentaId)).huella, await huellaOperacionAgente(db as never, cuentaId));
    assert.equal((await new CasosIaAgente(db as never).configuracion(cuentaId, 'publicada')).cuerpo.agenda?.margenMin, 90);
    await agendaIa.cambiarAjustes(ctx(), { margenMin: 120 });
  });

  it('182: «la IA confirma las citas» llega al agente y cambia la huella; las horas para liberar citas se validan y se leen', async () => {
    const antes = await huellaOperacionAgente(db as never, cuentaId);
    const vista = await agendaIa.cambiarAjustes(ctx(), { iaConfirma: true, horasLiberarCitas: 72 });
    assert.deepEqual([vista.ajustes.iaConfirma, vista.ajustes.horasLiberarCitas], [true, 72]);
    assert.notEqual(await huellaOperacionAgente(db as never, cuentaId), antes);
    assert.equal((await new CasosIaAgente(db as never).configuracion(cuentaId, 'publicada')).cuerpo.agenda?.iaConfirma, true);
    await assert.rejects(agendaIa.cambiarAjustes(ctx(), { horasLiberarCitas: 0 }), /Revisa los ajustes/);
    await assert.rejects(agendaIa.cambiarAjustes(ctx(), { iaConfirma: 'si' }), /Revisa los ajustes/);
    await agendaIa.cambiarAjustes(ctx(), { iaConfirma: false, horasLiberarCitas: 48 });
    assert.equal(await huellaOperacionAgente(db as never, cuentaId), antes);
  });

  it('{{4}} de la confirmación: la dirección de «Datos del negocio» publicada, o la de siempre; nunca `cuentas.direccion`', async () => {
    const confirmaciones = new CasosConfirmaciones(db as never, cifradorTransparente as never, auditor, { enviar: async () => ({}) } as never, { recordatorio: false, confirmacion: false } as never);
    const direccion = () => (confirmaciones as unknown as { direccionDeCuenta(c: string): Promise<string | null> }).direccionDeCuenta(cuentaId);
    await pg.query(`UPDATE cuentas SET direccion = 'Calle Vieja 1 # 2-3 [EJEMPLO]' WHERE id = $1`, [cuentaId]);
    await pg.query(`DELETE FROM ia_configuracion WHERE cuenta_id = $1 AND estado = 'publicada'`, [cuentaId]);
    assert.equal(await direccion(), IA_POR_DEFECTO.negocio.direccion);
    await pg.query(
      `INSERT INTO ia_configuracion (cuenta_id, estado, contenido, version, revision) VALUES ($1, 'publicada', $2::jsonb, 1, 1)`,
      [cuentaId, JSON.stringify({ negocio: { nombre: null, direccion: 'Carrera 7 # 80-12, zona del negocio [EJEMPLO]', comoLlegar: null, telefono: null } })],
    );
    assert.equal(await direccion(), 'Carrera 7 # 80-12, zona del negocio [EJEMPLO]');
  });
});

describe('rutas nuevas por HTTP con la guardia real (403 por rol)', () => {
  let app: INestApplication;
  let base = '';
  const personas: Record<string, { id: string; rol: NombreRol }> = {};
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  // Ven las reglas de la agenda (agenda-ia:ver), pero no las cambian.
  const VEN_AGENDA_IA = { supervisora: ['SUPERVISOR'], asesora: ['ASESOR'], recepcion: ['RECEPCION'], auditoria: ['AUDITORIA'] };
  const SIN_AGENDA_IA = { auxiliar: ['AUXILIAR'], gestoraEtiquetas: ['ETIQUETAS'], gestoraIa: ['IA'], sinRol: [] as string[] };

  before(async () => {
    for (const [nombre, roles] of Object.entries({ admin: ['ADMIN'], ...VEN_AGENDA_IA, ...SIN_AGENDA_IA, profesionalRol: ['PROFESIONAL'] })) {
      personas[nombre] = { id: await crearUsuario(pg, cuentaId, `${nombre} [EJEMPLO]`, roles), rol: 'user' };
    }
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, db as never);
    @Module({
      controllers: [ControladorAgendaIaPanel, ControladorProfesionales],
      providers: [
        { provide: CasosAgendaIa, useValue: agendaIa },
        { provide: CasosAgenda, useValue: agenda },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    // ControladorProfesionales recibe CasosAgenda por el tipo (metadatos que tsx no emite): se le da aquí el de la prueba.
    (app.get(ControladorProfesionales) as unknown as { casos: CasosAgenda }).casos = agenda;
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
    const r = await fetch(`${base}/api/${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuentaId },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    return { estado: r.status, json: texto ? JSON.parse(texto) : null };
  }

  it('el aviso de profesionales sin horario: lo ve quien ve la agenda de la IA; los demás, 403', async () => {
    assert.equal((await pedir('GET', 'admin', 'agenda-ia/profesionales-sin-horario')).estado, 200);
    for (const nombre of Object.keys(VEN_AGENDA_IA)) assert.equal((await pedir('GET', nombre, 'agenda-ia/profesionales-sin-horario')).estado, 200, nombre);
    for (const nombre of [...Object.keys(SIN_AGENDA_IA), 'profesionalRol']) assert.equal((await pedir('GET', nombre, 'agenda-ia/profesionales-sin-horario')).estado, 403, nombre);
  });

  it('la opción solo la cambia quien administra las reglas de la agenda (403 a los que solo ven)', async () => {
    for (const nombre of [...Object.keys(VEN_AGENDA_IA), ...Object.keys(SIN_AGENDA_IA)]) {
      assert.equal((await pedir('PATCH', nombre, 'agenda-ia/ajustes', { profesionalSinHorarioDisponible: false })).estado, 403, nombre);
    }
    assert.equal((await agendaIa.leerAjustes(ctx())).ajustes.profesionalSinHorarioDisponible, true);
    assert.equal((await pedir('PATCH', 'admin', 'agenda-ia/ajustes', { profesionalSinHorarioDisponible: false })).estado, 200);
    assert.equal((await pedir('PATCH', 'admin', 'agenda-ia/ajustes', { profesionalSinHorarioDisponible: true })).estado, 200);
  });

  it('el horario de un profesional: con «Agenda» (cita:leer) se guarda; sin ella, 403; el profesional solo el suyo', async () => {
    const DIAS = { dias: [{ diaSemana: 2, horaInicio: '09:00', horaFin: '12:00' }] };
    assert.equal((await pedir('PUT', 'admin', `profesionales/${profesional}/jornada`, DIAS)).estado, 200);
    assert.equal((await pedir('PUT', 'admin', `profesionales/${profesional}/jornada`, { dias: [{ diaSemana: 9, horaInicio: '09:00', horaFin: '12:00' }] })).estado, 422);
    // Con «Agenda» en ámbito «todos» (cita:leer): cambian el horario de cualquier profesional.
    for (const nombre of ['supervisora', 'recepcion', 'auxiliar']) {
      assert.equal((await pedir('PUT', nombre, `profesionales/${profesional}/jornada`, DIAS)).estado, 200, nombre);
    }
    // La asesora tiene «Agenda» con ámbito «propios»: ve la agenda de todos para agendar, pero no cambia el horario
    // de un profesional que no es ella (la misma regla que los bloqueos).
    const asesora = await pedir('PUT', 'asesora', `profesionales/${profesional}/jornada`, DIAS);
    assert.equal(asesora.estado, 403);
    assert.match(asesora.json.mensaje, /propio horario/);
    // Sin el módulo, 403; Auditoría solo lee, 403 al guardar.
    for (const nombre of ['gestoraEtiquetas', 'gestoraIa', 'sinRol', 'auditoria']) {
      assert.equal((await pedir('PUT', nombre, `profesionales/${profesional}/jornada`, DIAS)).estado, 403, nombre);
    }
    // El rol profesional (ámbito «propios»): el horario de otro profesional, 403.
    assert.equal((await pedir('PUT', 'profesionalRol', `profesionales/${profesional}/jornada`, DIAS)).estado, 403);
    await agenda.reemplazarJornada(ctx(), profesional, { dias: [] });
  });
});
