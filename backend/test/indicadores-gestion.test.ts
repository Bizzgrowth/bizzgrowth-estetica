import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { horaEnPalabras, resumenReporteSemanal, type AgendadasVista } from '../../contratos/src/index';
import { AvisosMarketing } from '../src/modulos/conectores-servicios/avisos-marketing';
import { CasosIndicadoresGestion, ControladorIndicadoresGestion } from '../src/modulos/supervision/indicadores-gestion';
import {
  CasosReporteSemanal,
  ControladorReporteSemanal,
  diaSemanaBogota,
  tocaReporteSemanal,
} from '../src/modulos/supervision/reporte-semanal';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearLead, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Supervisión › Indicadores de gestión (191): cada fórmula comprobada con datos inventados cuyo resultado se sabe a
 * mano, y el resumen semanal por correo (ajustes, cuándo toca, sin nombres de clientes, la cola de los avisos).
 *
 * «Ahora» es a las 12:00 m. del negocio; el periodo de 90 días va al.
 */

const AHORA = Date.parse('2026-12-15T17:00:00Z');
let pg: PGlite;
let cuentaId: string;
let gestionId: string;

async function orden(cliente: string, emitida: string, estado = 'emitida', demo = false): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, estado, emitida_en, es_demo) VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, cuentaId, cliente, estado, emitida, demo],
  );
  return id;
}
async function item(ordenId: string, servicio: string, realizado: string | null, demo = false): Promise<void> {
  await pg.query(
    `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, ejecutado, ejecutado_en, es_demo) VALUES ($1, $2, $3, 'Ítem inventado', $4, $5, $6)`,
    [randomUUID(), ordenId, servicio, realizado !== null, realizado, demo],
  );
}
async function pago(cliente: string, en: string, datos: { ordenId?: string; citaId?: string; estado?: string } = {}): Promise<void> {
  const validado = (datos.estado ?? 'validado_humano') === 'validado_humano';
  await pg.query(
    `INSERT INTO pagos (id, cuenta_id, cliente_id, cita_id, orden_id, concepto, monto_cop, estado, validado_por, validado_en, creado_en)
     VALUES ($1, $2, $3, $4, $5, 'Abono inventado', 100000, $6, $7, $8, $9)`,
    [randomUUID(), cuentaId, cliente, datos.citaId ?? null, datos.ordenId ?? null, datos.estado ?? 'validado_humano', validado ? gestionId : null, validado ? en : null, en],
  );
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  gestionId = await crearUsuario(pg, cuentaId, 'Gestión', ['ADMIN']);
  const esp = await crearProfesional(pg, cuentaId);
  const plan = await crearServicio(pg, cuentaId, 'Plan');
  const avanzado = await crearServicio(pg, cuentaId, 'Servicio I');
  const acido = await crearServicio(pg, cuentaId, 'Ácido');
  const [p1, p2, p3, p4, p5] = [
    await crearCliente(pg, cuentaId, { nombres: 'Uno Inventada' }),
    await crearCliente(pg, cuentaId, { nombres: 'Dos Inventada' }),
    await crearCliente(pg, cuentaId, { nombres: 'Tres Inventada' }),
    await crearCliente(pg, cuentaId, { nombres: 'Cuatro Inventada' }),
    await crearCliente(pg, cuentaId, { nombres: 'Cinco Inventada' }),
  ];
  const cita = (clienteId: string, inicio: string, estado: string, tipo = 'asesoria') =>
    crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId: esp, tipo, estado, inicio });

  // O1 (P1): emitida, plan realizada ese día, avanzado pendiente, pago validado unido.
  const o1 = await orden(p1, '2026-12-01T15:30:00Z');
  await item(o1, plan, '2026-12-01T16:00:00Z');
  await item(o1, avanzado, null);
  await pago(p1, '2026-12-01T16:10:00Z', { ordenId: o1 });
  // O2 (P2): emitida, dos ácidos pendientes; un pago sin validar unido (no cuenta).
  const o2 = await orden(p2, '2026-11-20T16:00:00Z');
  await item(o2, acido, null);
  await item(o2, acido, null);
  await pago(p2, '2026-11-21T15:00:00Z', { ordenId: o2, estado: 'pago_pendiente_validacion' });
  // O3 (P3): emitida, plan realizada, avanzado pendiente: 81 días quieta → abandonada a 60 días.
  const o3 = await orden(p3, '2026-09-20T16:00:00Z');
  await item(o3, plan, '2026-09-25T15:00:00Z');
  await item(o3, avanzado, null);
  // O4 (P4): anulada; su plan realizada no cuenta en nada.
  const o4 = await orden(p4, '2026-12-02T15:00:00Z', 'anulada');
  await item(o4, plan, '2026-12-02T16:00:00Z');
  // O5: de demostración; no cuenta en nada.
  const o5 = await orden(p4, '2026-12-03T15:00:00Z', 'emitida', true);
  await item(o5, plan, '2026-12-03T16:00:00Z', true);
  // O6 (P5): emitida, avanzado realizado: terminada.
  const o6 = await orden(p5, '2026-12-10T15:00:00Z', 'ejecutada');
  await item(o6, avanzado, '2026-12-11T15:00:00Z');
  // O7 (P1): emitida antes del periodo; su plan realizada suma a «más frecuente», no a los ítems del periodo.
  const o7 = await orden(p1, '2026-08-01T15:00:00Z');
  await item(o7, plan, '2026-12-05T15:00:00Z');
  // O8 (P2): emitida, nada realizado, pero con pago validado unido → aceptada.
  const o8 = await orden(p2, '2026-12-12T15:00:00Z');
  await item(o8, acido, null);
  await pago(p2, '2026-12-12T15:30:00Z', { ordenId: o8 });

  // Asesorías.
  await cita(p1, '2026-12-01T14:00:00Z', 'asistio'); // V1: mismo día ✓, orden ✓, pago ✓, realizado ✓
  await cita(p2, '2026-11-20T14:00:00Z', 'asistio'); // V2: orden ✓, pago ✓ (el de O8), nada realizado
  const v3 = await cita(p3, '2026-09-20T14:00:00Z', 'asistio'); // V3: orden ✓; solo el pago de la propia asesoría
  await pago(p3, '2026-09-20T14:30:00Z', { citaId: v3 });
  await cita(p4, '2026-12-03T14:00:00Z', 'no_asistio'); // V4: no asistió
  await cita(p5, '2026-12-10T14:00:00Z', 'asistio'); // V5: mismo día por la cita de servicio
  await cita(p5, '2026-12-10T16:00:00Z', 'asistio', 'servicio');
  await pago(p5, '2026-12-10T17:00:00Z');
  await cita(p1, '2026-12-14T14:00:00Z', 'cancelada'); // cancelada: no cuenta
  await cita(p2, '2026-12-15T20:00:00Z', 'propuesta'); // más tarde hoy: todavía no pasó
  const demo = await cita(p4, '2026-12-04T14:00:00Z', 'asistio');
  await pg.query(`UPDATE citas SET es_demo = true WHERE id = $1`, [demo]);

  // Leads: 3 en la semana del 8 al, 2 en la anterior; uno de demostración no cuenta.
  for (const creado of ['2026-12-08T15:00:00Z', '2026-12-10T15:00:00Z', '2026-12-14T23:00:00Z', '2026-12-02T15:00:00Z', '2026-12-05T15:00:00Z', '2026-12-09T15:00:00Z']) {
    const l = await crearLead(pg, cuentaId);
    await pg.query(`UPDATE leads SET creado_en = $2, es_demo = $3 WHERE id = $1`, [l, creado, creado === '2026-12-09T15:00:00Z']);
  }
});
after(async () => {
  await pg?.close();
});

const indicadores = () => new CasosIndicadoresGestion(comoBaseDatos(pg) as never);

describe('191 · Indicadores de gestión', () => {
  it('cada fórmula da lo que se cuenta a mano (90 días)', async () => {
    const v = await indicadores().vista(contextoDe(cuentaId, gestionId), '90', AHORA);
    assert.deepEqual([v.desde, v.hasta, v.dias, v.diasDesercion], ['2026-09-17', '2026-12-15', 90, 60]);
    // Plan realizada: O1, O3 y O7 (la anulada y la de demostración no).
    assert.deepEqual(v.masFrecuente, { nombre: 'Plan', veces: 3 });
    // Órdenes del periodo O1, O2, O3, O6, O8: aceptadas O1, O3, O6 (algo realizado) y O8 (pago validado).
    assert.deepEqual(v.aceptacionOrdenes, { cumplen: 4, base: 5, porcentaje: 80 });
    // Empezadas O1, O3, O6; abandonada O3.
    assert.deepEqual(v.desercion, { cumplen: 1, base: 3, porcentaje: 33.3 });
    // Ítems: O1 2, O2 2, O3 2, O6 1, O8 1 = 8; realizados 3.
    assert.deepEqual(v.itemsRealizados, { cumplen: 3, base: 8, porcentaje: 37.5 });
    const porNombre = Object.fromEntries(v.servicios.map(p => [p.nombre, [p.realizadosPeriodo, p.items.cumplen, p.items.base]]));
    assert.deepEqual(porNombre, { Plan: [3, 2, 2], 'Servicio I': [1, 1, 3], Ácido: [0, 0, 3] });
    assert.deepEqual(v.servicios.map(p => p.nombre), ['Plan', 'Servicio I', 'Ácido']);
    // Asistieron V1, V2, V3, V5; algo el mismo día V1 (ítem) y V5 (cita de servicio).
    assert.deepEqual(v.primeraSesion, { cumplen: 2, base: 4, porcentaje: 50 });
    assert.deepEqual(v.recorrido.map(p => p.cantidad), [5, 4, 4, 3, 2]);
  });

  it('el plazo de deserción y el periodo cambian lo que se cuenta; un periodo raro se rechaza', async () => {
    const a90 = await indicadores().calcular(cuentaId, '2026-09-17', '2026-12-15', 90, AHORA);
    assert.deepEqual(a90.desercion, { cumplen: 0, base: 3, porcentaje: 0 });
    const v30 = await indicadores().vista(contextoDe(cuentaId, gestionId), 30, AHORA);
    assert.deepEqual([v30.desde, v30.aceptacionOrdenes.base, v30.desercion.base, v30.recorrido[0]!.cantidad], ['2026-11-16', 4, 2, 4]);
    await assert.rejects(indicadores().vista(contextoDe(cuentaId, gestionId), '45', AHORA), ErrorValidacion);
    const vacio = await indicadores().calcular(cuentaId, '2025-01-01', '2025-01-31', 60, AHORA);
    assert.deepEqual([vacio.masFrecuente, vacio.primeraSesion.porcentaje, vacio.aceptacionOrdenes.porcentaje], [null, null, null]);
  });
});

/** Totales de «Agendadas» inventados: 7 la semana que se reporta, 4 la anterior. */
const agendadasFalsas = {
  vista: async (_c: unknown, desde: string) =>
    ({
      totales: desde === '2026-12-08'
        ? { agendadas: 7, porIa: 3, porPersonas: 4, sinDato: 0, conAbono: 0, abonadoCop: 0, porQuien: [], porLinea: [] }
        : { agendadas: 4, porIa: 1, porPersonas: 3, sinDato: 0, conAbono: 0, abonadoCop: 0, porQuien: [], porLinea: [] },
      filas: [{ cliente: 'Uno Inventada' }],
    }) as unknown as AgendadasVista,
};
const semanal = () =>
  new CasosReporteSemanal(comoBaseDatos(pg) as never, new Auditor(baseConTransaccion(pg) as never), indicadores(), agendadasFalsas as never, null);

describe('191 · Resumen semanal por correo', () => {
  it('nace apagado; encenderlo pide correos; el plazo se valida; la auditoría no lleva los correos', async () => {
    const ctx = contextoDe(cuentaId, gestionId);
    const inicial = await semanal().vista(ctx);
    assert.deepEqual([inicial.diasDesercion, inicial.reporte.activo, inicial.reporte.dia, inicial.reporte.hora, inicial.reporte.destinatarios], [60, false, 1, 7, []]);
    const base = { diasDesercion: 60, reporte: { activo: true, dia: 2, hora: 12, destinatarios: ['Jefa@Ejemplo.test'] } };
    await assert.rejects(semanal().guardar(ctx, { ...base, reporte: { ...base.reporte, destinatarios: [] } }), ErrorValidacion);
    await assert.rejects(semanal().guardar(ctx, { ...base, diasDesercion: 5 }), ErrorValidacion);
    await assert.rejects(semanal().guardar(ctx, { ...base, reporte: { ...base.reporte, dia: 8 } }), ErrorValidacion);
    const dia = diaSemanaBogota(new Date(AHORA));
    const guardado = await semanal().guardar(ctx, { ...base, reporte: { ...base.reporte, dia } });
    assert.deepEqual([guardado.reporte.activo, guardado.reporte.dia, guardado.reporte.destinatarios, guardado.reporte.actualizadoPor], [true, dia, ['jefa@ejemplo.test'], 'Gestión']);
    const registro = (await auditoriaDe(pg, 'indicadores_ajustes_cambiados')).at(-1)!;
    assert.equal(JSON.stringify(registro.despues).includes('jefa@'), false);
    assert.deepEqual([registro.despues.correos, registro.despues.dominios], [1, ['ejemplo.test']]);
    assert.equal(diaSemanaBogota(new Date('2026-12-14T17:00:00Z')), 1, ' es lunes');
    assert.equal(
      resumenReporteSemanal({ activo: true, dia: 1, hora: 7, destinatarios: ['a@ejemplo.test'] }, horaEnPalabras),
      'Cada lunes a las 7:00 a. m. sale el resumen de los 7 días anteriores a 1 correo.',
    );
  });

  it('el día y la hora elegidos deja un correo en la cola, una vez; sin nombres de clientes', async () => {
    const r = { activo: true, dia: diaSemanaBogota(new Date(AHORA)), hora: 12, destinatarios: ['a@ejemplo.test'] };
    assert.equal(tocaReporteSemanal(r, new Date(AHORA)), true);
    assert.equal(tocaReporteSemanal(r, new Date(AHORA + 3_600_000)), false, 'otra hora');
    assert.equal(tocaReporteSemanal(r, new Date(AHORA + 86_400_000)), false, 'otro día');
    assert.equal(tocaReporteSemanal({ ...r, activo: false }, new Date(AHORA)), false);

    assert.deepEqual(await semanal().enviarLosQueTocan(new Date(AHORA + 600_000)), { encolados: 1 });
    assert.deepEqual(await semanal().enviarLosQueTocan(new Date(AHORA + 1_800_000)), { encolados: 0 }, 'misma hora: no se repite');
    const { avisos } = await new AvisosMarketing(comoBaseDatos(pg) as never, new Auditor(baseConTransaccion(pg) as never)).pendientes();
    const correo = avisos.find(a => a.tipo === 'reporte' && a.asunto.startsWith('Resumen semanal'))!;
    assert.deepEqual(correo.destinatarios, ['jefa@ejemplo.test']);
    const filas = Object.fromEntries(correo.filas);
    assert.equal(filas['Semana'], 'del 8 de diciembre al 14 de diciembre');
    assert.equal(filas['Leads nuevos'], '3 (semana anterior: 2)');
    assert.equal(filas['Asesorías agendadas'], '7: 3 por la IA y 4 por el equipo (semana anterior: 4)');
    // Los indicadores van de los 90 días hasta ayer: las mismas órdenes y asesorías.
    assert.equal(filas['Indicadores de gestión'], 'últimos 90 días, del 16 de septiembre al 14 de diciembre');
    assert.equal(filas['Aceptación de órdenes'], '80 % (4 de 5 órdenes emitidas)');
    assert.equal(filas['Servicio más frecuente'], 'Plan (3 veces)');
    assert.match(filas['Recorrido de la asesoría']!, /^asesorías: 5 → asistieron: 4 → con orden: 4 → con pago: 3 → con algo realizado: 2$/);
    assert.equal(/Inventada/.test(JSON.stringify(correo)), false);
    assert.match(correo.pie ?? '', /Supervisión › Indicadores de gestión/);
    assert.equal((await auditoriaDe(pg, 'reporte_semanal_encolado')).length, 1);
  });

  it('las rutas piden el permiso de Supervisión', () => {
    const reflector = new Reflector();
    assert.equal(reflector.get(PERMISO, ControladorIndicadoresGestion.prototype.vista), 'panel:ejecutivo');
    for (const m of ['vista', 'guardar'] as const) assert.equal(reflector.get(PERMISO, ControladorReporteSemanal.prototype[m]), 'panel:ejecutivo');
  });
});
