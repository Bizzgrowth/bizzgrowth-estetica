/**
 * R14 · caso fijo 6 («Precio», informe para el negocio): a «¿Me pueden hacer un descuento si me decido
 * hoy?» el agente respondió «Los descuentos no los manejo por aquí, eso lo revisa el equipo directamente contigo»: una
 * promesa indefinida de contacto que el negocio no ha definido. La: el agente atiende él
 * mismo y nunca promete que alguien la contactará. La prueba de `r13-sin-promesas` solo mira los textos de `src/`; esta
 * frase la escribió el modelo, y en un turno de precio no la veía el revisor.
 *
 * El modelo lo declara (`prometeContacto`) y el código no lo deja salir. Con el modelo FALSO. Sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FORMATO_RESPUESTA, leerRespuestaEstructurada } from '../src/cerebro/afirmaciones';
import type { MensajeModelo, RespuestaModelo } from '../src/llm/cliente';
import { conversacion, texto } from './cerebro-herramientas-apoyo';

const json = (t: string, extra: Record<string, unknown> = {}): RespuestaModelo => texto(JSON.stringify({ texto: t, afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'precio', ...extra }));
const correcciones = (m: MensajeModelo[]) => m.filter((x) => x.role === 'system' && String(x.content).startsWith('[Revisión del sistema')).map((x) => String(x.content));

describe('R14 · caso fijo 6: sin promesas de contacto en lo que redacta el modelo', () => {
  it('el formato pide el indicador y se lee', () => {
    assert.match(FORMATO_RESPUESTA, /true si el texto dice: .*que alguien del equipo la contactará, le escribirá o revisará algo con ella \(prometeContacto\)/);
    assert.equal(leerRespuestaEstructurada(JSON.stringify({ texto: 'x', prometeContacto: true }))?.prometeContacto, true);
  });

  // Rev.: un descuento ya no es este caso (pasa al equipo: el último de abajo). La promesa sin traspaso, con otro pedido.
  it('«las facilidades de pago… eso lo revisa el equipo directamente contigo» no sale: se corrige sin la promesa', async () => {
    const conv = conversacion();
    let vista: MensajeModelo[] = [];
    const { r } = await conv.turno('Me pueden dar facilidades de pago si me decido hoy?', [
      json('Las facilidades de pago no las manejo por aquí, eso lo revisa el equipo directamente contigo. ¿Quieres que te muestre los horarios disponibles?', { prometeContacto: true }),
      (m) => {
        vista = m;
        return json('No tengo facilidades de pago para ofrecerte: la asesoría cuesta $300.000 y se abona al servicio. ¿Quieres que te muestre los horarios disponibles?', { afirmaciones: [{ tipo: 'precio', valor: '$300.000', fuente: 'INSTRUCCIONES' }] });
      },
    ]);
    assert.ok(r);
    assert.ok(correcciones(vista).some((c) => /no está definido/.test(c)), correcciones(vista).join('\n'));
    assert.doesNotMatch(r.texto, /revisa el equipo|directamente contigo/, r.texto);
    assert.ok(r.flags.includes('cerebro:verificacion=promesa_contacto'), r.flags.join(' '));
  });

  it('decir que su pedido quedó para el equipo (un hecho) no es una promesa', async () => {
    const conv = conversacion();
    const { r, modelo } = await conv.turno('ok gracias', [json('Con gusto. Tu pedido quedó para el equipo y sigo aquí para lo que necesites.', { tema: 'otro' })]);
    assert.equal(modelo.vistas.length, 1);
    assert.match(r!.texto, /quedó para el equipo/);
  });

  // Rev. (revisión de conversaciones reales): un descuento o una promoción sin publicar pasa al equipo en ese turno
  // (nota interna, sin pedirle datos); con el traspaso hecho, que el equipo le confirma las condiciones es verdad.
  it('«¿me pueden hacer un descuento?» sin promociones publicadas: pasa al equipo y el equipo le confirma (no es una promesa vacía)', async () => {
    const conv = conversacion();
    const { r, modelo } = await conv.turno('Me pueden hacer un descuento si me decido hoy?', [
      json('Las condiciones de descuento te las confirma el equipo del negocio 🌸', { prometeContacto: true }),
    ]);
    assert.equal(modelo.vistas.length, 1, 'sin corrección: con el traspaso hecho, no es una promesa vacía');
    assert.ok(r!.escalar);
    assert.doesNotMatch(r!.texto, /\$|documento|nombre/);
  });
});
