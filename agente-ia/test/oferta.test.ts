/**
 * (parte de agenda-franjas-nuevas-y-si-explicito.test.ts, partida en la para que cada archivo sea un proceso con pocas bases
 * PGlite: el aborto de V8 salía con 128 casos en un proceso): la oferta directa (punto 9), las observaciones de la los hallazgos del e2e (12 a 18) y las horas coloquiales.
 * Todo sintético: ningún dato de un cliente real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { afirmaConfirmar, niegaOEspera, rangoDeHora } from '../src/motor/agenda-ia';
import { paraElModelo, textoSinElPerfil } from '../src/motor/agenda-perfil';
import { conElDiaReal, enZonaNegocio, fechaParaElModelo, relojAgenda, sinElAnio } from '../src/motor/agenda-tiempo';
import { Seguimiento } from '../src/turnos/seguimiento';
import { datosDeAgenda } from '../src/motor/reglas';
import { unSoloSaludo } from '../src/turnos/formato';
import { agendaDeTurnos } from '../src/turnos/casos-turno';
import { citaParaOtraPersona, diceParaMi, mencionaPariente, paraMiYOtra, soloQuienLaAcompana, citaDeUnPariente, edadEnPrimeraPersona } from '../src/motor/senales';
import { normalizar } from '../src/motor/salida';
import { anunciaTraspaso } from '../src/turnos/sin-anunciar';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
const etiquetas = (s: SalidaPaso) => s.etiquetas.flat();
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida=')).map((f) => f.slice('agenda_ia:ofrecida='.length));
const QUIERE = 'quiero agendar una asesoría de plan premium';
const TERCERA = '2026-10-27T12:00:00-05:00';
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';

/** Las 12 respuestas del auditor que confirmaban (más variantes de espera). */
const NO_CONFIRMAN = [
  'claro que no',
  'claro que no puedo',
  'por favor cancélala',
  'listo, cancela',
  'sí, cancela',
  'esa misma no',
  'de acuerdo, ya no',
  'claro, déjame consultarlo',
  'listo, después te confirmo',
  'okay espérame',
  'si puedo voy',
  'no',
];


/** Un modelo falso que marca «agendar» (anotar_para_equipo) cuando el cliente dice que le interesa. */
const modeloQueMarca = (m: MensajeModelo[]): RespuestaModelo => {
  const ultimo = m.at(-1)!;
  const usuario = [...m].reverse().find((x) => x.role === 'user');
  const quiere = /hacemos|me interesa/i.test(String(usuario?.content ?? ''));
  if (quiere && ultimo.role !== 'tool') {
    return {
      mensaje: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'anotar_para_equipo', arguments: JSON.stringify({ motivo: 'agendar', resumen: 'quiere agendar' }) } }] } as unknown as MensajeModelo,
      tokensEntrada: 1,
      tokensSalida: 1,
    };
  }
  return { mensaje: { role: 'assistant', content: quiere ? '¡Qué bien! ¿Qué día te queda mejor para la asesoría?' : 'La asesoría cuesta $300.000 y se abona al servicio. ¿Deseas agendarla?' }, tokensEntrada: 1, tokensSalida: 1 };
};

describe(' oferta directa (punto 9)', () => {
  it('intención o disponibilidad en el primer mensaje: los 3 horarios en el mismo turno', async () => {
    for (const t of ['¿cuándo me pueden atender?', 'me gustaría ir a asesoría', 'quiero que me valoren', 'El viernes 30, en horario de la tarde', '¿tienen cita para mañana?']) {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(t), { crmExtra: doble.crm });
      try {
        assert.equal(ofrecidas(salidas[0]!).length > 0, true, `${t}: ${leido(salidas[0]!)}`);
        assert.doesNotMatch(leido(salidas[0]!), /qué día te queda/i, t);
      } finally {
        await m.cerrar();
      }
    }
  });

  it('«El viernes 30, en horario de la tarde»: las franjas de la tarde del viernes 30', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('El viernes 30, en horario de la tarde'), { crmExtra: doble.crm });
    try {
      const o = ofrecidas(salidas[0]!);
      assert.ok(o.length > 0 && o.every((i) => i.startsWith('2026-10-30T') && Number(i.slice(11, 13)) >= 12), o.join(', '));
      assert.doesNotMatch(leido(salidas[0]!), /déjame revisar/i);
    } finally {
      await m.cerrar();
    }
  });

  it('el modelo ofrece agendar con sus palabras («¿Deseas agendarla?») y el cliente dice «sí»: la oferta del código', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('¿Cuánto cuesta la asesoría?', 'sí'), { crmExtra: doble.crm, modeloCompleto: modeloQueMarca });
    try {
      assert.ok(salidas[0]!.flags.includes('ofrecio_agendar'), salidas[0]!.flags.join(','));
      assert.equal(ofrecidas(salidas[1]!).length, 3, leido(salidas[1]!));
      assert.doesNotMatch(leido(salidas[1]!), /qué día te queda mejor y en qué franja/i);
    } finally {
      await m.cerrar();
    }
  });

  for (const extra of [{}, { agendaTraspaso: 'encendido' }]) {
    it(`el modelo marca «agendar» fuera de la agenda: el mismo mensaje trae los 3 horarios (nunca «¿qué día y franja?») ${JSON.stringify(extra)}`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos('¿Cuánto cuesta la asesoría?', 'me interesa, ¿cómo hacemos?', 'la primera'), { crmExtra: doble.crm, modeloCompleto: modeloQueMarca, extra });
      try {
        const [, oferta, elige] = salidas;
        assert.equal(ofrecidas(oferta!).length, 3, leido(oferta!));
        assert.ok(oferta!.flags.includes('agenda_ia:oferta_directa'));
        assert.doesNotMatch(leido(oferta!), /qué día te queda mejor/i);
        assert.ok(etiquetas(oferta!).includes('ia-agendando'));
        assert.match(leido(elige!), /^Te separo hoy a las 12:00 p\. m\./);
      } finally {
        await m.cerrar();
      }
    });
  }
});

describe(' observaciones 2 y 3 de la ', () => {

  it('O3: el marcador tapa el tramo del dato; la pregunta llega al modelo, también con el nombre sin coma al principio', () => {
    // Merge de: se tapa el tramo entero menos la pregunta (antes, solo el dato: «mi [..] y
    // quería saber…»), para que un nombre sin coma ni mayúsculas tampoco llegue al modelo.
    assert.equal(textoSinElPerfil('mi cédula es 52323819 y quería saber si la asesoría tiene costo'), '[sus datos para agendar] quería saber si la asesoría tiene costo');
    const sinComa = textoSinElPerfil('Ana María Ruiz Pérez ¿la asesoría tiene costo?');
    assert.doesNotMatch(sinComa, /Ana|Ruiz/);
    assert.match(sinComa, /la asesoría tiene costo\?/);
  });
});

describe(' hallazgos del e2e con el modelo real (puntos 12 a 18)', () => {
  const JUEVES_4AM = new Date('2026-11-12T09:00:00Z');
  it('12: el modelo recibe la fecha del negocio y un «hoy es <otro día>» se corrige', () => {
    assert.match(fechaParaElModelo(JUEVES_4AM), /Hoy es jueves 12 de noviembre de 2026, 4:00 a\. m\. \(hora del negocio, Colombia\)\. Mañana es viernes 13 de noviembre\./);
    assert.match(fechaParaElModelo(new Date('2026-11-15T15:00:00Z')), /Hoy es domingo: el negocio no atiende hoy\. Mañana es festivo: el negocio no atiende mañana\./);
    assert.equal(conElDiaReal('Hoy es domingo. Mañana lunes atendemos.', JUEVES_4AM), 'Hoy es jueves. Mañana viernes atendemos.');
    assert.equal(conElDiaReal('hoy es jueves y mañana es viernes', JUEVES_4AM), 'hoy es jueves y mañana es viernes');
  });

  it('13: la cita confirmada fuera del horario de chat no promete que una persona escribe', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr([{ texto: QUIERE }, { texto: 'la tercera' }, { texto: DATOS }, { texto: 'sí', enS: 9 * 3600 }], { crmExtra: doble.crm });
    try {
      const s = salidas[3]!;
      assert.equal(s.motivo, 'agenda_ia_confirmada', leido(s));
      assert.doesNotMatch(leido(s), /te escribe por este chat|ya te comunico/i);
    } finally {
      await m.cerrar();
    }
  });

  it('14: el servicio de la agenda no es «asesoria» aunque el catálogo del CRM lo traiga', () => {
    const d = datosDeAgenda('quiero una asesoría de plan avanzado', [{ nombre: 'Asesoría' }, { nombre: 'Plan premium' }]);
    assert.notEqual(d.servicio, 'asesoria');
    assert.equal(datosDeAgenda('asesoría de plan premium', [{ nombre: 'Asesoría' }, { nombre: 'Plan premium' }]).servicio, 'plan premium');
  });

  it('15: tras una negativa, una espera más («listo, después te confirmo») recibe la espera, no el resumen otra vez', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'claro que no', 'listo, después te confirmo'), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[3]!), /^Listo, no la dejo agendada por ahora/);
      assert.match(leido(salidas[4]!), /^Listo, no la dejo agendada por ahora/);
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
    } finally {
      await m.cerrar();
    }
  });

  it('17: «¿puede ser a las 7 de la noche?»: dice que a esa hora no atendemos, con el horario, y ofrece alternativas', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, '¿puede ser mañana a las 7 de la noche?'), { crmExtra: doble.crm, modelo: () => 'Te propongo estos: mañana a las 8:00 a. m., mañana a las 12:00 p. m. y mañana a las 3:00 p. m.' });
    try {
      const s = salidas[1]!;
      assert.match(leido(s), /A las 7:00 p\. m\. no tenemos atención; atendemos de lunes a viernes/, leido(s));
      assert.ok(ofrecidas(s).length > 0);
    } finally {
      await m.cerrar();
    }
  });

  it('18: una sola frase de saludo', () => {
    assert.equal(
      unSoloSaludo('¡Buenas noches! Espero que estés muy bien. Qué gusto saludarte desde Negocio Ejemplo. ¡Con gusto te ayudo a agendar!'),
      '¡Buenas noches! Qué gusto saludarte desde Negocio Ejemplo. ¡Con gusto te ayudo a agendar!',
    );
    assert.equal(unSoloSaludo('La asesoría cuesta $300.000. Espero que estés bien.'), 'La asesoría cuesta $300.000. Espero que estés bien.');
    assert.equal(unSoloSaludo('¡Hola! Qué gusto saludarte desde Negocio Ejemplo. ¿En qué te ayudo?'), '¡Hola! Qué gusto saludarte desde Negocio Ejemplo. ¿En qué te ayudo?');
    assert.equal(unSoloSaludo('¡Hola! Buenas tardes. Gracias por escribirnos a Negocio Ejemplo. Qué gusto saludarte desde el negocio. ¿En qué te ayudo?'), '¡Hola! Gracias por escribirnos a Negocio Ejemplo. ¿En qué te ayudo?');
  });
});

describe(' horas coloquiales (punto 7)', () => {
  it('rangoDeHora: «después de las 4», «desde las 3 pm», «antes de las 11 am», «a partir de las 2»', () => {
    assert.deepEqual(rangoDeHora('despues de las 4'), { desde: 16 * 60, hasta: null });
    assert.deepEqual(rangoDeHora('desde las 3 pm'), { desde: 15 * 60, hasta: null });
    assert.deepEqual(rangoDeHora('antes de las 11 am'), { desde: null, hasta: 11 * 60 });
    assert.deepEqual(rangoDeHora('a partir de las 2'), { desde: 14 * 60, hasta: null });
    assert.equal(rangoDeHora('en la tarde'), null);
  });

  for (const [frase, cumple] of [
    ['quiero agendar para el jueves después de las 4', (h: number) => h >= 16],
    ['quiero una cita el miércoles antes de las 11', (h: number) => h < 11],
    ['quiero una cita el jueves en horas de la tarde', (h: number) => h >= 12],
    ['quiero una cita el jueves por la mañanita', (h: number) => h < 12],
  ] as const) {
    it(`«${frase}»: franjas que cumplen`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(frase), { crmExtra: doble.crm });
      try {
        const o = ofrecidas(salidas[0]!);
        assert.ok(o.length > 0, leido(salidas[0]!));
        assert.ok(o.every((i) => cumple(Number(i.slice(11, 13)))), o.join(', '));
      } finally {
        await m.cerrar();
      }
    });
  }

  it('«el jueves tipo 3pm» es una hora: separa el jueves a las 3:00 p. m.', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('quiero una cita el jueves tipo 3pm'), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[0]!), /^Te separo el jueves 29 de octubre a las 3:00 p\. m\./);
    } finally {
      await m.cerrar();
    }
  });
});
