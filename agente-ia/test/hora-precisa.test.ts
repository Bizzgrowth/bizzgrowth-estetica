/**
 * de PENDIENTES.md (sandbox): «el martes en la tarde me sirve, pero prefiero que sea después de las 3»
 * ofrecía martes 12:00 y 2:00 p. m., porque solo se guardaba la primera hora dicha («en la tarde»). Ahora gana la más
 * precisa (rango > hora exacta > parte del día) y ninguna hora queda en el texto con que se busca el día. Lo mismo con el
 * día (producción): una fecha con número gana sobre «mañana», y un día negado no se pide. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { datosDeAgenda } from '../src/motor/reglas';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

describe('la hora más precisa del mensaje', () => {
  it('rango sobre parte del día (el caso del sandbox)', () => {
    const d = datosDeAgenda('Sí, el martes en la tarde me sirve, pero prefiero que sea después de las 3');
    assert.equal(d.hora, 'despues de las 3');
    assert.equal(d.dia, 'el martes');
  });

  it('hora exacta sobre parte del día', () => {
    assert.equal(datosDeAgenda('mañana en la tarde a las 3').hora, 'a las 3');
    assert.equal(datosDeAgenda('mañana en la tarde a las 3').dia, 'manana');
    assert.equal(datosDeAgenda('el viernes por la mañana tipo 10').hora, 'tipo 10');
  });

  it('«en la mañana» no se toma por el día «mañana» cuando gana otra hora', () => {
    const d = datosDeAgenda('en la mañana antes de las 10');
    assert.equal(d.hora, 'antes de las 10');
    assert.equal(d.dia, null);
  });

  it('sin competencia, lo de siempre', () => {
    assert.equal(datosDeAgenda('el viernes en la mañana').hora, 'en la manana');
    assert.equal(datosDeAgenda('el viernes en la mañana').dia, 'el viernes');
    assert.equal(datosDeAgenda('a las 4 pm').hora, 'a las 4 pm');
    assert.equal(datosDeAgenda('quiero agendar').hora, null);
  });
});

describe('el día más preciso del mensaje (producción, reserva: «Mañana el 17 o 18 de noviembre»)', () => {
  it('una fecha con número gana sobre «mañana»', () => {
    assert.equal(datosDeAgenda('Mañana el 17 o 18de noviembre').dia, 'el 17');
    assert.equal(datosDeAgenda('mañana 17 de noviembre').dia, '17 de noviembre');
  });

  it('un día de la semana gana sobre «hoy» o «mañana»', () => {
    assert.equal(datosDeAgenda('mañana no sé, mejor el viernes').dia, 'el viernes');
  });

  it('un día negado no es el pedido', () => {
    assert.equal(datosDeAgenda('el viernes no puedo, mejor el sábado').dia, 'el sabado');
    assert.equal(datosDeAgenda('hoy no, mañana sí').dia, 'manana');
    assert.equal(datosDeAgenda('no puedo el lunes, el martes sí').dia, 'el martes');
    assert.equal(datosDeAgenda('el viernes no puedo').dia, null);
  });

  it('sin competencia, lo de siempre', () => {
    assert.equal(datosDeAgenda('para mañana').dia, 'manana');
    assert.equal(datosDeAgenda('el jueves a las 3').dia, 'el jueves');
    assert.equal(datosDeAgenda('pasado mañana en la tarde').dia, 'pasado manana');
  });
});

describe('el motor completo respeta «después de las 3» aunque diga «en la tarde»', () => {
  it('la oferta solo trae franjas desde las 3 p. m.', async () => {
    const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 14), ahora: () => new Date(INICIO_MS) });
    const { salidas, m } = await correr([{ texto: 'Hola, quiero agendar una asesoría de plan premium el martes en la tarde, pero después de las 3' }], { crmExtra: doble.crm });
    try {
      const ofrecidas = salidas[0]!.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
      assert.ok(ofrecidas.length > 0, leido(salidas[0]!));
      for (const o of ofrecidas) assert.ok(Number(o.slice(11, 13)) >= 15, `ofreció ${o}: ${leido(salidas[0]!)}`);
    } finally {
      await m.cerrar();
    }
  });
});
