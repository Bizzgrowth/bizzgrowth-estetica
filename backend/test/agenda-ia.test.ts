import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { erroresRespuestaApartarAgendaIa, erroresRespuestaFranjasAgendaIa, erroresRespuestaValidarAgendaIa } from '../../contratos/src/index';
import { CasosAgendaIa } from '../src/modulos/agenda-ia/casos-agenda-ia';
import {
  MotorAgendaIa,
  isoBogota,
  type AjustesMotor,
  type BloqueoMotor,
  type DatosMotor,
  type Intervalo,
} from '../src/modulos/agenda-ia/motor-agenda-ia';
import { CasosCuentas } from '../src/modulos/cuentas/casos-cuentas';
import { FESTIVOS_NACIONALES } from '../src/modulos/protocolos/motor-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import { puedeEfectivo } from '../src/nucleo/guardia';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import {
  auditoriaDe,
  baseConTransaccion,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  crearProfesional,
  crearLead,
  crearCliente,
  crearServicio,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * calendario propio de la IA en el CRM. Pedido de Andrés
 * (`Correcciones_Agente_IA_Negocio_Ejemplo.pdf`  y pruebas 4–7, 10 y 13
 * de la ). Reglas puras del motor, la 042, y los casos de uso del agente y
 * del panel contra PostgreSQL real (PGlite). Sin red. Los nombres son [EJEMPLO].
 *
 * «Ahora» es el martes a las 07:00 del negocio (12:00 UTC): con el
 * margen de 2 h, la primera franja que la IA puede ofrecer es la de las 09:00.
 */

const AHORA = '2026-11-03T12:00:00Z';
const MARTES = '2026-11-03';
const MIERCOLES = '2026-11-04';
const DOMINGO = '2026-11-08';
/** Una hora del negocio en una fecha del negocio, como la manda el agente. */
const b = (fecha: string, hora: string) => `${fecha}T${hora}:00-05:00`;

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

//************************************************//
//****  Motor (reglas puras)                   ****//
//************************************************//

const LUNES_A_SABADO = [1, 2, 3, 4, 5, 6].map(d => ({ diaSemana: d, activo: true, inicio: '08:00', fin: '17:00' }));

/** Por defecto con los festivos reales del CRM (`FESTIVOS_NACIONALES`): es festivo. */
function motor(
  parcial: { ajustes?: Partial<AjustesMotor>; horario?: DatosMotor['horario']; bloqueos?: BloqueoMotor[]; ocupados?: Intervalo[]; ahora?: string; festivos?: ReadonlySet<string> } = {},
) {
  return new MotorAgendaIa({
    ajustes: { activo: true, capacidadFranja: 4, franjaMin: 60, margenMin: 120, horizonteDias: 14, ...parcial.ajustes },
    horario: parcial.horario ?? LUNES_A_SABADO,
    bloqueos: parcial.bloqueos ?? [],
    ocupados: parcial.ocupados ?? [],
    ahora: new Date(parcial.ahora ?? AHORA),
    festivos: parcial.festivos ?? FESTIVOS_NACIONALES,
  });
}

const motivo = (m: MotorAgendaIa, inicio: string) => m.evaluar(new Date(inicio)).motivo;

function bloqueo(fecha: string, tipo: BloqueoMotor['tipo'], desde: string | null = null, hasta: string | null = null): BloqueoMotor {
  return { id: randomUUID(), fecha, desde, hasta, tipo, motivo: null };
}

function ocupado(inicio: string, minutos = 60): Intervalo {
  const i = new Date(inicio);
  return { inicio: i, fin: new Date(i.getTime() + minutos * 60_000) };
}

describe('motor de reglas', () => {
  it('horario base: franjas de 60 min de 08:00 a 17:00; antes, después o un domingo sin horario no se ofrece', () => {
    const m = motor();
    assert.deepEqual(
      m.franjasDelDia(MARTES).map(f => f.desde),
      ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00'],
    );
    assert.equal(motivo(m, b(MIERCOLES, '07:00')), 'fuera_de_horario');
    assert.equal(motivo(m, b(MIERCOLES, '17:00')), 'fuera_de_horario');
    assert.equal(motivo(m, b(MIERCOLES, '16:00')), null);
    assert.equal(motivo(m, b(DOMINGO, '10:00')), 'dia_off');
    assert.deepEqual(m.franjasDelDia(DOMINGO), []);
    // Un cierre a las 16:30 deja la última franja entera de 15:00 a 16:00: la de 16:00 no cabe.
    const corto = motor({ horario: [{ diaSemana: 3, activo: true, inicio: '08:00', fin: '16:30' }] });
    assert.equal(motivo(corto, b(MIERCOLES, '15:00')), null);
    assert.equal(motivo(corto, b(MIERCOLES, '16:00')), 'fuera_de_horario');
    // Un día con horario pero apagado es día sin atención.
    const apagado = motor({ horario: [{ diaSemana: 3, activo: false, inicio: '08:00', fin: '17:00' }] });
    assert.equal(motivo(apagado, b(MIERCOLES, '10:00')), 'dia_off');
  });

  it('día off, festivo, cierre, vacaciones y bloqueo de día completo dan su motivo (prueba 5)', () => {
    for (const [tipo, esperado] of [
      ['off', 'dia_off'],
      ['festivo', 'festivo'],
      ['cierre', 'cierre'],
      ['vacaciones', 'cierre'],
      ['bloqueo', 'bloqueado'],
    ] as const) {
      const m = motor({ bloqueos: [bloqueo(MIERCOLES, tipo)] });
      assert.equal(motivo(m, b(MIERCOLES, '10:00')), esperado, tipo);
      assert.equal(motivo(m, b('2026-11-05', '10:00')), null, `${tipo}: el día siguiente sí`);
      assert.equal(m.franjasValidas(MIERCOLES, 1).length, 0, `${tipo}: ninguna franja ese día`);
    }
  });

  it('una franja bloqueada no se ofrece; la de al lado sí', () => {
    const m = motor({ bloqueos: [bloqueo(MIERCOLES, 'bloqueo', '10:00', '11:00')] });
    assert.equal(motivo(m, b(MIERCOLES, '10:00')), 'bloqueado');
    assert.equal(motivo(m, b(MIERCOLES, '11:00')), null);
    assert.equal(motivo(m, b(MIERCOLES, '09:00')), null);
    assert.ok(!m.franjasValidas(MIERCOLES, 1).some(v => v.franja.desde === '10:00'));
  });

  it('margen de 2 h: a las 07:00, las 09:00 sí; las 08:00 y «en 90 minutos» van a una persona (prueba 4)', () => {
    const m = motor();
    assert.equal(motivo(m, b(MARTES, '09:00')), null, 'justo 2 h después se puede');
    assert.equal(motivo(m, b(MARTES, '08:00')), 'menos_de_margen');
    assert.equal(motivo(m, b(MARTES, '08:30')), 'menos_de_margen', '90 minutos, a mitad de franja: escala, no rechaza');
    assert.equal(motivo(motor({ ajustes: { margenMin: 0 } }), b(MARTES, '08:00')), null, 'el margen es configurable');
    assert.equal(motivo(motor({ ajustes: { margenMin: 240 } }), b(MARTES, '10:00')), 'menos_de_margen');
  });

  it('horizonte de 14 días: el día 13 sí (si no es festivo), el 14 ya no', () => {
    const m = motor({ festivos: new Set(['2027-01-01']) });
    assert.equal(motivo(m, b('2026-11-16', '10:00')), null);
    assert.equal(motivo(m, b('2026-11-17', '10:00')), 'fuera_de_horizonte');
    assert.equal(motivo(motor({ ajustes: { horizonteDias: 1 } }), b(MIERCOLES, '10:00')), 'fuera_de_horizonte');
    assert.equal(motivo(motor({ ajustes: { horizonteDias: 11 } }), b('2026-11-14', '10:00')), 'fuera_de_horizonte');
    assert.equal(motivo(motor({ ajustes: { horizonteDias: 12 } }), b('2026-11-14', '10:00')), null);
  });

  it('festivos nacionales: los de FESTIVOS_NACIONALES, sin ningún bloqueo; después del último conocido no se ofrece nada', () => {
    assert.ok(FESTIVOS_NACIONALES.has('2026-11-16'), 'la lista del CRM trae  (CLAUDE.md )');
    const m = motor();
    assert.equal(motivo(m, b('2026-11-16', '10:00')), 'festivo');
    assert.equal(m.esFestivoNacional('2026-11-16'), true);
    assert.equal(m.franjasValidas('2026-11-16', 1).length, 0);
    assert.equal(m.festivosConocidosHasta, [...FESTIVOS_NACIONALES].sort().reverse()[0]);
    // A fin de año, con el horizonte cruzando el último festivo conocido. E-P4 (K-25): la lista del
    // CRM ya llega al -2027 (festivos-2027.test.ts); el corte se prueba con ella cortada en el 1-ene-2027.
    const diciembre = motor({ ahora: '2026-12-28T12:00:00Z', festivos: new Set([...FESTIVOS_NACIONALES].filter(f => f <= '2027-01-01')) });
    assert.equal(motivo(diciembre, b('2026-12-30', '10:00')), null);
    assert.equal(motivo(diciembre, b('2027-01-01', '10:00')), 'festivo');
    assert.equal(motivo(diciembre, b('2027-01-04', '10:00')), 'fuera_de_horizonte', 'después del último festivo que conoce el CRM');
    assert.ok(diciembre.franjasValidas('2026-12-28', 14).every(v => v.franja.fecha <= '2027-01-01'));
    // Otra lista, otro resultado: el motor no trae fechas propias.
    const otra = motor({ festivos: new Set(['2026-11-04', '2026-11-30']) });
    assert.equal(motivo(otra, b(MIERCOLES, '10:00')), 'festivo');
    assert.equal(motivo(otra, b('2026-11-16', '10:00')), null);
    assert.equal(motivo(motor({ festivos: new Set() }), b(MIERCOLES, '10:00')), 'fuera_de_horizonte', 'sin lista no se promete ningún día');
  });

  it('el módulo no escribe ninguna fecha: la única lista de festivos es FESTIVOS_NACIONALES', () => {
    const carpeta = join(process.cwd(), 'src', 'modulos', 'agenda-ia');
    for (const archivo of readdirSync(carpeta)) {
      const fuente = readFileSync(join(carpeta, archivo), 'utf8');
      // Una fecha suelta entre comillas (un festivo escrito a mano); los ejemplos ISO con hora no lo son.
      assert.ok(!/['"`]20\d\d-\d\d-\d\d['"`]/.test(fuente), `${archivo} trae una fecha escrita a mano`);
    }
    assert.match(readFileSync(join(carpeta, 'casos-agenda-ia.ts'), 'utf8'), /festivos: FESTIVOS_NACIONALES/);
  });

  it('lleno con 4: el quinto no cabe (prueba 6); una cita que cruza dos franjas ocupa las dos', () => {
    const tres = [1, 2, 3].map(() => ocupado(b(MIERCOLES, '10:00')));
    assert.equal(motivo(motor({ ocupados: tres }), b(MIERCOLES, '10:00')), null);
    assert.equal(motor({ ocupados: tres }).cupoLibre(motor().franjasDelDia(MIERCOLES)[2]!), 1);
    const cuatro = [...tres, ocupado(b(MIERCOLES, '10:00'))];
    assert.equal(motivo(motor({ ocupados: cuatro }), b(MIERCOLES, '10:00')), 'lleno');
    assert.equal(motivo(motor({ ocupados: cuatro, ajustes: { capacidadFranja: 5 } }), b(MIERCOLES, '10:00')), null, 'el cupo es configurable');
    const cruzada = motor({ ocupados: [ocupado(b(MIERCOLES, '09:30'))], ajustes: { capacidadFranja: 1 } });
    assert.equal(motivo(cruzada, b(MIERCOLES, '09:00')), 'lleno');
    assert.equal(motivo(cruzada, b(MIERCOLES, '10:00')), 'lleno');
    assert.equal(motivo(cruzada, b(MIERCOLES, '11:00')), null);
  });

  it('orden de Andrés : día, horario, bloqueo y cupo antes que el margen; una hora a mitad de franja no se aparta', () => {
    const lleno = [1, 2, 3, 4].map(() => ocupado(b(MARTES, '08:00')));
    assert.equal(motivo(motor({ ocupados: lleno }), b(MARTES, '08:00')), 'lleno');
    assert.equal(motivo(motor({ bloqueos: [bloqueo(MARTES, 'bloqueo', '08:00', '09:00')] }), b(MARTES, '08:00')), 'bloqueado');
    assert.equal(motivo(motor({ bloqueos: [bloqueo(MARTES, 'festivo')] }), b(MARTES, '08:00')), 'festivo');
    assert.equal(motivo(motor(), b(MIERCOLES, '10:30')), 'fuera_de_horario');
    assert.equal(motivo(motor(), `${MIERCOLES}T10:00:30-05:00`), 'fuera_de_horario', 'con segundos tampoco es el inicio de la franja');
  });

  it('pasado y agenda apagada', () => {
    assert.equal(motivo(motor(), b(MARTES, '06:00')), 'pasado');
    assert.equal(motivo(motor({ ajustes: { activo: false } }), b(MIERCOLES, '10:00')), 'agenda_apagada');
    assert.equal(motivo(motor({ ajustes: { activo: false } }), b(MARTES, '06:00')), 'agenda_apagada');
    assert.equal(motor({ ajustes: { activo: false } }).evaluar(new Date(b(MIERCOLES, '10:00')), { ignorarApagado: true }).motivo, null);
    assert.deepEqual(motor({ ajustes: { activo: false } }).alternativas(new Date(b(MIERCOLES, '10:00'))), []);
  });

  it('zona America/Bogota: las 19:00 del martes en la zona del negocio son las 00:00 UTC del miércoles y cuentan como martes', () => {
    const horario = [{ diaSemana: 2, activo: true, inicio: '08:00', fin: '21:00' }];
    const m = motor({ horario, bloqueos: [bloqueo(MIERCOLES, 'festivo')] });
    assert.equal(isoBogota(new Date('2026-11-04T00:00:00Z')), '2026-11-03T19:00:00-05:00');
    assert.equal(motivo(m, '2026-11-04T00:00:00Z'), null, 'el festivo del miércoles no toca el martes por la noche');
    assert.ok(m.franjasValidas(MARTES, 1).some(v => isoBogota(v.franja.inicio) === '2026-11-03T19:00:00-05:00'));
    const festivoMartes = motor({ horario, bloqueos: [bloqueo(MARTES, 'festivo')] });
    assert.equal(motivo(festivoMartes, '2026-11-04T00:00:00Z'), 'festivo');
    // La franja de las 20:00 termina a las 21:00 del negocio = 02:00 UTC del miércoles.
    const ultima = m.franjasDelDia(MARTES).at(-1)!;
    assert.equal(isoBogota(ultima.inicio), '2026-11-03T20:00:00-05:00');
    assert.equal(ultima.fin.toISOString(), '2026-11-04T02:00:00.000Z');
  });

  it('alternativas: hasta 3, las siguientes a la pedida; si no hay, las primeras del horizonte', () => {
    const lleno = [1, 2, 3, 4].map(() => ocupado(b(MIERCOLES, '10:00')));
    const m = motor({ ocupados: lleno });
    assert.deepEqual(
      m.alternativas(new Date(b(MIERCOLES, '10:00'))).map(v => isoBogota(v.franja.inicio)),
      [b(MIERCOLES, '11:00'), b(MIERCOLES, '12:00'), b(MIERCOLES, '13:00')],
    );
    assert.deepEqual(
      m.alternativas(new Date(b('2026-12-25', '10:00'))).map(v => isoBogota(v.franja.inicio)),
      [b(MARTES, '09:00'), b(MARTES, '10:00'), b(MARTES, '11:00')],
      'fuera del horizonte: las primeras que hay',
    );
  });
});

//************************************************//
//****  042                                    ****//
//************************************************//

describe('la 042', () => {


  it('permisos: ver para ADMIN, SUPERVISOR, ASESOR, RECEPCIÓN y AUDITORÍA (092, solo lectura); administrar solo para ADMIN', async () => {
    const filas = await pg.query<{ codigo: string; permiso: string }>(
      `SELECT r.codigo, rp.permiso_codigo AS permiso FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id
        WHERE rp.permiso_codigo LIKE 'agenda-ia:%' ORDER BY 2, 1`,
    );
    assert.deepEqual(
      filas.rows.map(f => `${f.permiso} ${f.codigo}`),
      ['agenda-ia:administrar ADMIN', 'agenda-ia:ver ADMIN', 'agenda-ia:ver ASESOR', 'agenda-ia:ver AUDITORIA', 'agenda-ia:ver RECEPCION', 'agenda-ia:ver SUPERVISOR'],
    );
  });

  it('la base rechaza cupo 0 o 51, franja de 7 min, una reserva con estado raro y la misma clave dos veces', async () => {
    const cuentaId = await crearCuenta(pg);
    for (const [columna, valor] of [['capacidad_franja', 0], ['capacidad_franja', 51], ['franja_min', 7], ['margen_min', -1], ['horizonte_dias', 0]] as const) {
      await assert.rejects(pg.query(`INSERT INTO agenda_ia_ajustes (cuenta_id, ${columna}) VALUES ($1, $2)`, [cuentaId, valor]), /check constraint/i, columna);
    }
    const reserva = (estado: string, clave: string) =>
      pg.query(
        `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, idempotencia)
         VALUES ($1, $2, '2026-11-04T15:00:00Z', '2026-11-04T16:00:00Z', $3, '12', $4)`,
        [randomUUID(), cuentaId, estado, clave],
      );
    await assert.rejects(reserva('perdida', 'clave-rara-1'), /check constraint/i);
    await reserva('apartada', 'clave-dos-veces');
    await assert.rejects(reserva('apartada', 'clave-dos-veces'), /duplicate key|unique/i);
  });

  it('borrar la cuenta se lleva su agenda (CASCADE); borrar a quien cambió una regla la deja sin autor (SET NULL)', async () => {
    const e = await escenario();
    await e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES, tipo: 'cierre', motivo: '[EJEMPLO] cierre' });
    await e.casos.apartar(peticion(b(MIERCOLES, '10:00'), 'borrar-cuenta-1'));
    const otroId = await crearUsuario(pg, e.cuentaId, '[EJEMPLO] Persona que se va', ['ADMIN']);
    await e.casos.cambiarAjustes(contextoDe(e.cuentaId, otroId, 'user', '[EJEMPLO] Persona que se va'), { margenMin: 90 });
    await pg.query(`DELETE FROM usuarios WHERE id = $1`, [otroId]);
    const autor = await pg.query<{ actualizado_por: string | null }>(`SELECT actualizado_por FROM agenda_ia_ajustes WHERE cuenta_id = $1`, [e.cuentaId]);
    assert.equal(autor.rows[0]?.actualizado_por, null);

    const ownerId = await crearUsuario(pg, e.cuentaId, '[EJEMPLO] Dueña');
    const db = baseConTransaccion(pg);
    await new CasosCuentas(db as never, new Auditor(db as never)).eliminar(contextoDe(e.cuentaId, ownerId, 'owner'), e.cuentaId);
    for (const tabla of ['agenda_ia_ajustes', 'agenda_ia_horario', 'agenda_ia_bloqueos', 'agenda_ia_reservas']) {
      const n = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla} WHERE cuenta_id = $1`, [e.cuentaId]);
      assert.equal(n.rows[0]?.n, 0, tabla);
    }
  });
});

//************************************************//
//****  Casos de uso contra PGlite             ****//
//************************************************//

/**
 * Una cuenta nueva con su administradora, horario de lunes a sábado de 08:00
 * a 17:00 y la agenda encendida (salvo `activo: false`). El agente usa la
 * cuenta activa más antigua: las de los escenarios anteriores se archivan.
 */
async function escenario(opciones: { activo?: boolean; db?: ReturnType<typeof baseConTransaccion> } = {}) {
  await pg.query(`UPDATE cuentas SET estado = 'archivada' WHERE estado = 'activa'`);
  const cuentaId = await crearCuenta(pg);
  // El servicio de las peticiones: uno activo del catálogo de la cuenta (regla).
  await crearServicio(pg, cuentaId, 'Plan');
  const adminId = await crearUsuario(pg, cuentaId, '[EJEMPLO] Administradora agenda', ['ADMIN']);
  const admin = contextoDe(cuentaId, adminId, 'user', '[EJEMPLO] Administradora agenda');
  const reloj = { ahora: new Date(AHORA) };
  const db = baseConTransaccion(pg);
  const casos = new CasosAgendaIa(db as never, new Auditor(db as never), () => reloj.ahora);
  for (const dia of [1, 2, 3, 4, 5, 6]) await casos.cambiarHorario(admin, String(dia), { activo: true, inicio: '08:00', fin: '17:00' });
  if (opciones.activo !== false) await casos.cambiarAjustes(admin, { activo: true });
  const conDb = (otra: unknown) => new CasosAgendaIa(otra as never, new Auditor(comoBaseDatos(pg) as never), () => reloj.ahora);
  return { cuentaId, adminId, admin, casos, reloj, conDb };
}

let secuencia = 0;
function peticion(inicio: string, clave?: string, extra: Record<string, unknown> = {}) {
  secuencia += 1;
  return { inicio, conversacionId: String(1000 + secuencia), idempotencia: clave ?? `prueba-${secuencia}-${randomUUID().slice(0, 8)}`, servicio: 'Plan', ...extra };
}

async function reservasEn(cuentaId: string, inicio: string, estados = ['apartada', 'confirmada']): Promise<number> {
  const n = await pg.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM agenda_ia_reservas WHERE cuenta_id = $1 AND inicio = $2 AND estado = ANY($3::text[])`,
    [cuentaId, new Date(inicio).toISOString(), estados],
  );
  return n.rows[0]?.n ?? 0;
}

const iniciosDe = (franjas: { inicio: string }[]) => franjas.map(f => f.inicio);

describe('agente: franjas, validar, apartar y liberar', () => {
  it('apagada por defecto: las tres responden agenda_apagada y no se escribe nada', async () => {
    const e = await escenario({ activo: false });
    const franjas = await e.casos.franjas({});
    assert.deepEqual(franjas, { activa: false, zona: 'America/Bogota', motivo: 'agenda_apagada', franjas: [] });
    assert.deepEqual(erroresRespuestaFranjasAgendaIa(franjas), []);
    const validar = await e.casos.validar({ inicio: b(MIERCOLES, '10:00') });
    assert.deepEqual(validar, { valida: false, motivo: 'agenda_apagada', alternativas: [], escalarAPersona: false });
    const apartar = await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    assert.deepEqual(apartar, { ok: false, motivo: 'agenda_apagada', alternativas: [], escalarAPersona: false, reservaId: null });
    assert.equal(await reservasEn(e.cuentaId, b(MIERCOLES, '10:00'), ['apartada', 'confirmada', 'escalada', 'rechazada', 'liberada']), 0);
  });

  it('franjas: solo las válidas y con cupo, en ISO -05:00; cuentan reservas y citas vivas, no las canceladas ni las de demostración', async () => {
    const e = await escenario();
    await e.casos.crearBloqueo(e.admin, { fecha: '2026-11-05', tipo: 'festivo' });
    await e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES, desde: '12:00', hasta: '13:00' });
    const profesional = await crearProfesional(pg, e.cuentaId, '[EJEMPLO] Profesional');
    const cliente = await crearCliente(pg, e.cuentaId);
    for (let i = 0; i < 3; i++) await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    await crearCitaDirecta(pg, { cuentaId: e.cuentaId, clienteId: cliente, profesionalId: profesional, inicio: b(MIERCOLES, '10:00'), estado: 'confirmada_local' });
    await crearCitaDirecta(pg, { cuentaId: e.cuentaId, clienteId: cliente, profesionalId: profesional, inicio: b(MIERCOLES, '11:00'), estado: 'cancelada' });
    const demo = await crearCitaDirecta(pg, { cuentaId: e.cuentaId, clienteId: cliente, profesionalId: profesional, inicio: b(MIERCOLES, '11:00') });
    await pg.query(`UPDATE citas SET es_demo = true WHERE id = $1`, [demo]);

    const r = await e.casos.franjas({ desde: MARTES, dias: '3' });
    assert.deepEqual(erroresRespuestaFranjasAgendaIa(r), []);
    assert.equal(r.activa, true);
    const inicios = iniciosDe(r.franjas);
    assert.equal(inicios[0], b(MARTES, '09:00'), 'la primera es la de las 09:00 (margen de 2 h)');
    assert.ok(!inicios.includes(b(MARTES, '08:00')));
    assert.ok(!inicios.includes(b(MIERCOLES, '10:00')), '3 reservas + 1 cita = llena');
    assert.ok(!inicios.includes(b(MIERCOLES, '12:00')), 'bloqueada');
    assert.ok(!inicios.some(i => i.startsWith('2026-11-05')), 'festivo');
    assert.equal(r.franjas.find(f => f.inicio === b(MIERCOLES, '11:00'))?.cupoLibre, 4, 'la cancelada y la de demostración no ocupan');
    assert.equal(r.franjas.find(f => f.inicio === b(MIERCOLES, '09:00'))?.fin, b(MIERCOLES, '10:00'));
    assert.deepEqual([...inicios].sort(), inicios, 'en orden cronológico');
  });

  it('franjas: desde en el pasado arranca hoy, nunca más allá del horizonte, y valida la consulta', async () => {
    const e = await escenario();
    // el horizonte por defecto es 60 días; esta prueba mide el límite con 14.
    await e.casos.cambiarAjustes(e.admin, { horizonteDias: 14 });
    const pasado = await e.casos.franjas({ desde: '2026-10-01', dias: '1' });
    assert.ok(pasado.franjas.every(f => f.inicio.startsWith(MARTES)));
    // Del 14 al 16: sábado con horario, domingo sin horario y lunes 16 festivo (FESTIVOS_NACIONALES); el 17 ya está fuera.
    const lejos = await e.casos.franjas({ desde: '2026-11-14', dias: '31' });
    assert.ok(lejos.franjas.length > 0 && lejos.franjas.every(f => f.inicio.startsWith('2026-11-14')), 'solo lo que cabe en el horizonte');
    assert.deepEqual((await e.casos.franjas({ desde: '2026-11-17' })).franjas, []);
    for (const consulta of [{ desde: '2026-02-30' }, { dias: '0' }, { dias: '32' }, { dias: 'siete' }, { servicio: 'x'.repeat(121) }]) {
      await assert.rejects(e.casos.franjas(consulta), ErrorValidacion, JSON.stringify(consulta));
    }
  });

  it('validar: cada motivo con hasta 3 alternativas; menos_de_margen pide escalar; sin zona es 422', async () => {
    const e = await escenario();
    // con 14 días de horizonte queda fuera (con los 60 por defecto sería festivo).
    await e.casos.cambiarAjustes(e.admin, { horizonteDias: 14 });
    await e.casos.crearBloqueo(e.admin, { fecha: '2026-12-25', tipo: 'festivo' });
    const casos: [string, string | null][] = [
      [b(MIERCOLES, '10:00'), null],
      [b(MARTES, '08:30'), 'menos_de_margen'],
      [b(MIERCOLES, '07:00'), 'fuera_de_horario'],
      [b(DOMINGO, '10:00'), 'dia_off'],
      [b('2026-12-25', '07:00'), 'fuera_de_horizonte'],
      [b(MARTES, '06:00'), 'pasado'],
    ];
    for (const [inicio, esperado] of casos) {
      const r = await e.casos.validar({ inicio });
      assert.deepEqual(erroresRespuestaValidarAgendaIa(r), [], inicio);
      assert.equal(r.motivo, esperado, inicio);
      assert.equal(r.valida, esperado === null);
      assert.equal(r.escalarAPersona, esperado === 'menos_de_margen');
      assert.equal(r.alternativas.length, esperado === null ? 0 : 3, inicio);
    }
    await assert.rejects(e.casos.validar({ inicio: '2026-11-04T10:00:00' }), ErrorValidacion);
    await assert.rejects(e.casos.validar({ inicio: 'mañana a las 10' }), ErrorValidacion);
  });

  it('apartar: aparta la franja, es idempotente y la misma clave con otra hora es 409', async () => {
    const e = await escenario();
    const p = peticion(b(MIERCOLES, '10:00'), 'cw-412-msg-9981');
    const primera = await e.casos.apartar(p);
    assert.deepEqual(erroresRespuestaApartarAgendaIa(primera), []);
    assert.equal(primera.ok, true);
    if (!primera.ok) return;
    assert.equal(primera.inicio, b(MIERCOLES, '10:00'));
    assert.equal(primera.fin, b(MIERCOLES, '11:00'));
    const segunda = await e.casos.apartar(p);
    assert.deepEqual(segunda, primera, 'la misma respuesta');
    assert.equal(await reservasEn(e.cuentaId, b(MIERCOLES, '10:00')), 1, 'no aparta dos veces');
    const auditadas = (await auditoriaDe(pg, 'agenda_ia_reserva_apartada')).filter(a => a.recurso_id === primera.reservaId);
    assert.equal(auditadas.length, 1);
    assert.equal(auditadas[0]?.actor_id, null);
    assert.equal(auditadas[0]?.despues.origen, 'agente');
    await assert.rejects(e.casos.apartar({ ...p, inicio: b(MIERCOLES, '11:00') }), ErrorConflicto);
    await assert.rejects(e.casos.apartar({ ...p, conversacionId: '999999' }), ErrorConflicto);
  });

  it('apartar: el quinto en una franja de 4 no entra y recibe otras franjas (prueba 6)', async () => {
    const e = await escenario();
    for (let i = 0; i < 4; i++) assert.equal((await e.casos.apartar(peticion(b(MIERCOLES, '10:00')))).ok, true);
    const quinto = await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    assert.deepEqual(erroresRespuestaApartarAgendaIa(quinto), []);
    assert.equal(quinto.ok, false);
    if (quinto.ok) return;
    assert.equal(quinto.motivo, 'lleno');
    assert.equal(quinto.reservaId, null);
    assert.deepEqual(iniciosDe(quinto.alternativas), [b(MIERCOLES, '11:00'), b(MIERCOLES, '12:00'), b(MIERCOLES, '13:00')]);
    assert.equal(await reservasEn(e.cuentaId, b(MIERCOLES, '10:00')), 4);
  });

  it('apartar a menos de 2 h no autoagenda: deja una reserva escalada que no ocupa cupo (prueba 4)', async () => {
    const e = await escenario();
    const r = await e.casos.apartar(peticion(b(MARTES, '08:30')));
    assert.deepEqual(erroresRespuestaApartarAgendaIa(r), []);
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.motivo, 'menos_de_margen');
    assert.equal(r.escalarAPersona, true);
    assert.ok(r.reservaId);
    const fila = await pg.query<{ estado: string; escalada: boolean; inicio: Date }>(`SELECT estado, escalada, inicio FROM agenda_ia_reservas WHERE id = $1`, [r.reservaId]);
    assert.equal(fila.rows[0]?.estado, 'escalada');
    assert.equal(fila.rows[0]?.escalada, true);
    assert.equal(new Date(fila.rows[0]!.inicio).toISOString(), new Date(b(MARTES, '08:30')).toISOString(), 'con la hora que pidió');
    assert.equal((await auditoriaDe(pg, 'agenda_ia_reserva_escalada')).filter(a => a.recurso_id === r.reservaId).length, 1);
    // No ocupa: la franja de las 08:00 sigue con 4 cupos en el calendario.
    const cal = await e.casos.calendario(e.admin, MARTES, '1');
    assert.equal(cal.dias[0]?.franjas[0]?.ocupacion, 0);
  });

  it('apartar: sin datos del cliente en la respuesta; un lead de otra cuenta o una clave corta es 422', async () => {
    const e = await escenario();
    const lead = await crearLead(pg, e.cuentaId);
    const r = await e.casos.apartar(peticion(b(MIERCOLES, '10:00'), undefined, { leadId: lead }));
    assert.equal(r.ok, true);
    const texto = JSON.stringify(r);
    for (const prohibido of ['Lead Prueba', '+57300', lead, 'Plan']) assert.ok(!texto.includes(prohibido), prohibido);
    const ajena = await crearLead(pg, await crearCuenta(pg));
    await assert.rejects(e.casos.apartar(peticion(b(MIERCOLES, '11:00'), undefined, { leadId: ajena })), ErrorValidacion);
    await assert.rejects(e.casos.apartar(peticion(b(MIERCOLES, '11:00'), 'corta')), ErrorValidacion);
    await assert.rejects(e.casos.apartar(peticion(b(MIERCOLES, '11:00'), undefined, { conversacionId: 'abc' })), ErrorValidacion);
    await assert.rejects(e.casos.apartar(peticion(b(MIERCOLES, '11:00'), undefined, { servicio: 'a\nb' })), ErrorValidacion);
  });

  it('servicio obligatorio: sin él, inventado, inactivo, de demostración o «Asesoría» sola es 422 con servicioInteres; uno del catálogo aparta con su nombre', async () => {
    const e = await escenario();
    await crearServicio(pg, e.cuentaId, 'Tratamientos corporales');
    await crearServicio(pg, e.cuentaId, 'Asesoría'); // como la semilla base (VAL): no cuenta como servicio de interés
    await crearServicio(pg, e.cuentaId, 'Hidrolipoclasia inventada', { activo: false });
    await crearServicio(pg, e.cuentaId, 'Servicio H de demostración', { demo: true });
    const rechazo = (patron: RegExp) => (error: unknown) => {
      assert.ok(error instanceof ErrorValidacion);
      assert.equal(error.detalles[0]?.campo, 'servicioInteres');
      assert.match(error.detalles[0]!.mensaje, patron);
      return true;
    };
    const sinServicio = { ...peticion(b(MIERCOLES, '11:00')), servicio: undefined };
    await assert.rejects(e.casos.apartar(sinServicio), rechazo(/Falta el servicio de interés/));
    await assert.rejects(e.casos.apartar(peticion(b(MIERCOLES, '11:00'), undefined, { servicio: '   ' })), rechazo(/Falta el servicio/));
    await assert.rejects(e.casos.apartar(peticion(b(MIERCOLES, '11:00'), undefined, { servicio: 'Servicio mágico inventado' })), rechazo(/No es un servicio activo del catálogo/));
    await assert.rejects(e.casos.apartar(peticion(b(MIERCOLES, '11:00'), undefined, { servicio: 'Hidrolipoclasia inventada' })), rechazo(/No es un servicio activo/));
    await assert.rejects(e.casos.apartar(peticion(b(MIERCOLES, '11:00'), undefined, { servicio: 'Servicio H de demostración' })), rechazo(/No es un servicio activo/));
    for (const generica of ['Asesoría', 'asesoria', ' ASESORÍA ']) {
      await assert.rejects(e.casos.apartar(peticion(b(MIERCOLES, '11:00'), undefined, { servicio: generica })), rechazo(/«Asesoría» sola no es un servicio/), generica);
    }
    assert.equal(await reservasEn(e.cuentaId, b(MIERCOLES, '11:00')), 0, 'ningún rechazo apartó');
    // Del catálogo, sin tildes ni mayúsculas (y también como `servicioInteres`): aparta y guarda el nombre del catálogo.
    const r = await e.casos.apartar({ ...sinServicio, servicioInteres: 'tratamientos CORPORALES' } as never);
    assert.equal(r.ok, true, JSON.stringify(r));
    const fila = await pg.query<{ servicio: string }>(`SELECT servicio FROM agenda_ia_reservas WHERE id = $1`, [(r as { reservaId: string }).reservaId]);
    assert.equal(fila.rows[0]?.servicio, 'Tratamientos corporales');
    assert.equal((await e.casos.apartar(peticion(b(MIERCOLES, '12:00')))).ok, true, 'el de la petición de siempre, `servicio`');
  });

  it('dos clientes a la vez por el último cupo: una aparta y la otra recibe otras franjas (prueba 13)', async () => {
    const e = await escenario();
    for (let i = 0; i < 3; i++) await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    const [a, c] = await Promise.all([e.casos.apartar(peticion(b(MIERCOLES, '10:00'))), e.casos.apartar(peticion(b(MIERCOLES, '10:00')))]);
    assert.deepEqual([a.ok, c.ok].sort(), [false, true]);
    const perdedora = a.ok ? c : a;
    assert.ok(!perdedora.ok && perdedora.motivo === 'lleno' && perdedora.alternativas.length === 3);
    assert.equal(await reservasEn(e.cuentaId, b(MIERCOLES, '10:00')), 4);
  });

  it('el candado es el que evita el sobrecupo: con dos transacciones que se intercalan de verdad, una y una', async () => {
    const e = await escenario();
    for (let i = 0; i < 3; i++) await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    const intercalada = baseIntercalada(pg);
    const casos = e.conDb(intercalada);
    const [a, c] = await Promise.all([casos.apartar(peticion(b(MIERCOLES, '10:00'))), casos.apartar(peticion(b(MIERCOLES, '10:00')))]);
    assert.ok(intercalada.intercaladas() > 0, 'las dos transacciones corrieron a la vez');
    assert.deepEqual([a.ok, c.ok].sort(), [false, true]);
    assert.equal(await reservasEn(e.cuentaId, b(MIERCOLES, '10:00')), 4, 'sin quinta');
    // La misma clave dos veces a la vez: una sola reserva y la misma respuesta.
    const p = peticion(b(MIERCOLES, '11:00'), 'misma-clave-a-la-vez');
    const [x, y] = await Promise.all([casos.apartar(p), casos.apartar(p)]);
    assert.deepEqual(x, y);
    assert.equal(await reservasEn(e.cuentaId, b(MIERCOLES, '11:00')), 1);
  });

  it('liberar desde el agente suelta el cupo; una confirmada no la suelta; un id ajeno es 404', async () => {
    const e = await escenario();
    for (let i = 0; i < 4; i++) await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    const ultima = await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    assert.equal(ultima.ok, false);
    const ids = (await pg.query<{ id: string }>(`SELECT id FROM agenda_ia_reservas WHERE cuenta_id = $1 AND estado = 'apartada' ORDER BY creado_en`, [e.cuentaId])).rows.map(f => f.id);
    assert.deepEqual(await e.casos.liberarDesdeAgente({ reservaId: ids[0] }), { ok: true, estado: 'liberada' });
    assert.deepEqual(await e.casos.liberarDesdeAgente({ reservaId: ids[0] }), { ok: true, estado: 'liberada' }, 'repetirlo no cambia nada');
    assert.equal((await e.casos.validar({ inicio: b(MIERCOLES, '10:00') })).valida, true, 'el cupo vuelve');
    await e.casos.decidir(e.admin, ids[1]!, 'confirmar', {});
    assert.deepEqual(await e.casos.liberarDesdeAgente({ reservaId: ids[1] }), { ok: false, estado: 'confirmada' });
    await assert.rejects(e.casos.liberarDesdeAgente({ reservaId: randomUUID() }), ErrorNoEncontrado);
    await assert.rejects(e.casos.liberarDesdeAgente({ reservaId: 'x' }), ErrorValidacion);
  });
});

describe('panel: reglas, bloqueos con un clic, reservas e historial', () => {
  it('bloquear una franja con un clic la saca de las franjas al instante y desbloquearla la devuelve (prueba 7)', async () => {
    const e = await escenario();
    const antes = iniciosDe((await e.casos.franjas({ desde: MIERCOLES, dias: '1' })).franjas);
    assert.ok(antes.includes(b(MIERCOLES, '10:00')));
    const creado = await e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES, desde: '10:00', hasta: '11:00' });
    assert.equal(creado.tipo, 'bloqueo');
    const durante = iniciosDe((await e.casos.franjas({ desde: MIERCOLES, dias: '1' })).franjas);
    assert.deepEqual(durante, antes.filter(i => i !== b(MIERCOLES, '10:00')));
    assert.equal((await e.casos.validar({ inicio: b(MIERCOLES, '10:00') })).motivo, 'bloqueado');
    const cal = await e.casos.calendario(e.admin, MIERCOLES, '1');
    assert.equal(cal.dias[0]?.franjas.find(f => f.desde === '10:00')?.bloqueo?.id, creado.id, 'el calendario trae el id para desbloquear');
    await assert.rejects(e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES, desde: '10:00', hasta: '11:00' }), ErrorConflicto);
    await e.casos.eliminarBloqueo(e.admin, creado.id);
    assert.deepEqual(iniciosDe((await e.casos.franjas({ desde: MIERCOLES, dias: '1' })).franjas), antes);
    await assert.rejects(e.casos.eliminarBloqueo(e.admin, creado.id), ErrorNoEncontrado);
  });

  it('bloquear el día entero con un clic: el día desaparece; queda en la auditoría con quién y cuándo', async () => {
    const e = await escenario();
    const dia = await e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES });
    assert.ok(!(await e.casos.franjas({ desde: MARTES, dias: '2' })).franjas.some(f => f.inicio.startsWith(MIERCOLES)));
    const cal = await e.casos.calendario(e.admin, MIERCOLES, '1');
    assert.equal(cal.dias[0]?.motivoDia, 'bloqueado');
    assert.equal(cal.dias[0]?.bloqueoDia?.id, dia.id);
    await e.casos.eliminarBloqueo(e.admin, dia.id);
    assert.ok((await e.casos.franjas({ desde: MARTES, dias: '2' })).franjas.some(f => f.inicio.startsWith(MIERCOLES)));
    const creados = (await auditoriaDe(pg, 'agenda_ia_bloqueo_creado')).filter(a => a.recurso_id === dia.id);
    const borrados = (await auditoriaDe(pg, 'agenda_ia_bloqueo_eliminado')).filter(a => a.recurso_id === dia.id);
    assert.equal(creados[0]?.actor_id, e.adminId);
    assert.equal(borrados[0]?.antes.fecha, MIERCOLES);
  });

  it('bloqueos: valida fecha, horas, tipo y motivo; lista de hoy en adelante', async () => {
    const e = await escenario();
    for (const malo of [
      { fecha: '2026-02-30' },
      { fecha: MIERCOLES, desde: '10:00' },
      { fecha: MIERCOLES, desde: '11:00', hasta: '10:00' },
      { fecha: MIERCOLES, desde: '25:00', hasta: '26:00' },
      { fecha: MIERCOLES, tipo: 'paro' },
      { fecha: MIERCOLES, motivo: 'x'.repeat(201) },
    ]) {
      await assert.rejects(e.casos.crearBloqueo(e.admin, malo), ErrorValidacion, JSON.stringify(malo));
    }
    await e.casos.crearBloqueo(e.admin, { fecha: '2026-11-01', tipo: 'off' });
    await e.casos.crearBloqueo(e.admin, { fecha: '2026-12-08', tipo: 'festivo', motivo: 'Festivo' });
    const lista = await e.casos.listarBloqueos(e.admin, undefined, undefined);
    assert.deepEqual(lista.map(l => l.fecha), ['2026-12-08'], 'lo pasado no se lista por defecto');
    assert.equal(lista[0]?.creadoPor, '[EJEMPLO] Administradora agenda');
  });

  it('ajustes: el interruptor apaga la API del agente; cada cambio valida sus límites y queda con antes y después', async () => {
    const e = await escenario();
    const vista = await e.casos.leerAjustes(e.admin);
    assert.deepEqual(
      { ...vista.ajustes, actualizadoEn: null },
      // con la caducidad de las apartadas (24 h por defecto, 048).
      // 60 días de horizonte por defecto.
      // 182: 48 h para liberar citas del CRM y la IA no confirma. 192: sin la regla del abono (apagada, 2 días, monto 0).
      {
        activo: true, capacidadFranja: 4, franjaMin: 60, margenMin: 120, horizonteDias: 60, caducidadHoras: 24, profesionalSinHorarioDisponible: true,
        horasLiberarCitas: 48, iaConfirma: false, abonoActivo: false, abonoDias: 2, abonoTipo: 'monto', abonoValor: 0,
        actualizadoPor: '[EJEMPLO] Administradora agenda', actualizadoEn: null,
      },
    );
    assert.equal(vista.horario.length, 7);
    assert.equal(vista.horario[0]?.activo, false, 'domingo sin horario');
    assert.deepEqual(vista.festivosNacionales, [...FESTIVOS_NACIONALES].filter(f => f >= MARTES).sort(), 'los nacionales, de hoy en adelante');
    assert.ok(!vista.festivosNacionales.includes('2026-10-12'));
    assert.equal(vista.festivosConocidosHasta, [...FESTIVOS_NACIONALES].sort().reverse()[0]);
    for (const malo of [{ capacidadFranja: 0 }, { capacidadFranja: 51 }, { franjaMin: 7 }, { franjaMin: 62 }, { margenMin: -1 }, { horizonteDias: 91 }, { activo: 'sí' }, { otra: 1 }, {}]) {
      await assert.rejects(e.casos.cambiarAjustes(e.admin, malo), ErrorValidacion, JSON.stringify(malo));
    }
    await e.casos.cambiarAjustes(e.admin, { capacidadFranja: 2, margenMin: 60 });
    const cambio = (await auditoriaDe(pg, 'agenda_ia_ajustes_cambiados')).at(-1);
    assert.deepEqual(cambio?.antes, { capacidadFranja: 4, margenMin: 120 });
    assert.deepEqual(cambio?.despues, { capacidadFranja: 2, margenMin: 60, origen: 'panel' });
    assert.equal((await e.casos.validar({ inicio: b(MARTES, '08:00') })).valida, true, 'margen de 60 min: las 08:00 ya valen');
    await e.casos.cambiarAjustes(e.admin, { activo: false });
    assert.equal((await e.casos.franjas({})).motivo, 'agenda_apagada');
  });

  it('horario por día: valida y queda en la auditoría', async () => {
    const e = await escenario();
    for (const [dia, cuerpo] of [
      ['7', { activo: true, inicio: '08:00', fin: '12:00' }],
      ['1', { activo: true, inicio: '12:00', fin: '08:00' }],
      ['1', { activo: true, inicio: '8:00', fin: '12:00' }],
      ['1', { activo: 'sí', inicio: '08:00', fin: '12:00' }],
    ] as const) {
      await assert.rejects(e.casos.cambiarHorario(e.admin, dia, cuerpo), ErrorValidacion, `${dia} ${JSON.stringify(cuerpo)}`);
    }
    const domingo = await e.casos.cambiarHorario(e.admin, '0', { activo: true, inicio: '09:00', fin: '12:00' });
    assert.deepEqual({ ...domingo, actualizadoEn: null }, { diaSemana: 0, activo: true, inicio: '09:00', fin: '12:00', actualizadoPor: '[EJEMPLO] Administradora agenda', actualizadoEn: null });
    assert.equal((await e.casos.validar({ inicio: b(DOMINGO, '10:00') })).valida, true);
    const ultimo = (await auditoriaDe(pg, 'agenda_ia_horario_cambiado')).at(-1);
    assert.deepEqual(ultimo?.despues, { diaSemana: 0, activo: true, inicio: '09:00', fin: '12:00', origen: 'panel' });
  });

  it('reservas: la asesora confirma, rechaza o libera; lo que no toca da 409; queda quién y cuándo', async () => {
    const e = await escenario();
    const asesoraId = await crearUsuario(pg, e.cuentaId, '[EJEMPLO] Asesora', ['ASESOR']);
    const asesora = contextoDe(e.cuentaId, asesoraId, 'user', '[EJEMPLO] Asesora');
    const r1 = await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    const r2 = await e.casos.apartar(peticion(b(MIERCOLES, '11:00')));
    const esc = await e.casos.apartar(peticion(b(MARTES, '08:30')));
    assert.ok(r1.ok && r2.ok && !esc.ok && esc.reservaId);
    if (!r1.ok || !r2.ok || esc.ok || !esc.reservaId) return;

    const confirmada = await e.casos.decidir(asesora, r1.reservaId, 'confirmar', { nota: 'Llamó y confirmó' });
    assert.equal(confirmada.estado, 'confirmada');
    assert.equal(confirmada.decididaPor, '[EJEMPLO] Asesora');
    assert.equal(confirmada.nota, 'Llamó y confirmó');
    await assert.rejects(e.casos.decidir(asesora, r1.reservaId, 'rechazar', {}), ErrorConflicto);
    assert.equal((await e.casos.decidir(asesora, r1.reservaId, 'liberar', {})).estado, 'liberada');
    await assert.rejects(e.casos.decidir(asesora, r1.reservaId, 'confirmar', {}), ErrorConflicto);
    assert.equal((await e.casos.decidir(asesora, r2.reservaId, 'rechazar', {})).estado, 'rechazada');
    assert.equal((await e.casos.decidir(asesora, esc.reservaId, 'rechazar', {})).estado, 'rechazada');
    await assert.rejects(e.casos.decidir(asesora, esc.reservaId, 'liberar', {}), ErrorConflicto);
    await assert.rejects(e.casos.decidir(asesora, randomUUID(), 'confirmar', {}), ErrorNoEncontrado);
    await assert.rejects(e.casos.decidir(asesora, r2.reservaId, 'confirmar', { nota: 'x'.repeat(301) }), ErrorValidacion);

    const lista = await e.casos.listarReservas(asesora, undefined);
    assert.ok(lista.every(r => r.conversacionId && !('telefono' in r)));
    assert.deepEqual((await e.casos.listarReservas(asesora, 'liberada')).map(r => r.id), [r1.reservaId]);
    await assert.rejects(e.casos.listarReservas(asesora, 'perdida'), ErrorValidacion);
    const confirmadas = (await auditoriaDe(pg, 'agenda_ia_reserva_confirmada')).filter(a => a.recurso_id === r1.reservaId);
    assert.equal(confirmadas[0]?.actor_id, asesoraId);
    assert.deepEqual(confirmadas[0]?.antes, { estado: 'apartada' });
  });

  it('confirmar una escalada revalida el cupo: si la franja ya está llena, 409', async () => {
    const e = await escenario();
    await e.casos.cambiarAjustes(e.admin, { margenMin: 240 });
    const esc = await e.casos.apartar(peticion(b(MARTES, '10:00')));
    assert.ok(!esc.ok && esc.motivo === 'menos_de_margen' && esc.reservaId);
    if (esc.ok || !esc.reservaId) return;
    await e.casos.cambiarAjustes(e.admin, { margenMin: 0 });
    for (let i = 0; i < 4; i++) assert.equal((await e.casos.apartar(peticion(b(MARTES, '10:00')))).ok, true);
    await assert.rejects(e.casos.decidir(e.admin, esc.reservaId, 'confirmar', {}), ErrorConflicto);
    const fila = await pg.query<{ estado: string }>(`SELECT estado FROM agenda_ia_reservas WHERE id = $1`, [esc.reservaId]);
    assert.equal(fila.rows[0]?.estado, 'escalada', 'sigue escalada');
    // Con un cupo libre sí se confirma, y entonces ocupa.
    await e.casos.cambiarAjustes(e.admin, { capacidadFranja: 5 });
    assert.equal((await e.casos.decidir(e.admin, esc.reservaId, 'confirmar', {})).estado, 'confirmada');
    assert.equal((await e.casos.validar({ inicio: b(MARTES, '10:00') })).motivo, 'lleno');
  });

  it('decidir una reserva exige agenda-ia:ver, aunque la persona tenga la agenda (profesional: 403)', async () => {
    const e = await escenario();
    const r = await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    assert.ok(r.ok);
    if (!r.ok) return;
    const profesionalId = await crearUsuario(pg, e.cuentaId, '[EJEMPLO] Profesional', ['PROFESIONAL']);
    const profesional = contextoDe(e.cuentaId, profesionalId, 'user', '[EJEMPLO] Profesional');
    // Tiene Agenda y confirmaciones, pero no Agenda de la IA: la guardia de la ruta no la deja pasar, y el caso tampoco.
    assert.equal(await puedeEfectivo(comoBaseDatos(pg) as never, profesional, 'cita:leer'), true);
    assert.equal(await puedeEfectivo(comoBaseDatos(pg) as never, profesional, 'agenda-ia:ver'), false);
    await assert.rejects(e.casos.decidir(profesional, r.reservaId, 'confirmar', {}), ErrorProhibido);
  });

  it('historial: quién cambió cada regla y cuándo; con alcance=todo también las reservas', async () => {
    const e = await escenario();
    await e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES, tipo: 'cierre', motivo: '[EJEMPLO] inventario' });
    await e.casos.apartar(peticion(b('2026-11-05', '10:00')));
    const reglas = await e.casos.historial(e.admin, undefined);
    assert.deepEqual(
      [...new Set(reglas.map(h => h.accion))].sort(),
      ['agenda_ia_ajustes_cambiados', 'agenda_ia_bloqueo_creado', 'agenda_ia_horario_cambiado'],
    );
    assert.ok(reglas.every(h => h.actor === '[EJEMPLO] Administradora agenda'));
    assert.deepEqual(reglas.map(h => h.ocurridoEn), [...reglas.map(h => h.ocurridoEn)].sort().reverse(), 'lo último arriba');
    const todo = await e.casos.historial(e.admin, 'todo');
    const apartada = todo.find(h => h.accion === 'agenda_ia_reserva_apartada');
    assert.equal(apartada?.actor, 'Agente de IA');
    await assert.rejects(e.casos.historial(e.admin, 'otro'), ErrorValidacion);
  });

  it('calendario semanal: ocupación x/4 por franja, motivo del día y de la franja, aunque la agenda esté apagada', async () => {
    const e = await escenario();
    await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    await e.casos.apartar(peticion(b(MIERCOLES, '10:00')));
    await e.casos.crearBloqueo(e.admin, { fecha: '2026-11-05', tipo: 'festivo' });
    await e.casos.cambiarAjustes(e.admin, { activo: false });
    const cal = await e.casos.calendario(e.admin, MARTES, '7');
    assert.equal(cal.activa, false);
    assert.equal(cal.dias.length, 7);
    assert.equal(cal.hoy, MARTES);
    const mie = cal.dias.find(d => d.fecha === MIERCOLES)!;
    const diez = mie.franjas.find(f => f.desde === '10:00')!;
    assert.deepEqual([diez.ocupacion, diez.capacidad, diez.motivo], [2, 4, null]);
    assert.equal(cal.dias.find(d => d.fecha === '2026-11-05')?.motivoDia, 'festivo');
    assert.equal(cal.dias.find(d => d.fecha === '2026-11-05')?.festivoNacional, false, 'festivo local marcado a mano');
    const semana16 = await e.casos.calendario(e.admin, '2026-11-16', '1');
    assert.deepEqual([semana16.dias[0]?.motivoDia, semana16.dias[0]?.festivoNacional, semana16.dias[0]?.bloqueoDia], ['festivo', true, null]);
    assert.equal(semana16.festivosConocidosHasta, [...FESTIVOS_NACIONALES].sort().reverse()[0]);
    assert.equal(cal.dias.find(d => d.fecha === DOMINGO)?.motivoDia, 'dia_off');
    assert.deepEqual(cal.dias.find(d => d.fecha === DOMINGO)?.franjas, []);
    assert.equal(cal.dias[0]?.franjas[0]?.motivo, 'menos_de_margen');
    assert.equal(cal.dias[0]?.franjas[0]?.inicio, b(MARTES, '08:00'));
    await assert.rejects(e.casos.calendario(e.admin, MARTES, '43'), ErrorValidacion);
    assert.equal((await e.casos.calendario(e.admin, '2026-11-01', '42')).dias.length, 42, 'vista mensual');
  });
});

/**
 * `BaseDatos` sobre PGlite donde dos transacciones corren intercaladas de
 * verdad: cada consulta cede el turno antes de ejecutarse, sin transacción de
 * PGlite que las serialice. `pg_advisory_xact_lock` se emula con un candado de
 * JavaScript por clave que se suelta al terminar la transacción, como en
 * PostgreSQL. Si el caso no tomara el candado, las dos contarían 3 y las dos
 * apartarían: es lo que esta prueba detecta.
 */
function baseIntercalada(pglite: PGlite) {
  const base = comoBaseDatos(pglite);
  const candados = new Map<string, Promise<void>>();
  let activas = 0;
  let maximo = 0;
  return {
    query: base.query,
    intercaladas: () => maximo - 1,
    async transaccion<T>(trabajo: (clienteBd: { query: typeof base.query }) => Promise<T>): Promise<T> {
      const soltar: (() => void)[] = [];
      activas += 1;
      maximo = Math.max(maximo, activas);
      try {
        return await trabajo({
          async query(texto: string, params: unknown[] = []) {
            if (/pg_advisory_xact_lock/.test(texto)) {
              const clave = String(params[0]);
              while (candados.has(clave)) await candados.get(clave);
              let abrir!: () => void;
              candados.set(clave, new Promise<void>(r => (abrir = r)));
              soltar.push(() => {
                candados.delete(clave);
                abrir();
              });
              return { rows: [{}], rowCount: 1 };
            }
            await new Promise(r => setImmediate(r));
            return base.query(texto, params);
          },
        });
      } finally {
        activas -= 1;
        for (const s of soltar) s();
      }
    },
  };
}
