/**
 * R10): el JSON estructurado llegaba en el 24 % de los turnos. No se exigía (`formatoJson` existía y no se
 * usaba), las reescrituras pedían «Solo el texto para ella», el tope de 400 tokens lo cortaba (K06, K08, K05) y la fuente
 * «herramienta» que el formato ofrecía la rechazaba `fuentesValidas`. Modelo falso; ninguna llamada al modelo real.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { afirmacionesSinFuente, AVISO_JSON_CORTADO, AVISO_SOLO_JSON, FORMATO_RESPUESTA, fuentesValidas, leerRespuestaEstructurada } from '../src/cerebro/afirmaciones';
import { MAX_TOKENS_CEREBRO, sinSoloElTexto } from '../src/cerebro/cerebro';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { textoDeUnaRespuestaCortada } from '../evaluacion/repetidor/modelo-grabado';
import { AHORA, conversacion as conversacionBase, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false };
const json = (x: Record<string, unknown>) => texto(JSON.stringify({ afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', ...x }));
const cortado = (contenido: string) => texto(contenido, 'length');
/** Las pruebas del reintento: la respuesta a «solo el JSON» es el siguiente paso del guion. */
const conversacion = (o: Parameters<typeof conversacionBase>[0] = {}) => conversacionBase({ reintentoJson: 'guion', ...o });

describe('R10 · F3: el JSON se exige en cada llamada del cerebro y con su propio tope de salida', () => {
  it('cada petición lleva formatoJson y maxTokens (también la última, sin herramientas)', async () => {
    const c = conversacion();
    const { r, modelo } = await c.turno('cuánto vale la asesoría?', [json({ texto: 'La asesoría cuesta $300.000 y se abona al servicio 🌸', afirmaciones: [{ tipo: 'precio', valor: '$300.000', fuente: 'INSTRUCCIONES' }] })], SIN_PRIMER);
    assert.ok(r);
    assert.ok(modelo.vistas.length >= 1);
    for (const v of modelo.vistas) {
      assert.equal(v.opciones?.formatoJson, true);
      assert.equal(v.opciones?.maxTokens, MAX_TOKENS_CEREBRO);
    }
    assert.ok(MAX_TOKENS_CEREBRO > 400);
    assert.ok(r.flags.includes('cerebro:formato=json'));
  });
  it('una reescritura del revisor pide el JSON, no «Solo el texto para ella»', async () => {
    let veces = 0;
    const revisor = { async revisar() { veces += 1; return veces === 1 ? { ok: false as const, correcciones: ['Responde lo que preguntó. Solo el texto para ella.'], motivos: ['no_responde'] } : { ok: true as const }; } };
    const c = conversacion({ revisor });
    const { r, modelo } = await c.turno('hola, info del plan premium', [json({ texto: 'Hola 🌸' }), json({ texto: 'El plan premium relaja los músculos de la expresión 🌸' })], SIN_PRIMER);
    assert.ok(r);
    const reescritura = modelo.vistas[1]!.mensajes.find((m) => m.role === 'system' && /Reescribe tu respuesta/.test(m.content ?? ''))!;
    assert.match(reescritura.content!, /Responde SOLO con el JSON/);
    assert.doesNotMatch(reescritura.content!, /Solo el texto para ella/);
    assert.equal(sinSoloElTexto('Corrige esto. Solo el texto para ella.'), 'Corrige esto.');
  });
});

describe('R10 · F3: cortado o en texto plano, se pide UNA vez solo el JSON', () => {
  it('K06: cortado a la primera → reintento con el aviso de cortado → JSON completo', async () => {
    const c = conversacion();
    const { r, modelo } = await c.turno('info del plan avanzado', [cortado('{"texto":"El plan avanzado es un servicio para el cuello; te cuento cómo es la val'), json({ texto: 'El plan avanzado reduce la grasa de la 🌸 ¿Quieres saber de la asesoría?' })], SIN_PRIMER);
    assert.ok(r, 'no vuelve al camino actual');
    assert.match(r.texto, /El plan avanzado reduce la grasa/);
    assert.equal(modelo.vistas[1]!.mensajes.at(-1)!.content, AVISO_JSON_CORTADO);
    assert.equal(modelo.vistas[1]!.opciones?.cerrar, true);
    assert.ok(r.flags.includes('cerebro:formato=json_reintento'));
  });
  it('texto plano → reintento → JSON: se verifican sus afirmaciones (una fuente inventada se corrige)', async () => {
    const c = conversacion();
    const { r, modelo } = await c.turno('atienden los domingos?', [
      texto('Sí, atendemos los domingos 🌸'),
      json({ texto: 'Sí, atendemos los domingos 🌸', afirmaciones: [{ tipo: 'horario', valor: 'domingos', fuente: 'H-INVENTADO' }] }),
      json({ texto: 'Los domingos no atendemos 🌸', afirmaciones: [{ tipo: 'horario', valor: 'domingos no', fuente: 'INSTRUCCIONES' }] }),
    ], SIN_PRIMER);
    assert.ok(r);
    assert.equal(modelo.vistas[1]!.mensajes.at(-1)!.content, AVISO_SOLO_JSON);
    assert.match(r.texto, /Los domingos no atendemos/);
    assert.ok(r.flags.includes('cerebro:verificacion=sin_respaldo'));
  });
  it('texto plano dos veces: se usa con la red de seguridad y la marca lo dice (no en silencio)', async () => {
    const c = conversacion();
    const { r } = await c.turno('hola', [texto('¡Hola! ¿En qué te ayudo? 🌸'), texto('¡Hola! ¿En qué te ayudo hoy? 🌸')], SIN_PRIMER);
    assert.ok(r);
    assert.match(r.texto, /En qué te ayudo hoy/);
    assert.ok(r.flags.includes('cerebro:formato=texto'));
  });
  it('cortado dos veces: el mensaje seguro y una nota, nunca el camino actual (null) ni el texto cortado', async () => {
    const c = conversacion();
    const { r } = await c.turno('cuánto vale la asesoría?', [cortado('{"texto":"La asesoría cues'), cortado('{"texto":"La asesoría cuesta $300.000 y se ab')], SIN_PRIMER);
    assert.ok(r, 'responde el cerebro');
    assert.doesNotMatch(r.texto, /cues$|se ab$/);
    assert.ok(r.flags.includes('cerebro:verificacion=sin_json'));
    assert.equal(r.marcar, true);
  });
  it('negativo: un JSON válido a la primera no se vuelve a pedir', async () => {
    const c = conversacion();
    const { modelo } = await c.turno('hola', [json({ texto: '¡Hola! ¿En qué te ayudo? 🌸' })], SIN_PRIMER);
    assert.equal(modelo.vistas.length, 1);
    assert.equal(modelo.quedan(), 0);
  });
  it('tras una herramienta, el texto plano también se vuelve a pedir como JSON', async () => {
    const c = conversacion();
    const { r, modelo } = await c.turno('qué horarios tienen?', [herramienta(['ver_horarios', {}]), texto('Tengo estos horarios'), json({ texto: 'Tengo estos horarios 🌸', afirmaciones: [{ tipo: 'horario', valor: 'tres opciones', fuente: 'ver_horarios' }] })], SIN_PRIMER);
    assert.ok(r);
    assert.equal(modelo.vistas[2]!.mensajes.at(-1)!.content, AVISO_SOLO_JSON);
    assert.ok(r.flags.includes('cerebro:formato=json_reintento'));
  });
});

describe('R10 · F3: la fuente «herramienta»', () => {
  const e = (fuente: string) => leerRespuestaEstructurada(JSON.stringify({ texto: 'x y', afirmaciones: [{ tipo: 't', valor: 'v', fuente }] }))!;
  it('el formato pide el nombre de la herramienta', () => {
    assert.match(FORMATO_RESPUESTA, /nombre de la herramienta/);
  });
  it('«herramienta» vale si en el turno se llamó alguna; el nombre exacto, también', () => {
    assert.equal(afirmacionesSinFuente(e('herramienta'), fuentesValidas([], ['ver_horarios'])).length, 0);
    assert.equal(afirmacionesSinFuente(e('ver_horarios'), fuentesValidas([], ['ver_horarios'])).length, 0);
  });
  it('negativo: «herramienta» sin ninguna llamada, o una herramienta no llamada, no vale', () => {
    assert.equal(afirmacionesSinFuente(e('herramienta'), fuentesValidas(['H-HORARIO'], [])).length, 1);
    assert.equal(afirmacionesSinFuente(e('apartar_horario'), fuentesValidas([], ['ver_horarios'])).length, 1);
  });
});

describe('R10 · F3: el repetidor ante el reintento (no grabado)', () => {
  it('el «texto» de un JSON cortado, si se cerró; un texto plano que terminó la frase; si no, nada', () => {
    assert.equal(textoDeUnaRespuestaCortada('{"texto":"Hola \\"tú\\" 🌸","afirmaciones":[{"tipo":"pre'), 'Hola "tú" 🌸');
    assert.equal(textoDeUnaRespuestaCortada('{"texto":"La asesoría cues'), '');
    assert.equal(textoDeUnaRespuestaCortada('Te cuento: no lo tengo confirmado.'), 'Te cuento: no lo tengo confirmado.');
    assert.equal(textoDeUnaRespuestaCortada('Te cuento que la'), '');
  });
});
