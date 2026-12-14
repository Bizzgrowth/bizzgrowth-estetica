/**
 * R12 · «¿ya quedó?» tras un traspaso de la agenda (verificación en vivo R11f, VA2 y VA4, conv. 729 y 723). El modelo
 * anotaba la pregunta y callaba, porque la guía le prohibía hablar de la cita: ella esperaba hasta el martes sin saber nada.
 *  · La guía de la continuidad ya sabe en qué quedó la cita (R12 P2): ahora el modelo puede decir ese hecho tal cual cuando
 *    ella pregunta por su cita, sin prometer nada más; el sistema añade cuándo le escribe una persona y para qué.
 *  · La verificación de hechos (`citaInventadaSegunEstado` y la del cupo) compara lo que afirma con el estado: un día, una
 *    hora o un estado distinto («quedó agendada» con el cupo solo apartado; «quedó apartado» sin cupo) se rechaza.
 *  · Sus datos, una elección o un día siguen esperando a la persona (R12 P1); «¿duele?» se sigue respondiendo.
 * Todo sintético: modelos falsos y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { estadoCitaDe } from '../src/llm/agente-llm';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { citaInventadaSegunEstado } from '../src/llm/verificar-salida';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { normalizar } from '../src/motor/salida';
import { guiaInfoTrasTraspaso, hechoDeLaCita, lineaDeLaPersona, lineaDeLaPersonaConLaCita, preguntaParaElModeloTrasTraspaso } from '../src/turnos/info-tras-traspaso';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS, type Montaje } from './e-buf-escenario';

const DOMINGO = new Date('2026-11-15T14:00:00Z');
const CUANDO = 'el martes desde las 8:00 a. m.';
const APARTADO = 'Tu cupo del martes 17 de noviembre a las 8:00 a. m. quedó apartado.';
const SIN_CUPO = 'Todavía no tienes un cupo apartado ni una cita.';
const DOLOR = 'El servicio se aplica con el proceso tópica: es muy tolerable.';

const sistema = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system')?.content ?? '');
const ultimoUsuario = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');
const texto = (t: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: t }, tokensEntrada: 1, tokensSalida: 1 });
const anota = (): RespuestaModelo => ({
  mensaje: {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'anotar_para_equipo', arguments: JSON.stringify({ motivo: 'otro', resumen: 'lo revisa la persona' }) } }],
  } as unknown as MensajeModelo,
  tokensEntrada: 1,
  tokensSalida: 1,
});

/** Lo que dice el modelo falso cuando ella pregunta por su cita: por defecto, el hecho que le da la guía, tal cual. */
let respuestaCita: ((guia: string) => string) | null = null;
const continuidad: MensajeModelo[][] = [];
function modelo(m: MensajeModelo[]): RespuestaModelo {
  if (!/ya la tiene una persona del equipo/.test(sistema(m))) return texto('Con gusto te ayudo.');
  continuidad.push(m);
  if (m.at(-1)?.role === 'tool') return texto('');
  const u = ultimoUsuario(m);
  if (/duele/i.test(u)) return texto(DOLOR);
  if (/qued|confirmad|agendad/i.test(u)) {
    const hecho = /tal cual: «([^»]+)»/.exec(sistema(m))?.[1];
    if (respuestaCita) return texto(respuestaCita(sistema(m)));
    return hecho ? texto(hecho) : anota();
  }
  return anota();
}

const APARTAR = ['quiero información de rellenos para los surcos nasogenianos, quiero agendar', 'la primera'];
const SIN_ELEGIR = ['quiero agendar una asesoria para plan premium', 'Ana Torres Gil', 'mmm'];

async function conversacion(traspaso: readonly string[], pasos: readonly string[]): Promise<SalidaPaso[]> {
  continuidad.length = 0;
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

describe('R12 · «¿ya quedó?» tras el traspaso de la agenda: lo puro', () => {
  const inicio = '2026-11-21T09:00:00-05:00';
  it('el hecho de la cita, tal cual, para cada estado (sin «a. m..»)', () => {
    relojAgenda.ahora = () => DOMINGO;
    assert.equal(hechoDeLaCita({ estado: 'apartada', inicio }), 'Tu cupo del sábado 21 de noviembre a las 9:00 a. m. quedó apartado.');
    assert.equal(hechoDeLaCita({ estado: 'apartada', inicio: null }), 'Tu cupo para la asesoría quedó apartado.');
    assert.equal(hechoDeLaCita({ estado: 'confirmada', inicio }), 'Tu asesoría quedó agendada para el sábado 21 de noviembre a las 9:00 a. m.');
    assert.equal(hechoDeLaCita({ estado: 'sin_cupo' }), SIN_CUPO);
  });

  it('la guía: puede decir ese hecho si pregunta por su cita, y nada más', () => {
    const g = guiaInfoTrasTraspaso(CUANDO, { estado: 'apartada', inicio });
    assert.match(g, /tal cual: «Tu cupo del sábado 21 de noviembre a las 9:00 a\. m\. quedó apartado\.»/);
    assert.match(g, /No hables de su cita ni de sus datos/);
    // Sin un traspaso de la agenda, ningún hecho que decir.
    assert.doesNotMatch(guiaInfoTrasTraspaso(CUANDO, null), /tal cual/);
  });

  it('la línea de la persona dice para qué, solo si el modelo dijo el hecho de la cita', () => {
    const apartada = { estado: 'apartada' as const, inicio };
    // el traspaso es interno: el hecho de la cita, sin «El equipo atiende el chat…».
    assert.equal(lineaDeLaPersonaConLaCita(CUANDO, apartada, 'Tu cupo del sábado 21 de noviembre a las 9:00 a. m. quedó apartado.'), 'La cita queda pendiente de confirmación del negocio.');
    assert.equal(lineaDeLaPersonaConLaCita(CUANDO, { estado: 'sin_cupo' }, SIN_CUPO), 'Queda pendiente terminar de agendar.');
    assert.equal(lineaDeLaPersonaConLaCita(CUANDO, apartada, 'La asesoría dura unos 30 minutos.'), lineaDeLaPersona(CUANDO));
    assert.equal(lineaDeLaPersonaConLaCita(CUANDO, null, SIN_CUPO), lineaDeLaPersona(CUANDO));
  });

  it('el estado de la cita llega a la verificación (cupo apartado)', () => {
    assert.equal(estadoCitaDe({ respaldo: '', citaApartada: true }), 'apartada');
    assert.equal(estadoCitaDe({ respaldo: '' }), 'nada');
  });

  it('la verificación rechaza lo que no coincide con el estado', () => {
    const real = { inicios: [inicio], ahora: DOMINGO };
    const v = (t: string, cita: 'nada' | 'apartada' | 'confirmada') => citaInventadaSegunEstado(normalizar(t), cita, real);
    assert.equal(v('Tu cupo del sábado 21 de noviembre a las 9:00 a. m. quedó apartado.', 'apartada'), false);
    assert.equal(v('Tu cupo del viernes 20 de noviembre a las 9:00 a. m. quedó apartado.', 'apartada'), true);
    assert.equal(v('Tu cupo del sábado 21 de noviembre a las 4:00 p. m. quedó apartado.', 'apartada'), true);
    assert.equal(v('Tu cita ya quedó confirmada para el sábado.', 'apartada'), true);
    assert.equal(v('Tu cupo quedó apartado.', 'nada'), true);
    assert.equal(v(SIN_CUPO, 'nada'), false);
  });

  it('a quién pasa al modelo: la pregunta por su cita sí; sus datos, una elección o un día, no', () => {
    for (const t of ['¿ya quedó?', 'o sea ya quedó agendada mi cita o todavía no?', '¿mi cita quedó confirmada?', '¿ya tengo la cita?']) {
      assert.equal(preguntaParaElModeloTrasTraspaso(t, { deAgenda: true, cita: true }), true, t);
    }
    for (const t of ['la primera', 'me llamo Ana Pérez Ruiz', 'mi cedula es 1000000001', 'tengo 34 años', '¿me la cambias para el jueves a las 3?', 'quiero cancelar la cita', 'ok gracias']) {
      assert.equal(preguntaParaElModeloTrasTraspaso(t, { deAgenda: true, cita: true }), false, t);
    }
    // Sin un traspaso de la agenda (no hay un estado que decir), como antes.
    assert.equal(preguntaParaElModeloTrasTraspaso('o sea ya quedó agendada mi cita o todavía no?', {}), false);
  });
});

describe('R12 · «¿ya quedó?» tras el traspaso de la agenda, en la conversación', () => {
  it('VA2: cupo apartado → «¿ya quedó?»: el hecho, pendiente de confirmación del negocio', async () => {
    respuestaCita = null;
    const [s] = await conversacion(APARTAR, ['¿ya quedó?']);
    // sin «El equipo atiende el chat…» (el traspaso es interno).
    assert.equal(leido(s!), `${APARTADO}\n\nLa cita queda pendiente de confirmación del negocio.`, s!.flags.join(','));
  });

  it('VA2 (variante): «o sea ya quedó agendada mi cita o todavía no?» también recibe el hecho', async () => {
    respuestaCita = null;
    const [s] = await conversacion(APARTAR, ['o sea ya quedó agendada mi cita o todavía no?']);
    assert.ok(leido(s!).startsWith(APARTADO), `${leido(s!)} | ${s!.flags.join(',')}`);
  });

  it('C01: sin cupo → «¿ya quedó?»: que todavía no, y que queda pendiente terminar de agendar', async () => {
    respuestaCita = null;
    const [s] = await conversacion(SIN_ELEGIR, ['¿ya quedó?']);
    assert.equal(leido(s!), `${SIN_CUPO}\n\nQueda pendiente terminar de agendar.`, s!.flags.join(','));
  });

  for (const [nombre, traspaso, dicho] of [
    ['otro día', APARTAR, 'Tu cupo del sábado 21 de noviembre a las 8:00 a. m. quedó apartado.'],
    ['otra hora', APARTAR, 'Tu cupo del martes 17 de noviembre a las 3:00 p. m. quedó apartado.'],
    ['«agendada» con el cupo solo apartado', APARTAR, 'Tu cita ya quedó confirmada para el martes 17 de noviembre a las 8:00 a. m.'],
    ['un cupo apartado sin cupo', SIN_ELEGIR, 'Tu cupo del martes 17 de noviembre a las 8:00 a. m. quedó apartado.'],
  ] as const) {
    it(`la verificación rechaza lo que no coincide con el estado (${nombre}): no se envía`, async () => {
      respuestaCita = () => dicho;
      try {
        const [s] = await conversacion(traspaso, ['¿ya quedó?']);
        // Llegó al modelo (como el hecho verdadero, que sí sale): lo que no se envía es lo que la verificación rechazó.
        assert.ok(s!.modelo && s!.flags.includes('info:modelo'), s!.flags.join(','));
        assert.equal(leido(s!), '', s!.flags.join(','));
      } finally {
        respuestaCita = null;
      }
    });
  }

  it('negativo: sus datos y una elección siguen esperando a la persona (sin el modelo)', async () => {
    respuestaCita = null;
    const salidas = await conversacion(APARTAR, ['me llamo Ana Pérez Ruiz', 'mi cedula es 1000000001', 'tengo 34 años', 'mejor la segunda']);
    for (const s of salidas) {
      assert.equal(leido(s), '', `${s.texto}: ${s.flags.join(',')}`);
      assert.equal(s.flags.includes('info:modelo'), false, `${s.texto}: ${s.flags.join(',')}`);
    }
  });

  it('negativo: «¿duele?» se sigue respondiendo, sin hablar de la cita', async () => {
    respuestaCita = null;
    const [s] = await conversacion(APARTAR, ['¿el servicio duele?']);
    assert.ok(leido(s!).startsWith(DOLOR), leido(s!));
    // sin decirle cuándo atiende el equipo.
    assert.doesNotMatch(leido(s!), /El equipo atiende el chat/);
  });
});
