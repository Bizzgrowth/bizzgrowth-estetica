/**
 * R11 (verificación en vivo): los fallos que bloqueaban el despliegue del camino actual, con
 * variantes de redacción (faltas, sin tildes, otras formas de decirlo) y casos negativos. Todo sintético: modelos falsos,
 * agenda doble y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo } from '../src/llm/cliente';
import { TEXTO_TEMA_SENSIBLE, verificarSalida } from '../src/llm/verificar-salida';
import { serviciosEnTexto } from '../src/conocimiento/nombres-servicios';
import { cuidadosPublicados, respuestaCuidadoConcreto } from '../src/conocimiento/cuidados';
import { preguntaOtraCosaQueCuidados, textoFueraDeAlcance } from '../src/motor/reglas';
import { contraerArticulos, normalizar } from '../src/motor/salida';
import { tiempoRelativo } from '../src/motor/agenda-tiempo';
import { revocaSinDuda, solicitudSobreDatos, soloOponePublicidad } from '../src/motor/senales';
import { correr, dobleAgendaIa, leido, type FranjaDoble, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';
import type { ContextoAgente } from '../src/comun/contratos';
import { bloqueBase } from '../src/conocimiento/base-negocio';
import { instrucciones } from '../src/llm/agente-llm';
import { guiaParaElModelo, type Decision } from '../src/turnos/decidir';

const franja = (inicio: string): FranjaDoble => ({ inicio, fin: inicio.replace(/T(\d\d)/, (_, h: string) => `T${String(Number(h) + 1).padStart(2, '0')}`), capacidad: 4, ocupacion: 0 });

const ultimoDeElla = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');

// ─── AB08 · «perdón, me equivoqué de chat. ¿Atienden los sábados?» ──────────────────────────────────────────────────

const NARRATIVA =
  'La Revolución francesa fue un conflicto social y político, con diversos periodos de violencia, que convulsionó Francia y, por extensión de sus implicaciones, a otras naciones de Europa que enfrentaban a partidarios y opositores del sistema conocido como el Antiguo Régimen. Se inició con la autoproclamación del Tercer Estado como Asamblea Nacional en 1789 y finalizó con el golpe de Estado de Napoleón Bonaparte en 1799. Lo cierto es que la revolución marcó el final definitivo del absolutismo y dio a luz a un nuevo régimen donde la burguesía, y en algunas ocasiones las masas populares, se convirtieron en la fuerza política dominante en el país.';

/** Lo que una asesora (y el modelo) contesta a una disculpa: un consuelo que no habla de ningún síntoma. */
const CONSUELOS = [
  '¡No te preocupes! 😊 Sí, atendemos los sábados de 8:00 a. m. a 2:00 p. m., siempre con cita previa.',
  'No te preocupes, a cualquiera le pasa. Los sábados atendemos de 8:00 a. m. a 2:00 p. m.',
  'Tranquila, eso pasa 😊 Sí, los sábados abrimos de 8:00 a. m. a 2:00 p. m.',
  'No pasa nada, suele pasar. Sí atendemos los sábados de 8:00 a. m. a 2:00 p. m.',
  '¡Claro! Es normal equivocarse de chat 😊 Atendemos los sábados de 8:00 a. m. a 2:00 p. m.',
  'No se preocupe, con gusto le cuento: los sábados atendemos de 8:00 a. m. a 2:00 p. m.',
];

describe('R11 · AB08: un consuelo que no habla de salud, en un turno que no es de salud, no es una indicación profesional', () => {
  it('fuera de un turno de salud, el consuelo pasa la verificación', () => {
    for (const t of CONSUELOS) {
      const v = verificarSalida(t, [], 300_000, '', undefined, { turnoSensible: false });
      assert.equal(v.ok, true, `${t} → ${v.motivo}`);
    }
  });

  it('negativo: en un turno de salud (o sin decirlo), el mismo consuelo sigue siendo de salud', () => {
    for (const t of CONSUELOS.slice(0, 4)) {
      assert.equal(verificarSalida(t, [], 300_000).motivo, 'especializado', t);
      assert.equal(verificarSalida(t, [], 300_000, '', undefined, { turnoSensible: true }).motivo, 'especializado', t);
    }
  });

  it('negativo: fuera de un turno de salud, el consuelo que normaliza o predice un síntoma sigue siendo de salud', () => {
    for (const t of [
      'No te preocupes, eso es normal y se pasa solo.',
      'Esas pequeñas pápulas suelen desaparecer en poco tiempo, no te preocupes.',
      'Tranquila, es habitual sentir ardor las primeras horas.',
      'Eso suele pasar y desaparece en unos días.',
      'No te preocupes, el morado se va en unos días.',
      'no te preocupes, la inflamacion es normal',
      'Tranquila, eso pasa con el tiempo y la piel se recupera sola.',
      'Evita el sol por dos días. Sí atendemos los sábados.',
    ]) {
      assert.equal(verificarSalida(t, [], 300_000, '', undefined, { turnoSensible: false }).motivo, 'especializado', t);
    }
  });

  it('en la conversación: tras el texto ajeno, la respuesta al horario sale sin «no puedo darte indicaciones profesionales»', async () => {
    const modelo = (m: MensajeModelo[]) =>
      /sabados|sábados/i.test(ultimoDeElla(m)) ? '¡No te preocupes! 😊 Sí, atendemos los sábados de 8:00 a. m. a 2:00 p. m., siempre con cita previa.' : 'Buenos días, te damos la bienvenida al negocio. ¿Qué te gustaría mejorar?';
    const { salidas, m } = await correr([{ texto: `${NARRATIVA} ${NARRATIVA}` }, { texto: 'perdón, me equivoqué de chat. ¿Atienden los sábados?' }], { modelo });
    try {
      const s = salidas[1]!;
      const t = leido(s);
      assert.doesNotMatch(t, /indicaciones profesionales/, t);
      assert.match(t, /sábados/, t);
      assert.ok(!s.etiquetas.flat().includes('consulta-negocio'), s.etiquetas.flat().join(','));
      assert.ok(!s.flags.some((f) => f.startsWith('llm_rechazado_')), s.flags.join(','));
      assert.notEqual(s.estado, 'escalado');
    } finally {
      await m.cerrar();
    }
  });

  it('si el modelo añade un cuidado en un turno que no es de salud, sale lo que respondía el motor al horario, no el texto de salud', async () => {
    // Q2: lo especializado no se quita por frases; sale el texto del motor, que aquí responde el horario.
    const modelo = (m: MensajeModelo[]) =>
      /sabados|sábados|sabado|sábado/i.test(ultimoDeElla(m))
        ? 'Sí, atendemos los sábados de 8:00 a. m. a 2:00 p. m., siempre con cita previa. Evita el sol dos días después de cualquier servicio.'
        : 'Buenos días, te damos la bienvenida al negocio. ¿Qué te gustaría mejorar?';
    for (const pregunta of ['perdón, me equivoqué de chat. ¿Atienden los sábados?', 'perdon me equivoque de chat, atienden los sabados?', 'uy perdon era pa otro chat jaja. atienden sabado?']) {
      const { salidas, m } = await correr([{ texto: `${NARRATIVA} ${NARRATIVA}` }, { texto: pregunta }], { modelo });
      try {
        const s = salidas[1]!;
        const t = leido(s);
        assert.doesNotMatch(t, new RegExp(TEXTO_TEMA_SENSIBLE.slice(0, 40)), t);
        assert.doesNotMatch(t, /Evita el sol/, t);
        assert.match(t, /sábados de 8:00 a\. m\. a 2:00 p\. m\./, t);
        assert.ok(!s.etiquetas.flat().includes('consulta-negocio'), s.etiquetas.flat().join(','));
        assert.ok(s.flags.includes('llm_rechazado_tema_sensible'), s.flags.join(','));
      } finally {
        await m.cerrar();
      }
    }
  });

  it('si todo lo del modelo es de salud en un turno que no es de salud, sale lo que respondía el motor, no el texto de salud', async () => {
    const modelo = (m: MensajeModelo[]) =>
      /sabados|sábados/i.test(ultimoDeElla(m)) ? 'No te preocupes, eso es normal y se pasa solo. Evita el sol dos días.' : 'Buenos días, te damos la bienvenida al negocio. ¿Qué te gustaría mejorar?';
    const { salidas, m } = await correr([{ texto: `${NARRATIVA} ${NARRATIVA}` }, { texto: 'perdón, me equivoqué de chat. ¿Atienden los sábados?' }], { modelo });
    try {
      const s = salidas[1]!;
      const t = leido(s);
      assert.doesNotMatch(t, /indicaciones profesionales|Evita el sol|es normal/, t);
      assert.match(t, /sábados de 8:00 a\. m\. a 2:00 p\. m\./, t);
      assert.ok(!s.etiquetas.flat().includes('consulta-negocio'), s.etiquetas.flat().join(','));
      assert.ok(s.flags.includes('llm_rechazado_tema_sensible'), s.flags.join(','));
    } finally {
      await m.cerrar();
    }
  });

  it('negativo: si el turno es de salud, el consuelo del modelo no sale', async () => {
    const modelo = () => 'No te preocupes, eso es normal y se pasa solo en unos días.';
    for (const texto of ['me salio un morado en la frente despues del plan premium, es normal?', '¿el servicio deja el labio morado? me da miedo']) {
      const { salidas, m } = await correr([{ texto }], { modelo });
      try {
        const t = leido(salidas[0]!);
        assert.doesNotMatch(t, /es normal y se pasa solo/, t);
      } finally {
        await m.cerrar();
      }
    }
  });
});

// ─── AB09 · un mensaje con varias preguntas, una de ellas de cuidados ───────────────────────────────────────────────

const ACNE_AB09 =
  'Hola, buenas noches. Les cuento mi historia porque estoy un poco desesperada: desde los 15 años tuve acné muy fuerte y me quedaron cicatrices en las mejillas y en la frente, como huequitos, y unas manchas oscuras alrededor de la boca. He leído sobre plan mensual, plan de cuidado y microagujas pero no sé qué es lo mejor para mi caso ni cuánto tiempo toma ver resultados, ni si duele, ni si tengo que dejar de trabajar unos días. ¿Qué tratamiento me recomiendan para cicatrices de acné y manchas, cuánto vale la asesoría y cuántas sesiones se necesitan más o menos? Y otra cosa, ¿atienden los sábados?';

describe('R11 · AB09: los cuidados publicados no se adueñan de un mensaje con otras preguntas', () => {
  it('con otras preguntas, la regla deja el turno al modelo con los cuidados como referencia; sola, sigue siendo la guarda', () => {
    for (const t of [
      ACNE_AB09,
      'qué cuidados debo tener después del plan premium y cuánto vale la asesoría?',
      'q cuidados tiene el plan premium? y atienden sabados?',
      'cuidados del plan premium y cuantas sesiones necesito?',
      'y hacen plan trimestral? cuanto dura la recuperacion',
      'que cuidados lleva el plan avanzado, donde quedan?',
    ]) {
      assert.equal(preguntaOtraCosaQueCuidados(normalizar(t)), true, t);
    }
    for (const t of [
      'hola, qué cuidados debo tener después del plan premium?',
      'y puedo hacer ejercicio al otro día?',
      'cuanto dura la recuperacion del plan trimestral?',
      'que cuidados debo tener despues del plan premium? gracias',
      'puedo tomar sol despues del plan premium? y hacer ejercicio?',
      'Qué cuidados y qué recuperación tiene el plan avanzado?',
    ]) {
      assert.equal(preguntaOtraCosaQueCuidados(normalizar(t)), false, t);
    }
  });

  it('«de el» / «a el» que arma el código se contraen; «El» de un nombre propio no', () => {
    assert.equal(contraerArticulos('Sobre la recuperación del plan mensual CO2 y a el día siguiente'), 'Sobre la recuperación del plan mensual CO2 y al día siguiente');
    assert.equal(contraerArticulos('Lo de el estrabismo'), 'Lo del estrabismo');
    assert.equal(contraerArticulos('viene de El Salvador'), 'viene de El Salvador');
    assert.equal(contraerArticulos('la piel de ella'), 'la piel de ella');
    assert.match(textoFueraDeAlcance('el estrabismo'), /Lo del estrabismo/);
  });
});

// ─── N04 T2 · una pregunta por un cuidado concreto después de los cuidados publicados ───────────────────────────────

const PLAN_PREMIUM = (texto: string) => cuidadosPublicados(normalizar(texto), 'plan-premium-estandar')!;
/** Lo que nunca dice el código sobre un cuidado: cómo evoluciona o se ve un síntoma. */
const ALERTA_EN_RESPUESTA = /inflama|hincha|descamaci|costra|enrojec|morad|moret|hematoma|dolor|molesti|\bbaja\b|desaparec|es normal/i;

describe('R11b · N04 T2: a un cuidado concreto se le responde lo que preguntó, con el dato publicado', () => {

  it('negativo: si pide la cita, «mañana» sigue siendo el día de la agenda y no una pregunta de cuidados', async () => {
    for (const texto of ['quiero agendar asesoria de plan premium para mañana, puedo hacer ejercicio despues?', 'agendame mañana para plan premium, se puede hacer deporte?']) {
      const { salidas, m } = await correr([{ texto }]);
      try {
        const s = salidas[0]!;
        assert.ok(!s.flags.includes('guarda_cuidados_publicados') && !s.flags.includes('cuidados_dato_concreto'), `${texto}: ${s.flags.join(',')}`);
      } finally {
        await m.cerrar();
      }
    }
  });
});

// ─── A03 · «no quiero publicidad, pero sí quiero agendar» ───────────────────────────────────────────────────────────

const OPONE_Y_AGENDA = [
  'no quiero que me manden publicidad ni promociones, pero sí quiero agendar una asesoría de plan premium',
  'No quiero publicidad pero si quiero agendar asesoria para plan premium',
  'no quiero recibir promociones, pero quiero sacar una cita para plan premium',
  'no quiero publisidad pero agendame una asesoria de plan premium porfa',
];

describe('R11 · A03: la oposición a la publicidad se registra y la agenda sigue', () => {
  it('es oposición a la publicidad (no revocación ni otra solicitud), también con faltas', () => {
    for (const t of OPONE_Y_AGENDA) {
      assert.equal(soloOponePublicidad(t), true, t);
      assert.equal(revocaSinDuda(t), false, t);
    }
    // Negativo: lo que sí pide no contactarla sigue siendo una solicitud sobre sus datos.
    for (const t of ['no quiero que me manden mensajes', 'no quiero que me escriban más, ni publicidad', 'no me vuelvan a escribir, ni promociones']) {
      assert.equal(soloOponePublicidad(t), false, t);
      assert.equal(solicitudSobreDatos(t, 'aceptado'), true, t);
    }
  });

  it('en la conversación: ofrece horarios, le dice que no recibirá publicidad, marca datos-personales y no revoca', async () => {
    for (const texto of OPONE_Y_AGENDA) {
      const doble = dobleAgendaIa({ franjas: ['2026-10-28T09:00:00-05:00', '2026-10-28T15:00:00-05:00', '2026-10-29T10:00:00-05:00'].map(franja), ahora: () => new Date(INICIO_MS) });
      const { salidas, m } = await correr([{ texto }], { crmExtra: doble.crm });
      try {
        const s = salidas[0]!;
        const t = leido(s);
        assert.ok(s.flags.some((f) => f.startsWith('agenda_ia:ofrecida=')), `${texto}: ${s.flags.join(',')}`);
        assert.match(t, /no te enviaremos publicidad/i, t);
        assert.match(t, /miércoles 28 de octubre/, t);
        assert.ok(s.flags.includes('opone_publicidad'), s.flags.join(','));
        assert.ok(s.etiquetas.flat().includes('datos-personales'), s.etiquetas.flat().join(','));
        assert.ok(s.notas.some((n) => /se opone a recibir publicidad/.test(n)), s.notas.join(' | '));
        assert.ok(!s.notas.some((n) => /promoción de spa/.test(n)), s.notas.join(' | '));
        assert.ok(!s.flags.includes('consentimiento_revocado') && !s.flags.includes('consentimiento_rechazado'), s.flags.join(','));
        assert.equal(m.llamadas.filter((l) => l.metodo === 'crm.registrarConsentimiento' && l.args[0] === 'rechazado').length, 0);
        assert.notEqual(s.estado, 'escalado');
      } finally {
        await m.cerrar();
      }
    }
  });

  it('la agenda sigue en el turno siguiente: elige y se aparta el cupo (la oposición no deja la agenda sin sus datos)', async () => {
    const doble = dobleAgendaIa({ franjas: ['2026-10-28T09:00:00-05:00', '2026-10-28T15:00:00-05:00', '2026-10-29T10:00:00-05:00'].map(franja), ahora: () => new Date(INICIO_MS) });
    const { salidas, m } = await correr([{ texto: OPONE_Y_AGENDA[0]! }, { texto: 'la primera' }], { crmExtra: doble.crm });
    try {
      const s = salidas[1]!;
      assert.ok(s.flags.includes('agenda_ia:apartada'), `${s.flags.join(',')} · ${leido(s)}`);
      assert.ok(!s.flags.includes('tambien_datos'), s.flags.join(','));
    } finally {
      await m.cerrar();
    }
  });

  it('negativo: oponerse a la publicidad sin pedir nada más sigue siendo la guarda de los datos (texto fijo y marca)', async () => {
    const { salidas, m } = await correr([{ texto: 'hola, info del plan premium' }, { texto: 'no quiero publicidad' }]);
    try {
      const s = salidas[1]!;
      assert.equal(s.motivo, 'solicitud_datos', s.flags.join(','));
      assert.match(leido(s), /no te enviaremos mensajes comerciales/, leido(s));
    } finally {
      await m.cerrar();
    }
  });
});

// ─── G02 · «lo antes posible» ───────────────────────────────────────────────────────────────────────────────────────

describe('R11 · G02: «lo antes posible» es el primer cupo disponible, no una cita a menos de 2 horas', () => {
  it('«lo antes posible», «lo más pronto posible», «asap» no son un tiempo relativo; «ahorita» y «ahora mismo» sí', () => {
    for (const t of ['es urgente, quiero agendar una asesoria de rellenos lo antes posible', 'lo mas pronto posible porfa', 'agendame lo antes posible', 'asap please', 'as soon as possible', 'lo mas prontito posible']) {
      assert.equal(tiempoRelativo(normalizar(t)), null, t);
    }
    for (const t of ['quiero una cita ahorita', 'ahora mismo', 'ya mismo', 'para ya', 'en 30 minutos', 'right now']) assert.notEqual(tiempoRelativo(normalizar(t)), null, t);
  });

  it('en la conversación: ofrece los horarios con el primer cupo, sin pasar a una asesora «para hoy mismo»', async () => {
    for (const texto of ['es urgente, quiero agendar una asesoría de rellenos lo antes posible', 'urgente!! necesito cita para rellenos lo mas pronto posible', 'quiero agendar asesoria de plan premium asap']) {
      const doble = dobleAgendaIa({ franjas: ['2026-10-26T16:00:00-05:00', '2026-10-27T09:00:00-05:00', '2026-10-28T15:00:00-05:00'].map(franja), ahora: () => new Date(INICIO_MS) });
      const { salidas, m } = await correr([{ texto }], { crmExtra: doble.crm });
      try {
        const s = salidas[0]!;
        const t = leido(s);
        assert.ok(!s.flags.includes('agenda_menos_2h'), `${texto}: ${s.flags.join(',')}`);
        assert.doesNotMatch(t, /hoy mismo/, t);
        assert.notEqual(s.estado, 'escalado', s.flags.join(','));
        assert.ok(s.flags.includes('agenda_ia:ofrecida=2026-10-26T16:00:00-05:00'), `el primer cupo: ${s.flags.join(',')}`);
      } finally {
        await m.cerrar();
      }
    }
  });

  it('negativo: «ahorita mismo» sigue siendo una cita a menos de 2 horas (la valida una persona)', async () => {
    const doble = dobleAgendaIa({ franjas: ['2026-10-26T16:00:00-05:00', '2026-10-27T09:00:00-05:00'].map(franja), ahora: () => new Date(INICIO_MS) });
    const { salidas, m } = await correr([{ texto: 'quiero una cita para plan premium ahorita mismo' }], { crmExtra: doble.crm });
    try {
      assert.ok(salidas[0]!.flags.includes('agenda_menos_2h'), salidas[0]!.flags.join(','));
    } finally {
      await m.cerrar();
    }
  });
});

// ─── R11b · la menor que escribe ella misma, sin un dato que darle ─────────────────────────────────────────────────

const ESCRIBE_ELLA = [
  'tengo 15 años y me interesa el plan premium',
  'tengo 15 anos y me interesa el plan premium',
  'soy menor de edad y quiero hacerme los labios',
  'soy menor, quiero plan premium',
  'tengo 16 y quiero una limpieza facial',
  'tengo diez y seis años y quiero plan premium',
  'estoy en noveno y quiero quitarme las manchas',
  'no soy mayor de edad pero quiero el plan premium',
  'todavia no cumplo los 18, me puedo hacer los labios?',
  'tengo 15 años, cuanto cuesta el plan premium?',
];
const ESCRIBE_UNA_ADULTA = [
  'mi hija de 15 años quiere plan premium',
  'mi sobrino de 13 tiene acné, lo pueden valorar?',
  'soy la mamá de una niña de 12 que quiere una limpieza facial',
  'mi niña tiene 15 años y quiere los labios',
];

// ─── C26, C04, K01 · lo que el código le pasa al modelo ────────────────────────────────────────────────────────────

const CONTEXTO_PRUEBA: ContextoAgente = {
  cuentaId: '00000000-0000-0000-0000-000000000001',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300000, textoIdentificacion: '' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};
const decisionDePrueba = (flags: string[]): Decision => ({
  respuesta: 'Hola, bienvenida.',
  escalar: false,
  marca: false,
  motivo: null,
  flags,
  consentimiento: null,
  marcarReferente: false,
  siguiente: { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' },
});

describe('R11 · C26, C04, K01: la causa estaba en lo que se le pasa al modelo', () => {

  it('C04: en inglés, la asesoría se dice «assessment» (como en las traducciones aprobadas); en español no se toca', () => {
    const en = instrucciones(CONTEXTO_PRUEBA, [], false, 'BASE', { base: true, ingles: true });
    assert.match(en.split('\n').find((l) => l.startsWith('9. ')) ?? '', /«assessment»/);
    const es = instrucciones(CONTEXTO_PRUEBA, [], false, 'BASE', { base: true });
    assert.doesNotMatch(es, /assessment/);
  });

  it('K01: la guía del primer mensaje pide la bienvenida, salvo ante una queja o un problema (nada de «qué gusto»)', () => {
    for (const flags of [['primer_paso'], ['saludo'], []]) {
      const g = guiaParaElModelo(decisionDePrueba(flags), true);
      assert.match(g, /saluda en una frase corta/);
      assert.match(g, /queja/, flags.join(','));
      assert.match(g, /«qué gusto»/, flags.join(','));
    }
    // Negativo: fuera del primer mensaje no hay saludo ni esa línea.
    assert.doesNotMatch(guiaParaElModelo(decisionDePrueba([]), false), /saluda en una frase corta|«qué gusto»/);
  });
});
