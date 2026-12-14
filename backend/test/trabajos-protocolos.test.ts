import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosProtocolos, instanciarPorItemEjecutado } from '../src/modulos/protocolos/casos-protocolos';
import { calcularTareas, fechaBogota } from '../src/modulos/protocolos/motor-protocolos';
import { PROTOCOLOS_SEMILLA } from '../src/modulos/protocolos/protocolos-semilla';
import { sembrarProtocolos } from '../src/modulos/protocolos/sembrar-protocolos';
import {
  CRON_SEGUIMIENTO_PROTOCOLOS,
  DIAS_RECUPERACION,
  decidirSeguimiento,
  INTERRUPTOR_P4_AUTOMATICO,
  MOTIVO_LLAMADA,
  registrarTrabajosProtocolos,
  TRABAJO_SEGUIMIENTO_PROTOCOLOS,
  TrabajosProtocolos,
  type InstanciaSeguimiento,
} from '../src/modulos/protocolos/trabajos-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearProfesional, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * E-P4 (K-26, sin Meta): la vuelta horaria vence los
 * seguimientos cuyo día cerró, crea la tarea telefónica al cierre del día 3
 * sin respuesta y recupera los protocolos que no se abrieron al marcar.
 * Fechas simuladas en America/Bogota; PostgreSQL real (PGlite). Los nombres
 * son [EJEMPLO].
 *
 * Caso base: servicio el viernes. Día 1 = sábado 14, día 2 =
 * domingo 15, día 3 = lunes 16, que es festivo (CLAUDE.md ): el seguimiento
 * no se corre y la llamada sale al empezar el martes 17.
 */

const ENCENDIDO = { [INTERRUPTOR_P4_AUTOMATICO]: 'encendido' } as NodeJS.ProcessEnv;
const VIERNES = new Date('2026-11-13T15:00:00-05:00');
const bogota = (fechaHora: string) => new Date(`${fechaHora}:00-05:00`);
const SEGUIMIENTOS = PROTOCOLOS_SEMILLA.find(p => p.codigo === 'mantenimiento')!.hitos.filter(h => h.tipo === 'seguimiento');

/** Instancia en memoria con los seguimientos de la semilla, calculados por el motor real. */
function instancia(ejecutadoEn: Date, estados: Partial<Record<number, { estado?: string; escalada?: boolean }>> = {}): InstanciaSeguimiento {
  const calculadas = calcularTareas(
    ejecutadoEn,
    SEGUIMIENTOS.map(h => ({ ...h, hitoId: `dia${h.diasDesdeServicio}` })),
  );
  return {
    instanciaId: 'i1',
    cuentaId: 'c1',
    ejecutadoEn,
    tareas: calculadas.map(t => ({
      id: t.hitoId,
      orden: t.orden,
      objetivoEn: t.objetivoEn,
      ventanaHasta: t.ventanaHasta,
      estado: estados[t.orden]?.estado ?? 'pendiente',
      escalada: estados[t.orden]?.escalada ?? false,
    })),
  };
}

describe('K-26 · decisión de la vuelta con fechas simuladas (puro)', () => {
  it('el día 1, 2 y 3 vencen al cerrar su día del negocio, no a la hora del contacto', () => {
    assert.deepEqual(decidirSeguimiento([instancia(VIERNES)], bogota('2026-11-14T23:59')), { vencer: [], llamar: [] });
    assert.deepEqual(decidirSeguimiento([instancia(VIERNES)], bogota('2026-11-15T00:05')).vencer, ['dia1']);
    assert.deepEqual(decidirSeguimiento([instancia(VIERNES, { 1: { estado: 'vencida' } })], bogota('2026-11-16T00:05')).vencer, ['dia2']);
  });

  it('el día 3 cae en festivo y se cuenta igual: la llamada sale al cierre del lunes festivo, no después', () => {
    const casi = decidirSeguimiento([instancia(VIERNES, { 1: { estado: 'vencida' }, 2: { estado: 'vencida' } })], bogota('2026-11-16T23:59'));
    assert.deepEqual(casi, { vencer: [], llamar: [] });
    const martes = decidirSeguimiento([instancia(VIERNES, { 1: { estado: 'vencida' }, 2: { estado: 'vencida' } })], bogota('2026-11-17T00:05'));
    assert.deepEqual(martes.llamar, [{ tareaId: 'dia3', instanciaId: 'i1', cuentaId: 'c1' }]);
    assert.deepEqual(martes.vencer, [], 'la tarea de la llamada no se vence');
    // Si la vuelta no corrió en tres días, vence el 1 y el 2 y llama con el 3 a la vez.
    const tarde = decidirSeguimiento([instancia(VIERNES)], bogota('2026-11-17T09:00'));
    assert.deepEqual(tarde.vencer, ['dia1', 'dia2']);
    assert.deepEqual(tarde.llamar.map(l => l.tareaId), ['dia3']);
  });

  it('con una respuesta registrada o un seguimiento escalado no hay llamada', () => {
    const respondio = decidirSeguimiento([instancia(VIERNES, { 2: { estado: 'cumplida' } })], bogota('2026-11-17T00:05'));
    assert.deepEqual(respondio, { vencer: ['dia1', 'dia3'], llamar: [] });
    const respondida = decidirSeguimiento([instancia(VIERNES, { 1: { estado: 'respondida' } })], bogota('2026-11-17T00:05'));
    assert.equal(respondida.llamar.length, 0);
    const escalada = decidirSeguimiento([instancia(VIERNES, { 1: { escalada: true } })], bogota('2026-11-17T00:05'));
    assert.deepEqual(escalada, { vencer: ['dia2', 'dia3'], llamar: [] }, 'lo escalado lo tiene una persona: ni se vence ni se llama encima');
  });

  it(`la llamada se crea hasta ${DIAS_RECUPERACION} días después del día 3; más tarde solo se vence`, () => {
    const limite = decidirSeguimiento([instancia(VIERNES)], bogota('2026-11-23T12:00'));
    assert.deepEqual(limite.llamar.map(l => l.tareaId), ['dia3'], ' + 7 días');
    const pasado = decidirSeguimiento([instancia(VIERNES)], bogota('2026-11-24T00:05'));
    assert.deepEqual(pasado, { vencer: ['dia1', 'dia2', 'dia3'], llamar: [] });
  });
});

//***************************************************//
//****  Con PostgreSQL real                       ****//
//***************************************************//

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

function trabajos(entorno: NodeJS.ProcessEnv = ENCENDIDO): TrabajosProtocolos {
  const db = baseConTransaccion(pg);
  const auditor = new Auditor(db as never);
  return new TrabajosProtocolos(db as never, auditor, entrada => instanciarPorItemEjecutado(db as never, auditor, entrada), entorno);
}

/** Cuenta con la semilla, un cliente y un ítem de mantenimiento ya marcado ejecutado en `ejecutadoEn` (sin protocolo abierto). */
async function itemEjecutado(ejecutadoEn: Date) {
  const cuentaId = await crearCuenta(pg);
  const usuarioId = await crearUsuario(pg, cuentaId, 'Auxiliar [EJEMPLO]');
  const profesionalId = await crearProfesional(pg, cuentaId);
  const clienteId = await crearCliente(pg, cuentaId);
  const servicioId = randomUUID();
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica)
     VALUES ($1, $2, $3, 'Servicio con mantenimiento', 'periodicos', 'Mantenimiento')`,
    [servicioId, cuentaId, `T-${servicioId.slice(0, 8)}`],
  );
  await sembrarProtocolos(baseConTransaccion(pg) as never, cuentaId);
  const ordenId = randomUUID();
  await pg.query(
    `INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado, emitida_en) VALUES ($1, $2, $3, $4, 'ejecutada', $5)`,
    [ordenId, cuentaId, clienteId, profesionalId, ejecutadoEn],
  );
  const itemId = randomUUID();
  await pg.query(
    `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, precio_unitario_cop, ejecutado, ejecutado_en, ejecutado_por)
     VALUES ($1, $2, $3, 'Mantenimiento', 100, true, $4, $5)`,
    [itemId, ordenId, servicioId, ejecutadoEn, usuarioId],
  );
  return { cuentaId, usuarioId, clienteId, itemId, contexto: contextoDe(cuentaId, usuarioId, 'admin') };
}

async function tareasDe(clienteId: string) {
  return (
    await pg.query<{ id: string; nombre: string; tipo: string; estado: string; escalada_en: Date | null; motivo_escalada: string | null }>(
      `SELECT t.id, t.nombre, t.tipo, t.estado, t.escalada_en, t.motivo_escalada
       FROM tareas_protocolo t JOIN instancias_protocolo i ON i.id = t.instancia_id JOIN hitos_protocolo h ON h.id = t.hito_id
       WHERE i.cliente_id = $1 ORDER BY h.orden`,
      [clienteId],
    )
  ).rows;
}

async function auditorias(cuentaId: string, accion: string) {
  return (
    await pg.query<{ actor_id: string | null; recurso_id: string | null; despues: Record<string, unknown> }>(
      `SELECT actor_id, recurso_id, despues FROM auditoria WHERE cuenta_id = $1 AND accion = $2 ORDER BY ocurrido_en`,
      [cuentaId, accion],
    )
  ).rows;
}

const estados = async (clienteId: string) => (await tareasDe(clienteId)).map(t => `${t.nombre}:${t.estado}${t.escalada_en ? '+llamar' : ''}`);

describe('K-26 · la vuelta horaria contra la base', () => {
  it('recupera el protocolo, vence día a día, llama al cierre del día 3 festivo y no repite nada al reintentar', async () => {
    const e = await itemEjecutado(VIERNES);

    // Sábado 8:00: el protocolo no se abrió al marcar (interruptor apagado o fallo): la vuelta lo abre.
    const sabado = await trabajos().vuelta(bogota('2026-11-14T08:00'));
    assert.equal(sabado.estado, 'hecha');
    assert.ok(sabado.recuperadas >= 1);
    const recuperada = await auditorias(e.cuentaId, 'protocolo_instanciado');
    assert.equal(recuperada.length, 1);
    assert.equal(recuperada[0]!.actor_id, null);
    assert.equal(recuperada[0]!.despues.origen, 'recuperacion');
    assert.deepEqual((await estados(e.clienteId)).slice(0, 3), ['Seguimiento día 1:pendiente', 'Seguimiento día 2:pendiente', 'Seguimiento día 3:pendiente']);

    await trabajos().vuelta(bogota('2026-11-15T00:05'));
    await trabajos().vuelta(bogota('2026-11-16T12:00')); // lunes festivo, día 3 en curso
    assert.deepEqual((await estados(e.clienteId)).slice(0, 3), ['Seguimiento día 1:vencida', 'Seguimiento día 2:vencida', 'Seguimiento día 3:pendiente']);

    await trabajos().vuelta(bogota('2026-11-17T00:05'));
    const despues = await tareasDe(e.clienteId);
    assert.deepEqual((await estados(e.clienteId)).slice(0, 3), ['Seguimiento día 1:vencida', 'Seguimiento día 2:vencida', 'Seguimiento día 3:pendiente+llamar']);
    assert.equal(despues[2]!.motivo_escalada, MOTIVO_LLAMADA);
    // Los controles y la reactivación no se tocan: los deducen P5 y el panel.
    assert.ok(despues.filter(t => t.tipo !== 'seguimiento').every(t => t.estado === 'pendiente' && t.escalada_en === null));

    // Reintento, redespliegue o dos workers a la vez: nada más cambia.
    const antes = JSON.stringify(await tareasDe(e.clienteId));
    const [r1, r2] = await Promise.all([trabajos().vuelta(bogota('2026-11-17T00:05')), trabajos().vuelta(bogota('2026-11-17T01:05'))]);
    assert.deepEqual([r1.llamadas, r1.vencidas, r2.llamadas, r2.vencidas], [0, 0, 0, 0]);
    assert.equal(JSON.stringify(await tareasDe(e.clienteId)), antes);
    assert.equal((await auditorias(e.cuentaId, 'seguimiento_llamada_programada')).length, 1);
    assert.equal((await auditorias(e.cuentaId, 'seguimientos_vencidos')).length, 2, 'una por vuelta que venció algo');
    assert.equal((await auditorias(e.cuentaId, 'protocolo_instanciado')).length, 1);

    // La auxiliar la ve arriba, con el motivo; lo vencido ya no le estorba en la agenda.
    const casos = new CasosProtocolos(baseConTransaccion(pg) as never, cifradorTransparente as never, new Auditor(baseConTransaccion(pg) as never));
    const agenda = await casos.agenda(e.contexto, '2027-12-31T00:00:00Z');
    const llamada = agenda.items.find(t => t.escalada);
    assert.equal(llamada?.motivoEscalada, MOTIVO_LLAMADA);
    assert.ok(!agenda.items.some(t => t.nombre === 'Seguimiento día 1' || t.nombre === 'Seguimiento día 2'));
  });

  it('si el cliente respondió algún día, al cierre del día 3 no hay llamada', async () => {
    const lunes = new Date('2027-02-01T15:00:00-05:00');
    const e = await itemEjecutado(lunes);
    await trabajos().vuelta(bogota('2027-02-01T18:00'));
    const [, dia2] = await tareasDe(e.clienteId);
    const casos = new CasosProtocolos(baseConTransaccion(pg) as never, cifradorTransparente as never, new Auditor(baseConTransaccion(pg) as never));
    await casos.completar(e.contexto, dia2!.id, {});

    await trabajos().vuelta(bogota('2027-02-05T00:05'));
    assert.deepEqual((await estados(e.clienteId)).slice(0, 3), ['Seguimiento día 1:vencida', 'Seguimiento día 2:cumplida', 'Seguimiento día 3:vencida']);
    assert.equal((await auditorias(e.cuentaId, 'seguimiento_llamada_programada')).length, 0);
  });

  it('con CRM_P4_AUTOMATICO apagado (por defecto) la vuelta no escribe nada', async () => {
    const e = await itemEjecutado(new Date('2027-04-05T15:00:00-05:00'));
    for (const entorno of [{}, { [INTERRUPTOR_P4_AUTOMATICO]: 'apagado' }, { [INTERRUPTOR_P4_AUTOMATICO]: 'devolver' }]) {
      const resumen = await trabajos(entorno as NodeJS.ProcessEnv).vuelta(bogota('2027-04-09T12:00'));
      assert.deepEqual(resumen, { estado: 'apagado', recuperadas: 0, llamadas: 0, vencidas: 0, fallidas: 0 });
    }
    assert.equal((await tareasDe(e.clienteId)).length, 0);
    assert.equal((await auditorias(e.cuentaId, 'protocolo_instanciado')).length, 0);
  });

  it('no recupera ítems marcados hace más de los días de recuperación', async () => {
    const e = await itemEjecutado(new Date('2027-06-01T15:00:00-05:00'));
    await trabajos().vuelta(bogota(`2027-06-${String(1 + DIAS_RECUPERACION + 1).padStart(2, '0')}T12:00`));
    assert.equal((await tareasDe(e.clienteId)).length, 0);
  });
});

describe('K-26 · registro desde un proveedor ya declarado', () => {
  function colasFalsas() {
    const registradas: string[] = [];
    const programadas: [string, string, string][] = [];
    return {
      registradas,
      programadas,
      registrar: (tipo: string) => void registradas.push(tipo),
      programar: async (cola: string, tipo: string, cron: string) => void programadas.push([cola, tipo, cron]),
    };
  }
  const log = () => {
    const avisos: string[] = [];
    return { avisos, log: () => undefined, warn: (m: string) => void avisos.push(m) };
  };

  it('el manejador se registra siempre; la programación horaria salvo con el freno del servidor (el negocio lo enciende en el CRM)', () => {
    const t = trabajos();
    const encendido = colasFalsas();
    registrarTrabajosProtocolos(encendido as never, t, log(), ENCENDIDO);
    assert.deepEqual(encendido.registradas, [TRABAJO_SEGUIMIENTO_PROTOCOLOS]);
    assert.deepEqual(encendido.programadas, [['scheduled', TRABAJO_SEGUIMIENTO_PROTOCOLOS, CRON_SEGUIMIENTO_PROTOCOLOS]]);

    const panel = colasFalsas();
    registrarTrabajosProtocolos(panel as never, t, log(), {});
    assert.deepEqual(panel.programadas, [['scheduled', TRABAJO_SEGUIMIENTO_PROTOCOLOS, CRON_SEGUIMIENTO_PROTOCOLOS]], 'vacía: manda el CRM, cada vuelta mira');

    const apagado = colasFalsas();
    registrarTrabajosProtocolos(apagado as never, t, log(), { [INTERRUPTOR_P4_AUTOMATICO]: 'apagado' });
    assert.deepEqual(apagado.registradas, [TRABAJO_SEGUIMIENTO_PROTOCOLOS]);
    assert.deepEqual(apagado.programadas, [], 'con el freno del servidor no se programa');

    const raro = colasFalsas();
    const avisos = log();
    registrarTrabajosProtocolos(raro as never, t, avisos, { [INTERRUPTOR_P4_AUTOMATICO]: 'si' });
    assert.deepEqual(raro.programadas, []);
    assert.match(avisos.avisos[0] ?? '', /solo admite/);
  });

  it('CasosProtocolos (ya en app.module.ts) lo registra al arrancar; app.module.ts y colas.ts no cambian', () => {
    const colas = colasFalsas();
    const db = baseConTransaccion(pg);
    new CasosProtocolos(db as never, cifradorTransparente as never, new Auditor(db as never), colas as never).onModuleInit();
    assert.deepEqual(colas.registradas, [TRABAJO_SEGUIMIENTO_PROTOCOLOS]);
    // Sin colas (como lo construyen las pruebas de antes) no hace nada.
    new CasosProtocolos(db as never, cifradorTransparente as never, new Auditor(db as never)).onModuleInit();

    const modulo = readFileSync(join(__dirname, '../src/app.module.ts'), 'utf8');
    assert.match(modulo, /^\s+CasosProtocolos,$/m);
    assert.doesNotMatch(modulo, /TrabajosProtocolos|trabajos-protocolos/);
    assert.doesNotMatch(readFileSync(join(__dirname, '../src/nucleo/colas.ts'), 'utf8'), /protocolos/);
  });

  it('el día 3 se cuenta igual que en el motor', () => {
    assert.equal(fechaBogota(new Date(VIERNES.getTime() + 3 * 86_400_000)), '2026-11-16');
  });
});
