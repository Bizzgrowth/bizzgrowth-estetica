/**
 * R12 · P1. Tras el traspaso, la continuidad le pasaba al
 * modelo todo lo que no fuera una cortesía o un tema fijo, también los datos del cliente:
 *  · N13, conv. 666: con el cupo del sábado ya apartado, ante «me llamo Claudia…» respondió «Quedo pendiente de cuál de
 *    los espacios del sábado prefieres» (X);
 *  · C01, conv. 700: tras un traspaso de la agenda sin cupo, ante la cédula respondió «ya quedan tus datos para la
 *    asesoría» (I), sin reserva ni nada registrado.
 * Ahora, como antes, un mensaje con datos del cliente (nombre, documento, edad, correo, fecha de nacimiento)
 * o que sigue la agenda (una elección, un día o una hora) espera a la persona: lo dice la clasificación que ya existe (el
 * extractor del perfil y los datos de la agenda del motor). Tras un traspaso de la agenda, solo una pregunta informativa
 * explícita va al modelo. «¿Duele?» (NG4) se sigue respondiendo y el síntoma propio sigue por la red de urgencias.
 * Todo sintético: modelos falsos y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { FLAG_INFO_TRAS_TRASPASO, preguntaParaElModeloTrasTraspaso, traeDatosOSigueLaAgenda } from '../src/turnos/info-tras-traspaso';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS, type Montaje } from './e-buf-escenario';

/** Domingo, 9:00 a. m. de la ciudad del negocio: la próxima atención por chat es el martes (lunes festivo). */
const DOMINGO = new Date('2026-11-15T14:00:00Z');
const PERSONA = /El equipo atiende el chat el martes desde las 8:00 a\. m\./;
const DOLOR = 'Se usa un proceso suave o tópica: se siente algo, pero es muy tolerable.';

/** Lo que es del cliente o de la agenda (en vivo y variantes). */
const DATOS = [
  'me llamo Claudia Marcela Bernal Soto',
  'Me llamo Claudia',
  'mi nombre es ana gomez',
  'soy Andrea Ruiz',
  'cédula 39876543',
  'cedula 1032456789',
  'CC 52.323.819',
  'tengo 52',
  'tengo 34 años',
  'ana.gomez@ejemplo.test',
  'nací el 3/4/1990',
  'Laura Gómez, cc 52323819, 31 años',
  'la primera',
  'la tercera',
  'la de las 9',
  'mejor a las 3',
  'el martes en la tarde',
];
/** Las preguntas generales (NG4, NG5A, NG5B y variantes): siguen yendo al modelo. */
const PREGUNTAS = [
  '¿el servicio de plan avanzado duele?',
  '¿duele?',
  'duele?',
  '¿cuánto dura?',
  'y cuanto dura?',
  'cuando se ven los resultados?',
  '¿cuándo se ven los resultados?',
  '¿es doloroso el plan de cuidado?',
  'que es el fixer',
  'el plan premium duele mucho?',
  'cuanto dura el efecto del plan premium',
  'y se puede repetir cada cuanto?',
  '¿desde los 18 años se puede hacer plan premium?',
];

describe('R12 · P1: tras el traspaso, los datos del cliente y la agenda esperan a la persona (pura)', () => {
  it('traeDatosOSigueLaAgenda: nombre, documento, edad, correo, fecha de nacimiento, una elección, un día o una hora', () => {
    for (const t of DATOS) assert.equal(traeDatosOSigueLaAgenda(t), true, t);
  });

  it('negativo: una pregunta general no trae datos (tampoco «desde los 18 años»)', () => {
    for (const t of PREGUNTAS) assert.equal(traeDatosOSigueLaAgenda(t), false, t);
  });

  it('con cualquier traspaso, un mensaje con datos o de la agenda no va al modelo', () => {
    for (const deAgenda of [false, true]) {
      for (const t of DATOS) assert.equal(preguntaParaElModeloTrasTraspaso(t, { deAgenda }), false, `${t} (agenda: ${deAgenda})`);
    }
  });

  it('tras un traspaso de la agenda, solo una pregunta explícita: el nombre suelto, «no sé» o «esa» no van', () => {
    for (const t of ['Ana Torres Gil', 'no se', 'mmm ok', 'esa', 'quedo atenta', 'bueno entonces espero']) {
      assert.equal(preguntaParaElModeloTrasTraspaso(t, { deAgenda: true }), false, t);
    }
  });

  it('NG4 y las demás preguntas generales siguen yendo al modelo, con cualquier traspaso', () => {
    for (const deAgenda of [false, true]) {
      for (const t of PREGUNTAS) assert.equal(preguntaParaElModeloTrasTraspaso(t, { deAgenda }), true, `${t} (agenda: ${deAgenda})`);
    }
  });

  it('negativo: lo que ya esperaba a la persona sigue igual tras un traspaso de la agenda', () => {
    for (const t of ['me duele mucho la cara desde el servicio', 'ok gracias', 'quiero agendar para el martes a las 9', '¿cuánto cuesta el plan premium?', 'ya hice la transferencia', '¿dónde quedan?']) {
      assert.equal(preguntaParaElModeloTrasTraspaso(t, { deAgenda: true }), false, t);
    }
  });
});

/*
 * En la conversación: la Agenda de la IA (la asesora confirma), fuera de horario y con la continuidad encendida.
 */
const sistema = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system')?.content ?? '');
const ultimoUsuario = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');
const texto = (t: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: t }, tokensEntrada: 1, tokensSalida: 1 });

/** Las llamadas de la continuidad (para mirar qué recibió el modelo). */
const continuidad: MensajeModelo[][] = [];
/** El modelo falso: tras el traspaso responde a todo como en la R11e (también a los datos); antes, un texto corto. */
function modelo(m: MensajeModelo[]): RespuestaModelo {
  if (!/ya la tiene una persona del equipo/.test(sistema(m))) return texto('Con gusto te ayudo.');
  continuidad.push(m);
  const u = ultimoUsuario(m);
  if (/duele|doloros/i.test(u)) return texto(DOLOR);
  if (/NOMBRE|llamo/i.test(u)) return texto('Mucho gusto 🌸 Quedo pendiente de cuál de los espacios del sábado prefieres para tu asesoría.');
  if (/datos para agendar|cedula|cédula/i.test(u)) return texto('Perfecto, ya quedan tus datos para la asesoría 🌸');
  return texto('Gracias por contarme.');
}

async function conversacion(pasos: readonly string[], traspaso: readonly string[]): Promise<SalidaPaso[]> {
  const doble = dobleAgendaIa({ franjas: franjasDeLaSemana('2026-11-15', 20), ahora: () => DOMINGO, diasCerrados: { '2026-11-16': 'festivo' } });
  let mm: Montaje | null = null;
  const releer = () => (mm?.llamadas.some((l) => l.metodo === 'abrir') ? { estado: 'open', asignada: null, recientes: [] } : { estado: 'pending', asignada: null, recientes: [] });
  const { salidas, m } = await correr([...traspaso.map((t) => ({ texto: t })), ...pasos.map((t) => ({ texto: t, estadoChatwoot: 'open' as const }))], {
    crmExtra: doble.crm,
    modeloCompleto: modelo,
    extra: { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: ['99'], tokenLectura: 'lectura-doble' }, infoTrasTraspaso: true, agendaIaConfirma: 'apagado' },
    leerMensajes: async () => [],
    releer: releer as never,
    antes: (x: Montaje) => {
      mm = x;
      relojAgenda.ahora = () => DOMINGO;
      (x.casos as unknown as { ahoraMs: () => number }).ahoraMs = () => INICIO_MS + 3_600_000;
    },
  });
  try {
    assert.equal(salidas[traspaso.length - 1]!.estado, 'escalado', salidas.map((s) => `${s.texto}: ${s.estado} ${s.motivo}`).join(' | '));
    return salidas.slice(traspaso.length);
  } finally {
    await m.cerrar();
  }
}
/** N13: el cupo apartado y el traspaso `agendar_completo`. */
const N13 = ['quiero información de rellenos para los surcos nasogenianos, quiero agendar', 'la primera'];
/** C01 (conv. 700): sin elegir ningún cupo, el traspaso `agendar_incompleto`. */
const C01_SIN_CUPO = ['quiero agendar una asesoria para plan premium', 'Ana Torres Gil', 'mmm'];
const callada = (s: SalidaPaso) => leido(s) === '' && !s.modelo;

describe('R12 · P1 en la conversación: tras un traspaso de la agenda, sus datos no los responde la IA', () => {
  it('N13 (conv. 666): con el cupo apartado, el nombre, la cédula y la edad esperan a la persona (ni el modelo)', async () => {
    const salidas = await conversacion(['me llamo Claudia Marcela Bernal Soto', 'cédula 39876543', 'tengo 52'], N13);
    for (const s of salidas) assert.ok(callada(s), `${s.texto} → ${leido(s)} | ${s.flags.join(',')}`);
  });

  it('C01 (conv. 700): tras `agendar_incompleto`, la cédula, la edad y «no sé» esperan a la persona', async () => {
    const salidas = await conversacion(['cedula 1032456789', 'tengo 34 años', 'no se'], C01_SIN_CUPO);
    for (const s of salidas) assert.ok(callada(s), `${s.texto} → ${leido(s)} | ${s.flags.join(',')}`);
  });

  it('variante: una elección o una hora tras el cupo apartado tampoco («la segunda», «mejor a las 3»)', async () => {
    const salidas = await conversacion(['la segunda', 'mejor a las 3'], N13);
    for (const s of salidas) assert.ok(callada(s), `${s.texto} → ${leido(s)}`);
  });

  it('NG4 tras el traspaso de la agenda: «¿el servicio duele?» se sigue respondiendo con lo publicado', async () => {
    const [s] = await conversacion(['¿el servicio duele?'], N13);
    assert.ok(leido(s!).startsWith(DOLOR), `${leido(s!)} | ${s!.flags.join(',')}`);
    // el traspaso es interno: sin decirle cuándo atiende el equipo.
    assert.doesNotMatch(leido(s!), PERSONA);
    assert.ok(s!.flags.includes(FLAG_INFO_TRAS_TRASPASO), s!.flags.join(','));
  });

  it('negativo: el síntoma propio tras el traspaso de la agenda sigue por urgencias', async () => {
    const [s] = await conversacion(['me hice un servicio el jueves y tengo el labio hinchado y me duele mucho'], N13);
    assert.match(leido(s!), /urgencias/, leido(s!));
    assert.ok(!s!.flags.includes(FLAG_INFO_TRAS_TRASPASO), s!.flags.join(','));
  });
});

describe('R12 · P1 en la conversación: tras otro traspaso (pide una persona), sus datos tampoco', () => {
  it('el nombre y la cédula tras «quiero hablar con una asesora» esperan a la persona; «¿duele?» se responde', async () => {
    const [nombre, cedula, duele] = await conversacion(['me llamo Claudia Bernal', 'cédula 39876543', '¿el servicio de plan avanzado duele?'], ['quiero hablar con una asesora']);
    assert.ok(callada(nombre!), leido(nombre!));
    assert.ok(callada(cedula!), leido(cedula!));
    assert.ok(leido(duele!).startsWith(DOLOR), leido(duele!));
  });
});
