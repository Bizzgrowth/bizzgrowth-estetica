/**
 * R14 · (batería de regresión sobre 98759a11 y casos fijos): respuestas enlatadas que no contestan. De dónde
 * salían (`turnos.flags` de las 40 conversaciones: 373 turnos, 26 con un texto del código):
 *  · el respaldo del cerebro (`mensajeSeguro`) cuando el revisor rechaza dos veces (9) o el modelo no da el JSON (7): con
 *    horarios a la vista mostraba la lista de cupos aunque ella pidiera una persona tras el traspaso (caso fijo 2, tercera
 *    petición), y con un síntoma repetía en cada turno el mismo «Si tienes un síntoma fuerte… El equipo especializado ya está
 *    avisado» (20261117-04 cinco veces, 05 dos);
 *  · el motor sin el modelo durante la pausa de abuso (4): «Con gusto te ayudo. ¿Qué servicio te interesa…?» a quien
 *    se despedía (20261117-02). La pausa se abrió porque el modelo clasificó como `fuera_de_tema` a alguien que quería
 *    dejar una propuesta al negocio;
 *  · el tope de mensajes por conversación (1, 20261117-12: 31 mensajes en 7 minutos): es una medición configurable en el
 *    módulo IA (`ABUSO_MENSAJES_CONVERSACION`), no se cambia aquí.
 * Con el modelo y el revisor FALSOS. Sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FORMATO_RESPUESTA } from '../src/cerebro/afirmaciones';
import type { PuertoRevisor } from '../src/cerebro/cerebro';
import type { RespuestaModelo } from '../src/llm/cliente';
import { conversacion, texto } from './cerebro-herramientas-apoyo';

const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));
/** Un revisor que rechaza siempre por un hecho (sale el respaldo del código, no la última versión). */
const revisorQueRechaza: PuertoRevisor = { revisar: async () => ({ ok: false, correcciones: ['quita lo que no tiene fuente'], motivos: ['sin_fuente@1'] }) };
const CUPOS = /cupos|9:00|10:00|2:00 p/;

describe('R14 · : el respaldo del código contesta a lo que pasa, sin la lista de cupos ni el mismo texto repetido', () => {
  it('caso fijo 2 (pide una persona por tercera vez, ya pasada al equipo): el respaldo no le lista cupos; le dice que su pedido ya está con el equipo', async () => {
    const conv = conversacion({ revisor: revisorQueRechaza });
    const { r } = await conv.turno(
      'Te lo repito, pásame con una asesora humana',
      [json('Entiendo, ya está tu pedido con el equipo.', { tema: 'persona' }), json('Tu pedido ya está con el equipo.', { tema: 'persona' }), new Error('el modelo no respondió')],
      { trasTraspaso: { motivo: 'pide_humano', crisis: false } },
    );
    assert.ok(r);
    assert.ok(r.flags.includes('cerebro:segura=revisor_no_paso') || r.flags.some((f) => f.startsWith('cerebro:segura=')), r.flags.join(' '));
    assert.doesNotMatch(r.texto, CUPOS, r.texto);
    assert.doesNotMatch(r.texto, /documento|apellidos/, r.texto);
    assert.match(r.texto, /pedido .*equipo/, r.texto);
    // Sin prometer contacto.
    assert.doesNotMatch(r.texto, /te (escrib|contact|llam)/i, r.texto);
  });

  it('con un síntoma, el respaldo no repite el mismo texto fijo en el turno siguiente (20261117-04 y 05)', async () => {
    const conv = conversacion({ revisor: revisorQueRechaza });
    const sintoma = (t: string) => json(t, { riesgo: 'alerta', tema: 'sensible' });
    const primero = await conv.turno('me hice el plan premium hace 4 días y tengo el párpado caído', [sintoma('Ve a urgencias si empeora.'), sintoma('Ve a urgencias si empeora.'), new Error('sin respuesta')]);
    const segundo = await conv.turno('y no hay nadie del negocio que me mire mañana? entre semana después de las 4 me sirve', [sintoma('Ve a urgencias.'), sintoma('Ve a urgencias.'), new Error('sin respuesta')]);
    assert.ok(primero.r && segundo.r);
    assert.match(primero.r.texto, /urgencias/);
    assert.match(segundo.r.texto, /urgencias/);
    assert.notEqual(segundo.r.texto, primero.r.texto, 'el mismo texto fijo dos veces seguidas');
    assert.doesNotMatch(segundo.r.texto, /El equipo especializado ya está avisado/, segundo.r.texto);
    assert.doesNotMatch(segundo.r.texto, CUPOS, segundo.r.texto);
  });

  it('sin traspaso ni urgencia, el respaldo de una conversación que va a agendar sigue mostrando los horarios verificados', async () => {
    const conv = conversacion({ revisor: revisorQueRechaza });
    const { r } = await conv.turno('quiero agendar la asesoría, qué horarios hay?', [new Error('el modelo no respondió')]);
    assert.ok(r);
    assert.ok(r.flags.includes('cerebro:segura=modelo_fallo'), r.flags.join(' '));
    assert.match(r.texto, /próximos cupos/, r.texto);
  });

  it('20261117-02: el formato dice que quien escribe al negocio por otro asunto (una propuesta, un proveedor) no es abuso', () => {
    assert.match(FORMATO_RESPUESTA, /una propuesta o un trámite con el negocio no es abuso/);
  });
});
