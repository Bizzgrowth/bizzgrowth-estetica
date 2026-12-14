import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { MODULE_METADATA } from '@nestjs/common/constants';
import type { PGlite } from '@electric-sql/pglite';
import { AJUSTES_INICIALES_AGENDA_IA, LIMITES_AGENDA_IA } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import { PROVEEDORES_AGENDA_IA } from '../src/modulos/agenda-ia';
import { ACTOR_CADUCIDAD, CasosAgendaIa, ORIGEN_CADUCIDAD } from '../src/modulos/agenda-ia/casos-agenda-ia';
import {
  CRON_CADUCIDAD_AGENDA_IA,
  TRABAJO_CADUCIDAD_AGENDA_IA,
  TrabajoCaducidadAgendaIa,
} from '../src/modulos/agenda-ia/trabajo-caducidad-agenda-ia';
import { Auditor } from '../src/nucleo/auditor';
import { Colas } from '../src/nucleo/colas';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * caducidad de las reservas apartadas de la IA. Duda
 * de («las apartadas no caducan») y de («si la conversación pasa a
 * una persona, la reserva queda apartada para siempre»). Una `apartada` que
 * nadie confirma en N horas (`agenda_ia_ajustes.caducidad_horas`, 24 h
 * propuestas [PENDIENTE CLIENTE]) pasa a `liberada` con motivo `caducada`,
 * auditada, y su cupo vuelve a ofrecerse.
 *
 * PostgreSQL real (PGlite) con el migrador real y el reloj de la agenda fijo:
 * «ahora» es el martes a las 07:00 del negocio y la prueba lo mueve.
 * Sin red. Los nombres son [EJEMPLO].
 */

const AHORA = '2026-11-03T12:00:00Z';
const MIERCOLES = '2026-11-04';
const JUEVES = '2026-11-05';
const HORA = 3_600_000;
const MINUTO = 60_000;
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

/**
 * Una cuenta nueva (la única activa: el agente aparta en la cuenta activa más
 * antigua), con horario de lunes a sábado de 08:00 a 17:00 y la agenda
 * encendida salvo `activo: false`. `avanzar` mueve el reloj de la agenda.
 */
async function escenario(opciones: { activo?: boolean } = {}) {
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
  const avanzar = (ms: number) => {
    reloj.ahora = new Date(reloj.ahora.getTime() + ms);
  };
  const conDb = (otra: unknown) => new CasosAgendaIa(otra as never, new Auditor(comoBaseDatos(pg) as never), () => reloj.ahora);
  return { cuentaId, adminId, admin, casos, reloj, avanzar, conDb };
}

let secuencia = 0;
function peticion(inicio: string) {
  secuencia += 1;
  return { inicio, conversacionId: String(5000 + secuencia), idempotencia: `caducidad-${secuencia}-${randomUUID().slice(0, 8)}`, servicio: 'Plan' };
}

/** Aparta y devuelve el id (falla la prueba si no aparta). */
async function apartar(casos: CasosAgendaIa, inicio: string): Promise<string> {
  const r = await casos.apartar(peticion(inicio));
  assert.ok(r.ok, `no apartó ${inicio}: ${JSON.stringify(r)}`);
  return r.ok ? r.reservaId : '';
}

async function fila(id: string) {
  const r = await pg.query<{ estado: string; motivo_liberacion: string | null; actualizado_en: Date }>(
    `SELECT estado, motivo_liberacion, actualizado_en FROM agenda_ia_reservas WHERE id = $1`,
    [id],
  );
  return r.rows[0]!;
}

/** Las auditorías de caducidad de una reserva. */
async function caducidadesDe(id: string) {
  return (await auditoriaDe(pg, 'agenda_ia_reserva_liberada')).filter(a => a.recurso_id === id && a.despues?.motivo === 'caducada');
}

const iniciosDe = (franjas: { inicio: string }[]) => franjas.map(f => f.inicio);

//************************************************//
//****  048                                    ****//
//************************************************//

describe('la 048', () => {


  it('la base rechaza una caducidad de 0 o 169 h, un motivo raro y un motivo en una reserva que no está liberada', async () => {
    const cuentaId = await crearCuenta(pg);
    for (const valor of [0, 169]) {
      await assert.rejects(pg.query(`INSERT INTO agenda_ia_ajustes (cuenta_id, caducidad_horas) VALUES ($1, $2)`, [cuentaId, valor]), /check constraint/i, String(valor));
    }
    const reserva = (estado: string, motivo: string | null) =>
      pg.query(
        `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, idempotencia, motivo_liberacion)
         VALUES ($1, $2, '2026-11-04T15:00:00Z', '2026-11-04T16:00:00Z', $3, '12', $4, $5)`,
        [randomUUID(), cuentaId, estado, `clave-${randomUUID()}`, motivo],
      );
    await assert.rejects(reserva('liberada', 'olvido'), /check constraint/i);
    await assert.rejects(reserva('apartada', 'caducada'), /check constraint/i);
    await assert.rejects(reserva('confirmada', 'panel'), /check constraint/i);
    await reserva('liberada', 'caducada');
    await reserva('liberada', null);
  });
});

//************************************************//
//****  La vuelta de caducidad                 ****//
//************************************************//

describe('caducidad de las apartadas', () => {
  it('antes de N no caduca; a las N horas pasa a liberada con motivo «caducada», auditada y sin actor', async () => {
    const e = await escenario();
    const id = await apartar(e.casos, b(MIERCOLES, '10:00'));
    e.avanzar(24 * HORA - MINUTO);
    assert.deepEqual(await e.casos.caducarApartadas(), { revisadas: 0, liberadas: 0, fallidas: 0 }, 'un minuto antes, nada');
    assert.equal((await fila(id)).estado, 'apartada');

    e.avanzar(MINUTO);
    assert.deepEqual(await e.casos.caducarApartadas(), { revisadas: 1, liberadas: 1, fallidas: 0 });
    const despues = await fila(id);
    assert.equal(despues.estado, 'liberada');
    assert.equal(despues.motivo_liberacion, 'caducada');
    assert.equal(new Date(despues.actualizado_en).toISOString(), e.reloj.ahora.toISOString(), 'con el reloj de la agenda');
    const auditadas = await caducidadesDe(id);
    assert.equal(auditadas.length, 1);
    assert.equal(auditadas[0]?.actor_id, null, 'no la decidió una persona');
    assert.deepEqual(auditadas[0]?.antes, { estado: 'apartada' });
    assert.deepEqual(auditadas[0]?.despues, {
      estado: 'liberada',
      motivo: 'caducada',
      origen: ORIGEN_CADUCIDAD,
      caducidadHoras: 24,
      apartadaEn: new Date(AHORA).toISOString(),
      caducaEn: new Date(new Date(AHORA).getTime() + 24 * HORA).toISOString(),
      inicio: new Date(b(MIERCOLES, '10:00')).toISOString(),
      fin: new Date(b(MIERCOLES, '11:00')).toISOString(),
    });
    // Sin datos del cliente en la auditoría.
    for (const prohibido of ['Plan', 'conversacion', 'lead']) assert.ok(!JSON.stringify(auditadas[0]?.despues).includes(prohibido), prohibido);
  });

  it('una confirmada, una escalada y una rechazada no caducan nunca', async () => {
    const e = await escenario();
    const confirmada = await apartar(e.casos, b(MIERCOLES, '10:00'));
    const rechazada = await apartar(e.casos, b(MIERCOLES, '11:00'));
    const escalada = await e.casos.apartar(peticion(b('2026-11-03', '08:30')));
    assert.ok(!escalada.ok && escalada.reservaId);
    if (escalada.ok || !escalada.reservaId) return;
    await e.casos.decidir(e.admin, confirmada, 'confirmar', {});
    await e.casos.decidir(e.admin, rechazada, 'rechazar', {});
    e.avanzar(LIMITES_AGENDA_IA.caducidadHoras.max * HORA + HORA);
    assert.deepEqual(await e.casos.caducarApartadas(), { revisadas: 0, liberadas: 0, fallidas: 0 });
    assert.equal((await fila(confirmada)).estado, 'confirmada');
    assert.equal((await fila(rechazada)).estado, 'rechazada');
    assert.equal((await fila(escalada.reservaId)).estado, 'escalada');
    for (const id of [confirmada, rechazada, escalada.reservaId]) assert.equal((await caducidadesDe(id)).length, 0, id);
  });

  it('idempotente: la segunda vuelta no libera ni audita nada', async () => {
    const e = await escenario();
    const ids = [await apartar(e.casos, b(MIERCOLES, '10:00')), await apartar(e.casos, b(MIERCOLES, '11:00'))];
    e.avanzar(25 * HORA);
    assert.equal((await e.casos.caducarApartadas()).liberadas, 2);
    assert.deepEqual(await e.casos.caducarApartadas(), { revisadas: 0, liberadas: 0, fallidas: 0 });
    for (const id of ids) assert.equal((await caducidadesDe(id)).length, 1, id);
  });

  it('dos vueltas a la vez, intercaladas de verdad: cada reserva se libera y se audita una sola vez', async () => {
    const e = await escenario();
    const ids: string[] = [];
    for (const hora of ['09:00', '10:00', '11:00']) ids.push(await apartar(e.casos, b(MIERCOLES, hora)));
    ids.push(await apartar(e.casos, b(JUEVES, '10:00')));
    e.avanzar(25 * HORA);
    const intercalada = baseIntercalada(pg);
    const [a, c] = await Promise.all([e.conDb(intercalada).caducarApartadas(), e.conDb(intercalada).caducarApartadas()]);
    assert.ok(intercalada.intercaladas() > 0, 'las dos vueltas corrieron a la vez');
    assert.equal(a.revisadas + c.revisadas, 8, 'las dos leyeron las cuatro');
    assert.equal(a.liberadas + c.liberadas, 4, 'pero cada una se liberó una vez');
    assert.equal(a.fallidas + c.fallidas, 0);
    for (const id of ids) {
      assert.equal((await fila(id)).estado, 'liberada', id);
      assert.equal((await caducidadesDe(id)).length, 1, `${id}: una sola auditoría`);
    }
  });

  it('el cupo vuelve: la franja llena vuelve a ofrecerse en franjas y a validar', async () => {
    const e = await escenario();
    for (let i = 0; i < 4; i++) await apartar(e.casos, b(MIERCOLES, '10:00'));
    assert.ok(!iniciosDe((await e.casos.franjas({ desde: MIERCOLES, dias: '1' })).franjas).includes(b(MIERCOLES, '10:00')), 'llena');
    e.avanzar(24 * HORA);
    assert.equal((await e.casos.validar({ inicio: b(MIERCOLES, '10:00') })).motivo, 'lleno', 'antes de la vuelta sigue llena');
    assert.equal((await e.casos.caducarApartadas()).liberadas, 4);
    const franjas = await e.casos.franjas({ desde: MIERCOLES, dias: '1' });
    assert.equal(franjas.franjas.find(f => f.inicio === b(MIERCOLES, '10:00'))?.cupoLibre, 4, 'los cuatro cupos, otra vez');
    assert.equal((await e.casos.validar({ inicio: b(MIERCOLES, '10:00') })).valida, true);
    const cal = await e.casos.calendario(e.admin, MIERCOLES, '1');
    assert.equal(cal.dias[0]?.franjas.find(f => f.desde === '10:00')?.ocupacion, 0);
  });

  it('revalida antes de liberar: si la asesora la confirma o suben N entre la lectura y la liberación, no la libera', async () => {
    const e = await escenario();
    const id = await apartar(e.casos, b(MIERCOLES, '10:00'));
    e.avanzar(25 * HORA);
    const confirmando = e.conDb(trasLeerCandidatas(() => e.casos.decidir(e.admin, id, 'confirmar', {}).then(() => undefined)));
    assert.deepEqual(await confirmando.caducarApartadas(), { revisadas: 1, liberadas: 0, fallidas: 0 });
    assert.equal((await fila(id)).estado, 'confirmada', 'la decisión de la asesora gana');
    assert.equal((await caducidadesDe(id)).length, 0);

    const otra = await apartar(e.casos, b(MIERCOLES, '11:00'));
    e.avanzar(25 * HORA);
    const subiendo = e.conDb(trasLeerCandidatas(() => e.casos.cambiarAjustes(e.admin, { caducidadHoras: 168 }).then(() => undefined)));
    assert.deepEqual(await subiendo.caducarApartadas(), { revisadas: 1, liberadas: 0, fallidas: 0 });
    assert.equal((await fila(otra)).estado, 'apartada', 'con 168 h todavía no caduca');
  });

  it('solo reservas de la cuenta y con su N: la de 48 h espera, y una cuenta archivada no se toca', async () => {
    const vieja = await escenario();
    const deArchivada = await apartar(vieja.casos, b(MIERCOLES, '10:00'));
    const e = await escenario(); // archiva la anterior
    const propia = await apartar(e.casos, b(MIERCOLES, '10:00'));
    // Otra cuenta activa con su propia agenda a 48 h (el agente solo aparta en una, pero el CRM es multicuenta).
    const otraCuenta = await crearCuenta(pg);
    await pg.query(`INSERT INTO agenda_ia_ajustes (cuenta_id, activo, caducidad_horas) VALUES ($1, true, 48)`, [otraCuenta]);
    const deOtra = randomUUID();
    await pg.query(
      `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, idempotencia, creado_en)
       VALUES ($1, $2, $3, $4, 'apartada', '77', $5, $6)`,
      [deOtra, otraCuenta, b(MIERCOLES, '10:00'), b(MIERCOLES, '11:00'), `otra-${randomUUID()}`, AHORA],
    );
    e.avanzar(30 * HORA);
    assert.deepEqual(await e.casos.caducarApartadas(), { revisadas: 1, liberadas: 1, fallidas: 0 });
    assert.equal((await fila(propia)).estado, 'liberada');
    assert.equal((await fila(deOtra)).estado, 'apartada', 'la otra cuenta tiene 48 h');
    assert.equal((await fila(deArchivada)).estado, 'apartada', 'una cuenta archivada no se toca');
    e.avanzar(18 * HORA);
    assert.equal((await e.casos.caducarApartadas()).liberadas, 1);
    assert.equal((await fila(deOtra)).estado, 'liberada');
    assert.equal((await caducidadesDe(deOtra))[0]?.despues.caducidadHoras, 48);
    assert.equal((await fila(deArchivada)).estado, 'apartada');
  });

  it('la auditoría va en la misma transacción: si falla, la reserva sigue apartada y la vuelta la cuenta como fallida', async () => {
    const e = await escenario();
    const id = await apartar(e.casos, b(MIERCOLES, '10:00'));
    const base = baseConTransaccion(pg);
    const auditoriaRota = {
      ...base,
      transaccion<T>(trabajo: (cliente: { query: typeof base.query }) => Promise<T>): Promise<T> {
        return base.transaccion(cliente =>
          trabajo({
            query: async (texto: string, params: unknown[] = []) => {
              if (/INSERT INTO auditoria/.test(texto)) throw new Error('[EJEMPLO] la auditoría no responde');
              return cliente.query(texto, params);
            },
          } as never),
        );
      },
    };
    e.avanzar(25 * HORA);
    assert.deepEqual(await e.conDb(auditoriaRota).caducarApartadas(), { revisadas: 1, liberadas: 0, fallidas: 1 });
    assert.equal((await fila(id)).estado, 'apartada', 'sin traza no hay liberación');
    assert.equal((await caducidadesDe(id)).length, 0);
    assert.deepEqual(await e.casos.caducarApartadas(), { revisadas: 1, liberadas: 1, fallidas: 0 }, 'la siguiente vuelta la libera');
  });

  it('una vuelta libera como mucho su límite; el resto, la siguiente', async () => {
    const e = await escenario();
    for (const hora of ['09:00', '10:00', '11:00']) await apartar(e.casos, b(MIERCOLES, hora));
    e.avanzar(25 * HORA);
    assert.deepEqual(await e.casos.caducarApartadas(2), { revisadas: 2, liberadas: 2, fallidas: 0 });
    assert.deepEqual(await e.casos.caducarApartadas(2), { revisadas: 1, liberadas: 1, fallidas: 0 });
  });

  it('con la agenda apagada y sin reservas (producción hoy) no escribe nada; apagarla no congela las apartadas que ya había', async () => {
    const apagada = await escenario({ activo: false });
    const reservasAntes = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM agenda_ia_reservas WHERE cuenta_id = $1`, [apagada.cuentaId]);
    assert.equal(reservasAntes.rows[0]?.n, 0);
    const auditoriaAntes = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM auditoria`);
    apagada.avanzar(200 * HORA);
    assert.deepEqual(await apagada.casos.caducarApartadas(), { revisadas: 0, liberadas: 0, fallidas: 0 });
    assert.deepEqual((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM auditoria`)).rows[0], auditoriaAntes.rows[0], 'ni una auditoría');

    const e = await escenario();
    const id = await apartar(e.casos, b(MIERCOLES, '10:00'));
    await e.casos.cambiarAjustes(e.admin, { activo: false });
    e.avanzar(24 * HORA);
    assert.equal((await e.casos.caducarApartadas()).liberadas, 1);
    assert.equal((await fila(id)).motivo_liberacion, 'caducada');
  });
});

//************************************************//
//****  Panel: el ajuste y «caduca en …»       ****//
//************************************************//

describe('panel', () => {
  it('el ajuste: 24 h por defecto, valida de 1 a 168, queda con antes y después y cambia «caduca en»', async () => {
    const e = await escenario();
    assert.equal((await e.casos.leerAjustes(e.admin)).ajustes.caducidadHoras, 24);
    const id = await apartar(e.casos, b(MIERCOLES, '10:00'));
    const lista = async () => (await e.casos.listarReservas(e.admin, undefined)).find(r => r.id === id)!;
    assert.equal((await lista()).caducaEn, new Date(new Date(AHORA).getTime() + 24 * HORA).toISOString());
    for (const malo of [{ caducidadHoras: 0 }, { caducidadHoras: 169 }, { caducidadHoras: 1.5 }, { caducidadHoras: '24' }]) {
      await assert.rejects(e.casos.cambiarAjustes(e.admin, malo), ErrorValidacion, JSON.stringify(malo));
    }
    const vista = await e.casos.cambiarAjustes(e.admin, { caducidadHoras: 48 });
    assert.equal(vista.ajustes.caducidadHoras, 48);
    const cambio = (await auditoriaDe(pg, 'agenda_ia_ajustes_cambiados')).at(-1);
    assert.deepEqual(cambio?.antes, { caducidadHoras: 24 });
    assert.deepEqual(cambio?.despues, { caducidadHoras: 48, origen: 'panel' });
    assert.equal((await lista()).caducaEn, new Date(new Date(AHORA).getTime() + 48 * HORA).toISOString(), 'con la N de hoy');
    // Cambiar otra cosa no toca la caducidad.
    await e.casos.cambiarAjustes(e.admin, { capacidadFranja: 3 });
    assert.equal((await e.casos.leerAjustes(e.admin)).ajustes.caducidadHoras, 48);
  });

  it('la lista: «caduca en» solo en las apartadas; quién soltó cada liberada y cuándo; el historial la nombra «Caducidad automática»', async () => {
    const e = await escenario();
    const porCaducidad = await apartar(e.casos, b(MIERCOLES, '09:00'));
    e.avanzar(24 * HORA);
    await e.casos.caducarApartadas();
    const momentoCaducidad = e.reloj.ahora.toISOString();
    const apartada = await apartar(e.casos, b(JUEVES, '09:00'));
    const porAgente = await apartar(e.casos, b(JUEVES, '10:00'));
    const porPanel = await apartar(e.casos, b(JUEVES, '11:00'));
    const confirmada = await apartar(e.casos, b(JUEVES, '12:00'));
    await e.casos.liberarDesdeAgente({ reservaId: porAgente });
    await e.casos.decidir(e.admin, porPanel, 'liberar', {});
    await e.casos.decidir(e.admin, confirmada, 'confirmar', {});

    const lista = new Map((await e.casos.listarReservas(e.admin, undefined)).map(r => [r.id, r]));
    assert.equal(lista.get(apartada)?.caducaEn, new Date(e.reloj.ahora.getTime() + 24 * HORA).toISOString());
    for (const id of [porCaducidad, porAgente, porPanel, confirmada]) assert.equal(lista.get(id)?.caducaEn, null, id);
    assert.deepEqual([lista.get(porCaducidad)?.motivoLiberacion, lista.get(porCaducidad)?.liberadaEn], ['caducada', momentoCaducidad]);
    assert.equal(lista.get(porAgente)?.motivoLiberacion, 'agente');
    assert.equal(lista.get(porPanel)?.motivoLiberacion, 'panel');
    assert.ok(lista.get(porPanel)?.liberadaEn);
    assert.deepEqual([lista.get(apartada)?.motivoLiberacion, lista.get(apartada)?.liberadaEn], [null, null]);
    assert.deepEqual([lista.get(confirmada)?.motivoLiberacion, lista.get(confirmada)?.liberadaEn], [null, null]);
    assert.deepEqual((await e.casos.listarReservas(e.admin, 'liberada')).map(r => r.id).sort(), [porAgente, porCaducidad, porPanel].sort());

    const historial = await e.casos.historial(e.admin, 'todo');
    const caducada = historial.find(h => h.recursoId === porCaducidad && h.accion === 'agenda_ia_reserva_liberada');
    assert.equal(caducada?.actor, ACTOR_CADUCIDAD);
    assert.equal(historial.find(h => h.recursoId === porAgente && h.accion === 'agenda_ia_reserva_liberada')?.actor, 'Agente de IA');
  });
});

//************************************************//
//****  El trabajo programado                  ****//
//************************************************//

describe('el trabajo programado', () => {
  function colasFalsas(opciones: { programarFalla?: boolean } = {}) {
    const registrados = new Map<string, (datos: Record<string, unknown>) => Promise<unknown>>();
    const programados: { cola: string; tipo: string; cron: string }[] = [];
    return {
      registrados,
      programados,
      colas: {
        registrar: (tipo: string, manejador: (datos: Record<string, unknown>) => Promise<unknown>) => void registrados.set(tipo, manejador),
        programar: async (cola: string, tipo: string, cron: string) => {
          programados.push({ cola, tipo, cron });
          if (opciones.programarFalla) throw new Error('[EJEMPLO] Redis no responde');
        },
      },
    };
  }

  it('se registra en la cola scheduled cada 15 minutos y su manejador corre la vuelta', async () => {
    const falsas = colasFalsas();
    let vueltas = 0;
    const trabajo = new TrabajoCaducidadAgendaIa(
      { caducarApartadas: async () => ((vueltas += 1), { revisadas: 2, liberadas: 2, fallidas: 0 }) },
      falsas.colas as never,
    );
    assert.equal(trabajo.onModuleInit(), true);
    assert.deepEqual(falsas.programados, [{ cola: 'scheduled', tipo: TRABAJO_CADUCIDAD_AGENDA_IA, cron: CRON_CADUCIDAD_AGENDA_IA }]);
    assert.equal(CRON_CADUCIDAD_AGENDA_IA, '*/15 * * * *');
    assert.deepEqual(await falsas.registrados.get(TRABAJO_CADUCIDAD_AGENDA_IA)!({}), { estado: 'hecha', revisadas: 2, liberadas: 2, fallidas: 0 });
    assert.equal(vueltas, 1);
  });

  it('una vuelta a la vez en el proceso; un fallo no lanza; si no se puede programar, solo avisa', async () => {
    // Cada llamada deja su promesa pendiente aquí: se sueltan todas al final, así ninguna vuelta se queda colgada.
    const pendientes: (() => void)[] = [];
    let llamadas = 0;
    const trabajo = new TrabajoCaducidadAgendaIa(
      {
        caducarApartadas: () => {
          llamadas += 1;
          return new Promise(r => pendientes.push(() => r({ revisadas: 1, liberadas: 1, fallidas: 0 })));
        },
      },
      colasFalsas().colas as never,
    );
    const primera = trabajo.vuelta();
    const segunda = trabajo.vuelta();
    assert.equal(llamadas, 1, 'la segunda no corrió');
    for (const soltar of pendientes) soltar();
    assert.deepEqual(await segunda, { estado: 'en_curso', revisadas: 0, liberadas: 0, fallidas: 0 });
    assert.equal((await primera).estado, 'hecha');
    // Terminada la primera, la siguiente vuelta sí corre.
    const tercera = trabajo.vuelta();
    for (const soltar of pendientes) soltar();
    assert.equal((await tercera).estado, 'hecha');
    assert.equal(llamadas, 2);

    const rota = new TrabajoCaducidadAgendaIa(
      {
        caducarApartadas: async () => {
          throw new Error('[EJEMPLO] la base no responde');
        },
      },
      colasFalsas().colas as never,
    );
    assert.deepEqual(await rota.vuelta(), { estado: 'fallida', revisadas: 0, liberadas: 0, fallidas: 0 });
    assert.equal((await rota.vuelta()).estado, 'fallida', 'y la siguiente vuelve a intentarlo');

    const sinRedis = colasFalsas({ programarFalla: true });
    assert.equal(new TrabajoCaducidadAgendaIa({ caducarApartadas: async () => ({ revisadas: 0, liberadas: 0, fallidas: 0 }) }, sinRedis.colas as never).onModuleInit(), true);
    await new Promise(r => setImmediate(r));
    assert.equal(sinRedis.programados.length, 1);
  });

  it('sin colas (un módulo de prueba) no se programa; AppModule lo provee con Colas y CasosAgendaIa', () => {
    assert.equal(new TrabajoCaducidadAgendaIa({ caducarApartadas: async () => ({ revisadas: 0, liberadas: 0, fallidas: 0 }) }, null).onModuleInit(), false);
    assert.ok(PROVEEDORES_AGENDA_IA.includes(TrabajoCaducidadAgendaIa));
    const proveedores = ((Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[]).flat(3);
    const tokens = new Set(proveedores.map(p => (typeof p === 'function' ? p : (p as { provide?: unknown }).provide)));
    assert.ok(tokens.has(TrabajoCaducidadAgendaIa));
    const propios = Reflect.getMetadata('self:paramtypes', TrabajoCaducidadAgendaIa) as { index: number; param: unknown }[];
    assert.equal(propios.length, TrabajoCaducidadAgendaIa.length, 'todos los parámetros con @Inject');
    assert.deepEqual(new Set(propios.map(p => p.param)), new Set([CasosAgendaIa, Colas]));
    for (const { index, param } of propios) assert.ok(tokens.has(param), `parámetro ${index} sin proveedor`);
  });
});

//************************************************//
//****  Apoyo                                  ****//
//************************************************//

/**
 * Una base sobre PGlite que, justo después de leer las candidatas, hace
 * `entre()` (una persona que confirma, o que sube N) antes de que la vuelta
 * empiece a liberar: el hueco entre la lectura y la escritura.
 */
function trasLeerCandidatas(entre: () => Promise<void>) {
  const base = baseConTransaccion(pg);
  let hecho = false;
  return {
    ...base,
    async query(texto: string, params: unknown[] = []) {
      const resultado = await base.query(texto, params);
      if (!hecho && /ORDER BY r\.creado_en, r\.id/.test(texto)) {
        hecho = true;
        await entre();
      }
      return resultado;
    },
  };
}

/**
 * `BaseDatos` sobre PGlite donde dos transacciones corren intercaladas de
 * verdad (la misma idea que en agenda-ia.test.ts): cada consulta cede el turno
 * antes de ejecutarse y `pg_advisory_xact_lock` se emula con un candado de
 * JavaScript por clave que se suelta al terminar la transacción.
 */
function baseIntercalada(pglite: PGlite) {
  const base = comoBaseDatos(pglite);
  const candados = new Map<string, Promise<void>>();
  let activas = 0;
  let maximo = 0;
  return {
    query: base.query,
    intercaladas: () => maximo - 1,
    async transaccion<T>(trabajo: (cliente: { query: typeof base.query }) => Promise<T>): Promise<T> {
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
