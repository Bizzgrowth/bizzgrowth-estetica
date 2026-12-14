/**
 * R15 (producción, con el modelo real): «cuánto cuesta el plan integral» → «pero dime un aproximado, cuánto
 * vale» → «necesito saber el precio ya», y las tres respuestas repitieron «el valor sale de la asesoría» con un cupo, sin
 * ofrecerle nunca una asesora. (9a09fd0f) lo pasaba con el modelo simulado porque el guion marcaba `insiste`; el modelo
 * real (DeepSeek, medido en local contra /interno/ia/probar) clasificó los tres mensajes como tema «precio» y no marcó
 * `insiste` ni `ofreceAsesora` en ninguno (no estaban en el JSON de ejemplo del FORMATO).
 *
 * El arreglo: el código cuenta la insistencia con hechos (tema «precio» que declara el modelo en dos turnos seguidos, con el
 * mismo servicio, y la respuesta no da ninguna cifra salvo la asesoría), el ESTADO se lo dice al modelo antes, y el
 * FORMATO trae `ofreceAsesora` e `insiste` en su JSON de ejemplo. Aquí el modelo FALSO hace lo que hizo el real: nunca marca
 * `insiste`. Sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FORMATO_RESPUESTA } from '../src/cerebro/afirmaciones';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { conversacion, crmFalso, herramienta, texto } from './cerebro-herramientas-apoyo';

const ASESORIA = { tipo: 'precio', valor: '$300.000', fuente: 'INSTRUCCIONES' };
/** Como el modelo real: tema «precio», sin `insiste` (y sin `ofreceAsesora` salvo que se le pase). */
const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo =>
  texto(JSON.stringify({ texto: t, afirmaciones: [ASESORIA], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'precio', ...extra }));
const correcciones = (m: MensajeModelo[]) => m.filter((x) => x.role === 'system' && String(x.content).startsWith('[Revisión del sistema')).map((x) => String(x.content));
const estadoDe = (m: MensajeModelo[]) => String(m.find((x) => x.role === 'system' && String(x.content).startsWith('ESTADO'))?.content ?? '');
const PROMESA = /te (escrib|contact|llam)|se (comunica|pone en contacto)|revisa(n)? .*contigo/i;

const FICHAS: Record<string, { nombre: string; resumen: string; precioDecible: string | null }> = {
  'plan integral': { nombre: 'Plan integral', resumen: 'Servicio de configuración avanzada. El valor lo define el profesional en la asesoría.', precioDecible: null },
  'plan premium': { nombre: 'Plan premium', resumen: 'Servicio de uso frecuente.', precioDecible: null },
};
function crmCon(precioPlanC: string | null = null) {
  return Object.assign(crmFalso(), {
    agenteCatalogoBuscar: async (q: { consulta?: string } | string) => {
      const consulta = (typeof q === 'string' ? q : (q?.consulta ?? '')).toLowerCase();
      const ficha = consulta.includes('plan c') ? { ...FICHAS['plan integral']!, precioDecible: precioPlanC } : FICHAS['plan premium']!;
      return { resultados: [ficha], siPreguntanPor: [] };
    },
  });
}

// (03-DECISIONES.md punto 2 y la línea del ESTADO de `ya-dicho.ts`): el valor de la asesoría
// ya dicho no se repite: «Si vuelve a pedir el precio de un servicio, dile en una frase que lo define el profesional en
// la asesoría, sin repetir el valor ni las condiciones». Por eso, desde la 2.ª respuesta, el modelo falso ya no repite
// «$300.000» (si lo repitiera, la comprobación suave `repite_lo_dicho` pediría otra reescritura, que no es lo que se prueba
// aquí). Lo que se prueba sigue igual: la insistencia, la oferta de una persona y el traspaso.
const PRIMERA = 'El precio del plan integral sale de la asesoría: el asesor revisa cuánta piel hay que retirar. La asesoría cuesta $300.000 y se abona al total. ¿Te gustaría agendarla?';

describe('R15: insiste en el precio de un servicio que no se publica (modelo que no marca `insiste`)', () => {
  it('el JSON de ejemplo del FORMATO trae `ofreceAsesora` e `insiste` (el modelo real omitía los que no estaban)', () => {
    assert.match(FORMATO_RESPUESTA, /"ofreceAsesora":false,"insiste":false/);
  });

  it('la conversación de producción: la 2.ª petición ofrece una asesora en esa misma respuesta y la 3.ª la pasa', async () => {
    const conv = conversacion({ crm: crmCon() });
    const t1 = await conv.turno('cuanto cuesta el plan integral', [herramienta(['buscar_servicio', { consulta: 'plan integral' }]), json(PRIMERA)]);
    assert.equal(t1.modelo.vistas.length, 2, 'la primera vez no se exige nada');
    assert.doesNotMatch(t1.r!.texto, /asesora/);

    // Segunda petición: el ESTADO ya se lo advierte; si el modelo responde como en producción (sin oferta), el código lo
    // corrige y la respuesta que sale ofrece la asesora.
    let estado2 = '';
    let vista2: MensajeModelo[] = [];
    const t2 = await conv.turno('pero dime un aproximado, cuanto vale', [
      (m) => {
        estado2 = estadoDe(m);
        return json('Entiendo, pero no manejo precios aproximados de plan integral: el valor lo define el profesional en la asesoría.');
      },
      (m) => {
        vista2 = m;
        return json('No tengo un aproximado: el precio del plan integral lo define el profesional en la asesoría. Si quieres, te paso con una asesora del equipo.', { ofreceAsesora: true });
      },
    ]);
    // (134, «Si insiste en un precio»): se le ofrece hablarlo con una persona del equipo, sin anunciarle un traspaso.
    assert.match(estado2, /en su mensaje anterior pidió un precio que no le diste: si vuelve a pedirlo, .*puede hablarlo con una persona del equipo, sin anunciarle un traspaso.*\(ofreceAsesora: true\)/);
    assert.ok(correcciones(vista2).some((c) => /puede hablarlo con una persona del equipo[\s\S]*ofreceAsesora: true/.test(c)), correcciones(vista2).join('\n'));
    assert.match(t2.r!.texto, /asesora/);
    assert.ok(t2.r!.flags.includes('cerebro:verificacion=insiste_sin_asesora'), t2.r!.flags.join(','));
    assert.equal(t2.r!.escalar, false);

    // Tercera: insiste otra vez (sin `insiste` ni tema «persona»): el código exige pasar_a_asesora.
    let estado3 = '';
    let vista3: MensajeModelo[] = [];
    const t3 = await conv.turno('necesito saber el precio ya', [
      (m) => {
        estado3 = estadoDe(m);
        return json('No tengo un precio para darte: lo define el profesional en la asesoría.');
      },
      (m) => {
        vista3 = m;
        return herramienta(['pasar_a_asesora', { motivo: 'pide_persona', resumen: 'Insiste en el precio del plan integral (no publicado).' }]);
      },
      json('Entiendo. Tu pedido quedó para el equipo; mientras tanto sigo aquí para lo que necesites.'),
    ]);
    assert.match(estado3, /le ofreciste pasarla con una asesora/);
    assert.ok(correcciones(vista3).some((c) => /llama pasar_a_asesora/.test(c)), correcciones(vista3).join('\n'));
    assert.equal(t3.r!.escalar, true);
    assert.match(t3.r!.nota ?? '', /precio del plan integral/);
    assert.doesNotMatch(t3.r!.texto, PROMESA, t3.r!.texto);
  });

  it('si en la segunda ya la ofrece por su cuenta (como el modelo real con el ESTADO), sale sin corrección', async () => {
    const conv = conversacion({ crm: crmCon() });
    await conv.turno('cuanto cuesta el plan integral', [herramienta(['buscar_servicio', { consulta: 'plan integral' }]), json(PRIMERA)]);
    const t2 = await conv.turno('pero dime un aproximado', [json('No tengo un aproximado; lo define el profesional en la asesoría. Si quieres, te paso con una asesora.', { ofreceAsesora: true })]);
    assert.equal(t2.modelo.vistas.length, 1);
    assert.match(t2.r!.texto, /asesora/);
  });

  it('con un precio que sí se puede decir (precioDecible) no hay insistencia', async () => {
    const conv = conversacion({ crm: crmCon('$4.500.000') });
    await conv.turno('cuanto cuesta el plan integral', [
      herramienta(['buscar_servicio', { consulta: 'plan integral' }]),
      json('El plan integral cuesta $4.500.000; la asesoría, $300.000.', { afirmaciones: [ASESORIA, { tipo: 'precio', valor: '$4.500.000', fuente: 'buscar_servicio' }] }),
    ]);
    const t2 = await conv.turno('y no hay descuento?', [json('Ese es el valor publicado. ¿Te muestro los cupos de la asesoría?')]);
    assert.equal(t2.modelo.vistas.length, 1);
  });

  it('turnos no seguidos (pregunta otra cosa en medio) no son insistir', async () => {
    const conv = conversacion({ crm: crmCon() });
    await conv.turno('cuanto cuesta el plan integral', [herramienta(['buscar_servicio', { consulta: 'plan integral' }]), json(PRIMERA)]);
    await conv.turno('donde quedan?', [json('Estamos en el centro de la ciudad.', { tema: 'informacion', afirmaciones: [] })]);
    const t3 = await conv.turno('y cuanto vale el plan integral?', [json('El precio lo define el profesional en la asesoría.')]);
    assert.equal(t3.modelo.vistas.length, 1);
  });
});
