import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GuardaPrecios, MotorReglas } from '../src/motor/motor';
import { normalizar, type Turno } from '../src/motor/salida';

/**
 * Comportamiento del motor de reglas. Vinieron del CRM (backend/test/
 * dominio.test.ts) junto con el motor en la fase 3 de ADR-018: el motor vive
 * ahora solo aquí.
 */

function turno(parcial: Partial<Turno> & { texto: string }): Turno {
  return {
    textoNormalizado: normalizar(parcial.texto),
    rafagaNormalizada: parcial.rafagaNormalizada ?? normalizar(parcial.texto),
    consentimiento: parcial.consentimiento ?? 'aceptado',
    yaSePidioConsentimiento: parcial.yaSePidioConsentimiento ?? false,
    recurrente: parcial.recurrente ?? false,
    servicios: parcial.servicios ?? [
      { nombre: 'Plan premium', descripcionPublica: 'Aplicación de plan premium. Requiere asesoría previa.', precioReferenciaCop: 4_500_000 },
    ],
    costoAsesoriaCop: parcial.costoAsesoriaCop ?? 150_000,
    insistenciasPrecio: parcial.insistenciasPrecio ?? 0,
    nombreReferente: parcial.nombreReferente ?? 'El profesional',
  };
}

describe('motor de reglas', () => {
  it('no revela el precio del servicio y sí el de la asesoría', () => {
    const salida = new MotorReglas().resolver(turno({ texto: '¿cuánto vale el plan premium?' }));
    const guarda = new GuardaPrecios().filtrar(salida.texto, [4_500_000], 150_000);
    assert.equal(guarda.filtrado, false);
    assert.equal(salida.texto.includes('4500000'), false);
    assert.equal(salida.texto.includes('4.500.000'), false);
    assert.match(salida.texto, /\$150\.000/);
    assert.equal(salida.escalar, false);
  });

  it('escala un síntoma sin dar una conducta especializada', () => {
    const salida = new MotorReglas().resolver(turno({ texto: 'tengo mucho dolor y sangrado' }));
    assert.equal(salida.escalar, true);
    assert.equal(salida.motivoEscalado, 'especializado');
    assert.equal(/diagn[oó]stico|ibuprofeno|es normal/i.test(salida.texto), false);
  });

  it('si le preguntan directamente si es humano, un bot o una IA, responde con honestidad sin negarlo ni anunciar «inteligencia artificial» (el texto nuevo)', () => {
    for (const texto of ['¿eres humano?', '¿eres un bot?', '¿hablo con una persona?', '¿eres una IA?', '¿estoy hablando con un robot?']) {
      const salida = new MotorReglas().resolver(turno({ texto }));
      // el traspaso es interno: se ofrece hablar con una persona sin anunciar que se pasa la conversación.
      assert.equal(salida.texto, 'Soy el asistente virtual del negocio 🌸 Si prefieres hablar con una persona del equipo, dímelo.', texto);
      assert.doesNotMatch(salida.texto, /no soy|soy una persona|soy humana/i, texto);
      assert.equal(salida.escalar, false, texto);
    }
  });

  it('con la autorización pendiente ya no pide ACEPTO: explica el servicio', () => {
    const salida = new MotorReglas().resolver(turno({ texto: 'quiero plan premium', consentimiento: 'pendiente' }));
    assert.doesNotMatch(salida.texto, /ACEPTO/);
  });
});
