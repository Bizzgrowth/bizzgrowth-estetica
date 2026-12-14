/**
 * P1 (verificación en vivo , conv. 611, T3). El cliente da nombre, cédula y edad sin haber
 * elegido cupo; el modelo marca «agendar» y escribe «Te dejo la nota para que una asesora confirme tu cita.»; el código
 * (oferta directa de la Agenda de la IA) deja esa frase delante de los tres cupos. No había cupo, ni reserva, ni nota.
 *  · Causa: la regla 6 del prompt decía que el sistema «deja la cita apartada para que una asesora la confirme», y el
 *    modelo lo repetía como un hecho. Ahora la regla 6 (completa y corta), el resultado de anotar_para_equipo y la
 *    corrección de la cita inventada describen lo que pasa sin una frase que se pueda copiar como hecho.
 *  · Código: cuando el código ofrece los cupos sin que ella haya elegido, lo del modelo delante de la oferta no habla de
 *    la cita. Si trajo sus datos (sin preguntar nada), se le agradecen, como en C03; si no, se queda lo que responde.
 * Todo sintético: modelo falso y datos inventados.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { correccionDelSistema, instrucciones, textoResultadoAnotar } from '../src/llm/agente-llm';
import { REGLA_6_CORTA } from '../src/llm/contexto-modular';
import { cuerpoDeLaOfertaDirecta } from '../src/turnos/casos-turno';
import type { ContextoAgente } from '../src/comun/contratos';
import { correr, dobleAgendaIa, franjasDeLaSemana, leido, type SalidaPaso } from './apoyo-agenda';
import { INICIO_MS } from './e-buf-escenario';

const CTX = {
  cuentaId: '00000000-0000-0000-0000-000000000001',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300000, textoIdentificacion: 'Hola, soy el asistente virtual del negocio.' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
} as unknown as ContextoAgente;
const AHORA = new Date(INICIO_MS);
const conAgenda = () => dobleAgendaIa({ franjas: franjasDeLaSemana('2026-10-26', 30), ahora: () => AHORA, diasCerrados: { '2026-11-02': 'festivo', '2026-11-16': 'festivo' } });
const ofrecidas = (s: SalidaPaso) => s.flags.filter((f) => f.startsWith('agenda_ia:ofrecida='));

const T1 =
  'Con gusto te cuento: el plan de cuidado químico es una exfoliación controlada de la piel que complementa el servicio de manchas, marcas de acné, textura y líneas finas. Todo empieza con una asesoría de $300.000, que se abona al servicio bajo términos y condiciones. ¿Qué te gustaría mejorar con el plan de cuidado?';
const ACLARA = 'Perdona, no te seguí. ¿A qué te refieres con «la segunda»?';
const DATOS = 'Lina Marcela Torres Ruiz cc 39765432 tengo 45';

/** Lo que el modelo escribió (o podría escribir) en T3: la misma idea con otras palabras. */
const NARRACIONES = [
  'Te dejo la nota para que una asesora confirme tu cita.',
  'Perfecto, con esos datos el sistema deja tu cita apartada y una asesora te la confirma 🌸',
  'Listo, ya quedó tu solicitud registrada para que una asesora te confirme la cita.',
  'Gracias, ya le pasé tus datos al equipo para que te agenden.',
  'Dejé anotados tus datos; una asesora te escribe para confirmar.',
  'Perfecto, con esos datos ya podemos buscar tu espacio para la asesoría de plan de cuidado. Te comparto los horarios disponibles que ofrece el sistema en un momento.',
  'Perfecto, con tus datos ya queda todo listo para apartar tu cita de asesoría 🌸',
  'Con gusto, ya con tus datos el sistema te muestra los espacios disponibles para la asesoría. Quedo pendiente de cuál prefieres 😊',
  'Perfecto, con gusto te ayudo a buscar un espacio para tu asesoría. Voy a dejar tus datos para que el sistema te ofrezca los horarios disponibles y una asesora te confirme la cita.',
  'Ya tengo tu información, una asesora revisa la nota y te separa el cupo.',
];
/** Lo que no puede quedar delante de la oferta (una nota, una reserva, una confirmación, el sistema). */
const NARRA = /nota|asesora|confirm|apart|separ|reserv|registr|sistema|equipo|anotad|en un momento|todo listo|tus datos|esos datos/i;

const ultimoUsuario = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');
const marcaAgendar = (contenido: string | null): RespuestaModelo => ({
  mensaje: {
    role: 'assistant',
    content: contenido,
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'anotar_para_equipo', arguments: JSON.stringify({ motivo: 'agendar', resumen: 'quiere agendar la asesoría de plan de cuidado' }) } }],
  } as unknown as MensajeModelo,
  tokensEntrada: 1,
  tokensSalida: 1,
});
const texto = (t: string): RespuestaModelo => ({ mensaje: { role: 'assistant', content: t }, tokensEntrada: 1, tokensSalida: 1 });

/**
 * El modelo falso de C06: T1 (sin lista), la aclaración de «la segunda» y, con los datos, la marca «agendar» y la frase dada.
 * `enLaMisma`: el texto va en la misma respuesta que la marca (sin segunda llamada); si no, después del resultado.
 */
function modeloC06(frase: string, enLaMisma = false) {
  return (m: MensajeModelo[]): RespuestaModelo => {
    const u = ultimoUsuario(m);
    if (/la segunda/i.test(u)) return texto(ACLARA);
    if (/plan de cuidado/i.test(u) && !/Lina|\[/.test(u)) return texto(T1);
    if (m.at(-1)?.role === 'tool') return texto(frase);
    return marcaAgendar(enLaMisma ? frase : null);
  };
}

async function tercerTurno(frase: string, enLaMisma = false, datos = DATOS): Promise<SalidaPaso> {
  const doble = conAgenda();
  const { salidas, m } = await correr([{ texto: 'buenas, me interesa una asesoria para plan de cuidado' }, { texto: 'la segunda' }, { texto: datos }], {
    crmExtra: doble.crm,
    modeloCompleto: modeloC06(frase, enLaMisma),
    extra: { agendaTraspaso: 'encendido', agendaIaConfirma: 'apagado' },
  });
  await m.cerrar();
  return salidas[2]!;
}

describe('P1 (C06 T3): los datos sin cupo elegido reciben un agradecimiento y los cupos, nunca una nota, una reserva ni una confirmación', () => {
  it('la frase de la conv. 611 (en una segunda llamada, tras el resultado de la nota)', async () => {
    const s = await tercerTurno(NARRACIONES[0]!);
    assert.ok(s.flags.includes('agenda_ia:oferta_directa'), s.flags.join(','));
    assert.equal(ofrecidas(s).length, 3, leido(s));
    assert.doesNotMatch(leido(s), /Te dejo la nota|una asesora confirme/i, leido(s));
    assert.match(leido(s), /^¡Gracias!\n\nTengo estos tres espacios para tu asesoría:/u, leido(s));
    assert.match(leido(s), /¿Cuál prefieres\?$/u);
  });

  // En la conversación, la frase de la 611 en la misma respuesta que la marca y tres redacciones más (cada una es un montaje
  // con su base PGlite; todas las redacciones, en la prueba pura de abajo).
  for (const [frase, enLaMisma] of [
    [NARRACIONES[0]!, true],
    [NARRACIONES[1]!, false],
    [NARRACIONES[5]!, true],
    [NARRACIONES[7]!, false],
  ] as const) {
    it(`otra redacción de la misma idea${enLaMisma ? ' (en la misma respuesta que la marca)' : ''}: ${frase.slice(0, 60)}…`, async () => {
      const s = await tercerTurno(frase, enLaMisma);
      assert.equal(ofrecidas(s).length, 3, leido(s));
      const antes = leido(s).split('Tengo estos tres espacios')[0]!;
      assert.doesNotMatch(antes, NARRA, leido(s));
      assert.match(antes, /^¡Gracias!\s*$/u, leido(s));
    });
  }

  it('con «me llamo …» se le agradece por su nombre de pila (como en C03)', async () => {
    const s = await tercerTurno(NARRACIONES[0]!, false, 'me llamo Lina Marcela Torres Ruiz, cc 39765432, tengo 45');
    assert.match(leido(s), /^¡Gracias, Lina!\n\nTengo estos tres espacios/u, leido(s));
  });
});

describe('P1: lo del modelo delante de la oferta directa (cuerpoDeLaOfertaDirecta, pura)', () => {
  const PERFIL = ['agenda:perfil=nombre+documento', 'agenda:mayor'];

  it('con sus datos y sin pregunta: solo el agradecimiento, diga lo que diga el modelo', () => {
    for (const frase of [...NARRACIONES, 'Gracias por contarme.', 'Quedo pendiente de lo que necesites 🌸', '¡Con gusto!']) {
      assert.equal(cuerpoDeLaOfertaDirecta(frase, DATOS, PERFIL), '¡Gracias!', frase);
    }
    assert.equal(cuerpoDeLaOfertaDirecta(NARRACIONES[0]!, 'me llamo Lina Torres, cc 39765432, tengo 45', PERFIL), '¡Gracias, Lina!');
  });

  it('sin datos: lo que narra la cita sale; lo que responde se queda', () => {
    for (const frase of NARRACIONES) {
      const c = cuerpoDeLaOfertaDirecta(frase, 'quiero agendar', []);
      assert.doesNotMatch(c, NARRA, `${frase} → ${c}`);
    }
    assert.equal(cuerpoDeLaOfertaDirecta('¡Qué bien! ¿Qué día te queda mejor para la asesoría?', 'me interesa, ¿cómo hacemos?', []), '¡Qué bien!');
    const fixer = 'Claro que sí, el Fixer es una opción muy buena para firmeza y contorno ✨ Todo empieza con una asesoría de $300.000, que se abona al servicio bajo términos y condiciones.';
    assert.equal(cuerpoDeLaOfertaDirecta(fixer, 'la segunda', []), fixer);
    assert.equal(
      cuerpoDeLaOfertaDirecta('La asesoría tiene un costo de $300.000 y se abona al servicio. Te dejo la nota para que una asesora confirme tu cita.', '¿cuánto vale? quiero agendar', []),
      'La asesoría tiene un costo de $300.000 y se abona al servicio.',
    );
  });

  it('con sus datos y una pregunta: el agradecimiento y la respuesta, sin lo que narra la cita', () => {
    const c = cuerpoDeLaOfertaDirecta(
      'Sí, la asesoría se abona al servicio bajo términos y condiciones. Te dejo la nota para que una asesora confirme tu cita.',
      `${DATOS}, ¿la asesoría se abona?`,
      PERFIL,
    );
    assert.equal(c, '¡Gracias! Sí, la asesoría se abona al servicio bajo términos y condiciones.');
  });

  it('negativo: «aparte de», «el profesional te confirma en la asesoría» y lo publicado no son de la cita', () => {
    const t = 'Aparte de las manchas, el plan de cuidado mejora la textura. El profesional revisa tu piel en la asesoría.';
    assert.equal(cuerpoDeLaOfertaDirecta(t, 'la segunda', []), t);
  });
});

describe('P1: el prompt de ese camino no le da al modelo frases que pueda repetir como hechos', () => {
  const COPIABLES = [
    /deja la cita apartada/i,
    /para que una asesora la confirme/i,
    /una asesora la confirma/i,
    /una asesora le confirmará la cita/i,
    /te dejo/i,
    /queda apartada/i,
    /deja la cita agendada/i,
    /los ofrece el sistema/i,
  ];
  const perfiles = [
    { base: true, agendaTraspaso: true, agendaIa: true, agendaIaConfirma: false },
    { base: true, agendaTraspaso: true, agendaIa: true, agendaIaConfirma: true },
    { base: true, agendaIa: true, agendaIaConfirma: false },
  ];

  it('la regla 6 con la Agenda de la IA describe lo que pasa sin una frase que copiar', () => {
    for (const perfil of perfiles) {
      const p = instrucciones(CTX, [], false, 'BASE', perfil);
      const regla6 = p.split('\n').find((l) => l.startsWith('6. Agendar'))!;
      for (const c of COPIABLES) assert.doesNotMatch(regla6, c, `${JSON.stringify(perfil)}: ${regla6}`);
      assert.match(regla6, /no le cuentes lo que hará el sistema ni qué pasará con su cita/);
      assert.match(regla6, /usa anotar_para_equipo con motivo «agendar»/);
      assert.match(regla6, /si no preguntó nada, agradece en una frase corta/);
    }
  });

  it('la regla 6 corta tampoco', () => {
    for (const c of COPIABLES) assert.doesNotMatch(REGLA_6_CORTA, c);
    assert.match(REGLA_6_CORTA, /no le cuentes lo que hará el sistema/);
  });

  it('el resultado de anotar «agendar» con la Agenda de la IA le dice que el código sigue justo después, sin narrarlo', () => {
    const r = textoResultadoAnotar('agendar', true);
    for (const c of COPIABLES) assert.doesNotMatch(r, c);
    assert.match(r, /justo después de lo que escribas/);
    assert.match(r, /si no preguntó nada, agradece en una frase corta/);
    // Fuera de la agenda (o sin la Agenda de la IA), el de siempre.
    assert.equal(textoResultadoAnotar('especializado', true), textoResultadoAnotar('agendar', false));
    assert.match(textoResultadoAnotar('especializado', true), /la persona no lo ve/);
  });

  it('la corrección de la cita inventada no le dicta «una asesora la confirma» ni «la deja agendada»', () => {
    for (const iaConfirma of [false, true]) {
      const c = correccionDelSistema('cita_inventada', 300_000, { iaConfirma });
      for (const x of COPIABLES) assert.doesNotMatch(c, x, c);
      assert.match(c, /ni hables del estado de su cita/);
    }
  });
});
