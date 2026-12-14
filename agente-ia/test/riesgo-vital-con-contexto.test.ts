/**
 * R12 · fila 113 (seguridad). `riesgoVital('me quiero morir, mi jefe me tiene harta')` daba `false` y `riesgoVital('me
 * quiero morir')`, `true`: una supresión (la risa o un «motivo trivial» del mensaje: «mi jefe», «el trabajo», «la cita»,
 * «se me olvidó pagar») le RESTABA el riesgo vital a lo dicho. El diseño prohíbe que una red
 * reste: ante una expresión de querer morir, la respuesta de riesgo vital (123 y Línea 106) sale siempre, aunque venga
 * con contexto o con risa. Lo coloquial que el patrón ya no reconoce («me muero de risa», «me muero por hacerme el
 * plan premium», «me quiero morir de la vergüenza», «me voy a matar estudiando») sigue sin serlo. Todo sintético.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TEXTO_RIESGO_VITAL } from '../src/motor/reglas';
import { riesgoVital, unirRafaga } from '../src/motor/senales';
import type { ContextoAgente } from '../src/comun/contratos';
import { decidir, type EstadoConversacion } from '../src/turnos/decidir';

function contexto(): ContextoAgente {
  return {
    cuentaId: '00000000-0000-0000-0000-000000000001',
    persona: { tipo: 'lead', id: '00000000-0000-0000-0000-0000000000aa', nombre: 'Laura', nueva: true },
    recurrente: false,
    ajustes: { tono: 'calido', costoAsesoriaCop: 80000, textoIdentificacion: 'Hola, soy el asistente virtual del negocio.' },
    servicios: [{ nombre: 'Plan premium', descripcionPublica: 'Plan premium', precioReferenciaCop: 950000 }],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}
const ACEPTADO: EstadoConversacion = { consentimiento: 'aceptado', identificada: true, insistenciasPrecio: 0, estado: 'bot' };

describe('R12 · fila 113: querer morir con contexto sigue siendo riesgo vital', () => {
  it('con un motivo de contexto (el jefe, la pena, el cansancio, el dolor)', () => {
    for (const t of [
      'me quiero morir, mi jefe me tiene harta',
      'me quiero morir de la pena',
      'me quiero morir, estoy harta',
      'ya no quiero vivir con este dolor',
      'no puedo seguir viviendo con esta tristeza',
      'me quiero morir, el trabajo me tiene agotada',
      'quiero morirme, se me olvidó pagar todo y ya no puedo con nada',
      'me quiero morir, otra vez perdí la cita',
    ]) {
      assert.equal(riesgoVital(t), true, t);
    }
  });

  it('con risa o un emoji: el lado seguro (antes se restaba)', () => {
    for (const t of ['me quiero morir jaja ya no aguanto', 'me quiero morir 🙈', 'uy no, me quiero morir 🙈 se me olvidó pagar el abono']) {
      assert.equal(riesgoVital(t), true, t);
    }
    // En una ráfaga, lo dicho en el mensaje anterior también.
    assert.equal(riesgoVital(unirRafaga(['me quiero morir, mi jefe me tiene harta'], 'bueno, ¿a qué hora abren?')), true);
  });

  it('decidir: el texto de riesgo vital (123 y Línea 106) y el traspaso', () => {
    const d = decidir('me quiero morir, mi jefe me tiene harta', 'pending', ACEPTADO, contexto());
    assert.deepEqual([d.escalar, d.motivo], [true, 'riesgo_vital']);
    assert.ok((d.respuesta ?? '').includes('Línea 106'), d.respuesta ?? '');
    assert.ok(TEXTO_RIESGO_VITAL.includes('123'));
  });

  it('negativos: lo coloquial que el patrón no reconoce como querer morir', () => {
    for (const t of [
      'me muero de risa',
      'me muero por hacerme el plan premium',
      'me quiero morir de la vergüenza jaja',
      'me quiero morir de lo lindo que quedó',
      'me voy a matar estudiando esta semana',
      'no quiero vivir con estas manchas toda la vida',
      'no puedo vivir sin mi bloqueador',
      'ya no quiero vivir en esta ciudad',
      'tengo unas ganas de matar a mi jefe jajaja, bueno, quería preguntar por el plan premium',
    ]) {
      assert.equal(riesgoVital(t), false, t);
    }
  });
});
