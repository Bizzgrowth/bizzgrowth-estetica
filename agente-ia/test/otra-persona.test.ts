/**
 * Cita para otra persona y más formas de decirlo. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { afirmaConfirmar, niegaOEspera, rangoDeHora } from '../src/motor/agenda-ia';
import { paraElModelo, textoSinElPerfil } from '../src/motor/agenda-perfil';
import { conElDiaReal, fechaParaElModelo, relojAgenda, sinElAnio } from '../src/motor/agenda-tiempo';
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
const QUIERE = 'quiero agendar una asesoría de plan básico';
const TERCERA = '2026-10-27T12:00:00-05:00';
const DATOS = 'Laura Gómez Pérez, CC 52323819, tengo 34 años';

/** Las 12 respuestas que confirmaban (más variantes de espera). */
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

describe(' ronda 3 · bloqueante 3: la cita es para otra persona', () => {
  it('«para mi hija» desde el primer mensaje: ofrece, al elegir aparta y pasa a una asesora sin preguntar la edad ni confirmar', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('quiero agendar una asesoría de plan básico para mi hija', 'la tercera', 'sí soy mayor de edad'), { crmExtra: doble.crm, quitarEtiqueta: true });
    try {
      const [oferta, elige] = salidas;
      assert.equal(ofrecidas(oferta!).length, 3);
      assert.equal(elige!.motivo, 'agenda_otra_persona');
      assert.ok(elige!.abrir >= 1);
      assert.ok(etiquetas(elige!).includes('agenda-asesora'));
      assert.ok(!etiquetas(elige!).includes('agendar-asesoria'));
      assert.doesNotMatch(leido(elige!), /mayor de edad/);
      assert.match(leido(elige!), /Como la asesoría es para otra persona/);
      assert.match(elige!.notas.join('\n'), /La cita es para otra persona/);
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
      assert.deepEqual([...doble.estados.values()], ['apartada'], 'la reserva sigue apartada para la asesora');
    } finally {
      await m.cerrar();
    }
  });

  for (const datos of [
    'Sofía Gómez, CC 1098765432, tiene 34 años, es para mi hija',
    'La cita es para mi hija, ella se llama Sofía Gómez, CC 1098765432, y tengo 34 años',
    'Laura Gómez, CC 52323819, tengo 34 años. Es para mi mamá',
    'Laura Gómez, CC 52323819, 34 años. También quiero agendar a mi hermana',
  ]) {
    it(`los datos dicen que es para otra persona: a una asesora, sin confirmar (${datos.slice(-28)})`, async () => {
      const doble = conAgenda();
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', datos, 'sí'), { crmExtra: doble.crm });
      try {
        assert.equal(salidas[2]!.motivo, 'agenda_otra_persona', leido(salidas[2]!));
        assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
        assert.doesNotMatch(JSON.stringify(doble.llamadas), /1098765432|52323819|Sofía|Gómez/);
      } finally {
        await m.cerrar();
      }
    });
  }

  it('«mi hija me recomendó el negocio» no es para otra persona: se pregunta una vez; «para mí» sigue y confirma con el «sí»', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('mi hija me recomendó el negocio, quiero agendar una asesoría de plan básico', 'la tercera', 'para mí', DATOS, 'sí'), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[1]!), /^Te separo .*¿La asesoría es para ti o para otra persona\?/s);
      assert.match(leido(salidas[2]!), /nombre completo/);
      assert.equal(salidas[4]!.motivo, 'agenda_ia_confirmada');
    } finally {
      await m.cerrar();
    }
  });
});

describe('Auditoría de 11229e7 · B2: más formas de «la cita es para otra persona»', () => {
  it('objeto directo e indirecto, diminutivos y apelativos; no «mi hija quiere que me haga…»', () => {
    for (const t of [
      'quiero agendar a mi hija para el jueves',
      'quiero sacarle una cita de asesoría a mi mamá',
      'es para mi mami',
      'para mi mamita',
      'para mi hijita',
      'para mi señora madre',
      'agéndame a mi hermana una asesoría',
      'quiero regalarle una asesoría a mi esposa',
    ]) {
      assert.equal(citaParaOtraPersona(normalizar(t)), true, t);
    }
    // Re-auditoría de 12e22fe (B2): estas ya no van directo a una asesora: solo reciben la pregunta (mencionaPariente).
    for (const t of ['la asesoría de plan básico es de mi mamá, quiero agendarla', 'a mi mamá le gustaría una asesoría']) {
      assert.equal(citaParaOtraPersona(normalizar(t)), false, t);
      assert.equal(mencionaPariente(normalizar(t)), true, t);
    }
    for (const t of ['mi hija quiere que me hagal plan básico', 'mi hija me recomendó el negocio', 'voy con mi mamá de acompañante', 'mi mamá me regaló la asesoría', 'mi esposo quiere que yo me la haga']) {
      assert.equal(citaParaOtraPersona(normalizar(t)), false, t);
    }
  });

  it('«quiero agendar a mi hija para el jueves» → al elegir, a una asesora sin preguntar la edad', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('quiero agendar a mi hija para el jueves', 'la primera'), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[0]!), /para su asesoría/);
      assert.equal(salidas[1]!.motivo, 'agenda_otra_persona', leido(salidas[1]!));
      assert.doesNotMatch(leido(salidas[1]!), /mayor de edad/);
    } finally {
      await m.cerrar();
    }
  });
});
