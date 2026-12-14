/**
 * (parte de agenda-franjas-nuevas-y-si-explicito.test.ts, partida en la para que cada archivo sea un proceso con pocas bases
 * PGlite: el aborto de V8 salía con 128 casos en un proceso): la de 9531819: los datos de otra persona, O1, O2, O5 y las respuestas al resumen.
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

describe('de 9531819 ·: los datos de otra persona como respuesta a «¿para ti…?»', () => {
  const sinConfirmar = (d: { llamadas: { ruta: string }[] }) => !d.llamadas.some((l) => l.ruta === 'confirmar');
  for (const [inicio, datos] of [
    ['quiero agendar una asesoría de plan premium, la cita es para ella', 'Sofía Gómez, CC 1098765432, tiene 34 años'],
    ['mi hija me pidió que le agendara una asesoría de plan premium', 'Sofía Gómez, CC 1098765432, 34 años'],
    ['quiero agendar una asesoría de plan premium para otra persona', 'Sofía Gómez, CC 1098765432, tiene 34 años'],
    ['quiero agendar una asesoría de plan premium, es para él', 'Juan Gómez, CC 1098765432, 34 años'],
  ] as const) {
    it(`«${inicio.slice(38, 80)}» → sus datos → a una asesora, sin confirmar`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(inicio, 'la tercera', datos, 'sí'), { crmExtra: doble.crm });
      try {
        assert.ok(salidas.slice(1).some((s) => s.motivo === 'agenda_otra_persona'), salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | '));
        assert.ok(sinConfirmar(doble));
      } finally {
        await m.cerrar();
      }
    });
  }

  it('sus datos con la edad en primera persona y sin mención previa: «para mí» y confirma', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('quiero agendar una asesoría de plan premium, mi hermana me la recomendó', 'la tercera', DATOS, 'sí'), { crmExtra: doble.crm });
    try {
      assert.equal(salidas[3]!.motivo, 'agenda_ia_confirmada');
    } finally {
      await m.cerrar();
    }
  });

  it('sus datos sin la edad: «¿Esos datos son tuyos?»; «sí, son míos» sigue; otra respuesta, a una asesora', async () => {
    const PAR = 'quiero agendar una asesoría de plan premium, mi hermana me la recomendó';
    {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(PAR, 'la tercera', 'Laura Gómez Pérez, CC 52323819', 'sí, son míos', 'tengo 34 años', 'sí'), { crmExtra: doble.crm });
      try {
        assert.equal(leido(salidas[2]!), '¿Esos datos son tuyos? 🌸');
        assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | '));
      } finally {
        await m.cerrar();
      }
    }
    {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(PAR, 'la tercera', 'Laura Gómez Pérez, CC 52323819', 'son de mi hija', 'sí'), { crmExtra: doble.crm });
      try {
        assert.equal(salidas[3]!.motivo, 'agenda_otra_persona');
        assert.ok(sinConfirmar(doble));
      } finally {
        await m.cerrar();
      }
    }
  });
});

describe('de 9531819 · O1, O2, O5 y las respuestas al resumen', () => {
  const casos: [string, 'confirma' | 'asesora' | 'oferta'][] = [
    ['sí', 'confirma'],
    ['ok', 'confirma'],
    ['es para mi señora', 'asesora'],
    ['no es para mí', 'asesora'],
    ['para ella', 'asesora'],
    ['es para él', 'asesora'],
    ['sí, es para mi señora', 'asesora'],
    ['la cita es de mi mamá', 'asesora'],
    ['es para mi mamá', 'asesora'],
    ['sí pero para otra persona', 'asesora'],
    ['mejor para otro día', 'oferta'],
    ['¿se puede para otro día?', 'oferta'],
    ['para otra hora mejor', 'oferta'],
    ['sí, gracias, mi esposo me lleva', 'confirma'],
    ['perfecto, es para mí', 'confirma'],
  ];
  for (const [respuesta, esperado] of casos) {
    it(`resumen → «${respuesta}» → ${esperado}`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, respuesta, 'sí'), { crmExtra: doble.crm });
      try {
        const traza = salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | ');
        if (esperado === 'confirma') assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), traza);
        if (esperado === 'asesora') {
          assert.equal(salidas[3]!.motivo, 'agenda_otra_persona', traza);
          assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
        }
        if (esperado === 'oferta') {
          assert.ok(ofrecidas(salidas[3]!).length > 0, traza);
          assert.notEqual(salidas[3]!.motivo, 'agenda_otra_persona');
        }
      } finally {
        await m.cerrar();
      }
    });
  }

  it('O2: «cualquiera de las dos», «me sirven las dos» no son varias citas', async () => {
    for (const t of ['cualquiera de las dos', 'me sirven las dos', 'los dos horarios me sirven', 'ambos días me sirven']) assert.equal(paraMiYOtra(normalizar(t)), false, t);
    assert.equal(paraMiYOtra(normalizar('las dos'), true), true, 'como respuesta a «¿para ti…?» sí');
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'cualquiera de las dos primeras me sirve', 'la primera', DATOS, 'sí'), { crmExtra: doble.crm });
    try {
      assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | '));
      assert.ok(!salidas.some((s) => s.motivo === 'varias_personas'));
    } finally {
      await m.cerrar();
    }
  });

  it('O1: «para otro día» al pedir la cita no es mención de otra persona', async () => {
    assert.equal(mencionaPariente(normalizar('quiero agendar una asesoría de plan premium para otro día de la semana')), false);
    assert.equal(mencionaPariente(normalizar('quiero agendar una asesoría de plan premium, es para el viernes')), false);
  });

  it('O5: precio → dirección → «para mí» → datos → «sí»: confirma (dos preguntas en medio)', async () => {
    const modeloPrecio = (): RespuestaModelo => ({ mensaje: { role: 'assistant', content: 'La asesoría cuesta $300.000 y se abona al servicio.' }, tokensEntrada: 1, tokensSalida: 1 });
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('quiero agendar una asesoría de plan premium, mi hermana me la recomendó', 'la tercera', '¿cuánto cuesta?', '¿y dónde quedan?', 'para mí', DATOS, 'sí'), { crmExtra: doble.crm, modeloCompleto: modeloPrecio });
    try {
      assert.match(leido(salidas[3]!), /¿La asesoría es para ti o para otra persona\? 🌸$/, leido(salidas[3]!));
      assert.ok(salidas.some((s) => s.motivo === 'agenda_ia_confirmada'), salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | '));
    } finally {
      await m.cerrar();
    }
  });

  it('O4 y privacidad: «laura 52323819», el celular con espacios y los precios con puntos', () => {
    assert.equal(paraElModelo('laura 52323819'), '[sus datos para agendar]');
    assert.equal(paraElModelo('mi cel es 300 123 4567, llámenme'), 'mi cel es [sus datos para agendar], llámenme');
    assert.equal(paraElModelo('me dijeron que 1.200.000, ¿es así?'), 'me dijeron que 1.200.000, ¿es así?');
    assert.equal(paraElModelo('cc 52.323.819'), '[sus datos para agendar]');
  });
});
