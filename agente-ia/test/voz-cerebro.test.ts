/**
 * con el cerebro con herramientas no salía ninguna nota de voz (del 17 al, 0 audios de la IA con
 * 30 a 76 notas de voz de clientes al día), porque su redacción no trae `voz`. Ahora la nota sale de la respuesta final.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { redaccionDelCerebro } from '../src/cerebro/cerebro';
import { baseDeLaVoz } from '../src/turnos/casos-turno';
import { FLAG_NOTA_DE_VOZ, razonDeVoz } from '../src/voz/voz';

const RESPUESTA =
  'El plan premium relaja los músculos de la expresión y suaviza las líneas de la frente y del entrecejo. El efecto se nota entre los tres y los siete días y dura unos meses. En la asesoría el profesional revisa tu caso.';

describe('la voz con el cerebro con herramientas', () => {
  it('la redacción del cerebro no trae voz: sin el arreglo, la base quedaba en null', () => {
    const r = redaccionDelCerebro({ texto: RESPUESTA, escalar: false, marcar: false, motivo: null, nota: null, flags: [], llamadas: 1, historial: null } as never);
    assert.equal(r.voz, null);
    assert.equal(baseDeLaVoz({ propia: false, respuesta: RESPUESTA, vozModelo: r.voz ?? null }, (v) => v), null);
  });
  it('con el cerebro (propia), la base es la respuesta final y razonDeVoz la deja salir si respondió a una nota de voz', () => {
    const base = baseDeLaVoz({ propia: true, respuesta: RESPUESTA, vozModelo: null }, (v) => v);
    assert.equal(base, RESPUESTA);
    const razon = razonDeVoz({ respuesta: RESPUESTA, escalar: false, motivo: null, flags: [FLAG_NOTA_DE_VOZ], consentimiento: 'aceptado', siguienteConsentimiento: 'aceptado' } as never);
    assert.equal(razon, 'audio_cliente');
  });
  it('si escribió (sin nota de voz y sin el 50/50), sigue solo texto', () => {
    const razon = razonDeVoz({ respuesta: RESPUESTA, escalar: false, motivo: null, flags: [], consentimiento: 'aceptado', siguienteConsentimiento: 'aceptado' } as never);
    assert.equal(razon, null);
  });
  it('el camino de siempre (modelo con su voz) no cambia: usa su voz ajustada', () => {
    assert.equal(baseDeLaVoz({ propia: false, respuesta: 'texto', vozModelo: 'voz del modelo' }, (v) => `[${v}]`), '[voz del modelo]');
  });
});
