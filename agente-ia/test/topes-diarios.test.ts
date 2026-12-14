import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { topesDeHoy } from '../src/http/controladores';
import { TOPE_TOKENS_DIA_POR_DEFECTO, SIN_TOPE, topeTokensDia } from '../src/llm/saldo';
import { TOPE_VOZ_CARACTERES_DIA_POR_DEFECTO } from '../src/nucleo/configuracion';

/**
 * 2.14 /: topes diarios reales por defecto y visibles en `/salud`.
 * Consumo real de producción (consumo_llm y consumo_voz, solo cifras): máximo 7.183.280 tokens y 15.635
 * caracteres de voz. Los topes por defecto son unas 3 veces eso.
 */
const base = (tokens: number | null, voz: number | null) => ({
  query: async () => ({ rows: [{ tokens: tokens === null ? null : String(tokens), voz: voz === null ? null : String(voz) }] }),
});

describe('2.14 / : topes diarios', () => {
  it('los valores por defecto están por encima del máximo real y no son «sin tope»', () => {
    assert.equal(TOPE_TOKENS_DIA_POR_DEFECTO, 20_000_000);
    assert.ok(TOPE_TOKENS_DIA_POR_DEFECTO > 7_183_280 * 2.5);
    assert.equal(topeTokensDia(undefined), TOPE_TOKENS_DIA_POR_DEFECTO);
    assert.equal(TOPE_VOZ_CARACTERES_DIA_POR_DEFECTO, 50_000);
    assert.ok(TOPE_VOZ_CARACTERES_DIA_POR_DEFECTO > 15_635 * 3);
  });

  it('/salud: lo gastado hoy, el porcentaje y si está cerca (80 %) o alcanzado', async () => {
    const t = await topesDeHoy(base(5_240_896, 0) as never, 20_000_000, 50_000);
    assert.deepEqual(t, {
      tokensDia: 20_000_000, tokensHoy: 5_240_896, tokensPct: 26, tokensCerca: false, tokensAlcanzado: false,
      vozCaracteresDia: 50_000, vozCaracteresHoy: 0, vozPct: 0, vozCerca: false, vozAlcanzado: false,
    });
    const cerca = await topesDeHoy(base(16_000_000, 50_000) as never, 20_000_000, 50_000);
    assert.equal(cerca.tokensCerca, true);
    assert.equal(cerca.tokensAlcanzado, false);
    assert.equal(cerca.vozAlcanzado, true);
  });

  it('sin fila de hoy cuenta 0; con «sin_tope» no hay porcentaje ni aviso', async () => {
    const t = await topesDeHoy(base(null, null) as never, SIN_TOPE, 50_000);
    assert.equal(t.tokensHoy, 0);
    assert.equal(t.tokensDia, null);
    assert.equal(t.tokensPct, null);
    assert.equal(t.tokensCerca, false);
    assert.equal(t.tokensAlcanzado, false);
  });
});
