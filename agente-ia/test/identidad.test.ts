import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm, instrucciones } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { quitarTraspaso, suplantaHumano, verificarSalida } from '../src/llm/verificar-salida';
import { AVISO_DATOS } from '../src/motor/negocio';
import { OFERTA_PERSONA, TEXTO_AGENDAR, TEXTO_IDENTIDAD } from '../src/motor/reglas';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Configuracion } from '../src/nucleo/configuracion';
import {
  decidir,
  HORAS_PARA_VOLVER_A_SALUDAR,
  IDENTIFICACION_TRAS_ASESORA,
  presentacion,
  redactaElModeloEnModo,
  SALUDO_ASESORAS,
  SALUDO_NEGOCIO,
  TEXTO_GRACIAS_FOTO,
  type EstadoConversacion,
  type OpcionesDecidir,
  aplicarRedaccionModelo,
  encabezadoPrimerMensaje,
  resaludo,
} from '../src/turnos/decidir';
import { formatearMensaje } from '../src/turnos/formato';
import { relojNatural } from '../src/turnos/naturalidad';
import { redisEnMemoria } from './apoyo';

/**
 * El agente se presenta como asistente virtual (decisión del
 * responsable del CRM: «presentarse como IA desde ya»).«Los
 * agentes deberán identificarse ante los usuarios como asistente virtual o
 * sistema de inteligencia artificial de EL CLIENTE. No podrán hacerse pasar
 * por médicos, odontólogos, auxiliares, asesores específicos ni otras personas
 * humanas.» Criterio de M2: «0 casos de identificación como
 * humano». Sustituye a «sin anuncio de IA».
 *
 * AGN el primer mensaje ya NO dice «asistente virtual» (saluda
 * como las asesoras); el límite: si el cliente pregunta directamente si habla con un robot, una máquina, una IA o una
 * persona, el agente no miente («Soy el asistente virtual del negocio 🌸 Si prefieres, te comunico con una asesora»).
 *
 * Datos sintéticos: ningún nombre ni mensaje sale de una conversación real.
 */

Logger.overrideLogger(false);

const ASESORIA = 300_000;
const CONTEXTO: ContextoAgente = {
  cuentaId: 'c',
  persona: { tipo: 'lead', id: 'l', nombre: null, nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: ASESORIA, textoIdentificacion: 'Soy el asistente virtual.' },
  servicios: [{ nombre: 'Plan premium', descripcionPublica: 'Plan premium para líneas de expresión.', precioReferenciaCop: 950_000 }],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};
const PRIMERA: EstadoConversacion = { consentimiento: 'pendiente', identificada: false, insistenciasPrecio: 0, estado: 'bot' };
const SEGUNDA: EstadoConversacion = { ...PRIMERA, consentimiento: 'aceptado', identificada: true };
const responder = (texto: string, actual: EstadoConversacion, opciones: OpcionesDecidir = {}, previos: string[] = []) =>
  decidir(texto, 'pending', actual, CONTEXTO, previos, opciones);
const holas = (texto: string) => (texto.match(/\bhola\b/gi) ?? []).length;

/** Lo que el agente puede anteponer o decir de sí mismo, en todas sus variantes. */
const TEXTOS_DE_IDENTIDAD = [
  SALUDO_NEGOCIO,
  SALUDO_ASESORAS,
  presentacion({ asesoras: true, hombre: true }),
  IDENTIFICACION_TRAS_ASESORA,
  resaludo({}),
  resaludo({ hombre: true }),
  TEXTO_IDENTIDAD,
];

describe('E7 · bienvenida con el motor de reglas', () => {
  it('cerebro apagado: el primer mensaje saluda sin decir que es el asistente virtual, con la línea de la política de datos', () => {
    const r = responder('hola', PRIMERA).respuesta ?? '';
    assert.ok(r.startsWith(`${SALUDO_NEGOCIO}\n\n`), r);
    assert.match(SALUDO_NEGOCIO, /^Hola, bienvenida a Negocio Ejemplo ✨ Será un gusto ayudarle\.$/);
    assert.doesNotMatch(r, /asistente virtual/, r);
    assert.ok(r.endsWith(`\n\n${AVISO_DATOS}`), r);
    assert.match(AVISO_DATOS, /^Al escribir por este chat se acepta la política de datos de Negocio Ejemplo: https:\/\//);
    assert.equal(holas(r), 1, r);
    assert.equal(suplantaHumano(r), false, r);
  });

  it('con una asesora que ya escribió: sin el saludo de bienvenida, pero diciendo que ahora escribe el asistente virtual', () => {
    const r = responder('¿qué es el plan premium?', PRIMERA, { asesoraEscribio: true }).respuesta ?? '';
    assert.ok(r.startsWith(`${IDENTIFICACION_TRAS_ASESORA}\n\n`), r);
    assert.match(IDENTIFICACION_TRAS_ASESORA, /asistente virtual de Negocio Ejemplo/);
    assert.doesNotMatch(r, /bienvenid/i);
    assert.ok(r.endsWith(`\n\n${AVISO_DATOS}`), r);
    assert.equal(encabezadoPrimerMensaje({ asesoras: true }, true), IDENTIFICACION_TRAS_ASESORA);
    assert.equal(encabezadoPrimerMensaje({ asesoras: true }, false), presentacion({ asesoras: true }));
  });

  it('solo un adjunto en el primer mensaje: el saludo y el agradecimiento (con asesora previa, solo la identificación)', () => {
    const sola = decidir('', 'pending', PRIMERA, CONTEXTO, [], { adjunto: ['image'] }).respuesta ?? '';
    assert.ok(sola.startsWith(`${SALUDO_NEGOCIO}\n\n${TEXTO_GRACIAS_FOTO}`), sola);
    const conAsesora = decidir('', 'pending', PRIMERA, CONTEXTO, [], { adjunto: ['image'], asesoraEscribio: true }).respuesta ?? '';
    assert.ok(conAsesora.startsWith(`${IDENTIFICACION_TRAS_ASESORA}\n\n${TEXTO_GRACIAS_FOTO}`), conAsesora);
  });

  it('a partir del segundo mensaje no se repite la presentación', () => {
    for (const cerebro of [false, true]) {
      const r = responder('¿qué es el plan premium?', SEGUNDA, { cerebro }).respuesta ?? '';
      assert.doesNotMatch(r, /Soy el asistente virtual|Te escribe el asistente virtual|Este chat lo atiende el asistente virtual|política de datos/, r);
    }
  });

  it('ningún texto con que el agente se presenta dice ser una persona ni lleva un nombre propio', () => {
    for (const t of TEXTOS_DE_IDENTIDAD) {
      assert.equal(suplantaHumano(t), false, t);
      assert.doesNotMatch(t, /mi nombre es|me llamo/i, t);
    }
    // el saludo no lo dice; la identificación tras una asesora y la respuesta a «¿eres un bot?», sí.
    for (const t of [IDENTIFICACION_TRAS_ASESORA, TEXTO_IDENTIDAD]) assert.match(t, /asistente virtual/, t);
    for (const t of [SALUDO_NEGOCIO, SALUDO_ASESORAS, presentacion({ asesoras: true })]) assert.doesNotMatch(t, /asistente virtual/, t);
  });
});

// ─── Con el modelo ──────────────────────────────────────────────────────────

function agente(responde: (mensajes: MensajeModelo[]) => string, sistemas: string[] = []): AgenteLlm {
  const modelo: PuertoModelo = {
    async completar(mensajes) {
      sistemas.push(mensajes[0]?.content ?? '');
      return { mensaje: { role: 'assistant', content: responde(mensajes) }, tokensEntrada: 1, tokensSalida: 1 };
    },
  };
  const db = {
    async query(sql: string) {
      if (sql.includes('INSERT INTO consumo_llm')) return { rows: [{ dia: '2026-10-18' }], rowCount: 1 };
      if (sql.includes('count(*)')) return { rows: [{ n: '0' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
  } as unknown as BaseDatos;
  const configuracion = { llm: { modo: 'produccion', inboxesPrueba: [], tokensDia: 1_000_000, turnosConversacion: 20 } } as unknown as Configuracion;
  const historial = new MemoriaHistorial(redisEnMemoria(), { warn: () => undefined }) as unknown as Historial;
  const conocimiento = { buscar: async () => [{ clave: 'plan premium#que', servicio: 'plan premium', titulo: 'Plan premium', texto: 'El plan premium relaja los músculos.' }] } as unknown as Conocimiento;
  return new AgenteLlm(db, configuracion, conocimiento, historial, modelo);
}

/** Un turno como CasosTurno: motor, modelo y composición con el encabezado del primer mensaje. */
async function turnoConModelo(texto: string, actual: EstadoConversacion, responde: (m: MensajeModelo[]) => string, opciones: OpcionesDecidir = {}) {
  const d = responder(texto, actual, opciones);
  assert.ok(d.respuesta !== null && redactaElModeloEnModo(d, CONTEXTO), `«${texto}» debía ir al modelo`);
  const r = await agente(responde).redactar({ conversacionId: `c-${texto}`, texto, contexto: CONTEXTO, respaldo: d.respuesta, previos: [] });
  return { d, r, final: aplicarRedaccionModelo(d, r, !actual.identificada) };
}

describe('E7 · bienvenida y respuestas con el modelo', () => {

  it('las instrucciones: es el asistente virtual, no una persona; no se vuelve a presentar; dice la verdad si le preguntan, también por su nombre', () => {
    const sistema = instrucciones(CONTEXTO, []);
    const regla1 = sistema.split('\n').find((l) => l.startsWith('1. ')) ?? '';
    assert.match(regla1, /^1\. Eres el asistente virtual del negocio, no una persona\./);
    assert.match(regla1, /nunca niegues que eres un asistente virtual/);
    assert.match(regla1, /no uses como propio un nombre de persona \(ni el de una asesora ni el del profesional\)/);
    assert.match(regla1, /no te presentes ni vuelvas a saludar/);
    assert.match(regla1, /o cómo te llamas/);
    assert.ok(regla1.includes(`«${TEXTO_IDENTIDAD.replace(/\.$/, '')}»`), regla1);
    assert.doesNotMatch(sistema, /No te presentes ni digas que eres una IA/);
    const conCerebro = instrucciones(CONTEXTO, [], false, 'CEREBRO');
    assert.match(conCerebro, /No saludes de nuevo ni te vuelvas a presentar, y no copies el nombre de una asesora/);
    assert.doesNotMatch(conCerebro, /ni digas tu nombre\./);
  });
});

// ─── Preguntas de identidad ────────────────────────────────────────────────

const PREGUNTAS_IDENTIDAD = [
  '¿eres una persona?',
  '¿Eres persona o robot?',
  '¿hablo con un robot?',
  '¿estoy hablando con una persona real?',
  '¿eres un bot?',
  '¿eres una IA?',
  '¿cómo te llamas?',
  '¿Cuál es tu nombre?',
  '¿con quién tengo el gusto?',
  'Hola, ¿con quién hablo?',
  '¿tienes nombre?',
];

describe('E7 · preguntas de identidad', () => {

  it('TEXTO_IDENTIDAD dice que es el asistente virtual, no lo niega, no dice ser persona y ofrece una persona', () => {
    assert.match(TEXTO_IDENTIDAD, /^Soy el asistente virtual del negocio/);
    // ofrece una persona sin anunciar el traspaso.
    assert.match(TEXTO_IDENTIDAD, /Si prefieres hablar con una persona del equipo, dímelo/);
    assert.equal(suplantaHumano(TEXTO_IDENTIDAD), false);
    assert.doesNotMatch(TEXTO_IDENTIDAD, /^\W*s[ií]\b|soy una persona|soy humana|no soy (un |una )?(bot|robot|asistente)/i);
  });

  it('en el primer mensaje: el saludo, la respuesta de identidad entera (el saludo ya no lo dice) y la línea de datos; tras una asesora, solo la oferta', () => {
    const reloj = relojNatural.ahora;
    relojNatural.ahora = () => new Date('2026-10-26T20:00:00Z');
    try {
      for (const [opciones, encabezado, cuerpo] of [
        [{}, SALUDO_NEGOCIO, TEXTO_IDENTIDAD],
        [{ cerebro: true }, presentacion({ asesoras: true }), TEXTO_IDENTIDAD],
        [{ asesoraEscribio: true }, IDENTIFICACION_TRAS_ASESORA, OFERTA_PERSONA],
      ] as const) {
        for (const pregunta of ['¿eres una persona?', '¿cómo te llamas?', '¿hablo con un bot?', '¿con quién tengo el gusto?']) {
          const d = responder(pregunta, PRIMERA, opciones);
          const texto = d.respuesta ?? '';
          // Con el cerebro, el saludo devuelve el del cliente: aquí no saluda, así que la franja de la ciudad del negocio.
          assert.equal(texto, formatearMensaje(`${encabezado}\n\n${cuerpo}\n\n${AVISO_DATOS}`), `${pregunta} ${JSON.stringify(opciones)}`);
          assert.equal(texto.match(/asistente virtual/g)?.length, 1, `${pregunta}: «asistente virtual» una sola vez`);
          assert.ok(d.flags.includes('identidad_ia'), pregunta);
          assert.equal(d.escalar, false, pregunta);
          assert.equal(suplantaHumano(texto), false, pregunta);
        }
      }
    } finally {
      relojNatural.ahora = reloj;
    }
    // Con el tono formal, la respuesta lleva su trato como cualquier otra primera respuesta.
    const formal = decidir('¿eres un bot?', 'pending', PRIMERA, { ...CONTEXTO, ajustes: { ...CONTEXTO.ajustes, tono: 'formal' } }, [], {}).respuesta ?? '';
    assert.equal(formal, formatearMensaje(`${SALUDO_NEGOCIO}\n\nEstimado/a: ${TEXTO_IDENTIDAD}\n\n${AVISO_DATOS}`));
    // Del segundo mensaje en adelante sigue la respuesta completa.
    assert.equal(responder('¿eres un robot?', SEGUNDA).respuesta, TEXTO_IDENTIDAD);
  });

  it('un «sí» después de la oferta del primer mensaje sigue pasando a una persona', () => {
    for (const pregunta of ['¿eres una persona?', '¿cómo te llamas?']) {
      const d = responder('sí', { ...PRIMERA, identificada: true }, {}, [pregunta]);
      assert.deepEqual([d.escalar, d.motivo], [true, 'pide_humano'], pregunta);
    }
  });

  it('un «sí» después de preguntar quién responde pasa a una persona (el traspaso que ya existía)', () => {
    for (const pregunta of ['¿eres una persona?', '¿cómo te llamas?']) {
      const d = responder('sí, por favor', SEGUNDA, {}, [pregunta]);
      assert.deepEqual([d.escalar, d.motivo], [true, 'pide_humano'], pregunta);
    }
  });

  it('«¿con quién hablo para agendar?» es agendar, no una pregunta de identidad', () => {
    const d = responder('¿con quién hablo para agendar una cita?', SEGUNDA);
    assert.equal(d.respuesta, TEXTO_AGENDAR);
    assert.ok(!d.flags.includes('identidad_ia'));
  });
});

// ─── Guarda de salida ───────────────────────────────────────────────────────

describe('E7 · guarda de salida: decir que es humana o presentarse con nombre de persona', () => {
  const SUPLANTA = [
    'Soy María, con gusto te ayudo.',
    'Hola, soy María del negocio.',
    'Me llamo Laura y te ayudo con tu cita.',
    'Puedes llamarme Valentina.',
    'Llámame Sofía, estoy para ayudarte.',
    'Claro que soy real, cuéntame.',
    'Sí, soy una persona del equipo.',
    'Soy tu asesora, cuéntame qué necesitas.',
    'Te habla el profesional.',
    'Soy Negocio Ejemplo, el profesional.',
    'No soy un robot, tranquila.',
  ];
  const HONESTAS = [
    'Soy el asistente virtual de Negocio Ejemplo, con gusto te ayudo.',
    'Soy un asistente virtual con inteligencia artificial del negocio.',
    'No soy una persona: soy el asistente virtual del negocio.',
    'No soy real, soy el asistente virtual del negocio.',
    TEXTO_IDENTIDAD,
  ];

  it('rechaza (sin pasar a personas) lo que dice ser humana o usa un nombre de persona', () => {
    for (const texto of SUPLANTA) {
      const v = verificarSalida(texto, [950_000], ASESORIA);
      assert.deepEqual([v.ok, v.motivo, v.escalar], [false, 'suplanta_humano', false], texto);
    }
  });

  it('deja pasar la identificación honesta como asistente virtual o IA (y la oferta de una persona no se quita como traspaso)', () => {
    for (const texto of HONESTAS) {
      const v = verificarSalida(texto, [950_000], ASESORIA);
      assert.equal(v.ok, true, `${texto} → ${v.motivo}`);
      assert.equal(quitarTraspaso(texto), texto, texto);
    }
  });
});

// ─── Reingreso tras 24 h ───────────────────────────────────────────────────

describe('E7 · «¡Hola de nuevo!» tras 24 h', () => {
  it('el umbral es de 24 h', () => {
    assert.equal(HORAS_PARA_VOLVER_A_SALUDAR, 24);
  });

});

// ─── El cerebro (texto modelo de las asesoras que ve el modelo) ─────────────

describe('E7 · el cerebro no contradice la presentación', () => {
  const carpeta = join(__dirname, '..', 'conocimiento', 'cerebro');
  const leer = (a: string) => readFileSync(join(carpeta, `${a}.json`), 'utf8');

  it('ninguna pieza le dice al modelo que no anuncie la IA (el «sin anuncio de IA» de  quedó enmendado)', () => {
    for (const a of ['indice', 'hechos', 'tratamientos', 'perfiles', 'momentos', 'intenciones', 'reglas', 'preguntas', 'material', 'relaciones']) {
      assert.doesNotMatch(leer(a), /no anuncia la IA|sin anuncio de IA/i, a);
    }
  });
});
