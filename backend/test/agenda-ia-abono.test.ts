import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { abonoParaCitaAgendaIa, pesosAgendaIa } from '../../contratos/src/index';
import { CasosAgendaIa, errorReglaAbono } from '../src/modulos/agenda-ia/casos-agenda-ia';
import { CasosPagos } from '../src/modulos/pagos/casos-pagos';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Pedir abono para la asesoría si la cita es a más de N días» (Agenda › Lo que agenda la IA › Reglas y cupos): apagada,
 * todo como antes; encendida, la reserva que aparta la IA para una cita lejana pide el abono, la IA no la puede confirmar
 * y el pago validado por una persona en Pagos la confirma. Contra PostgreSQL real (PGlite). Datos inventados.
 *
 * «Ahora» es el martes a las 07:00 del negocio; el miércoles 4 es a 1 día y el lunes 9, a 6 días.
 */

const AHORA = '2026-11-03T12:00:00Z';
const b = (fecha: string, hora: string) => `${fecha}T${hora}:00-05:00`;
const CERCA = b('2026-11-04', '10:00');
const LEJOS = b('2026-11-09', '10:00');

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

async function escenario(precioAsesoria = 300_000) {
  await pg.query(`UPDATE cuentas SET estado = 'archivada' WHERE estado = 'activa'`);
  const cuentaId = await crearCuenta(pg, precioAsesoria);
  await crearServicio(pg, cuentaId, 'Plan');
  const adminId = await crearUsuario(pg, cuentaId, '[EJEMPLO] Gerente', ['ADMIN']);
  const admin = contextoDe(cuentaId, adminId, 'user', '[EJEMPLO] Gerente');
  const reloj = { ahora: new Date(AHORA) };
  const db = baseConTransaccion(pg);
  const casos = new CasosAgendaIa(db as never, new Auditor(db as never), () => reloj.ahora, null);
  for (const dia of [1, 2, 3, 4, 5, 6]) await casos.cambiarHorario(admin, String(dia), { activo: true, inicio: '08:00', fin: '17:00' });
  await casos.cambiarAjustes(admin, { activo: true });
  const pagos = new CasosPagos(db as never, new Auditor(db as never), { crearEnlace: async () => { throw new Error('sin pasarela'); } } as never, { cifradoClave: 'k'.repeat(64) } as never);
  return { cuentaId, admin, casos, pagos };
}

let secuencia = 0;
async function apartar(casos: CasosAgendaIa, inicio: string, clienteId: string | null = null) {
  secuencia += 1;
  return casos.apartar({ inicio, conversacionId: String(9000 + secuencia), idempotencia: `abono-${secuencia}-${randomUUID().slice(0, 8)}`, servicio: 'Plan', clienteId });
}

describe('Regla del abono · cálculo', () => {
  it('pide abono solo encendida, a más de N días, con monto fijo o porcentaje de la asesoría redondeado a mil', () => {
    const regla = { abonoActivo: true, abonoDias: 2, abonoTipo: 'monto' as const, abonoValor: 100_000 };
    assert.equal(abonoParaCitaAgendaIa(regla, 3, null), 100_000);
    assert.equal(abonoParaCitaAgendaIa(regla, 2, null), null);
    assert.equal(abonoParaCitaAgendaIa({ ...regla, abonoActivo: false }, 10, null), null);
    assert.equal(abonoParaCitaAgendaIa({ ...regla, abonoTipo: 'porcentaje', abonoValor: 50 }, 3, 300_000), 150_000);
    assert.equal(abonoParaCitaAgendaIa({ ...regla, abonoTipo: 'porcentaje', abonoValor: 33 }, 3, 250_000), 83_000);
    assert.equal(abonoParaCitaAgendaIa({ ...regla, abonoTipo: 'porcentaje', abonoValor: 50 }, 3, null), null);
    assert.equal(pesosAgendaIa(150_000), '$150.000');
    assert.equal(pesosAgendaIa(1_250_000), '$1.250.000');
  });

  it('encendida, el valor tiene que tener sentido para su tipo', () => {
    assert.equal(errorReglaAbono({ abonoActivo: false, abonoTipo: 'monto', abonoValor: 0 }), null);
    assert.equal(errorReglaAbono({ abonoActivo: true, abonoTipo: 'monto', abonoValor: 0 })?.campo, 'abonoValor');
    assert.equal(errorReglaAbono({ abonoActivo: true, abonoTipo: 'porcentaje', abonoValor: 150 })?.campo, 'abonoValor');
    assert.equal(errorReglaAbono({ abonoActivo: true, abonoTipo: 'porcentaje', abonoValor: 40 }), null);
  });
});

describe('Regla del abono · ajustes y apartar', () => {
  it('apagada por defecto: aparta como siempre, sin abono', async () => {
    const { casos, admin } = await escenario();
    const vista = await casos.leerAjustes(admin);
    assert.equal(vista.ajustes.abonoActivo, false);
    assert.equal(vista.precioAsesoriaCop, 300_000);
    const r = await apartar(casos, LEJOS);
    assert.ok(r.ok);
    assert.equal('abono' in r, false);
  });

  it('encendida: la cita lejana pide el abono y queda en la reserva; la cercana, no; queda en el historial', async () => {
    const { casos, admin } = await escenario();
    await assert.rejects(casos.cambiarAjustes(admin, { abonoActivo: true }), ErrorValidacion);
    const vista = await casos.cambiarAjustes(admin, { abonoActivo: true, abonoDias: 2, abonoTipo: 'porcentaje', abonoValor: 50 });
    assert.deepEqual([vista.ajustes.abonoActivo, vista.ajustes.abonoDias, vista.ajustes.abonoTipo, vista.ajustes.abonoValor], [true, 2, 'porcentaje', 50]);
    const lejos = await apartar(casos, LEJOS);
    assert.ok(lejos.ok);
    assert.deepEqual(lejos.ok && lejos.abono, { montoCop: 150_000, dias: 2 });
    const cerca = await apartar(casos, CERCA);
    assert.ok(cerca.ok && !('abono' in cerca));
    const reservas = await casos.listarReservas(admin, 'apartada');
    const conAbono = reservas.find(x => lejos.ok && x.id === lejos.reservaId)!;
    assert.deepEqual([conAbono.abonoCop, conAbono.abonoEstado], [150_000, 'pendiente']);
    const cambios = (await auditoriaDe(pg, 'agenda_ia_ajustes_cambiados')).filter(a => a.despues?.abonoActivo === true);
    assert.ok(cambios.length >= 1);
  });

  it('la IA no confirma una reserva que espera su abono', async () => {
    const { casos, admin } = await escenario();
    await casos.cambiarAjustes(admin, { abonoActivo: true, abonoDias: 2, abonoTipo: 'monto', abonoValor: 100_000 });
    const r = await apartar(casos, LEJOS);
    assert.ok(r.ok);
    if (!r.ok) return;
    const c = await casos.confirmar({ reservaId: r.reservaId, conversacionId: String(9000 + secuencia), perfil: ['nombre', 'documento'] });
    assert.equal(c.ok, false);
    assert.equal(!c.ok && c.motivo, 'abono_pendiente');
  });
});

describe('Regla del abono · Pagos', () => {
  it('el pago unido a la reserva, al validarlo una persona con comprobante, la deja confirmada', async () => {
    const { casos, admin, pagos, cuentaId } = await escenario();
    await casos.cambiarAjustes(admin, { abonoActivo: true, abonoDias: 2, abonoTipo: 'monto', abonoValor: 100_000 });
    const clienteId = await crearCliente(pg, cuentaId, { telefono: '+573109990001' });
    const r = await apartar(casos, LEJOS, clienteId);
    assert.ok(r.ok);
    if (!r.ok) return;
    // «Ahora» de la agenda es un reloj fijo; Pagos usa el de la base: la cita se corre al futuro real.
    await pg.query(`UPDATE agenda_ia_reservas SET inicio = inicio + interval '400 days', fin = fin + interval '400 days' WHERE id = $1`, [r.reservaId]);

    const esperando = await pagos.reservasEsperandoAbono(admin, clienteId);
    assert.deepEqual(esperando.map(x => [x.id, x.abonoCop]), [[r.reservaId, 100_000]]);

    const otra = await crearCliente(pg, cuentaId, { telefono: '+573109990002' });
    await assert.rejects(pagos.crear(admin, { clienteId: otra, concepto: 'Abono de asesoría', montoCop: 100_000, reservaIaId: r.reservaId }), ErrorReglaNegocio);

    const pago = await pagos.crear(admin, { clienteId, concepto: 'Abono de asesoría', montoCop: 100_000, reservaIaId: r.reservaId });
    assert.equal(pago.reservaIaId, r.reservaId);
    // Ya unida a un pago: no se vuelve a ofrecer.
    assert.deepEqual(await pagos.reservasEsperandoAbono(admin, clienteId), []);
    await pg.query(
      `INSERT INTO comprobantes (id, pago_id, nombre_archivo, tipo_mime, hash_contenido) VALUES ($1, $2, 'comprobante.jpg', 'image/jpeg', $3)`,
      [randomUUID(), pago.id, 'a'.repeat(64)],
    );
    await pagos.validar(admin, pago.id);
    const fila = (await pg.query<{ estado: string; abono_estado: string; decidida_por: string }>(`SELECT estado, abono_estado, decidida_por FROM agenda_ia_reservas WHERE id = $1`, [r.reservaId])).rows[0]!;
    assert.deepEqual([fila.estado, fila.abono_estado, fila.decidida_por], ['confirmada', 'recibido', admin.actor.id]);
    const auditada = (await auditoriaDe(pg, 'agenda_ia_reserva_confirmada')).filter(a => a.recurso_id === r.reservaId);
    assert.equal(auditada.length, 1);
    assert.equal(auditada[0]!.despues.origen, 'abono_validado');
  });

  it('confirmarla a mano sin el abono queda dicho en la auditoría', async () => {
    const { casos, admin } = await escenario();
    await casos.cambiarAjustes(admin, { abonoActivo: true, abonoDias: 2, abonoTipo: 'monto', abonoValor: 100_000 });
    const r = await apartar(casos, LEJOS);
    assert.ok(r.ok);
    if (!r.ok) return;
    await casos.decidir(admin, r.reservaId, 'confirmar', {});
    const auditada = (await auditoriaDe(pg, 'agenda_ia_reserva_confirmada')).filter(a => a.recurso_id === r.reservaId);
    assert.equal(auditada[0]!.despues.sinAbono, true);
  });
});
