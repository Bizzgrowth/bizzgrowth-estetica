/**
 * (parte de agenda-franjas-nuevas-y-si-explicito.test.ts, partida en la para que cada archivo sea un proceso con pocas bases
 * PGlite: el aborto de V8 salía con 128 casos en un proceso): la privacidad (B3), el «sí» tras una asesora (B1), O1, O2, E1 y E2.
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

describe('B3 privacidad: el nombre nunca llega en claro al modelo', () => {
  const PII = /Laura|G[oó]mez|P[eé]rez|52323819|correo\.com|1990/i;
  const eco = (m: MensajeModelo[]): RespuestaModelo => ({ mensaje: { role: 'assistant', content: 'Con gusto te cuento. ¿Te ayudo a agendar tu asesoría?' }, tokensEntrada: 1, tokensSalida: 1 });
  for (const [nombre, textos] of [
    ['datos sin agenda en curso', ['¿cuánto cuesta el plan premium?', 'Laura Gómez Pérez, CC 52323819, tengo 34 años']],
    ['nombre de una palabra antes de la coma', [QUIERE, 'la tercera', 'Laura, CC 52323819 ¿cuánto cuesta?']],
    ['primer mensaje con nombre y cédula', ['Hola, soy Laura Gómez Pérez, CC 52323819, quiero saber el precio del plan premium']],
    ['me llamo en el primer mensaje', ['hola, me llamo Laura Gómez, ¿cuánto cuesta el plan premium?']],
    ['correo sin agenda', ['¿cuánto cuesta el plan premium?', 'mi correo es laura.gomez@correo.com, me mandan info?']],
    ['fecha en texto con pregunta', [QUIERE, 'la tercera', 'Laura Gómez Pérez, cédula 52323819, nací el 3 de abril de 1990 ¿atienden el sábado?']],
  ] as const) {
    it(nombre, async () => {
      const doble = conAgenda();
      const { m } = await correr(pasos(...textos), { crmExtra: doble.crm, modeloCompleto: eco });
      try {
        const alModelo = JSON.stringify(m.peticiones.map((p) => p.filter((x) => x.role !== 'system')));
        assert.doesNotMatch(alModelo, PII, alModelo.match(new RegExp(`.{0,60}(${PII.source}).{0,20}`, 'i'))?.[0] ?? '');
      } finally {
        await m.cerrar();
      }
    });
  }
  it('textoSinElPerfil: «Laura, CC …» y la pregunta queda', () => {
    assert.equal(textoSinElPerfil('Laura, CC 52323819 ¿cuánto cuesta?'), '[sus datos para agendar] ¿cuánto cuesta?');
    // Merge de: el tramo sin pregunta («Hola») también se tapa; queda solo la pregunta.
    assert.equal(textoSinElPerfil('Hola, CC 52323819 ¿cuánto cuesta?'), '[sus datos para agendar] ¿cuánto cuesta?');
  });
});


describe('B1: el «sí» tras una asesora no confirma el resumen viejo', () => {
  for (const variante of ['devuelta al bot (resuelta) sin mensaje de la asesora', 'una asesora le escribió en Chatwoot y la devolvió']) {
    it(variante, async () => {
      const doble = conAgenda();
      let conAsesora = false;
      const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS), {
        crmExtra: doble.crm,
        leerMensajes: async () =>
          conAsesora && variante.includes('escribió')
            ? [{ id: 5000, tipo: 1, privado: false, texto: 'Hola, soy Ana del negocio. ¿Te sirve mejor el jueves a las 3?', creadoEnMs: INICIO_MS + 400_000, remitenteTipo: 'user', remitenteId: '14', estado: 'sent', adjuntos: [] }]
            : null,
      } as never);
      try {
        assert.match(leido(salidas[2]!), /^Te confirmo tu asesoría/);
        conAsesora = true;
        await m.casos.devolverAlBot('9281', true);
        const t = m.trabajo({ conversacion: '9281', texto: 'sí', enS: 900 } as never, '79998');
        await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
        await m.casos.procesar(t);
        assert.equal(doble.llamadas.filter((l) => l.ruta === 'confirmar').length, 0, 'el «sí» respondía a la asesora');
        const enviado = String(m.llamadas.filter((l) => l.metodo === 'enviar').at(-1)?.args[0] ?? '');
        assert.match(enviado, /Te confirmo tu asesoría|Responde sí/, enviado);
      } finally {
        await m.cerrar();
      }
    });
  }
});

describe('B1 (sin devolver al bot): una asesora escribe después del resumen', () => {
  it('el «sí» no confirma: vuelve el resumen', async () => {
    const doble = conAgenda();
    let conAsesora = false;
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS), {
      crmExtra: doble.crm,
      extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [], tokenLectura: 'token-de-lectura' } },
      leerMensajes: async () =>
        conAsesora ? [{ id: 79000, tipo: 1, privado: false, texto: 'Hola, soy Ana. ¿Te sirve el jueves?', creadoEnMs: Date.now() - 1_000, remitenteTipo: 'user', remitenteId: '14', estado: 'sent', adjuntos: [] }] : null,
    } as never);
    try {
      assert.match(leido(salidas[2]!), /^Te confirmo tu asesoría/);
      conAsesora = true;
      const t = m.trabajo({ conversacion: '9281', texto: 'sí', enS: 900 } as never, '79997');
      await m.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, Date.parse(t.creadoEn ?? '') || Date.now());
      await m.casos.procesar(t);
      assert.equal(doble.llamadas.filter((l) => l.ruta === 'confirmar').length, 0);
    } finally {
      await m.cerrar();
    }
  });
});

describe('O1, O2, E1, E2', () => {
  it('O1: un «sí» en forma de pregunta no confirma', () => {
    for (const t of ['¿sí?', 'si?', '¿¿sí??', 'sí?', '¿ok?', '¿listo?', '¿perfecto?', '¿confirmo?', '¿de acuerdo?', '¿claro?']) assert.equal(afirmaConfirmar(normalizar(t)), false, t);
    assert.equal(afirmaConfirmar(normalizar('sí!')), true);
  });

  it('O1 de punta a punta: «¿sí?» tras el resumen vuelve a mandarlo, sin confirmar', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, '¿sí?'), { crmExtra: doble.crm });
    try {
      assert.ok(!doble.llamadas.some((l) => l.ruta === 'confirmar'));
      assert.match(leido(salidas[3]!), /^Te confirmo tu asesoría/);
    } finally {
      await m.cerrar();
    }
  });

  it('E1: «listo, ya lo pensé, sí quiero» tras la espera no es otra espera: el resumen; con el «sí», confirma', async () => {
    assert.equal(niegaOEspera(normalizar('listo, ya lo pensé, sí quiero')), false);
    assert.equal(niegaOEspera(normalizar('déjame pensarlo')), true);
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, 'déjame pensarlo', 'listo, ya lo pensé, sí quiero', 'sí'), { crmExtra: doble.crm });
    try {
      assert.match(leido(salidas[3]!), /^Listo, no la dejo agendada por ahora/);
      assert.match(leido(salidas[4]!), /^Te confirmo tu asesoría/, leido(salidas[4]!));
      assert.equal(salidas[5]!.motivo, 'agenda_ia_confirmada');
    } finally {
      await m.cerrar();
    }
  });

  it('O2: con la reserva y franjas nuevas ofrecidas, «sí» vuelve a preguntar cuál; «la segunda» aparta esa y el «sí» la confirma', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos(QUIERE, 'la tercera', DATOS, '¿tienes algo el jueves?', 'sí', 'la segunda', 'sí'), { crmExtra: doble.crm });
    try {
      const jueves = ofrecidas(salidas[3]!);
      assert.ok(jueves.length > 1 && jueves.every((i) => i.startsWith('2026-10-29T')), jueves.join(','));
      assert.match(leido(salidas[4]!), /^¿Cuál de estos prefieres\?/, leido(salidas[4]!));
      assert.deepEqual(ofrecidas(salidas[4]!), jueves);
      assert.match(leido(salidas[5]!), /^Te confirmo tu asesoría para el jueves 29 de octubre/, leido(salidas[5]!));
      assert.equal(salidas[6]!.motivo, 'agenda_ia_confirmada');
      const confirmada = (doble.llamadas.find((l) => l.ruta === 'confirmar')!.cuerpo as { reservaId: string }).reservaId;
      const r = [...doble.apartadas.values()].find((x) => x.ok && x.reservaId === confirmada)!;
      assert.equal(r.ok && r.inicio, jueves[1]);
    } finally {
      await m.cerrar();
    }
  });

  it('E2: «¿puede ser a las 7 de la noche?» sin día: dice que a esa hora no atendemos y el horario, y ofrece', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('Quiero agendar asesoría para plan premium, ¿puede ser a las 7 de la noche?'), {
      crmExtra: doble.crm,
      modelo: () => 'Claro, te propongo hoy a las 12:00 p. m., mañana a las 8:00 a. m. y mañana a las 12:00 p. m.',
    });
    try {
      assert.match(leido(salidas[0]!), /A las 7:00 p\. m\. no tenemos atención; atendemos de lunes a viernes de 8:00 a\. m\. a 6:00 p\. m\./, leido(salidas[0]!));
      assert.doesNotMatch(leido(salidas[0]!), /m\.\./, 'sin el doble punto tras «p. m.» (E3)');
      assert.equal(ofrecidas(salidas[0]!).length, 3);
    } finally {
      await m.cerrar();
    }
  });

  it('E2: una hora válida sin día («a las 10»): las franjas de esa hora en otros días', async () => {
    const doble = conAgenda();
    const { salidas, m } = await correr(pasos('quiero agendar una asesoría a las 10 am'), { crmExtra: doble.crm });
    try {
      const o = ofrecidas(salidas[0]!);
      assert.ok(o.length > 0 && o.every((i) => i.slice(11, 16) === '10:00'), o.join(','));
    } finally {
      await m.cerrar();
    }
  });
});
