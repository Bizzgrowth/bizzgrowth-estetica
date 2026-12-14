/**
 * (sandbox, conversación 258): al volver a ofrecer horarios («para mañana en la tarde» tras la primera
 * oferta), el turno no llevaba `agenda_ia:agendando`. Si el modelo marcaba `agendar`, salían la nota «…pasa la
 * conversación al equipo» y `agenda-asesora` mientras la IA seguía agendando. Todo sintético; reloj del motor: lunes
 * 10:00 en la ciudad del negocio (INICIO_MS).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FLAG_IA_AGENDANDO, ETIQUETA_IA_AGENDANDO, ETIQUETA_AGENDA_ASESORA } from '../src/motor/agenda-ia';
import { etiquetasDelPaso } from '../src/turnos/decidir';
import { correr, dobleAgendaIa, franjasDeLaSemana } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const ofrecidas = (flags: readonly string[]) => flags.filter((f) => f.startsWith('agenda_ia:ofrecida='));

describe('toda oferta de la Agenda de la IA lleva la marca «la IA está agendando»', () => {
  it('la primera oferta y la nueva (por día y franja) la llevan; la etiqueta de una marca «agendar» es ia-agendando', async () => {
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => new Date(INICIO_MS) });
    const { salidas, m } = await correr([{ texto: 'hola, quiero agendar una asesoría' }, { texto: 'mejor el jueves en la tarde' }], { crmExtra: doble.crm });
    try {
      for (const [i, s] of salidas.entries()) {
        assert.ok(ofrecidas(s.flags).length > 0, `turno ${i + 1} sin oferta: ${s.flags.join(', ')}`);
        assert.ok(s.flags.includes(FLAG_IA_AGENDANDO), `turno ${i + 1}: ${s.flags.join(', ')}`);
        const etiquetas = etiquetasDelPaso('agendar', s.flags);
        assert.ok(etiquetas.includes(ETIQUETA_IA_AGENDANDO) && !etiquetas.includes(ETIQUETA_AGENDA_ASESORA), etiquetas.join(', '));
      }
      assert.ok(salidas[0]!.flags.includes('cita_sin_reserva'));
      assert.ok(!salidas[1]!.flags.includes('cita_sin_reserva'), 'cita_sin_reserva solo en la primera oferta');
      assert.deepEqual(salidas.flatMap((s) => s.notas), [], 'sin nota al equipo mientras la IA agenda');
    } finally {
      await m.cerrar();
    }
  });
});
