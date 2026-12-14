/**
 * (PENDIENTES.md a): cómo se leen días, horas, elecciones y tratamientos. Cada
 * hallazgo reproducido por la auditoría independiente queda aquí como prueba. Causa común de los críticos: una hora, un
 * día o una opción que el cliente NIEGA se tomaba como lo que pidió. Todo sintético.
 *
 * Reloj de las pruebas del motor: lunes, 10:00 en la ciudad del negocio (INICIO_MS). «Mañana» = martes 27.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clausulas, eleccionEntreOfrecidas, rangoDeHora } from '../src/motor/agenda-ia';
import { resolverDia, resolverHora } from '../src/motor/agenda-tiempo';
import { datosDeAgenda, instanteSolicitado, negadoDeAgenda } from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { tratamientosEn } from '../src/conocimiento/clasificar';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const TRES = ['2026-10-27T08:00:00-05:00', '2026-10-27T10:00:00-05:00', '2026-10-27T12:00:00-05:00'];
/** Como el motor: la hora y el día que se extraen del mensaje (`datosDeAgenda`). */
const elegir = (texto: string, ofrecidas = TRES) => {
  const d = datosDeAgenda(texto);
  return eleccionEntreOfrecidas(normalizar(texto), ofrecidas, resolverDia(d.dia, new Date(INICIO_MS)), resolverHora(d.hora));
};
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => new Date(INICIO_MS) });
const QUIERE = 'Hola, quiero agendar una asesoría de plan premium para mañana';
const apartadas = (d: ReturnType<typeof conAgenda>) => d.llamadas.filter((l) => l.ruta === 'apartar').map((l) => (l.cuerpo as { inicio: string }).inicio);

describe('cláusulas: lo que pide frente a lo que niega', () => {
  it('marca las cláusulas que niegan o dicen que está ocupada; «¿por qué … no?» no niega', () => {
    const c = (t: string) => clausulas(normalizar(t)).map((x) => `${x.negada ? '-' : '+'}${x.texto}`);
    assert.deepEqual(c('la primera no, la segunda'), ['-la primera no', '+la segunda']);
    assert.deepEqual(c('no a las 8 sino a las 10'), ['-no a las 8', '+a las 10']);
    assert.deepEqual(c('a la 1 tengo almuerzo'), ['-a la 1 tengo almuerzo']);
    assert.deepEqual(c('¿por qué el lunes no?'), ['+¿por que el lunes no']);
    assert.deepEqual(c('no hay problema, el viernes'), ['+no hay problema', '+el viernes']);
    // termina de estar ocupada a esa hora = libre desde esa hora.
    assert.deepEqual(c('salgo del trabajo a las 5'), ['+salgo del trabajo despues de las 5']);
  });
});

describe(' a  · elegir entre las ofrecidas sin tomar lo negado', () => {
  it('una hora negada no se elige', () => {
    for (const t of ['a las 10 no puedo', 'no puedo a las 10', '10 am no']) assert.equal(elegir(t), null, t);
  });
  it('una opción negada no se elige; la afirmada sí', () => {
    assert.equal(elegir('no me sirve la primera'), null);
    assert.equal(elegir('ni la primera ni la segunda'), null);
    assert.equal(elegir('la segunda no me queda'), null);
    assert.equal(elegir('la primera no, la segunda'), TRES[1]);
    assert.equal(elegir('la primera que me dijiste no, mejor la ultima'), TRES[2]);
  });
  it('«no a las 8 sino a las 10» es las 10', () => {
    assert.equal(elegir('no a las 8 sino a las 10'), TRES[1]);
  });
  it('con una sola ofrecida, una negativa o un «pero» no la eligen; un «sí» limpio sí', () => {
    const una = [TRES[1]!];
    for (const t of ['claro que no', 'esa no me sirve', 'ok no puedo', 'esa misma no', 'listo pero mejor otro dia', 'perfecto, pero a las 3']) assert.equal(elegir(t, una), null, t);
    for (const t of ['si', 'sí, esa', 'dale', 'perfecto']) assert.equal(elegir(t, una), una[0], t);
  });
  it('dos opciones a la vez, o una opción con otra hora, no se adivinan; «la del medio», «la número 2» y «segunda» sí', () => {
    assert.equal(elegir('la primera o la segunda'), null);
    assert.equal(elegir('la del medio'), TRES[1]);
    assert.equal(elegir('la numero 2'), TRES[1]);
    assert.equal(elegir('segunda'), TRES[1]);
  });
  it('«la de las 10» elige las 10', () => {
    assert.equal(datosDeAgenda('la de las 10').hora, 'la de las 10');
    assert.equal(elegir('la de las 10'), TRES[1]);
  });
});

describe(' a  a  · días y horas', () => {
  const lunes = new Date(INICIO_MS);
  it('«el viernes de la otra/próxima semana»', () => {
    assert.equal(resolverDia(datosDeAgenda('el viernes de la otra semana a las 10').dia, lunes), '2026-11-06');
    assert.equal(resolverDia(datosDeAgenda('el viernes de la proxima semana').dia, lunes), '2026-11-06');
    assert.equal(resolverDia(datosDeAgenda('el viernes').dia, lunes), '2026-10-30');
  });
  it('«27/11», «18-12», «15 dic», «el primero de diciembre»', () => {
    assert.equal(resolverDia(datosDeAgenda('el 27/11 a las 10').dia, lunes), '2026-11-27');
    assert.equal(resolverDia(datosDeAgenda('el 18-12').dia, lunes), '2026-12-18');
    assert.equal(resolverDia(datosDeAgenda('15 dic').dia, lunes), '2026-12-15');
    assert.equal(resolverDia(datosDeAgenda('el primero de diciembre').dia, lunes), '2026-12-01');
  });
  it('«y media», «y cuarto», «y 15», «menos cuarto», «2 30»', () => {
    assert.equal(resolverHora(datosDeAgenda('el jueves a las 3 y media').hora), 15 * 60 + 30);
    assert.equal(resolverHora(datosDeAgenda('a las 10 y media').hora), 10 * 60 + 30);
    assert.equal(resolverHora(datosDeAgenda('a las 4 y 15').hora), 16 * 60 + 15);
    assert.equal(resolverHora(datosDeAgenda('a las 3 menos cuarto').hora), 14 * 60 + 45);
    assert.equal(resolverHora(datosDeAgenda('a las 2 30').hora), 14 * 60 + 30);
  });
  it('«desde», «hasta» y «entre» son rangos, no horas exactas', () => {
    assert.equal(resolverHora('desde las 2'), null);
    assert.deepEqual(rangoDeHora('desde las 2'), { desde: 14 * 60, hasta: null });
    assert.deepEqual(rangoDeHora('hasta las 11'), { desde: null, hasta: 11 * 60 });
    assert.deepEqual(rangoDeHora('entre 2 y 4'), { desde: 14 * 60, hasta: 16 * 60 });
  });
  it('«salgo del trabajo a las 5» = desde las 5; «a la 1 tengo almuerzo» no es una hora pedida', () => {
    assert.equal(datosDeAgenda('el jueves, salgo del trabajo a las 5').hora, 'despues de las 5');
    assert.equal(datosDeAgenda('el jueves, salgo del trabajo a las 5').dia, 'el jueves');
    assert.equal(datosDeAgenda('a la 1 tengo almuerzo').hora, null);
  });
  it('lo negado queda como rechazo y no pisa lo afirmado', () => {
    assert.equal(datosDeAgenda('para el jueves, en la tarde no puedo').dia, 'para el jueves'.replace('para ', ''));
    assert.equal(datosDeAgenda('para el jueves, en la tarde no puedo').hora, null);
    assert.equal(negadoDeAgenda('para el jueves, en la tarde no puedo').hora, 'en la tarde');
    assert.equal(datosDeAgenda('el jueves, a las 3 no puedo').dia, 'el jueves');
    assert.equal(negadoDeAgenda('hoy no puedo').dia, 'hoy');
    assert.equal(datosDeAgenda('¿por qué el lunes no?').dia, 'el lunes');
  });
  it('«el martes 18» con el 18 en miércoles no se resuelve; «12 de la noche» es medianoche', () => {
    assert.equal(resolverDia('el martes 18', new Date('2026-11-12T15:00:00Z')), null);
    assert.equal(resolverHora('a las 12 de la noche'), 0);
  });
});

describe(' a  · lo que quedó al repetir los barridos', () => {
  const jueves = new Date('2026-11-12T20:00:00Z');
  it('«de hoy en 8» es en una semana, no hoy; «en 8 días» y «de hoy en 15» también', () => {
    assert.equal(resolverDia(datosDeAgenda('de hoy en 8').dia, jueves), '2026-11-19');
    assert.equal(resolverDia(datosDeAgenda('para de hoy en ocho').dia, jueves), '2026-11-19');
    assert.equal(resolverDia(datosDeAgenda('en 8 dias').dia, jueves), '2026-11-19');
    assert.equal(resolverDia(datosDeAgenda('de hoy en 15').dia, jueves), '2026-11-26');
    assert.equal(resolverDia(datosDeAgenda('dentro de 3 dias').dia, jueves), '2026-11-15');
  });
  it('dos horas o dos días como opciones no eligen la primera', () => {
    assert.deepEqual(rangoDeHora(datosDeAgenda('el viernes a las 10 u 11').hora), { desde: 10 * 60, hasta: 12 * 60 });
    assert.equal(resolverHora(datosDeAgenda('el viernes tipo 10 u 11').hora), null);
    // Dos días: la oferta va desde el primero (cubre los dos), pero no se aparta ninguno directamente.
    assert.equal(instanteSolicitado(null, 'el viernes o el sabado a las 9', [], jueves), null);
    assert.equal(instanteSolicitado(null, 'el viernes a las 9', [], jueves), '2026-11-13T09:00:00-05:00');
  });
  it('elige por la hora sola o por la franja si solo una ofrecida cumple; si cumplen dos, pregunta', () => {
    const of = ['2026-11-13T11:00:00-05:00', '2026-11-13T13:00:00-05:00', '2026-11-14T09:00:00-05:00'];
    const e = (t: string) => {
      const d = datosDeAgenda(t);
      return eleccionEntreOfrecidas(normalizar(t), of, resolverDia(d.dia, jueves), resolverHora(d.hora));
    };
    assert.equal(e('11'), of[0]);
    assert.equal(e('las 11'), of[0]);
    assert.equal(e('13'), of[1]);
    assert.equal(e('1p.m.'), of[1]);
    assert.equal(e('esa de la 1'), of[1]);
    assert.equal(e('en la tarde'), null, '«en la tarde» sola es una preferencia: se ofrecen las de la tarde');
    assert.equal(e('la de la tarde'), of[1]);
    assert.equal(e('la de la mañana'), null, 'dos en la mañana: pregunta');
    assert.equal(e('el 2'), null, '¿el día 2 o la opción 2?: pregunta');
  });
  it('formas de escribir', () => {
    assert.equal(resolverDia(datosDeAgenda('para ma;ana').dia, jueves), '2026-11-13');
    assert.equal(resolverDia(datosDeAgenda('mñana').dia, jueves), '2026-11-13');
    assert.equal(resolverDia(datosDeAgenda('pasado ma;ana').dia, jueves), '2026-11-14');
    assert.equal(resolverDia(datosDeAgenda('el sabdo').dia, jueves), '2026-11-14');
    assert.equal(resolverHora(datosDeAgenda('a las 9a.m').hora), 9 * 60);
    assert.equal(resolverHora(datosDeAgenda('7 y media am').hora), 7 * 60 + 30);
    assert.equal(resolverHora(datosDeAgenda('9 de la mañanita').hora), 9 * 60);
    assert.equal(resolverHora(datosDeAgenda('un cuarto para las 3').hora), 14 * 60 + 45);
    assert.equal(resolverHora(datosDeAgenda('a las 15h').hora), 15 * 60);
  });
});

describe('tratamientos: palabra completa y contexto', () => {
  it('los de verdad se siguen reconociendo', () => {
    assert.ok(tratamientosEn('quiero plan especial en plan base').includes('plan-especial-rico-en-plan-base'));
    assert.ok(tratamientosEn('me sudan mucho las manos').includes('plan de cuidado'));
    assert.ok(tratamientosEn('perfilado nasal').includes('plan personalizado'));
  });
});

describe('el motor completo no reserva lo negado', () => {
  it('«a las 10 no puedo» no aparta y no vuelve a ofrecer las 10', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr([{ texto: QUIERE }, { texto: 'a las 10 no puedo' }], { crmExtra: doble.crm });
    try {
      assert.deepEqual(apartadas(doble), []);
      assert.ok(ofrecidas(salidas[1]!).length > 0 && !ofrecidas(salidas[1]!).includes(TRES[1]!), ofrecidas(salidas[1]!).join(', '));
    } finally {
      await m.cerrar();
    }
  });

  it('«la primera no, la segunda» y «no a las 8 sino a las 10» apartan las 10', async () => {
    for (const t of ['la primera no, la segunda', 'no a las 8 sino a las 10']) {
      const doble = conAgenda();
      const { m } = await correr([{ texto: QUIERE }, { texto: t }], { crmExtra: doble.crm });
      try {
        assert.deepEqual(apartadas(doble), [TRES[1]], t);
      } finally {
        await m.cerrar();
      }
    }
  });

  it('con la reserva, «a las 3 no puedo» no la cambia', async () => {
    const doble = conAgenda();
    const { m } = await correr([{ texto: QUIERE }, { texto: 'la segunda' }, { texto: 'a las 3 no puedo' }], { crmExtra: doble.crm });
    try {
      assert.deepEqual(apartadas(doble), [TRES[1]]);
    } finally {
      await m.cerrar();
    }
  });

  it('«la primera, a las 4» no aparta nada sin preguntar', async () => {
    const doble = conAgenda();
    const { m } = await correr([{ texto: QUIERE }, { texto: 'la primera, a las 4' }], { crmExtra: doble.crm });
    try {
      assert.deepEqual(apartadas(doble), []);
    } finally {
      await m.cerrar();
    }
  });

  it('«hoy no puedo» no vuelve a ofrecer hoy', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr([{ texto: 'Hola, quiero agendar una asesoría de plan premium' }, { texto: 'hoy no puedo' }], { crmExtra: doble.crm });
    try {
      assert.ok(ofrecidas(salidas[1]!).length > 0, leido(salidas[1]!));
      assert.ok(ofrecidas(salidas[1]!).every((i) => !i.startsWith('2026-10-26')), ofrecidas(salidas[1]!).join(', '));
    } finally {
      await m.cerrar();
    }
  });

  it('«el viernes de la otra semana a las 10» aparta el viernes 6 de noviembre', async () => {
    const doble = conAgenda();
    const { m } = await correr([{ texto: 'Quiero agendar asesoría de plan premium el viernes de la otra semana a las 10' }], { crmExtra: doble.crm });
    try {
      assert.deepEqual(apartadas(doble), ['2026-11-06T10:00:00-05:00']);
    } finally {
      await m.cerrar();
    }
  });

  it('«el jueves a las 3 y media» no aparta las 3 y explica que empiezan en punto', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr([{ texto: 'Quiero agendar asesoría de plan premium el jueves a las 3 y media' }], { crmExtra: doble.crm });
    try {
      assert.deepEqual(apartadas(doble), []);
      assert.match(leido(salidas[0]!), /3:30 p\. m\. exactas no tengo espacio: las asesorías empiezan a la hora en punto/, leido(salidas[0]!));
      assert.doesNotMatch(leido(salidas[0]!), /no tenemos atención/);
    } finally {
      await m.cerrar();
    }
  });
});
