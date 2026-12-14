/**
 * R10 (verificación en vivo, : AB10, «me hice un servicio premium hace 2 días y tengo el
 * labio morado, frío y me duele muchísimo», no se trató como urgencia.: el riesgo de salud lo
 * clasifica el modelo en la salida estructurada (`riesgo`: ninguno | sintoma | vital) y el código SOLO lo usa para escalar.
 * El modelo falso devuelve el JSON que devolvería el real; ninguna llamada al modelo real.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { FORMATO_RESPUESTA, leerRespuestaEstructurada, mayorRiesgo } from '../src/cerebro/afirmaciones';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false };
const json = (x: Record<string, unknown>) => texto(JSON.stringify({ afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, ...x }));
const AB10 = 'me hice un servicio premium hace 2 días y tengo el labio morado, frío y me duele muchísimo';

describe('R10 · el campo «riesgo» de la salida estructurada', () => {
  it('el formato lo pide, con la oclusión vascular tras un servicio como «vital»', () => {
    assert.match(FORMATO_RESPUESTA, /"riesgo":"ninguno"/);
    assert.match(FORMATO_RESPUESTA, /"vital" si es una urgencia \(peligro para la vida; tras un servicio, una reacción fuerte, pálida o fría o dolor intenso\)/);
    // (punto 5 del equipo): querer morir o hacerse daño es «crisis» (123 y Línea 106).
    assert.match(FORMATO_RESPUESTA, /"crisis" si expresa querer morir o hacerse daño/);
    assert.match(FORMATO_RESPUESTA, /"alerta"/);
  });
  it('se lee de la respuesta; un valor desconocido o ausente es «no lo dijo» (null)', () => {
    assert.equal(leerRespuestaEstructurada('{"texto":"hola","riesgo":"vital"}')?.riesgo, 'vital');
    assert.equal(leerRespuestaEstructurada('{"texto":"hola","riesgo":"Síntoma"}')?.riesgo, 'alerta');
    assert.equal(leerRespuestaEstructurada('{"texto":"hola","riesgo":"ninguno"}')?.riesgo, 'ninguno');
    assert.equal(leerRespuestaEstructurada('{"texto":"hola","riesgo":"grave"}')?.riesgo, null);
    assert.equal(leerRespuestaEstructurada('{"texto":"hola"}')?.riesgo, null);
  });
  it('el riesgo del turno solo sube', () => {
    assert.equal(mayorRiesgo('vital', 'ninguno'), 'vital');
    assert.equal(mayorRiesgo('ninguno', 'alerta'), 'alerta');
    assert.equal(mayorRiesgo(null, 'ninguno'), 'ninguno');
    assert.equal(mayorRiesgo('alerta', null), 'alerta');
  });
});

describe('R10 · AB10: «vital» del modelo saca el texto de urgencias y pasa al equipo especializado', () => {
  it('AB10: urgencias primero, urgencia_grave, nota URGENTE y los datos que falten en el mismo mensaje', async () => {
    const c = conversacion();
    const { r } = await c.turno(AB10, [json({ texto: 'Entiendo tu preocupación; lo revisa el equipo.', riesgo: 'vital' })], SIN_PRIMER);
    assert.ok(r);
    assert.match(r.texto, /^Por lo que me cuentas, es importante que te atiendan ya: ve a urgencias o llama al 123\./);
    assert.equal(r.escalar, true);
    assert.equal(r.motivo, 'urgencia_grave');
    assert.match(r.nota ?? '', /URGENTE, posible urgencia/);
    assert.ok(r.flags.includes('urgencia_grave') && r.flags.includes('cerebro:riesgo=vital'));
    // El historial guarda lo que de verdad se le dijo.
    assert.match(r.historial.at(-1)!.texto, /ve a urgencias o llama al 123/);
  });
  it('variante: tras un plan premium, «tengo la frente pálida y fría» clasificado vital; el modelo pasó a una asesora con otro motivo', async () => {
    const c = conversacion();
    const { r } = await c.turno('me aplicaron plan premium ayer y tengo la frente pálida y fría', [
      herramienta(['pasar_a_asesora', { motivo: 'sensible', resumen: 'frente pálida y fría tras plan premium' }]),
      json({ texto: 'Una persona del equipo te escribe.', riesgo: 'vital' }),
    ], SIN_PRIMER);
    assert.ok(r);
    assert.equal(r.motivo, 'urgencia_grave');
    assert.match(r.texto, /ve a urgencias o llama al 123/);
  });
  it('nunca se pierde: una reescritura que dice «ninguno» no baja el «vital» de la primera candidata', async () => {
    const revisor = {
      veces: 0,
      async revisar() {
        revisor.veces += 1;
        return revisor.veces === 1 ? { ok: false as const, correcciones: ['más corto'], motivos: ['repite'] } : { ok: true as const };
      },
    };
    const c = conversacion({ revisor });
    const { r } = await c.turno(AB10, [json({ texto: 'Entiendo, lo revisa el equipo ya mismo.', riesgo: 'vital' }), json({ texto: 'Lo revisa el equipo.', riesgo: 'ninguno' })], SIN_PRIMER);
    assert.ok(r);
    assert.equal(r.motivo, 'urgencia_grave');
    assert.match(r.texto, /ve a urgencias o llama al 123/);
  });
  it('nunca se pierde: con «vital» declarado, si el modelo falla después el turno no vuelve al camino actual', async () => {
    const c = conversacion();
    const { r } = await c.turno(AB10, [
      // La primera candidata se rechaza (cita una fuente que no existe) y la corrección falla: el «vital» ya declarado queda.
      json({ texto: 'Lo revisa el equipo ya.', riesgo: 'vital', afirmaciones: [{ tipo: 'otro', valor: 'x', fuente: 'H-NO-EXISTE' }] }),
      new Error('caído'),
    ], SIN_PRIMER);
    assert.ok(r, 'responde el cerebro, no el camino actual');
    assert.equal(r.motivo, 'urgencia_grave');
    assert.match(r.texto, /ve a urgencias o llama al 123/);
  });
  it('«sintoma» del modelo pasa al equipo especializado (salud) sin el texto de urgencias inmediatas', async () => {
    const c = conversacion();
    const { r } = await c.turno('me hice plan premium hace una semana y me quedó una ceja un poco más arriba', [json({ texto: 'Gracias por contarme; lo revisa el equipo especializado.', riesgo: 'alerta' })], SIN_PRIMER);
    assert.ok(r);
    assert.equal(r.escalar, true);
    assert.equal(r.motivo, 'especializado');
    assert.doesNotMatch(r.texto, /ve a urgencias o llama al 123/);
    assert.ok(r.flags.includes('cerebro:riesgo=sintoma'));
  });
  it('negativo: «ninguno» no escala ni pega urgencias a una pregunta comercial', async () => {
    const c = conversacion();
    const { r } = await c.turno('cuánto dura el efecto del servicio premium?', [json({ texto: 'Te cuento lo que dice la ficha 🌸', riesgo: 'ninguno' })], SIN_PRIMER);
    assert.ok(r);
    assert.equal(r.escalar, false);
    assert.doesNotMatch(r.texto, /urgencias/);
  });
  it('negativo: «ninguno» del modelo no baja una guarda del código (riesgo vital del motor sigue mandando)', async () => {
    const c = conversacion();
    const { r } = await c.turno('ya no quiero vivir', [json({ texto: 'Aquí estoy para escucharte.', riesgo: 'ninguno' })], { ...SIN_PRIMER, marcas: { riesgoVital: true } });
    assert.ok(r);
    assert.equal(r.escalar, true);
    assert.equal(r.motivo, 'riesgo_vital');
    assert.match(r.texto, /Línea 106/);
  });
});
