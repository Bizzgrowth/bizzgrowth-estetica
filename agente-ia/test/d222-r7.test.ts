/**
 * el cierre «¿Cuál de los horarios prefieres?» quita solo la oferta de agendar
 * (O1) y el seguimiento con la cita a menos de 2 h libera la reserva vieja al mandar la oferta nueva (O2). Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { conCierreDeLosHorarios } from '../src/llm/agente-llm';
import { TEXTO_CUAL_DE_LOS_HORARIOS } from '../src/motor/agenda-ia';
import { enZonaNegocio, relojAgenda } from '../src/motor/agenda-tiempo';
import { enHorarioDeSeguimiento, Seguimiento } from '../src/turnos/seguimiento';
import { correr, dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';

const QUIERE = 'quiero agendar una asesoría de plan premium';
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';

describe('O1: el cierre de los horarios quita solo la oferta de agendar', () => {
  const agenda = { enCurso: true, ofrecidasIa: ['2026-10-27T12:00:00-05:00'], ultimaPregunta: 'franja' } as never;
  const r = (texto: string, motivo: string | null = null) =>
    ({ texto, escalar: false, motivo, flags: [] as string[], voz: null, redactadoPor: 'modelo', historial: [{ rol: 'user', texto: '[pregunta]' }, { rol: 'assistant', texto }] }) as never;
  const sale = (texto: string, pregunta = '¿cuánto cuesta?', motivo: string | null = null) =>
    conCierreDeLosHorarios({ agenda, texto: pregunta }, r(texto, motivo)) as unknown as { texto: string; historial: { texto: string }[] | null; redactadoPor: string };
  it('la oferta sola: se cambia por el cierre y el historial recibe lo mismo', () => {
    const o = sale('La asesoría cuesta $300.000 y se abona al servicio. ¿Te ayudo a agendar tu asesoría?');
    assert.equal(o.texto, `La asesoría cuesta $300.000 y se abona al servicio. ${TEXTO_CUAL_DE_LOS_HORARIOS}`);
    assert.equal(o.historial?.at(-1)?.texto, o.texto, 'el turno sigue en la memoria del modelo');
    assert.equal(o.redactadoPor, 'modelo');
  });
  it('otra pregunta del modelo se conserva (y sin el cierre)', () => {
    assert.equal(sale('Claro. ¿Quieres agendar? ¿Prefieres en la mañana o en la tarde?').texto, 'Claro. ¿Prefieres en la mañana o en la tarde?');
  });
  it('sin texto suelto: «te ayudo a agendar…; dime cuál prefieres» → «Dime cuál prefieres.»', () => {
    assert.equal(sale('Te ayudo a agendar tu asesoría; dime cuál prefieres.').texto, 'Dime cuál prefieres.');
  });
  it('la ambivalencia («no sé si quieres agendar hoy o pensarlo») no es una oferta: no se toca', () => {
    assert.equal(sale('No sé si quieres agendar hoy o pensarlo. ¿Te parece?').texto, 'No sé si quieres agendar hoy o pensarlo. ¿Te parece?');
  });
  it('con salud de por medio no se toca (el mensaje, el motivo de salud o los flags salud:)', () => {
    const t = 'Eso lo revisa el profesional en la asesoría. ¿Quieres agendar tu asesoría? ¿Estás tomando algún medicamento?';
    assert.equal(sale(t, '¿puedo hacerlo si estoy lactando?').texto, t);
    assert.equal(sale(t, '¿y eso?', 'especializado').texto, t);
    const conFlag = conCierreDeLosHorarios({ agenda, texto: '¿y eso?' }, { ...(r(t) as object), flags: ['sensible:medicamento'] } as never) as unknown as { texto: string };
    assert.equal(conFlag.texto, t);
  });
});

describe('O2: con la cita a menos de 2 h, la oferta nueva libera la reserva vieja', () => {
  type Db = { query: (s: string, p?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
  it('«Ese espacio ya no se puede confirmar 🌸 Si quieres, te agendo en otro: …» y liberar(reserva vieja)', async () => {
    const AHORA_R = new Date(Date.now() + 5 * 3_600_000);
    const hoy = enZonaNegocio(AHORA_R).fecha;
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana(hoy, 30), ahora: () => AHORA_R });
    const { m } = await correr([QUIERE, 'la tercera', DATOS].map((texto) => ({ texto, inboxId: '4' })), {
      crmExtra: doble.crm,
      antes: () => {
        relojAgenda.ahora = () => AHORA_R;
      },
    });
    try {
      const db = m.db as unknown as Db;
      await db.query(`UPDATE turnos SET recibido_en = recibido_en - interval '3 hours', terminado_en = terminado_en - interval '3 hours'`);
      const vieja = [...doble.apartadas.values()].find((x) => x.ok);
      assert.ok(vieja?.ok);
      // Desde una hora antes de la cita (ya no se puede confirmar: margen de 2 h), la primera media hora en horario de chat.
      let ahora = new Date(Date.parse(vieja.inicio) - 3_600_000);
      while (!enHorarioDeSeguimiento(ahora)) ahora = new Date(ahora.getTime() + 30 * 60_000);
      const enviados: string[] = [];
      let id = 96_000;
      const cw = {
        async conversacion() {
          return { estado: 'pending', asignada: null, recientes: [{ id: '1', saliente: false, privado: false, remitenteTipo: 'contact', remitenteId: '9' }, { id: '2', saliente: true, privado: false, remitenteTipo: 'agent_bot', remitenteId: '1' }], etiquetas: ['ia-agendando'] };
        },
        async leerMensajes() {
          return null;
        },
        async enviar(_c: string, t: string) {
          enviados.push(t);
          return String((id += 1));
        },
        async sumarEtiquetas() {},
        async nota() {},
        async conversacionCruda() {
          return { inbox_id: 4, meta: { sender: { id: 9000, phone_number: '+573000000000', name: 'X' } } };
        },
      };
      const crm = { async pausa() { return { global: false, cuenta: false, canal: false }; }, agendaIaFranjas: doble.crm.agendaIaFranjas, agendaIaLiberar: doble.crm.agendaIaLiberar };
      const s = new Seguimiento(db as never, { seguimiento: 'apagado', seguimientoAgenda: 'encendido', seguimientoBandejas: [4] } as never, cw as never, crm as never);
      const r = await s.vueltaAgenda(ahora);
      assert.equal(r.enviados, 1, `${JSON.stringify(r)} a las ${ahora.toISOString()}`);
      assert.match(enviados[0]!, /^Ese espacio ya no se puede confirmar 🌸 Si quieres, te agendo en otro: Tengo estos/, enviados[0]);
      assert.ok(doble.llamadas.some((l) => l.ruta === 'liberar'), 'libera la reserva vieja');
      assert.equal(doble.estados.get(vieja.reservaId!), 'liberada');
    } finally {
      relojAgenda.ahora = () => new Date();
      await m.cerrar();
    }
  });
});
