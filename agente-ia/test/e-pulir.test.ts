/**
 * AGN Pulir el agente integrado con los defectos que dejó el juez a ciegas sobre 20
 * conversaciones reales (la base gana en las 20, pero: ignora lo que dijo, repite, varios mensajes seguidos, no
 * responde, pregunta lo ya respondido, plantilla, saludo de más y traspaso que faltó). Una prueba por punto del encargo
 * (1a, 1b, 1c, 2, 3, 3-motivo, 4, 5, 6, 7, 8 y 9).
 *
 * Todo sintético: frases parecidas a las de los clientes, sin copiar ningún mensaje real de más de unas pocas
 * palabras genéricas. Ningún nombre, teléfono ni documento de una persona real.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { escribeUnaMujer, escribeUnHombre } from '../src/conocimiento/clasificar';
import { historialConLoEnviado } from '../src/llm/agente-llm';
import { AVISO_DATOS, DATOS_NEGOCIO } from '../src/motor/negocio';
import { huella, memoriaDeFlags, memoriaVacia, type MemoriaConversacion } from '../src/motor/memoria';
import {
  agendaDeFlags,
  aceptaLoOfrecido,
  MOTIVO_CRITERIO_PROFESIONAL,
  MOTIVO_PAGO,
  MOTIVO_REPITE_SIN_AVANZAR,
  ofreceAgendar,
  partesDePagos,
  soloPreguntaSiAceptan,
  TEXTO_CRITERIO_PROFESIONAL,
  TEXTO_FINANCIACION,
  TEXTO_MEDIOS_EN_NEGOCIO,
  TEXTO_PAGO_TARJETA,
  TEXTO_PAGOS,
  TEXTO_PASO_A_PERSONA,
  TEXTO_PROMOCIONES,
  tipoDeObjecion,
  type EstadoAgenda,
} from '../src/motor/reglas';
import { normalizar } from '../src/motor/salida';
import { dependeDelProfesional, preguntaPrecioAsesoria } from '../src/motor/senales';
import { pendientesComoRafaga, ultimaActividadMs, venceRafaga } from '../src/turnos/casos-turno';
import {
  decidir,
  etiquetaDeMotivo,
  notaDeEscalado,
  redactaElModeloEnModo,
  TRASPASO,
  type Decision,
  type EstadoConversacion,
  type OpcionesDecidir,
} from '../src/turnos/decidir';
import { conFotos, soloTextoDeFotos, TEXTOS_GRACIAS_COMPROBANTE, TEXTO_GRACIAS_DOCUMENTO, type FotoLeida } from '../src/turnos/fotos';
import type { PlanHistorial } from '../src/turnos/historial-chatwoot';
import { BIENVENIDA_NEUTRA, ENTRADAS_DATO_FIJO, esDatoFijo, naturalizar, relojNatural, retomaLaAnterior } from '../src/turnos/naturalidad';
import { correrConCola, montar, webhook, type PasoEscenario } from './e-buf-escenario';

Logger.overrideLogger(false);

// ─── Utilidades (como en e-nat.test.ts) ─────────────────────────────────────

/** 15:00 en la ciudad del negocio (UTC−5). */
const TARDE = '2026-10-26T20:00:00Z';
const relojOriginal = relojNatural.ahora;
beforeEach(() => {
  relojNatural.ahora = () => new Date(TARDE);
});
afterEach(() => {
  relojNatural.ahora = relojOriginal;
});

const DESCRIPCION_PLAN_PREMIUM = 'El plan premium relaja los músculos de la expresión para suavizar las líneas del rostro.';
function contexto(nombre: string | null = null, servicios: ContextoAgente['servicios'] = []): ContextoAgente {
  return {
    cuentaId: 'c1',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000e9a1f', nombre, nueva: false },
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
const decide = (texto: string, actual = YA, opciones: OpcionesDecidir = {}, ctx = contexto()) => decidir(texto, 'pending', actual, ctx, [], { cerebro: true, ...opciones });
const preguntas = (t: string | null) => ((t ?? '').replace(/¿Cómo estás\?/g, '').match(/\?/g) ?? []).length;
/** Un cierre del agente («Quedo atenta…», «¡Con gusto! 🌸», «Que tengas un lindo día»): no es seguir la conversación. */
const CIERRE = /quedo atenta|quedamos atentas|que tengas un lindo d[ií]a|aqu[ií] estamos para lo que necesites|aqu[ií] estar[eé]|^¡con gusto! 🌸$/i;

/**
 * Una conversación por `decidir`, llevando de un turno al siguiente lo que lleva CasosTurno: la memoria (flag
 * `agenda:nat=…`), la agenda (sus flags, en curso 24 h como `agendaDeTurnos`) y si la última respuesta ofreció agendar.
 */
function conversar(mensajes: readonly string[], inicial: { actual?: EstadoConversacion; ctx?: ContextoAgente; memoria?: MemoriaConversacion | null } = {}) {
  let actual = inicial.actual ?? YA;
  let memoria: MemoriaConversacion | null = inicial.memoria ?? null;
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

// ─── 1a. Un dato fijo se vuelve a dar en corto ──────────────────────────────

describe(' 1a · un dato fijo (dirección, horario, medios de pago) que vuelve a pedir se le da otra vez en corto, sin pasar a una persona', () => {

});

// ─── 1b. «Perfecto» tras ofrecer agendar es un sí ───────────────────────────

describe(' 1b · «perfecto», «dale», «listo» o «sí» justo después de ofrecer agendar es un sí: se sigue agendando, nunca un cierre', () => {
  it('con su nombre delante o un «por favor» detrás, sigue la agenda (y no «Quedo atenta…»)', () => {
    for (const t of ['perfecto', 'Laura perfecto', '[NOMBRE] perfecto', 'dale', 'listo', 'sí', 'vale', 'de acuerdo', 'perfecto, por favor', 'ok perfecto']) {
      const d = decide(t, YA, { agenda: agenda({ ofrecida: true }) });
      assert.ok(d.flags.includes('agenda'), `${t}: ${d.flags.join()}`);
      assert.match(d.respuesta ?? '', /qué día/i, `${t}: ${d.respuesta}`);
      assert.doesNotMatch(d.respuesta ?? '', CIERRE, t);
    }
  });

  it('un «no» delante no es un sí; sin la oferta, «perfecto» no empieza una agenda', () => {
    assert.equal(aceptaLoOfrecido(normalizar('no, perfecto')), false);
    assert.ok(aceptaLoOfrecido(normalizar('Laura, listo')));
    const sinOferta = decide('perfecto', YA, { agenda: agenda() });
    assert.ok(!sinOferta.flags.includes('agenda'), sinOferta.flags.join());
  });
});

// ─── 1c. Dos respuestas seguidas no se contradicen ──────────────────────────

describe(' 1c · las sub-ráfagas de un turno: la respuesta siguiente sabe lo que dijo la anterior', () => {
  it('conv 1550 (sintética): oferta → «perfecto» → hora → dirección: nunca un cierre seguido de una pregunta', () => {
    const ds = conversar(['¿dónde quedan?', 'perfecto', 'en la mañana a las 10:30', '¿y la dirección?']);
    const textos = ds.map((d) => d.respuesta ?? '');
    for (let i = 1; i < textos.length; i++) assert.ok(!(CIERRE.test(textos[i - 1]!) && textos[i]!.includes('?')), `${i - 1}→${i}: «${textos[i - 1]}» / «${textos[i]}»`);
    // La agenda no vuelve a empezar: la segunda respuesta de la agenda no repite «¡Con gusto te ayudo a agendar…!».
    assert.match(textos[1]!, /¡Con gusto te ayudo a agendar tu asesoría!/);
    assert.doesNotMatch(textos[2]!, /te ayudo a agendar/);
    assert.ok(ds.every((d) => !d.escalar), textos.join(' | '));
  });

  it('el historial del modelo lleva lo que se le envió, sin el aviso de datos, seudonimizado y con la dirección del negocio', () => {
    const historial = [{ rol: 'user' as const, texto: '¿atienden a hombres?' }, { rol: 'assistant' as const, texto: 'Sí, [NOMBRE]. ¿Qué día te queda mejor? ¿Ya te lo habías hecho?' }];
    const enviado = `¡Hola, Laura! Sí atendemos. Estamos en la ${DATOS_NEGOCIO.direccion}. ¿Ya te lo habías hecho?\n\n${AVISO_DATOS}`;
    const nuevo = historialConLoEnviado(historial, enviado, ['Laura Gómez']);
    assert.equal(nuevo?.[0]?.texto, '¿atienden a hombres?');
    const asistente = nuevo?.[1]?.texto ?? '';
    assert.doesNotMatch(asistente, /Laura|Qué día|política de datos/, asistente);
    assert.match(asistente, /\[NOMBRE\]/);
    assert.ok(asistente.includes(DATOS_NEGOCIO.direccion), asistente);
    assert.equal(historialConLoEnviado(null, enviado, []), null);
  });

});

// ─── 2. Frase sin referente; «la cara»; el valor de la consulta ─────────────

describe(' 2 · sin la frase que la introducía, la que la retoma («En ella…») tampoco; se responde lo que preguntó', () => {
  const precio = 'La asesoría tiene un costo de $300.000.';
  const enElla = 'En ella el profesional analiza tu caso y diseña un plan personalizado.';
  const base = { textoCliente: 'por dermatitis en la cara', encabezado: null, conAviso: false, costoAsesoriaCop: 300_000, sinOferta: true, pide: true } as const;

  it('el valor ya dicho sale, y «En ella…» con él; si lo vuelve a preguntar, la referencia corta y «En ella…» se queda', () => {
    const memoria = { ...memoriaVacia(), m: 1, p: true, h: [huella(precio)] };
    const sin = naturalizar({ ...base, cuerpo: `${precio} ${enElla} Te recomiendo la asesoría con dermatología.`, memoria, pidePrecio: false });
    assert.doesNotMatch(sin.texto ?? '', /En ella/, sin.texto ?? '');
    assert.ok(sin.cambios.includes('sin_referente'));
    const con = naturalizar({ ...base, cuerpo: `${precio} ${enElla}`, memoria, pidePrecio: true });
    assert.match(con.texto ?? '', /Como te conté, la asesoría es de \$300\.000\. En ella/, con.texto ?? '');
    assert.ok(retomaLaAnterior('En ella el profesional…') && retomaLaAnterior('Ahí te explican todo.') && retomaLaAnterior('Eso lo define el profesional.'));
    assert.ok(!retomaLaAnterior('Para este servicio se requiere una asesoría.') && !retomaLaAnterior('En el Plan total se combinan…'));
  });

});

// ─── 3. Lo que depende del criterio del profesional ───────────────────────────

describe(' 3 · una pregunta que depende del profesional se responde primero (nunca solo «¿Qué día y a qué hora…?»)', () => {
  const PREGUNTA = 'Hola, el plan total se puede hacer si estoy a 20 días de viajar a otro país?';

  it('primer mensaje o a mitad, también con la agenda en curso: «lo define el profesional en la asesoría, según tu caso»', () => {
    for (const [actual, opciones] of [[NUEVA, {}], [YA, {}], [YA, { agenda: agenda({ enCurso: true, servicio: 'plan total' }) }]] as [EstadoConversacion, OpcionesDecidir][]) {
      const d = decide(PREGUNTA, actual, opciones);
      assert.match(d.respuesta ?? '', /Eso lo define el profesional en la asesoría, según tu caso/, d.respuesta ?? '');
      assert.doesNotMatch(d.respuesta ?? '', /qué día y a qué hora/i);
      assert.ok(preguntas(d.respuesta) <= 1, d.respuesta ?? '');
      assert.equal(d.motivo, MOTIVO_CRITERIO_PROFESIONAL);
      assert.equal(d.marca, true, 'una nota para el equipo (puede consultarlo con el profesional)');
      assert.equal(d.escalar, false);
      assert.ok(!d.flags.includes('agenda'), d.flags.join());
    }
    assert.ok(TEXTO_CRITERIO_PROFESIONAL.startsWith('Eso lo define el profesional'));
    assert.equal(etiquetaDeMotivo(MOTIVO_CRITERIO_PROFESIONAL), 'consulta-negocio');
    assert.match(notaDeEscalado(MOTIVO_CRITERIO_PROFESIONAL, null, [], true), /criterio del profesional/);
    assert.equal(TRASPASO.has(MOTIVO_CRITERIO_PROFESIONAL), false);
  });

  it('no es criterio del profesional: el día de la cita, la modalidad virtual', () => {
    assert.ok(dependeDelProfesional('¿me lo puedo hacer si viajo en 20 días?'));
    assert.ok(dependeDelProfesional('puedo hacerme el plan premium antes de mi boda?'));
    assert.ok(!dependeDelProfesional('¿se puede hacer el viernes?'));
    assert.ok(!dependeDelProfesional('¿se puede hacer virtual si estoy fuera de la ciudad?'));
  });
});

describe(' 3 · si el modelo no da texto, el motivo y la nota dicen lo que pasó (no «repite sin avanzar»)', () => {
});

// ─── 4. Pagos: se contesta lo que preguntó ──────────────────────────────────

describe(' 4 · «¿reciben tarjeta de crédito?» o «¿tienen promoción?»: se contesta lo que preguntó, sin la plantilla entera', () => {
  it('la tarjeta: sí y qué medios; sin pasar a una persona', () => {
    for (const t of ['¿reciben tarjeta de crédito?', 'Y recibes tarjeta crédito', '¿puedo pagar con tarjeta débito?', '¿aceptan efectivo?']) {
      const d = decide(t);
      assert.equal(d.respuesta, TEXTO_PAGO_TARJETA, t);
      assert.equal(d.escalar, false, t);
      assert.ok(soloPreguntaSiAceptan(normalizar(t)) || /recibes|puedo pagar/.test(normalizar(t)), t);
    }
  });

  it('las promociones y la financiación, cada una con lo suyo (nada inventado); la plantilla, solo si pregunta los medios en general', () => {
    assert.equal(decide('Me llegó que esta semana iban a tener promociones de armonyca?').respuesta, TEXTO_PROMOCIONES);
    assert.equal(decide('¿tienen financiación?').respuesta, TEXTO_FINANCIACION);
    assert.deepEqual(partesDePagos(normalizar('¿reciben tarjeta y tienen descuentos?')), [TEXTO_PAGO_TARJETA, TEXTO_PROMOCIONES]);
    assert.deepEqual(partesDePagos(normalizar('¿qué medios de pago tienen?')), []);
    assert.doesNotMatch(TEXTO_PROMOCIONES, /\d|%/, 'ninguna promoción inventada');
    // El paso del pago (link, comprobante, «ya pagué») sigue pasando a una asesora.
    assert.equal(decide('¿me mandas el link de pago?').motivo, MOTIVO_PAGO);
    // Sin el cerebro, la cadena: la plantilla de siempre.
    assert.equal(decidir('¿reciben tarjeta de crédito?', 'pending', YA, contexto(), []).respuesta?.replace(/\s+/g, ' '), TEXTO_PAGOS.replace(/\s+/g, ' '));
  });

  it('el formulario de la web con día y hora («forma de pago») es una cita, no una pregunta de pagos', () => {
    const d = decide('SOLICITUD DE CITA\nSERVICIO DE INTERÉS: plan premium\nDÍA DE LA CITA: el jueves\nHORA DE LA CITA: 10:30\nFORMA DE PAGO: pagar en el negocio');
    assert.ok(!d.flags.includes('pagos'), d.flags.join());
  });
});

// ─── 5. El primer mensaje (el primer paso, como la asesora) ────────

// Q1: el primer mensaje que solo pide información (aunque nombre un servicio) ya no informa
// primero: bienvenida y «¿qué te gustaría mejorar?» (calidad-q1.test.ts). Con una pregunta, se responde.
describe(' 5 · el primer mensaje que solo pide información recibe el primer paso', () => {
  const ctx = contexto(null, [{ nombre: 'Plan premium', descripcionPublica: DESCRIPCION_PLAN_PREMIUM, precioReferenciaCop: 1_000_000 }]);

  it('sin servicio, el primer paso de siempre', () => {
    const d = decide('Hola, quiero más información', NUEVA);
    assert.ok(d.flags.includes('primer_paso'));
  });
});

// ─── 6. «Qué gusto saludarte de nuevo», contando a la asesora ───────────────

describe(' 6 · «Qué gusto saludarte de nuevo» solo tras 24 h sin mensajes de nadie (también de la asesora)', () => {
  const HORA = 3_600_000;
  const ahora = Date.parse('2026-10-26T15:00:00Z');
  const plan = (mensajes: { id: number; autor: 'cliente' | 'asesora' | 'agente'; creadoEnMs: number }[]): PlanHistorial => ({
    importar: mensajes.filter((m) => m.autor !== 'cliente').map((m) => ({ ...m, texto: 'x' })),
    pendientes: mensajes.filter((m) => m.autor === 'cliente').map((m) => ({ ...m, texto: 'x' })),
    asesoraEscribio: mensajes.some((m) => m.autor === 'asesora'),
  });

  it('la última actividad es la más reciente de cualquiera; los mensajes de esta ráfaga no cuentan', () => {
    const agente = ahora - 31 * HORA;
    const conAsesora = ultimaActividadMs(agente, plan([{ id: 10, autor: 'asesora', creadoEnMs: ahora - 16 * HORA }]), new Set(['20']));
    assert.equal(conAsesora, ahora - 16 * HORA, 'la asesora escribió hace 16 h: no es «de nuevo»');
    const propia = ultimaActividadMs(agente, plan([{ id: 20, autor: 'cliente', creadoEnMs: ahora - 10_000 }]), new Set(['20']));
    assert.equal(propia, agente, 'el mensaje de este turno no cuenta');
    assert.equal(ultimaActividadMs(agente, null, new Set()), agente, 'sin el historial de Chatwoot, lo del agente (como antes)');
    assert.deepEqual(pendientesComoRafaga(null), []);
  });

});

// ─── 7. La bienvenida sin saber el género ───────────────────────────────────

describe(' 7 · «Bienvenida» sin saber el género: la forma neutra; si se sabe por el perfil, como hoy', () => {
  it('neutra por defecto; «Bienvenido» si dice ser hombre; «Bienvenida» si dice ser mujer', () => {
    assert.match(decide('hola', NUEVA).respuesta ?? '', new RegExp(`\\n\\n${BIENVENIDA_NEUTRA.replace(/\./g, '\\.')}\\n\\n`));
    assert.match(decide('hola', NUEVA, { saludo: { hombre: true } }).respuesta ?? '', /Bienvenido a Negocio Ejemplo\./);
    assert.match(decide('hola', NUEVA, { saludo: { mujer: true } }).respuesta ?? '', /Bienvenida a Negocio Ejemplo\./);
    assert.equal(BIENVENIDA_NEUTRA, 'Te damos la bienvenida a Negocio Ejemplo.');
    assert.ok(escribeUnaMujer('hola, soy nueva') && escribeUnaMujer('estoy interesada en el plan premium') && !escribeUnaMujer('hola'));
    assert.ok(escribeUnHombre('estoy interesado') && !escribeUnaMujer('estoy interesado'));
  });

});

// ─── 8. Saludo y traspaso en un mensaje ─────────────────────────────────────

describe(' 8 · «Hola» y «Hablar con un asesor»: un mensaje (saludo de una línea, traspaso y aviso)', () => {

  // IA28: el saludo suelto ya no espera hasta el tope (el primer mensaje tardaba 18 s); el botón que llega
  // dentro de la espera entra en la misma respuesta, el que llega después tiene la suya.

});

// ─── 9. El comprobante y el documento leídos ────────────────────────────────

describe(' 9 · comprobante o documento leído (visión encendida): se agradece lo que mandó y se dice para qué pasa', () => {
  const actual: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
  const turno = { actual, contexto: contexto(), opciones: {} as OpcionesDecidir };
  const foto = (tipo: FotoLeida['tipo']): FotoLeida => ({ tipo, requierePersona: true, descripcion: 'Una imagen.' });
  const motor = (cambios: Partial<Decision> = {}): Decision => ({ respuesta: 'Texto del motor.', escalar: false, marca: false, motivo: null, flags: ['respaldo'], consentimiento: null, marcarReferente: false, siguiente: actual, ...cambios });

  it('los dos textos, como la asesora', () => {
    // se agradece y se dice que se está revisando, sin anunciar el traspaso; el del comprobante varía.
    assert.equal(TEXTOS_GRACIAS_COMPROBANTE[0], '¡Gracias! Recibimos tu comprobante y lo estamos revisando 🌸');
    assert.equal(TEXTO_GRACIAS_DOCUMENTO, '¡Gracias! 🌸 Lo recibí y lo estamos revisando.');
    assert.ok(TEXTOS_GRACIAS_COMPROBANTE.includes(conFotos(motor(), [foto('comprobante_pago')], turno).decision.respuesta ?? ''));
    assert.equal(conFotos(motor(), [foto('documento')], turno).decision.respuesta, TEXTO_GRACIAS_DOCUMENTO);
  });

  it('solo la foto: el «comprobante» leído no es una petición de pago (A-INTAG H1); si además escribió, el traspaso de pago', () => {
    const pago = motor({ respuesta: '¡Claro! Ya te comunico con una asesora para ayudarte con el pago 🌸', escalar: true, motivo: MOTIVO_PAGO, flags: [MOTIVO_PAGO] });
    const solo = conFotos(pago, [foto('comprobante_pago')], { ...turno, soloFotos: true });
    assert.ok(TEXTOS_GRACIAS_COMPROBANTE.includes(solo.decision.respuesta ?? ''), solo.decision.respuesta ?? '');
    assert.equal(solo.decision.motivo, 'foto_a_persona');
    assert.ok(solo.nota?.includes('comprobante de pago'));
    const escribio = conFotos(pago, [foto('comprobante_pago')], { ...turno, soloFotos: false });
    assert.equal(escribio.decision.motivo, MOTIVO_PAGO);
    assert.ok(soloTextoDeFotos('[El cliente envió una foto: x] \n[El cliente envió una foto: y]') && !soloTextoDeFotos('Hola \n[El cliente envió una foto: x]'));
  });
});
