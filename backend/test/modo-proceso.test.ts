import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { Configuracion } from '../src/nucleo/configuracion';
import { Migrador } from '../src/nucleo/migrador';

/**
 * La API y el worker son la misma imagen arrancada en dos modos (ADR-018).
 *
 * Lo que se fija aquí: (1) sin declarar nada, el proceso se comporta como antes
 * de la separación; (2) un valor mal escrito detiene el arranque en vez de caer
 * en `todo`, que pondría a consumir las colas a dos procesos; (3) el worker no
 * migra, porque las migraciones no llevan bloqueo y dos procesos arrancando a
 * la vez aplicarían la misma.
 */

const MINIMAS: Record<string, string> = {
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/d',
  JWT_SECRETO: 'secreto-de-prueba-largo',
  CIFRADO_CLAVE: 'a'.repeat(64),
  HMAC_CLAVE: 'b'.repeat(64),
};

let previo: NodeJS.ProcessEnv;

beforeEach(() => {
  previo = { ...process.env };
  delete process.env.MODO_PROCESO;
  Object.assign(process.env, MINIMAS);
});

afterEach(() => {
  process.env = previo;
});

describe('modo de proceso', () => {
  it('sin MODO_PROCESO hace las dos cosas, como antes de separar el worker', () => {
    assert.equal(new Configuracion().modoProceso, 'todo');
  });

  it('acepta api y worker, sin importar mayúsculas ni espacios', () => {
    process.env.MODO_PROCESO = ' API ';
    assert.equal(new Configuracion().modoProceso, 'api');
    process.env.MODO_PROCESO = 'worker';
    assert.equal(new Configuracion().modoProceso, 'worker');
  });

  it('un valor mal escrito detiene el arranque', () => {
    process.env.MODO_PROCESO = 'workers';
    assert.throws(() => new Configuracion(), /MODO_PROCESO/);
  });
});

describe('migraciones según el modo', () => {
  /** Base falsa que anota cada consulta: si el worker migrara, aparecerían aquí. */
  function baseQueAnota(): { consultas: string[]; query: (sql: string) => Promise<{ rowCount: number; rows: unknown[] }> } {
    const consultas: string[] = [];
    return {
      consultas,
      query: async (sql: string) => {
        consultas.push(sql);
        return { rowCount: 0, rows: [] };
      },
    };
  }

  it('el worker no toca la base al arrancar', async () => {
    process.env.MODO_PROCESO = 'worker';
    const db = baseQueAnota();
    const migrador = new Migrador(db as never, {} as never, new Configuracion());
    await migrador.onModuleInit();
    assert.deepEqual(db.consultas, []);
  });

  it('la API sí empieza a migrar', async () => {
    process.env.MODO_PROCESO = 'api';
    const db = baseQueAnota();
    const migrador = new Migrador(db as never, {} as never, new Configuracion());
    // La base falsa no tiene los .sql ni la semilla: basta con ver que intenta
    // crear la tabla de control antes de fallar.
    await migrador.onModuleInit().catch(() => undefined);
    assert.match(db.consultas[0] ?? '', /schema_migraciones/);
  });
});
