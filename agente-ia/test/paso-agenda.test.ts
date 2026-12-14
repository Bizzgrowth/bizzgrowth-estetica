import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PASOS_AGENDA } from '../src/comun/contratos';
import { FLAG_APARTADA, PREFIJO_RESERVA } from '../src/motor/agenda-ia';
import {
  FLAG_AGENDA,
  FLAG_AGENDA_COMPLETA,
  FLAG_AGENDA_EN_CURSO,
  FLAG_AGENDA_TRASPASADA,
  FLAG_OFRECIO_AGENDAR,
  MOTIVO_AGENDA_MENOS_2H,
  MOTIVO_GESTION_CITA,
  MOTIVO_PAGO,
  PREFIJO_PREGUNTA_AGENDA,
} from '../src/motor/reglas';
import { atributosConversacion, pasoAgendaDe, PREFIJO_INTERES } from '../src/turnos/decidir';

/**
 * PIPELINE-AUTO («Sí, que el agente lo publique»): el paso de la agenda que
 * el agente escribe en el atributo `paso_agenda` de Chatwoot. Los flags son los que dejan las reglas del motor en cada
 * paso (los mismos nombres que exportan `motor/reglas.ts` y `motor/agenda-ia.ts`); el recorrido de punta a punta, con
 * PostgreSQL y el motor de verdad, está en `v08-agente.test.ts` («PIPELINE-AUTO · atributo paso_agenda»).
 *
 * Datos inventados.
 */

describe('PIPELINE-AUTO · pasoAgendaDe (flags de los turnos, del más viejo al más nuevo)', () => {
  it('sin nada de la agenda: null (un saludo, una pregunta de horario)', () => {
    assert.equal(pasoAgendaDe([]), null);
    assert.equal(pasoAgendaDe([['saludo'], ['horario'], null, undefined]), null);
  });

  it('interes: pregunta por un servicio o la agenda empezó, sin día ni hora', () => {
    assert.equal(pasoAgendaDe([[`${PREFIJO_INTERES}plan-premium-estandar`]]), 'interes');
    assert.equal(pasoAgendaDe([['servicio']]), 'interes');
    assert.equal(pasoAgendaDe([[FLAG_AGENDA, FLAG_AGENDA_EN_CURSO, `${PREFIJO_PREGUNTA_AGENDA}dia_hora`]]), 'interes');
    assert.equal(pasoAgendaDe([[FLAG_AGENDA, 'agenda:dia=el martes']]), 'interes', 'solo el día');
  });

  it('POR CONFIRMAR: que el agente ofrezca agendar no es interés de ella', () => {
    assert.equal(pasoAgendaDe([[FLAG_OFRECIO_AGENDAR]]), null);
  });

  it('dia_hora: dio el día y la hora, aunque sea en turnos distintos de la misma agenda', () => {
    assert.equal(pasoAgendaDe([[FLAG_AGENDA, 'agenda:dia=el martes', 'agenda:hora=a las 3 pm']]), 'dia_hora');
    assert.equal(pasoAgendaDe([[FLAG_AGENDA, 'agenda:dia=el martes'], [FLAG_AGENDA, 'agenda:hora=en la tarde']]), 'dia_hora');
  });

  it('datos: agenda completa, o traspasada con la hora (a menos de 2 h); traspasada sin la hora sigue en interes', () => {
    assert.equal(pasoAgendaDe([[FLAG_AGENDA, FLAG_AGENDA_COMPLETA, 'agenda:dia=el martes', 'agenda:hora=en la tarde']]), 'datos');
    assert.equal(pasoAgendaDe([[FLAG_AGENDA, FLAG_AGENDA_TRASPASADA, MOTIVO_AGENDA_MENOS_2H, 'agenda:hora=en 1 hora']]), 'datos');
    assert.equal(pasoAgendaDe([[FLAG_AGENDA, FLAG_AGENDA_TRASPASADA, 'agenda_ia:sin_franjas']]), 'interes');
  });

  it('pago: el paso del pago o del abono', () => {
    assert.equal(pasoAgendaDe([[MOTIVO_PAGO]]), 'pago');
  });

  it('cita: solo cuando la agenda de la IA apartó un cupo', () => {
    assert.equal(pasoAgendaDe([[FLAG_AGENDA, FLAG_AGENDA_COMPLETA, FLAG_APARTADA, `${PREFIJO_RESERVA}r1`]]), 'cita');
  });

  it('pedir reprogramar o cancelar una cita que ya tiene (gestion_cita) no sube a cita', () => {
    assert.equal(pasoAgendaDe([[MOTIVO_GESTION_CITA]]), null);
    assert.equal(pasoAgendaDe([[`${PREFIJO_INTERES}plan-premium-estandar`], [MOTIVO_GESTION_CITA]]), 'interes');
  });

  it('nunca retrocede: lo más avanzado al que llegó, aunque después solo pregunte por un servicio', () => {
    assert.equal(pasoAgendaDe([[MOTIVO_PAGO], [`${PREFIJO_INTERES}labios`], ['saludo']]), 'pago');
    assert.equal(pasoAgendaDe([[FLAG_AGENDA_COMPLETA], [FLAG_AGENDA, `${PREFIJO_PREGUNTA_AGENDA}servicio`]]), 'datos');
  });

  it('el día de una agenda ya completada no se suma a la hora de la siguiente', () => {
    const turnos = [[FLAG_AGENDA, 'agenda:dia=el martes', FLAG_AGENDA_TRASPASADA], [FLAG_AGENDA, 'agenda:hora=en la tarde']];
    assert.equal(pasoAgendaDe(turnos), 'interes');
  });

  it('cada paso es un valor de PASOS_AGENDA, en su orden', () => {
    assert.deepEqual([...PASOS_AGENDA], ['interes', 'dia_hora', 'datos', 'pago', 'cita']);
  });
});

describe('PIPELINE-AUTO · atributosConversacion con paso_agenda', () => {
  it('con paso, va en el atributo; sin paso, no se escribe (ni se borra)', () => {
    assert.deepEqual(atributosConversacion({ tipo: 'lead', id: 'abc' }, 'aceptado', null, [], 'pago'), {
      tipo_contacto: 'Lead',
      consentimiento_datos: 'aceptado',
      paso_agenda: 'pago',
    });
    assert.ok(!('paso_agenda' in atributosConversacion({ tipo: 'lead', id: 'abc' }, 'aceptado', null, [], null)));
    assert.ok(!('paso_agenda' in atributosConversacion({ tipo: 'lead', id: 'abc' }, 'aceptado', null)));
  });

  it('un valor fuera de PASOS_AGENDA no se escribe', () => {
    assert.ok(!('paso_agenda' in atributosConversacion({ tipo: 'lead', id: 'abc' }, 'aceptado', null, [], 'otro' as never)));
  });
});
