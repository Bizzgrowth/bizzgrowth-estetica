/**
 * (parte de agenda-franjas-nuevas-y-si-explicito.test.ts, partida en la para que cada archivo sea un proceso con pocas bases
 * PGlite: el aborto de V8 salía con 128 casos en un proceso): las respuestas a «¿para ti o para otra persona?», varias citas y la red del resumen.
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

describe('B1, B2 y O3: respuestas a «¿para ti o para otra persona?», varias citas y la red del resumen', () => {
  const INICIO_PARIENTE = 'quiero agendar una asesoría de plan premium, mi hermana me la recomendó';
  const casos: [string, 'confirma' | 'varias_personas' | 'agenda_otra_persona'][] = [
    ['para mí', 'confirma'],
    ['para mi', 'confirma'],
    ['yo', 'confirma'],
    ['mía', 'confirma'],
    ['es para mí, gracias', 'confirma'],
    ['para mí también', 'confirma'],
    ['soy yo', 'confirma'],
    ['para mí 🙏', 'confirma'],
    ['para mí y mi hija', 'varias_personas'],
    ['para mí y para mi mamá', 'varias_personas'],
    ['para las dos', 'varias_personas'],
    ['para mí y mi mamá también', 'varias_personas'],
    ['yo y mi hermana', 'varias_personas'],
    ['no, para mi mamá', 'agenda_otra_persona'],
    ['sí', 'agenda_otra_persona'],
    ['ella', 'agenda_otra_persona'],
  ];
  for (const [resp, esperado] of casos) {
    it(`«${resp}» → ${esperado}`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(INICIO_PARIENTE, 'la tercera', resp, DATOS, 'sí'), { crmExtra: doble.crm });
      try {
        assert.match(leido(salidas[1]!), /¿La asesoría es para ti o para otra persona\?/);
        if (esperado === 'confirma') {
          assert.equal(salidas[4]!.motivo, 'agenda_ia_confirmada', salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | '));
        } else {
          assert.equal(salidas[2]!.motivo, esperado, leido(salidas[2]!));
          assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
          if (resp === 'sí' || resp === 'ella') assert.doesNotMatch(leido(salidas[2]!), /es para otra persona/, 'texto neutro');
        }
      } finally {
        await m.cerrar();
      }
    });
  }

  it('O3: los datos sin pariente como respuesta cuentan como «para mí»', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(INICIO_PARIENTE, 'la tercera', DATOS, 'sí'), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[2]!), /^Te confirmo tu asesoría/, leido(salidas[2]!));
      assert.equal(salidas[3]!.motivo, 'agenda_ia_confirmada');
    } finally {
      await m.cerrar();
    }
  });

  it('O3: otra pregunta como respuesta la responde el modelo y repite la pregunta una vez; luego sus datos siguen', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(INICIO_PARIENTE, 'la tercera', '¿cuánto cuesta?', DATOS, 'sí'), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[2]!), /\$300\.000[\s\S]*¿La asesoría es para ti o para otra persona\? 🌸$/, leido(salidas[2]!));
      assert.doesNotMatch(leido(salidas[2]!), /te ayude a agendar/, 'una sola pregunta');
      assert.equal(salidas[4]!.motivo, 'agenda_ia_confirmada', salidas.map((x) => `${x.motivo}:${leido(x).slice(0, 40)}`).join(' | '));
    } finally {
      await m.cerrar();
    }
  });

  it('B1: tras «para mí», «mi hija también quiere una cita» → varias citas (no se reenvía el resumen)', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(INICIO_PARIENTE, 'la tercera', 'para mí', DATOS, 'mi hija también quiere una cita', 'sí'), { crmExtra: doble.crm });
    try {
      assert.equal(salidas[4]!.motivo, 'varias_personas', leido(salidas[4]!));
      assert.match(salidas[4]!.notas.join('\n'), /apartado un cupo/);
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
    } finally {
      await m.cerrar();
    }
  });

  it('B1: «para mí y para mi hija» en el primer mensaje → varias citas al elegir', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('quiero agendar una asesoría de plan premium para mí y para mi hija', 'la tercera', DATOS, 'sí'), { crmExtra: doble.crm });
    try {
      assert.equal(salidas[1]!.motivo, 'varias_personas', leido(salidas[1]!));
    } finally {
      await m.cerrar();
    }
  });

  it('B2: vocabulario nuevo («mi señora», «mi muchacha», «la cita es para ella») y la red universal del resumen', async () => {
    for (const [frase, esperado] of [
      ['quiero agendar una asesoría de plan premium para mi señora', 'agenda_otra_persona'],
      ['quiero agendar una asesoría de plan premium para mi muchacha', 'agenda_otra_persona'],
    ] as const) {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(frase, 'la tercera'), { crmExtra: doble.crm });
      try {
        assert.equal(salidas[1]!.motivo, esperado, frase);
      } finally {
        await m.cerrar();
      }
    }
    {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos('quiero agendar una asesoría de plan premium, la cita es para ella', 'la tercera'), { crmExtra: doble.crm });
      try {
        // Merge de: «es para ella» es inequívoco: a una asesora (antes, solo la pregunta).
        assert.equal(salidas[1]!.motivo, 'agenda_otra_persona', leido(salidas[1]!));
        assert.doesNotMatch(leido(salidas[1]!), /si eres mayor de edad/);
      } finally {
        await m.cerrar();
      }
    }
    for (const respuesta of ['es para mi señora', 'no es para mí', 'es para mi chica']) {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, respuesta), { crmExtra: doble.crm });
      try {
        // (traspaso interno): el resumen pide que avise, sin «paso la conversación a una asesora».
        assert.match(leido(salidas[2]!), /Si la cita es para otra persona, avísame 🌸$/);
        assert.equal(salidas[3]!.motivo, 'agenda_otra_persona', `${respuesta}: ${leido(salidas[3]!)}`);
        assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
      } finally {
        await m.cerrar();
      }
    }
  });

  it('O6: «quiero apartar un espacio, le pregunto a mi esposo qué día» no es la cita de otra persona', () => {
    assert.equal(citaParaOtraPersona(normalizar('quiero apartar un espacio, le pregunto a mi esposo qué día')), false);
  });
});
