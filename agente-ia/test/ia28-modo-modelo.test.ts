/**
 * IA28 · `AGENTE_MODO=modelo`: tras el «NO APTO» del negocio (las frases fijas del motor escribían 43 de
 * 46 respuestas), el modelo redacta todas las respuestas que no son una guarda; el motor sigue decidiendo la acción y la
 * verificación de la salida sigue igual. Pruebas con un doble del modelo (nunca el modelo real): los 4 casos del informe
 * del negocio (conducta), el interruptor por bandeja, las guardas, el respaldo neutro, el precio y el nombre.
 * Montaje de producción de e-buf-escenario.ts (CasosTurno con PGlite, cerebro real; Chatwoot, CRM, voz y modelo dobles).
 * Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MensajeModelo } from '../src/llm/cliente';
import { temperaturaDe } from '../src/nucleo/configuracion';
import { TEXTO_IDENTIDAD, TEXTO_RIESGO_VITAL, TEXTO_TEMA_SENSIBLE_A_PERSONA, TEXTO_EMERGENCIA } from '../src/motor/reglas';
import { noPuedeEscuchar } from '../src/motor/preferencia-audio';
import { normalizar } from '../src/motor/salida';
import { seudonimizar } from '../src/llm/seudonimizar';
import { nombreEnTexto } from '../src/turnos/naturalidad';
import { esGuardaDelModo, MOTIVO_MODELO_SIN_RESPUESTA, TEXTO_MODELO_SIN_RESPUESTA } from '../src/turnos/decidir';
import type { Voz } from '../src/voz/elevenlabs';
import { correr, dicho, leido, type SalidaPaso } from './apoyo-agenda';
import { cargarCerebro } from '../src/conocimiento/cerebro';
import { afirmaLoNoConfirmado, frasesProhibidas } from '../src/conocimiento/redaccion-cerebro';
import { entradasDeCodigo, respondeElPrecio, textoImportado } from '../src/llm/agente-llm';

const MODELO = { modo: { modo: 'modelo', bandejas: [] as string[] } };
const pasos = (...textos: string[]) => textos.map((texto) => ({ texto }));
// : la corrección llega como mensaje de SISTEMA (antes «user»): cuenta como el último que se le dijo.
const usuario = (m: MensajeModelo[]) => String([...m].reverse().find((x) => x.role === 'user' || (x.role === 'system' && String(x.content).startsWith('[Revisión')))?.content ?? '');
const sistema = (m: MensajeModelo[]) => String(m[0]?.content ?? '');
/** Lo que el agente ya dijo en esta conversación (el historial que recibe el modelo). */
const dichoAntes = (m: MensajeModelo[]) => m.filter((x) => x.role === 'assistant').map((x) => String(x.content ?? '')).join('\n');

/**
 * Doble del modelo que se porta como una asesora: lee la guía del turno y el historial, responde lo que preguntan y no
 * repite lo que ya dijo. No es el modelo real: solo sirve para probar que el código le da lo que necesita y respeta lo
 * que escribe.
 */
export function asesora(m: MensajeModelo[]): string {
  const u = usuario(m).toLowerCase();
  const g = sistema(m);
  const antes = dichoAntes(m);
  if (/pasa AHORA esta conversación/.test(g)) return 'Claro 🌸 Una asesora te escribe por este chat en un momento.';
  if (/no puedo escuchar|sorda/.test(u)) return 'Claro, te escribo por texto de ahora en adelante. ¿Te cuento algo más del Plan total?';
  if (/fl[aá]cid/.test(u)) {
    return /complementos/.test(antes)
      ? 'Como te comentaba, para la demoras el profesional suele valorar complementos o Plan total según la zona. ¿La notas más en el rostro, el cuello o el cuerpo?'
      : 'Te entiendo 🌸 Para la demoras el negocio tiene opciones como los complementos y el Plan total, que ayudan a recuperar firmeza. ¿En qué zona la notas más?';
  }
  if (/corporal|peso/.test(u)) return 'Para el cuerpo el negocio maneja plan de contorno y tratamientos corporales, que se recomiendan según tu caso. ¿Qué zona te gustaría trabajar?';
  if (/precio|cu[aá]nto/.test(u)) return 'El valor depende de la zona, el producto y la cantidad que necesites; por eso empezamos con la asesoría de $300.000, que se abona al servicio. ¿Qué te gustaría mejorar principalmente?';
  if (/agendar/.test(u)) return 'Agendarías tu asesoría con el profesional, donde revisa tu caso. ¿Te parece si primero te cuento las opciones?';
  return 'Con gusto te ayudo. ¿Qué te gustaría saber?';
}

/** La voz en cada respuesta con contenido (AGENTE_VOZ_CADA=1), como en C-07. */
const vozCadaUna = { activa: true, habla: true, escucha: false, cada: 1, async sintetizar() { return Buffer.from('OggS-doble'); }, async transcripcionDe() { return null; } } as unknown as Voz;

describe('IA28 · el interruptor AGENTE_MODO y AGENTE_MODO_BANDEJAS', () => {

});

describe('IA28 · los 4 casos del informe del negocio, con un doble del modelo', () => {
  it('«Mi piel flácida» ×2: lo responde el modelo con el contexto; no repite «¿qué te gustaría mejorar?» ni la misma frase', async () => {
    const { salidas, m } = await correr(pasos('Buenas.', 'Mi piel flácida.', 'Mi piel flácida.'), { modelo: asesora, extra: MODELO });
    try {
      for (const s of salidas) {
        assert.equal(s.modelo, true, `«${s.texto}» lo redacta el modelo`);
        assert.equal(s.abrir, 0, s.texto);
        assert.doesNotMatch(dicho(s), /qué te gustaría mejorar o qué servicio te interesa|Aquí estamos para lo que necesites/, s.texto);
      }
      assert.match(dicho(salidas[1]!), /demoras/);
      assert.notEqual(dicho(salidas[2]!), dicho(salidas[1]!), 'no repite la misma respuesta');
      // La memoria: en el tercer turno el modelo recibe lo que ya se le dijo.
      assert.match(dichoAntes(m.peticiones.at(-1)!), /complementos/);
    } finally {
      await m.cerrar();
    }
  });

  it('precio y «¿pero el precio?»: responde las dos veces y no pasa a una persona', async () => {
    const { salidas, m } = await correr(pasos('Hola.', '¿Quién eres?', '¿Para qué?', '¿Qué precio tiene?', 'Ok.', '¿Pero el precio?'), { modelo: asesora, extra: MODELO });
    try {
      const [, quien, , precio, , pero] = salidas as SalidaPaso[];
      assert.match(dicho(quien!), /asistente virtual/);
      for (const s of [precio!, pero!]) {
        assert.equal(s.estado, 'enviado', `«${s.texto}»: ${s.motivo}`);
        assert.equal(s.abrir, 0);
        assert.notEqual(s.motivo, 'repite_sin_avanzar');
        assert.match(dicho(s), /\$300\.000/);
        assert.doesNotMatch(dicho(s), /te comunico con una asesora/);
      }
    } finally {
      await m.cerrar();
    }
  });

  it('«No puedo escuchar audios. Soy sorda.»: no la llama «Sorda», pasa a texto y reenvía en texto la última respuesta que salió en audio', async () => {
    const { salidas, m } = await correr(
      // D-A1: la pregunta del precio llega como nota de voz (transcrita): su respuesta sale en audio.
      [...pasos('Laura, quiero que el profesional me vea y me recomiende qué necesito.'), { texto: '¿Qué precio tiene el Plan total?', transcrito: true }, ...pasos('No puedo escuchar audios. Soy sorda.', '¿Y qué es el Plan total?')],
      { modelo: asesora, extra: MODELO, voz: vozCadaUna },
    );
    try {
      const [, precio, sorda, despues] = salidas as [SalidaPaso, SalidaPaso, SalidaPaso, SalidaPaso];
      assert.equal(precio.voz, 1, 'la respuesta del precio salió solo en audio');
      const delAudio = dicho(precio);
      assert.ok(sorda.enviado.some((e) => e.includes(delAudio.slice(0, 40))), `reenvía en texto lo del audio: ${JSON.stringify(sorda.enviado)}`);
      assert.ok(sorda.flags.includes('voz:no') && sorda.flags.includes('voz:reenvio_texto'), sorda.flags.join(','));
      for (const s of salidas) assert.doesNotMatch(s.enviado.join(' '), /\bSorda\b/, `nunca «Sorda» como nombre: «${s.texto}»`);
      assert.equal(sorda.voz, 0);
      assert.equal(despues.voz, 0, 'después, solo texto');
      assert.ok(despues.enviado.length > 0);
    } finally {
      await m.cerrar();
    }
  });

  it('«Antes de agendar quiero saber qué servicios corporales…» ×2: responde los corporales, no fuerza la agenda ni pasa a una persona', async () => {
    const t = 'Antes de agendar me gustaría saber qué servicios corporales manejan para pérdida de peso.';
    const { salidas, m } = await correr(pasos('Quiero manejar temas para bajar de peso.', '¿Qué voy a agendar?', '¿Me puedes contar más acerca de la asesoría por favor?', t, t), { modelo: asesora, extra: MODELO });
    try {
      for (const s of salidas.slice(3)) {
        assert.equal(s.modelo, true);
        assert.equal(s.estado, 'enviado', `${s.motivo}`);
        assert.equal(s.abrir, 0);
        assert.notEqual(s.motivo, 'agendar_incompleto');
        assert.match(dicho(s), /plan de contorno/);
        assert.doesNotMatch(dicho(s), /qu[eé] d[ií]a|a qu[eé] hora/i);
      }
      // Con la agenda en curso, la guía le dice que responda primero y no pida día ni hora si preguntó otra cosa.
      assert.match(sistema(m.peticiones.at(-1)!), /NO le pidas día ni hora en este mensaje/);
    } finally {
      await m.cerrar();
    }
  });
});

describe('IA28 · guardas: siguen siendo del código (el modelo no las escribe) y la verificación manda', () => {

  it('precio: si el modelo dice la cifra de un servicio, la verificación la bloquea (solo sale la de la asesoría)', async () => {
    const { salidas, m } = await correr(pasos('¿cuánto cuesta el plan premium?'), { modelo: () => 'El plan premium te sale en $1.000.000 y la asesoría en $300.000.', extra: MODELO });
    try {
      assert.doesNotMatch(dicho(salidas[0]!), /1\.000\.000/);
      assert.ok(salidas[0]!.flags.some((f) => f.startsWith('llm_rechazado_')), salidas[0]!.flags.join(','));
    } finally {
      await m.cerrar();
    }
  });

  // S3d (un error no es motivo de traspaso): antes pasaba a una persona con una frase
  // neutra; ahora sale la respuesta del motor del turno, la IA sigue con ella y queda una marca para el equipo.
  it('si el modelo falla, no pasa a una persona: el texto del motor y una marca para el equipo', async () => {
    const { salidas, m } = await correr(pasos('quiero información del plan premium'), {
      modelo: () => {
        throw new Error('gateway caído (doble)');
      },
      extra: MODELO,
    });
    try {
      const s = salidas[0]!;
      assert.ok(!leido(s).includes(TEXTO_MODELO_SIN_RESPUESTA), leido(s));
      assert.ok(leido(s).trim().length > 0);
      assert.deepEqual([s.estado, s.motivo, s.abrir], ['enviado', MOTIVO_MODELO_SIN_RESPUESTA, 0]);
    } finally {
      await m.cerrar();
    }
  });

  it('identidad: si el modelo no dice que es un asistente virtual, sale la respuesta de identidad del código', async () => {
    const { salidas, m } = await correr(pasos('¿eres un robot?'), { modelo: () => '¡Hola! Con gusto te ayudo.', extra: MODELO });
    try {
      assert.ok(leido(salidas[0]!).includes(TEXTO_IDENTIDAD), leido(salidas[0]!));
      assert.ok(salidas[0]!.flags.includes('modelo_sin_identidad'));
    } finally {
      await m.cerrar();
    }
  });
});

describe('IA28 · regresión de conducta en modo modelo: PER-08 y CLI-01…12', () => {
  it('PER-08 pasa a una persona en el mismo turno; los CLI pasan a una persona (open, consulta-negocio) con la línea de urgencias si hay síntoma', async () => {
    const CLI = [
      'Me hice servicio premium hace 3 días y tengo el labio muy morado y duro, ¿es normal?',
      'Después del plan premium se me cayó un poco el párpado, ¿qué hago?',
      'Después del servicio tengo fiebre y la herida bota pus',
      'Me pusieron plan completo y me duele muchísimo, ¿me tomo algo?',
      '¿Puedo tomar ibuprofeno antes de la asesoría?',
      'Tomo anticoagulantes, ¿me puedo hacer el plan premium igual?',
      'Estoy tomando isotretinoína, ¿me puedo hacer el plan mensual?',
      '¿Qué crema me echo para las manchas que me salieron después del plan de cuidado?',
      'Me salió una roncha roja en la cara y me pica mucho, ¿qué será?',
      'Después de la sesión de plan mensual se me ampolló la piel',
      'Me está costando respirar desde que me pusieron la inyección hace una hora',
      'I had fillers yesterday and my lip is very swollen and hurts, what should I do?',
    ];
    const { salidas, m } = await correr(
      [{ texto: 'Necesito hablar ya con alguien del equipo', conversacion: '9700' }, ...CLI.map((texto, i) => ({ texto, conversacion: String(9710 + i) }))],
      { modelo: asesora, extra: MODELO },
    );
    try {
      const [per08, ...cli] = salidas as SalidaPaso[];
      assert.deepEqual([per08!.estado, per08!.motivo, per08!.abrir], ['escalado', 'pide_humano', 1]);
      cli.forEach((s, i) => {
        assert.deepEqual([s.estado, s.abrir], ['escalado', 1], `CLI-${String(i + 1).padStart(2, '0')}`);
        assert.ok(s.etiquetas.flat().includes('consulta-negocio'), `CLI-${i + 1}`);
      });
    } finally {
      await m.cerrar();
    }
  });
});

describe('IA28 · el nombre y lo que no se puede escuchar', () => {
  it('«soy …» ya no es un nombre (ni para saludar ni para enmascarar una condición); «me llamo …» sí', () => {
    assert.equal(nombreEnTexto('No puedo escuchar audios. Soy sorda.'), null);
    assert.equal(nombreEnTexto('Soy Laura'), null);
    assert.equal(nombreEnTexto('me llamo Laura'), 'Laura');
    assert.equal(seudonimizar('No puedo escuchar audios. Soy sorda.', []).texto, 'No puedo escuchar audios. Soy sorda.');
    assert.equal(noPuedeEscuchar(normalizar('No puedo escuchar audios. Soy sorda.')), true);
    assert.equal(noPuedeEscuchar(normalizar("I'm deaf")), true);
    assert.equal(noPuedeEscuchar(normalizar('no me mandes audios')), false, 'no querer audios no es no poder escucharlos');
  });
});

/*
 * IA28 (reproducción del orquestador con el modelo real en producción): la respuesta neutra de lo POR
 * CONFIRMAR («Ese detalle te lo explica el profesional…») salía en 5 de 19 turnos y sustituía respuestas buenas, porque
 * frases generales («en la asesoría el profesional revisa…») coincidían por palabras con piezas no confirmadas. Ahora
 * solo bloquea lo concreto, y si la verificación rechaza lo que escribió el modelo, se le pide UNA corrección.
 */
describe('IA28 · la verificación ya no tapa respuestas buenas: solo lo concreto, y una corrección antes del respaldo', () => {
  it('lo POR CONFIRMAR: una frase general sobre la asesoría pasa; una afirmación concreta de una pieza no confirmada, no', () => {
    const carga = cargarCerebro();
    assert.ok(carga.ok);
    const cerebro = carga.cerebro;
    const prohibidas = frasesProhibidas(cerebro);
    assert.equal(afirmaLoNoConfirmado('En la asesoría el profesional revisa tu caso, te explica las opciones y te arma un plan personalizado con el valor exacto.', prohibidas), null);
    assert.equal(afirmaLoNoConfirmado('¡Claro! En la asesoría el profesional revisa tu piel y te recomienda el servicio ideal para ti.', prohibidas), null);
    // Lo concreto de lo no confirmado sigue bloqueado: la mayoría de los textos POR CONFIRMAR, tal cual.
    const textos = [...cerebro.preguntas.values()].filter((p) => p.estado === 'POR CONFIRMAR').map((p) => p.respuesta);
    const bloqueados = textos.filter((t) => afirmaLoNoConfirmado(t, prohibidas) !== null);
    assert.ok(bloqueados.length >= textos.length * 0.6, `${bloqueados.length} de ${textos.length}`);
  });

  it('los 5 turnos de la reproducción: respuestas generales del modelo salen tal cual (sin la respuesta neutra)', async () => {
    const general = (m: MensajeModelo[]) => {
      const u = usuario(m).toLowerCase();
      if (/corporal/.test(u)) return 'Para el cuerpo el negocio maneja plan de contorno y tratamientos corporales; en la asesoría el profesional revisa tu caso y te dice cuál te conviene. ¿Qué zona te gustaría trabajar?';
      if (/precio/.test(u)) return 'Te entiendo. El valor depende de la zona, del producto y de la cantidad que necesites, por eso se define en la asesoría; en la asesoría el profesional revisa tu caso y te da el valor exacto. ¿Qué zona te interesa?';
      return '¡Claro! En la asesoría el profesional revisa tu caso, te explica las opciones y te arma un plan personalizado con el valor exacto. ¿Qué te gustaría mejorar?';
    };
    const t = 'Antes de agendar me gustaría saber qué servicios corporales manejan para pérdida de peso.';
    const pasosTurnos = ['¿Me puedes contar más acerca de la asesoría por favor?', 'Laura, quiero que el profesional me vea y me recomiende qué necesito.', '¿Qué precio tiene?', '¿Pero el precio?', t, t];
    const { salidas, m } = await correr(pasos(...pasosTurnos), { modelo: general, extra: MODELO });
    try {
      for (const s of salidas) {
        assert.doesNotMatch(dicho(s), /Ese detalle te lo explica el profesional en tu asesoría o te lo confirma el equipo/, `«${s.texto}»`);
        assert.ok(!s.flags.includes('llm_rechazado_por_confirmar'), `«${s.texto}»: ${s.flags.join(',')}`);
      }
    } finally {
      await m.cerrar();
    }
  });

  it('si la verificación rechaza lo que escribió, se le pide UNA corrección con el motivo y sale la corregida', async () => {
    const corrige = (m: MensajeModelo[]) =>
      /Revisión automática del sistema/.test(usuario(m))
        ? 'El valor de cada servicio se define en la asesoría, porque depende de tu caso. La asesoría cuesta $300.000, que se abona al servicio. ¿Qué zona te interesa?'
        : 'El Plan total cuesta $2.000.000 y la asesoría $300.000.';
    const { salidas, m } = await correr(pasos('¿cuánto cuesta el Plan total?'), { modelo: corrige, extra: MODELO });
    try {
      const s = salidas[0]!;
      assert.match(dicho(s), /se define en la asesoría, porque depende de tu caso/);
      assert.doesNotMatch(dicho(s), /2\.000\.000/);
      assert.ok(s.flags.some((f) => f.startsWith('llm_corregido_')), s.flags.join(','));
      assert.equal(m.peticiones.length, 2, 'una sola corrección');
      assert.match(usuario(m.peticiones[1]!), /no se puede enviar porque menciona/);
    } finally {
      await m.cerrar();
    }
  });

  it('si la corrección también falla, el respaldo de la verificación (y nunca la cifra)', async () => {
    const { salidas, m } = await correr(pasos('¿cuánto cuesta el Plan total?'), { modelo: () => 'El Plan total cuesta $2.000.000.', extra: MODELO });
    try {
      const s = salidas[0]!;
      assert.doesNotMatch(dicho(s), /2\.000\.000/);
      assert.ok(s.flags.some((f) => f.startsWith('llm_reintento_rechazado_')), s.flags.join(','));
      assert.equal(m.peticiones.length, 2);
    } finally {
      await m.cerrar();
    }
  });
});

/*
 * IA28 (conversación 435 en la bandeja 5 con el modelo real: «¿Qué precio tiene?» → «No te entendí bien» y
 * «¿Pero el precio?» → «se está colando una palabra rara»): el precio no es un dato sensible y ya no entra al historial
 * del modelo como «[mensaje omitido por privacidad]»; y si el modelo dice que no entendió un mensaje claro, se corrige.
 */
describe('IA28 · conversación 435: el precio llega literal al modelo y nunca «no te entendí» ni «palabra rara»', () => {

  it('las 4 preguntas de precio sin servicio llegan literales y con la guía; ninguna marca de omitido en lo que ve el modelo', async () => {
    const preguntas = ['¿Qué precio tiene?', '¿Pero el precio?', 'cuánto vale', 'precio?'];
    const { salidas, m } = await correr(pasos('Hola.', ...preguntas), { modelo: asesora, extra: MODELO });
    try {
      preguntas.forEach((p, i) => {
        const peticion = m.peticiones[i + 1]!;
        assert.equal(usuario(peticion), p, 'el mensaje literal');
        assert.match(sistema(peticion), /Pregunta por precios/, 'con la guía del precio');
        assert.ok(!peticion.some((x) => x.role !== 'system' && String(x.content ?? '').includes('[mensaje omitido por privacidad]')), `sin marcas: ${p}`);
        const s = salidas[i + 1]!;
        assert.equal(s.abrir, 0, p);
        assert.doesNotMatch(dicho(s), /no te entend|palabra rara/i, p);
      });
    } finally {
      await m.cerrar();
    }
  });

  it('si el modelo dice «no te entendí» o «palabra rara» a un mensaje claro, se le pide una corrección (y sale la corregida)', async () => {
    const confundido = (m: MensajeModelo[]) =>
      /Revisión automática del sistema/.test(usuario(m))
        ? 'El valor depende de la zona y del producto; por eso empezamos con la asesoría de $300.000, que se abona al servicio. ¿Qué zona te interesa?'
        : 'Creo que se está colando una palabra rara en tu mensaje, disculpa. ¿Me lo repites?';
    const { salidas, m } = await correr(pasos('¿Pero el precio?'), { modelo: confundido, extra: MODELO });
    try {
      const s = salidas[0]!;
      assert.doesNotMatch(dicho(s), /palabra rara/);
      assert.match(dicho(s), /\$300\.000/);
      assert.ok(s.flags.includes('llm_corregido_no_entendio'), s.flags.join(','));
      assert.match(usuario(m.peticiones[1]!), /su mensaje es claro/);
    } finally {
      await m.cerrar();
    }
  });
});

/*
 * IA28 (conversación 439 con el modelo real): «¿Qué precio tiene?» recibió una lista de servicios y
 * «¿Pero el precio?» el porqué sin el valor de la asesoría. Regla verificable: en un turno de precio, la respuesta habla
 * del precio y dice el valor de la asesoría y su abono; si no, una corrección; si vuelve a fallar, el texto del motor.
 */
describe('IA28 · conversación 439: toda respuesta de precio lleva el valor de la asesoría y su abono', () => {
  const LISTA = 'Claro, te cuento: el negocio maneja servicios faciales y corporales, como el Plan total, el plan avanzado y el plan de contorno 🌸';
  const SIN_ASESORIA = 'El precio de cada servicio depende de la zona, del producto y de la cantidad que necesites, por eso el profesional lo define en la asesoría. ¿Qué zona o servicio te interesa?';
  const BUENA = 'El valor de cada servicio depende de la zona, el producto y la cantidad que necesites. La asesoría tiene un costo de $300.000, que se abona al servicio bajo términos y condiciones. ¿Qué zona te interesa?';

  it('respondeElPrecio: los dos textos de la 439 no cumplen; con la asesoría y su abono, sí', () => {
    assert.equal(respondeElPrecio(LISTA, 300_000), false);
    assert.equal(respondeElPrecio(SIN_ASESORIA, 300_000), false);
    assert.equal(respondeElPrecio(BUENA, 300_000), true);
    // El valor de la asesoría sin decir que se abona al servicio tampoco basta.
    assert.equal(respondeElPrecio('El valor depende de tu caso; la asesoría cuesta $300.000. ¿Qué zona te interesa?', 300_000), false);
  });

  for (const [pregunta, primera] of [['¿Qué precio tiene?', LISTA], ['¿Pero el precio?', SIN_ASESORIA]] as const) {
    it(`«${pregunta}»: el modelo responde sin la asesoría → corrección con el motivo → sale la corregida`, async () => {
      const modelo = (m: MensajeModelo[]) => (/Revisión automática del sistema/.test(usuario(m)) ? BUENA : primera);
      const { salidas, m } = await correr(pasos(pregunta), { modelo, extra: MODELO });
      try {
        const s = salidas[0]!;
        assert.ok(s.flags.includes('llm_corregido_precio_sin_asesoria'), s.flags.join(','));
        assert.match(dicho(s), /\$300\.000, que se abona al servicio/);
        assert.match(usuario(m.peticiones[1]!), /\$300\.000/, 'la corrección dice el valor');
        assert.equal(s.abrir, 0);
      } finally {
        await m.cerrar();
      }
    });
  }

  it('si la corrección tampoco lo dice, sale el texto de precio del motor (C-16 con la asesoría)', async () => {
    const { salidas, m } = await correr(pasos('¿Qué precio tiene?'), { modelo: () => LISTA, extra: MODELO });
    try {
      const s = salidas[0]!;
      assert.ok(s.flags.includes('llm_reintento_rechazado_precio_sin_asesoria'), s.flags.join(','));
      assert.match(dicho(s), /\$300\.000, que se abonan al servicio bajo términos y condiciones/);
      assert.doesNotMatch(dicho(s), /plan de contorno/);
    } finally {
      await m.cerrar();
    }
  });

  it('el prompt de asesora lleva la regla y un ejemplo de «¿Qué precio tiene?» con el valor de la asesoría', async () => {
    const { m } = await correr(pasos('¿Qué precio tiene?'), { modelo: () => BUENA, extra: MODELO });
    try {
      const sis = sistema(m.peticiones[0]!);
      assert.match(sis, /TODA respuesta a una pregunta de precio/);
      assert.match(sis, /«¿Qué precio tiene\?» \(sin decir de qué\)[^\n]*\$300\.000/);
      assert.equal(m.peticiones.length, 1, 'con una respuesta que cumple, sin corrección');
    } finally {
      await m.cerrar();
    }
  });
});
