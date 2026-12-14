/**
 * (orden del cliente por el equipo: «que responda claramente… mensajes con saltos de
 * linea y mensajes mas claros»): el formato de WhatsApp (src/turnos/formato.ts) sobre el texto final, venga del
 * motor, del modelo o de una plantilla del cerebro con «afirmar». Datos sintéticos.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { ContextoAgente } from '../src/comun/contratos';
import { CerebroAgente } from '../src/conocimiento/cerebro-agente';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm, instrucciones, pideDatosParaAgendar, TEXTO_DATOS_RECIBIDOS } from '../src/llm/agente-llm';
import type { MensajeModelo, PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { MemoriaHistorial, type Historial } from '../src/llm/historial';
import { AVISO_DATOS, TEXTO_INFORMACION_NEGOCIO } from '../src/motor/negocio';
import * as R from '../src/motor/reglas';
import type { BaseDatos } from '../src/nucleo/base-datos';
import { configuracionMaterial, type Configuracion } from '../src/nucleo/configuracion';
import {
  decidir,
  encabezadoPrimerMensaje,
  SALUDO_ASESORAS,
  SALUDO_NEGOCIO,
  type EstadoConversacion,
} from '../src/turnos/decidir';
import { formatearMensaje, frasesDe, LARGO_PARRAFO } from '../src/turnos/formato';
import { LIMITE_INFORMACION, LIMITE_PRIMER_MENSAJE, relojNatural, saludoPrimerMensaje } from '../src/turnos/naturalidad';
import { textoParaVoz } from '../src/voz/voz';
import { basePGlite, redisEnMemoria } from './apoyo';

Logger.overrideLogger(false);

/** El texto con todos los espacios y saltos colapsados: lo que «dice», sin la presentación. */
const plano = (t: string) => t.replace(/\s+/g, ' ').trim();
const parrafos = (t: string) => t.split('\n\n');

/** Lo que exige el formato a un mensaje ya formateado. */
function cumpleFormato(t: string): void {
  assert.equal(formatearMensaje(t), t, `no es un punto fijo: «${t}»`);
  assert.doesNotMatch(t, /\n{3,}/, 'sin líneas en blanco dobles');
  assert.doesNotMatch(t, /[ \t]+$/m, 'sin espacios al final de línea');
  assert.doesNotMatch(t, /^[ \t]+/m, 'sin espacios al principio de línea');
  for (const p of parrafos(t)) {
    if (p.includes('\n')) continue; // una lista con su introducción
    assert.ok(frasesDe(p).length <= 2, `párrafo de más de 2 frases: «${p}»`);
  }
  if (t.includes(AVISO_DATOS)) assert.equal(parrafos(t).at(-1), AVISO_DATOS, 'el aviso, solo y al final');
}

describe('formato · reglas del texto', () => {
  it('párrafos de 1 o 2 frases separados por una línea en blanco; con 3 o más frases, la pregunta final sola', () => {
    const t = formatearMensaje('Hola. Te cuento que la asesoría es el primer paso. El profesional revisa tu caso. ¿Te ayudo a agendarla?');
    assert.equal(t, 'Hola. Te cuento que la asesoría es el primer paso.\n\nEl profesional revisa tu caso.\n\n¿Te ayudo a agendarla?');
    // Dos frases cortas quedan juntas; dos que juntas pasan del largo, no.
    assert.equal(formatearMensaje('¡Con gusto! ¿Qué servicio te interesa?'), '¡Con gusto! ¿Qué servicio te interesa?');
    const larga = 'a'.repeat(LARGO_PARRAFO - 20);
    assert.equal(formatearMensaje(`Uno ${larga}. Dos ${larga}.`), `Uno ${larga}.\n\nDos ${larga}.`);
  });

  it('nunca parte dentro de una URL, un correo ni un dominio, y sí después', () => {
    const url = 'https://www.negocioejemplo.com/legal/terminos-y-condiciones.html';
    const t = formatearMensaje(`Lee la política en ${url}. Ahí está todo. También en www.negocioejemplo.com/Blog. O escribe a hola@negocio.co. Gracias.`);
    assert.ok(t.includes(url), t);
    assert.ok(t.includes('www.negocioejemplo.com/Blog'), t);
    assert.ok(t.includes('hola@negocio.co'), t);
    assert.ok(parrafos(t).length >= 2, t);
    for (const p of parrafos(t)) assert.doesNotMatch(p, /^(html|com|co)\b/, `partió una dirección: «${p}»`);
  });

  it('nunca parte un precio, un número ni una hora', () => {
    const t = formatearMensaje('La asesoría cuesta $300.000. Un plan puede ir de $1.500.000 en adelante. Atendemos de 8:00 a. m. a 6:00 p. m. Los sábados también. ¿Te ayudo?');
    assert.ok(t.includes('$300.000.'), t);
    assert.ok(t.includes('$1.500.000 en adelante.'), t);
    assert.ok(t.includes('de 8:00 a. m. a 6:00 p. m. Los sábados también.'), `«p. m.» no cierra la frase: ${t}`);
    assert.equal(parrafos(t).at(-1), '¿Te ayudo?');
  });

  it('nunca parte tras una abreviatura («Prof.», «p. ej.», «Cl.», «Sra.») ni dentro de unas comillas', () => {
    const t = formatearMensaje('El profesional Ruiz te valora en la Cl. 1 # 2-3. Por ejemplo, p. ej. Plan premium o Servicios. La Sra. Gómez agenda. Dile «Hola. Quiero mi cita» y listo.');
    assert.ok(t.includes('El profesional Ruiz te valora en la Cl. 1 # 2-3.'), t);
    assert.ok(t.includes('p. ej. Plan premium o Servicios.'), t);
    assert.ok(t.includes('La Sra. Gómez agenda.'), t);
    assert.ok(t.includes('«Hola. Quiero mi cita» y listo.'), t);
    for (const p of parrafos(t)) assert.doesNotMatch(p, /^(Elena|Plan premium|Gómez|Quiero)/, `partió tras una abreviatura: «${p}»`);
    // Frase a frase (el agrupado en párrafos podría ocultar un corte de más).
    assert.deepEqual(frasesDe('El profesional te valora. Ven el sábado.'), ['El profesional te valora.', 'Ven el sábado.']);
    assert.deepEqual(frasesDe('La Sra. Gómez, p. ej. Ana, agenda. Ven a la Av. Boyacá.'), ['La Sra. Gómez, p. ej. Ana, agenda.', 'Ven a la Av. Boyacá.']);
    assert.deepEqual(frasesDe('Atendemos hasta las 6:00 p. m. Los sábados también.'), ['Atendemos hasta las 6:00 p. m. Los sábados también.']);
    assert.deepEqual(frasesDe('Hasta la 1:00 p. m. ¿Te ayudo?'), ['Hasta la 1:00 p. m.', '¿Te ayudo?']);
    assert.deepEqual(frasesDe('Mira www.negocioejemplo.com/Legal.Datos. Cuesta $300.000. Paso 1. Ven.'), ['Mira www.negocioejemplo.com/Legal.Datos.', 'Cuesta $300.000.', 'Paso 1. Ven.']);
  });

  it('listas: un ítem por línea, pegadas a la frase que las presenta (también si llegan en una sola línea)', () => {
    assert.equal(formatearMensaje('Tenemos tres opciones: 1. Plan premium 2. Servicios 3. Hilos. ¿Cuál te interesa?'), 'Tenemos tres opciones:\n1. Plan premium\n2. Servicios\n3. Hilos.\n\n¿Cuál te interesa?');
    assert.equal(formatearMensaje('Te cuento:\n- Plan premium\n- Servicios'), 'Te cuento:\n- Plan premium\n- Servicios');
    assert.equal(formatearMensaje('Opciones: • Plan premium • Servicios'), 'Opciones:\n• Plan premium\n• Servicios');
    assert.equal(formatearMensaje('Opciones: - Plan premium - Servicios'), 'Opciones:\n- Plan premium\n- Servicios');
    // No son listas: «Paso 1. …», un guion entre horas.
    assert.equal(formatearMensaje('Paso 1. La asesoría. Paso 2. El plan.'), 'Paso 1. La asesoría. Paso 2. El plan.');
    assert.equal(formatearMensaje('Atendemos de 8:00 - 18:00 entre semana.'), 'Atendemos de 8:00 - 18:00 entre semana.');
  });

  it('sin líneas en blanco dobles ni espacios al principio o al final; una línea partida a mitad de frase se une', () => {
    assert.equal(formatearMensaje('  Hola.   \n\n\n\n   Te   ayudo.  \n\n'), 'Hola.\n\nTe ayudo.');
    assert.equal(formatearMensaje('El plan premium relaja\nlos músculos.'), 'El plan premium relaja los músculos.');
    assert.equal(formatearMensaje(''), '');
  });

  it('el aviso de datos queda entero, en su propio párrafo, al final (aunque viniera en medio)', () => {
    const t = formatearMensaje(`Hola. ${AVISO_DATOS} ¿En qué te ayudo?`);
    assert.equal(t, `Hola.\n\n¿En qué te ayudo?\n\n${AVISO_DATOS}`);
    assert.equal(parrafos(formatearMensaje(`Uno.\n\n${AVISO_DATOS}`)).at(-1), AVISO_DATOS);
  });

  it('es idempotente: formatear dos veces da lo mismo (todos los textos fijos y ejemplos)', () => {
    const corpus = [
      ...Object.values(R).filter((v): v is string => typeof v === 'string'),
      R.textoPrecioServicio(300_000), R.textoPrecioServicio(0), TEXTO_INFORMACION_NEGOCIO, TEXTO_DATOS_RECIBIDOS,
      SALUDO_NEGOCIO, SALUDO_ASESORAS, AVISO_DATOS,
      'Tenemos tres opciones: 1. Plan premium 2. Servicios 3. Hilos. ¿Cuál te interesa?',
      `Hola 🌸 Te cuento. El profesional te valora. Cuesta $300.000. ${AVISO_DATOS} ¿Agendamos? Escribe a hola@negocio.co.`,
      'Opciones: - Plan premium - Servicios\nY algo más.\n\n\n- uno\n- dos',
    ];
    for (const t of corpus) {
      const una = formatearMensaje(t);
      assert.equal(formatearMensaje(una), una, t);
      cumpleFormato(una);
    }
  });
});

/** Los textos fijos del motor antes, tal cual. */
const ANTES: Record<string, string> = {
  TEXTO_AGENDAR: '¡Con gusto te ayudo a agendar tu asesoría! Cuéntame qué servicio o zona te interesa, qué día y en qué franja (mañana o tarde) te queda mejor y a nombre de quién la agendamos. El equipo te confirma la cita por este chat.',
  TEXTO_PREFERENCIA_TOMADA: '¡Gracias! Tomo tu preferencia para la asesoría y el equipo te confirma la cita por este chat según la agenda disponible. Si aún no me lo has dicho, cuéntame qué servicio te interesa y a nombre de quién la agendamos.',
  TEXTO_EMERGENCIA: 'Por lo que me cuentas, es importante que te atiendan ya: ve a urgencias o llama al 123. Ya le estoy avisando al equipo del negocio.',
  // (M-01 de A-MAR): «el profesional» en vez de «el profesional» (lo único que cambia de la letra).
  TEXTO_TEMA_SENSIBLE: 'Gracias por contarme. Como asistente virtual no puedo darte indicaciones profesionales: cada caso lo revisa el profesional en la asesoría o en tu control. Si tienes un síntoma fuerte o que empeora, acude a urgencias. ¿Te ayudo con algo más, por ejemplo con tu asesoría?',
  TEXTO_PAGOS: 'Los medios de pago, las opciones de financiación y las promociones vigentes te los confirma el equipo al agendar tu asesoría, para darte la información exacta. ¿Quieres que te ayude a agendar tu asesoría?',
  TEXTO_RIESGO_VITAL: 'Gracias por contármelo. Si estás en peligro ahora, llama al 123. Para hablar ya con un profesional, gratis y a cualquier hora, llama a la Línea 106. Ya le estoy avisando a una persona del equipo.',
  TEXTO_OFRECER_AYUDA: 'Con gusto te ayudo yo 🌸 Puedo darte toda la información de los servicios, el valor de la asesoría y ayudarte a agendarla. ¿Qué te gustaría saber? Si aun así prefieres que te escriba una persona del equipo, dímelo y te comunico.',
  TEXTO_OBJECION_PRECIO: 'Te entiendo. La asesoría es el primer paso: el profesional revisa tu caso y diseña el plan que realmente necesitas, con su valor exacto. Te dejo la invitación abierta. ¿Quieres que te ayude a agendarla?',
  TEXTO_OBJECION_PENSARLO: '¡Claro que sí! Te dejo la invitación totalmente abierta. ¿Hay alguna duda que te pueda resolver mientras lo piensas?',
  TEXTO_OBJECION_TIEMPO: '¡Claro que sí! Te dejo la invitación abierta para cuando te quede mejor. ¿Para qué fecha te gustaría que el equipo te busque un espacio?',
  // AGN el texto nuevo de la respuesta de identidad.
  TEXTO_IDENTIDAD: 'Soy el asistente virtual del negocio 🌸 Si prefieres, te comunico con una asesora.',
  TEXTO_RECURRENTE: 'Veo que tuviste una atención con nosotros hace poco: tu cita la coordina el área especializada según tu historia, y te la confirman por este chat.',
};

describe('formato · textos fijos del motor: misma letra, otra presentación', () => {

});

const CONTEXTO: ContextoAgente = {
  cuentaId: 'c1',
  persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: 'Cliente Sintética', nueva: true },
  recurrente: false,
  ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' },
  servicios: [],
  referente: null,
  pausa: { global: false, cuenta: false, canal: false },
};
const NUEVA: EstadoConversacion = { consentimiento: 'pendiente', identificada: false, insistenciasPrecio: 0, estado: 'bot' };
const YA: EstadoConversacion = { ...NUEVA, identificada: true };
/** Lo que redactaría el modelo: cuatro frases seguidas en una línea (como sale hoy tras quitarFrasesConMarcador). */
const DEL_MODELO =
  'El plan premium relaja los músculos que forman las líneas de expresión de la frente y el entrecejo. Antes de aplicarla, el profesional revisa tu caso en una asesoría. La asesoría tiene un costo de $300.000. ¿Te gustaría que te ayude a agendarla?';

describe('formato · composición del mensaje', () => {

  it('textos largos del motor en un turno cualquiera (de salud, agendar, riesgo vital): en párrafos y con las mismas palabras', () => {
    for (const [texto, fijo] of [
      // SALUD-TRASPASO: el texto corto del traspaso por salud y, con un síntoma, la línea de urgencias.
      ['me duele mucho la cabeza desde ayer', `${R.TEXTO_TEMA_SENSIBLE_A_PERSONA}\n\n${R.TEXTO_ALERTA_URGENCIAS}`],
      ['quiero agendar una cita', R.TEXTO_AGENDAR],
      ['me quiero morir', R.TEXTO_RIESGO_VITAL],
    ] as const) {
      const r = decidir(texto, 'pending', YA, CONTEXTO).respuesta ?? '';
      cumpleFormato(r);
      assert.equal(plano(r), plano(fijo), texto);
      assert.ok(parrafos(r).length >= 2, r);
    }
  });

  it('«ya tengo tus datos» formateado sigue sin contar como pedir los datos (conversación 326: sin bucle)', () => {
    const enviado = formatearMensaje(TEXTO_DATOS_RECIBIDOS);
    assert.notEqual(enviado, TEXTO_DATOS_RECIBIDOS, 'el texto enviado lleva saltos');
    assert.equal(pideDatosParaAgendar(enviado), false);
    assert.equal(pideDatosParaAgendar(formatearMensaje(R.TEXTO_AGENDAR)), true);
  });

  it('las instrucciones al modelo piden párrafos cortos, una pregunta al final y nada de markdown ni negritas', () => {
    const i = instrucciones(CONTEXTO, []);
    assert.match(i, /párrafos de 1 o 2 frases separados por una línea en blanco/);
    assert.match(i, /una sola pregunta concreta, al final/);
    assert.match(i, /Sin negritas ni markdown/);
  });
});

describe('formato · plantillas del cerebro con «afirmar» (la respuesta más frecuente)', () => {
  let base: Awaited<ReturnType<typeof basePGlite>>;
  let servicio: CerebroAgente;
  before(async () => {
    base = await basePGlite();
    servicio = new CerebroAgente(base.db as unknown as BaseDatos, { cerebro: 'encendido' } as Configuracion);
    servicio.carpeta = join(__dirname, '..', 'conocimiento', 'cerebro');
    await servicio.onApplicationBootstrap();
    assert.ok(servicio.disponible());
  });
  after(async () => {
    await base.pg.close();
  });

});
