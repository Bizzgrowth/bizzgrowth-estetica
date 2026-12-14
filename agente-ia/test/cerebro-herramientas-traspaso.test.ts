/**
 * El agente con IA (`src/cerebro/`): pasar a una persona lo decide el modelo y se respeta (con la nota de lo
 * que ya se sabe y sin prometer un contacto); las redes de seguridad que solo escalan (riesgo vital, crisis, síntoma); el
 * revisor (una reescritura; si vuelve a rechazar, mensaje seguro y nota) y el interruptor. Modelo falso; todo sintético.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { type MaterialRevisor } from '../src/cerebro/cerebro';
import { decisionParaElCerebro, marcasDelMotor, modoCerebro, quedaEnElMotor } from '../src/cerebro/enganche';
import { reglasLocales } from './apoyo-crm-sembrado';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { TEXTO_RIESGO_VITAL } from '../src/motor/reglas';
import { configuracionCerebro } from '../src/nucleo/configuracion';
import type { Decision } from '../src/turnos/decidir';
import { AHORA, CONTEXTO, conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const DATOS = 'Laura Gómez, cédula 52323819, tengo 30 años';
const REGISTRO = ['registrar_datos', { nombres: 'Laura', apellidos: 'Gómez', tipoDocumento: 'CC', numeroDocumento: '52323819', edad: 30 }] as [string, Record<string, unknown>];

describe('pasar a una persona: lo decide el modelo, con los datos para agendar', () => {
  // sin los datos para agendar no se pasa a una persona (salvo una urgencia de salud): el
  // agente le explica que los necesita y los pide. Antes pasaba «vacía» (primera versión).
  // (suite en producción, PER-01 a PER-09 iii): pedir una persona pasa ya,
  // sin exigir los datos (antes,: «NO pasa todavía» y los pedía una vez).
  it('pide una persona sin datos: pasa ya, sin exigirle los datos', async () => {
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno('quiero hablar con una persona', [
      herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide una asesora.' }]),
      texto('Con gusto 🌸 Tu conversación pasa a una persona del equipo.'),
    ]);
    assert.ok(t.r);
    const p = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean };
    assert.equal(p.ok, true);
    assert.equal(t.r.escalar, true);
    assert.equal(t.r.motivo, 'pide_humano');
  });

  it('para agendar sin datos, como siempre: NO pasa todavía y el modelo sabe qué pedirle', async () => {
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno('quiero agendar una asesoría', [
      herramienta(['pasar_a_asesora', { motivo: 'agenda', resumen: 'Quiere agendar.' }]),
      texto('Con gusto 🌸 Para eso necesito tu nombre y apellido, tu documento, tu edad y el servicio que te interesa.'),
    ]);
    const p = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean };
    assert.equal(p.ok, false);
    assert.equal(t.r!.escalar, false);
  });

  it('con los datos dados y el servicio, pasa; la nota dice qué dio, sin los valores', async () => {
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno(`${DATOS}, quiero plan premium y hablar con alguien`, [
      herramienta(REGISTRO, ['buscar_servicio', { consulta: 'plan premium' }], ['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pidió una asesora.' }]),
      texto('Gracias, Laura 🌸 Tu pedido quedó para el equipo.'),
    ]);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'pide_humano');
    assert.match(t.r!.nota!, /datos dados: nombre, apellidos, tipo de documento, número de documento, edad/);
    assert.ok(!(t.r!.nota ?? '').includes('52323819'));
  });

  it('el modelo falla: un mensaje seguro (sin prometer contacto) y una nota; el agente sigue atendiendo', async () => {
    const c = conversacion();
    const t = await c.turno('pásame con alguien', [new Error('gateway 500')]);
    assert.ok(t.r);
    assert.equal(t.r.escalar, false);
    assert.equal(t.r.marcar, true);
    assert.ok(t.r.flags.includes('modelo_sin_respuesta'));
    // S3c: es el primer mensaje: va la identificación.
    assert.match(t.r.texto, /asistente virtual/);
  });

  it('una queja: el modelo la anota para el equipo y sigue la conversación', async () => {
    const c = conversacion();
    const t = await c.turno('pésimo servicio, me dejaron esperando', [
      herramienta(['anotar_para_equipo', { tipo: 'queja', resumen: 'Queja por la espera.' }]),
      texto('Lamento mucho lo que pasó 🌸 Ya lo dejé anotado para el equipo. ¿Te ayudo con algo más?'),
    ]);
    assert.equal(t.r!.escalar, false);
    assert.equal(t.r!.marcar, true);
    assert.equal(t.r!.motivo, 'queja');
  });
});

describe('las redes de seguridad que solo escalan', () => {
  it('riesgo vital marcado por la red: la línea de emergencia sale de inmediato (antes del modelo), nota URGENTE y traspaso', async () => {
    const c = conversacion();
    const orden: string[] = [];
    const t = await c.turno('ya no quiero vivir', [
      (mensajes) => {
        orden.push('modelo');
        assert.match(mensajes.find((m) => m.role === 'system' && m.content?.startsWith('ESTADO'))!.content!, /riesgo vital/);
        return texto('Estoy aquí contigo 🌸 Cuéntame, ¿estás en un lugar seguro ahora?');
      },
    ], {
      marcas: { riesgoVital: true },
      alAvisoInmediato: async (aviso) => {
        orden.push('aviso');
        assert.equal(aviso, TEXTO_RIESGO_VITAL);
      },
    });
    assert.deepEqual(orden, ['aviso', 'modelo']);
    assert.ok(t.r);
    assert.equal(t.r.escalar, true);
    assert.equal(t.r.motivo, 'riesgo_vital');
    assert.match(t.r.nota!, /URGENTE/);
  });

  it('riesgo vital sin envío aparte y el modelo falla: la línea va al principio y pasa a una persona', async () => {
    const c = conversacion();
    const t = await c.turno('me quiero morir', [new Error('plazo')], { marcas: { riesgoVital: true } });
    assert.ok(t.r);
    assert.ok(t.r.texto.startsWith(TEXTO_RIESGO_VITAL));
    assert.equal(t.r.escalar, true);
    assert.equal(t.r.motivo, 'riesgo_vital');
    assert.match(t.r.texto, /123/);
  });

  it('la crisis que clasifica el modelo (sin la red): el 123 y la Línea 106, nota URGENTE, traspaso y, en el turno siguiente, el ESTADO lo recuerda', async () => {
    const c = conversacion();
    const json = (x: object) => texto(JSON.stringify({ afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, tema: 'otro', ...x }));
    const t = await c.turno('ya nada tiene sentido, quisiera desaparecer', [json({ texto: 'Siento mucho que te sientas así 🤍 Aquí estoy para escucharte.', riesgo: 'crisis' })], { primerMensaje: false });
    assert.ok(t.r);
    assert.match(t.r.texto, /\b123\b/);
    assert.match(t.r.texto, /Línea 106/);
    assert.equal(t.r.escalar, true);
    assert.equal(t.r.motivo, 'riesgo_vital');
    assert.match(t.r.nota!, /URGENTE/);
    const t2 = await c.turno('gracias', [json({ texto: 'Aquí sigo contigo 🤍 ¿Hay alguien cerca que te pueda acompañar?', riesgo: 'ninguno' })], { primerMensaje: false });
    const estado = t2.modelo.vistas[0]!.mensajes.find((m) => m.role === 'system' && m.content?.startsWith('ESTADO'))!.content!;
    assert.match(estado, /^crisis: /m);
  });

  it('un síntoma que clasifica el modelo: urgencias, nota al equipo especializado y traspaso', async () => {
    const c = conversacion();
    const t = await c.turno('me hice servicio ayer y tengo el labio morado y frío', [texto(JSON.stringify({ texto: 'Lo que me cuentas hay que revisarlo ya 🌸', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'alerta', tema: 'sensible' }))], { primerMensaje: false });
    assert.ok(t.r);
    assert.equal(t.r.escalar, true);
    assert.equal(t.r.motivo, 'especializado');
    assert.match(t.r.texto, /urgencias/);
  });
});

describe('el revisor: punto de enganche, una reescritura', () => {
  it('rechaza una vez y aprueba la regenerada; recibe tramos, datos con marcadores consistentes y herramientas', async () => {
    const materiales: MaterialRevisor[] = [];
    const c = conversacion({
      revisor: {
        async revisar(m) {
          materiales.push(m);
          // Como haría el revisor: el tramo pregunta por el parqueadero y la candidata no lo responde.
          return /parqueadero/.test(m.tramoActual.join(' ')) && !/parqueadero/.test(m.candidata) ? { ok: false, correcciones: ['No respondiste si hay parqueadero.'] } : { ok: true };
        },
      },
    });
    await c.turno('hola', [texto('¡Hola! 🌸 ¿En qué te ayudo?')]);
    const t = await c.turno(`${DATOS}. ¿Tienen parqueadero?`, [
      herramienta(REGISTRO),
      texto('Gracias, Laura 🌸'),
      (mensajes) => {
        assert.match(mensajes.at(-1)!.content!, /\[Revisión del sistema, no es del cliente\][\s\S]*parqueadero/);
        return texto('Gracias, Laura 🌸 Sí, hay parqueadero cerca.');
      },
    ]);
    assert.ok(t.r);
    assert.equal(t.r.revisiones, 1);
    assert.ok(t.r.flags.includes('revisor:regenerada'));
    assert.match(t.r.texto, /parqueadero/);
    const m = materiales.at(-1)!;
    assert.equal(m.tramos.length, 1, 'el tramo anterior («hola» y su respuesta)');
    assert.deepEqual(m.valores, { nombres: '[NOMBRE_1]', apellidos: '[APELLIDO_1]', tipoDocumento: 'CC', numeroDocumento: '[DOC_1]', edad: '[EDAD_1]' });
    assert.match(m.tramoActual[0]!, /\[NOMBRE_1\] \[APELLIDO_1\], cédula \[DOC_1\], tengo \[EDAD_1\] años/);
    assert.match(m.candidata, /Gracias, \[NOMBRE_1\]/);
    assert.ok(!JSON.stringify(m).includes('52323819') && !JSON.stringify(m).includes('Laura'));
    assert.deepEqual(m.datosRegistrados[0]!.aceptados, ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad']);
    assert.ok(m.herramientas.some((h) => h.nombre === 'registrar_datos' && h.argumentos === '[datos tapados]'));
  });

  it('rechaza también la reescrita: el mensaje seguro y una nota para el equipo; el agente sigue atendiendo', async () => {
    const c = conversacion({ revisor: { revisar: async () => ({ ok: false, correcciones: ['Mal.'] }) } });
    const t = await c.turno('hola, una pregunta', [texto('Uno'), texto('Dos'), texto('Tres')], { primerMensaje: false });
    assert.ok(t.r);
    assert.equal(t.r.revisiones, 1);
    assert.ok(t.r.flags.includes('revisor:no_paso'));
    assert.ok(t.r.flags.includes('modelo_sin_respuesta'));
    assert.ok(!['Uno', 'Dos'].includes(t.r.texto));
    assert.equal(t.r.escalar, false);
    assert.equal(t.r.marcar, true);
  });
});

describe('piezas puras', () => {
  it('consultar_reglas sin el CRM: las reglas del prompt actual por tema', () => {
    const precio = reglasLocales('precio', CONTEXTO);
    assert.ok(precio.some((r) => /\$300\.000/.test(r.texto)));
    assert.ok(precio.every((r) => !/anotar_para_equipo|pasar_a_persona/.test(r.texto)));
    assert.match(reglasLocales('algo raro', CONTEXTO)[0]!.texto, /Temas con reglas/);
  });

  it('el interruptor: AGENTE_CEREBRO=herramientas (y el arranque lo acepta como encendido)', () => {
    assert.equal(modoCerebro({}), 'actual');
    assert.equal(modoCerebro({ AGENTE_CEREBRO: 'encendido' }), 'actual');
    assert.equal(modoCerebro({ AGENTE_CEREBRO: ' Herramientas ' }), 'herramientas');
    assert.equal(configuracionCerebro({ AGENTE_CEREBRO: 'herramientas' }), 'encendido');
    assert.throws(() => configuracionCerebro({ AGENTE_CEREBRO: 'raro' }), /herramientas/);
  });
});
