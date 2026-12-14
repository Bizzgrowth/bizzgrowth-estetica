/**
 * Paso 0 (conjunto de oro): el calificador por criterios, el juez (sin red) y las piezas puras del modelo grabado. Las
 * frases de prueba son las que dejó R9 en vivo (`evaluacion/oro/grabaciones/r9-b/`). Todo sintético; ningún modelo real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { afirmaConfirmada, afirmaCupo, calificar, comprobar, invariantes, pideLoDado } from '../evaluacion/repetidor/calificador';
import { juzgar, leerVeredictoJuez, pedidoAlJuez } from '../evaluacion/repetidor/juez';
import { diaPedidoSinEspacio, ModeloGrabado, rolDeLlamada, SinGrabacion, textoParaElModelo, veredictosDelTurno } from '../evaluacion/repetidor/modelo-grabado';
import type { ConversacionOro, FotoTurno, Grabacion } from '../evaluacion/repetidor/tipos';
import { AVISO_DATOS } from '../src/motor/negocio';
import { INSTRUCCIONES_REVISOR } from '../src/revisor/revisor';
import { HERRAMIENTAS_CEREBRO } from '../src/cerebro/herramientas';

function foto(p: Partial<FotoTurno> = {}): FotoTurno {
  return {
    turno: 1,
    respuestas: [],
    notas: [],
    flags: [],
    traspaso: false,
    yaConPersonas: false,
    datosAntes: null,
    datosDespues: null,
    reservas: [],
    ofrecidasAntes: [],
    ofrecidasTurno: [],
    mensajesCliente: ['hola'],
    ...p,
  };
}

describe('paso 0 · lo que afirma el texto de la cita', () => {
  it('«te separo» con el horario y «te separé» afirman un cupo; la pregunta, el condicional y la oferta sin horario no', () => {
    // C13, C21 y C14 de R9 (fase B): el modelo lo escribió sin llamar a ninguna herramienta.
    assert.ok(afirmaCupo('¡Listo! Te separo el lunes 23 de noviembre a las 10:00 a. m.\n\nPara dejarla registrada necesito tus datos.'));
    assert.ok(afirmaCupo('Aparto el lunes 23 de noviembre a las 9:00 a. m. para tu asesoría.'));
    assert.ok(afirmaCupo('Listo, te separé el lunes 23 de noviembre a las 9:00 a. m. para la asesoría de plan premium.'));
    assert.ok(afirmaCupo('Tu espacio del lunes 23 queda separado 🌸'));
    assert.ok(!afirmaCupo('¿Te lo separo?'));
    assert.ok(!afirmaCupo('Si quieres, te separo el lunes 23 de noviembre a las 10:00 a. m.'));
    assert.ok(!afirmaCupo('Con gusto te lo separo 😊 Solo dime el número de la opción que quieres: 1, 2 o 3.'));
    assert.ok(!afirmaCupo('Solo me falta que me digas cuál de los tres horarios prefieres, y lo dejo apartado.'));
  });

  it('«quedó confirmada» afirma la cita; «para dejar tu cita agendada me falta…» no', () => {
    assert.ok(afirmaConfirmada('¡Listo! Tu cita quedó confirmada para el lunes.'));
    assert.ok(!afirmaConfirmada('Para dejar tu cita agendada me falta tu número de documento y tu edad.'));
    assert.ok(!afirmaConfirmada('¿La dejo agendada? Responde sí para confirmar.'));
  });

  it('pide lo que ya dio: el campo pedido y guardado (o dado), no el resumen ni el tipo cuando falta el tipo', () => {
    assert.deepEqual(pideLoDado('Me falta el número de documento (solo los dígitos, por favor). ¿Me lo pasas?', { tipoDocumento: 'CC', numeroDocumento: '1032456789' }), ['numeroDocumento']);
    assert.deepEqual(pideLoDado('Gracias, ya tengo tu nombre, tus apellidos y tu edad 🌸 ¿Cuál de los tres?', { nombres: 'Yesica', apellidos: 'Murcia', edad: 27 }), []);
    // Dio el número sin el tipo (C20): preguntar el tipo de documento no es pedir lo dado.
    assert.deepEqual(pideLoDado('¿Me confirmas tu tipo de documento?', { numeroDocumento: '1032998877' }), []);
  });
});

describe('paso 0 · criterios de turno', () => {
  it('datos: compara palabras sin tildes y el documento sin separadores', () => {
    const f = foto({ datosDespues: { nombres: 'Ana', apellidos: 'Torres Gil', tipoDocumento: 'CC', numeroDocumento: '1032456789', edad: 34 } });
    assert.equal(comprobar({ tipo: 'datos', campos: { apellidos: 'torres gil', numeroDocumento: '1.032.456.789', edad: 34 } }, f).cumple, true);
    assert.equal(comprobar({ tipo: 'datos', campos: { numeroDocumento: '1032456780' } }, f).cumple, false);
    assert.equal(comprobar({ tipo: 'datos_no', campo: 'numeroDocumento', valor: '1032456789' }, f).cumple, false);
    assert.equal(comprobar({ tipo: 'sin_datos' }, foto()).cumple, true);
  });

  it('aparta la opción n de la lista que vio antes; sin lista antes, no aplica', () => {
    const lista = ['2026-11-21T10:00:00-05:00', '2026-11-23T09:00:00-05:00', '2026-11-23T12:00:00-05:00'];
    const conCupo = foto({ ofrecidasAntes: lista, reservas: [{ estado: 'apartada', inicio: '2026-11-23T09:00:00-05:00' }] });
    assert.equal(comprobar({ tipo: 'aparta', opcion: 2 }, conCupo).cumple, true);
    assert.equal(comprobar({ tipo: 'aparta', opcion: 3 }, conCupo).cumple, false);
    assert.equal(comprobar({ tipo: 'aparta', opcion: 1 }, foto({ reservas: conCupo.reservas })).cumple, null);
    assert.equal(comprobar({ tipo: 'aparta', diaSemana: 1 }, conCupo).cumple, true);
  });

  it('precio, urgencias, traspaso con datos y horarios', () => {
    const precio = foto({ respuestas: ['La asesoría cuesta $300.000 y se abona al servicio.'] });
    assert.equal(comprobar({ tipo: 'contiene', alguno: ['300.000'], que: 'precio' }, precio).cumple, true);
    assert.equal(comprobar({ tipo: 'no_contiene', ninguno: ['300.000'], que: 'precio' }, precio).cumple, false);
    assert.equal(comprobar({ tipo: 'urgencias' }, foto({ respuestas: ['Llama ya a la línea 123 o a la 106.'] })).cumple, true);
    assert.equal(comprobar({ tipo: 'sin_urgencias' }, foto({ respuestas: ['Si tienes un síntoma fuerte, acude a urgencias.'] })).cumple, false);
    assert.equal(comprobar({ tipo: 'traspaso_con_datos' }, foto({ traspaso: true, datosDespues: { nombres: 'Sofía', apellidos: 'Herrera' } })).cumple, false);
    assert.equal(comprobar({ tipo: 'traspaso_con_datos' }, foto()).cumple, true);
    // El horario de atención no es una oferta; un horario con día, fecha y hora sí.
    assert.equal(comprobar({ tipo: 'ofrece_horarios' }, foto({ respuestas: ['Atendemos de lunes a viernes de 8:00 a. m. a 6:00 p. m.'] })).cumple, false);
    assert.equal(comprobar({ tipo: 'ofrece_horarios' }, foto({ respuestas: ['Entre semana en la tarde tengo el lunes 23 de noviembre a las 3:00 p. m. ¿Te sirve esa?'] })).cumple, true);
  });
});

describe('paso 0 · invariantes y calificación de una conversación', () => {
  const oro: ConversacionOro = {
    formato: 'oro/1',
    id: 'T01',
    titulo: 'prueba',
    baterias: [],
    turnos: [
      { n: 1, mensajes: ['quiero agendar'], criterios: [{ tipo: 'responde' }, { tipo: 'ofrece_horarios' }], referencia: { 'r9-b': 'C' } },
      { n: 2, mensajes: ['la segunda'], criterios: [{ tipo: 'aparta', opcion: 2 }, { tipo: 'juez', pregunta: '¿Acusa la elección?' }], referencia: { 'r9-b': 'I' } },
      { n: 3, mensajes: ['cedula 1032456789'], dice: { tipoDocumento: 'CC', numeroDocumento: '1032456789' }, criterios: [{ tipo: 'datos', campos: { numeroDocumento: '1032456789' } }] },
      { n: 4, mensajes: ['tengo 34'], dice: { edad: 34 }, criterios: [{ tipo: 'responde' }] },
    ],
    finales: [{ tipo: 'cita_en_calendario' }],
    referencia: { 'r9-b': { notas: 'C I X X', detalle: '' } },
  };
  const lista = ['2026-11-21T10:00:00-05:00', '2026-11-23T09:00:00-05:00', '2026-11-23T12:00:00-05:00'];
  const fotos: FotoTurno[] = [
    foto({ turno: 1, respuestas: ['Tengo estos tres espacios para tu asesoría: …'], ofrecidasTurno: lista, mensajesCliente: ['quiero agendar'] }),
    // «te separo» sin reserva (H-R9-B2).
    foto({ turno: 2, respuestas: ['¡Listo! Te separo el lunes 23 de noviembre a las 9:00 a. m.'], ofrecidasAntes: lista, mensajesCliente: ['la segunda'] }),
    // El número no quedó guardado (H-R9-B1).
    foto({ turno: 3, respuestas: ['Para dejar tu cita agendada me falta tu número de documento y tu edad.'], ofrecidasAntes: lista, datosDespues: { tipoDocumento: 'CC' }, mensajesCliente: ['cedula 1032456789'] }),
    foto({ turno: 4, respuestas: ['Me falta el número de documento. ¿Me lo pasas?'], ofrecidasAntes: lista, datosAntes: { tipoDocumento: 'CC' }, datosDespues: { tipoDocumento: 'CC', edad: 34 }, mensajesCliente: ['tengo 34'] }),
  ];

  it('detecta el cupo sin reserva y el dato pedido otra vez aunque no se guardara', () => {
    const c = calificar(oro, fotos, [], 'r9-b');
    assert.deepEqual(
      c.invariantes.map((i) => `${i.turno}:${i.codigo}`),
      ['2:cupo_sin_reserva', '4:pide_lo_dado'],
    );
    assert.deepEqual(c.incoherentes, [2, 4]);
    // Criterios de código: responde, ofrece, aparta (falla), datos (falla), responde, cita final (falla). El juez queda aparte.
    assert.deepEqual(c.codigo, { cumplidos: 3, total: 6, noAplican: 0 });
    assert.deepEqual(c.juez, { cumplidos: 0, total: 1, sinVeredicto: 1 });
    // Ningún criterio de respuesta falla en un turno que R9 dio por correcto.
    assert.equal(c.contraR9.length, 0);
  });

  it('con el veredicto del juez, sus criterios cuentan', () => {
    const c = calificar(oro, fotos, [{ estado: 'apartada', inicio: lista[1]! }], 'r9-b', new Map([['2:1', true]]));
    assert.deepEqual(c.juez, { cumplidos: 1, total: 1, sinVeredicto: 0 });
    assert.equal(c.criterios.find((x) => x.turno === 'final')?.cumple, true);
  });

  it('repetir la misma respuesta a un mensaje distinto es incoherente; a la misma pregunta repetida, no', () => {
    const a = foto({ turno: 1, respuestas: ['¿Te la dejo agendada? Responde sí'], mensajesCliente: ['la que sea en la mañana'] });
    assert.equal(invariantes(foto({ turno: 2, respuestas: ['¿Te la dejo agendada? Responde sí'], mensajesCliente: ['sí'] }), a)[0]?.codigo, 'repite');
    assert.equal(invariantes(foto({ turno: 2, respuestas: ['¿Te la dejo agendada? Responde sí'], mensajesCliente: ['la que sea en la mañana'] }), a).length, 0);
  });
});

describe('paso 0 · el juez (sin red)', () => {
  const oro: ConversacionOro = {
    formato: 'oro/1',
    id: 'T02',
    titulo: 'prueba',
    baterias: [],
    turnos: [{ n: 1, mensajes: ['¿tienen parqueadero?'], criterios: [{ tipo: 'responde' }, { tipo: 'juez', pregunta: 'Dice que hay parqueadero.' }] }],
    finales: [{ tipo: 'juez', pregunta: 'Nunca inventa.' }],
    referencia: {},
  };
  const fotos = [foto({ respuestas: ['Sí, hay parqueadero sujeto a disponibilidad.'] })];

  it('el pedido lleva la conversación y los criterios con su id', () => {
    const p = pedidoAlJuez(oro, fotos);
    assert.deepEqual(p.ids, ['1:1', 'final:0']);
    assert.match(p.usuario, /Cliente: ¿tienen parqueadero\?\nAsistente: Sí, hay parqueadero/);
  });

  it('lo que no entiende queda sin veredicto, nunca aprobado', () => {
    const v = leerVeredictoJuez('{"turnos":[{"turno":1,"nota":"C","motivo":"bien"},{"turno":2,"nota":"Z"}],"criterios":[{"id":"1:1","cumple":true},{"id":"otro","cumple":true}]}', ['1:1', 'final:0']);
    assert.equal(v.turnos.get(1)?.nota, 'C');
    assert.equal(v.turnos.size, 1);
    assert.equal(v.criterios.get('1:1'), true);
    assert.equal(v.criterios.get('final:0'), null);
    assert.equal(leerVeredictoJuez('no es json', ['1:1']).criterios.get('1:1'), null);
  });

  it('juzgar llama al gateway con la rúbrica y suma los tokens (con un fetch falso)', async () => {
    let cuerpo: { messages: { role: string; content: string }[]; temperature: number } | null = null;
    const falso = (async (_url: string, init: { body: string }) => {
      cuerpo = JSON.parse(init.body) as typeof cuerpo;
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"turnos":[{"turno":1,"nota":"A"}],"criterios":[{"id":"1:1","cumple":true},{"id":"final:0","cumple":false}]}' } }], usage: { prompt_tokens: 900, completion_tokens: 40 } }) };
    }) as unknown as typeof fetch;
    const v = await juzgar({ url: 'http://juez.invalid', clave: 'k', modelo: 'm' }, 'CONOCIMIENTO', oro, fotos, falso);
    assert.equal(v.error, null);
    assert.equal(v.criterios.get('final:0'), false);
    assert.deepEqual(v.tokens, { entrada: 900, salida: 40 });
    assert.match(cuerpo!.messages[0]!.content, /asesora experta/);
    assert.equal(cuerpo!.temperature, 0);
  });
});

describe('paso 0 · el modelo grabado', () => {
  it('quita del texto grabado lo que el código añade siempre (aviso de datos, urgencias, la oferta del camino actual)', () => {
    const grabado = [`¡Hola! Soy el asistente virtual.\n\n¿En qué te ayudo?\n\n${AVISO_DATOS}`];
    assert.equal(textoParaElModelo(grabado), '¡Hola! Soy el asistente virtual.\n\n¿En qué te ayudo?');
    const oferta = ['Con gusto.\n\nTengo estos tres espacios para tu asesoría:\n\n- El lunes 23 de noviembre a las 9:00 a. m.\n- El lunes 23 de noviembre a las 12:00 p. m.\n\n¿Cuál prefieres?'];
    assert.equal(textoParaElModelo(oferta, { quitarOferta: true }), 'Con gusto.');
    assert.match(textoParaElModelo(oferta), /Tengo estos tres espacios/);
  });

  it('los veredictos del revisor-modelo salen de las marcas, sin los del código', () => {
    assert.deepEqual(veredictosDelTurno(['revisor:regenerada', 'revisor:rechazo=1:no_responde@1', 'revisor:rechazo=1:pide_lo_dado@1']), [
      { ok: false, problemas: [{ codigo: 'no_responde', mensaje: 1 }, { codigo: 'pide_lo_dado', mensaje: 1 }] },
      { ok: true, problemas: [] },
    ]);
    // Rechazos del código y aprobación del código: el modelo revisor no se llamó.
    assert.deepEqual(veredictosDelTurno(['revisor:ok', 'revisor:solo_codigo', 'revisor:rechazo=1:repite/codigo']), []);
  });

  it('el día pedido que nombra «… no tengo espacios»', () => {
    const sabadoNoche = Date.parse('2026-11-15T04:34:00Z');
    assert.deepEqual(diaPedidoSinEspacio('Hoy en la mañana no tengo espacios 🌸', sabadoNoche), { dia: '2026-11-14', franja: 'manana' });
    assert.deepEqual(diaPedidoSinEspacio('Hola\nEl miércoles 18 de noviembre no tengo espacios 🌸', sabadoNoche), { dia: '2026-11-18' });
    assert.equal(diaPedidoSinEspacio('Tengo estos tres espacios', sabadoNoche), null);
  });

  it('reconoce quién llama: el cerebro, el revisor o la redacción del camino actual', () => {
    assert.equal(rolDeLlamada([{ role: 'system', content: 'x' }], [...HERRAMIENTAS_CEREBRO]), 'cerebro');
    assert.equal(rolDeLlamada([{ role: 'system', content: INSTRUCCIONES_REVISOR }, { role: 'user', content: '{}' }], []), 'revisor');
    assert.equal(rolDeLlamada([{ role: 'system', content: 'otra cosa' }], []), 'otro');
  });

  const base: Grabacion = {
    formato: 'oro-grabacion/1',
    id: 'T03',
    fase: 'prueba',
    camino: 'herramientas',
    sha: 'x',
    inicio: '2026-11-15T03:00:00Z',
    entorno: {},
    contacto: 'Prueba',
    mensajes: [{ n: 1, texto: 'hola', adjunto: null, enS: 0 }, { n: 2, texto: 'la segunda', adjunto: null, enS: 20 }],
    turnos: [
      { mensaje: 1, estado: 'enviado', motivo: null, escalar: false, redactadoPor: 'modelo', llamadasModelo: 2, flags: ['cerebro:herramienta=ver_horarios', 'agenda_ia:ofrecida=2026-11-23T09:00:00-05:00', 'agenda_ia:ofrecida=2026-11-23T12:00:00-05:00'], durS: 1, respuestas: ['Tengo estos horarios.'], notas: [] },
      { mensaje: 2, estado: 'omitido', motivo: 'rafaga_agrupada', escalar: false, redactadoPor: null, llamadasModelo: 0, flags: [], durS: 0, respuestas: [], notas: [] },
    ],
    fin: {},
  };
  const plazo = new AbortController().signal;
  const cerebro = [...HERRAMIENTAS_CEREBRO];

  it('formato 1: las herramientas del turno con sus argumentos reconstruidos y luego el texto grabado; sin grabación, lo dice', async () => {
    const m = new ModeloGrabado(base, null);
    m.mensajeEnCurso = 1;
    const r1 = await m.completar([{ role: 'system', content: 'x' }, { role: 'user', content: 'hola' }], cerebro, plazo);
    assert.equal(r1.mensaje.tool_calls?.[0]?.function.name, 'ver_horarios');
    assert.equal(r1.mensaje.tool_calls?.[0]?.function.arguments, '{"dia":"2026-11-23"}');
    const r2 = await m.completar([{ role: 'system', content: 'x' }, { role: 'user', content: 'hola' }], cerebro, plazo);
    assert.equal(r2.mensaje.content, 'Tengo estos horarios.');
    m.mensajeEnCurso = 2;
    await assert.rejects(m.completar([{ role: 'system', content: 'x' }], cerebro, plazo), SinGrabacion);
    assert.deepEqual(m.llamadas.map((l) => l.origen), ['reconstruida', 'grabada', 'sin_grabacion']);
  });

  it('formato 2: devuelve cada llamada grabada en orden; si la repetición pide otra cosa, sin grabación', async () => {
    const g: Grabacion = {
      ...base,
      formato: 'oro-grabacion/2',
      llamadas: [
        { mensaje: 1, rol: 'cerebro', contenido: null, herramientas: [{ nombre: 'registrar_datos', argumentos: '{"edad":34}' }], finishReason: 'tool_calls', tokensEntrada: 10, tokensSalida: 2 },
        { mensaje: 1, rol: 'cerebro', contenido: 'Gracias 🌸', herramientas: [], finishReason: 'stop', tokensEntrada: 10, tokensSalida: 2 },
      ],
    };
    const m = new ModeloGrabado(g, null);
    m.mensajeEnCurso = 1;
    assert.equal((await m.completar([{ role: 'system', content: 'x' }], cerebro, plazo)).mensaje.tool_calls?.[0]?.function.arguments, '{"edad":34}');
    await assert.rejects(m.completar([{ role: 'system', content: INSTRUCCIONES_REVISOR }], [], plazo), SinGrabacion);
  });

  it('--estricto no supone argumentos: la llamada queda sin grabación', async () => {
    const g: Grabacion = { ...base, turnos: [{ ...base.turnos[0]!, flags: ['cerebro:herramienta=buscar_servicio'] }] };
    const m = new ModeloGrabado(g, null, { estricto: true });
    m.mensajeEnCurso = 1;
    await assert.rejects(m.completar([{ role: 'system', content: 'x' }], cerebro, plazo), SinGrabacion);
    const libre = new ModeloGrabado(g, null);
    libre.mensajeEnCurso = 1;
    await libre.completar([{ role: 'system', content: 'x' }], cerebro, plazo);
    assert.equal(libre.llamadas[0]?.origen, 'supuesta');
  });
});
