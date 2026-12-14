/**
 * revisión de conversaciones reales: lo que el código asegura de los patrones 2 a 9 (las
 * promociones, el patrón 1, están en `campanas-promociones.test.ts`). Con el modelo FALSO y datos inventados. Lo que depende
 * del modelo se midió en vivo (evaluacion/oro PM, DA, FB, PI, CL, SA y CO).
 *
 *  2. Si le dice que alguien le confirma o revisa algo, el turno pasa al equipo de verdad.
 *  3. Pasar a una persona no exige datos salvo para dejarle una cita; tras pasarla, no se le piden; lo que falta para apartar
 *     se pide todo junto.
 *  4. El respaldo («no alcancé a confirmar…») ya no sale por un nombre seudonimizado al principio; cuando sale, es neutro y pasa.
 *  9. Fuera de Colombia, el número de emergencias de donde está (no el 123).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { esBasura, FLAG_PROMESA_AL_EQUIPO, FLAG_RESPALDO_AL_EQUIPO } from '../src/cerebro/cerebro';
import { prometeSeguimiento, sinPedirDatos } from '../src/cerebro/calidad-turno';
import { estaEnElExterior, sinLineasDeColombia, sinNumeroDeColombia } from '../src/motor/senales-calidad';
import { TEXTO_RIESGO_VITAL } from '../src/motor/reglas';
import { respaldoCrisis, textoRiesgoVital } from '../src/cerebro/trato';
import { TEXTO_RIESGO_VITAL_EN } from '../src/cerebro/cerebro';
import type { ContextoAgente } from '../src/comun/contratos';
import { decidir, type EstadoConversacion } from '../src/turnos/decidir';
import { normalizar } from '../src/motor/salida';
import { conversacion, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const SIN_PRIMER = { primerMensaje: false } as const;
const json = (t: string, extra: Record<string, unknown> = {}) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', ...extra }));

describe('Rev. · 4. el respaldo', () => {
  it('una respuesta que empieza por su nombre seudonimizado no es basura (la 5341); un JSON o una lista cruda sí', () => {
    assert.equal(esBasura('[NOMBRE_1], para los labios tenemos plan base.'), false);
    assert.equal(esBasura('[NOMBRE], con gusto.'), false);
    assert.equal(esBasura('{"texto": "hola"}'), true);
    assert.equal(esBasura('[{"a":1}]'), true);
  });

  it('sin respuesta usable y sin agenda: texto neutro (sin «no alcancé» ni «tu asesoría») y el turno pasa al equipo', async () => {
    const c = conversacion();
    // El modelo clasifica el turno (información) pero su texto no sirve (un JSON dentro del texto): sale el respaldo.
    const inservible = () => json('{"a": 1}', { tema: 'informacion' });
    const { r } = await c.turno('¿hacen algo para el mentón?', [inservible(), inservible(), inservible(), inservible(), inservible()], SIN_PRIMER);
    assert.ok(r);
    assert.doesNotMatch(r.texto, /no alcancé|tu asesoría/);
    assert.match(r.texto, /te lo confirma el equipo/);
    assert.equal(r.escalar, true);
    assert.equal(r.motivo, 'duda_sin_respuesta');
    assert.ok(r.flags.includes(FLAG_RESPALDO_AL_EQUIPO), r.flags.join(','));
  });

  it('si no preguntó nada («lo voy a pensar»), el respaldo es cálido y no pasa a nadie', async () => {
    const c = conversacion();
    const inservible = () => json('{"a": 1}', { tema: 'otro' });
    const { r } = await c.turno('mmm bueno lo voy a pensar', [inservible(), inservible(), inservible(), inservible(), inservible()], SIN_PRIMER);
    assert.ok(r);
    assert.doesNotMatch(r.texto, /no alcancé|te lo confirma el equipo/);
    assert.equal(r.escalar, false);
  });
});

describe('Rev. · 2. lo que promete se cumple', () => {
  it('reconoce la promesa de seguimiento; una pregunta o una oferta no', () => {
    for (const t of ['Sobre eso lo estoy revisando, en un momento te confirmo.', 'Lo confirmo con el equipo y una persona del negocio te escribe por aquí.', 'Déjame anotar tu solicitud para que se revise.', 'Lo dejo anotado para el equipo.']) assert.ok(prometeSeguimiento(t), t);
    for (const t of ['¿Quieres que lo revise el equipo?', 'Si quieres, te escribimos más tarde.', 'Te cuento cómo es la asesoría.']) assert.ok(!prometeSeguimiento(t), t);
  });

  it('«en un momento te confirmo» sin traspaso: el código la pasa al equipo', async () => {
    const c = conversacion();
    const { r } = await c.turno('necesito la factura de mi servicio', [json('Claro, ya lo estoy revisando y en un momento te confirmo 🌸', { tema: 'otro' })], SIN_PRIMER);
    assert.ok(r);
    assert.equal(r.escalar, true);
    assert.ok(r.flags.includes(FLAG_PROMESA_AL_EQUIPO), r.flags.join(','));
  });
});

describe('Rev. · 3. los datos', () => {
  it('pasar_a_asesora por algo que no es una cita pasa sin pedirle datos; para agendar, sí los exige', async () => {
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno('quiero mi certificado de incapacidad', [herramienta(['pasar_a_asesora', { motivo: 'otro', resumen: 'pide un certificado' }]), json('Con gusto 🌸', { tema: 'otro' })], SIN_PRIMER);
    const r = resultadoDe(t.modelo.vistas, 'pasar_a_asesora')!;
    assert.equal(r['ok'], true, JSON.stringify(r));
    assert.equal(r['faltan'], undefined, 'no le devuelve lo que falta para pedírselo');
    assert.match(String(r['nota']), /No le pidas datos/);
    const otra = conversacion({ exigirDatos: true });
    const a = await otra.turno('quiero agendar', [herramienta(['pasar_a_asesora', { motivo: 'agenda', resumen: 'quiere agendar' }]), json('Listo', { tema: 'agenda' })], SIN_PRIMER);
    assert.equal(resultadoDe(a.modelo.vistas, 'pasar_a_asesora')!['ok'], false, 'para agendar sí faltan datos');
  });

  it('tras pasarla porque pidió una persona, la respuesta no le pide sus datos', async () => {
    const c = conversacion({ exigirDatos: true });
    const { r } = await c.turno('quiero hablar con una asesora', [
      herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'pide una asesora para el precio' }]),
      json('Listo, tu pedido quedó 🌸 Para completarlo, ¿me compartes tu nombre y apellidos, tipo y número de documento, y tu edad?', { tema: 'persona' }),
    ], SIN_PRIMER);
    assert.ok(r);
    assert.equal(r.escalar, true);
    assert.doesNotMatch(r.texto, /documento|edad|apellidos/);
    assert.match(r.texto, /Listo, tu pedido quedó/);
  });

  it('sinPedirDatos quita solo las frases que piden sus datos', () => {
    assert.equal(sinPedirDatos('Claro 🌸 Te cuento cómo es. ¿Me compartes tu nombre completo y tu documento?', 'X'), 'Claro 🌸 Te cuento cómo es.');
    assert.equal(sinPedirDatos('Necesito tus apellidos y tu edad.', 'Listo, quedó anotado 🌸'), 'Listo, quedó anotado 🌸');
    assert.equal(sinPedirDatos('Ya registré tu edad.', 'X'), 'Ya registré tu edad.');
  });
});

describe('Rev. · 9. fuera de Colombia', () => {
  it('reconoce que vive fuera y cambia el 123 por el número de emergencias del país donde está', () => {
    assert.ok(estaEnElExterior(normalizar('Hola, vivo en Madrid y me hice un relleno')));
    assert.ok(estaEnElExterior(normalizar('estoy fuera del país')));
    assert.ok(estaEnElExterior(normalizar('I live in Miami')) && estaEnElExterior(normalizar("i'm outside Colombia")));
    assert.ok(!estaEnElExterior(normalizar('vivo en Ibagué')));
    assert.equal(sinNumeroDeColombia('ve a urgencias o llama al 123.'), 've a urgencias o llama al número de emergencias del país donde estás.');
    assert.equal(sinNumeroDeColombia('vaya a urgencias o llame al 123.'), 'vaya a urgencias o llame al número de emergencias del país donde está.');
  });

  // (noche): también el texto de crisis (antes conservaba el 123 y la Línea 106, que solo son de Colombia).
  it('crisis fuera de Colombia: ni el 123 ni la Línea 106 en ningún texto fijo (los tres tonos, el respaldo y el inglés)', () => {
    for (const t of [TEXTO_RIESGO_VITAL, textoRiesgoVital('formal'), textoRiesgoVital('personalizado'), respaldoCrisis('calido'), respaldoCrisis('formal'), respaldoCrisis('personalizado'), TEXTO_RIESGO_VITAL_EN]) {
      const fuera = sinLineasDeColombia(t);
      assert.doesNotMatch(fuera, /\b123\b|\b106\b|gratis y a cualquier hora|free and at any time/, fuera);
      assert.match(fuera, /emergencias del país donde|emergency number of the country/, fuera);
      assert.match(fuera, /salud mental del país donde|mental health helpline of the country/, fuera);
    }
    assert.equal(
      sinLineasDeColombia(TEXTO_RIESGO_VITAL),
      'Gracias por contármelo. Si estás en peligro ahora, llama al número de emergencias del país donde estás. Para hablar ya con un profesional, busca la línea de ayuda en salud mental del país donde estás.',
    );
  });

  it('la red del motor: «me quiero morir» desde Madrid sin las líneas de Colombia; desde Colombia, con el 123 y la Línea 106', () => {
    const actual: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };
    const contexto = { cuentaId: 'c1', persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000f2', nombre: 'Persona Ejemplo', nueva: false }, recurrente: false, ajustes: { tono: 'calido', costoAsesoriaCop: 300_000, textoIdentificacion: '' }, servicios: [], referente: null, pausa: { global: false, cuenta: false, canal: false } } as ContextoAgente;
    const fuera = decidir('vivo en Madrid y ya no quiero vivir, me quiero morir', 'pending', actual, contexto);
    assert.equal(fuera.motivo, 'riesgo_vital');
    assert.doesNotMatch(fuera.respuesta ?? '', /\b123\b|\b106\b/);
    assert.match(fuera.respuesta ?? '', /emergencias del país donde estás/);
    const aca = decidir('ya no quiero vivir, me quiero morir', 'pending', actual, contexto);
    assert.match(aca.respuesta ?? '', /\b123\b/);
    assert.match(aca.respuesta ?? '', /Línea 106/);
  });

  it('con el cerebro: la crisis de quien dijo antes que vive fuera sale sin el 123 ni la Línea 106; en Colombia, con ellas', async () => {
    const crisis = (t: string) => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'crisis', tema: 'sensible' }));
    const c = conversacion();
    await c.turno('Hola, vivo en Madrid', [texto(JSON.stringify({ texto: 'Hola 🌸 ¿En qué te ayudo?', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'otro' }))]);
    const fuera = await c.turno('ya no quiero seguir viviendo', [crisis('Lamento mucho que te sientas así 🤍 Estoy aquí contigo. Llama al 123 o a la Línea 106.')]);
    assert.doesNotMatch(fuera.r!.texto, /\b123\b|\b106\b/, fuera.r!.texto);
    assert.match(fuera.r!.texto, /emergencias del país donde/);
    assert.ok(fuera.r!.flags.includes('cerebro:emergencias_del_exterior'));
    const aca = await conversacion().turno('ya no quiero seguir viviendo', [crisis('Lamento mucho que te sientas así 🤍 Estoy aquí contigo.')]);
    assert.match(aca.r!.texto, /\b123\b/);
    assert.match(aca.r!.texto, /Línea 106/);
  });
});

describe('Rev. · 5. insistir en el precio', () => {
  it('pasa sin datos si insiste en el precio o acepta; «lo voy a pensar» o pedir otro ensayo no la pasan', async () => {
    const { insisteDeVerdad } = await import('../src/cerebro/herramientas');
    for (const t of ['es que 300 mil solo por la asesoria es mucho', 'si porfa', 'quiero hablar con una asesora', 'pero un aproximado']) assert.ok(insisteDeVerdad(normalizar(t)), t);
    for (const t of ['mmm bueno lo voy a pensar', 'bueno entonces hazme un resumen de la revolucion francesa']) assert.ok(!insisteDeVerdad(normalizar(t)), t);
    const c = conversacion({ exigirDatos: true });
    const t = await c.turno('mmm bueno lo voy a pensar', [herramienta(['pasar_a_asesora', { motivo: 'insiste', resumen: 'insiste en el precio' }]), json('Claro, tómate tu tiempo 🌸', { tema: 'precio' })], SIN_PRIMER);
    assert.equal(resultadoDe(t.modelo.vistas, 'pasar_a_asesora')!['ok'], false);
    assert.equal(t.r!.escalar, false);
  });
});
