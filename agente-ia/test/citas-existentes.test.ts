/**
 *: la IA reconoce la cita que ya tiene la
 * cliente, la cancela o la mueve por el chat contra el CRM, y solo cuando no
 * se puede por aquí pasa a una persona con la nota. Con un CRM sin esas rutas, como antes (pasar_a_asesora).
 * Modelo con guion y CRM falso: nada sale a la red. Datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PeticionCancelarAgendaIa, PeticionCitasAgendaIa, PeticionReagendarAgendaIa, RespuestaCancelarAgendaIa, RespuestaCitasAgendaIa, RespuestaReagendarAgendaIa } from '../src/comun/contratos';
import { HERRAMIENTAS_CEREBRO, HERRAMIENTAS_DE_LECTURA } from '../src/cerebro/herramientas';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { conversacion, crmFalso, FRANJAS, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo =>
  texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));
const estadoDe = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content ?? '');
const PLAN_PREMIUM = 'Plan premium (tercio superior)';
const DATOS = { nombres: 'Marcela', apellidos: 'Rodríguez Acosta', tipoDocumento: 'CC', numeroDocumento: '1099000101', edad: 70 };

/** El CRM falso de siempre, con las rutas de. */
function crmConCitas(opciones: { cancelar?: RespuestaCancelarAgendaIa['ok'] | 'sin_respuesta'; reagendar?: 'ok' | 'horario_ocupado' | 'dentro_del_margen'; citas?: RespuestaCitasAgendaIa['citas'] } = {}) {
  const base = crmFalso();
  const p200 = { citas: [] as PeticionCitasAgendaIa[], cancelar: [] as PeticionCancelarAgendaIa[], reagendar: [] as PeticionReagendarAgendaIa[] };
  return Object.assign(base, {
    p200,
    async agendaIaCitas(p: PeticionCitasAgendaIa): Promise<RespuestaCitasAgendaIa> {
      p200.citas.push(p);
      return { activa: true, citas: opciones.citas ?? [] };
    },
    async agendaIaCancelar(p: PeticionCancelarAgendaIa): Promise<RespuestaCancelarAgendaIa> {
      p200.cancelar.push(p);
      if (opciones.cancelar === 'sin_respuesta') return { ok: false, motivo: 'agenda_apagada', estado: 'confirmada' };
      return { ok: true, reservaId: p.reservaId, estado: 'liberada' };
    },
    async agendaIaReagendar(p: PeticionReagendarAgendaIa): Promise<RespuestaReagendarAgendaIa> {
      p200.reagendar.push(p);
      if (opciones.reagendar === 'horario_ocupado') return { ok: false, motivo: 'horario_ocupado', alternativas: [FRANJAS[3]!] };
      if (opciones.reagendar === 'dentro_del_margen') return { ok: false, motivo: 'dentro_del_margen', alternativas: [] };
      const nueva = base.llamadas.apartar.at(-1)!;
      return { ok: true, reservaId: `reserva-${base.llamadas.apartar.length}`, inicio: nueva.inicio, fin: nueva.inicio, estado: 'confirmada', anteriorId: p.reservaId };
    },
  });
}

/** Una conversación con la cita ya confirmada por la IA (la primera opción). */
async function conCitaConfirmada(crm: ReturnType<typeof crmConCitas>) {
  const conv = conversacion({ iaConfirma: true, crm: crm as never });
  await conv.turno('quiero plan premium, qué horarios hay', [herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]), json('Opciones…', { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] })]);
  await conv.turno('la primera, soy Marcela Rodríguez Acosta cc 1099000101, 70 años', [herramienta(['registrar_datos', DATOS], ['apartar_horario', { opcion: 1, servicio: PLAN_PREMIUM, eligioElla: true }]), json('Te dejé apartado el cupo.', { afirmaCupoApartado: true })]);
  const c = await conv.turno('sí, confírmala', [herramienta(['confirmar_cita', {}]), json('Tu cita quedó confirmada.', { afirmaCitaConfirmada: true })]);
  assert.equal(c.r!.estado.confirmada, true);
  return conv;
}

describe('la herramienta ver_mi_cita', () => {
  it('existe, es de lectura y dice cuándo, con quién y si se puede cambiar por aquí (sin datos de ella)', async () => {
    assert.ok(HERRAMIENTAS_CEREBRO.some((h) => h.function.name === 'ver_mi_cita'));
    assert.ok(HERRAMIENTAS_DE_LECTURA.has('ver_mi_cita'));
    const crm = crmConCitas({
      citas: [
        { id: 'reserva:11111111-1111-4111-8111-111111111111', reservaId: '11111111-1111-4111-8111-111111111111', inicio: FRANJAS[1]!.inicio, fin: FRANJAS[1]!.fin, servicio: PLAN_PREMIUM, profesional: '[EJEMPLO] Prof. Agenda', gestionable: true, motivoNoGestionable: null },
        { id: 'reserva:22222222-2222-4222-8222-222222222222', reservaId: null, inicio: FRANJAS[3]!.inicio, fin: FRANJAS[3]!.fin, servicio: null, profesional: null, gestionable: false, motivoNoGestionable: 'dentro_del_margen' },
      ],
    });
    const conv = conversacion({ iaConfirma: true, crm: crm as never });
    const t = await conv.turno('¿cuándo tengo mi cita?', [herramienta(['ver_mi_cita', {}]), json('Tienes dos citas…')]);
    const r = resultadoDe(t.modelo.vistas, 'ver_mi_cita') as { citas: { cita: number; sePuedeCambiarPorAqui: boolean; porQueNo?: string; con?: string }[] };
    assert.deepEqual(r.citas.map((c) => [c.cita, c.sePuedeCambiarPorAqui, Boolean(c.porQueNo)]), [[1, true, false], [2, false, true]]);
    assert.equal(r.citas[0]!.con, '[EJEMPLO] Prof. Agenda');
    // La que se puede cambiar queda como su cita del ESTADO (confirmada), para cancelarla o moverla.
    assert.deepEqual([t.r!.estado.reserva?.id, t.r!.estado.confirmada], ['11111111-1111-4111-8111-111111111111', true]);
    assert.deepEqual(crm.p200.citas[0], { conversacionId: '4242', leadId: '00000000-0000-4000-8000-000000000001', clienteId: null });
  });
});

describe('cancelar una cita confirmada por el chat', () => {
  it('liberar_horario la cancela en el CRM y deja nota al equipo', async () => {
    const crm = crmConCitas();
    const conv = await conCitaConfirmada(crm);
    const t = await conv.turno('ya no puedo ir, cancélame la cita', [herramienta(['liberar_horario', {}]), json('Listo, tu cita quedó cancelada.', { tema: 'agenda' })]);
    assert.equal(resultadoDe(t.modelo.vistas, 'liberar_horario')!['ok'], true);
    assert.equal(crm.p200.cancelar.length, 1);
    assert.equal(crm.p200.cancelar[0]!.reservaId, 'reserva-1');
    assert.equal(crm.llamadas.liberar.length, 0, 'no usa liberar (es para lo apartado)');
    assert.deepEqual([t.r!.estado.confirmada, t.r!.estado.reserva], [false, null]);
    assert.match(t.r!.nota ?? '', /canceló por el chat su cita.*Agenda de la IA/);
  });

  it('si el CRM no la puede cancelar, sigue confirmada y la indicación es pasarla a una persona', async () => {
    const crm = crmConCitas({ cancelar: 'sin_respuesta' });
    const conv = await conCitaConfirmada(crm);
    const t = await conv.turno('cancélala por favor', [
      herramienta(['liberar_horario', {}]),
      herramienta(['pasar_a_asesora', { motivo: 'cambio_cita', resumen: 'Quiere cancelar su cita confirmada.' }]),
      json('Dejé tu pedido con el equipo para cancelarla.', { afirmaNota: true }),
    ]);
    const r = resultadoDe(t.modelo.vistas, 'liberar_horario')!;
    assert.equal(r['ok'], false);
    assert.match(String(r['motivo']), /sigue confirmada.*pasar_a_asesora con motivo cambio_cita/);
    assert.equal(t.r!.estado.confirmada, true);
    assert.equal(t.r!.motivo, 'gestion_cita');
  });
});

describe('mover una cita confirmada', () => {
  it('apartar_horario con la cita confirmada aparta la nueva y pide al CRM moverla; su cita del ESTADO pasa a la nueva', async () => {
    const crm = crmConCitas();
    const conv = await conCitaConfirmada(crm);
    let estado = '';
    const t = await conv.turno('me salió un viaje, muévela para la segunda opción', [
      (m) => {
        estado = estadoDe(m);
        return herramienta(['apartar_horario', { opcion: 2, servicio: PLAN_PREMIUM, eligioElla: true }]);
      },
      json('Listo, tu cita quedó movida.', { afirmaCitaConfirmada: true }),
    ]);
    assert.match(estado, /si quiere moverla, ver_horarios y apartar_horario/);
    const r = resultadoDe(t.modelo.vistas, 'apartar_horario')!;
    assert.equal(r['ok'], true, JSON.stringify(r));
    assert.equal(crm.llamadas.apartar.length, 2, 'apartó la nueva');
    assert.deepEqual(crm.p200.reagendar.map((p) => [p.reservaId, p.nuevaReservaId]), [['reserva-1', 'reserva-2']]);
    assert.equal(crm.llamadas.liberar.length, 0, 'la anterior la suelta el CRM, no el agente');
    assert.deepEqual([t.r!.estado.reserva?.id, t.r!.estado.confirmada], ['reserva-2', true]);
    assert.match(t.r!.nota ?? '', /movió por el chat su cita/);
  });

  it('si la hora nueva se ocupó, su cita sigue igual, la nueva se suelta y van otras opciones', async () => {
    const crm = crmConCitas({ reagendar: 'horario_ocupado' });
    const conv = await conCitaConfirmada(crm);
    const t = await conv.turno('muévela para la segunda', [herramienta(['apartar_horario', { opcion: 2, servicio: PLAN_PREMIUM, eligioElla: true }]), json('Esa hora se ocupó; tengo estas…')]);
    const r = resultadoDe(t.modelo.vistas, 'apartar_horario')!;
    assert.equal(r['ok'], false);
    assert.match(String(r['motivo']), /sigue como estaba/);
    assert.deepEqual(crm.llamadas.liberar, ['reserva-2']);
    assert.deepEqual([t.r!.estado.reserva?.id, t.r!.estado.confirmada], ['reserva-1', true]);
  });

  it('si no se puede por aquí (muy cerca de la cita), sigue igual y la indicación es pasarla a una persona', async () => {
    const crm = crmConCitas({ reagendar: 'dentro_del_margen' });
    const conv = await conCitaConfirmada(crm);
    const t = await conv.turno('muévela para la segunda', [
      herramienta(['apartar_horario', { opcion: 2, servicio: PLAN_PREMIUM, eligioElla: true }]),
      herramienta(['pasar_a_asesora', { motivo: 'cambio_cita', resumen: 'Quiere mover su cita a otro día.' }]),
      json('Dejé tu pedido con el equipo.', { afirmaNota: true }),
    ]);
    assert.match(String(resultadoDe(t.modelo.vistas, 'apartar_horario')!['nota']), /pasar_a_asesora con motivo cambio_cita/);
    assert.equal(t.r!.estado.reserva?.id, 'reserva-1');
    assert.equal(t.r!.motivo, 'gestion_cita');
  });
});
