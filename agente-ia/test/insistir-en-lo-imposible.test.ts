/**
 * R14 · (batería de regresión sobre 98759a11, conversaciones 20261117-10 y 12): el cliente insistió cuatro veces en
 * el precio del plan avanzado (que el negocio no publica) y el agente repitió «no manejo esa cifra» sin ofrecerle nunca una
 * asesora, hasta que se fue a el otro negocio.
 *
 * La regla vigente: si insiste en algo que el agente no puede dar, le ofrece una asesora; si acepta o vuelve a insistir, la
 * pasa (sin pedirle de nuevo lo que ya dio y sin prometer contacto). El modelo lo dice con sus indicadores (`insiste`,
 * `ofreceAsesora`) y el código lo hace cumplir con el estado (`asesoraOfrecidaEnTurno`). Con el modelo FALSO. Sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FORMATO_RESPUESTA, leerRespuestaEstructurada } from '../src/cerebro/afirmaciones';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const ASESORIA = { tipo: 'precio', valor: '$300.000', fuente: 'INSTRUCCIONES' };
const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'precio', ...extra }));
const correcciones = (m: MensajeModelo[]) => m.filter((x) => x.role === 'system' && String(x.content).startsWith('[Revisión del sistema')).map((x) => String(x.content));
const estadoDe = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content ?? '');
const PROMESA = /te (escrib|contact|llam)|se (comunica|pone en contacto)|revisa(n)? .*contigo/i;

/** Los dos primeros turnos del caso 10: pregunta el precio y vuelve a pedirlo (el modelo se lo niega y, corregido, ofrece). */
async function hastaLaOferta() {
  const conv = conversacion();
  await conv.turno('Buenas noches, quería saber cuánto vale el plan avanzado?', [
    json('El precio del plan avanzado te lo da el profesional en la asesoría, que cuesta $300.000 y se abona al servicio. ¿Te muestro los horarios?', { afirmaciones: [ASESORIA] }),
  ]);
  let vista: MensajeModelo[] = [];
  const segundo = await conv.turno('Pero necesito el precio, no solo la asesoría. ¿Ni un aproximado? En el otro negocio me dieron un valor', [
    json('No puedo darte un rango ni un aproximado, porque no manejo esa cifra. ¿Te muestro los horarios?', { insiste: true }),
    (m) => {
      vista = m;
      return json('No puedo darte un rango ni un aproximado, porque esa cifra la define el profesional. Si quieres, paso tu pedido a una asesora del equipo.', { insiste: true, ofreceAsesora: true });
    },
  ]);
  return { conv, segundo, vista };
}

describe('R14 · : si insiste en algo que no se le puede dar, se le ofrece una asesora y, si insiste o acepta, se la pasa', () => {
  it('el formato pide los dos indicadores', () => {
    assert.match(FORMATO_RESPUESTA, /insiste: true si ella vuelve a pedir algo que ya le dijiste que no puedes darle/);
    assert.match(FORMATO_RESPUESTA, /true si el texto dice: .*que le ofreces pasarla con una asesora \(ofreceAsesora\)/);
    const r = leerRespuestaEstructurada(JSON.stringify({ texto: 'x', insiste: true, ofreceAsesora: true }));
    assert.equal(r?.insiste, true);
    assert.equal(r?.ofreceAsesora, true);
  });

  it('caso 20261117-10, segunda insistencia: si no le ofrece una asesora, el código lo corrige y se la ofrece', async () => {
    const { segundo, vista } = await hastaLaOferta();
    // (134, «Si insiste en un precio»): se le ofrece hablarlo con una persona del equipo, sin anunciarle un traspaso.
    assert.ok(correcciones(vista).some((c) => /puede hablarlo con una persona del equipo[\s\S]*ofreceAsesora: true/.test(c)), correcciones(vista).join('\n'));
    assert.match(segundo.r!.texto, /asesora/);
    assert.equal(segundo.r!.escalar, false);
  });

  it('tercera insistencia con la asesora ya ofrecida: el código exige pasarla, sin pedir datos ni prometer contacto', async () => {
    const { conv } = await hastaLaOferta();
    let vista: MensajeModelo[] = [];
    let estado = '';
    const { r } = await conv.turno('Bueno pero ni un rango? si no me dan al menos un precio de referencia me quedo con el otro negocio', [
      (m) => {
        estado = estadoDe(m);
        return json('No puedo darte un rango, lo siento. ¿Te muestro los horarios de la asesoría?', { insiste: true });
      },
      (m) => {
        vista = m;
        return herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Insiste en el precio del plan avanzado (no publicado); compara con otro negocio.' }]);
      },
      json('Entiendo. Tu pedido quedó para el equipo. Mientras tanto sigo aquí para lo que necesites.', { insiste: true }),
    ]);
    assert.match(estado, /le ofreciste pasarla con una asesora/);
    assert.ok(correcciones(vista).some((c) => /llama pasar_a_asesora/.test(c)), correcciones(vista).join('\n'));
    assert.ok(r);
    assert.equal(r.escalar, true);
    assert.match(r.nota ?? '', /precio del plan avanzado/);
    assert.doesNotMatch(r.texto, PROMESA, r.texto);
    assert.doesNotMatch(r.texto, /documento|apellidos|tu edad/, r.texto);
  });

  it('si acepta la asesora ofrecida («sí, pásame»), también se la pasa', async () => {
    const { conv } = await hastaLaOferta();
    let vista: MensajeModelo[] = [];
    const { r } = await conv.turno('sí, pásame con la asesora', [
      json('Con gusto. ¿Algo más en lo que te ayude?', { tema: 'persona' }),
      (m) => {
        vista = m;
        return herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Pide una asesora para el precio del plan avanzado.' }]);
      },
      json('Listo, tu pedido quedó para el equipo. Mientras tanto sigo aquí.', { tema: 'persona' }),
    ]);
    // «pásame con la asesora» es pedir una persona y su corrección («Pidió una persona: … Llama pasar_a_asesora»)
    // va antes que la de la oferta aceptada; las dos exigen pasarla.
    assert.ok(correcciones(vista).some((c) => /[Ll]lama pasar_a_asesora/.test(c)), correcciones(vista).join('\n'));
    assert.equal(r!.escalar, true);
  });

  it('sin insistencia (la primera vez que pregunta el precio) no se exige ofrecer ni pasar', async () => {
    const conv = conversacion();
    const { r, modelo } = await conv.turno('cuánto vale el plan avanzado?', [json('El precio te lo da el profesional en la asesoría, que cuesta $300.000.', { afirmaciones: [ASESORIA] })]);
    assert.equal(modelo.vistas.length, 1);
    assert.equal(r!.escalar, false);
  });
});
