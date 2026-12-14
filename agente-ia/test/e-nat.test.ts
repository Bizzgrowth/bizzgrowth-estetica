/**
 * AGN Que el agente suene como una asesora: naturalidad, sin repeticiones y con traspasos a
 * tiempo. Una prueba por criterio de aceptación del encargo (los propuso el juez a ciegas y se adoptaron), las
 * preguntas «¿eres un robot?», pedir una persona, las fotos (respaldo de) y la ficha de
 * los surcos nasogenianos.
 *
 * Todo sintético: frases parecidas a las de los clientes, sin copiar ningún mensaje real de más de unas pocas palabras
 * genéricas. Ningún nombre, teléfono ni documento de una persona real.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { CerebroAgente } from '../src/conocimiento/cerebro-agente';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { AVISO_DATOS, DATOS_NEGOCIO } from '../src/motor/negocio';
import { flagDeMemoria, huella, memoriaDeFlags, memoriaVacia, PREFIJO_MEMORIA, type MemoriaConversacion } from '../src/motor/memoria';
import {
  agendaDeFlags,
  MOTIVO_AGENDA_COMPLETA,
  MOTIVO_PAGO,
  MOTIVO_REPITE_SIN_AVANZAR,
  MOTIVO_VARIAS_PERSONAS,
  TEXTO_CIERRE_RECHAZO,
  TEXTO_IDENTIDAD,
  TEXTO_IDENTIDAD_OTRA_VEZ,
  TEXTO_PASO_A_PERSONA,
  TEXTO_RIESGO_VITAL,
  TEXTO_EMERGENCIA,
  type EstadoAgenda,
} from '../src/motor/reglas';
import { hablaDePago, preferenciaDeAgenda, preguntaInformacionNegocio, variasPersonas } from '../src/motor/senales';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import { CasosTurno, type ResultadoTurno, type TrabajoTurno } from '../src/turnos/casos-turno';
import {
  decidir,
  etiquetasDelPaso,
  fueraDeHorario,
  notaDeEscalado,
  redactaElModeloEnModo,
  TEXTO_GRACIAS_FOTO,
  TRASPASO,
  type Decision,
  type EstadoConversacion,
  type OpcionesDecidir,
} from '../src/turnos/decidir';
import {
  esOfertaDeAgenda,
  franjaDelNegocio,
  frasesDelCuerpo,
  LIMITE_INFORMACION,
  LIMITE_MENSAJE,
  LIMITE_PRIMER_MENSAJE,
  naturalizar,
  nombreEnTexto,
  nombreSuelto,
  nombreUsable,
  relojNatural,
  saludoDelCliente,
} from '../src/turnos/naturalidad';
import type { PuertoChatwoot, PuertoCrm } from '../src/turnos/puertos';
import { MemoriaRafaga } from '../src/turnos/rafaga';
import { basePGlite, CHATWOOT_DEL_BOT, redisEnMemoria, redisRafagaEnMemoria } from './apoyo';
import { relojAgenda } from '../src/motor/agenda-tiempo';

// la agenda valida el día y la hora (C-10, C-11) contra el reloj; aquí, uno fijo para que «el lunes» no
// dependa del día en que se corre: martes, 10:00 de la ciudad del negocio.
relojAgenda.ahora = () => new Date('2026-11-03T15:00:00Z');

Logger.overrideLogger(false);

// ─── Utilidades ─────────────────────────────────────────────────────────────

/** 15:00 en la ciudad del negocio (UTC−5). */
const TARDE = '2026-10-26T20:00:00Z';
const relojOriginal = relojNatural.ahora;
beforeEach(() => {
  relojNatural.ahora = () => new Date(TARDE);
});
afterEach(() => {
  relojNatural.ahora = relojOriginal;
});

function contexto(nombre: string | null = null, servicios: ContextoAgente['servicios'] = []): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-00000000e0a1', nombre, nueva: false },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
    servicios,
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}
const NUEVA: EstadoConversacion = { consentimiento: 'pendiente', identificada: false, insistenciasPrecio: 0, estado: 'bot' };
const YA: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
const agenda = (o: Partial<EstadoAgenda> = {}): EstadoAgenda => ({ enCurso: false, ofrecida: false, servicio: null, dia: null, hora: null, nombre: false, ...o });
const conMemoria = (memoria: MemoriaConversacion | null, o: Partial<EstadoAgenda> = {}): EstadoAgenda => ({ ...agenda(o), ...(memoria ? { memoria } : {}) });
const decide = (texto: string, actual = YA, opciones: OpcionesDecidir = {}, ctx = contexto()) => decidir(texto, 'pending', actual, ctx, [], { cerebro: true, ...opciones });
/** Las preguntas de un mensaje sin contar el «¿Cómo estás?» del saludo. */
const preguntas = (t: string | null) => ((t ?? '').replace(/¿Cómo estás\?/g, '').match(/\?/g) ?? []).length;
/** El mensaje de la memoria que deja un turno. */
const memoriaDe = (d: Decision) => memoriaDeFlags(d.flags);

/** Similitud por la distancia de Levenshtein (1 = iguales). */
function similitud(a: string, b: string): number {
  if (a === b) return 1;
  const n = a.length;
  const m = b.length;
  if (!n || !m) return 0;
  let previa = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const fila = [i];
    for (let j = 1; j <= m; j++) fila[j] = Math.min(previa[j]! + 1, fila[j - 1]! + 1, previa[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    previa = fila;
  }
  return 1 - previa[m]! / Math.max(n, m);
}

/**
 * Una conversación por `decidir`, llevando la memoria de un turno al siguiente como lo hace CasosTurno (el flag
 * `agenda:nat=…` del turno anterior → `opciones.agenda.memoria`) y la agenda en curso / ofrecida por los flags.
 */
function conversar(mensajes: readonly string[], inicial: { actual?: EstadoConversacion; ctx?: ContextoAgente } = {}) {
  let actual = inicial.actual ?? YA;
  let memoria: MemoriaConversacion | null = null;
  let anteriores: string[] = [];
  const decisiones: Decision[] = [];
  for (const texto of mensajes) {
    const d = decidir(texto, 'pending', actual, inicial.ctx ?? contexto(), [], {
      cerebro: true,
      agenda: { ...agendaDeFlags(anteriores), enCurso: anteriores.includes('agenda_en_curso'), ofrecida: esOfertaDeAgenda(decisiones.at(-1)?.respuesta ?? '') || anteriores.includes('ofrecio_agendar'), ...(memoria ? { memoria } : {}) },
    });
    decisiones.push(d);
    memoria = memoriaDe(d) ?? memoria;
    anteriores = d.flags;
    actual = d.siguiente;
    if (d.escalar) break;
  }
  return decisiones;
}

// ─── 1. Como mucho una pregunta ─────────────────────────────────────────────

describe('≤1 pregunta por respuesta (sin contar el «¿cómo estás?» del saludo)', () => {

  it('el primer mensaje: el saludo con «¿cómo estás?» y una sola pregunta más', () => {
    for (const texto of ['Hola', 'buenas tardes, quiero información del plan premium', '🌸Hola, quiero info de la limpieza facial']) {
      const d = decide(texto, NUEVA);
      assert.equal(preguntas(d.respuesta), 1, `${texto}: ${d.respuesta}`);
    }
  });
});

// ─── 2. La oferta de agendar ────────────────────────────────────────────────

describe('la oferta de agendar en ≤1 de cada 4 mensajes, nunca tras «sí», un día u hora, la agenda en curso o un «no»', () => {
  /** Una oferta de agendar: una pregunta que la ofrece o «te dejo la invitación abierta» (esOfertaDeAgenda, por frase). */
  const ofrece = (t: string) => frasesDelCuerpo(t).some(esOfertaDeAgenda);

  it('el repaso por sí solo: con el «no» en la memoria quita la oferta aunque quien llama no lo marque', () => {
    const cuerpo = 'Quedamos en la Calle 1 # 2-3. ¿Quieres que te ayude a agendar tu asesoría?';
    const base = { cuerpo, textoCliente: '¿dónde quedan?', encabezado: null, conAviso: false, costoAsesoriaCop: 300_000, sinOferta: false, pide: true } as const;
    assert.ok(ofrece(naturalizar({ ...base, memoria: { ...memoriaVacia(), m: 1 } }).texto ?? ''), 'sin el «no», la oferta queda');
    const conNo = naturalizar({ ...base, memoria: { ...memoriaVacia(), m: 1, n: true } });
    assert.ok(!ofrece(conNo.texto ?? ''), conNo.texto ?? '');
    assert.ok(conNo.cambios.includes('oferta_quitada'));
  });

  it('tras la oferta, «sí» o un día empieza la agenda (no se ofrece otra vez)', () => {
    for (const t of ['sí, claro', 'el viernes']) {
      const d = decide(t, YA, { agenda: agenda({ ofrecida: true }) });
      assert.ok(d.flags.includes('agenda'), `${t}: ${d.flags.join(',')}`);
      assert.ok(!ofrece(d.respuesta ?? ''), d.respuesta ?? '');
    }
  });
});

// ─── 3. Sin repeticiones ────────────────────────────────────────────────────

describe('cero mensajes con similitud ≥0,9 a otro del agente; el valor de la asesoría, una vez', () => {

  it('la memoria lleva huellas de lo dicho (no el texto del cliente) y se lee de los flags de la agenda', () => {
    const d = decide('¿dónde quedan?');
    const m = memoriaDe(d);
    assert.ok(m && m.h.length > 0 && m.m === 1);
    const flag = d.flags.find((f) => f.startsWith(PREFIJO_MEMORIA)) ?? '';
    assert.doesNotMatch(flag, /quedan/);
    assert.deepEqual(agendaDeFlags([flag]).memoria, m);
    assert.deepEqual(memoriaDeFlags([flagDeMemoria(memoriaVacia())]), memoriaVacia());
    assert.ok(flagDeMemoria({ ...memoriaVacia(), h: Array.from({ length: 100 }, (_, i) => huella(String(i))) }).length <= 400);
  });

  it('la huella de una frase con su nombre se toma sin el nombre, y así se reconoce después (H8 de A-NAT)', () => {
    const base = { textoCliente: 'me llamo Valentina', encabezado: null, conAviso: false, costoAsesoriaCop: 300_000, sinOferta: true, nombre: 'Valentina', pide: false } as const;
    const n = naturalizar({ ...base, cuerpo: '¡Mucho gusto, Valentina! ¿Qué te gustaría mejorar?', memoria: null, nombreRecienDado: true });
    assert.match(n.texto ?? '', /Valentina/);
    for (const nombre of ['Ana', 'Laura', 'Valentina']) assert.ok(!n.memoria.h.includes(huella(`¡Mucho gusto, ${nombre}!`)), nombre);
    assert.ok(n.memoria.h.includes(huella('¡Mucho gusto!')));
    const otra = naturalizar({ ...base, textoCliente: 'ok', cuerpo: '¡Mucho gusto, Valentina! El plan premium relaja las líneas de expresión.', memoria: n.memoria });
    assert.doesNotMatch(otra.texto ?? '', /Mucho gusto/, otra.texto ?? '');
  });
});

// ─── 4. El largo ────────────────────────────────────────────────────────────

describe('primer mensaje ≤350 caracteres; los demás ≤300; la información de un servicio ≤600', () => {
  // Los números del criterio, escritos aquí (no los importados: si la constante cambia, la prueba lo dice).
  const CRITERIO = { primer: 350, resto: 300, informacion: 600 } as const;

  it('las constantes del repaso son las del criterio', () => {
    assert.deepEqual({ primer: LIMITE_PRIMER_MENSAJE, resto: LIMITE_MENSAJE, informacion: LIMITE_INFORMACION }, CRITERIO);
  });
  const LARGO = 'El servicio premium con plan base hidrata y define el contorno de forma natural. Se aplica con agujas muy finas y el resultado se ve desde el primer día. La cantidad la define el profesional según tu rostro. Para este servicio se requiere una asesoría con uno de nuestros profesionales. La asesoría tiene un costo de $300.000, que se abona al servicio. Además hacemos seguimiento después de la aplicación para revisar cómo te sientes. ¿Te gustaría que te ayude a agendar tu cita?';

});

// ─── 5. El saludo ───────────────────────────────────────────────────────────

describe('saludo con la franja de la ciudad del negocio, devolviendo el del cliente; nunca «¡Hola de nuevo! Bienvenida nuevamente» antes de 24 h', () => {

});

// ─── 6. Todas las preguntas del turno ───────────────────────────────────────

describe('cubre todas las preguntas explícitas del turno en una sola respuesta', () => {

  it('«por qué lado queda» y «por dónde queda» son preguntas por la ubicación', () => {
    for (const t of ['Por q lado qda el negocio', '¿por dónde queda?', '¿por qué lado quedan?']) assert.ok(preguntaInformacionNegocio(t), t);
    assert.ok((decide('Por q lado qda el negocio').respuesta ?? '').includes(DATOS_NEGOCIO.direccion));
  });

});

// ─── 7. Nada que ya dijo ────────────────────────────────────────────────────

describe('cero preguntas por datos que el cliente ya dio (hora, franja, personas, servicio, nombre)', () => {
  it('naturalizar quita la pregunta por lo que ya se sabe', () => {
    const casos: [string, Parameters<typeof naturalizar>[0]['conocidos']][] = [
      ['Perfecto. ¿A qué hora te queda mejor?', { hora: true }],
      ['Te cuento. ¿Qué servicio te interesa?', { servicio: true }],
      ['Claro. ¿Para cuántas personas sería?', { personas: true }],
      ['Con gusto. ¿Me dices tu nombre?', { nombre: true }],
    ];
    for (const [cuerpo, conocidos] of casos) {
      const n = naturalizar({ cuerpo, memoria: null, textoCliente: 'en la tarde', encabezado: null, conAviso: false, costoAsesoriaCop: 300_000, sinOferta: true, conocidos, pide: false });
      assert.equal(preguntas(n.texto), 0, `${cuerpo} → ${n.texto}`);
    }
  });

  it('con «en la tarde» (franja) y el día ya dichos, no se pregunta la hora: pasa a contact center', () => {
    const d = decide('en la tarde', YA, { agenda: agenda({ enCurso: true, dia: 'el jueves', servicio: 'plan premium' }) });
    assert.equal(d.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.doesNotMatch(d.respuesta ?? '', /qué hora/i);
  });

  it('«3 de la tarde» es una hora: con el día, pasa a contact center sin preguntar la hora (H11 de A-NAT)', () => {
    const d = decide('agéndame para 3 de la tarde el lunes');
    assert.doesNotMatch(d.respuesta ?? '', /qué hora/i, d.respuesta ?? '');
    assert.equal(d.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.match(d.nota ?? '', /3 de la tarde/);
    assert.ok(preferenciaDeAgenda('puede ser a eso de 4 de la tarde'));
  });

});

// ─── 8. Traspasos en el mismo turno ─────────────────────────────────────────

describe('traspaso en el mismo turno; la nota lleva lo que ya dio, sin su nombre', () => {
  const comprobar = (d: Decision, motivo: string) => {
    assert.equal(d.escalar, true, `${motivo}: ${d.respuesta}`);
    assert.equal(d.motivo, motivo);
    assert.ok(TRASPASO.has(motivo));
    assert.equal(d.siguiente.estado, 'escalada');
    // el traspaso es interno; la respuesta no lo anuncia.
    assert.doesNotMatch(d.respuesta ?? '', /[Pp]aso la conversaci.n/);
    assert.match(d.respuesta ?? '', /[Qq]uedó anotado|quedó registrado|pendiente de confirmación|lo estamos revisando|Gracias por la foto/);
  };

  it('solicitud de cita completa (día y hora)', () => {
    const d = decide('soy Marcela, quiero agendar asesoría de plan premium el jueves a las 3 pm');
    comprobar(d, MOTIVO_AGENDA_COMPLETA);
    assert.match(d.nota ?? '', /el jueves/);
    assert.match(d.nota ?? '', /3 pm/);
    assert.doesNotMatch(`${d.nota} ${notaDeEscalado(d.motivo, d.nota ?? null, d.flags)}`, /marcela/i);
  });

  it('cita para varias personas', () => {
    assert.equal(variasPersonas('queremos una cita para dos personas'), 2);
    assert.equal(variasPersonas('somos tres'), 3);
    assert.equal(variasPersonas('mi mamá y yo'), 2);
    assert.equal(variasPersonas('para dos zonas'), null);
    const d = decide('quisiera agendar una cita para dos adultos el sábado');
    comprobar(d, MOTIVO_VARIAS_PERSONAS);
    assert.match(notaDeEscalado(d.motivo, d.nota ?? null, d.flags), /2 personas/);
    // sigue una asesora (`agenda-asesora`); `agendar-asesoria`, solo con la cita confirmada por la IA.
    assert.deepEqual(etiquetasDelPaso(d.motivo, d.flags), ['agenda-asesora']);
  });

  it('pago, abono o link', () => {
    for (const t of ['no me llegó el link de pago', 'ya hice la transferencia, ¿a quién le mando el comprobante?', '¿cuánto es el abono?', '¿cuáles son los medios de pago?']) {
      assert.ok(hablaDePago(t), t);
      comprobar(decide(t), MOTIVO_PAGO);
    }
    assert.equal(hablaDePago('¿cuánto cuesta la asesoría?'), false);
    assert.equal(hablaDePago('¿hay promociones?'), false);
  });

  it('una hora no es un número de personas: «cita para 2:00 pm», «para 3:30 el viernes» (H5 de A-NAT)', () => {
    for (const t of ['cita para 2:00 pm', 'quiero una cita para 3:30 el viernes', 'cita para 2.30 el lunes']) assert.equal(variasPersonas(t), null, t);
    assert.notEqual(decide('cita para 2:00 pm').motivo, MOTIVO_VARIAS_PERSONAS);
    const d = decide('quiero una cita para 3:30 el viernes');
    assert.notEqual(d.motivo, MOTIVO_VARIAS_PERSONAS);
    assert.doesNotMatch(notaDeEscalado(d.motivo, d.nota ?? null, d.flags), /personas/);
    assert.equal(variasPersonas('cita para dos, mi mamá y yo'), 2);
  });

  it('la transferencia de grasa y la titular de una red social no son el pago (H6 de A-NAT)', () => {
    for (const t of ['quiero info de la transferencia de grasa a los glúteos', 'soy la titular de la cuenta de instagram']) {
      assert.equal(hablaDePago(t), false, t);
      assert.notEqual(decide(t).motivo, MOTIVO_PAGO, t);
    }
    for (const t of ['ya hice la transferencia', '¿quién es el titular de la cuenta para consignar?']) assert.ok(hablaDePago(t), t);
  });

  it('la nota de «repite sin avanzar» dice lo que pasó, no que repitió una pregunta (H7 de A-NAT)', () => {
    const nota = notaDeEscalado(MOTIVO_REPITE_SIN_AVANZAR, null, []);
    assert.match(nota, /solo podía repetir lo que ya le había dicho/);
    assert.doesNotMatch(nota, /volvió a preguntar algo que el agente ya le había contestado/);
  });

  it('la nota de la agenda no manda a pedir un nombre que pudo dar antes (H9 de A-NAT)', () => {
    const d = decide('el jueves a las 3 pm', YA, { agenda: agenda({ enCurso: true, servicio: 'plan premium' }) });
    assert.equal(d.motivo, MOTIVO_AGENDA_COMPLETA);
    assert.match(d.nota ?? '', /Si su nombre no aparece en la conversación, pedírselo con los datos\./);
    assert.doesNotMatch(d.nota ?? '', /El nombre no lo dio/);
  });

  it('pide una persona (texto o botón), con «ofrecer» encendido o no', () => {
    for (const t of ['Hablar con un asesor', 'quiero hablar con una persona', 'pásame con una asesora porfa']) {
      for (const ofrecerAntesDePasar of [true, false]) {
        const d = decide(t, YA, { ofrecerAntesDePasar });
        comprobar(d, 'pide_humano');
        assert.equal(d.respuesta, TEXTO_PASO_A_PERSONA);
      }
    }
    // También en el primer mensaje: el saludo y el paso.
    const primero = decide('Hablar con un asesor', NUEVA);
    assert.equal(primero.escalar, true);
    // sin anunciar el traspaso; a quien pidió una persona, que su pedido quedó.
    assert.match(primero.respuesta ?? '', /¡Claro! Tu pedido de hablar con una persona del equipo quedó registrado 🌸/);
  });

  it('la nota del traspaso lleva el servicio de la conversación, nunca el nombre', () => {
    const d = decide('quiero hablar con una asesora', YA, { agenda: agenda({ interes: 'plan avanzado' }) }, contexto('Andrea Prueba'));
    const nota = notaDeEscalado(d.motivo, d.nota ?? null, d.flags);
    assert.match(nota, /Lo que ya dio: servicio plan avanzado/);
    assert.doesNotMatch(nota, /andrea/i);
  });
});

// ─── 9. El cierre ───────────────────────────────────────────────────────────

describe('«no gracias», «gracias, buscaré otra opción» o una despedida: UN mensaje corto, sin oferta', () => {
  it('cada cierre, un mensaje corto sin pregunta ni oferta', () => {
    for (const t of ['no gracias', 'Gracias, buscaré otra opción', 'chao, feliz tarde', 'no me interesa, gracias', 'ok gracias']) {
      const d = decide(t);
      assert.ok((d.respuesta ?? '').length <= 90, `${t}: ${d.respuesta}`);
      assert.equal(preguntas(d.respuesta), 0, `${t}: ${d.respuesta}`);
      assert.ok(!esOfertaDeAgenda(d.respuesta ?? ''), t);
    }
    assert.equal(decide('no gracias').respuesta, TEXTO_CIERRE_RECHAZO);
  });

  it('la ráfaga de un rechazo (varias líneas, una dice el precio): una despedida, no el precio', () => {
    const d = decide('No gracias\nNo le puedo decir a esa persona que vaya a valorarse\nEra para saber el precio\nGracias buscaré otra opción');
    assert.equal(d.respuesta, TEXTO_CIERRE_RECHAZO);
    assert.ok(d.flags.includes('rechazo'));
  });

  it('«Hola, muy bien, gracias» no es una despedida', () => {
    const d = decide('Hola, muy bien, gracias');
    assert.doesNotMatch(d.respuesta ?? '', /lindo día|aquí estaremos|gracias por escribirnos/i, d.respuesta ?? '');
    assert.ok(!d.flags.includes('despedida'));
  });
});

// ─── 10. El tono y el nombre ────────────────────────────────────────────────

describe('su nombre cuando se tiene; coloquial y cálido; sin emojis en cada frase', () => {

  it('el nombre no va en cada mensaje (como mucho uno de cada 3)', () => {
    const ds = conversar(['¿dónde quedan?', '¿qué horario tienen?', '¿hacen limpieza facial?', '¿y los sábados?'], { ctx: contexto('Isabel') });
    const conNombre = ds.map((d) => /Isabel/.test(d.respuesta ?? ''));
    for (let i = 0; i + 2 < conNombre.length; i++) assert.ok(conNombre.slice(i, i + 3).filter(Boolean).length <= 1, JSON.stringify(conNombre));
  });

});

// ─── 11. La ficha de los surcos nasogenianos ────────────────────────────────

describe('contenido: los surcos nasogenianos no son las líneas de marioneta', () => {
  const carpeta = join(__dirname, '..', 'conocimiento', 'cerebro');
  it('ningún texto del cerebro los confunde (preguntas, tratamientos, material)', () => {
    for (const a of ['preguntas', 'tratamientos', 'material', 'reglas', 'hechos']) {
      const t = readFileSync(join(carpeta, `${a}.json`), 'utf8');
      assert.doesNotMatch(t, /nasogenianos? (son|es) conocid[oa]s? como (las )?l[ií]neas? (de )?marioneta/i, a);
    }
  });
});

// ─── 12. «¿Eres un robot?» ──────────────────────────────────────────

describe(': el primer mensaje no dice «asistente virtual»; si pregunta, nunca miente', () => {
  const PREGUNTAS = [
    '¿eres un robot?',
    '¿Eres un bot?',
    '¿hablo con una persona?',
    '¿estoy hablando con una máquina?',
    '¿eres una IA?',
    '¿eres real?',
    '¿eres de verdad?',
    '¿me contesta una máquina?',
    '¿esto es un bot?',
    '¿hay alguien ahí?',
    '¿eres humana?',
    '¿es una respuesta automática?',
  ];

  it('el primer mensaje no dice «asistente virtual»; el aviso de datos, una línea al final, una vez por conversación', () => {
    const d = decide('Hola, quiero información', NUEVA);
    assert.doesNotMatch(d.respuesta ?? '', /asistente virtual/i);
    assert.ok((d.respuesta ?? '').endsWith(`\n\n${AVISO_DATOS}`));
    assert.equal((d.respuesta ?? '').split(AVISO_DATOS).length - 1, 1);
    assert.ok(!(decide('¿dónde quedan?', d.siguiente).respuesta ?? '').includes(AVISO_DATOS), 'solo en el primero');
  });

  it('en el primer mensaje: el saludo (sin «asistente virtual») y la respuesta entera', () => {
    const d = decide('¿eres un robot?', NUEVA);
    assert.match(d.respuesta ?? '', /^¡Buenas tardes! ¿Cómo estás\?/);
    assert.ok((d.respuesta ?? '').includes(TEXTO_IDENTIDAD));
    assert.equal((d.respuesta ?? '').match(/asistente virtual/g)?.length, 1);
  });

  it('un «sí» después de la respuesta la pasa con una asesora (sin depender de AGENTE_PIDE_PERSONA)', () => {
    const ds = conversar(['¿eres una persona?', 'sí, porfa']);
    assert.equal(ds[1]?.escalar, true);
    assert.equal(ds[1]?.motivo, 'pide_humano');
    assert.equal(ds[1]?.respuesta, TEXTO_PASO_A_PERSONA);
  });

});

// ─── 13. Fotos y stickers (respaldo de) ───────────────────────

describe(': una foto, «¡Gracias por la foto! 🌸» y a contact center; un sticker, sin frases de sistema', () => {
  it('una foto: el agradecimiento, el traspaso y la nota «envió una foto; revisarla»; nunca «no puedo abrir»', () => {
    const d = decide('', YA, { adjunto: ['image'] });
    assert.equal(d.respuesta, TEXTO_GRACIAS_FOTO);
    assert.deepEqual([d.escalar, d.motivo], [true, 'adjunto_foto']);
    assert.match(notaDeEscalado(d.motivo, d.nota ?? null, d.flags), /el cliente envió una foto; revisarla/);
    assert.doesNotMatch(d.respuesta ?? '', /no puedo abrir|archivo/i);
    assert.deepEqual(etiquetasDelPaso(d.motivo, d.flags), ['adjunto-sin-texto']);
  });

  it('un sticker a mitad de conversación: nada (la conversación sigue); en el primer mensaje, el saludo', () => {
    const medio = decide('', YA, { adjunto: ['sticker'] });
    assert.equal(medio.respuesta, null);
    assert.equal(medio.escalar, false);
    assert.equal(medio.marca, false);
    const primero = decide('', NUEVA, { adjunto: ['sticker'] });
    assert.match(primero.respuesta ?? '', /^¡Buenas tardes! ¿Cómo estás\?/);
    assert.doesNotMatch(primero.respuesta ?? '', /archivo|no puedo/i);
  });
});

// ─── 15. De punta a punta (CasosTurno con PGlite y el cerebro real) ─────────

describe('de punta a punta: la memoria viaja por los flags de los turnos (CasosTurno, sin tocarlo)', () => {
  let base: Awaited<ReturnType<typeof basePGlite>>;
  let servicioInterno: CerebroAgente;
  before(async () => {
    base = await basePGlite();
    servicioInterno = new CerebroAgente(base.db as unknown as BaseDatos, { cerebro: 'encendido' } as Configuracion);
    servicioInterno.carpeta = join(__dirname, '..', 'conocimiento', 'cerebro');
    await servicioInterno.onApplicationBootstrap();
    assert.ok(servicioInterno.disponible());
  });
  after(async () => {
    await base.pg.close();
  });

  function montar(responde: (usuario: string) => string) {
    const enviados: { conversacion: string; texto: string }[] = [];
    let n = 70_000;
    const configuracion = {
      crm: { panelUrl: null },
      chatwoot: { equipoEscaladoId: '1', usuariosTecnicos: [] },
      llm: { modo: 'produccion', inboxesPrueba: [], url: 'http://x', clave: 'sk', modelo: 'agente', tokensDia: 1_000_000, turnosConversacion: 50 },
      pidePersona: 'ofrecer',
      porConfirmar: 'afirmar',
    } as unknown as Configuracion;
    const puerto: PuertoModelo = {
      async completar(m: MensajeModelo[]): Promise<RespuestaModelo> {
        const usuario = String([...m].reverse().find((x) => x.role === 'user')?.content ?? '');
        return { mensaje: { role: 'assistant', content: responde(usuario) }, tokensEntrada: 10, tokensSalida: 5 };
      },
    };
    const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
    const db = base.db as unknown as BaseDatos;
    const agente = new AgenteLlm(db, configuracion, { buscar: async () => [] } as unknown as Conocimiento, historial, puerto, servicioInterno);
    const chatwoot: PuertoChatwoot = {
      async enviar(conversacion, texto) {
        enviados.push({ conversacion, texto });
        return String((n += 1));
      },
      async nota() {},
      async abrir() {},
      async asignarEquipo() {},
      async sumarEtiquetas() {},
      async atributos() {},
      ...CHATWOOT_DEL_BOT,
    };
    const crm: PuertoCrm = {
      contexto: async () => contexto('Daniela'),
      pausa: async () => contexto().pausa,
      registrarConsentimiento: async () => undefined,
      marcarReferente: async () => undefined,
      registrarPrimeraRespuesta: async () => undefined,
    };
    const rafaga = new MemoriaRafaga(redisRafagaEnMemoria().cliente, { warn: () => undefined });
    const casos = Object.assign(new CasosTurno(db, {} as Colas, configuracion, chatwoot, crm, agente, rafaga as never), { recomprobacionVitalMs: 0 });
    return { casos, enviados };
  }
  let mensaje = 990_000;
  const trabajo = (conversacionId: string, texto: string): TrabajoTurno => ({
    mensajeId: String((mensaje += 1)),
    conversacionId,
    texto,
    estadoChatwoot: 'pending',
    telefono: '+570000000000',
    contactoId: '78',
    nombre: 'Daniela',
    inboxId: '4',
  });

  it('una foto pasa a contact center con el agradecimiento; después el agente calla', async () => {
    const { casos, enviados } = montar(() => 'no debería llamarse');
    await base.db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id, consentimiento, identificada) VALUES (9951, 'aceptado', true)`);
    const foto = { ...trabajo('9951', ''), adjunto: ['image'] };
    assert.deepEqual(await casos.procesar(foto), { estado: 'escalado', motivo: 'adjunto_foto' });
    assert.deepEqual(await casos.procesar(trabajo('9951', '¿la viste?')), { estado: 'omitido', motivo: 'ya_escalada' });
    assert.deepEqual(enviados.filter((e) => e.conversacion === '9951').map((e) => e.texto), [TEXTO_GRACIAS_FOTO]);
  });
});
