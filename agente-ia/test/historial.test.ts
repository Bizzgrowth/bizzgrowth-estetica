import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { claveHistorial, MemoriaHistorial, type EntradaHistorial } from '../src/llm/historial';
import { redisEnMemoria } from './apoyo';

/**
 * Historial corto del modelo (H9). Sin Redis local: se prueba contra un hash
 * en memoria con la misma interfaz (hgetall, hset, hdel, expire); la clave y
 * la lógica son las de producción.
 */

const par = (pregunta: string, respuesta: string): EntradaHistorial[] => [
  { rol: 'user', texto: pregunta },
  { rol: 'assistant', texto: respuesta },
];
const silencio = { warn: () => undefined };

describe('historial del modelo', () => {
  it('la clave es por conversación', () => {
    assert.equal(claveHistorial('12'), 'agente:historial:12');
  });

  it('anotar dos veces el mismo mensaje (un envío reintentado) no lo duplica', async () => {
    const redis = redisEnMemoria();
    const h = new MemoriaHistorial(redis, silencio);
    await h.anotar('12', '501', par('¿Qué es?', 'Primera redacción, nunca enviada.'), 1_000);
    await h.anotar('12', '501', par('¿Qué es?', 'La que se envió.'), 2_000);
    assert.deepEqual(await h.leer('12'), par('¿Qué es?', 'La que se envió.'));
  });

  it('devuelve los turnos en orden y solo los 25 últimos; lo viejo se borra (A-HIST H2: antes, 4)', async () => {
    const redis = redisEnMemoria();
    const h = new MemoriaHistorial(redis, silencio);
    for (let i = 1; i <= 27; i++) await h.anotar('12', String(500 + i), par(`p${i}`, `r${i}`), i * 1_000);
    const leido = await h.leer('12');
    assert.deepEqual(leido.map((e) => e.texto).slice(0, 4), ['p3', 'r3', 'p4', 'r4']);
    assert.deepEqual(leido.map((e) => e.texto).slice(-2), ['p27', 'r27']);
    assert.equal(leido.length, 50);
    assert.equal(redis.datos.get('agente:historial:12')?.size, 25, 'no crece con la conversación');
    assert.equal(redis.ttl.get('agente:historial:12'), 24 * 3600, 'caduca a las 24 h');
  });

  it('si Redis falla, se sigue sin historial y sin lanzar', async () => {
    const roto = {
      hgetall: () => Promise.reject(new Error('caído')),
      hset: () => Promise.reject(new Error('caído')),
      hdel: () => Promise.reject(new Error('caído')),
      expire: () => Promise.reject(new Error('caído')),
    };
    const avisos: string[] = [];
    const h = new MemoriaHistorial(roto, { warn: (m: string) => avisos.push(m) });
    assert.deepEqual(await h.leer('12'), []);
    await h.anotar('12', '501', par('a', 'b'));
    assert.equal(avisos.length, 1);
  });

  it('un campo ilegible se ignora', async () => {
    const redis = redisEnMemoria();
    await redis.hset('agente:historial:12', '500', '{roto');
    const h = new MemoriaHistorial(redis, silencio);
    await h.anotar('12', '501', par('a', 'b'), 1);
    assert.deepEqual((await h.leer('12')).map((e) => e.texto), ['a', 'b']);
  });
});
