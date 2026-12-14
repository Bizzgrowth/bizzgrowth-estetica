import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { NOTA_CITA_DEJADA_EN_BLOQUEO } from '../src/comun/contratos';
import type { MensajeEnviado, MensajeSaliente, ProveedorMensajeria } from '../src/integraciones/puertos';
import { CasosAgenda } from '../src/modulos/agenda/casos-agenda';
import { CasosCalendario } from '../src/modulos/agenda/casos-calendario';
import { CasosConfirmaciones } from '../src/modulos/agenda/casos-confirmaciones';
import { CasosReasignacion } from '../src/modulos/agenda/casos-reasignacion';
import { candidatosEnOrden, cruzaBloqueo, servicioDelMotivo } from '../src/modulos/agenda/reglas-reasignacion';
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
  crearServicio,
  crearUsuario,
  publicarDireccionNegocio,
} from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Reasignación asistida al bloquear la agenda de un profesional (vacaciones, congreso). Antes de guardar, qué citas
 * caen en el bloqueo y a quién se le puede pasar cada una (los que hacen ese servicio, en el orden de «Quién lo
 * atiende», libres a esa hora); después, pasarla, moverla o dejarla marcada, con el aviso al cliente por la
 * plantilla de la confirmación y todo en la auditoría. Contra PostgreSQL de verdad (PGlite). Datos inventados.
 *
 * Fechas de 2027 en hora del negocio: miércoles 3 de marzo (congreso de la Profesional A).
 */

const b = (fecha: string, hora: string) => new Date(`${fecha}T${hora}:00-05:00`).toISOString();
const DIA = '2027-03-03';

let pg: PGlite;
let telefonos = 0;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

class MensajeriaFalsa implements ProveedorMensajeria {
  readonly nombre = 'falsa';
  readonly enviados: MensajeSaliente[] = [];
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    this.enviados.push(mensaje);
    return { idExterno: `wamid.${this.enviados.length}.${randomUUID()}`, estado: 'enviado' };
  }
}

async function cita(cuentaId: string, profesionalId: string, clienteId: string, inicio: string, motivo: string, extra: { estado?: string; tipo?: string } = {}) {
  const id = randomUUID();
  const desde = new Date(inicio);
  await pg.query(
    `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, cuentaId, clienteId, profesionalId, extra.tipo ?? 'asesoria', motivo, desde.toISOString(), new Date(desde.getTime() + 30 * 60_000).toISOString(), extra.estado ?? 'propuesta'],
  );
  return id;
}

async function quienLoAtiende(cuentaId: string, servicioId: string, profesionales: string[]) {
  for (const [i, profesionalId] of profesionales.entries()) {
    await pg.query(`INSERT INTO matriz_routing (id, cuenta_id, servicio_id, profesional_id, prioridad) VALUES ($1,$2,$3,$4,$5)`, [
      randomUUID(),
      cuentaId,
      servicioId,
      profesionalId,
      i + 1,
    ]);
  }
}

async function montar(avisoEncendido = false) {
  const cuentaId = await crearCuenta(pg);
  await publicarDireccionNegocio(pg, cuentaId, 'Cl. 1 # 2-3, zona del negocio');
  const recepcion = await crearUsuario(pg, cuentaId, '[EJEMPLO] Recepción', ['RECEPCION']);
  const a = await crearProfesional(pg, cuentaId, '[EJEMPLO] Profesional A');
  const bb = await crearProfesional(pg, cuentaId, '[EJEMPLO] Profesional B');
  const c = await crearProfesional(pg, cuentaId, '[EJEMPLO] Profesional C');
  const d = await crearProfesional(pg, cuentaId, '[EJEMPLO] Dr. D');
  const plan = await crearServicio(pg, cuentaId, 'Servicio de ejemplo');
  const avanzado = await crearServicio(pg, cuentaId, 'Servicio I');
  // «Quién lo atiende»: plan A, C, B (en ese orden); avanzado A y D.
  await quienLoAtiende(cuentaId, plan, [a, c, bb]);
  await quienLoAtiende(cuentaId, avanzado, [a, d]);
  telefonos += 1;
  const clienteId = await crearCliente(pg, cuentaId, { nombres: 'Lucía', telefono: `+5731700${String(telefonos).padStart(5, '0')}` });
  const db = baseConTransaccion(pg);
  const auditor = new Auditor(db as never);
  const mensajeria = new MensajeriaFalsa();
  const agenda = new CasosAgenda(db as never, auditor, cifradorTransparente as never);
  const confirmaciones = new CasosConfirmaciones(db as never, cifradorTransparente as never, auditor, mensajeria, { recordatorio: false, confirmacion: avisoEncendido });
  const casos = new CasosReasignacion(db as never, auditor, cifradorTransparente as never, agenda, confirmaciones);
  const calendario = new CasosCalendario(db as never, auditor, cifradorTransparente as never);
  return { cuentaId, a, bb, c, d, plan, clienteId, casos, calendario, mensajeria, ctx: contextoDe(cuentaId, recepcion) };
}

const congreso = (profesionalId: string) => ({ profesionalId, tipo: 'congreso', inicio: b(DIA, '00:00'), fin: b('2027-03-04', '00:00') });

describe('Reasignación asistida · reglas', () => {
  it('reconoce el servicio del catálogo en el motivo, el más específico y por palabras completas', () => {
    const catalogo = [{ id: '1', nombre: 'Servicio' }, { id: '2', nombre: 'Servicio de ejemplo' }, { id: '3', nombre: 'Servicio I' }];
    assert.equal(servicioDelMotivo('Asesoría de SERVICIO de ejemplo', catalogo)?.id, '2');
    assert.equal(servicioDelMotivo('Asesoría de Servicio I', catalogo)?.id, '3');
    assert.equal(servicioDelMotivo('Servicios varios', catalogo), null);
    assert.equal(servicioDelMotivo(null, catalogo), null);
  });

  it('ordena como «Quién lo atiende», sin el ausente; si no hay servicio, los que comparten; si no tiene, todos', () => {
    const activos = [{ id: 'b', nombre: 'B' }, { id: 'c', nombre: 'C' }, { id: 'd', nombre: 'D' }];
    const matriz = [
      { servicioId: 'tox', profesionalId: 'a', prioridad: 1 },
      { servicioId: 'tox', profesionalId: 'c', prioridad: 2 },
      { servicioId: 'tox', profesionalId: 'b', prioridad: 3 },
      { servicioId: 'las', profesionalId: 'd', prioridad: 1 },
      { servicioId: 'las', profesionalId: 'a', prioridad: 2 },
    ];
    assert.deepEqual(candidatosEnOrden('a', 'tox', matriz, activos), { razon: 'servicio', ids: ['c', 'b'] });
    assert.deepEqual(candidatosEnOrden('a', null, matriz, activos), { razon: 'comparten', ids: ['d', 'c', 'b'] });
    assert.deepEqual(candidatosEnOrden('x', null, matriz, activos), { razon: 'todos', ids: ['b', 'c', 'd'] });
  });

  it('un bloqueo semanal cruza solo su día y sus horas (hora del negocio)', () => {
    const almuerzo = { clase: 'semanal' as const, inicio: null, fin: null, diaSemana: 3, horaInicio: '12:00', horaFin: '13:00' };
    assert.equal(cruzaBloqueo(new Date(b(DIA, '12:30')), new Date(b(DIA, '13:00')), almuerzo), true);
    assert.equal(cruzaBloqueo(new Date(b(DIA, '13:00')), new Date(b(DIA, '13:30')), almuerzo), false);
    assert.equal(cruzaBloqueo(new Date(b('2027-03-04', '12:30')), new Date(b('2027-03-04', '13:00')), almuerzo), false);
  });
});

describe('Reasignación asistida · citas afectadas', () => {
  it('dice qué citas caen en el bloqueo y a quién pasarlas: quien hace el servicio, en orden y libre a esa hora', async () => {
    const m = await montar();
    const plan = await cita(m.cuentaId, m.a, m.clienteId, b(DIA, '09:00'), 'Asesoría de servicio de ejemplo');
    const control = await cita(m.cuentaId, m.a, m.clienteId, b(DIA, '15:00'), 'Control general');
    await cita(m.cuentaId, m.a, m.clienteId, b(DIA, '16:00'), 'Asesoría de avanzado', { estado: 'cancelada' });
    await cita(m.cuentaId, m.a, m.clienteId, b('2027-03-05', '09:00'), 'Asesoría de avanzado');
    // La Profesional C (la primera tras A en plan) ya tiene una cita a las 9: no se ofrece.
    await cita(m.cuentaId, m.c, m.clienteId, b(DIA, '09:00'), 'Asesoría de servicio de ejemplo');

    const r = await m.casos.citasAfectadas(m.ctx, congreso(m.a));
    assert.equal(r.total, 2);
    const [primera, segunda] = r.citas;
    assert.equal(primera!.citaId, plan);
    assert.equal(primera!.servicio, 'Servicio de ejemplo');
    assert.equal(primera!.razonAlternativas, 'servicio');
    assert.deepEqual(primera!.alternativas.map(x => x.nombre), ['[EJEMPLO] Profesional B']);
    assert.equal(primera!.clienteNombre, 'Lucía Prueba');
    // Sin servicio reconocido: los que hacen lo mismo que A (plan y avanzado), por su mejor lugar.
    assert.equal(segunda!.citaId, control);
    assert.equal(segunda!.razonAlternativas, 'comparten');
    assert.deepEqual(segunda!.alternativas.map(x => x.nombre), ['[EJEMPLO] Dr. D', '[EJEMPLO] Profesional C', '[EJEMPLO] Profesional B']);
    // El aviso por WhatsApp está apagado: la pantalla lo dice.
    assert.equal(primera!.avisoCliente.posible, false);
    assert.match(primera!.avisoCliente.motivo ?? '', /apagado/);
  });

  it('no ofrece a quien tiene un bloqueo a esa hora ni a quien está fuera de su horario', async () => {
    const m = await montar();
    await cita(m.cuentaId, m.a, m.clienteId, b(DIA, '09:00'), 'Asesoría de servicio de ejemplo');
    await pg.query(
      `INSERT INTO bloqueos_profesional (id, cuenta_id, profesional_id, clase, inicio, fin, tipo) VALUES ($1,$2,$3,'puntual',$4,$5,'vacaciones')`,
      [randomUUID(), m.cuentaId, m.c, b(DIA, '08:00'), b(DIA, '12:00')],
    );
    // B atiende solo por la tarde los miércoles.
    await pg.query(`INSERT INTO disponibilidad (id, cuenta_id, profesional_id, dia_semana, hora_inicio, hora_fin) VALUES ($1,$2,$3,3,'14:00','18:00')`, [
      randomUUID(),
      m.cuentaId,
      m.bb,
    ]);
    const r = await m.casos.citasAfectadas(m.ctx, congreso(m.a));
    assert.deepEqual(r.citas[0]!.alternativas, []);
  });

  it('sin citas en ese tiempo, cero; con un bloqueo semanal, mira las citas de ese día y esas horas', async () => {
    const m = await montar();
    assert.deepEqual(await m.casos.citasAfectadas(m.ctx, congreso(m.a)), { total: 0, citas: [] });
    // Una cita de un miércoles cercano al mediodía cae en «cada miércoles de 12:00 a 13:00».
    const proximo = new Date(Date.now() + 7 * 86_400_000);
    const p = new Date(proximo.getTime() - 5 * 3_600_000);
    const dia = p.toISOString().slice(0, 10);
    const semana = new Date(`${dia}T12:00:00Z`).getUTCDay();
    await cita(m.cuentaId, m.a, m.clienteId, b(dia, '12:00'), 'Control');
    const r = await m.casos.citasAfectadas(m.ctx, { profesionalId: m.a, tipo: 'almuerzo', diaSemana: semana, horaInicio: '12:00', horaFin: '13:00' });
    assert.equal(r.total, 1);
  });
});

describe('Reasignación asistida · decidir cada cita', () => {
  it('pasarla a otro profesional: la misma hora, queda en la auditoría y le escribe al cliente con la plantilla', async () => {
    const m = await montar(true);
    const id = await cita(m.cuentaId, m.a, m.clienteId, b(DIA, '09:00'), 'Asesoría de servicio de ejemplo');
    const r = await m.casos.decidir(m.ctx, id, { accion: 'otro_profesional', profesionalId: m.bb, avisarCliente: true });
    assert.equal(r.aviso, 'enviado');
    const fila = (await pg.query<{ profesional_id: string; inicio: Date }>(`SELECT profesional_id, inicio FROM citas WHERE id = $1`, [id])).rows[0]!;
    assert.equal(fila.profesional_id, m.bb);
    assert.equal(new Date(fila.inicio).toISOString(), b(DIA, '09:00'));
    assert.equal(m.mensajeria.enviados.length, 1);
    assert.equal(m.mensajeria.enviados[0]!.plantilla, 'confirmacion_cita_v1');
    const audit = (await auditoriaDe(pg, 'cita_en_bloqueo_decidida')).filter(x => x.recurso_id === id);
    assert.equal(audit.length, 1);
    assert.equal(audit[0]!.antes.profesionalId, m.a);
    assert.equal(audit[0]!.despues.profesionalId, m.bb);
    assert.equal(audit[0]!.despues.avisoCliente, 'enviado');
    assert.equal((await auditoriaDe(pg, 'cita_reprogramada')).filter(x => x.recurso_id === id).length, 1);

    // Moverla otra vez y volver a avisar: cada cambio es un aviso propio.
    const r2 = await m.casos.decidir(m.ctx, id, { accion: 'otro_horario', inicio: b(DIA, '10:00'), fin: b(DIA, '10:30'), avisarCliente: true });
    assert.equal(r2.aviso, 'enviado');
    const cambios = await pg.query(`SELECT 1 FROM recordatorios_cita WHERE cita_id = $1 AND tipo = 'cambio'`, [id]);
    assert.equal(cambios.rows.length, 2);
  });

  it('con el aviso apagado, mueve la cita y dice que no se le escribió', async () => {
    const m = await montar(false);
    const id = await cita(m.cuentaId, m.a, m.clienteId, b(DIA, '09:00'), 'Asesoría de servicio de ejemplo');
    const r = await m.casos.decidir(m.ctx, id, { accion: 'otro_horario', inicio: b('2027-03-10', '09:00'), fin: b('2027-03-10', '09:30'), avisarCliente: true });
    assert.equal(r.aviso, 'apagado');
    assert.match(r.mensaje, /apagado/);
    assert.equal(m.mensajeria.enviados.length, 0);
  });

  it('dejarla: la marca para revisar, el calendario lo muestra y moverla después quita la marca', async () => {
    const m = await montar();
    const id = await cita(m.cuentaId, m.a, m.clienteId, b(DIA, '09:00'), 'Control');
    const r = await m.casos.decidir(m.ctx, id, { accion: 'dejar' });
    assert.equal(r.accion, 'dejar');
    const cal = await m.calendario.calendario(m.ctx, { desde: DIA, hasta: DIA, profesionalId: m.a });
    assert.equal(cal.profesionales[0]!.citas[0]!.notaBloqueo, NOTA_CITA_DEJADA_EN_BLOQUEO);
    assert.equal((await m.casos.citasAfectadas(m.ctx, congreso(m.a))).citas[0]!.dejada, true);
    await m.casos.decidir(m.ctx, id, { accion: 'otro_horario', inicio: b(DIA, '07:00'), fin: b(DIA, '07:30') });
    const nota = await pg.query<{ nota_bloqueo: string | null }>(`SELECT nota_bloqueo FROM citas WHERE id = $1`, [id]);
    assert.equal(nota.rows[0]!.nota_bloqueo, null);
  });

  it('revisa lo que pide: qué hacer, a quién y la nueva hora; no mueve una cita ya atendida', async () => {
    const m = await montar();
    const id = await cita(m.cuentaId, m.a, m.clienteId, b(DIA, '09:00'), 'Control');
    await assert.rejects(m.casos.decidir(m.ctx, id, {}), ErrorValidacion);
    await assert.rejects(m.casos.decidir(m.ctx, id, { accion: 'otro_profesional' }), ErrorValidacion);
    await assert.rejects(m.casos.decidir(m.ctx, id, { accion: 'otro_horario', inicio: b(DIA, '10:00'), fin: b(DIA, '09:00') }), ErrorValidacion);
    const atendida = await cita(m.cuentaId, m.a, m.clienteId, b(DIA, '11:00'), 'Control', { estado: 'asistio' });
    await assert.rejects(m.casos.decidir(m.ctx, atendida, { accion: 'dejar' }), ErrorReglaNegocio);
  });
});
