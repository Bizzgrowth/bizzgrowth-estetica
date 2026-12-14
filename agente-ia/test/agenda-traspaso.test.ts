/**
 * «pues debería agendarla, pedirle los datos y ahí sí pasarla a las asesoras». Cuando el cliente
 * acepta o pide la asesoría, la IA pregunta el día y la franja (nunca una hora exacta), pide los datos del perfil
 * («para crear tu perfil») y, con el día y los datos (o si no los quiere dar), pasa la conversación a una
 * asesora (MOTIVO_AGENDA_LISTA, Chatwoot `open`) con una nota sin los valores de sus datos.
 *
 * Cada bloque falla con el código de antes de: la agenda pedía «día y hora» y pasaba con los dos, sin
 * los datos; «Si gracias» tras la oferta era una despedida; «¿Te ayudo a buscar un espacio…?» no contaba como oferta.
 * Los casos del banco Q4 (`q4-acepta-agendar-1141`, `q4-acepta-agendar-hombre-1143`, `q4-dia-sin-hora-1128`), con
 * los textos reales de la IA y del cliente (datos personales inventados), van al final como pruebas
 * deterministas. Sin el modelo real. Datos inventados.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { ContextoAgente } from '../src/comun/contratos';
import {
  datosDelPerfil,
  modoAgendaTraspaso,
  rehusaDarDatos,
  sinDatosDelPerfil,
  TEXTO_PIDE_PERFIL,
  TEXTO_PREGUNTA_DIA_FRANJA,
} from '../src/motor/agenda-perfil';
import {
  FLAG_AGENDA_D196,
  FLAG_AGENDA_PERFIL,
  MOTIVO_AGENDA_COMPLETA,
  MOTIVO_AGENDA_LISTA,
  ofreceAgendar,
  ReglaAgenda,
} from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { MARCA_DATOS_AGENDA, entradasDeCodigo, instrucciones, sinPromesaDeAgenda, type Redaccion } from '../src/llm/agente-llm';
import { agendaDeTurnos, conOfertaDeAgenda } from '../src/turnos/casos-turno';
import type { MensajeModelo } from '../src/llm/cliente';
import {
  decidir,
  esGuardaDelModo,
  etiquetaDeMotivo,
  guiaParaElModelo,
  notaDeEscalado,
  pasoAgendaDe,
  TRASPASO,
  type Decision,
  type EstadoConversacion,
} from '../src/turnos/decidir';
import { correr, leido, type PasoPrueba } from './apoyo-agenda';

const CTX = {
  cuentaId: '00000000-0000-0000-0000-000000000001',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300000, textoIdentificacion: 'Hola, soy el asistente virtual del negocio.' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
} as unknown as ContextoAgente;
const ACTUAL: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
/** Miércoles, 10:00 en la ciudad del negocio: en horario de chat; «el jueves» es mañana. */
const EN_HORARIO = new Date('2026-11-04T15:00:00Z');
/** Domingo, 15:00 en la ciudad del negocio: nadie atiende el chat. */
const DOMINGO = new Date('2026-11-08T20:00:00Z');

/** Los datos de un cliente inventada, como los manda (una línea por dato, como la plantilla de las asesoras). */
const DATOS = 'Laura Gómez Pérez\nCC 52.323.819\n25/octubre/1976\nlaura.gomez@ejemplo.invalid';
const VALORES = ['Laura', 'Gómez', '52.323.819', '1976', 'laura.gomez'];

interface Paso {
  texto: string;
  decision: Decision;
}

/** Decide una conversación mensaje a mensaje, con la agenda de los turnos anteriores (como CasosTurno.estadoAgenda). */
function conversar(
  mensajes: readonly string[],
  o: { encendido?: boolean; antes?: string[][]; ahora?: Date; actual?: EstadoConversacion } = {},
): Paso[] {
  const turnos: { flags: string[] }[] = (o.antes ?? []).map((flags) => ({ flags }));
  const pasos: Paso[] = [];
  for (const texto of mensajes) {
    const agenda = agendaDeTurnos([...turnos].reverse());
    const decision = decidir(texto, 'pending', o.actual ?? ACTUAL, CTX, [], {
      cerebro: true,
      agenda,
      ahora: o.ahora ?? EN_HORARIO,
      ...(o.encendido === false ? {} : { agendaTraspaso: true }),
    });
    pasos.push({ texto, decision });
    // Como CasosTurno: los flags que se guardan (con la oferta de agendar si la respuesta la hace).
    turnos.push({ flags: conOfertaDeAgenda(decision.flags, decision.respuesta) });
  }
  return pasos;
}

const n = (t: string | null | undefined) => normalizar(t ?? '');

describe('1. pide el día y la franja (nunca una hora exacta)', () => {
  it('al pedir la asesoría: qué día y en qué franja, mañana o tarde; sigue con la IA (marca), sin traspaso', () => {
    const [p] = conversar(['Hola, quiero agendar una asesoría']);
    const r = n(p!.decision.respuesta);
    assert.match(r, /que dia/);
    assert.match(r, /manana o en la tarde/);
    assert.doesNotMatch(r, /a que hora|\b\d{1,2}(:\d{2})?\s*(am|pm|a\. m\.|p\. m\.)/);
    assert.equal(p!.decision.escalar, false);
    assert.ok(p!.decision.flags.includes(FLAG_AGENDA_D196));
    assert.ok(p!.decision.flags.includes('agenda_pregunta:dia+hora'));
  });

  it('la guía del modelo pide día y franja, prohíbe la hora exacta y todavía no pide los datos', () => {
    const [p] = conversar(['quiero agendar']);
    const guia = n(guiaParaElModelo(p!.decision, false));
    assert.match(guia, /que dia le queda mejor y en que franja/);
    assert.match(guia, /no le ofrezcas ni le confirmes una hora exacta/);
    assert.match(guia, /todavia no le pidas sus datos/);
  });

  it('apagado (AGENTE_AGENDA_TRASPASO=apagado): la agenda de antes («¿Qué día y a qué hora…?»)', () => {
    const [p] = conversar(['quiero agendar'], { encendido: false });
    assert.match(n(p!.decision.respuesta), /que dia y a que hora/);
    assert.ok(!p!.decision.flags.includes(FLAG_AGENDA_D196));
  });
});

describe('2. pide los datos del perfil explicando para qué', () => {
  it('con el día y la franja: nombre completo, tipo y número de documento, fecha de nacimiento y correo, «para crear tu perfil»; sin el teléfono', () => {
    const [, p] = conversar(['quiero agendar', 'el jueves en la tarde']);
    const r = n(p!.decision.respuesta);
    assert.match(r, /tu perfil/);
    for (const parte of ['nombre completo', 'tipo y numero de documento', 'fecha de nacimiento', 'correo']) assert.ok(r.includes(parte), parte);
    assert.doesNotMatch(r, /telefono|celular|direccion/);
    assert.equal(p!.decision.escalar, false, 'aún no pasa: faltan los datos');
    assert.ok(p!.decision.flags.includes('agenda_pregunta:perfil'));
  });

  it('con el día y sin la franja: pregunta la franja en el mismo mensaje que los datos', () => {
    const [, p] = conversar(['quiero agendar', 'el jueves']);
    const r = n(p!.decision.respuesta);
    assert.match(r, /manana o en la tarde/);
    assert.match(r, /tu perfil/);
  });

  it('la guía del modelo dice el para qué y prohíbe el teléfono; la regla 10 solo cambia para ese paso', () => {
    const [, p] = conversar(['quiero agendar', 'el jueves en la tarde']);
    const guia = n(guiaParaElModelo(p!.decision, false));
    assert.match(guia, /para crear su perfil/);
    assert.match(guia, /no le pidas el telefono/);
    const con = n(instrucciones(CTX, [], false, 'BASE', { base: true, agendaTraspaso: true }));
    const sin = n(instrucciones(CTX, [], false, 'BASE', { base: true }));
    assert.match(con, /10\. .*no pidas telefono, cedula, correo ni direccion, salvo cuando la guia del turno te pida los datos del perfil para agendar/);
    assert.match(con, /nunca el telefono, que ya tenemos, ni la direccion/);
    assert.match(sin, /10\. .*no pidas telefono, cedula, correo ni direccion y no repitas marcadores/);
    assert.match(con, /6\. agendar: no reservas ni confirmas citas y nunca das ni prometes una hora exacta/);
  });

  it('la verificación pone la petición del código si el modelo no pidió los datos (o pidió el teléfono)', () => {
    const r = (texto: string): Redaccion => ({ texto, escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'modelo', flags: ['llm'], llamadas: 1, historial: [] });
    const sinDatos = sinPromesaDeAgenda({ agenda: null, agendaTraspaso: true, pasoAgenda: 'perfil' }, r('¡Perfecto, el jueves en la tarde! ¿Algo más en lo que te pueda ayudar?'));
    assert.ok(sinDatos.texto.endsWith(TEXTO_PIDE_PERFIL), sinDatos.texto);
    assert.ok(sinDatos.flags.includes('llm_paso_agenda_por_codigo'));
    const telefono = sinPromesaDeAgenda(
      { agenda: null, agendaTraspaso: true, pasoAgenda: 'perfil' },
      r('Para crear tu perfil, ¿me compartes tu nombre completo, número de documento, fecha de nacimiento, correo y tu número de teléfono?'),
    );
    assert.ok(telefono.texto.endsWith(TEXTO_PIDE_PERFIL), telefono.texto);
    const bien = r('¡Listo! Para crear tu perfil, ¿me compartes tu nombre completo, tipo y número de documento, fecha de nacimiento y correo? 🌸');
    assert.equal(sinPromesaDeAgenda({ agenda: null, agendaTraspaso: true, pasoAgenda: 'perfil' }, bien), bien);
  });
});

describe('3. no repite lo que ya dio', () => {
  it('pide la asesoría con el día y la franja: no le pregunta el día, le pide los datos', () => {
    const [p] = conversar(['quiero agendar para el viernes en la mañana']);
    const r = n(p!.decision.respuesta);
    assert.doesNotMatch(r, /que dia/);
    assert.match(r, /tu perfil/);
  });

  it('con la franja dicha, solo el día; y con el día, los datos sin volver a preguntar la franja', () => {
    const [p, dia] = conversar(['quiero agendar en la tarde', 'el jueves']);
    const r = n(p!.decision.respuesta);
    assert.match(r, /que dia te queda mejor/);
    assert.doesNotMatch(r, /manana o en la tarde/);
    const r2 = n(dia!.decision.respuesta);
    assert.match(r2, /tu perfil/);
    assert.doesNotMatch(r2, /manana o en la tarde|que dia/);
  });

  it('el formulario del anuncio ya trae los datos: con el día pasa a la asesora sin volver a pedirlos', () => {
    const formulario =
      'Hola! Completé el formulario y me gustaría obtener más información sobre el negocio.\n\nCC: 1000000000\nServicio de Interes?: Plan avanzado\n' +
      'Full name: la revisión Prueba\nDate of birth: 01/01/1990\nEmail: prueba@ejemplo.invalid\nWhatsApp number: 3000000000';
    const [primero, , dia] = conversar([formulario, 'quiero agendar', 'el lunes en la mañana']);
    assert.ok(primero!.decision.flags.some((f) => f.startsWith('agenda:perfil=')), 'el formulario deja anotado qué datos dio');
    assert.ok(!primero!.decision.flags.some((f) => f.includes('1000000000') || f.includes('prueba@')), 'nunca sus valores');
    assert.equal(dia!.decision.motivo, MOTIVO_AGENDA_LISTA);
    assert.doesNotMatch(n(dia!.decision.respuesta), /tu perfil/);
  });

  it('su fecha de nacimiento no cambia el día de la cita', () => {
    const pasos = conversar(['quiero agendar', 'el jueves en la tarde', 'Laura Gómez, CC 52.323.819, nací el 15 de marzo de 1990, laura@ejemplo.invalid']);
    const ultimo = pasos.at(-1)!.decision;
    assert.equal(ultimo.motivo, MOTIVO_AGENDA_LISTA);
    assert.match(ultimo.nota ?? '', /Día: el jueves\. Franja u hora: en la tarde\./);
    assert.equal(normalizar(sinDatosDelPerfil(normalizar('nací el 15 de marzo de 1990, el jueves'))).includes('marzo'), false);
  });
});

describe('4. pasa a una persona con el motivo y el resumen, sin los valores', () => {
  const pasos = conversar(['quiero agendar', 'el jueves en la tarde', DATOS]);
  const d = pasos.at(-1)!.decision;

  // `agendar-asesoria` solo con la cita confirmada por la IA; la agenda lista sigue con una asesora.
  it('motivo agenda_lista, en TRASPASO (Chatwoot open), etiqueta agenda-asesora', () => {
    assert.equal(d.escalar, true);
    assert.equal(d.motivo, MOTIVO_AGENDA_LISTA);
    assert.ok(TRASPASO.has(MOTIVO_AGENDA_LISTA));
    assert.equal(etiquetaDeMotivo(MOTIVO_AGENDA_LISTA), 'agenda-asesora');
    assert.equal(d.siguiente.estado, 'escalada');
  });

  // el traspaso es interno; no se le anuncia «paso la conversación a una asesora».
  it('al cliente: la hora exacta queda pendiente de confirmación del negocio; nunca una hora ni la cita confirmada', () => {
    const r = n(d.respuesta);
    assert.match(r, /la hora exacta queda pendiente de confirmacion del negocio/);
    assert.doesNotMatch(r, /paso la conversacion/);
    assert.doesNotMatch(r, /queda (agendad|confirmad|reservad)|tu cita (esta|quedo)/);
  });

  it('la nota: servicio, día, franja y «dio nombre, documento, fecha de nacimiento y correo», sin ningún valor', () => {
    const nota = notaDeEscalado(d.motivo, d.nota ?? null, d.flags);
    assert.match(nota, /^Agente de IA: paso esta conversación a una persona\./);
    assert.match(nota, /Dio nombre, documento, fecha de nacimiento y correo para su perfil/);
    assert.match(nota, /Día: el jueves\. Franja u hora: en la tarde\./);
    for (const v of VALORES) assert.ok(!nota.includes(v), `la nota no lleva «${v}»`);
    for (const f of d.flags) for (const v of VALORES) assert.ok(!f.includes(v.toLowerCase()) && !f.includes(v), `el flag «${f}» no lleva «${v}»`);
  });

  it('el turno de los datos es una guarda: no va al modelo, y su mensaje entra al historial como una marca', () => {
    assert.ok(d.flags.includes(FLAG_AGENDA_PERFIL));
    assert.equal(esGuardaDelModo(d), true);
    const entradas = entradasDeCodigo(DATOS, d.respuesta ?? '', [null], d.flags);
    assert.equal(entradas?.[0]?.texto, MARCA_DATOS_AGENDA);
  });

  it('fuera del horario de chat: ni «en unos minutos» ni cuándo atiende el equipo (el traspaso es interno)', () => {
    const fuera = conversar(['quiero agendar', 'el lunes en la tarde', DATOS], { ahora: DOMINGO }).at(-1)!.decision;
    assert.equal(fuera.motivo, MOTIVO_AGENDA_LISTA);
    const r = n(fuera.respuesta);
    assert.doesNotMatch(r, /en unos minutos|ya te comunico/);
    assert.doesNotMatch(r, /el equipo atiende el chat/);
  });

  it('si no quiere darlos: la respuesta de siempre sobre sus datos (protección de datos) y a una asesora, con la nota «no quiso dar sus datos»', () => {
    const no = conversar(['quiero agendar para el jueves en la tarde', 'no quiero dar mis datos']).at(-1)!.decision;
    assert.equal(no.motivo, MOTIVO_AGENDA_LISTA);
    assert.equal(no.escalar, true);
    assert.match(no.respuesta ?? '', /respetamos tu decisión sobre tus datos personales/);
    assert.match(no.respuesta ?? '', /hora exacta queda pendiente de confirmación/);
    assert.match(no.nota ?? '', /No quiso dar sus datos por el chat/);
    assert.ok(no.flags.includes('tambien_datos'), 'la etiqueta de datos personales: que la asesora confirme qué pide');
    const otra = conversar(['quiero agendar para el jueves en la tarde', 'prefiero no compartir mis datos por aquí']).at(-1)!.decision;
    assert.equal(otra.motivo, MOTIVO_AGENDA_LISTA);
    assert.match(otra.nota ?? '', /No quiso dar sus datos/);
  });

  it('la petición repetida conserva la franja si falta (media 3)', () => {
    const [, , otraVez] = conversar(['quiero agendar', 'el sábado', 'no sé todavía']);
    const r = n(otraVez!.decision.respuesta);
    assert.match(r, /te queda mejor en la manana o en la tarde\?/);
    assert.match(r, /tu perfil/);
  });

  it('el atributo paso_agenda: `dia_hora` con el día y la franja (aún sin datos) y `datos` con la agenda lista', () => {
    assert.equal(pasoAgendaDe(pasos.slice(0, 2).map((p) => p.decision.flags)), 'dia_hora');
    assert.equal(pasoAgendaDe(pasos.map((p) => p.decision.flags)), 'datos');
  });

  it('tras pedir los datos dos veces sin recibirlos, a una asesora (nunca una tercera petición)', () => {
    const pasos2 = conversar(['quiero agendar', 'el lunes en la tarde', 'ok', 'listo']);
    assert.equal(pasos2[2]!.decision.escalar, false);
    assert.match(n(pasos2[2]!.decision.respuesta), /tu perfil/);
    const ultimo = pasos2[3]!.decision;
    assert.equal(ultimo.motivo, MOTIVO_AGENDA_LISTA);
    assert.match(ultimo.nota ?? '', /No dio los datos del perfil tras pedírselos dos veces/);
  });
});

describe('6. no hay traspaso sin día', () => {
  it('manda sus datos antes del día: se anotan (qué partes), se le pide el día y la IA sigue', () => {
    const pasos = conversar(['quiero agendar', DATOS]);
    const d = pasos.at(-1)!.decision;
    assert.equal(d.escalar, false);
    assert.notEqual(d.motivo, MOTIVO_AGENDA_LISTA);
    assert.match(n(d.respuesta), /que dia/);
    assert.ok(d.flags.some((f) => f === 'agenda:perfil=nombre+documento+fecha+correo'), d.flags.join(' '));
    assert.ok(d.flags.includes(FLAG_AGENDA_PERFIL), 'tampoco va al modelo');
    // Y con el día, pasa (sin volver a pedir los datos).
    const conDia = conversar(['quiero agendar', DATOS, 'el martes en la mañana']).at(-1)!.decision;
    assert.equal(conDia.motivo, MOTIVO_AGENDA_LISTA);
  });

  it('solo la franja y que no quiere dar sus datos: le pide el día, no pasa', () => {
    const d = conversar(['quiero agendar en la tarde', 'no quiero dar mis datos']).at(-1)!.decision;
    assert.notEqual(d.motivo, MOTIVO_AGENDA_LISTA);
    assert.equal(d.escalar, false);
    assert.ok(d.flags.includes('agenda:perfil_no'), 'desde aquí la agenda no se los vuelve a pedir');
    const despues = conversar(['quiero agendar en la tarde', 'no quiero dar mis datos', 'el viernes']).at(-1)!.decision;
    assert.equal(despues.motivo, MOTIVO_AGENDA_LISTA);
    assert.doesNotMatch(n(despues.respuesta), /perfil|documento/);
  });
});

describe('no fuerza la agenda a quien pregunta otra cosa (IA28, informe del negocio, prueba 4)', () => {
  it('«Antes de agendar quiero saber…»: la guía de siempre (responde y NO pide día ni hora) y no cuenta como petición', () => {
    const [, p] = conversar(['quiero agendar', 'Antes de agendar me gustaría saber qué servicios corporales manejan para pérdida de peso.']);
    const d = p!.decision;
    assert.ok(d.flags.some((f) => f.startsWith('agenda_sin_forzar:')), d.flags.join(' '));
    assert.ok(!d.flags.some((f) => f.startsWith('agenda_pregunta:')), 'no cuenta para el tope');
    assert.match(guiaParaElModelo(d, false), /NO le pidas día ni hora en este mensaje/);
  });

  it('aunque el modelo marque «agendar» en ese turno, la red no le fuerza la pregunta (solo actúa fuera de la agenda)', () => {
    const r: Redaccion = { texto: 'Para el cuerpo manejamos plan de contorno y tratamientos adicionales.', escalar: false, marcar: true, motivo: 'agendar', nota: null, redactadoPor: 'modelo', flags: ['llm'], llamadas: 1, historial: [] };
    assert.equal(sinPromesaDeAgenda({ agenda: null, agendaTraspaso: true, pasoAgenda: null, faltaParaAgendar: '¿Qué día y a qué hora te queda mejor?' }, r), r);
  });

  it('la verificación no le añade la pregunta (solo quitaría una promesa)', () => {
    const agenda = agendaDeTurnos([...conversar(['quiero agendar']).map((p) => ({ flags: p.decision.flags }))].reverse());
    const r: Redaccion = { texto: 'Para el cuerpo el negocio maneja plan de contorno y tratamientos corporales.', escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'modelo', flags: ['llm'], llamadas: 1, historial: [] };
    assert.equal(sinPromesaDeAgenda({ agenda, agendaTraspaso: true, pasoAgenda: null }, r), r);
  });
});

describe('detección del perfil y el interruptor (puras)', () => {
  it('las partes del perfil, sin confundir un precio, un celular o «un momento»', () => {
    assert.deepEqual(datosDelPerfil(DATOS, { pidio: true }), ['nombre', 'documento', 'fecha', 'correo']);
    assert.deepEqual(datosDelPerfil('un momento', { pidio: true }), []);
    assert.deepEqual(datosDelPerfil('ya te los mando', { pidio: true }), []);
    assert.deepEqual(datosDelPerfil('¿la asesoría es 300000?', { pidio: true }), []);
    assert.deepEqual(datosDelPerfil('mi número es 3001234567', { pidio: true }), []);
    assert.deepEqual(datosDelPerfil('Laura Gómez', { pidio: true }), [], 'un nombre solo, sin otro dato, no basta');
    assert.deepEqual(datosDelPerfil('me llamo Laura Gómez'), ['nombre']);
  });

  it('no querer darlos: sí con «no quiero dar mis datos»; no con «¿para qué necesitan mis datos?»', () => {
    for (const t of ['no quiero dar mis datos', 'prefiero no compartir mis datos', 'los datos se los doy allá', 'no me siento cómoda dando mi cédula por aquí']) assert.equal(rehusaDarDatos(normalizar(t)), true, t);
    for (const t of ['¿para qué necesitan mis datos?', 'ya te los mando', 'el jueves en la tarde']) assert.equal(rehusaDarDatos(normalizar(t)), false, t);
  });

  it('AGENTE_AGENDA_TRASPASO: encendido por defecto, apagado, y un valor raro hace fallar el arranque', () => {
    assert.equal(modoAgendaTraspaso({}), 'encendido');
    assert.equal(modoAgendaTraspaso({ AGENTE_AGENDA_TRASPASO: '' }), 'encendido');
    assert.equal(modoAgendaTraspaso({ AGENTE_AGENDA_TRASPASO: ' Apagado ' }), 'apagado');
    assert.throws(() => modoAgendaTraspaso({ AGENTE_AGENDA_TRASPASO: 'si' }), /AGENTE_AGENDA_TRASPASO/);
  });
});

/*
 * ─── El banco Q4 (casos-q4.jsonl), como pruebas deterministas ────────────────────────────────────────────────────
 * Las ofertas de la IA y los mensajes del cliente son los reales; los datos
 * personales, inventados.
 */
const OFERTA_1141 =
  'Claro, la zona de los ojos se trabaja muy bien con plan premium para las patas de gallina y, si hace falta, con plan base para el contorno.\n\nEn la asesoría el profesional revisa tu gesticulación y define qué conviene en tu caso. ¿Te gustaría que te ayudemos a buscar un espacio para esa asesoría?';
const OFERTA_1143 =
  'Sí, claro que sí. El plan avanzado y los demás servicios premium se hacen tanto en hombres como en mujeres, desde los 18 años.\n\nEl profesional confirma en la asesoría si es lo que necesitas según tu.\n\n¿Quieres que te ayude a buscar un espacio para la asesoría?';

describe('banco Q4: q4-acepta-agendar-1141 («Si gracias» tras la oferta)', () => {
  it('la oferta del modelo con «buscar un espacio» cuenta como oferta de agendar', () => {
    assert.equal(ofreceAgendar(OFERTA_1141), true);
    assert.equal(ofreceAgendar('Claro, cuando quieras te ayudo a buscar un espacio para tu asesoría 🌸'), false, 'la salida de una objeción no espera un sí');
  });

  it('«Si gracias» empieza la agenda: pide el día y la franja (antes: la despedida y «el equipo te escribirá»)', () => {
    const ofrecida = conOfertaDeAgenda(['respaldo'], OFERTA_1141);
    const [p] = conversar(['Si gracias'], { antes: [ofrecida] });
    const r = n(p!.decision.respuesta);
    assert.ok(!p!.decision.flags.includes('despedida'), p!.decision.flags.join(' '));
    assert.match(r, /que dia/);
    assert.match(r, /manana o en la tarde/);
    assert.doesNotMatch(r, /el equipo te escribira|para coordinar/);
  });

  it('la red: si el modelo escribe «el equipo te escribirá para coordinar» y marca «agendar», sale la pregunta del código y la agenda queda en curso', () => {
    const red = sinPromesaDeAgenda(
      { agenda: null, agendaTraspaso: true },
      { texto: 'Listo, el equipo te escribirá para coordinar tu asesoría 🌸 Si mientras tanto tienes otra duda, aquí estoy.', escalar: false, marcar: true, motivo: 'agendar', nota: null, redactadoPor: 'modelo', flags: ['llm'], llamadas: 1, historial: [] },
    );
    assert.doesNotMatch(n(red.texto), /el equipo te escribira|para coordinar/);
    assert.ok(red.texto.endsWith(TEXTO_PREGUNTA_DIA_FRANJA), red.texto);
    for (const f of ['agenda_en_curso', FLAG_AGENDA_D196, 'agenda_pregunta:dia+hora']) assert.ok(red.flags.includes(f), f);
  });
});

describe('banco Q4: q4-acepta-agendar-hombre-1143 (formulario, «Si claro»)', () => {
  const FORMULARIO =
    '¡Hola! Completé el formulario y me gustaría obtener más información sobre el negocio.\n\nCC: 1000000000\nStreet address: Calle 1 # 1-1\nServicio de Interes?: Plan avanzado\nFull name: la revisión Prueba\nDate of birth: 01/01/1990\nLa asesoría tiene un costo de $300.000 COP, redimibles en tu servicio. El pago puede realizarse el día de tu cita: Agendar por Whatsapp\nEmail: prueba@ejemplo.invalid\nWhatsApp number: 3000000000';

  it('«Si claro» a «¿Quieres que te ayude a buscar un espacio…?»: pide día y franja, en neutro (nunca «el equipo te confirma el espacio»)', () => {
    const formulario = conversar([FORMULARIO])[0]!.decision.flags;
    const ofrecida = conOfertaDeAgenda(['respaldo'], OFERTA_1143);
    const [p] = conversar(['Si claro'], { antes: [formulario, ofrecida] });
    const r = n(p!.decision.respuesta);
    assert.match(r, /que dia/);
    assert.match(r, /manana o (en )?la tarde/);
    assert.doesNotMatch(r, /el equipo te confirma|bienvenida\b/);
  });

  it('con el día, pasa a la asesora sin volver a pedir los datos del formulario', () => {
    const formulario = conversar([FORMULARIO])[0]!.decision.flags;
    const ofrecida = conOfertaDeAgenda(['respaldo'], OFERTA_1143);
    const pasos = conversar(['Si claro', 'el lunes en la tarde'], { antes: [formulario, ofrecida] });
    const d = pasos.at(-1)!.decision;
    assert.equal(d.motivo, MOTIVO_AGENDA_LISTA);
    assert.match(d.nota ?? '', /Dio nombre, documento, fecha de nacimiento y correo/);
  });
});

describe('banco Q4: q4-dia-sin-hora-1128 («Mañana en la tarde»)', () => {
  const OFERTA_1128 = 'Esas tres zonas son justo el tercio superior. ¿Te gustaría agendar tu asesoría?';
  it('no «queda anotado» ni traspaso: pide los datos para el perfil sin volver a preguntar el día', () => {
    const ofrecida = conOfertaDeAgenda(['respaldo'], OFERTA_1128);
    const [p] = conversar(['Mañana en la tarde'], { antes: [ofrecida] });
    const d = p!.decision;
    assert.notEqual(d.motivo, MOTIVO_AGENDA_COMPLETA, 'antes: agendar_completo, «queda anotado» y traspaso sin datos');
    assert.equal(d.escalar, false);
    const r = n(d.respuesta);
    assert.match(r, /tu perfil/);
    assert.doesNotMatch(r, /que dia|queda anotad/);
  });

  it('sus datos (como los mandó, en lista): a la asesora con el día de la cita, no su fecha de nacimiento', () => {
    const ofrecida = conOfertaDeAgenda(['respaldo'], OFERTA_1128);
    const pasos = conversar(['Mañana en la tarde', '* Laura Gómez\n* Cc 52.323.819\n* 25/octubre/1976\n* Plan premium\n* laura_g2010@ ejemplo.invalid'], { antes: [ofrecida] });
    const d = pasos.at(-1)!.decision;
    assert.equal(d.motivo, MOTIVO_AGENDA_LISTA);
    assert.match(d.nota ?? '', /Día: mañana\. Franja u hora: en la tarde\./);
    assert.match(d.nota ?? '', /Dio nombre, documento, fecha de nacimiento y correo/);
  });
});

/*
 * ─── De punta a punta: CasosTurno (PGlite, cerebro real), Chatwoot y el modelo dobles ─────────────────────────────
 */
describe('de punta a punta (CasosTurno)', () => {
  const montajes: { cerrar: () => Promise<void> }[] = [];
  after(async () => {
    for (const m of montajes) await m.cerrar();
  });

  it('día y franja, datos y traspaso: open, nota sin valores, etiqueta; el turno de los datos no llama al modelo y el modelo nunca los ve', async () => {
    const pasos: PasoPrueba[] = [{ texto: 'Hola, quiero agendar una asesoría' }, { texto: 'el jueves en la tarde' }, { texto: DATOS }];
    const { salidas, m } = await correr(pasos, { extra: { agendaTraspaso: 'encendido' } });
    montajes.push(m);
    const [uno, dos, tres] = salidas;
    assert.match(n(leido(uno!)), /que dia.*manana o en la tarde/s, leido(uno!));
    assert.equal(uno!.abrir, 0);
    assert.match(n(leido(dos!)), /tu perfil/, leido(dos!));
    assert.equal(dos!.abrir, 0);
    assert.equal(tres!.modelo, false, 'el mensaje con sus datos no va al modelo');
    assert.match(n(leido(tres!)), /la hora exacta queda pendiente de confirmacion del negocio/);
    assert.equal(tres!.abrir, 1, 'Chatwoot: pending → open');
    assert.equal(tres!.motivo, MOTIVO_AGENDA_LISTA);
    // la agenda lista la termina una asesora (`agenda-asesora`; `agendar-asesoria` solo con la cita confirmada).
    assert.ok(tres!.etiquetas.flat().includes('agenda-asesora'));
    const nota = tres!.notas.join('\n');
    assert.match(nota, /Agenda lista/);
    for (const v of VALORES) assert.ok(!nota.includes(v), `la nota no lleva «${v}»`);
    const alModelo = JSON.stringify(m.peticiones);
    for (const v of VALORES) assert.ok(!alModelo.includes(v), `el modelo no recibió «${v}»`);
  });

  it('apagado: la agenda de antes (día y hora, y pasa con los dos)', async () => {
    const { salidas, m } = await correr([{ texto: 'quiero agendar' }, { texto: 'el jueves a las 3 pm' }], { extra: { agendaTraspaso: 'apagado' } });
    montajes.push(m);
    assert.equal(salidas[1]!.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.equal(salidas[1]!.abrir, 1);
  });
});
