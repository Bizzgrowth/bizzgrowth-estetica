/**
 * Quitar la promesa de inmediatez sin partir las horas («1:50 p. m.»). Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ContextoAgente } from '../src/comun/contratos';
import { quitarFrasesConMarcador, quitarTraspaso, verificarSalida } from '../src/llm/verificar-salida';
import { aplicarRedaccionModelo, decidir, type EstadoConversacion } from '../src/turnos/decidir';
import { formatearMensaje, frasesDe } from '../src/turnos/formato';
import { sinPromesaInmediata, TEXTO_SOLO_PROMESA, textoCuandoEscribe } from '../src/turnos/horario';

/** Sábado a las 14:28 del negocio (UTC−5): el lunes es festivo, escribe una persona el martes. */
const SABADO_1428 = new Date('2026-10-31T19:28:00Z');
const MARTES = 'el martes desde las 8:00 a. m.';
/** el traspaso es interno: fuera de horario ya no se añade «El equipo atiende el chat…». */
const AVISO = textoCuandoEscribe(MARTES);
/** Lo que promete inmediatez y no puede salir fuera de horario. */
const PROMETE = /\bya te comunico\b|\bte comunico ya\b|\bdame un momento\b|\ben un momento\b|\benseguida\b|\bahorita\b|\bde inmediato\b|\ben breve\b|\bya le paso\b/i;
/** Una hora mutilada como la de producción: «1:50. m.» (sin la «p») o «1:50.» seguido de minúscula. */
const HORA_MUTILADA = /:\d{2}\.\s?m\.|\d:\d{2}\.\s+\p{Ll}/u;
/** Las horas de un texto: «1:50 p. m.», «8:00 a.m.», «3 pm», «10:00am», «4:15 PM», «8:30», «10:00». */
const HORA = /\b\d{1,2}(?::\d{2})?\s?(?:[ap]\.\s?m\.|[ap]m\b)|\b\d{1,2}:\d{2}\b/giu;
const horas = (texto: string): string[] => texto.match(HORA) ?? [];

/** «las 1.» en la salida sin estar en la entrada: la hora perdió sus minutos. */
function sinHorasMutiladas(entrada: string, salida: string): void {
  assert.doesNotMatch(salida, HORA_MUTILADA, salida);
  for (const corta of salida.match(/\blas? \d{1,2}\.(?=\s|$)/gu) ?? []) assert.ok(entrada.includes(corta), `«${corta}» no estaba en la entrada: ${salida}`);
}

const IDENTIFICADA: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
function contexto(): ContextoAgente {
  return {
    cuentaId: '00000000-0000-0000-0000-000000000001',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-000000000671', nombre: 'Persona Ejemplo', nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

const REGISTRADO = 'Ya quedó registrado tu interés en la asesoría para las 1:50 p. m.';
const CASO_671 = `${REGISTRADO} Una persona del equipo te escribe en un momento para confirmarte la cita.`;
const CASO_671_COMUNICO = `${REGISTRADO} Ya te comunico con una asesora para confirmarte la cita.`;

describe('conversación 671: al quitar la promesa, la hora no se mutila', () => {
  it('los dos casos reproducidos: queda la frase de la hora entera y, en lugar de la promesa, cuándo escribe una persona', () => {
    for (const texto of [CASO_671, CASO_671_COMUNICO]) {
      const salida = sinPromesaInmediata(texto, MARTES);
      assert.equal(salida, `${REGISTRADO}`);
      sinHorasMutiladas(texto, salida);
    }
  });

  it('de punta a punta: lo que redacta el modelo al pasar a una persona el sábado a las 14:28', () => {
    const decision = decidir('quiero agendar la asesoría a la 1:50 pm', 'pending', IDENTIFICADA, contexto(), [], { ahora: SABADO_1428 });
    assert.equal(decision.cuandoEscribePersona, MARTES);
    for (const texto of [CASO_671, CASO_671_COMUNICO]) {
      const d = aplicarRedaccionModelo(decision, { texto, escalar: true, motivo: 'pide_humano', flags: [] }, false);
      assert.equal(d.respuesta, formatearMensaje(`${REGISTRADO}`));
      assert.ok((d.respuesta ?? '').includes('1:50 p. m.'), d.respuesta ?? '');
      assert.doesNotMatch(d.respuesta ?? '', PROMETE);
    }
  });

  it('«a. m.» y «p. m.» en sus distintas formas: ni cortan la hora ni impiden separar la frase siguiente', () => {
    for (const hora of ['1:50 p. m.', '1:50 p.m.', '1:50 pm', '1:50 PM', '8 a. m.', '8:00 a.m.', '10:00am', '11:15 a. m.', '2 p. m']) {
      const fin = hora.endsWith('.') ? hora : `${hora}.`;
      const esperado = `Quedó tu asesoría para las ${fin}`;
      // La promesa en la frase siguiente.
      if (hora !== '2 p. m') assert.equal(sinPromesaInmediata(`Quedó tu asesoría para las ${fin} Una persona del equipo te escribe en un momento.`, MARTES), esperado, hora);
      // La promesa en la misma frase, tras «y», tras «, y» con su sujeto delante, o pegada a la hora.
      assert.equal(sinPromesaInmediata(`Quedó tu asesoría para las ${hora} y ya te comunico con una asesora.`, MARTES), esperado, hora);
      assert.equal(sinPromesaInmediata(`Quedó tu asesoría para las ${hora}, y una asesora te escribe en un momento.`, MARTES), esperado, hora);
      assert.equal(sinPromesaInmediata(`Quedó tu asesoría para las ${hora} ya te comunico con una asesora`, MARTES), esperado, hora);
    }
  });

  it('«8:30», «10:00» y la hora sin minutos: los «:» de la hora nunca son el corte', () => {
    const casos: [string, string][] = [
      ['Tu asesoría quedó para el jueves a las 8:30. En un momento una asesora te escribe.', `Tu asesoría quedó para el jueves a las 8:30.`],
      ['Te esperamos a las 10:00; ya te comunico con una asesora.', `Te esperamos a las 10:00.`],
      ['Quedó a las 10:00 y en un momento una asesora te escribe.', `Quedó a las 10:00.`],
      ['Tu cita es a las 10. En un momento una asesora te escribe.', `Tu cita es a las 10.`],
      ['Nota: tu cita es a las 8:30 y ya te comunico con una asesora.', `Nota: tu cita es a las 8:30.`],
      ['Anoté las 10:00 y las 11:30, ya te comunico con una asesora.', `Anoté las 10:00 y las 11:30.`],
      // Un separador de verdad («:» sin hora, «;») sigue cortando como antes.
      ['Como asistente virtual no puedo darte indicaciones médicas: ya te comunico con una asesora.', `Como asistente virtual no puedo darte indicaciones médicas.`],
      ['Revisa https://ejemplo.com: ya te comunico con una asesora.', `Revisa https://ejemplo.com.`],
      // Los «:» de una URL tampoco son el corte (antes: «Visita https.»), y el enlace es un dato que se conserva.
      ['Visita https://ejemplo.com y ya te comunico con una asesora.', `Visita https://ejemplo.com.`],
      ['Te dejo el enlace https://ejemplo.com/agenda, ya te comunico con una asesora.', `Te dejo el enlace https://ejemplo.com/agenda.`],
    ];
    for (const [entrada, esperado] of casos) {
      const salida = sinPromesaInmediata(entrada, MARTES);
      assert.equal(salida, esperado, entrada);
      sinHorasMutiladas(entrada, salida);
    }
  });

  it('el dato y la promesa en la misma frase sin dónde cortar: queda el dato, sin las palabras de la promesa, y el aviso', () => {
    assert.equal(sinPromesaInmediata('Te comunico ya con una asesora para tu cita de las 10:00 a. m.', MARTES), `Te comunico con una asesora para tu cita de las 10:00 a. m.`);
    assert.equal(sinPromesaInmediata('Dame un momento y te comunico con una asesora para tu cita de las 8:30 a. m.', MARTES), `Te comunico con una asesora para tu cita de las 8:30 a. m.`);
    assert.equal(sinPromesaInmediata('Una asesora te escribe de inmediato para confirmarte lo de las 1:50 p. m.', MARTES), `Una asesora te escribe para confirmarte lo de las 1:50 p. m.`);
    // Sin dato, la frase de la promesa se va entera (como antes).
    assert.equal(sinPromesaInmediata('Listo, ya le paso tu caso a una asesora.', MARTES), TEXTO_SOLO_PROMESA);
  });

  it('varias líneas, listas y emojis: solo cambia la frase de la promesa; las demás líneas, intactas', () => {
    const lista = '¡Hola! 🌸\nEstos son los horarios del jueves:\n- 8:30 a. m.\n- 10:00 a. m.\n- 2:15 p. m.';
    assert.equal(sinPromesaInmediata(`${lista}\nYa te comunico con una asesora para elegir uno 💖`, MARTES), `${lista}`);
    assert.equal(
      sinPromesaInmediata('Tu cita quedó para el jueves a las 3:00 p. m. 💖 Ya te comunico con una asesora 🌸\n\nGracias por escribirnos.', MARTES),
      `Tu cita quedó para el jueves a las 3:00 p. m. 💖

Gracias por escribirnos.`,
    );
    // Una línea sin promesa no se toca, ni siquiera sus espacios.
    const otra = 'El resultado se ve de inmediato.  Dura unos meses.';
    assert.equal(sinPromesaInmediata(`${otra}\nTu asesoría: jueves 1:50 p. m. Enseguida te escribe una asesora.`, MARTES), `${otra}\nTu asesoría: jueves 1:50 p. m.`);
  });

  it('un texto sin promesa queda idéntico (en horario, tal cual; fuera, solo se añade el aviso al final)', () => {
    const sin = 'Tu asesoría quedó para el jueves a las 1:50 p. m. El valor es $300.000.';
    assert.equal(sinPromesaInmediata(sin, null), sin);
    assert.equal(sinPromesaInmediata(sin, MARTES), `${sin}`);
    assert.equal(sinPromesaInmediata(`${sin}`, MARTES), `${sin}`);
    const conEspacios = 'El resultado se ve de inmediato.  Dura unos meses a partir de las 8:30.';
    assert.equal(sinPromesaInmediata(conEspacios, MARTES), `${conEspacios}`);
    assert.equal(sinPromesaInmediata(CASO_671, null), CASO_671);
  });

  it('frasesDe con `horaCierra` separa tras la hora; sin él, como siempre (el formato de los mensajes no cambia)', () => {
    const texto = 'Quedó para las 1:50 p. m. Una persona te escribe.';
    assert.deepEqual(frasesDe(texto, { horaCierra: true }), ['Quedó para las 1:50 p. m.', 'Una persona te escribe.']);
    assert.deepEqual(frasesDe(texto), [texto]);
    assert.deepEqual(frasesDe('Quedó para las 8:00 a.m. Te escribimos.', { horaCierra: true }), ['Quedó para las 8:00 a.m.', 'Te escribimos.']);
    assert.deepEqual(frasesDe('Te espero a las 10. Ven temprano.', { horaCierra: true }), ['Te espero a las 10.', 'Ven temprano.']);
    // Lo que no es el final de una hora sigue igual: un ordinal, una abreviatura, «a.» dentro de «a. m.».
    assert.deepEqual(frasesDe('Paso 1. La asesoría.', { horaCierra: true }), ['Paso 1. La asesoría.']);
    assert.deepEqual(frasesDe('La profesional te atiende a las 8 a. m. en punto.', { horaCierra: true }), ['La profesional te atiende a las 8 a. m. en punto.']);
  });
});

/** Frases con horas que no prometen nada (lo que el modelo suele escribir al registrar una cita). */
const DATOS: readonly string[] = [
  REGISTRADO,
  'Tu asesoría quedó para el jueves a las 8:30 a. m.',
  'Te espero el jueves a las 10:00 a.m.',
  'La cita es a las 3 pm.',
  'Tenemos cupo a las 10:00 y a las 11:30.',
  'El sábado atendemos de 8:00 a. m. a 2:00 p. m.',
  'Anoté tu preferencia: miércoles a las 4:15 PM.',
  'Tu control queda a las 9 a. m. 🌸',
  'Perfecto, el viernes a las 12:00 m. te esperamos.',
  '¡Listo! Quedó para las 7:45 a. m.',
  'Recuerda llegar 15 minutos antes de las 2:30 p. m.',
  'La asesoría dura 30 minutos y empieza a las 11 a. m.',
];
/** Frases que prometen inmediatez (lo que no puede salir fuera de horario). */
const PROMESAS: readonly string[] = [
  'Una persona del equipo te escribe en un momento para confirmarte la cita.',
  'Ya te comunico con una asesora para confirmarte la cita.',
  'Dame un momento y te comunico con una asesora 🌸',
  'Enseguida una asesora te escribe por aquí.',
  'Ahorita te comunico con una asesora.',
  'Una asesora te escribe de inmediato para confirmarte lo de las 1:50 p. m.',
  'Ya le paso tu caso a una asesora.',
  'En breve una persona del equipo te contacta.',
];

describe('conversación 671: propiedad sobre 36 textos con horas', () => {
  const casos = Array.from({ length: 36 }, (_x, i) => {
    const d1 = DATOS[i % DATOS.length]!;
    const d2 = DATOS[(i * 7 + 5) % DATOS.length]!;
    const promesa = PROMESAS[Math.floor(i / 4) % PROMESAS.length]!;
    const forma = i % 4;
    const frases = forma === 0 ? [d1, promesa, d2] : forma === 1 ? [d1, d2, promesa] : forma === 2 ? [promesa, d1] : [d1, promesa, d2];
    return { entrada: frases.join(forma === 3 ? '\n' : ' '), fuera: frases.filter((f) => f !== promesa) };
  });
  for (const [n, { entrada, fuera }] of casos.entries()) {
    it(`${n + 1}. ${JSON.stringify(entrada)}`, () => {
      const salida = sinPromesaInmediata(entrada, MARTES);
      // Cada frase que no promete sale entera, y con ella cada hora de fuera de la frase de la promesa.
      for (const frase of fuera) assert.ok(salida.includes(frase), `falta «${frase}»: ${salida}`);
      for (const hora of fuera.flatMap(horas)) assert.ok(salida.includes(hora), `falta la hora «${hora}»: ${salida}`);
      sinHorasMutiladas(entrada, salida);
      // Sin la promesa, con cuándo escribe una persona una sola vez, e idempotente.
      assert.doesNotMatch(salida, PROMETE, salida);
      assert.ok(!salida.includes(AVISO), salida);
      assert.equal(sinPromesaInmediata(salida, MARTES), salida);
    });
  }
  it('las horas de la propiedad son de verdad horas (el oráculo no está vacío)', () => {
    assert.ok(DATOS.every((d) => horas(d).length > 0), JSON.stringify(DATOS.map(horas)));
    assert.equal(casos.length, 36);
  });
});

describe('conversación 671: idempotencia', () => {
  const textos = [
    CASO_671,
    CASO_671_COMUNICO,
    'Quedó tu interés para las 1:50 p. m. y ya te comunico con una asesora',
    'Te comunico ya con una asesora para tu cita de las 10:00 a. m.',
    'Tu cita quedó para el jueves a las 3:00 p. m. 💖 Ya te comunico con una asesora 🌸\n\nGracias por escribirnos.',
    '¡Hola! 🌸\nEstos son los horarios del jueves:\n- 8:30 a. m.\n- 10:00 a. m.\nYa te comunico con una asesora para elegir uno 💖',
    'Tu asesoría quedó para el jueves a las 1:50 p. m. El valor es $300.000.',
  ];
  for (const texto of textos) {
    it(JSON.stringify(texto), () => {
      const una = sinPromesaInmediata(texto, MARTES);
      assert.equal(sinPromesaInmediata(una, MARTES), una);
    });
  }
});

describe('conversación 671: los otros sitios que quitan frases o recortan no parten una hora (verificar-salida)', () => {
  it('quitar la frase con un marcador o con un traspaso que no ocurre no deja «m.» suelto', () => {
    // Antes: «m. Te esperamos.» (la frase se partía entre «a.» y «m.»).
    assert.equal(quitarFrasesConMarcador('Quedó a nombre de [TELEFONO] a las 10:00 a. m. Te esperamos.'), 'Te esperamos.');
    assert.equal(quitarTraspaso(`${REGISTRADO} Te paso con una asesora para confirmarte la cita.`), REGISTRADO);
    for (const texto of ['Te paso con una asesora para tu cita de las 1:50 p. m. y te confirma ella.', 'Tu cita es a las 8:30 a. m. con [TELEFONO]. Te esperamos.']) {
      const salida = quitarTraspaso(quitarFrasesConMarcador(texto));
      // Un «m.» suelto: sin el «a.» o el «p.» delante.
      assert.doesNotMatch(salida, /(?<![ap]\.\s?)\bm\.(?:\s|$)/u, salida);
      sinHorasMutiladas(texto, salida);
    }
  });

  it('el recorte de un texto largo no corta en el «p.» de «p. m.»', () => {
    const servicio = 'Con gusto te cuento cómo es la asesoría en el negocio. ';
    const hora = 'Tu cita es a las 1:50 p. m. y te esperamos con gusto. ';
    // El punto de «p.» cae en el 899 y el de «m.» en el 902: el máximo (900) queda en medio de la hora.
    const largo = 899 - (hora.indexOf('p. m.') + 1);
    let prefijo = '';
    while (prefijo.length + servicio.length <= largo) prefijo += servicio;
    const texto = `${prefijo}${' '.repeat(largo - prefijo.length)}${hora}${servicio.repeat(3)}`;
    assert.equal(texto.indexOf('p. m.') + 1, 899);
    const v = verificarSalida(texto, [], 300_000);
    assert.equal(v.ok, true, v.motivo ?? '');
    assert.doesNotMatch(v.texto, /\b[ap]\.$/u, v.texto.slice(-40));
    assert.ok(v.texto.endsWith('en el negocio.'), v.texto.slice(-40));
  });
});

// Auditoría independiente del arreglo, H-1 a H-6: los casos de referencia con su salida esperada.
describe('auditoría del arreglo de horas (H-1 a H-6)', () => {
  const C = 'el martes desde las 8:00 a. m.';
  const casos: [string, string, string][] = [
    ['promesa ambigua delante', 'En breve una asesora te confirma tu cita del jueves y ya te comunico con ella.', TEXTO_SOLO_PROMESA],
    ['«ahorita… en un momento»', 'Ahorita una asesora revisa tu solicitud del jueves y en un momento te escribe.', TEXTO_SOLO_PROMESA],
    ['ambigua tras una hora', 'La asesora tiene tu cita de las 3 p. m. Ahorita te confirma.', `La asesora tiene tu cita de las 3 p. m.`],
    ['«muy pronto» tras una hora', 'Le pasé tu caso a una asesora para las 4:00 p. m. Muy pronto te confirma.', `Le pasé tu caso a una asesora para las 4:00 p. m.`],
    ['no inventa una cita confirmada', 'En un momento te confirmamos la cita del jueves a las 10.', TEXTO_SOLO_PROMESA],
    ['«te agendo»', 'Dame un momento y te agendo la asesoría del jueves a las 3 p. m.', TEXTO_SOLO_PROMESA],
    ['conserva lo de antes del «:»', 'El valor es $300.000, y se paga en la sede antes de la asesoría: ya te comunico con una asesora.', `El valor es $300.000, y se paga en la sede antes de la asesoría.`],
    ['«ya mismo»', 'Ya mismo una asesora te escribe sobre el jueves.', `Una asesora te escribe sobre el jueves.`],
  ];
  for (const [nombre, entra, sale] of casos) {
    it(nombre, () => {
      const una = sinPromesaInmediata(entra, C);
      assert.equal(una, sale);
      assert.equal(sinPromesaInmediata(una, C), una, 'idempotente');
    });
  }
  it('«día.» y «compañía.» cierran frase: quitar el marcador o el traspaso no se lleva la frase limpia de antes', () => {
    assert.equal(quitarFrasesConMarcador('Te esperamos ese día. Te escribimos al [TELEFONO].'), 'Te esperamos ese día.');
    assert.equal(quitarFrasesConMarcador('Gracias por escribir al negocio, es un gusto tu compañía. Tu cédula [CEDULA] quedó anotada.'), 'Gracias por escribir al negocio, es un gusto tu compañía.');
    assert.equal(quitarTraspaso('Me encantaría. Te paso con una asesora. ¿Algo más?'), 'Me encantaría. ¿Algo más?');
    assert.equal(quitarFrasesConMarcador('Tu cita es a las 8 a. m. Te llamamos al [TELEFONO].'), 'Tu cita es a las 8 a. m.');
  });
});
