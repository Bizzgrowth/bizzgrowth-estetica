/**
 * R14 (batería de regresión, caso «memoria»): el cliente aparta un cupo, la conversación se corta y vuelve por OTRA
 * conversación (mismo teléfono: el mismo lead del CRM). Antes el agente le decía «no aparece ningún cupo apartado a tu
 * nombre» y le ofrecía apartar otro (duplicado), porque la reserva vivía en el estado de la conversación (Redis). Ahora la
 * reserva viva sale de la ficha del CRM, que es por persona. Con un CRM falso con la forma del contrato
 * (`FichaIa.reservas`); sin el modelo real.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PeticionApartarAgendaIa } from '../src/comun/contratos';
import { leerFicha, reservaDelCrm } from '../src/cerebro/ficha';
import { estadoInicial } from '../src/cerebro/estado';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, CONTEXTO, conversacion, crmFalso, herramienta, texto, type Paso } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'agenda', abuso: 'ninguno', ...extra }));

type Persona = { tipo: string; id: string };
const MARCELA = { tipo: 'lead' as const, id: '00000000-0000-4000-8000-000000000001' };
const OTRA = { tipo: 'lead' as const, id: '00000000-0000-4000-8000-000000000002' };
const RESERVA_1 = '11111111-1111-4111-8111-111111111111';

/**
 * El CRM con la forma del contrato: la ficha por persona y, en la que lee el agente, sus reservas vivas de CUALQUIER
 * conversación (apartadas o confirmadas, no liberadas). Las reservas se guardan con el lead que mandó el agente al apartar.
 */
function crmConReservas(inicial: Record<string, string>) {
  const base = crmFalso();
  const fichas = new Map<string, Record<string, { valor: string; fuente: string }>>();
  const deQuien = (p: Persona) => {
    const k = `${p.tipo}:${p.id}`;
    if (!fichas.has(k)) fichas.set(k, {});
    return fichas.get(k)!;
  };
  // lo que ella dio en otra conversación lo guarda el agente con fuente `cliente` (se le confirma); `crm` es lo que
  // registró el equipo (no se le pide ni se le hace confirmar: test/datos-de-la-asesora.test.ts).
  Object.assign(deQuien(MARCELA), Object.fromEntries(Object.entries(inicial).map(([k, v]) => [k, { valor: v, fuente: 'cliente' }])));
  const reservas: { id: string; leadId: string | null; conversacionId: string; inicio: string; servicio: string | null; estado: 'apartada' | 'confirmada' | 'liberada' }[] = [];
  const leidas: Persona[] = [];
  let n = 0;
  return Object.assign(base, {
    reservas,
    leidas,
    async fichaIa(persona: Persona) {
      leidas.push(persona);
      const vivas = reservas
        .filter((r) => persona.tipo === 'lead' && r.leadId === persona.id && (r.estado === 'apartada' || r.estado === 'confirmada'))
        .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio))
        .map((r) => ({ id: r.id, inicio: r.inicio, fin: r.inicio, estado: r.estado, servicio: r.servicio }));
      return { persona, campos: deQuien(persona), faltan: { apartar: [], traspaso: [] }, datosParaAgendarVersion: 1, reservas: vivas };
    },
    async actualizarFichaIa(p: { persona: Persona; campos: { campo: string; valor: string; fuente: string }[] }) {
      for (const c of p.campos) deQuien(p.persona)[c.campo] = { valor: c.valor, fuente: c.fuente };
      return { persona: p.persona, campos: deQuien(p.persona), faltan: { apartar: [], traspaso: [] }, datosParaAgendarVersion: 1, rechazados: [] };
    },
    async agendaIaApartar(p: PeticionApartarAgendaIa) {
      base.llamadas.apartar.push(p);
      const id = `${String(++n).repeat(8)}-0000-4000-8000-000000000000`;
      reservas.push({ id, leadId: p.leadId ?? null, conversacionId: p.conversacionId, inicio: p.inicio, servicio: p.servicio ?? null, estado: 'apartada' });
      return { ok: true as const, reservaId: id, inicio: p.inicio, fin: p.inicio, estado: 'apartada' as const };
    },
    async agendaIaLiberar(p: { reservaId: string }) {
      base.llamadas.liberar.push(p.reservaId);
      const r = reservas.find((x) => x.id === p.reservaId);
      if (r && r.estado === 'apartada') r.estado = 'liberada';
      return { ok: true, estado: 'liberada' as const };
    },
  });
}

const DATOS = { nombres: 'Marcela', apellidos: 'Rojas Díaz', tipoDocumento: 'CC', numeroDocumento: '1032454567', edad: '34' };
const estadoDe = (m: { role: string; content: unknown }[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content);
const vivasDe = (crm: ReturnType<typeof crmConReservas>, leadId: string) => crm.reservas.filter((r) => r.leadId === leadId && r.estado !== 'liberada');

/** Conversación 1: Marcela pide plan premium, ve horarios y aparta el primero. Devuelve la conversación (ya cortada). */
async function aparteEnLaPrimera(crm: ReturnType<typeof crmConReservas>) {
  const c1 = conversacion({ crm, exigirDatos: true });
  await c1.turno('hola, quiero una asesoría para plan premium', [
    herramienta(['buscar_servicio', { consulta: 'plan premium' }], ['ver_horarios', {}]),
    fin('Tengo estos espacios…', { afirmaciones: [{ tipo: 'horario', valor: 'opciones', fuente: 'ver_horarios' }] }),
  ]);
  await c1.turno('el primero', [herramienta(['apartar_horario', { opcion: 1, servicio: 'Plan premium (tercio superior)', eligioElla: true }]), fin('Te dejé apartado el cupo.', { afirmaCupoApartado: true })]);
  assert.equal(crm.llamadas.apartar.length, 1);
  assert.equal(vivasDe(crm, MARCELA.id).length, 1);
  return c1;
}

describe('R14 · memoria entre conversaciones', () => {
  it('lee las reservas vivas de la ficha; sin la lista (CRM anterior) no inventa nada', () => {
    const f = leerFicha({ campos: {}, faltan: null, reservas: [{ id: RESERVA_1, inicio: '2026-11-18T09:00:00-05:00', fin: '2026-11-18T09:30:00-05:00', estado: 'apartada', servicio: 'Plan premium' }, { id: 'x', inicio: 'nunca', estado: 'liberada' }] });
    assert.deepEqual(f?.reservas, [{ id: RESERVA_1, inicio: '2026-11-18T09:00:00-05:00', estado: 'apartada', servicio: 'Plan premium' }]);
    assert.equal(leerFicha({ campos: {} })?.reservas, undefined);
  });

  it('reservaDelCrm: adopta la viva, quita la que ya no lo está, respeta la cita confirmada y no toca la cita para otra persona', () => {
    const viva = { id: RESERVA_1, inicio: '2026-11-18T09:00:00-05:00', estado: 'apartada' as const, servicio: 'Plan premium' };
    // Conversación nueva: toma la del CRM, con su servicio.
    const e = estadoInicial();
    assert.equal(reservaDelCrm(e, { campos: {}, faltan: null, rechazados: [], reservas: [viva] }), true);
    assert.deepEqual(e.reserva, { id: RESERVA_1, inicio: viva.inicio });
    assert.equal(e.confirmada, false);
    assert.equal(e.servicio, 'Plan premium');
    // Confirmada en el CRM: la cita también.
    const c = estadoInicial();
    reservaDelCrm(c, { campos: {}, faltan: null, rechazados: [], reservas: [{ ...viva, estado: 'confirmada' }] });
    assert.equal(c.confirmada, true);
    // La que recuerda esta conversación ya no está viva (se cambió desde otra): se quita y se toma la viva.
    const s = estadoInicial();
    s.reserva = { id: '22222222-2222-4222-8222-222222222222', inicio: '2026-11-17T10:00:00-05:00' };
    s.entregadaAAsesora = true;
    reservaDelCrm(s, { campos: {}, faltan: null, rechazados: [], reservas: [viva] });
    assert.deepEqual(s.reserva, { id: RESERVA_1, inicio: viva.inicio });
    assert.equal(s.entregadaAAsesora, false);
    // Ninguna viva: queda sin cupo.
    const v = estadoInicial();
    v.reserva = { id: RESERVA_1, inicio: viva.inicio };
    reservaDelCrm(v, { campos: {}, faltan: null, rechazados: [], reservas: [] });
    assert.equal(v.reserva, null);
    // Cita para otra persona (la reserva es del beneficiario) o CRM sin la lista: no se toca.
    const o = estadoInicial();
    o.paraOtraPersona = true;
    o.reserva = { id: '33333333-3333-4333-8333-333333333333', inicio: viva.inicio };
    assert.equal(reservaDelCrm(o, { campos: {}, faltan: null, rechazados: [], reservas: [] }), false);
    assert.equal(o.reserva?.id, '33333333-3333-4333-8333-333333333333');
    const sin = estadoInicial();
    assert.equal(reservaDelCrm(sin, { campos: {}, faltan: null, rechazados: [] }), false);
    assert.equal(reservaDelCrm(sin, null), false);
    assert.equal(sin.reserva, null);
  });
});
