/**
 * E2 (asesoría virtual), E3 (síntomas), E4 (medios de pago) y E5 (audios y mensajes «no
 * disponible»), medidos en conversaciones reales. Casos inventados con la forma de los reales.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { MensajeModelo } from '../src/llm/cliente';
import { citaDelEquipoVigente, citaDichaPorElEquipo, ENCABEZADO_AVISOS, lineasDeAviso } from '../src/cerebro/calidad-turno';
import { MARCA_MEDIOS_DE_PAGO } from '../src/cerebro/herramientas';
import { AVISO_AUDIO_SIN_ESCUCHAR, AVISO_MENSAJE_NO_DISPONIBLE, avisoDeAdjunto } from '../src/turnos/casos-turno';
import { TEXTO_MENSAJE_NO_DISPONIBLE, textoGraciasAdjunto } from '../src/turnos/decidir';
import { AHORA, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const fin = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno', ...extra }));
const sistema = (m: readonly MensajeModelo[]) => m.filter((x) => x.role === 'system').map((x) => x.content ?? '').join('\n');

describe(' E3 · un síntoma va a urgencias y al equipo', () => {
  it('con una señal de alarma, como siempre: urgencias y al equipo especializado', async () => {
    const c = conversacion();
    const t = await c.turno('tengo la cara hinchada desde ayer y me duele', [fin('Lamento que te sientas así.', { riesgo: 'alerta', tema: 'sensible' })]);
    assert.match(t.r!.texto, /urgencias/);
    assert.equal(t.r!.escalar, true);
    assert.equal(t.r!.motivo, 'especializado');
    assert.doesNotMatch(sistema(t.modelo.vistas[0]!.mensajes), new RegExp(ENCABEZADO_AVISOS.replace(/[[\]]/g, '\\$&')));
  });

  it('tras un servicio, tampoco es una queja; una crisis sigue siendo una crisis', async () => {
    const c = conversacion();
    await c.turno('me hice un servicio en la cara hace una semana', [fin('Gracias por contarme.')]);
    const t = await c.turno('Hinchazón', [fin('Entiendo.', { riesgo: 'alerta', tema: 'sensible' })]);
    assert.match(t.r!.texto, /urgencias/);
    assert.equal(t.r!.escalar, true);
    const crisis = await conversacion().turno('tengo la cara hinchada y ya no quiero vivir', [fin('Lamento mucho lo que sientes.', { riesgo: 'crisis', tema: 'sensible' })]);
    assert.match(crisis.r!.texto, /\b123\b/);
    assert.equal(crisis.r!.escalar, true);
  });
});

describe(' E2 · asesoría virtual para quien está fuera de la ciudad', () => {

  it('sin el tema publicado: ni ofrecerla ni negarla; una persona lo confirma', () => {
    const l = lineasDeAviso({ mensajes: ['Vamos hacer una videollamada'], ahora: AHORA, hechosVirtual: [] });
    assert.match(l.join('\n'), /no está en lo publicado por el negocio. No la ofrezcas ni la niegues/);
  });

  it('un turno normal no lleva avisos (el prefijo y el tamaño no cambian)', async () => {
    // (B2): la primera respuesta lleva el aviso de la bienvenida; el turno normal es el siguiente.
    const c = conversacion();
    await c.turno('hola', [fin('Hola, ¿en qué te ayudo?')]);
    const t = await c.turno('¿dónde quedan?', [fin('Estamos en la ciudad del negocio.')]);
    assert.doesNotMatch(sistema(t.modelo.vistas[0]!.mensajes), /Avisos del sistema para este turno/);
    assert.ok(!t.r!.flags.includes('cerebro:avisos_turno'));
  });
});

describe(' E4 · medios de pago desde lo publicado', () => {
  function crmConPagos() {
    const base = crmFalso();
    const categoria = base.agenteNegocioCategoria;
    return Object.assign(base, {
      async agenteNegocioCategoria(c: string) {
        const r = await categoria(c);
        return c === 'datos_negocio' ? { temas: [...r.temas, { clave: 'hecho-h-010', categoria: 'datos_negocio', tema: 'Medios de pago', valor: 'Portal de pagos del banco, y en el negocio efectivo o tarjeta.', porConfirmar: false }] } : r;
      },
    });
  }

  it('«¿qué medios de pago tienen?»: el aviso pide responder y pasar_a_asesora con motivo pagos no pasa (una vez)', async () => {
    const t = await conversacion({ crm: crmConPagos() }).turno('¿Qué medios de pago tienen?', [
      herramienta(['pasar_a_asesora', { motivo: 'pagos', resumen: 'pregunta medios de pago' }]),
      fin('Puedes pagar por el portal de pagos del banco, o en el negocio en efectivo o con tarjeta.', { afirmaciones: [{ tipo: 'pago', valor: 'portal, efectivo o tarjeta', fuente: 'H-TEMA-HECHO-H-010' }] }),
    ]);
    assert.match(sistema(t.modelo.vistas[0]!.mensajes), /Pregunta por los medios de pago: respóndele con lo publicado \(\[H-TEMA-HECHO-H-010\]\)/);
    const r = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean; nota: string };
    assert.equal(r.ok, false);
    assert.match(r.nota, /preguntar cómo o con qué se paga no es un pago/);
    assert.equal(t.r!.escalar, false);
    assert.ok(t.r!.flags.includes(MARCA_MEDIOS_DE_PAGO));
  });

  // (corrección del equipo): solo el comprobante (imagen o PDF) pasa a una persona; «ya pagué» sin él
  // no: se le pide el comprobante con naturalidad (el comprobante en imagen lo cubren d281 y fotos).
  it('«ya pagué» sin el comprobante no va a una persona: se le pide el comprobante', async () => {
    const t = await conversacion({ crm: crmConPagos() }).turno('ya pagué, ¿cómo hago para enviar el comprobante?', [
      herramienta(['pasar_a_asesora', { motivo: 'pagos', resumen: 'pagó y quiere enviar el comprobante' }]),
      fin('¡Gracias! Envíame por aquí la foto, la captura o el PDF del comprobante 🌸'),
    ]);
    const r = resultadoDe(t.modelo.vistas, 'pasar_a_asesora') as { ok: boolean; nota: string };
    assert.equal(r.ok, false);
    assert.match(r.nota, /Pídele con naturalidad el comprobante/);
    assert.equal(t.r!.escalar, false);
    assert.ok(t.r!.flags.includes('traspaso:pago_sin_comprobante'), t.r!.flags.join(','));
    assert.match(t.r!.texto, /comprobante/);
  });
});

describe(' E5 · audios y mensajes «no disponible»', () => {
  it('una nota de voz transcrita: el modelo sabe que llegó como audio', async () => {
    const t = await conversacion().turno('hola quiero información del plan total', [fin('Con gusto te cuento.')], { notaDeVoz: true });
    assert.match(sistema(t.modelo.vistas[0]!.mensajes), /llegó como nota de voz y ya está transcrito.*nunca digas que no las recibes/);
  });

  it('«Por audios», «mandé un audio»: las notas de voz sí le llegan', async () => {
    const t = await conversacion().turno('Mandé un audio', [fin('Ese audio no me llegó, ¿me lo reenvías o me lo escribes?')]);
    assert.match(sistema(t.modelo.vistas[0]!.mensajes), /las notas de voz que ella mande sí te llegan/);
  });

  it('una nota de voz sin transcribir y un mensaje que WhatsApp no deja ver: su aviso propio; nada de «gracias por el archivo»', () => {
    assert.equal(avisoDeAdjunto(['audio']), AVISO_AUDIO_SIN_ESCUCHAR);
    assert.equal(avisoDeAdjunto(['no_soportado']), AVISO_MENSAJE_NO_DISPONIBLE);
    // (la 5373): un documento o una foto no «falló»: no se le pide escribirlo ni reenviarlo (`AVISO_ARCHIVO_SIN_ABRIR`).
    assert.match(avisoDeAdjunto(['file']), /no digas que no pudiste abrirlo/);
    assert.equal(textoGraciasAdjunto(['no_soportado']), TEXTO_MENSAJE_NO_DISPONIBLE);
    assert.equal(textoGraciasAdjunto(['audio']), '¡Gracias por el audio! 🌸');
  });
});

describe(' E7 · la cita que ya le dio el equipo, desde el primer mensaje', () => {
  const T0 = Date.parse('2026-11-11T20:00:00Z');
  const deChatwoot = [
    { autor: 'cliente', texto: 'quiero agendar', creadoEnMs: T0 - 60_000 },
    { autor: 'asesora', texto: '¡Perfecto! Para que tu asesoría sea confirmada ingresa al enlace. ---FECHA: 17/11/2026 ---HORA: 3:30 PM', creadoEnMs: T0 },
    { autor: 'asesora', texto: '¡TU CITA YA ESTÁ AGENDADA! Te compartimos unas recomendaciones.', creadoEnMs: T0 + 10_000 },
  ];

  it('lee la cita, su fecha y su hora de lo que escribió una persona del equipo (nunca de lo que dice ella)', () => {
    assert.deepEqual(citaDichaPorElEquipo(deChatwoot), { fecha: '2026-11-17', hora: '3:30 pm', dichaEnMs: T0 + 10_000 });
    assert.equal(citaDichaPorElEquipo([{ autor: 'cliente', texto: 'mi cita ya está agendada para el 17', creadoEnMs: T0 }]), null);
    assert.equal(citaDelEquipoVigente({ fecha: '2026-11-17', hora: null, dichaEnMs: T0 }, '2026-11-12', AHORA.getTime()), true);
    assert.equal(citaDelEquipoVigente({ fecha: '2026-11-10', hora: null, dichaEnMs: T0 }, '2026-11-12', AHORA.getTime()), false, 'ya pasó');
  });

  it('«Hola, ya voy en camino»: el ESTADO dice que ya tiene cita (y se recuerda en el turno siguiente)', async () => {
    const c = conversacion();
    const t = await c.turno('Hola buenos días, ya voy en camino', [fin('¡Te esperamos! 🌸')], { citaDelEquipo: citaDichaPorElEquipo(deChatwoot) });
    assert.match(sistema(t.modelo.vistas[0]!.mensajes), /cita con el equipo: según la conversación, una persona del equipo ya le agendó una cita para el martes 17 de noviembre a las 3:30 pm/);
    const sig = await c.turno('¿dónde parqueo?', [fin('Puedes parquear cerca.')]);
    assert.match(sistema(sig.modelo.vistas[0]!.mensajes), /cita con el equipo:/);
    // Sin cita del equipo, nada.
    const otra = await conversacion().turno('hola', [fin('¡Hola!')]);
    assert.doesNotMatch(sistema(otra.modelo.vistas[0]!.mensajes), /cita con el equipo:/);
  });
});
