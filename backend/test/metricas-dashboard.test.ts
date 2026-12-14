import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import {
  CANALES,
  ETAPAS_EMBUDO_DASHBOARD,
  PERIODO_DASHBOARD_POR_DEFECTO,
  Rol,
  type CodigoPermiso,
  type MetricasDashboard,
  type NombreRol,
} from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import { diaBogota } from '../src/modulos/crm/conversaciones-derivadas';
import { CasosMetricasDashboard, ErrorPeriodoDashboard, leerPeriodo } from '../src/modulos/metricas-dashboard/casos-metricas-dashboard';
import {
  CONTROLADORES_METRICAS_DASHBOARD,
  ControladorMetricasDashboard,
  PROVEEDORES_METRICAS_DASHBOARD,
} from '../src/modulos/metricas-dashboard/controlador-metricas-dashboard';
import { CasosPanelLeads } from '../src/modulos/scoring/casos-panel-leads';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { grupoDe } from '../src/modulos/scoring/panel-leads';
import { slaDeLead } from '../src/modulos/scoring/motor-scoring';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import type { Contexto } from '../src/nucleo/contexto';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import {
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  crearProfesional,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * DASHBOARD-METRICAS: `GET /api/panel/metricas?dias=7|14|30`.
 *
 * Serie con exactamente `dias` puntos y los días sin leads en 0, el periodo
 * anterior de igual largo, el embudo por cohorte que nunca sube, el 400 con
 * un `dias` inválido, las secciones en `null` sin su permiso, el alcance
 * `propio` del SLA y de los canales (comparado con `GET /api/scoring/panel-leads`),
 * el alcance de las citas de hoy (el de `GET /api/agenda/citas`) y los días de
 * zona del negocio en el borde de la medianoche. PostgreSQL de verdad (PGlite con el
 * migrador real); nombres y teléfonos sintéticos.
 */

const MIN = 60_000;
const DIA = 86_400_000;
/** 10:00 del negocio del lunes. */
const AHORA = Date.parse('2026-11-16T15:00:00.000Z');

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

const routingFalso = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };

function scoring(): CasosScoring {
  const db = baseConTransaccion(pg);
  const sinc = { todas: () => [], alCambiar: () => undefined };
  return new CasosScoring(db as never, cifradorTransparente as never, new Auditor(db as never), sinc as never, routingFalso as never);
}

function casos(): CasosMetricasDashboard {
  return new CasosMetricasDashboard(comoBaseDatos(pg) as never, scoring());
}

/**
 * Un rol de plataforma con solo estos permisos, para probar las secciones sin permiso. Desde la 079 el rol `user` solo
 * trae el perfil; la persona de estas pruebas se crea sin roles de negocio y sin el rol transitorio BASE_ANTERIOR.
 */
class RolSolo extends Rol {
  readonly nombre: NombreRol = 'user';
  constructor(private readonly permisos: CodigoPermiso[]) {
    super();
  }
  codigos(): CodigoPermiso[] {
    return this.permisos;
  }
}

function contextoCon(cuentaId: string, usuarioId: string, permisos: CodigoPermiso[]): Contexto {
  return { ...contextoDe(cuentaId, usuarioId), rol: new RolSolo(permisos) };
}

/** Mediodía del negocio (17:00 UTC) de hace `dias` días respecto de `ahora`, en ISO. */
function mediodia(dias: number, ahora = AHORA): string {
  return new Date(Date.parse(`${diaBogota(ahora)}T17:00:00.000Z`) - dias * DIA).toISOString();
}

interface DatosLead {
  creadoEn: string;
  estado?: string;
  canal?: string;
  primeraRespuestaEn?: string | null;
  asignadoA?: string | null;
  clienteId?: string | null;
}

async function lead(cuentaId: string, datos: DatosLead): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, creado_en,
                        primera_respuesta_en, asignado_a, cliente_id)
     VALUES ($1, $2, 'Lead sintético', '+573000000000', $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9)`,
    [
      id,
      cuentaId,
      `hash-${id}`,
      datos.canal ?? 'whatsapp',
      datos.estado ?? 'nuevo',
      datos.creadoEn,
      datos.primeraRespuestaEn ?? null,
      datos.asignadoA ?? null,
      datos.clienteId ?? null,
    ],
  );
  return id;
}

async function reservaIa(cuentaId: string, leadId: string, estado: string): Promise<void> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, idempotencia, lead_id)
     VALUES ($1, $2, $3::timestamptz, $3::timestamptz + interval '1 hour', $4, '123', $5, $6)`,
    [id, cuentaId, new Date(AHORA + 2 * DIA).toISOString(), estado, `prueba-${id}`, leadId],
  );
}

/**
 * Cita del cliente a mano. `creadaEn`: cuándo se creó la cita; por defecto una
 * hora antes de `AHORA`, después de que entraran los leads de «ayer».
 */
async function citaDe(
  cuentaId: string,
  clienteId: string,
  profesionalId: string,
  tipo: string,
  estado: string,
  creadaEn?: string,
): Promise<string> {
  const pasada = estado === 'asistio' || estado === 'no_asistio';
  return crearCitaDirecta(pg, {
    cuentaId,
    clienteId,
    profesionalId,
    tipo,
    estado,
    inicio: new Date(pasada ? AHORA - 2 * 60 * MIN : AHORA + 2 * DIA).toISOString(),
    creadoEn: creadaEn ?? new Date(AHORA - 60 * MIN).toISOString(),
  });
}

/** Pago del cliente; uno validado lleva quién y cuándo (`pago_validado_exige_persona`). */
async function pago(cuentaId: string, clienteId: string, estado: string, validadoPor: string | null, creadoEn?: string): Promise<void> {
  const validado = estado === 'validado_humano';
  const cuando = creadoEn ?? new Date(AHORA - 60 * MIN).toISOString();
  await pg.query(
    `INSERT INTO pagos (id, cuenta_id, cliente_id, concepto, monto_cop, estado, validado_por, validado_en, creado_en)
     VALUES ($1, $2, $3, 'Abono [EJEMPLO]', 100000, $4, $5, $6::timestamptz, $7::timestamptz)`,
    [randomUUID(), cuentaId, clienteId, estado, validado ? validadoPor : null, validado ? cuando : null, cuando],
  );
}

/** Usuario de la cuenta con su rol de negocio y su contexto de plataforma `user`. */
async function persona(cuentaId: string, nombre: string, roles: string[]): Promise<{ id: string; contexto: Contexto }> {
  const id = await crearUsuario(pg, cuentaId, nombre, roles);
  return { id, contexto: contextoDe(cuentaId, id, 'user', nombre) };
}

function serieComoMapa(metricas: MetricasDashboard): Record<string, number> {
  return Object.fromEntries((metricas.leads?.serie ?? []).map(punto => [punto.fecha, punto.leads]));
}

//*************************************************//
//****  El periodo                              ****//
//*************************************************//

describe('DASHBOARD-METRICAS · el periodo (`dias`)', () => {
  it('ausente → el de por defecto; 7, 14 y 30 valen; lo demás es 400 con el campo «dias»', () => {
    assert.equal(leerPeriodo(undefined), PERIODO_DASHBOARD_POR_DEFECTO);
    assert.equal(leerPeriodo('7'), 7);
    assert.equal(leerPeriodo('14'), 14);
    assert.equal(leerPeriodo('30'), 30);
    for (const malo of ['', '15', '0', '-7', '7.5', 'abc', '07', ['7', '14'], 7]) {
      assert.throws(
        () => leerPeriodo(malo),
        (error: unknown) =>
          error instanceof ErrorPeriodoDashboard &&
          error.estadoHttp === 400 &&
          error.codigo === 'validacion' &&
          error.detalles.some(detalle => detalle.campo === 'dias'),
        JSON.stringify(malo),
      );
    }
  });
});

//*************************************************//
//****  Serie y periodo anterior                ****//
//*************************************************//

describe('DASHBOARD-METRICAS · serie diaria y periodo anterior', () => {
  let cuentaId: string;
  let ctx: Contexto;

  before(async () => {
    cuentaId = await crearCuenta(pg);
    ctx = (await persona(cuentaId, '[EJEMPLO] Coordinadora', ['SUPERVISOR'])).contexto;
    // Días atrás de cada lead (mediodía del negocio). Un convertido también entró ese día: cuenta.
    for (const dias of [0, 0, 2, 6, 6, 6, 7, 13, 14]) await lead(cuentaId, { creadoEn: mediodia(dias) });
    await lead(cuentaId, { creadoEn: mediodia(0), estado: 'convertido' });
    // Otra cuenta, el mismo día: no se cuenta.
    await lead(await crearCuenta(pg), { creadoEn: mediodia(0) });
  });

  it('7 días: exactamente 7 puntos del más antiguo a hoy, los días sin leads en 0; el anterior son los 7 de antes', async () => {
    const m = await casos().metricas(ctx, '7', AHORA);
    assert.equal(m.periodo, 7);
    assert.equal(m.desde, '2026-11-10');
    assert.equal(m.hasta, '2026-11-16');
    assert.equal(m.generadoEn, new Date(AHORA).toISOString());
    assert.deepEqual(m.leads!.serie, [
      { fecha: '2026-11-10', leads: 3 },
      { fecha: '2026-11-11', leads: 0 },
      { fecha: '2026-11-12', leads: 0 },
      { fecha: '2026-11-13', leads: 0 },
      { fecha: '2026-11-14', leads: 1 },
      { fecha: '2026-11-15', leads: 0 },
      { fecha: '2026-11-16', leads: 3 },
    ]);
    assert.equal(m.leads!.total, 7);
    assert.equal(m.leads!.totalAnterior, 2, 'hace 7 y hace 13 días');
    assert.equal(m.leads!.promedioDiario, 1);
  });

  it('14 y 30 días: 14 y 30 puntos; total, anterior y promedio redondeado a un decimal', async () => {
    const catorce = await casos().metricas(ctx, '14', AHORA);
    assert.equal(catorce.leads!.serie.length, 14);
    assert.equal(catorce.desde, '2026-11-03');
    assert.equal(catorce.leads!.serie[0]!.fecha, catorce.desde);
    assert.equal(catorce.leads!.serie[13]!.fecha, catorce.hasta);
    assert.equal(catorce.leads!.serie.filter(p => p.leads === 0).length, 9);
    assert.equal(catorce.leads!.total, 9);
    assert.equal(catorce.leads!.totalAnterior, 1, 'el de hace 14 días');
    assert.equal(catorce.leads!.promedioDiario, 0.6);

    const treinta = await casos().metricas(ctx, '30', AHORA);
    assert.equal(treinta.leads!.serie.length, 30);
    assert.equal(treinta.leads!.total, 10);
    assert.equal(treinta.leads!.totalAnterior, 0);
    assert.equal(treinta.leads!.promedioDiario, 0.3);
    // Días seguidos, sin huecos ni repetidos.
    const fechas = treinta.leads!.serie.map(p => p.fecha);
    for (let i = 1; i < fechas.length; i += 1) {
      assert.equal(Date.parse(`${fechas[i]}T00:00:00Z`) - Date.parse(`${fechas[i - 1]}T00:00:00Z`), DIA);
    }
  });

  it('sin `dias` usa el periodo por defecto', async () => {
    const m = await casos().metricas(ctx, undefined, AHORA);
    assert.equal(m.periodo, PERIODO_DASHBOARD_POR_DEFECTO);
    assert.equal(m.leads!.serie.length, PERIODO_DASHBOARD_POR_DEFECTO);
  });
});

//*************************************************//
//****  Embudo por cohorte                      ****//
//*************************************************//

describe('DASHBOARD-METRICAS · embudo por cohorte', () => {
  let cuentaId: string;
  let ctx: Contexto;

  before(async () => {
    cuentaId = await crearCuenta(pg);
    const coordinadora = await persona(cuentaId, '[EJEMPLO] Coordinadora', ['SUPERVISOR']);
    ctx = coordinadora.contexto;
    const profesional = await crearProfesional(pg, cuentaId);
    let n = 0;
    const cliente = () => crearCliente(pg, cuentaId, { telefono: `+57300000${String((n += 1)).padStart(4, '0')}` });
    const ayer = mediodia(1);
    const convertido = async () => {
      const p = await cliente();
      await lead(cuentaId, { creadoEn: ayer, estado: 'convertido', clienteId: p });
      return p;
    };
    const cita = (clienteId: string, tipo: string, estado: string) => citaDe(cuentaId, clienteId, profesional, tipo, estado);

    // Cohorte de 7 días: entraron ayer.
    await lead(cuentaId, { creadoEn: ayer }); // A: solo nuevo
    await lead(cuentaId, { creadoEn: ayer, primeraRespuestaEn: new Date(Date.parse(ayer) + 10 * MIN).toISOString() }); // B: respondido
    await lead(cuentaId, { creadoEn: ayer, estado: 'en_atencion' }); // C: atendido
    const d = await lead(cuentaId, { creadoEn: ayer, estado: 'en_atencion' }); // D: la IA le apartó una hora
    await reservaIa(cuentaId, d, 'apartada');
    const j = await lead(cuentaId, { creadoEn: ayer, estado: 'perdido' }); // J: la reserva se liberó: no cuenta
    await reservaIa(cuentaId, j, 'liberada');
    await convertido(); // E: convertido sin cita
    await cita(await convertido(), 'asesoria', 'propuesta'); // F: con cita sin asistir
    await cita(await convertido(), 'servicio', 'no_asistio'); // K: servicio al que no asistió
    await pago(cuentaId, await convertido(), 'pago_pendiente_validacion', null); // L: pago sin validar
    await cita(await convertido(), 'asesoria', 'asistio'); // G: asistió a la asesoría
    await cita(await convertido(), 'servicio', 'asistio'); // H: se hizo un servicio
    await pago(cuentaId, await convertido(), 'validado_humano', coordinadora.id); // I: pagó
    // M: su cliente ya existía; el servicio y el pago son de antes de que entrara el lead.
    const m = await convertido();
    await citaDe(cuentaId, m, profesional, 'servicio', 'asistio', mediodia(30));
    await pago(cuentaId, m, 'validado_humano', coordinadora.id, mediodia(30));

    // Fuera de la cohorte de 7 días (entró hace 10), dentro de la de 14: se hizo un servicio.
    const viejo = await cliente();
    await lead(cuentaId, { creadoEn: mediodia(10), estado: 'convertido', clienteId: viejo });
    await citaDe(cuentaId, viejo, profesional, 'servicio', 'asistio', mediodia(5));
  });

  it('7 días: cada etapa cuenta a los de la cohorte que llegaron a ella o a una posterior; la conversión es la última sobre la primera', async () => {
    const m = await casos().metricas(ctx, '7', AHORA);
    assert.deepEqual(m.embudo, [
      { etapa: 'nuevos', cantidad: 13 },
      { etapa: 'contactados', cantidad: 11 },
      { etapa: 'asesoria_agendada', cantidad: 9 },
      { etapa: 'asistieron', cantidad: 3 },
      { etapa: 'clientes', cantidad: 2 },
    ]);
    assert.deepEqual(m.conversion, { leads: 13, clientes: 2, porcentaje: 15.4 });
    assert.equal(m.embudo![0]!.cantidad, m.leads!.total, 'la cohorte son los leads que entraron en el periodo');
  });

  it('14 días: entra el de hace 10 días; el embudo nunca sube y las etapas van en el orden del contrato', async () => {
    const m = await casos().metricas(ctx, '14', AHORA);
    assert.deepEqual(m.embudo!.map(e => e.cantidad), [14, 12, 10, 4, 3]);
    assert.deepEqual(m.embudo!.map(e => e.etapa), [...ETAPAS_EMBUDO_DASHBOARD]);
    for (let i = 1; i < m.embudo!.length; i += 1) assert.ok(m.embudo![i]!.cantidad <= m.embudo![i - 1]!.cantidad);
    assert.deepEqual(m.conversion, { leads: 14, clientes: 3, porcentaje: 21.4 });
  });

  // Definición decidida por el usuario: las tres últimas etapas se distinguen.
  type Preparar = (c: { cuentaId: string; clienteId: string; profesional: string; validador: string }) => Promise<unknown>;
  const casosDeUnLead: [string, number[], Preparar][] = [
    ['no tiene cita', [1, 1, 1, 0, 0], async () => undefined],
    ['tiene una cita sin asistir', [1, 1, 1, 0, 0], c => citaDe(c.cuentaId, c.clienteId, c.profesional, 'asesoria', 'propuesta')],
    ['tiene una cita cancelada', [1, 1, 1, 0, 0], c => citaDe(c.cuentaId, c.clienteId, c.profesional, 'asesoria', 'cancelada')],
    ['asistió a la asesoría', [1, 1, 1, 1, 0], c => citaDe(c.cuentaId, c.clienteId, c.profesional, 'asesoria', 'asistio')],
    ['asistió a un control', [1, 1, 1, 1, 0], c => citaDe(c.cuentaId, c.clienteId, c.profesional, 'control', 'asistio')],
    ['no asistió al servicio', [1, 1, 1, 0, 0], c => citaDe(c.cuentaId, c.clienteId, c.profesional, 'servicio', 'no_asistio')],
    ['se hizo un servicio', [1, 1, 1, 1, 1], c => citaDe(c.cuentaId, c.clienteId, c.profesional, 'servicio', 'asistio')],
    ['pagó (pago validado por una persona)', [1, 1, 1, 1, 1], c => pago(c.cuentaId, c.clienteId, 'validado_humano', c.validador)],
    ['tiene un pago sin validar', [1, 1, 1, 0, 0], c => pago(c.cuentaId, c.clienteId, 'pago_pendiente_validacion', null)],
    [
      'tiene servicio y pago de antes de entrar como lead',
      [1, 1, 1, 0, 0],
      async c => {
        await citaDe(c.cuentaId, c.clienteId, c.profesional, 'servicio', 'asistio', mediodia(30));
        await pago(c.cuentaId, c.clienteId, 'validado_humano', c.validador, mediodia(30));
      },
    ],
  ];
  for (const [nombre, esperado, preparar] of casosDeUnLead) {
    it(`un lead convertido que ${nombre}: ${esperado.join(' · ')}`, async () => {
      const cuenta = await crearCuenta(pg);
      const coordinadora = await persona(cuenta, '[EJEMPLO] Coordinadora', ['SUPERVISOR']);
      const profesional = await crearProfesional(pg, cuenta);
      const clienteId = await crearCliente(pg, cuenta, { telefono: '+573004440001' });
      await lead(cuenta, { creadoEn: mediodia(1), estado: 'convertido', clienteId });
      await preparar({ cuentaId: cuenta, clienteId, profesional, validador: coordinadora.id });
      const m = await casos().metricas(coordinadora.contexto, '7', AHORA);
      assert.deepEqual(m.embudo!.map(e => e.cantidad), esperado);
      assert.equal(m.conversion!.clientes, esperado[4]);
    });
  }

  it('una cohorte vacía da 0 en todas las etapas y conversión 0 (sin dividir por cero)', async () => {
    const vacia = await crearCuenta(pg);
    const ctxVacia = (await persona(vacia, '[EJEMPLO] Coordinadora', ['SUPERVISOR'])).contexto;
    const m = await casos().metricas(ctxVacia, '7', AHORA);
    assert.deepEqual(m.embudo!.map(e => e.cantidad), [0, 0, 0, 0, 0]);
    assert.deepEqual(m.conversion, { leads: 0, clientes: 0, porcentaje: 0 });
    assert.equal(m.leads!.serie.length, 7);
    assert.ok(m.leads!.serie.every(p => p.leads === 0));
  });
});

//*************************************************//
//****  SLA y canales con el alcance del panel  ****//
//*************************************************//

describe('DASHBOARD-METRICAS · SLA y canales: la definición y el alcance de GET /api/scoring/panel-leads', () => {
  let cuentaId: string;
  let coordinadora: { id: string; contexto: Contexto };
  let asesoraA: { id: string; contexto: Contexto };
  let recepcion: { id: string; contexto: Contexto };

  before(async () => {
    cuentaId = await crearCuenta(pg);
    coordinadora = await persona(cuentaId, '[EJEMPLO] Coordinadora', ['SUPERVISOR']);
    asesoraA = await persona(cuentaId, '[EJEMPLO] Asesora Ana', ['ASESOR']);
    const asesoraB = await persona(cuentaId, '[EJEMPLO] Asesora Bea', ['ASESOR']);
    recepcion = await persona(cuentaId, '[EJEMPLO] Recepción', ['RECEPCION']);
    // SLA de la cuenta: 60 minutos (no los 30 por defecto).
    await pg.query(`INSERT INTO umbrales_scoring (cuenta_id, sla_primera_respuesta_min) VALUES ($1, 60)`, [cuentaId]);
    const hace = (minutos: number) => new Date(AHORA - minutos * MIN).toISOString();
    await lead(cuentaId, { creadoEn: hace(29), canal: 'whatsapp', asignadoA: asesoraA.id }); // 48 %: a tiempo
    await lead(cuentaId, { creadoEn: hace(30), canal: 'whatsapp' }); // 50 %: por vencer
    await lead(cuentaId, { creadoEn: hace(59), canal: 'instagram', asignadoA: asesoraB.id }); // 98 %: por vencer
    await lead(cuentaId, { creadoEn: hace(60), canal: 'instagram' }); // 100 %: vencido
    await lead(cuentaId, { creadoEn: hace(90), canal: 'facebook', asignadoA: asesoraA.id }); // 150 %: crítico → vencido
    await lead(cuentaId, { creadoEn: hace(3 * 1440), canal: 'referido', asignadoA: asesoraB.id, primeraRespuestaEn: hace(3 * 1440 - 20) }); // respondido
    await lead(cuentaId, { creadoEn: hace(200), canal: 'whatsapp', estado: 'perdido', asignadoA: asesoraA.id }); // perdido: no es activo (decisión 3)
    await lead(cuentaId, { creadoEn: hace(500), canal: 'whatsapp', estado: 'convertido', asignadoA: asesoraA.id }); // no es activo
  });

  it('la coordinación ve todo: los 5 canales en el orden de CANALES (también los que están en 0) y los tres grupos del SLA', async () => {
    const m = await casos().metricas(coordinadora.contexto, '7', AHORA);
    assert.deepEqual(m.porCanal, [
      { canal: 'local', cantidad: 0 },
      { canal: 'whatsapp', cantidad: 2 },
      { canal: 'instagram', cantidad: 2 },
      { canal: 'facebook', cantidad: 1 },
      { canal: 'referido', cantidad: 1 },
    ]);
    assert.deepEqual(m.porCanal!.map(c => c.canal), [...CANALES]);
    assert.deepEqual(m.sla, { vencidos: 2, porVencer: 2, aTiempo: 2 });
  });

  it('alcance propio: la asesora (Leads con ámbito «propios») cuenta lo suyo y lo sin asignar; recepción no tiene Leads', async () => {
    const ana = await casos().metricas(asesoraA.contexto, '7', AHORA);
    assert.deepEqual(ana.porCanal!.map(c => [c.canal, c.cantidad]), [['local', 0], ['whatsapp', 2], ['instagram', 1], ['facebook', 1], ['referido', 0]]);
    assert.deepEqual(ana.sla, { vencidos: 2, porVencer: 1, aTiempo: 1 });
    // Sus clientes son las suyas (ámbito «propios»): el panel dice «Tus clientes», no «del negocio».
    assert.equal(ana.clientes?.propios, true);
    assert.equal((await casos().metricas(coordinadora.contexto, '7', AHORA)).clientes?.propios, false);
    const rec = await casos().metricas(recepcion.contexto, '7', AHORA);
    assert.equal(rec.sla, null);
  });

  it('dice lo mismo que el panel de leads y que grupoDe(slaDeLead()) para cada rol: una sola regla', async () => {
    const panel = new CasosPanelLeads(comoBaseDatos(pg) as never, cifradorTransparente as never, scoring());
    for (const quien of [coordinadora, asesoraA]) {
      const vista = await panel.panel(quien.contexto, undefined, undefined, AHORA);
      const m = await casos().metricas(quien.contexto, '7', AHORA);
      const porGrupo = (grupo: string) => vista.items.filter(f => f.grupo === grupo).length;
      assert.deepEqual(m.sla, { vencidos: porGrupo('vencido'), porVencer: porGrupo('por_vencer'), aTiempo: porGrupo('a_tiempo') }, quien.contexto.actor.nombreCompleto);
      for (const { canal, cantidad } of m.porCanal!) {
        assert.equal(cantidad, vista.items.filter(f => f.canal === canal).length, `${quien.contexto.actor.nombreCompleto} · ${canal}`);
      }
      // Y fila por fila, con las funciones del scoring sobre lo que hay en la base.
      const filas = await pg.query<{ creado_en: Date; primera_respuesta_en: Date | null }>(
        `SELECT creado_en, primera_respuesta_en FROM leads WHERE id = ANY($1::uuid[])`,
        [vista.items.map(f => f.leadId)],
      );
      const grupos = filas.rows.map(f => grupoDe(slaDeLead(new Date(f.creado_en), f.primera_respuesta_en ? new Date(f.primera_respuesta_en) : null, 60, AHORA)));
      assert.equal(m.sla!.vencidos, grupos.filter(g => g === 'vencido').length);
      assert.equal(m.sla!.porVencer, grupos.filter(g => g === 'por_vencer').length);
    }
  });
});

//*************************************************//
//****  Clientes y citas de hoy                ****//
//*************************************************//

describe('DASHBOARD-METRICAS · clientes y citas de hoy', () => {
  let cuentaId: string;
  let coordinadora: Contexto;
  let profesionalPropia: Contexto;

  before(async () => {
    cuentaId = await crearCuenta(pg);
    coordinadora = (await persona(cuentaId, '[EJEMPLO] Coordinadora', ['SUPERVISOR'])).contexto;
    const esp1 = await crearProfesional(pg, cuentaId, 'Profesional Uno [EJEMPLO]');
    const esp2 = await crearProfesional(pg, cuentaId, 'Profesional Dos [EJEMPLO]');
    const usuarioEsp1 = (await pg.query<{ usuario_id: string }>(`SELECT usuario_id FROM profesionales WHERE id = $1`, [esp1])).rows[0]!.usuario_id;
    await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = 'PROFESIONAL'`, [usuarioEsp1]);
    profesionalPropia = contextoDe(cuentaId, usuarioEsp1, 'user', 'Profesional Uno [EJEMPLO]');

    const cliente = await crearCliente(pg, cuentaId, { telefono: '+573001110001' });
    await crearCliente(pg, cuentaId, { telefono: '+573001110002' });
    const cita = (profesionalId: string, estado: string, inicio: string) =>
      crearCitaDirecta(pg, { cuentaId, clienteId: cliente, profesionalId, estado, inicio });
    // Hoy (en la zona del negocio, UTC−5).
    await cita(esp1, 'asistio', '2026-11-16T13:00:00Z'); // 08:00
    await cita(esp1, 'confirmada_local', '2026-11-16T19:00:00Z'); // 14:00
    await cita(esp1, 'propuesta', '2026-11-16T20:00:00Z'); // 15:00
    await cita(esp1, 'cancelada', '2026-11-16T21:00:00Z'); // no ocupa la agenda
    await cita(esp2, 'propuesta', '2026-11-16T14:00:00Z'); // 09:00
    await cita(esp2, 'liberada', '2026-11-16T16:00:00Z'); // no ocupa la agenda
    // Mañana: no es de hoy.
    await cita(esp1, 'confirmada_local', '2026-11-17T15:00:00Z');
  });

  it('clientes: el total de la cuenta', async () => {
    const m = await casos().metricas(coordinadora, '7', AHORA);
    const total = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM clientes WHERE cuenta_id = $1`, [cuentaId]);
    assert.deepEqual(m.clientes, { total: total.rows[0]!.n, propios: false });
    assert.equal(m.clientes!.total, 2);
  });

  it('citas de hoy: sin canceladas ni liberadas; confirmadas = confirmada_local, por confirmar = propuesta, y el total puede ser mayor que la suma', async () => {
    const m = await casos().metricas(coordinadora, '7', AHORA);
    assert.deepEqual(m.citasHoy, { total: 4, confirmadas: 1, porConfirmar: 2 });
  });

  it('alcance de GET /api/agenda/citas: el PROFESIONAL solo cuenta su agenda', async () => {
    const m = await casos().metricas(profesionalPropia, '7', AHORA);
    assert.deepEqual(m.citasHoy, { total: 3, confirmadas: 1, porConfirmar: 1 });
  });
});

//*************************************************//
//****  Borde de la medianoche del negocio        ****//
//*************************************************//

describe('DASHBOARD-METRICAS · días del negocio en el borde de la medianoche', () => {
  it('a las 23:50 del negocio (ya en UTC) hoy sigue siendo: los leads y las citas caen en su día del negocio', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = (await persona(cuentaId, '[EJEMPLO] Coordinadora', ['SUPERVISOR'])).contexto;
    const ahora = Date.parse('2026-11-17T04:50:00.000Z'); //  23:50 en la zona del negocio
    await lead(cuentaId, { creadoEn: '2026-11-10T04:59:00Z' }); //  23:59: periodo anterior
    await lead(cuentaId, { creadoEn: '2026-11-10T05:01:00Z' }); //  00:01: primer día del periodo
    await lead(cuentaId, { creadoEn: '2026-11-16T04:59:00Z' }); //  23:59
    await lead(cuentaId, { creadoEn: '2026-11-16T05:01:00Z' }); //  00:01
    await lead(cuentaId, { creadoEn: '2026-11-17T04:30:00Z' }); //  23:30 (en UTC)

    const profesional = await crearProfesional(pg, cuentaId);
    const cliente = await crearCliente(pg, cuentaId, { telefono: '+573002220001' });
    const cita = (estado: string, inicio: string) => crearCitaDirecta(pg, { cuentaId, clienteId: cliente, profesionalId: profesional, estado, inicio });
    await cita('confirmada_local', '2026-11-17T04:00:00Z'); //  23:00: hoy
    await cita('propuesta', '2026-11-17T05:30:00Z'); //  00:30: mañana
    await cita('propuesta', '2026-11-16T04:30:00Z'); //  23:30: ayer

    const m = await casos().metricas(ctx, '7', ahora);
    assert.equal(m.hasta, '2026-11-16');
    assert.equal(m.desde, '2026-11-10');
    const serie = serieComoMapa(m);
    assert.deepEqual(serie, {
      '2026-11-10': 1,
      '2026-11-11': 0,
      '2026-11-12': 0,
      '2026-11-13': 0,
      '2026-11-14': 0,
      '2026-11-15': 1,
      '2026-11-16': 2,
    });
    assert.equal(m.leads!.total, 4);
    assert.equal(m.leads!.totalAnterior, 1);
    assert.equal(m.embudo![0]!.cantidad, 4, 'la cohorte usa los mismos días');
    assert.deepEqual(m.citasHoy, { total: 1, confirmadas: 1, porConfirmar: 0 });

    // Un minuto después de la medianoche el periodo se corre un día.
    const despues = await casos().metricas(ctx, '7', Date.parse('2026-11-17T05:01:00.000Z'));
    assert.equal(despues.hasta, '2026-11-17');
    assert.equal(despues.desde, '2026-11-11');
    assert.equal(despues.leads!.totalAnterior, 2, 'el del pasa al periodo anterior, con el del ');
    assert.equal(despues.leads!.total, 3);
    assert.deepEqual(despues.citasHoy, { total: 1, confirmadas: 0, porConfirmar: 1 });
  });
});

//*************************************************//
//****  Secciones sin permiso                   ****//
//*************************************************//

describe('DASHBOARD-METRICAS · cada sección llega en null sin el permiso de su API', () => {
  let cuentaId: string;
  let sinRoles: string;

  before(async () => {
    cuentaId = await crearCuenta(pg);
    // Sin roles de negocio: lo que puede es exactamente lo de su rol de plataforma de prueba.
    sinRoles = await crearUsuario(pg, cuentaId, '[EJEMPLO] Sin roles', []);
    await lead(cuentaId, { creadoEn: mediodia(1) });
  });

  it('solo lead:leer: leads, embudo, conversión, canales y SLA (todo Leads, 080); clientes y citasHoy en null', async () => {
    const m = await casos().metricas(contextoCon(cuentaId, sinRoles, ['lead:leer']), '7', AHORA);
    assert.ok(m.leads && m.embudo && m.conversion && m.porCanal && m.sla);
    assert.deepEqual([m.clientes, m.citasHoy], [null, null]);
  });

  it('sin lead:leer: las secciones de Leads en null; clientes y citas sí; el periodo y sus días igual', async () => {
    const m = await casos().metricas(contextoCon(cuentaId, sinRoles, ['cliente:leer', 'cita:leer']), '14', AHORA);
    assert.deepEqual([m.leads, m.embudo, m.conversion, m.porCanal, m.sla], [null, null, null, null, null]);
    assert.ok(m.clientes && m.citasHoy);
    assert.deepEqual([m.periodo, m.desde, m.hasta], [14, '2026-11-03', '2026-11-16']);
  });

  it('sin ningún permiso: todo en null, pero con el periodo', async () => {
    const m = await casos().metricas(contextoCon(cuentaId, sinRoles, []), '30', AHORA);
    assert.deepEqual([m.leads, m.embudo, m.conversion, m.porCanal, m.sla, m.clientes, m.citasHoy], [null, null, null, null, null, null, null]);
    assert.deepEqual([m.periodo, m.desde, m.hasta], [30, '2026-10-18', '2026-11-16']);
  });

  it('un rol de negocio que da el permiso cuenta, como en la guardia (puedeEfectivo)', async () => {
    const supervisora = await crearUsuario(pg, cuentaId, '[EJEMPLO] Supervisora', ['SUPERVISOR']);
    const m = await casos().metricas(contextoCon(cuentaId, supervisora, []), '7', AHORA);
    assert.ok(m.leads, 'SUPERVISOR trae lead:leer');
  });
});

//*************************************************//
//****  Registro y HTTP                         ****//
//*************************************************//

describe('DASHBOARD-METRICAS · registro', () => {
  it('AppModule monta el controlador y el proveedor; la ruta pide solo la sesión: el Inicio es la portada (080)', () => {
    const controladores = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[];
    const proveedores = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[];
    for (const c of CONTROLADORES_METRICAS_DASHBOARD) assert.ok(controladores.includes(c));
    for (const p of PROVEEDORES_METRICAS_DASHBOARD) assert.ok(proveedores.includes(p));
    assert.ok(proveedores.includes(CasosScoring), 'usa el CasosScoring que ya registra el módulo');
    const permisos = Object.fromEntries(
      Object.getOwnPropertyNames(ControladorMetricasDashboard.prototype)
        .filter(n => n !== 'constructor')
        .map(n => [n, Reflect.getMetadata(PERMISO, (ControladorMetricasDashboard.prototype as any)[n])]),
    );
    assert.deepEqual(permisos, { metricas: 'perfil:leer' });
  });
});

describe('DASHBOARD-METRICAS · por HTTP con la guardia de permisos', () => {
  let app: INestApplication;
  let base: string;
  let cuentaId: string;
  let coordinadora: string;
  let recepcion: string;
  let soloIa: string;
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

  before(async () => {
    cuentaId = await crearCuenta(pg);
    coordinadora = await crearUsuario(pg, cuentaId, '[EJEMPLO] Coordinadora', ['SUPERVISOR']);
    // Con el módulo Dashboard (cliente:leer) pero sin Leads; y una cuenta nueva solo con el módulo IA.
    recepcion = await crearUsuario(pg, cuentaId, '[EJEMPLO] Recepción', ['RECEPCION']);
    soloIa = await crearUsuario(pg, cuentaId, '[EJEMPLO] Solo IA', ['IA']);
    await lead(cuentaId, { creadoEn: new Date(Date.now() - 5 * MIN).toISOString() });
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: CONTROLADORES_METRICAS_DASHBOARD,
      providers: [
        CasosMetricasDashboard,
        { provide: BaseDatos, useValue: comoBaseDatos(pg) },
        { provide: CasosScoring, useValue: scoring() },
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

  async function pedir(consulta: string, usuario: string | null, metodo = 'GET') {
    const cabeceras: Record<string, string> = {};
    if (usuario) cabeceras['Authorization'] = `Bearer ${usuario}`;
    const r = await fetch(`${base}/api/panel/metricas${consulta}`, { method: metodo, headers: cabeceras });
    const texto = await r.text();
    return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
  }

  it('401 sin sesión; 400 con un `dias` fuera del selector, con el formato de error de la API', async () => {
    assert.equal((await pedir('', null)).estado, 401);
    for (const consulta of ['?dias=15', '?dias=abc', '?dias=', '?dias=7&dias=14']) {
      const r = await pedir(consulta, coordinadora);
      assert.equal(r.estado, 400, consulta);
      assert.equal(r.json.codigo, 'validacion');
      assert.equal(typeof r.json.mensaje, 'string');
      assert.deepEqual(r.json.detalles.map((d: { campo: string }) => d.campo), ['dias']);
      assert.ok('solicitudId' in r.json);
    }
  });

  it('200: sin `dias`, el periodo por defecto con todos sus puntos y todas las secciones; con dias=7, siete; solo GET', async () => {
    const r = await pedir('', coordinadora);
    assert.equal(r.estado, 200);
    const m = r.json as MetricasDashboard;
    assert.equal(m.periodo, PERIODO_DASHBOARD_POR_DEFECTO);
    assert.equal(m.leads!.serie.length, PERIODO_DASHBOARD_POR_DEFECTO);
    assert.equal(m.leads!.serie[0]!.fecha, m.desde);
    assert.equal(m.leads!.serie[m.leads!.serie.length - 1]!.fecha, m.hasta);
    assert.ok(m.leads!.total >= 1);
    for (const seccion of ['leads', 'embudo', 'conversion', 'porCanal', 'sla', 'clientes', 'citasHoy'] as const) {
      assert.notEqual(m[seccion], null, seccion);
    }
    const siete = await pedir('?dias=7', coordinadora);
    assert.equal(siete.estado, 200);
    assert.equal(siete.json.leads.serie.length, 7);
    for (const metodo of ['POST', 'PATCH', 'PUT', 'DELETE']) {
      assert.equal((await pedir('', coordinadora, metodo)).estado, 404, `${metodo} no existe`);
    }
  });

  it('la sesión abre la ruta; cada sección llega solo con su módulo (sin Leads, en null; sin ninguno, todo en null)', async () => {
    const ia = await pedir('', soloIa);
    assert.equal(ia.estado, 200);
    const vacia = ia.json as MetricasDashboard;
    assert.deepEqual([vacia.leads, vacia.embudo, vacia.conversion, vacia.porCanal, vacia.sla, vacia.clientes, vacia.citasHoy], [null, null, null, null, null, null, null]);
    const r = await pedir('?dias=7', recepcion);
    assert.equal(r.estado, 200);
    const m = r.json as MetricasDashboard;
    assert.deepEqual([m.leads, m.embudo, m.conversion, m.porCanal, m.sla], [null, null, null, null, null]);
    assert.ok(m.clientes && m.citasHoy);
  });
});
