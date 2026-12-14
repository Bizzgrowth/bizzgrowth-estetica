import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  ETIQUETAS_AGENDA_IA,
  MOTIVOS_NO_CONFIRMADA_AGENDA_IA,
  PARTES_PERFIL_AGENDA_IA,
  PARTES_REQUERIDAS_AGENDA_IA,
  RUTAS_AGENTE_AGENDA_IA,
  erroresPeticionConfirmarAgendaIa,
  erroresRespuestaConfirmarAgendaIa,
  partesFaltantesAgendaIa,
  type RespuestaConfirmarAgendaIa,
} from '../../contratos/src/index';
import { ACTOR_AGENTE, CasosAgendaIa, type EfectosConfirmarAgendaIa } from '../src/modulos/agenda-ia/casos-agenda-ia';
import {
  EfectosConfirmacionAgendaIa,
  INTERRUPTOR_CITA_AGENDADA_AGENDA_IA,
  INTERRUPTOR_LLENAR_FICHA_AGENDA_IA,
  TRABAJO_CITA_AGENDADA_AGENDA_IA,
  TRABAJO_LLENAR_FICHA_AGENDA_IA,
  interruptoresEfectosAgendaIa,
  llaveTrabajoAgendaIa,
} from '../src/modulos/agenda-ia/efectos-confirmacion-agenda-ia';
import { ErrorDatosFicha } from '../src/modulos/chatwoot-botones/ficha-contacto';
import { ReceptorWebhookChatwoot } from '../src/modulos/chatwoot-webhook/receptor-chatwoot';
import { RegistroReceptorEtiquetas } from '../src/modulos/pipeline-asesoras/acciones-etiqueta';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * la IA confirma la reserva de la Agenda de la IA con los datos de
 * (`POST /api/interno/agente/agenda-ia/confirmar`, `CasosAgendaIa.confirmar`), la 062 y los efectos de una confirmación
 * (`cita-agendada` → hash a Meta, y el trabajo `agenda-ia:llenar-ficha`). Contra PostgreSQL real (PGlite) y dobles de
 * Chatwoot y de la cola. Sin red. Los nombres son [EJEMPLO].
 *
 * «Ahora» es el martes a las 07:00 del negocio (12:00 UTC), como en `agenda-ia.test.ts`.
 */

const AHORA = '2026-11-03T12:00:00Z';
const MIERCOLES = '2026-11-04';
const b = (fecha: string, hora: string) => `${fecha}T${hora}:00-05:00`;
const COMPLETO = ['nombre', 'documento'];

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

/** Lo que el caso pide a los efectos: se apuntan las llamadas; `falla` hace que lancen. */
class EfectosDoble implements EfectosConfirmarAgendaIa {
  llamadas: { cuentaId: string; reservaId: string; conversacionId: string }[] = [];
  falla = false;
  interruptores() {
    return { citaAgendada: true, llenarFicha: false };
  }
  async alConfirmar(datos: { cuentaId: string; reservaId: string; conversacionId: string }) {
    this.llamadas.push(datos);
    if (this.falla) throw new Error('Chatwoot caído [EJEMPLO]');
  }
}

/** Una cuenta nueva (la única activa), lunes a sábado de 08:00 a 17:00 y la agenda encendida. */
async function escenario(efectos: EfectosConfirmarAgendaIa | null = new EfectosDoble()) {
  await pg.query(`UPDATE cuentas SET estado = 'archivada' WHERE estado = 'activa'`);
  const cuentaId = await crearCuenta(pg);
  // El servicio de las reservas: uno activo del catálogo de la cuenta (regla).
  await crearServicio(pg, cuentaId, 'Plan');
  const adminId = await crearUsuario(pg, cuentaId, '[EJEMPLO] Administradora agenda', ['ADMIN']);
  const admin = contextoDe(cuentaId, adminId, 'user', '[EJEMPLO] Administradora agenda');
  const reloj = { ahora: new Date(AHORA) };
  const db = baseConTransaccion(pg);
  const casos = new CasosAgendaIa(db as never, new Auditor(db as never), () => reloj.ahora, efectos);
  for (const dia of [1, 2, 3, 4, 5, 6]) await casos.cambiarHorario(admin, String(dia), { activo: true, inicio: '08:00', fin: '17:00' });
  await casos.cambiarAjustes(admin, { activo: true });
  return { cuentaId, admin, casos, reloj, efectos };
}

let secuencia = 0;
/** Aparta una franja para una conversación nueva y devuelve el id y la conversación. */
async function apartada(casos: CasosAgendaIa, inicio = b(MIERCOLES, '10:00'), conversacionId?: string) {
  secuencia += 1;
  const conversacion = conversacionId ?? String(7000 + secuencia);
  const r = await casos.apartar({ inicio, conversacionId: conversacion, idempotencia: `confirmar-${secuencia}-${randomUUID().slice(0, 8)}`, servicio: 'Plan' });
  assert.ok(r.ok, JSON.stringify(r));
  if (!r.ok) throw new Error('no apartó');
  return { reservaId: r.reservaId, conversacionId: conversacion };
}

const fila = async (id: string) =>
  (await pg.query<{ estado: string; decidida_por_ia: boolean; perfil_dado: string[] | null; decidida_por: string | null }>(
    `SELECT estado, decidida_por_ia, perfil_dado, decidida_por FROM agenda_ia_reservas WHERE id = $1`,
    [id],
  )).rows[0]!;
const confirmadasDe = async (id: string) => (await auditoriaDe(pg, 'agenda_ia_reserva_confirmada')).filter(a => a.recurso_id === id);

describe('la 062', () => {

});

describe('el contrato de confirmar', () => {
  it('ruta, partes de , lo que falta y la forma de la petición', () => {
    assert.equal(RUTAS_AGENTE_AGENDA_IA.confirmar, 'agenda-ia/confirmar');
    assert.deepEqual([...PARTES_REQUERIDAS_AGENDA_IA], ['nombre', 'documento']);
    assert.deepEqual([...PARTES_PERFIL_AGENDA_IA], ['nombre', 'documento', 'fecha', 'correo']);
    assert.deepEqual(partesFaltantesAgendaIa(['correo', 'fecha']), ['nombre', 'documento']);
    assert.deepEqual(partesFaltantesAgendaIa(['documento', 'nombre']), []);
    assert.deepEqual(MOTIVOS_NO_CONFIRMADA_AGENDA_IA, [
      'agenda_apagada',
      'no_encontrada',
      'otra_conversacion',
      'no_apartada',
      'pasado',
      'datos_incompletos',
      // La reserva pide un abono que nadie validó aún en Pagos: no se confirma hasta el pago validado.
      'abono_pendiente',
    ]);
    assert.deepEqual(ETIQUETAS_AGENDA_IA, { agendando: 'ia-agendando', agendada: 'agendar-asesoria', asesora: 'agenda-asesora' });
    const bien = { reservaId: randomUUID(), conversacionId: '412', perfil: ['nombre', 'documento'] };
    assert.deepEqual(erroresPeticionConfirmarAgendaIa(bien), []);
    for (const [caso, mal] of [
      ['sin perfil', { reservaId: bien.reservaId, conversacionId: '412' }],
      ['parte desconocida', { ...bien, perfil: ['nombre', 'telefono'] }],
      ['un valor en vez de una parte', { ...bien, perfil: ['Ana Pérez'] }],
      ['repetidas', { ...bien, perfil: ['nombre', 'nombre'] }],
      ['reserva no uuid', { ...bien, reservaId: '12' }],
      ['conversación con letras', { ...bien, conversacionId: 'cw-412' }],
      ['clave de más', { ...bien, nombre: 'Ana' }],
    ] as const) {
      assert.notDeepEqual(erroresPeticionConfirmarAgendaIa(mal), [], caso);
    }
  });

  it('la respuesta: ok con confirmada; no con motivo, estado, alternativas y faltan coherentes', () => {
    const id = randomUUID();
    assert.deepEqual(erroresRespuestaConfirmarAgendaIa({ ok: true, reservaId: id, inicio: b(MIERCOLES, '10:00'), fin: b(MIERCOLES, '11:00'), estado: 'confirmada' }), []);
    assert.notDeepEqual(erroresRespuestaConfirmarAgendaIa({ ok: true, reservaId: id, inicio: b(MIERCOLES, '10:00'), fin: b(MIERCOLES, '11:00'), estado: 'apartada' }), []);
    assert.deepEqual(erroresRespuestaConfirmarAgendaIa({ ok: false, motivo: 'datos_incompletos', estado: 'apartada', alternativas: [], faltan: ['documento'] }), []);
    assert.notDeepEqual(erroresRespuestaConfirmarAgendaIa({ ok: false, motivo: 'datos_incompletos', estado: 'apartada', alternativas: [], faltan: [] }), []);
    assert.notDeepEqual(erroresRespuestaConfirmarAgendaIa({ ok: false, motivo: 'otra_conversacion', estado: 'apartada', alternativas: [], faltan: [] }), [], 'no se informa de una reserva ajena');
    assert.notDeepEqual(erroresRespuestaConfirmarAgendaIa({ ok: false, motivo: 'agenda_apagada', estado: null, alternativas: [{ inicio: b(MIERCOLES, '10:00'), fin: b(MIERCOLES, '11:00'), cupoLibre: 1 }], faltan: [] }), []);
  });
});

describe('CasosAgendaIa.confirmar (PGlite)', () => {
  it('confirma: queda confirmada por la IA con las partes (sin valores), auditada con origen agente, «Agente de IA» en el panel y los efectos una vez', async () => {
    const e = await escenario();
    const { reservaId, conversacionId } = await apartada(e.casos);
    const r = await e.casos.confirmar({ reservaId, conversacionId, perfil: ['nombre', 'correo', 'documento'] });
    assert.deepEqual(erroresRespuestaConfirmarAgendaIa(r), []);
    assert.deepEqual(r, { ok: true, reservaId, inicio: b(MIERCOLES, '10:00'), fin: b(MIERCOLES, '11:00'), estado: 'confirmada' });
    const f = await fila(reservaId);
    assert.deepEqual([f.estado, f.decidida_por_ia, f.decidida_por], ['confirmada', true, null]);
    assert.deepEqual(f.perfil_dado, ['nombre', 'documento', 'correo'], 'en el orden del contrato');
    const [auditada, ...mas] = await confirmadasDe(reservaId);
    assert.equal(mas.length, 0);
    assert.equal(auditada!.actor_id, null);
    assert.deepEqual(auditada!.antes, { estado: 'apartada' });
    assert.deepEqual(auditada!.despues, {
      estado: 'confirmada',
      origen: 'agente',
      perfil: ['nombre', 'documento', 'correo'],
      inicio: new Date(b(MIERCOLES, '10:00')).toISOString(),
      fin: new Date(b(MIERCOLES, '11:00')).toISOString(),
      chatwootConversacionId: conversacionId,
      citaAgendada: true,
      llenarFicha: false,
    });
    const vista = (await e.casos.listarReservas(e.admin, 'confirmada')).find(x => x.id === reservaId)!;
    assert.equal(vista.decididaPor, ACTOR_AGENTE);
    assert.equal(vista.caducaEn, null, 'una confirmada no caduca');
    const historial = await e.casos.historial(e.admin, 'todo');
    assert.ok(historial.some(h => h.accion === 'agenda_ia_reserva_confirmada' && h.recursoId === reservaId && h.actor === ACTOR_AGENTE));
    assert.deepEqual((e.efectos as EfectosDoble).llamadas, [{ cuentaId: e.cuentaId, reservaId, conversacionId }]);
    // Sigue ocupando su cupo (como la confirmada por una persona) y el caducador no la toca.
    assert.equal((await e.casos.caducarApartadas()).liberadas, 0);
    assert.equal((await fila(reservaId)).estado, 'confirmada');
  });

  it('idempotente por reservaId: repetirla da la misma respuesta, sin otra auditoría ni otros efectos, aunque la agenda se apague', async () => {
    const e = await escenario();
    const { reservaId, conversacionId } = await apartada(e.casos);
    const peticion = { reservaId, conversacionId, perfil: COMPLETO };
    const primera = await e.casos.confirmar(peticion);
    assert.deepEqual(await e.casos.confirmar(peticion), primera);
    await e.casos.cambiarAjustes(e.admin, { activo: false });
    assert.deepEqual(await e.casos.confirmar({ ...peticion, perfil: ['nombre'] }), primera, 'ya confirmada: la misma respuesta');
    assert.equal((await confirmadasDe(reservaId)).length, 1);
    assert.equal((e.efectos as EfectosDoble).llamadas.length, 1);
    // Dos a la vez: una sola confirmación auditada.
    await e.casos.cambiarAjustes(e.admin, { activo: true });
    const otra = await apartada(e.casos, b(MIERCOLES, '11:00'));
    const [x, y] = await Promise.all([e.casos.confirmar({ ...otra, perfil: COMPLETO }), e.casos.confirmar({ ...otra, perfil: COMPLETO })]);
    assert.deepEqual(x, y);
    assert.equal(x.ok, true);
    assert.equal((await confirmadasDe(otra.reservaId)).length, 1);
  });

  it('otra conversación y una reserva que no existe: sin estado (no se informa de lo ajeno); agenda apagada: agenda_apagada', async () => {
    const e = await escenario();
    const { reservaId } = await apartada(e.casos);
    const ajena = await e.casos.confirmar({ reservaId, conversacionId: '999999', perfil: COMPLETO });
    assert.deepEqual(ajena, { ok: false, motivo: 'otra_conversacion', estado: null, alternativas: [], faltan: [] });
    assert.deepEqual(await e.casos.confirmar({ reservaId: randomUUID(), conversacionId: '1', perfil: COMPLETO }), {
      ok: false,
      motivo: 'no_encontrada',
      estado: null,
      alternativas: [],
      faltan: [],
    });
    const deOtraCuenta = (await pg.query<{ id: string }>(`SELECT id FROM agenda_ia_reservas WHERE cuenta_id <> $1 LIMIT 1`, [e.cuentaId])).rows[0];
    if (deOtraCuenta) assert.equal((await e.casos.confirmar({ reservaId: deOtraCuenta.id, conversacionId: '1', perfil: COMPLETO })).ok, false);
    await e.casos.cambiarAjustes(e.admin, { activo: false });
    const conversacionId = (await pg.query<{ c: string }>(`SELECT chatwoot_conversacion_id AS c FROM agenda_ia_reservas WHERE id = $1`, [reservaId])).rows[0]!.c;
    assert.deepEqual(await e.casos.confirmar({ reservaId, conversacionId, perfil: COMPLETO }), { ok: false, motivo: 'agenda_apagada', estado: 'apartada', alternativas: [], faltan: [] });
    assert.equal((await fila(reservaId)).estado, 'apartada');
    assert.equal((await confirmadasDe(reservaId)).length, 0);
  });

  it('no_apartada (caducada o liberada): la misma hora primero si sigue libre; si ya se llenó, las siguientes', async () => {
    const e = await escenario();
    const libre = await apartada(e.casos, b(MIERCOLES, '10:00'));
    await e.casos.liberarDesdeAgente({ reservaId: libre.reservaId });
    const r = await e.casos.confirmar({ ...libre, perfil: COMPLETO });
    assert.deepEqual(erroresRespuestaConfirmarAgendaIa(r), []);
    assert.ok(!r.ok);
    if (r.ok) return;
    assert.equal(r.motivo, 'no_apartada');
    assert.equal(r.estado, 'liberada');
    assert.deepEqual(r.alternativas.map(f => f.inicio), [b(MIERCOLES, '10:00'), b(MIERCOLES, '11:00'), b(MIERCOLES, '12:00')], 'la misma hora primero');
    assert.deepEqual(r.faltan, []);

    // Caducada (24 h después) y su franja ya llena: las siguientes.
    const caduca = await apartada(e.casos, b('2026-11-05', '10:00'));
    e.reloj.ahora = new Date(Date.parse(AHORA) + 25 * 3_600_000);
    assert.equal((await e.casos.caducarApartadas()).liberadas >= 1, true);
    for (let i = 0; i < 4; i++) await apartada(e.casos, b('2026-11-05', '10:00'));
    const llena = await e.casos.confirmar({ ...caduca, perfil: COMPLETO });
    assert.ok(!llena.ok && llena.motivo === 'no_apartada' && llena.estado === 'liberada');
    if (llena.ok) return;
    assert.ok(llena.alternativas.length > 0 && llena.alternativas.length <= 3);
    assert.ok(!llena.alternativas.some(f => f.inicio === b('2026-11-05', '10:00')), 'la llena no se ofrece');
    assert.equal(llena.alternativas[0]!.inicio, b('2026-11-05', '11:00'));
  });

  it('O2: lo que el panel cambió DESPUÉS de apartar (bloqueo de franja, cierre del día, horario) no se confirma: no_apartada con alternativas y la reserva sigue apartada', async () => {
    const e = await escenario();
    const casos: [string, () => Promise<unknown>][] = [
      ['bloqueo de la franja', () => e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES, desde: '10:00', hasta: '11:00' })],
      ['bloqueo que se cruza a medias', () => e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES, desde: '10:30', hasta: '10:45' })],
      ['cierre del día', () => e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES, tipo: 'cierre', motivo: '[EJEMPLO] cierre' })],
      ['horario del día que ya no la incluye', () => e.casos.cambiarHorario(e.admin, '3', { activo: true, inicio: '12:00', fin: '17:00' })],
      ['día apagado', () => e.casos.cambiarHorario(e.admin, '3', { activo: false, inicio: '08:00', fin: '17:00' })],
    ];
    for (const [caso, cambiar] of casos) {
      // Se deshace lo del caso anterior: horario normal y sin bloqueos.
      await e.casos.cambiarHorario(e.admin, '3', { activo: true, inicio: '08:00', fin: '17:00' });
      await pg.query(`DELETE FROM agenda_ia_bloqueos WHERE cuenta_id = $1`, [e.cuentaId]);
      const r = await apartada(e.casos, b(MIERCOLES, '10:00'));
      await cambiar();
      const respuesta = await e.casos.confirmar({ ...r, perfil: COMPLETO });
      assert.deepEqual(erroresRespuestaConfirmarAgendaIa(respuesta), [], caso);
      assert.ok(!respuesta.ok && respuesta.motivo === 'no_apartada' && respuesta.estado === 'apartada', `${caso}: ${JSON.stringify(respuesta)}`);
      if (respuesta.ok) return;
      assert.ok(!respuesta.alternativas.some(f => f.inicio === b(MIERCOLES, '10:00')), `${caso}: no ofrece la hora que ya no vale`);
      assert.ok(respuesta.alternativas.length > 0, caso);
      assert.equal((await fila(r.reservaId)).estado, 'apartada', `${caso}: la reserva no se toca (caduca sola)`);
      assert.equal((await confirmadasDe(r.reservaId)).length, 0, caso);
      // Se suelta para que el siguiente caso tenga cupo en la misma franja.
      await e.casos.liberarDesdeAgente({ reservaId: r.reservaId });
    }
  });

  it('O2: la revalidación no cuenta el cupo de la propia reserva ni lo que no la toca (otro día, otra franja); una franja llena con ella se confirma', async () => {
    const e = await escenario();
    const propias = [];
    for (let i = 0; i < 4; i++) propias.push(await apartada(e.casos, b(MIERCOLES, '10:00')));
    await e.casos.crearBloqueo(e.admin, { fecha: MIERCOLES, desde: '11:00', hasta: '12:00' });
    await e.casos.crearBloqueo(e.admin, { fecha: '2026-11-05', tipo: 'cierre' });
    await e.casos.cambiarHorario(e.admin, '3', { activo: true, inicio: '10:00', fin: '11:00' });
    for (const r of propias) assert.equal((await e.casos.confirmar({ ...r, perfil: COMPLETO })).ok, true, 'la franja llena por ella misma');
  });

  it('una escalada no la confirma la IA: no_apartada', async () => {
    const e = await escenario();
    const conversacionId = '8800';
    const esc = await e.casos.apartar({ inicio: b('2026-11-03', '08:30'), conversacionId, idempotencia: 'escalada-confirmar-1', servicio: 'Plan' });
    assert.ok(!esc.ok && esc.reservaId);
    if (esc.ok || !esc.reservaId) return;
    const r = await e.casos.confirmar({ reservaId: esc.reservaId, conversacionId, perfil: COMPLETO });
    assert.ok(!r.ok && r.motivo === 'no_apartada' && r.estado === 'escalada');
    // Confirmada por una persona después, sigue sin ser «de la IA».
    await e.casos.decidir(e.admin, esc.reservaId, 'confirmar', {});
    const despues = await e.casos.confirmar({ reservaId: esc.reservaId, conversacionId, perfil: COMPLETO });
    assert.ok(!despues.ok && despues.motivo === 'no_apartada' && despues.estado === 'confirmada');
    assert.equal((await fila(esc.reservaId)).decidida_por_ia, false);
  });

  it('pasado: la hora ya pasó (con las siguientes franjas); datos_incompletos: dice qué falta y la reserva sigue apartada', async () => {
    const e = await escenario();
    const r = await apartada(e.casos, b(MIERCOLES, '09:00'));
    const incompleta = await e.casos.confirmar({ ...r, perfil: ['nombre', 'fecha', 'correo'] });
    assert.deepEqual(incompleta, { ok: false, motivo: 'datos_incompletos', estado: 'apartada', alternativas: [], faltan: ['documento'] });
    assert.deepEqual(erroresRespuestaConfirmarAgendaIa(incompleta), []);
    assert.equal((await fila(r.reservaId)).estado, 'apartada');
    assert.equal((await confirmadasDe(r.reservaId)).length, 0);
    assert.equal((e.efectos as EfectosDoble).llamadas.length, 0);

    e.reloj.ahora = new Date(b(MIERCOLES, '09:30'));
    const pasada = await e.casos.confirmar({ ...r, perfil: COMPLETO });
    assert.deepEqual(erroresRespuestaConfirmarAgendaIa(pasada), []);
    assert.ok(!pasada.ok && pasada.motivo === 'pasado' && pasada.estado === 'apartada');
    if (pasada.ok) return;
    assert.ok(pasada.alternativas.length > 0);
    assert.ok(pasada.alternativas.every(f => Date.parse(f.inicio) > Date.parse(b(MIERCOLES, '09:30'))));
  });

  it('servicio obligatorio: una reserva sin servicio del catálogo (de antes de la regla, o que el negocio desactivó) no se confirma: 422 con servicioInteres y sigue apartada', async () => {
    const e = await escenario();
    const rechazo = (patron: RegExp) => (error: unknown) => {
      assert.ok(error instanceof ErrorValidacion);
      assert.equal(error.detalles[0]?.campo, 'servicioInteres');
      assert.match(error.detalles[0]!.mensaje, patron);
      return true;
    };
    // Apartada antes de la regla: sin servicio, o con «Asesoría» sola.
    for (const [servicio, patron] of [[null, /Falta el servicio/], ['Asesoría', /«Asesoría» sola/]] as const) {
      const r = await apartada(e.casos, b(MIERCOLES, '09:00'));
      await pg.query(`UPDATE agenda_ia_reservas SET servicio = $2 WHERE id = $1`, [r.reservaId, servicio]);
      await assert.rejects(e.casos.confirmar({ ...r, perfil: COMPLETO }), rechazo(patron), String(servicio));
      assert.equal((await fila(r.reservaId)).estado, 'apartada');
      assert.equal((await confirmadasDe(r.reservaId)).length, 0);
    }
    // El negocio desactivó el servicio después de apartar.
    const r = await apartada(e.casos, b(MIERCOLES, '10:00'));
    await pg.query(`UPDATE servicios SET activo = false WHERE cuenta_id = $1 AND nombre = 'Plan'`, [e.cuentaId]);
    await assert.rejects(e.casos.confirmar({ ...r, perfil: COMPLETO }), rechazo(/No es un servicio activo del catálogo/));
    assert.equal((await fila(r.reservaId)).estado, 'apartada');
    await pg.query(`UPDATE servicios SET activo = true WHERE cuenta_id = $1 AND nombre = 'Plan'`, [e.cuentaId]);
    assert.equal((await e.casos.confirmar({ ...r, perfil: COMPLETO })).ok, true, 'con el servicio activo otra vez, confirma');
    assert.equal((e.efectos as EfectosDoble).llamadas.length, 1, 'los efectos, solo de la que se confirmó');
  });

  it('422 con un cuerpo que no cumple el contrato; el id de la conversación puede llegar como número', async () => {
    const e = await escenario();
    const r = await apartada(e.casos);
    for (const cuerpo of [
      undefined,
      {},
      { reservaId: r.reservaId, conversacionId: r.conversacionId },
      { reservaId: r.reservaId, conversacionId: r.conversacionId, perfil: ['telefono'] },
      { reservaId: r.reservaId, conversacionId: r.conversacionId, perfil: 'nombre,documento' },
      { reservaId: 'x', conversacionId: r.conversacionId, perfil: COMPLETO },
      { reservaId: r.reservaId, conversacionId: r.conversacionId, perfil: COMPLETO, documento: '1234567890' },
    ]) {
      await assert.rejects(e.casos.confirmar(cuerpo), ErrorValidacion, JSON.stringify(cuerpo));
    }
    assert.equal((await fila(r.reservaId)).estado, 'apartada');
    const ok = await e.casos.confirmar({ reservaId: r.reservaId, conversacionId: Number(r.conversacionId), perfil: COMPLETO });
    assert.equal(ok.ok, true);
  });

  it('sin datos del cliente: ni la respuesta ni la auditoría llevan valores (solo ids, horas y nombres de partes)', async () => {
    const e = await escenario();
    const r = await apartada(e.casos);
    const respuesta = await e.casos.confirmar({ ...r, perfil: COMPLETO });
    // Auditoría O7: sin los UUID (el primer grupo de un uuid aleatorio puede ser de 8 dígitos y dar un falso rojo).
    const texto = (JSON.stringify(respuesta) + JSON.stringify(await confirmadasDe(r.reservaId))).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>');
    assert.doesNotMatch(texto, /@|\+57|\b\d{7,}\b/, 'ni correos, ni teléfonos, ni documentos');
    assert.ok(!JSON.stringify(respuesta).includes(r.conversacionId), 'la respuesta no repite la conversación');
  });

  it('si los efectos fallan o tardan, la confirmación sigue en pie y no los espera (queda en el registro)', async () => {
    const efectos = new EfectosDoble();
    efectos.falla = true;
    const e = await escenario(efectos);
    const r = await apartada(e.casos);
    const respuesta = await e.casos.confirmar({ ...r, perfil: COMPLETO });
    // Unos efectos que no terminan nunca no bloquean la respuesta (el agente espera 4 s).
    const colgados: EfectosConfirmarAgendaIa = { interruptores: () => ({ citaAgendada: true, llenarFicha: true }), alConfirmar: () => new Promise(() => undefined) };
    const lenta = await escenario(colgados);
    const otra = await apartada(lenta.casos);
    assert.equal((await lenta.casos.confirmar({ ...otra, perfil: COMPLETO })).ok, true);
    assert.equal(respuesta.ok, true);
    assert.equal((await fila(r.reservaId)).estado, 'confirmada');
    assert.equal(efectos.llamadas.length, 1);
  });

  it('sin efectos registrados (pruebas antiguas, otro proceso) confirma igual y audita los interruptores apagados', async () => {
    const e = await escenario(null);
    const r = await apartada(e.casos);
    assert.equal((await e.casos.confirmar({ ...r, perfil: COMPLETO })).ok, true);
    const [a] = await confirmadasDe(r.reservaId);
    assert.deepEqual([a!.despues.citaAgendada, a!.despues.llenarFicha], [false, false]);
  });
});

//************************************************//
//****  Efectos: cita-agendada y llenar-ficha  ****//
//************************************************//

function dobles() {
  const etiquetas: { conversacion: number; quitar: readonly string[]; poner: readonly string[] }[] = [];
  const encolados: { cola: string; tipo: string; datos: Record<string, unknown>; idempotencia?: string }[] = [];
  const registrados = new Map<string, (datos: Record<string, unknown>) => Promise<unknown>>();
  const chatwoot = {
    falla: false,
    configurada: () => true,
    async cambiarEtiquetas(conversacion: number, quitar: readonly string[], poner: readonly string[]) {
      if (chatwoot.falla) throw new Error('Chatwoot respondió 502 a POST /bulk_actions');
      etiquetas.push({ conversacion, quitar, poner });
    },
  };
  const colas = {
    activa: true,
    registrar: (tipo: string, manejador: (datos: Record<string, unknown>) => Promise<unknown>) => void registrados.set(tipo, manejador),
    async encolar(cola: string, tipo: string, datos: Record<string, unknown>, opciones: { idempotencia?: string } = {}) {
      if (!colas.activa) return null;
      encolados.push({ cola, tipo, datos, idempotencia: opciones.idempotencia });
      return 'job-1';
    },
  };
  const ficha = {
    llamadas: [] as [number, string][],
    error: null as Error | null,
    async llenarDesdeAgendaIa(conversacion: number, reservaId: string) {
      ficha.llamadas.push([conversacion, reservaId]);
      if (ficha.error) throw ficha.error;
      return { llenados: ['nombres', 'documento'], para_revisar: [], sin_datos: false, ficha: {} } as never;
    },
  };
  return { etiquetas, encolados, registrados, chatwoot, colas, ficha };
}

const ENCENDIDOS = { [INTERRUPTOR_CITA_AGENDADA_AGENDA_IA]: 'encendido', [INTERRUPTOR_LLENAR_FICHA_AGENDA_IA]: 'encendido' };

describe('efectos de una confirmación', () => {
  it('los dos interruptores nacen apagados; solo «encendido» enciende', () => {
    assert.deepEqual(interruptoresEfectosAgendaIa({}), { citaAgendada: false, llenarFicha: false });
    assert.deepEqual(interruptoresEfectosAgendaIa({ [INTERRUPTOR_CITA_AGENDADA_AGENDA_IA]: 'si', [INTERRUPTOR_LLENAR_FICHA_AGENDA_IA]: 'true' }), { citaAgendada: false, llenarFicha: false });
    assert.deepEqual(interruptoresEfectosAgendaIa({ [INTERRUPTOR_CITA_AGENDADA_AGENDA_IA]: ' Encendido ', [INTERRUPTOR_LLENAR_FICHA_AGENDA_IA]: 'encendido' }), { citaAgendada: true, llenarFicha: true });
  });

  it('apagados: no pone ninguna etiqueta ni encola nada', async () => {
    const d = dobles();
    const efectos = Object.assign(new EfectosConfirmacionAgendaIa(d.chatwoot, d.colas, d.ficha), { entorno: {} });
    assert.equal(efectos.onModuleInit(), true);
    assert.deepEqual([...d.registrados.keys()].sort(), [TRABAJO_CITA_AGENDADA_AGENDA_IA, TRABAJO_LLENAR_FICHA_AGENDA_IA].sort());
    assert.deepEqual(await efectos.alConfirmar({ cuentaId: randomUUID(), reservaId: randomUUID(), conversacionId: '412' }), { citaAgendada: 'apagado', llenarFicha: 'apagado' });
    assert.deepEqual([d.etiquetas, d.encolados], [[], []]);
  });

  it('cita-agendada: un delta en Chatwoot ([] → [cita-agendada]); si Chatwoot falla, un reintento en la cola con su llave; sin cola, fallida', async () => {
    const d = dobles();
    const efectos = Object.assign(new EfectosConfirmacionAgendaIa(d.chatwoot, d.colas, d.ficha), { entorno: { [INTERRUPTOR_CITA_AGENDADA_AGENDA_IA]: 'encendido' } });
    const reservaId = randomUUID();
    assert.deepEqual(await efectos.alConfirmar({ cuentaId: randomUUID(), reservaId, conversacionId: '412' }), { citaAgendada: 'puesta', llenarFicha: 'apagado' });
    assert.deepEqual(d.etiquetas, [{ conversacion: 412, quitar: [], poner: ['cita-agendada'] }]);

    d.chatwoot.falla = true;
    assert.equal((await efectos.alConfirmar({ cuentaId: randomUUID(), reservaId, conversacionId: '412' })).citaAgendada, 'reintento');
    assert.deepEqual(d.encolados, [
      { cola: 'integrations', tipo: TRABAJO_CITA_AGENDADA_AGENDA_IA, datos: { conversacionId: '412', reservaId }, idempotencia: llaveTrabajoAgendaIa(TRABAJO_CITA_AGENDADA_AGENDA_IA, reservaId) },
    ]);
    assert.ok(!d.encolados[0]!.idempotencia!.includes(':'), 'BullMQ no admite «:» en un id propio');
    // El trabajo reintenta lanzando mientras Chatwoot siga caído (la cola lo intenta hasta 5 veces)…
    await assert.rejects(efectos.trabajoCitaAgendada({ conversacionId: '412', reservaId }), /bulk_actions/);
    // …y la pone cuando vuelve.
    d.chatwoot.falla = false;
    assert.deepEqual(await efectos.trabajoCitaAgendada({ conversacionId: '412', reservaId }), { estado: 'hecho' });
    assert.equal(d.etiquetas.length, 2);
    assert.equal((await efectos.trabajoCitaAgendada({ conversacionId: 'abc', reservaId })).estado, 'omitido');

    d.chatwoot.falla = true;
    d.colas.activa = false;
    assert.equal((await efectos.alConfirmar({ cuentaId: randomUUID(), reservaId, conversacionId: '412' })).citaAgendada, 'fallida');
  });

  it('llenar-ficha: encola una vez por reserva; el trabajo corre la ficha sin sesión; una regla de la ficha no se reintenta; un fallo sí', async () => {
    const d = dobles();
    const efectos = Object.assign(new EfectosConfirmacionAgendaIa(d.chatwoot, d.colas, d.ficha), { entorno: { ...ENCENDIDOS } });
    const reservaId = randomUUID();
    assert.deepEqual(await efectos.alConfirmar({ cuentaId: randomUUID(), reservaId, conversacionId: '413' }), { citaAgendada: 'puesta', llenarFicha: 'encolada' });
    assert.deepEqual(d.encolados.map(x => [x.tipo, x.idempotencia]), [[TRABAJO_LLENAR_FICHA_AGENDA_IA, `agenda-ia-llenar-ficha-${reservaId}`]]);
    assert.deepEqual(await efectos.trabajoLlenarFicha({ conversacionId: '413', reservaId }), { estado: 'hecho', llenados: 2, paraRevisar: 0 });
    assert.deepEqual(d.ficha.llamadas, [[413, reservaId]]);

    d.ficha.error = new ErrorDatosFicha({ general: 'Esta conversación tiene la IA en pausa [EJEMPLO]' });
    assert.equal((await efectos.trabajoLlenarFicha({ conversacionId: '413', reservaId })).estado, 'omitido');
    d.ficha.error = new ErrorNoEncontrado('«Llenar con IA» está apagado');
    assert.equal((await efectos.trabajoLlenarFicha({ conversacionId: '413', reservaId })).estado, 'omitido');
    d.ficha.error = new Error('El agente de IA no responde');
    await assert.rejects(efectos.trabajoLlenarFicha({ conversacionId: '413', reservaId }), /no responde/);

    // Apagado entre encolar y ejecutar: no se llena.
    efectos.entorno = {};
    d.ficha.error = null;
    assert.equal((await efectos.trabajoLlenarFicha({ conversacionId: '413', reservaId })).estado, 'omitido');
    assert.equal(d.ficha.llamadas.length, 4);
    // Sin cola: no se encola (y se dice).
    efectos.entorno = { ...ENCENDIDOS };
    d.colas.activa = false;
    assert.equal((await efectos.alConfirmar({ cuentaId: randomUUID(), reservaId: randomUUID(), conversacionId: '414' })).llenarFicha, 'no_encolada');
  });

  it('de punta a punta: confirmar con los efectos de verdad pone cita-agendada una sola vez y el webhook de Chatwoot encola el Schedule a Meta', async () => {
    const d = dobles();
    const efectos = Object.assign(new EfectosConfirmacionAgendaIa(d.chatwoot, d.colas, d.ficha), { entorno: { [INTERRUPTOR_CITA_AGENDADA_AGENDA_IA]: 'encendido' } });
    const e = await escenario(efectos);
    const conversacionId = '4321';
    const r = await apartada(e.casos, b(MIERCOLES, '13:00'), conversacionId);
    assert.equal((await e.casos.confirmar({ ...r, perfil: COMPLETO })).ok, true);
    assert.equal((await e.casos.confirmar({ ...r, perfil: COMPLETO })).ok, true, 'repetida');
    // Los efectos no se esperan en la respuesta al agente: se deja correr la cola de microtareas.
    await new Promise(listo => setImmediate(listo));
    assert.deepEqual(d.etiquetas, [{ conversacion: 4321, quitar: [], poner: ['cita-agendada'] }], 'una sola vez');

    // Lo que Chatwoot 4.17.1 emite al aplicar el bulk_action: un `conversation_updated` con la etiqueta añadida. El cuerpo
    // no dice quién la puso (event_data_presenter.rb), así que el receptor la trata igual que la de una asesora.
    const secreto = 'secreto-webhook-de-prueba-d222';
    const entorno = {
      CRM_ACCIONES_ETIQUETA: 'encendido',
      CRM_CHATWOOT_WEBHOOK_SECRETO: secreto,
      CHATWOOT_CUENTA_ID: '1',
      CRM_ACCIONES_ETIQUETA_BANDEJAS: '4,6',
      CRM_META_CAPI: 'prueba',
    } as NodeJS.ProcessEnv;
    const ahora = new Date();
    const cuerpo = JSON.stringify({
      id: Number(conversacionId),
      inbox_id: 4,
      status: 'open',
      account: { id: 1, name: 'Negocio [EJEMPLO]' },
      updated_at: ahora.getTime() / 1000,
      event: 'conversation_updated',
      changed_attributes: [{ label_list: { previous_value: ['ia-agendando'], current_value: ['ia-agendando', 'cita-agendada'] } }],
    });
    const marca = String(Math.floor(ahora.getTime() / 1000));
    const firma = `sha256=${createHmac('sha256', secreto).update(`${marca}.${cuerpo}`).digest('hex')}`;
    // (096): el envío a Meta también lo enciende el panel (nace apagado).
    await pg.query(`UPDATE ajustes_cuenta SET meta_capi_activo = true WHERE cuenta_id = $1`, [e.cuentaId]);
    const receptor = new ReceptorWebhookChatwoot(baseConTransaccion(pg) as never, new RegistroReceptorEtiquetas());
    const resultado = await receptor.recibir({ cuerpoCrudo: cuerpo, marca, firma, entrega: randomUUID() }, ahora, entorno);
    assert.equal(resultado.procesado, true);
    assert.equal(resultado.metaCapi, 1, 'encola UN envío a Meta');
    const envio = (await pg.query<{ etiqueta: string; event_name: string; cuenta_id: string; modo: string }>(
      `SELECT etiqueta, event_name, cuenta_id, modo FROM meta_capi_envios WHERE chatwoot_conversacion_id = $1`,
      [Number(conversacionId)],
    )).rows;
    assert.deepEqual(envio, [{ etiqueta: 'cita-agendada', event_name: 'Schedule', cuenta_id: e.cuentaId, modo: 'prueba' }]);
    await pg.query(`UPDATE meta_capi_envios SET estado = 'omitido', terminado_en = now(), ultimo_error = 'fin de la prueba' WHERE estado = 'pendiente'`);
  });

  it('la respuesta tipada del caso es la del contrato (compila contra RespuestaConfirmarAgendaIa)', () => {
    const r: RespuestaConfirmarAgendaIa = { ok: false, motivo: 'no_apartada', estado: 'liberada', alternativas: [], faltan: [] };
    assert.deepEqual(erroresRespuestaConfirmarAgendaIa(r), []);
  });
});
