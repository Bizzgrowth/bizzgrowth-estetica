/**
 * (parte de agenda-franjas-nuevas-y-si-explicito.test.ts, partida en la para que cada archivo sea un proceso con pocas bases
 * PGlite: el aborto de V8 salía con 128 casos en un proceso): paraElModelo (O6), la pregunta «¿para ti o para otra persona?» y la privacidad de r3 (B3, O5).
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

describe('O6: paraElModelo solo tapa lo que la identifica', () => {
  it('deja edades, precios y fechas de citas; tapa documento, correo, teléfono, fecha de nacimiento y el nombre que va con ellos', () => {
    for (const t of ['tengo 35 años', 'me salió en 1.200.000', 'me salió en 1200000 pesos', 'mi cita era el 30/10/2026 a las 3', 'el plan premium cuesta 900000?']) assert.equal(paraElModelo(t), t, t);
    for (const [t, sale] of [
      ['Laura Gómez Pérez, CC 52323819, sí soy mayor de edad', '[sus datos para agendar], sí soy mayor de edad'],
      ['mi número es 3001234567', 'mi número es [sus datos para agendar]'],
      ['nací el 3 de abril de 1990 ¿atienden el sábado?', 'nací el [sus datos para agendar] ¿atienden el sábado?'],
      ['Hola, soy Laura Gómez Pérez, CC 52323819, quiero saber el precio', 'Hola, soy [sus datos para agendar], quiero saber el precio'],
    ] as const) {
      assert.equal(paraElModelo(t), sale, t);
    }
  });
});


describe(': la pregunta «¿para ti o para otra persona?»', () => {
  it('detector duro solo para lo inequívoco; los falsos positivos de la obs. 4 solo reciben la pregunta', () => {
    for (const t of ['quiero llevar a mi hija a asesoría de plan premium', 'quiero traer a mi mamá a una asesoría de plan premium', 'quiero que le hagan una asesoría de plan premium a mi mamá', 'agenda a mi hija para una asesoría de plan premium', 'quiero que valoren a mi mamá', 'quiero una cita para la niña', 'mi mamá quisiera una asesoría', 'quiero que atiendan a mi suegra', 'necesito cita para mi hijo']) {
      assert.equal(citaParaOtraPersona(normalizar(t)), true, t);
    }
    for (const t of ['este número es de mi esposo, quiero agendar una asesoría de plan premium', 'a mi mamá le fue muy bien con ustedes, quiero agendar una asesoría de plan premium', 'tengo que pedirle permiso a mi esposo', 'le pregunto a mi esposo', 'mi hijo necesita quitarse un lunar', 'mi hija quiere que me haga el plan premium']) {
      assert.equal(citaParaOtraPersona(normalizar(t)), false, t);
      assert.equal(mencionaPariente(normalizar(t)), true, t);
    }
    for (const t of ['para mí', 'es para mí', 'para mi misma', 'yo', 'soy yo', 'para mí, gracias', 'a mí']) assert.equal(diceParaMi(normalizar(t)), true, t);
    for (const t of ['para mi hija', 'para otra persona', 'es para mi mamá', 'la niña']) assert.equal(diceParaMi(normalizar(t)), false, t);
  });

  for (const [frase, respuesta, esperado] of [
    ['este número es de mi esposo, quiero agendar una asesoría de plan premium', 'es para mí', 'confirma'],
    ['a mi mamá le fue muy bien con ustedes, quiero agendar una asesoría de plan premium', 'para mí', 'confirma'],
    ['a mi mamá le fue muy bien con ustedes, quiero agendar una asesoría de plan premium', 'para mi mamá', 'asesora'],
    ['a mi mamá le fue muy bien con ustedes, quiero agendar una asesoría de plan premium', 'no sé', 'asesora'],
  ] as const) {
    it(`«${frase.slice(0, 40)}…» → «${respuesta}» → ${esperado}`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(frase, 'la tercera', respuesta, DATOS, 'sí'), { crmExtra: doble.crm });
      try {
        assert.match(leido(salidas[1]!), /¿La asesoría es para ti o para otra persona\?/);
        if (esperado === 'confirma') {
          assert.equal(salidas[4]!.motivo, 'agenda_ia_confirmada', salidas.map((x) => leido(x).slice(0, 50)).join(' | '));
        } else {
          assert.equal(salidas[2]!.motivo, 'agenda_otra_persona', leido(salidas[2]!));
          assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
        }
      } finally {
        await m.cerrar();
      }
    });
  }

  for (const frase of ['quiero llevar a mi hija a asesoría de plan premium', 'mi mamá quisiera una asesoría de plan premium', 'quiero que le hagan una asesoría de plan premium a mi mamá', 'agenda a mi hija para una asesoría de plan premium']) {
    it(`inequívoca: «${frase}» → al elegir, a una asesora sin preguntar la edad ni confirmar`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(frase, 'la tercera', DATOS, 'sí'), { crmExtra: doble.crm });
      try {
        assert.equal(salidas[1]!.motivo, 'agenda_otra_persona', leido(salidas[1]!));
        assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
      } finally {
        await m.cerrar();
      }
    });
  }
});


describe('B3 y O5: el nombre pegado al dato y el correo con espacios', () => {
  it('paraElModelo y textoSinElPerfil', () => {
    for (const [t, sale] of [
      ['laura gomez perez 52323819, ¿y el precio de la asesoría?', '[sus datos para agendar], ¿y el precio de la asesoría?'],
      ['Laura Gómez Pérez 52323819', '[sus datos para agendar]'],
      ['mi correo laura.gomez @ correo . com', 'mi correo [sus datos para agendar]'],
      ['mi correo es laura arroba correo punto com', 'mi correo es [sus datos para agendar]'],
      ['mi cel 3001234567', 'mi cel [sus datos para agendar]'],
    ] as const) {
      assert.equal(paraElModelo(t), sale, t);
    }
    assert.equal(textoSinElPerfil('laura gomez perez 52323819, ¿y el precio de la asesoría?'), '[sus datos para agendar], ¿y el precio de la asesoría?');
    assert.equal(paraElModelo('quiero la asesoría 52323819'), 'quiero la asesoría [sus datos para agendar]', '«asesoría» no es contexto de precio');
  });

  it('de punta a punta: sin agenda, «laura gomez perez 52323819, ¿y el precio…» no llega con el nombre al modelo', async () => {
    const doble = conAgenda();
    const eco = (): RespuestaModelo => ({ mensaje: { role: 'assistant', content: 'La asesoría cuesta $300.000.' }, tokensEntrada: 1, tokensSalida: 1 });
    const { m } = await correr(pasos('¿cuánto cuesta el plan premium?', 'laura gomez perez 52323819, ¿y el precio de la asesoría?'), { crmExtra: doble.crm, modeloCompleto: eco });
    try {
      assert.doesNotMatch(JSON.stringify(m.peticiones.map((p) => p.filter((x) => x.role !== 'system'))), /laura|gomez|perez|52323819/i);
    } finally {
      await m.cerrar();
    }
  });
});
