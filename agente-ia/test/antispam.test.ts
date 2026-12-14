/**
 * (sandbox, conversación 15): «a» muchas veces seguidas y la IA respondía cada una (17 respuestas y
 * 17 llamadas al modelo en un minuto). Ruido o repetido: solo se responde el primero; con demasiadas respuestas en poco
 * tiempo, la IA calla hasta que baje. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { idiomaDelTexto } from '../src/turnos/ingles';
import { decidirSpam, esRuido, FLAG_SPAM_REPETIDO, FLAG_SPAM_RUIDO, huella, LIMITE_RESPUESTAS, MOTIVO_SPAM_RUIDO, MOTIVO_SPAM_VELOCIDAD, PREFIJO_HUELLA, type TurnoReciente } from '../src/turnos/antispam';

const enviado = (flags: string[] = [], haceMin = 0.2): TurnoReciente => ({ estado: 'enviado', flags, haceMin });
const omitido = (flags: string[] = [], haceMin = 0.1): TurnoReciente => ({ estado: 'omitido', flags, haceMin });

describe('qué es ruido', () => {
  for (const t of ['a', '.', '??', '😊😊', 'aaaa', 'jajaja', 'kk', '...', 'xdxd']) it(`«${t}» es ruido`, () => assert.equal(esRuido(t), true));
  for (const t of ['sí', 'no', 'ok', '1', '2', 'hola', 'la segunda', 'quiero una cita', 'gracias', 'plan premium?']) it(`«${t}» no es ruido`, () => assert.equal(esRuido(t), false));
  it('una foto o un audio sin texto no es ruido', () => assert.equal(esRuido('', ['image']), false));
});

describe('se responde al primer ruido y no a los siguientes', () => {
  it('el primer «a» se responde y queda marcado', () => {
    const d = decidirSpam('a', null, [enviado(['saludo'])]);
    assert.equal(d.omitir, null);
    assert.ok(d.marcas.includes(FLAG_SPAM_RUIDO));
  });

  it('el segundo «a», con el último respondido marcado como ruido, se omite', () => {
    assert.equal(decidirSpam('a', null, [enviado([FLAG_SPAM_RUIDO])]).omitir, MOTIVO_SPAM_RUIDO);
  });

  it('el tercero también, aunque el anterior ya se omitiera', () => {
    assert.equal(decidirSpam('a', null, [omitido([FLAG_SPAM_RUIDO]), enviado([FLAG_SPAM_RUIDO])]).omitir, MOTIVO_SPAM_RUIDO);
  });

  it('un mensaje con contenido después del ruido sí se responde', () => {
    assert.equal(decidirSpam('me llamo maria y quiero agendar', null, [omitido([FLAG_SPAM_RUIDO]), enviado([FLAG_SPAM_RUIDO])]).omitir, null);
  });

  it('pasados 10 minutos, el ruido se vuelve a responder una vez', () => {
    assert.equal(decidirSpam('a', null, [enviado([FLAG_SPAM_RUIDO], 12)]).omitir, null);
  });

  it('un mensaje con contenido repetido NO se calla aquí si la agenda lo está pidiendo (la agenda lo pasa a una asesora,  B1)', () => {
    // : antes la huella nunca se comparaba y este caso pasaba sin marcas de la agenda. Ahora el
    // mismo texto 3 veces seguidas es ruido SALVO que la agenda esté pidiendo algo: los turnos anteriores llevan su marca
    // (`agenda_ia:pide_datos`), como en la conversación real de B1.
    const h = `${PREFIJO_HUELLA}${huella('sí, soy mayor de edad')}`;
    assert.equal(decidirSpam('sí, soy mayor de edad', null, [enviado([h, 'agenda_ia:pide_datos']), enviado([h, 'agenda_ia:pide_datos'])]).omitir, null);
    // O si quien llama lo sabe (opción).
    assert.equal(decidirSpam('sí, soy mayor de edad', null, [enviado([h]), enviado([h])], { agendaPideDatos: true }).omitir, null);
  });
});

describe('F-10: el mismo texto con contenido repetido 3 veces seguidas es ruido', () => {
  const h = `${PREFIJO_HUELLA}${huella('hola')}`;
  it('«hola» ×6: se responden los dos primeros y desde el tercero se omite, con su marca', () => {
    assert.equal(decidirSpam('hola', null, []).omitir, null);
    assert.equal(decidirSpam('Hola', null, [enviado([h])]).omitir, null);
    const tercero = decidirSpam('hola', null, [enviado([h]), enviado([h])]);
    assert.equal(tercero.omitir, MOTIVO_SPAM_RUIDO);
    assert.ok(tercero.marcas.includes(FLAG_SPAM_RUIDO) && tercero.marcas.includes(FLAG_SPAM_REPETIDO) && tercero.marcas.includes(h));
    // Los omitidos también cuentan como seguidos (llevan la huella).
    assert.equal(decidirSpam('HOLA', null, [omitido([h]), omitido([h]), enviado([h]), enviado([h])]).omitir, MOTIVO_SPAM_RUIDO);
  });
  it('si en medio hubo otro mensaje, ya no son seguidos', () => {
    const otro = `${PREFIJO_HUELLA}${huella('quiero info del plan premium')}`;
    assert.equal(decidirSpam('hola', null, [enviado([h]), enviado([otro]), enviado([h])]).omitir, null);
  });
  it('fuera de la ventana de 10 minutos no cuentan', () => {
    assert.equal(decidirSpam('hola', null, [enviado([h], 2), enviado([h], 12)]).omitir, null);
  });
  it('una urgencia nunca se omite, aunque se repita', () => {
    const u = `${PREFIJO_HUELLA}${huella('me duele mucho, ayuda')}`;
    assert.equal(decidirSpam('me duele mucho, ayuda', null, [enviado([u]), enviado([u])], { urgente: true }).omitir, null);
  });
  it('un adjunto repetido no es un texto repetido', () => {
    const vacio = `${PREFIJO_HUELLA}${huella('')}`;
    assert.equal(decidirSpam('', ['image'], [enviado([vacio]), enviado([vacio])]).omitir, null);
  });
});

describe('velocidad', () => {
  it(`con ${LIMITE_RESPUESTAS} respuestas en 3 minutos, un ruido se omite pero un mensaje con contenido sí se responde`, () => {
    const muchas = Array.from({ length: LIMITE_RESPUESTAS }, (_, i) => enviado([], i * 0.3));
    assert.equal(decidirSpam('a', null, muchas).omitir, MOTIVO_SPAM_VELOCIDAD);
    assert.equal(decidirSpam('me llamo maria, quiero agendar una asesoría', null, muchas).omitir, null);
  });

  it(`con el doble (${LIMITE_RESPUESTAS * 2}), también el contenido se omite: un bot que escribe frases distintas`, () => {
    const muchas = Array.from({ length: LIMITE_RESPUESTAS * 2 }, (_, i) => enviado([], i * 0.1));
    assert.equal(decidirSpam('otra pregunta distinta', null, muchas).omitir, MOTIVO_SPAM_VELOCIDAD);
  });

  it('con menos, o más viejas, se responde', () => {
    assert.equal(decidirSpam('otra pregunta', null, Array.from({ length: LIMITE_RESPUESTAS - 1 }, () => enviado())).omitir, null);
    assert.equal(decidirSpam('otra pregunta', null, Array.from({ length: LIMITE_RESPUESTAS }, () => enviado([], 5))).omitir, null);
  });
});

describe('el ruido no cambia el idioma', () => {
  it('«a» repetido (una ráfaga de spam) no es inglés', () => assert.notEqual(idiomaDelTexto(['a', 'a', 'a', 'a', 'a', 'a'].join(String.fromCharCode(10))), 'en'));
  it('una frase en inglés sigue siendo inglés', () => assert.equal(idiomaDelTexto('Hi, how much is a consultation?'), 'en'));
});

