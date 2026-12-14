import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Migrador, errorTransitorio, pausaReintento } from '../src/nucleo/migrador';

describe('migrador · arranque en frío', () => {
  it('reconoce como transitorios los fallos de una base que arranca o está saturada, y no los de SQL', () => {
    assert.equal(errorTransitorio(new Error('Query read timeout')), true);
    assert.equal(errorTransitorio(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), true);
    assert.equal(errorTransitorio(Object.assign(new Error('x'), { code: '57P03' })), true);
    assert.equal(errorTransitorio(Object.assign(new Error('syntax error'), { code: '42601' })), false);
    assert.equal(errorTransitorio('texto'), false);
  });

  it('la pausa crece y tiene tope', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 10].map(pausaReintento), [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });

  it('reintenta mientras la base no responde y sigue cuando responde', async () => {
    let llamadas = 0;
    const db = {
      query: async () => {
        llamadas++;
        if (llamadas < 3) throw new Error('Query read timeout');
        throw Object.assign(new Error('syntax error'), { code: '42601' });
      },
    };
    const m = new Migrador(db as never, {} as never, { modoProceso: 'api' } as never);
    const avisos: string[] = [];
    m.registro = { warn: (t: unknown) => void avisos.push(String(t)) };
    const pausas: number[] = [];
    m.esperar = async ms => void pausas.push(ms);
    await assert.rejects(m.onModuleInit(), /syntax error/);
    assert.deepEqual(pausas, [1000, 2000]);
    assert.equal(avisos.length, 2);
    await m.listo;
  });

  it('se rinde tras los intentos máximos', async () => {
    const db = { query: async () => { throw new Error('Query read timeout'); } };
    const m = new Migrador(db as never, {} as never, { modoProceso: 'api' } as never);
    m.registro = { warn: () => undefined };
    m.esperar = async () => undefined;
    m.intentosMaximos = 3;
    await assert.rejects(m.onModuleInit(), /Query read timeout/);
  });
});
