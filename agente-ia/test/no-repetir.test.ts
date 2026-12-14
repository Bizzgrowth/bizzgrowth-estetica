/**
 * la IA no repite lo que ya dijo. Queja del equipo: «lo mal que está respondiendo y repetido
 * el agente, tanto en texto como en voz… está repitiendo lo mismo». Los patrones medidos en 375 conversaciones reales de la
 * línea 304, como diálogos INVENTADOS de varios turnos (ningún texto de un cliente real):
 *  1. el precio de la asesoría, que incluye consulta y fotos y que se abona, en casi cada respuesta;
 *  2. «¿Te gustaría agendar la asesoría?» al final de cada mensaje y otra vez en la despedida;
 *  3. «no tengo información de esa campaña… lo dejo anotado» en cada turno;
 *  4. «Soy el asistente virtual…» otra vez en el segundo o el tercer mensaje (la marca no quedaba si el modelo se presentaba solo);
 *  5. muletillas al empezar («Buena pregunta.», «Perfecto, eso encaja muy bien…»);
 *  6. la voz para el precio, los cupos o una lista, y la voz que se comía la explicación (seudonimización de más).
 * Lo que ella vuelve a pedir sí se responde. Todo sintético.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { MOTIVO_REPITE_LO_DICHO } from '../src/cerebro/cerebro';
import { FLAG_IDENTIFICACION_CEREBRO, FLAG_IDENTIFICACION, conIdentificacionDelPrimero } from '../src/turnos/identificacion';
import { lineaYaDicho, loQuePide, loYaDicho, repeticiones, sinMuletilla, sinRepetir } from '../src/cerebro/ya-dicho';
import { esParaHablar, FLAG_NOTA_DE_VOZ, razonDeVoz, textoParaVoz } from '../src/voz/voz';
import { AHORA, conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const PRIMERA =
  'El Plan total combina plan base, complementos y plan premium según lo que necesites.\n\nLa asesoría cuesta $300.000 e incluye la consulta con el profesional y las fotos del antes y el después; si decides hacerte el servicio, ese valor se abona al total.\n\n¿Te gustaría agendar tu asesoría?';
const REPETIDA =
  'Te entiendo: el Plan total no tiene un precio fijo porque depende de las zonas y la cantidad de producto que defina el profesional.\n\nLa asesoría cuesta $300.000 e incluye la consulta con el profesional y las fotos del antes y el después; si decides hacerte el servicio, ese valor se abona al total.\n\n¿Te gustaría agendar tu asesoría?';

describe('lo ya dicho (puro)', () => {
  it('el precio, que se abona, qué incluye y la oferta de agendar ya dichos: si vuelve a pedir el precio de un servicio, solo la explicación', () => {
    const y = loYaDicho([PRIMERA]);
    const pide = loQuePide('pero más o menos cuánto cuesta el servicio');
    assert.deepEqual(new Set(repeticiones(REPETIDA, y, pide)), new Set(['precio', 'abono', 'incluye', 'ofrece_agendar']));
    const r = sinRepetir(REPETIDA, y, pide);
    assert.equal(r.texto, 'Te entiendo: el Plan total no tiene un precio fijo porque depende de las zonas y la cantidad de producto que defina el profesional.');
    assert.match(lineaYaDicho(y)!, /ya le dijiste en esta conversación: el valor de la asesoría · que se abona al servicio · qué incluye la asesoría/);
  });

  it('si pregunta el precio de la asesoría, se le responde aunque ya se le hubiera dicho', () => {
    const y = loYaDicho([PRIMERA]);
    const t = 'La asesoría cuesta $300.000 e incluye la consulta con el profesional y las fotos del antes y el después.';
    assert.deepEqual(repeticiones(t, y, loQuePide('¿qué precio tiene? la asesoría')), []);
    assert.equal(sinRepetir(t, y, loQuePide('¿cuánto vale la consulta?')).texto, t);
  });

  it('preguntó un precio y la respuesta solo tenía el de la asesoría: no queda sin responder', () => {
    const y = loYaDicho([PRIMERA]);
    const t = '¡Buenas noches!\n\nLa asesoría tiene un valor de $300.000 y se abona al servicio.\n\n¿Qué te gustaría mejorar?';
    assert.match(sinRepetir(t, y, loQuePide('buenas noches, qué costo tiene')).texto, /\$300\.000/);
    // La comprobación suave tampoco le pide quitarlo (si no, la reescritura la dejaba sin el precio que preguntó).
    assert.deepEqual(repeticiones('La asesoría cuesta $300.000 y se abona al servicio.', y, loQuePide('y cuánto vale?')), []);
    // Con algo más que sí habla del precio, el de la asesoría ya dicho sigue siendo repetición.
    assert.deepEqual(new Set(repeticiones(REPETIDA, y, loQuePide('y cuánto vale?'))), new Set(['precio', 'abono', 'incluye', 'ofrece_agendar']));
  });

  it('la cola del precio se recorta sin romper la frase ni la lista de horarios', () => {
    const y = loYaDicho([PRIMERA]);
    const pide = loQuePide('Surcos');
    const a = sinRepetir('Los surcos se trabajan con plan base.\n\nEl precio depende de la zona y del producto, así que se define en la asesoría, que cuesta $300.000 y se abona al servicio si decides continuar.', y, pide);
    assert.equal(a.texto, 'Los surcos se trabajan con plan base.\n\nEl precio depende de la zona y del producto, así que se define en la asesoría.');
    const b = sinRepetir('Tengo hoy 11:00 a. m. y 1:00 p. m., y mañana a las 8:00 a. m.; cuesta $300.000 y se abona al servicio.', y, loQuePide('¿para hoy?'));
    assert.equal(b.texto, 'Tengo hoy 11:00 a. m. y 1:00 p. m., y mañana a las 8:00 a. m.');
  });

  it('otro monto (el precio publicado de un servicio) no es repetición', () => {
    const y = loYaDicho([PRIMERA]);
    const t = 'La limpieza facial tiene un precio de $180.000.';
    assert.equal(sinRepetir(t, y, loQuePide('y la limpieza?')).texto, t);
  });

  it('«no tengo información de esa campaña» se dice una vez: el turno siguiente no lo repite (si ella no la vuelve a nombrar)', () => {
    const y = loYaDicho(['De Promo Aniversario no tengo información para darte hoy, así que lo dejo anotado para que lo revisen.\n\n¿Con quién tengo el gusto?']);
    const t = 'Gracias, Sara. De Promo Aniversario no tengo información para darte hoy, así que no te adelanto nada y lo dejo anotado.\n\n¿Qué te gustaría mejorar?';
    assert.equal(sinRepetir(t, y, loQuePide('Sara Gómez')).texto, 'Gracias, Sara.\n\n¿Qué te gustaría mejorar?');
    assert.match(lineaYaDicho(y)!, /que no tienes información de «promo aniversario» \(eso ya quedó para el equipo: no lo vuelvas a mencionar\)/);
    // Otra cosa que no tiene publicada (un tema nuevo) sí se dice.
    const otra = 'La financiación no la tengo publicada; lo dejo anotado para el equipo.';
    assert.equal(sinRepetir(otra, y, loQuePide('¿tienen financiación?')).texto, otra);
    // Si ella vuelve a preguntar por la campaña, se le contesta.
    assert.deepEqual(repeticiones(t, y, loQuePide('¿y lo de promo aniversario?')), []);
  });

  it('la oferta de agendar no se repite ni en la despedida; la elección entre horarios sí queda', () => {
    const y = loYaDicho(['Con gusto 😊 Si más adelante quieres revisar los cupos para la asesoría, aquí estoy.']);
    const despedida = 'Con gusto 😊 Cuando quieras retomarlo, aquí te comparto los cupos para la asesoría.\n\nQue tengas un buen día.';
    assert.equal(sinRepetir(despedida, y, loQuePide('No por ahora, gracias')).texto, 'Con gusto 😊\n\nQue tengas un buen día.');
    const conHorarios = 'Te comparto los cupos:\n1) lunes 23 a las 8:00 a. m.\n2) martes 24 a las 8:00 a. m.\n\n¿Cuál prefieres?';
    assert.equal(sinRepetir(conHorarios, y, loQuePide('sí, por favor')).texto, conHorarios);
    // La oferta con la alternativa de una asesora no se toca (y su «¿Qué prefieres?» tampoco queda huérfano).
    const conAsesora = 'Si quieres, te paso con una asesora o te agendo la asesoría. ¿Qué prefieres?';
    assert.equal(sinRepetir(conAsesora, loYaDicho(['¿Te gustaría agendar tu asesoría?']), loQuePide('no sé')).texto, conAsesora);
  });

  it('la presentación no se repite después del primer mensaje (salvo que pregunte si es un bot)', () => {
    const y = loYaDicho(['¡Hola! Soy el asistente virtual del negocio. ¿En qué te ayudo?']);
    const t = 'Hola, soy el asistente virtual de Negocio Ejemplo 😊 No pude ver la foto; ¿me cuentas qué te gustaría mejorar?';
    assert.equal(sinRepetir(t, y, loQuePide('[foto]')).texto, 'No pude ver la foto; ¿me cuentas qué te gustaría mejorar?');
    assert.equal(sinRepetir(t, y, loQuePide('¿eres un bot?')).texto, t);
    assert.equal(sinRepetir(t, y, loQuePide('[foto]'), { primerMensaje: true }).texto, t);
  });

  it('nunca quita la línea de seguridad, nunca deja el texto vacío y respeta «¿me repites?»', () => {
    const y = loYaDicho(['Si es fuerte o empeora, ve a urgencias o llama al 123.', PRIMERA]);
    const urgencia = 'Si es fuerte o empeora, ve a urgencias o llama al 123.';
    assert.equal(sinRepetir(urgencia, y, loQuePide('me sigue doliendo')).texto, urgencia);
    const todo = 'La asesoría cuesta $300.000 y se abona al total.';
    assert.equal(sinRepetir(todo, y, loQuePide('ok')).texto, todo, 'si no queda nada, el texto tal cual');
    assert.equal(sinRepetir(REPETIDA, y, loQuePide('no entendí, ¿me repites?')).texto, REPETIDA);
  });

  it('sin muletillas al empezar', () => {
    assert.equal(sinMuletilla('Buena pregunta. El Plan total combina varias técnicas.').texto, 'El Plan total combina varias técnicas.');
    assert.equal(sinMuletilla('Perfecto, eso encaja muy bien con lo que buscas. El plan premium relaja la frente.').texto, 'El plan premium relaja la frente.');
    assert.equal(sinMuletilla('Claro que sí 😊\n\nPara diciembre tengo estos cupos.').texto, 'Para diciembre tengo estos cupos.');
    assert.equal(sinMuletilla('¡Perfecto! Te cuento cómo es la asesoría.').texto, 'Te cuento cómo es la asesoría.');
    assert.equal(sinMuletilla('Con gusto te cuento.').texto, 'Con gusto te cuento.');
    assert.equal(sinMuletilla('¡Perfecto!').texto, '¡Perfecto!', 'sola no se quita');
  });
});

describe('el cerebro no repite (varios turnos con el modelo falso)', () => {
  it('el modelo vuelve a decir el precio y la oferta: el ESTADO se lo advierte, la comprobación pide reescribir y, si insiste, el código lo quita', async () => {
    const c = conversacion();
    await c.turno('Hola, quiero información del Plan total', [texto(PRIMERA)]);
    const t = await c.turno('pero más o menos cuánto cuesta el servicio', [texto(REPETIDA), texto(REPETIDA)]);
    assert.ok(t.r);
    assert.doesNotMatch(t.r.texto, /\$300\.000|se abona|¿Te gustaría agendar/);
    assert.match(t.r.texto, /depende de las zonas/);
    const estado = t.modelo.vistas[0]!.mensajes.find((m) => m.role === 'system' && m.content?.startsWith('ESTADO'))!.content!;
    assert.match(estado, /ya le dijiste en esta conversación: el valor de la asesoría/);
    assert.match(estado, /cómo escribir: primero lo que acaba de escribir/);
    assert.ok(t.r.flags.includes(`cerebro:suave=${MOTIVO_REPITE_LO_DICHO}`), t.r.flags.join(','));
    assert.ok(t.r.flags.some((f) => f.startsWith('cerebro:sin_repetir=')), t.r.flags.join(','));
    const correccion = t.modelo.vistas[1]!.mensajes.map((m) => m.content ?? '').find((x) => x.includes('Repites lo que ya le dijiste'));
    assert.ok(correccion, 'la segunda llamada lleva la corrección');
  });

  it('la campaña que no conoce pasa al equipo en ese mismo turno sin pedirle los datos (traspaso interno, motivo promocion)', async () => {
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno('quiero saber todo de la MegaPromo', [
      herramienta(['pasar_a_asesora', { motivo: 'promocion', resumen: 'Pregunta por la campaña MegaPromo, que no está entre las vigentes.' }]),
      texto('De MegaPromo no tengo el detalle, lo estoy revisando 🌸 Mientras tanto, ¿qué te gustaría mejorar?'),
    ]);
    assert.ok(t.r);
    assert.equal(t.r.escalar, true);
    const r = resultadoDe(t.modelo.vistas, 'pasar_a_asesora')!;
    assert.notEqual(r['ok'], false, JSON.stringify(r));
    assert.doesNotMatch(t.r.texto, /nombre|documento|edad/i, 'no le pide los datos por la campaña');
  });

  it('se presentó solo en el primer mensaje: queda la marca (el turno siguiente no se vuelve a identificar)', async () => {
    const c = conversacion();
    const t = await c.turno('Hola', [texto('¡Hola! Soy el asistente virtual del negocio 🌸 ¿Qué te gustaría mejorar?')]);
    assert.ok(t.r);
    assert.ok(t.r.flags.includes(FLAG_IDENTIFICACION_CEREBRO), t.r.flags.join(','));
  });

  it('sin la muletilla del principio', async () => {
    const c = conversacion();
    await c.turno('Hola', [texto('¡Hola! Soy el asistente virtual del negocio 🌸 ¿Qué te gustaría mejorar?')]);
    const t = await c.turno('¿el plan premium duele?', [texto('Buena pregunta. El plan premium se aplica con agujas muy finas y se siente como un pellizco corto.')]);
    assert.ok(t.r);
    assert.equal(t.r.texto, 'El plan premium se aplica con agujas muy finas y se siente como un pellizco corto.');
  });
});

describe('identificación y voz', () => {
  it('el texto del motor que ya dice que es el asistente virtual también deja la marca', () => {
    const d = conIdentificacionDelPrimero({ respuesta: 'Hola, soy el asistente virtual del negocio. ¿En qué te ayudo?', motivo: null, flags: [] as string[] }, true);
    assert.ok(d.flags.includes(FLAG_IDENTIFICACION));
    assert.equal(d.respuesta, 'Hola, soy el asistente virtual del negocio. ¿En qué te ayudo?');
  });

  it('la voz no se usa para un precio ni una lista; a quien escribe, nunca; si ella mandó un audio, sigue en audio (D-A1)', () => {
    const conPrecio = 'La asesoría es con un profesional que revisa tu caso y te arma un plan personalizado con el valor exacto del servicio; cuesta $300.000 y se abona al servicio si decides continuar con él.';
    assert.equal(esParaHablar(conPrecio), false);
    assert.equal(razonDeVoz({ respuesta: conPrecio, escalar: false, motivo: null, flags: [] }, { azar: () => 0 }), null);
    const sinPrecio = 'La asesoría es con un profesional que revisa tu caso, escucha lo que quieres mejorar y te arma un plan personalizado con el valor exacto del servicio antes de hacer nada.';
    assert.equal(razonDeVoz({ respuesta: sinPrecio, escalar: false, motivo: null, flags: [] }, { azar: () => 0 }), null, 'escribió: texto');
    assert.equal(razonDeVoz({ respuesta: conPrecio, escalar: false, motivo: null, flags: [FLAG_NOTA_DE_VOZ] }), 'audio_cliente');
  });

  it('la voz no se come la presentación ni la explicación del Plan total', () => {
    const t = '¡Hola! Soy el asistente virtual del negocio.\n\nEl Plan total es un conjunto de servicios inyectables de plan integral.';
    const v = textoParaVoz(t, []);
    assert.match(v, /Soy el asistente virtual/);
    assert.match(v, /conjunto de servicios inyectables/);
  });
});
