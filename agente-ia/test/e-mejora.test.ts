/**
 * Que el agente use toda la conversación y que la agenda no se coma las preguntas (A-HIST H1–H7,
 * con la conversación #348 de punta a punta), las reglas de tras la revisión del negocio (M-01…M-14, M-18 y M-19)
 * y «que siga la IA» (la vuelta al bot de `open` a `pending` con el cliente esperando).
 *
 * Todo sintético: frases parecidas a las de los clientes, sin copiar ningún mensaje real de más de unas pocas palabras
 * genéricas. Ningún nombre, teléfono ni documento de una persona real («Marcela» y «Ruiz» son nombres de ejemplo).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { cargarCerebro } from '../src/conocimiento/cerebro';
import { valorDeHecho } from '../src/conocimiento/redaccion-cerebro';
import {
  entradasDeCodigo,
  IMPORTADOS_MAX,
  instrucciones,
  MARCA_DATOS_AGENDA,
  MARCA_OMITIDO,
  preguntaSinDatos,
  textoImportado,
} from '../src/llm/agente-llm';
import type { MensajeModelo } from '../src/llm/cliente';
import { MemoriaHistorial, TURNOS, type EntradaHistorial } from '../src/llm/historial';
import { seudonimizar } from '../src/llm/seudonimizar';
import { verificarSalida } from '../src/llm/verificar-salida';
import { DATOS_NEGOCIO } from '../src/motor/negocio';
import { RESPUESTAS_INICIALES } from '../src/motor/guardas';
import { memoriaDeFlags, type MemoriaConversacion } from '../src/motor/memoria';
import {
  agendaDeFlags,
  datosDeAgenda,
  MOTIVO_AGENDA_COMPLETA,
  MOTIVO_INCIDENCIA_TRAS_SERVICIO,
  NOTA_PREGUNTA_EN_AGENDA,
  ofreceAgendar,
  pasoDeAgenda,
  preguntaFueraDeLaAgenda,
  TEXTO_AGENDA_COMPLETA,
  TEXTO_AGENDA_COMPLETA_CON_PREGUNTA,
  TEXTO_AGENDA_COMPLETA_DISPONIBILIDAD,
  TEXTO_TEMA_SENSIBLE,
  TEXTO_INCIDENCIA_TRAS_SERVICIO,
  TEXTO_CRITERIO_PROFESIONAL,
  TEXTO_PAGO,
  TEXTO_PREGUNTA_PARA_LA_ASESORA,
  TEXTO_TRASPASO_WEB,
  TEXTO_VALIDA_PREOCUPACION,
  textoPrecioServicio,
  textoValorAsesoria,
  type EstadoAgenda,
} from '../src/motor/reglas';
import { hablaDePago } from '../src/motor/senales';
import { FLAG_HISTORIAL_SIN_LEER, type TrabajoTurno } from '../src/turnos/casos-turno';
import { decidir, redactaElModeloEnModo, TRASPASO, type Decision, type EstadoConversacion, type OpcionesDecidir } from '../src/turnos/decidir';
import { clasificar } from '../src/turnos/evento';
import type { MensajeHistorial } from '../src/turnos/historial-chatwoot';
import { relojNatural } from '../src/turnos/naturalidad';
import { textoParaVoz } from '../src/voz/voz';
import { configuracionQueSigaLaIa } from '../src/nucleo/configuracion';
import { montar, type Montaje, type PasoEscenario } from './e-buf-escenario';
import { redisEnMemoria } from './apoyo';
import { relojAgenda } from '../src/motor/agenda-tiempo';

Logger.overrideLogger(false);

const TARDE = '2026-10-26T20:00:00Z';
const relojOriginal = relojNatural.ahora;
beforeEach(() => {
  relojNatural.ahora = () => new Date(TARDE);
});
afterEach(() => {
  relojNatural.ahora = relojOriginal;
});

function contexto(nombre: string | null = null): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000e3e10', nombre, nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}
const NUEVA: EstadoConversacion = { consentimiento: 'pendiente', identificada: false, insistenciasPrecio: 0, estado: 'bot' };
const YA: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
const agenda = (o: Partial<EstadoAgenda> = {}): EstadoAgenda => ({ enCurso: false, ofrecida: false, servicio: null, dia: null, hora: null, nombre: false, ...o });
const decide = (texto: string, actual = YA, opciones: OpcionesDecidir = {}, ctx = contexto()) => decidir(texto, 'pending', actual, ctx, [], { cerebro: true, ...opciones });

/** Una conversación por `decidir`, llevando lo que lleva CasosTurno (memoria, agenda en curso, oferta), como en e-pulir. */
function conversar(mensajes: readonly string[], inicial: { actual?: EstadoConversacion; ctx?: ContextoAgente } = {}): Decision[] {
  let actual = inicial.actual ?? YA;
  let memoria: MemoriaConversacion | null = null;
  const flagsDeAgenda: string[] = [];
  let enCurso = false;
  let ultima = '';
  const decisiones: Decision[] = [];
  for (const texto of mensajes) {
    const d = decidir(texto, 'pending', actual, inicial.ctx ?? contexto(), [], {
      cerebro: true,
      agenda: { ...agendaDeFlags(flagsDeAgenda), enCurso, ofrecida: ofreceAgendar(ultima), ...(memoria ? { memoria } : {}) },
    });
    decisiones.push(d);
    memoria = memoriaDeFlags(d.flags) ?? memoria;
    for (const f of d.flags) if (f.startsWith('agenda:') && !f.startsWith('agenda:nat=')) flagsDeAgenda.unshift(f);
    if (d.flags.includes('agenda_en_curso')) enCurso = true;
    if (d.flags.includes('agenda_completa') || d.flags.includes('agenda_cerrada')) enCurso = false;
    ultima = d.respuesta ?? '';
    actual = d.siguiente;
    if (d.escalar) break;
  }
  return decisiones;
}

/** Un mensaje del índice de Chatwoot para el doble de `leerMensajes`. */
function mensaje(id: number, tipo: 0 | 1, texto: string, o: Partial<MensajeHistorial> = {}): MensajeHistorial {
  return {
    id,
    tipo,
    privado: false,
    texto,
    creadoEnMs: Date.now() - 3_600_000 + id,
    remitenteTipo: tipo === 0 ? 'contact' : 'user',
    remitenteId: tipo === 0 ? '77' : '5',
    estado: 'sent',
    adjuntos: [],
    ...o,
  };
}

const conLectura = { chatwoot: { equipoEscaladoId: '7', usuariosTecnicos: [], tokenLectura: 'lectura-de-prueba' } };
const paso = (conversacion: string, texto: string, enS = 0): PasoEscenario => ({ conversacion, texto, enS });
/** Lo que el modelo recibió como texto (todas las entradas de usuario y asistente, en orden). */
const conversacionDelModelo = (m: MensajeModelo[]) => m.filter((x) => x.role === 'user' || (x.role === 'assistant' && !x.tool_calls)).map((x) => `${x.role}: ${String(x.content)}`);

// ─── A-HIST H5 · la agenda no se come las preguntas (#348) ────────────────────────────────────────────────────────

describe('A-HIST H5 · con la agenda en curso, las preguntas se responden y «después de las N» es la hora', () => {
  it('«después de las 3», «antes de las 5», «desde las 2» y «a partir de las 4» son la hora; «después de las 3 horas», no', () => {
    assert.equal(datosDeAgenda('el jueves después de las 3').hora, 'despues de las 3');
    assert.equal(datosDeAgenda('el jueves después de las 3').dia, 'el jueves');
    assert.equal(datosDeAgenda('mejor antes de las 5').hora, 'antes de las 5');
    assert.equal(datosDeAgenda('desde las 2 pm').hora, 'desde las 2 pm');
    assert.equal(datosDeAgenda('a partir de las 4').hora, 'a partir de las 4');
    assert.equal(datosDeAgenda('¿puedo comer después de las 3 horas?').hora, null);
  });

  it('«el jueves después de las 3» con la agenda en curso: día y hora tomados y pasa a la asesora (nunca «¿A qué hora…?»)', () => {
    const d = decide('el jueves después de las 3', YA, { agenda: agenda({ enCurso: true, ultimaPregunta: 'dia+hora', repeticiones: 1 }) });
    assert.equal(d.escalar, true);
    assert.equal(d.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.equal(d.respuesta, TEXTO_AGENDA_COMPLETA);
    assert.match(d.nota ?? '', /Día: el jueves\. Hora: despues de las 3\./);
  });

  for (const pregunta of [
    '¿en la misma cita me pueden ver también el cuello?',
    'en la misma cita me pueden ver también el cuello, es que me molesta mucho',
    'se puede revisar también la en esa misma cita',
    'quisiera saber si en la asesoría también me miran el cuello',
  ]) {
    it(`con la agenda en curso, «${pregunta}» no es de la agenda: lo puede redactar el modelo`, () => {
      assert.equal(preguntaFueraDeLaAgenda(pregunta.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()), true);
      const d = decide(pregunta, YA, { agenda: agenda({ enCurso: true, dia: 'el jueves', ultimaPregunta: 'hora', repeticiones: 1 }) });
      assert.ok(!d.flags.includes('agenda'), `no debe llevar el flag agenda: ${d.flags.join(',')}`);
      assert.doesNotMatch(d.respuesta ?? '', /a qu[eé] hora/i);
      assert.equal(redactaElModeloEnModo(d, contexto()), true, 'la pregunta la redacta el modelo, con la conversación');
    });
  }

  it('pedir agendar a otra persona o preguntar la disponibilidad sigue siendo de la agenda', () => {
    const otra = decide('¿me pueden agendar también a mi hermana?', YA, { agenda: agenda({ enCurso: true, ultimaPregunta: 'dia+hora', repeticiones: 1 }) });
    assert.ok(otra.flags.includes('agenda'));
    // Con el reloj de la agenda fijo (miércoles, 10:00 en la ciudad del negocio): con el real, un sábado «mañana» es domingo
    // y la respuesta es la de «los domingos no atendemos» (falló así el sábado).
    const real = relojAgenda.ahora;
    relojAgenda.ahora = () => new Date('2026-10-28T15:00:00Z');
    let disponible;
    try {
      disponible = decide('mañana, ¿cuál es la última agenda?', YA, { agenda: agenda({ enCurso: true, ultimaPregunta: 'dia+hora', repeticiones: 1 }) });
    } finally {
      relojAgenda.ahora = real;
    }
    assert.equal(disponible.respuesta, TEXTO_AGENDA_COMPLETA_DISPONIBILIDAD);
  });

  it('el turno que mezcla día y hora con otra pregunta: pasa a la asesora, se le dice que se la responden y va en la nota', () => {
    const d = decide('el jueves a las 3, ¿y en la misma cita me pueden ver el cuello?', YA, { agenda: agenda({ enCurso: true, ultimaPregunta: 'dia+hora', repeticiones: 1 }) });
    assert.equal(d.respuesta, TEXTO_AGENDA_COMPLETA_CON_PREGUNTA);
    assert.equal(d.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.ok((d.nota ?? '').includes(NOTA_PREGUNTA_EN_AGENDA));
    assert.doesNotMatch(d.nota ?? '', /misma cita/, 'la nota no copia su texto');
  });

  it('día y otra pregunta sin la hora: se toma el día, se le dice quién le responde y la pregunta no se pierde en la nota final', () => {
    const [, primero, segundo] = conversar(['quiero una cita', 'el jueves, y me pueden ver la también', 'a las 4']);
    assert.ok(primero!.respuesta?.includes(TEXTO_PREGUNTA_PARA_LA_ASESORA), primero!.respuesta ?? '');
    assert.match(primero!.respuesta ?? '', /hora/);
    assert.ok(primero!.flags.includes('agenda:pregunta'));
    assert.equal(segundo!.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.ok((segundo!.nota ?? '').includes(NOTA_PREGUNTA_EN_AGENDA), 'la nota final la recuerda');
  });


  it('la pregunta sin «?» tras pedir los datos puede ir al modelo; los datos con un nombre, no', () => {
    assert.equal(preguntaSinDatos('en la misma cita me pueden ver también el cuello', 'en la misma cita me pueden ver también el cuello'), true);
    assert.equal(preguntaSinDatos('a nombre de laura el jueves', 'a nombre de laura el jueves'), false);
  });
});


// ─── A-HIST H1–H4, H6, H7 ─────────────────────────────────────────────────────────────────────────────────────────

describe('A-HIST H1 · lo que respondió el código entra en el historial del modelo (con la misma puerta)', () => {


});

describe('A-HIST H2 · el modelo lee 25 turnos y lo importado de Chatwoot entero (hasta TOPE_HISTORIAL)', () => {
  it('TURNOS = 25 e IMPORTADOS_MAX = 50; tras un lote importado y 6 turnos, leer() devuelve el lote y los 6', async () => {
    assert.equal(TURNOS, 25);
    assert.equal(IMPORTADOS_MAX, 50);
    const h = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined });
    const lote: EntradaHistorial[] = Array.from({ length: 30 }, (_, i) => ({ rol: i % 2 ? 'assistant' : 'user', texto: `importado ${i}` }));
    await h.importar('12', 'cw:300', lote, 1_000, 300);
    for (let i = 1; i <= 6; i++) await h.anotar('12', String(400 + i), [{ rol: 'user', texto: `p${i}` }, { rol: 'assistant', texto: `r${i}` }], 1_000 + i, 400 + i);
    const leido = (await h.leer('12')).map((e) => e.texto);
    assert.equal(leido.length, 42);
    assert.equal(leido[0], 'importado 0');
    assert.equal(leido.at(-1), 'r6');
  });
});

describe('A-HIST H3 · lo que no pasa la puerta entra como marca, nunca con su contenido', () => {
  const nombres = ['Marcela'];
  it('la asesora «te agendé el jueves 30 de octubre a las 3 pm» entra con [FECHA]; la dirección del negocio, también', () => {
    const r = textoImportado({ autor: 'asesora', texto: 'Hola Marcela, te agendé el jueves 30 de octubre a las 3 pm' }, nombres);
    assert.equal(r.omitido, false);
    assert.match(r.texto, /\[FECHA\]/);
    assert.ok(!r.texto.includes('Marcela'));
    assert.equal(textoImportado({ autor: 'automatico', texto: 'Te esperamos en la Calle 100 # 19-61' }, nombres).omitido, false);
  });
  it('IA28 (conversación 435): «¿cuánto cuesta el plan premium?» del cliente entra tal cual (el precio sin cifras no es sensible)', () => {
    assert.deepEqual(textoImportado({ autor: 'cliente', texto: '¿cuánto cuesta el plan premium?' }, nombres), { texto: '¿cuánto cuesta el plan premium?', omitido: false });
  });
});

describe('A-HIST H4 · lo escrito sin respuesta (mientras atendía una persona) llega al modelo', () => {
  it('la petición al modelo trae los pendientes antes del mensaje del turno; uno de salud, como marca', async () => {
    const leidos = [
      mensaje(100, 0, 'hola'),
      mensaje(101, 1, '¿Te has hecho antes algún servicio?', { remitenteTipo: 'user', remitenteId: '5' }),
      mensaje(102, 0, 'no, nunca'),
      mensaje(103, 0, 'también me interesa el cuello'),
    ];
    const m = await montar('produccion', { extra: conLectura, leerMensajes: async () => leidos, modelo: () => 'Con gusto 🌸' });
    try {
      await m.casos.procesar(m.trabajo(paso('9283', '¿y qué es el plan premium?'), '104'));
      assert.equal(m.peticiones.length, 1);
      const vista = conversacionDelModelo(m.peticiones[0]!);
      const i = vista.findIndex((x) => x === 'user: no, nunca');
      assert.ok(i >= 0, vista.join(' | '));
      assert.ok(vista.includes('user: también me interesa el cuello'));
      assert.ok(vista.at(-1)!.includes('plan premium'));
      assert.ok(i < vista.length - 1, 'antes del mensaje del turno');
    } finally {
      await m.cerrar();
    }
  });

});

describe('A-HIST H6 · conversación nueva del mismo contacto: entra lo de la anterior (misma puerta, sin notas)', () => {
  it('la petición en la conversación nueva trae la anterior, sin la nota privada', async () => {
    const anterior = [
      mensaje(50, 0, 'quería saber del plan premium para la frente'),
      mensaje(51, 1, 'Con gusto, el plan premium suaviza las líneas de expresión.', { remitenteTipo: 'agent_bot', remitenteId: '1' }),
      mensaje(52, 1, 'nota interna: llamar mañana', { privado: true }),
    ];
    const m = await montar('produccion', { extra: conLectura, leerMensajes: async () => [], modelo: () => 'Claro 🌸' });
    try {
      const casos = m.casos as unknown as { chatwoot: Record<string, unknown> };
      casos.chatwoot['conversacionAnterior'] = async () => anterior;
      await m.casos.procesar(m.trabajo(paso('9282', '¿entonces cuál me recomiendas para lo que te dije?'), '900'));
      const vista = conversacionDelModelo(m.peticiones[0]!);
      assert.ok(vista.some((x) => /plan premium para la frente/.test(x)), vista.join(' | '));
      assert.ok(!vista.some((x) => /nota interna/.test(x)));
    } finally {
      await m.cerrar();
    }
  });
});

describe('A-HIST H7 · el turno decidido sin el historial de Chatwoot lo dice en la traza', () => {
  it('si la lectura falla, el turno lleva historial_sin_leer; sin token de lectura, no', async () => {
    const m = await montar('produccion', { extra: conLectura, leerMensajes: async () => Promise.reject(new Error('plazo')) });
    try {
      await m.casos.procesar(m.trabajo(paso('9283', '¿dónde quedan?'), '7301'));
      const fila = await m.db.query<{ flags: string[] }>(`SELECT flags FROM turnos WHERE chatwoot_mensaje_id = 7301`);
      assert.ok(fila.rows[0]!.flags.includes(FLAG_HISTORIAL_SIN_LEER));
    } finally {
      await m.cerrar();
    }
    const sin = await montar('produccion');
    try {
      await sin.casos.procesar(sin.trabajo(paso('9283', '¿dónde quedan?'), '7302'));
      const fila = await sin.db.query<{ flags: string[] }>(`SELECT flags FROM turnos WHERE chatwoot_mensaje_id = 7302`);
      assert.ok(!fila.rows[0]!.flags.includes(FLAG_HISTORIAL_SIN_LEER));
    } finally {
      await sin.cerrar();
    }
  });
});

// ─── · las reglas tras la revisión del negocio ──────────────────────────────────────────────────────────────

describe('reglas del agente tras la revisión del negocio', () => {
  it('M-01: el profesional en los textos fijos del motor', () => {
    for (const t of [textoValorAsesoria(300_000), textoPrecioServicio(300_000), TEXTO_TEMA_SENSIBLE, TEXTO_CRITERIO_PROFESIONAL]) {
      assert.match(t, /profesional/);
    }
  });
  it('M-02: el valor de la asesoría que se añade con la agenda en curso dice el profesional', () => {
    const d = decide('¿cuánto vale la asesoría? quiero el jueves', YA, { agenda: agenda({ enCurso: true }) });
    assert.match(d.respuesta ?? '', /profesional/);
  });
  it('M-03: los textos fijos de la verificación dicen el profesional', () => {
    const r = verificarSalida('El plan premium cuesta $900.000.', [900_000], 300_000);
    assert.equal(r.ok, false);
    assert.match(r.texto, /profesional/);
  });
  it('M-04: la guarda de suplantación de rol dice el profesional', () => {
    assert.match(RESPUESTAS_INICIALES.suplantacion_rol.texto, /los revisa el profesional en tu asesoría/);
  });
  it('M-05, M-06 y M-08: el prompt dice el profesional, prohíbe prometer al profesional, las palabras prohibidas y validar primero', () => {
    const i = instrucciones(contexto(), [], false, 'CEREBRO');
    assert.match(i, /No prometas que la asesoría sea con un profesional en concreto ni nombres a otros profesionales\./);
    assert.match(i, /Nunca uses «milagroso», «el mejor del mundo», promesas absolutas ni diminutivos infantiles\./);
    assert.match(i, /valídalo primero en una frase corta/);
  });
  it('M-07: «milagroso» y «el mejor del mundo» se rechazan; el nombre «Milagros», no', () => {
    assert.equal(verificarSalida('Es un servicio milagroso.', [], 300_000).ok, false);
    assert.equal(verificarSalida('Tenemos el mejor del mundo.', [], 300_000).ok, false);
    assert.equal(verificarSalida('Con gusto, Milagros. La asesoría se agenda por este chat.', [], 300_000).ok, true);
  });
  it('M-09: la hora repetida pregunta «mañana o tarde» y «tarde» suelta es la franja', () => {
    const repetida = pasoDeAgenda(agenda({ enCurso: true, dia: 'el jueves', ultimaPregunta: 'hora', repeticiones: 1 }), 'ok');
    assert.match(repetida.texto ?? '', /¿Te queda mejor en la mañana o en la tarde\?/);
    const tarde = pasoDeAgenda(agenda({ enCurso: true, dia: 'el jueves', ultimaPregunta: 'hora', repeticiones: 1 }), 'tarde');
    assert.equal(tarde.motivoEscalado, MOTIVO_AGENDA_COMPLETA);
    assert.ok(tarde.flags.includes('agenda:hora=en la tarde'));
    assert.ok(tarde.flags.includes('agenda:dia=el jueves'), '«mañana» o «tarde» sueltas no cambian el día');
  });
  it('M-10: en la voz, precios y horas como los diría una persona', () => {
    const v = textoParaVoz('La asesoría cuesta $300.000. Te esperamos a las 9:00 a. m. o a las 2:30.', []);
    assert.match(v, /300 mil pesos/);
    assert.match(v, /9 de la mañana/);
    assert.match(v, /2 y media/);
  });
  it('M-11: «¿puedo pagar cuando llegue?» y «¿se pierde si cancelo?» pasan a la asesora, también con la agenda en curso', () => {
    assert.equal(hablaDePago('¿puedo pagar cuando llegue?'), true);
    assert.equal(hablaDePago('¿y la asesoría se pierde si cancelo?'), true);
    for (const texto of ['¿puedo pagar cuando llegue?', '¿y la asesoría se pierde si cancelo?']) {
      const d = decide(texto, YA, { agenda: agenda({ enCurso: true, dia: 'el jueves' }) });
      assert.equal(d.respuesta, TEXTO_PAGO);
      assert.equal(d.escalar, true);
    }
  });
  it('M-12: la solicitud de la web con su Ref pasa a la asesora sin pedir nada; con solo la Ref, flujo normal y el flag', () => {
    const web = decide('Hola, solicito mi ASESORÍA para el jueves a las 3 pm y pago en el negocio. Ref: G-ABC234', NUEVA);
    assert.equal(web.escalar, true);
    assert.equal(web.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.ok((web.respuesta ?? '').replace(/\s+/g, ' ').includes(TEXTO_TRASPASO_WEB), web.respuesta ?? '');
    assert.match(web.nota ?? '', /Ref G-ABC234/);
    assert.ok(web.flags.includes('ref:G-ABC234'));
    const solo = decide('Hola, vengo de la web. Ref: M-XYZ789', NUEVA);
    assert.equal(solo.escalar, false);
    assert.ok(solo.flags.includes('ref:M-XYZ789'));
  });
  it('M-14: se abona al servicio bajo términos y condiciones; nunca «completos»', () => {
    assert.match(textoValorAsesoria(300_000), /que se abonan al servicio bajo términos y condiciones\./);
    assert.doesNotMatch(textoValorAsesoria(300_000), /complet|totalidad/);
  });
  it('M-18: una queja pasa a una asesora en el mismo turno (por dentro: , sin anunciárselo)', () => {
    assert.ok(TRASPASO.has('queja'));
    const d = decide('pésimo servicio, llevo dos días esperando respuesta');
    assert.equal(d.escalar, true);
    assert.equal(d.motivo, 'queja');
    // el traspaso es interno: la respuesta no le dice que pasa la conversación a una asesora.
    assert.doesNotMatch(d.respuesta ?? '', /paso la conversaci.n|te paso con/);
  });
  it('M-19: un síntoma tras un servicio hecho pasa a una persona; sin síntoma o sin servicio, como hoy; la emergencia, igual', () => {
    assert.ok(TRASPASO.has(MOTIVO_INCIDENCIA_TRAS_SERVICIO));
    const tras = decide('me hice el plan premium el lunes y se me cayó un poco el párpado');
    assert.equal(tras.escalar, true);
    assert.equal(tras.motivo, MOTIVO_INCIDENCIA_TRAS_SERVICIO);
    assert.match(tras.respuesta ?? '', new RegExp(TEXTO_INCIDENCIA_TRAS_SERVICIO.split('\n')[0]!.slice(0, 40)));
    const cuidado = decide('después de mi plan premium, ¿puedo hacer ejercicio?');
    assert.notEqual(cuidado.motivo, MOTIVO_INCIDENCIA_TRAS_SERVICIO);
    const antecedente = decide('me operaron del corazón el año pasado');
    assert.notEqual(antecedente.motivo, MOTIVO_INCIDENCIA_TRAS_SERVICIO);
    const urgencia = decide('me hice el servicio y no puedo respirar');
    assert.equal(urgencia.motivo, 'urgencia_grave');
  });
});

// ─── «Que siga la IA» ─────────────────────────────────────────────────────────────────────────────────────────────

/** El evento de Chatwoot de «Marcar como pendiente» (v4.17.1, AgentBotListener#conversation_status_changed). */
function eventoPendiente(o: { anterior?: string; ultimo?: Record<string, unknown> | null; etiquetas?: string[] } = {}) {
  return {
    event: 'conversation_status_changed',
    id: 9283,
    status: 'pending',
    inbox_id: 3,
    labels: o.etiquetas ?? [],
    meta: { sender: { id: 77, name: 'Persona', phone_number: '+570000000000' }, assignee: { id: 5 }, assignee_type: 'User' },
    changed_attributes: [{ status: { previous_value: o.anterior ?? 'open', current_value: 'pending' } }],
    messages: o.ultimo === null ? [] : [o.ultimo ?? { id: 8001, message_type: 0, private: false, content: '¿y cuánto dura la asesoría?', created_at: Math.floor(Date.now() / 1000) - 600 }],
  };
}

describe('«Que siga la IA» · open → pending con el cliente esperando', () => {
  it('clasificar: open → pending con lo último del cliente trae el turno que retoma; si no, solo devuelve al bot', () => {
    const c = clasificar(eventoPendiente());
    assert.equal(c.tipo, 'devolver_al_bot');
    const t = (c as { retomar?: TrabajoTurno }).retomar;
    assert.ok(t);
    assert.equal(t!.retomaDe, 8001);
    assert.equal(t!.mensajeId, '-8001');
    assert.equal(t!.texto, '¿y cuánto dura la asesoría?');
    assert.equal(t!.estadoChatwoot, 'pending');
    assert.equal((clasificar(eventoPendiente({ ultimo: { id: 8002, message_type: 1, private: false, content: 'Hola, te escribe la asesora' } })) as { retomar?: unknown }).retomar, undefined);
    assert.equal((clasificar(eventoPendiente({ anterior: 'resolved' })) as { retomar?: unknown }).retomar, undefined);
    assert.equal((clasificar(eventoPendiente({ ultimo: { id: 8003, message_type: 0, private: true, content: 'nota' } })) as { retomar?: unknown }).retomar, undefined);
    assert.equal((clasificar(eventoPendiente({ etiquetas: ['ia-apagada'] })) as { retomar?: TrabajoTurno }).retomar?.iaApagada, true);
  });

  it('el interruptor AGENTE_QUE_SIGA_LA_IA: apagado por defecto; un valor raro hace fallar el arranque', () => {
    assert.equal(configuracionQueSigaLaIa({}), false);
    assert.equal(configuracionQueSigaLaIa({ AGENTE_QUE_SIGA_LA_IA: 'encendido' }), true);
    assert.throws(() => configuracionQueSigaLaIa({ AGENTE_QUE_SIGA_LA_IA: 'si' }));
  });

  const retomar = (m: Montaje, o: Partial<TrabajoTurno> = {}): TrabajoTurno => ({
    ...(clasificar(eventoPendiente()) as { retomar: TrabajoTurno }).retomar,
    ...o,
  });
  const enviados = (m: Montaje) => m.llamadas.filter((l) => l.metodo === 'enviar').map((l) => String(l.args[0]));

  it('el cliente esperaba: una respuesta en el acto, con la conversación (lo de la asesora incluido); repetida, nada más', async () => {
    const leidos = [mensaje(7990, 0, 'hola, quiero info del plan premium'), mensaje(7995, 1, 'Hola, con gusto. ¿Para qué zona?', { remitenteTipo: 'user', remitenteId: '5' })];
    const m = await montar('produccion', { extra: conLectura, leerMensajes: async () => leidos, modelo: () => 'La asesoría dura unos 30 minutos 🌸' });
    try {
      const r = await m.casos.procesar(retomar(m));
      assert.equal(r.estado, 'enviado');
      assert.equal(enviados(m).length, 1);
      const vista = conversacionDelModelo(m.peticiones[0]!);
      assert.ok(vista.some((x) => x.includes('[Escrito por una asesora del equipo]')), vista.join(' | '));
      assert.ok(vista.at(-1)!.includes('cuánto dura la asesoría'));
      const otra = await m.casos.procesar(retomar(m));
      assert.equal(otra.estado, 'repetido');
      assert.equal(enviados(m).length, 1, 'la misma vuelta al bot no se responde dos veces');
    } finally {
      await m.cerrar();
    }
  });

  it('con «ia-apagada», con el corte del CRM o con la ventana de 24 h cerrada: no envía nada ni pasa a nadie', async () => {
    for (const caso of ['ia-apagada', 'corte', 'ventana'] as const) {
      const m = await montar('produccion', caso === 'corte' ? { pausa: { global: true, cuenta: false, canal: false } } : {});
      try {
        const t = retomar(m, {
          ...(caso === 'ia-apagada' ? { iaApagada: true } : {}),
          ...(caso === 'ventana' ? { creadoEn: new Date(Date.now() - 25 * 3_600_000).toISOString() } : {}),
        });
        await m.casos.procesar(t);
        assert.deepEqual(enviados(m), [], caso);
        assert.ok(!m.llamadas.some((l) => l.metodo === 'abrir'), `${caso}: no reabre ni pasa a personas`);
        const fila = await m.db.query<{ flags: string[]; estado: string }>(`SELECT flags, estado FROM turnos WHERE chatwoot_mensaje_id = -8001`);
        assert.ok(fila.rows[0]!.flags.includes('que_siga_la_ia'), caso);
        if (caso === 'ventana') assert.ok(fila.rows[0]!.flags.includes('ventana_24h_cerrada'));
      } finally {
        await m.cerrar();
      }
    }
  });

  it('si ya llegó un mensaje nuevo del cliente (su turno lo responde), la vuelta al bot no responde otra vez', async () => {
    const m = await montar('produccion');
    try {
      await m.casos.procesar(m.trabajo(paso('9283', '¿dónde quedan?'), '8005'));
      const antes = enviados(m).length;
      const r = await m.casos.procesar(retomar(m));
      assert.equal(enviados(m).length, antes);
      assert.equal(r.estado, 'omitido');
    } finally {
      await m.cerrar();
    }
  });
});
