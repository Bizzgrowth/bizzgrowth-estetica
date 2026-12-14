import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { Historial, MemoriaHistorial } from '../src/llm/historial';
import { Configuracion, persistenciaDeRedis } from '../src/nucleo/configuracion';
import { ComprobadorVolatil } from '../src/nucleo/memoria-volatil';
import { MemoriaRafaga, Rafaga } from '../src/turnos/rafaga';
import { redisEnMemoria, redisRafagaEnMemoria } from './apoyo';

/**
 * el texto del cliente
 * de la ráfaga (5 minutos) y el historial seudonimizado del modelo (24 h) van
 * a un Redis SIN persistencia (`redis-volatil` en docker-compose.yml),
 * no al de la cola, que guarda un AOF en disco: allí el texto quedaba hasta la
 * reescritura del AOF, no 5 minutos.
 */

Logger.overrideLogger(false);

const COMPOSE = readFileSync(join(__dirname, '..', '..', 'docker-compose.yml'), 'utf8');
const VERIFICADOR = readFileSync(join(__dirname, '..', 'despliegue', 'prueba-punta-a-punta.sh'), 'utf8');

/** El bloque de un servicio del compose (de «  nombre:» al siguiente servicio o sección). */
function servicio(nombre: string): string {
  const inicio = COMPOSE.indexOf(`\n  ${nombre}:\n`);
  assert.ok(inicio >= 0, `falta el servicio ${nombre} en docker-compose.yml`);
  const resto = COMPOSE.slice(inicio + 1);
  const fin = resto.slice(1).search(/\n {2}[a-z][\w-]*:\n|\n[a-z]/);
  return fin < 0 ? resto : resto.slice(0, fin + 1);
}

const MINIMO: Record<string, string> = {
  DATABASE_URL: 'postgres://agente@localhost/agente',
  REDIS_URL: 'redis://127.0.0.1:1',
  CHATWOOT_URL: 'http://chatwoot:3000',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_BOT_TOKEN: 'token',
  CHATWOOT_BOT_SECRETO: 'secreto',
  AGENTE_TOKEN_SERVICIO: 'x'.repeat(32),
  CRM_URL: 'http://crm-api:4000/api/interno/agente',
  // IA28: un solo modo; el modelo es obligatorio.
  LLM_URL: 'http://llm-gateway:4000',
  LLM_CLAVE: 'sk-prueba',
};
const antes = { ...process.env };
function entorno(extra: Record<string, string> = {}): void {
  for (const k of [...Object.keys(MINIMO), 'REDIS_VOLATIL_URL']) delete process.env[k];
  Object.assign(process.env, MINIMO, extra);
}
afterEach(() => {
  for (const k of [...Object.keys(MINIMO), 'REDIS_VOLATIL_URL']) delete process.env[k];
  Object.assign(process.env, antes);
});

/** El puerto al que se conecta un cliente ioredis de un proveedor (sin conectarse de verdad: nadie escucha). */
const puerto = (proveedor: object) => (proveedor as unknown as { redis: { options: { port: number } } }).redis.options.port;

describe('la ráfaga y el historial en un Redis sin persistencia', () => {
  it('docker-compose.yml declara redis-volatil sin AOF, sin RDB, sin volumen, con /data en memoria y sin puertos publicados', () => {
    const bloque = servicio('redis-volatil');
    assert.match(bloque, /"--save", ""/, 'sin RDB');
    assert.match(bloque, /"--appendonly", "no"/, 'sin AOF');
    assert.doesNotMatch(bloque, /appendonly", "yes"|volumes:/, 'sin persistencia ni volumen');
    assert.match(bloque, /tmpfs:\s*\n\s*- \/data/, '/data en memoria');
    assert.doesNotMatch(bloque, /ports:/, 'sin puertos publicados');
    assert.match(bloque, /--requirepass/);
  });

  it('la cola guarda el AOF pero no RDB', () => {
    const cola = servicio('redis');
    assert.match(cola, /"--appendonly", "yes", "--save", ""/);
  });

  it('el agente apunta REDIS_VOLATIL_URL a redis-volatil y espera a que esté sano; la cola sigue en el Redis con AOF', () => {
    const agente = servicio('agente');
    assert.match(agente, /REDIS_VOLATIL_URL: redis:\/\/:\$\{REDIS_PASSWORD\}@redis-volatil:6379/);
    assert.match(agente, /redis-volatil: \{ condition: service_healthy \}/);
    assert.match(agente, /REDIS_URL: redis:\/\/:\$\{REDIS_PASSWORD\}@redis:6379/);
    assert.match(servicio('redis'), /"--appendonly", "yes"/, 'la cola de turnos conserva su persistencia');
  });

  it('la configuración lee REDIS_VOLATIL_URL; sin ella no hay Redis volátil', () => {
    entorno({ REDIS_VOLATIL_URL: 'redis://127.0.0.1:2' });
    assert.equal(new Configuracion().redisVolatilUrl, 'redis://127.0.0.1:2');
    entorno();
    assert.equal(new Configuracion().redisVolatilUrl, null);
  });

  it('sin REDIS_VOLATIL_URL la ráfaga y el historial no escriben ni leen nada y lo dicen', async () => {
    entorno();
    const configuracion = new Configuracion();
    const rafaga = new Rafaga(configuracion);
    const historial = new Historial(configuracion);
    try {
      assert.deepEqual(rafaga.comprobador.estado, { activa: false, motivo: 'falta REDIS_VOLATIL_URL' });
      assert.equal(historial.comprobador.estado.activa, false);
      await rafaga.anotar('12', '501', 'me quiero morir', Date.now());
      assert.deepEqual(await rafaga.leer('12'), []);
      await historial.anotar('12', '501', [{ rol: 'user', texto: 'hola' }]);
      assert.deepEqual(await historial.leer('12'), []);
      assert.equal((rafaga as unknown as { redis: unknown }).redis, null, 'ninguna conexión: tampoco al Redis de la cola');
    } finally {
      await rafaga.onModuleDestroy();
      await historial.onModuleDestroy();
    }
  });

  it('una memoria inactiva no escribe nada en Redis (ráfaga e historial), aunque el cliente funcione', async () => {
    class RafagaInactiva extends MemoriaRafaga {
      protected override activa(): boolean {
        return false;
      }
    }
    class HistorialInactivo extends MemoriaHistorial {
      protected override activa(): boolean {
        return false;
      }
    }
    const redis = redisRafagaEnMemoria();
    await new RafagaInactiva(redis.cliente, { warn: () => undefined }).anotar('12', '501', 'me quiero morir', Date.now());
    assert.deepEqual(redis.contenido(), {});
    const memoria = redisEnMemoria();
    await new HistorialInactivo(memoria, { warn: () => undefined }).anotar('12', '501', [{ rol: 'user', texto: 'hola' }]);
    assert.equal(memoria.datos.size, 0);
  });

  it('con un Redis que guarda en disco (o sin comprobar), la memoria queda inactiva; solo appendonly=no y save vacío la activan', async () => {
    const falso = (appendonly: string, save: string) =>
      ({ on: () => undefined, config: async (_sub: string, clave: string) => [clave, clave === 'appendonly' ? appendonly : save] }) as unknown as ConstructorParameters<typeof ComprobadorVolatil>[0];
    const silencio = { error: () => undefined, warn: () => undefined, log: () => undefined };
    const persistente = new ComprobadorVolatil(falso('yes', ''), 'la ráfaga', silencio);
    assert.equal(persistente.estado.activa, false, 'antes de comprobar, inactiva');
    assert.equal((await persistente.comprobar()).activa, false);
    assert.match(persistente.estado.motivo, /appendonly=yes/);
    assert.equal((await new ComprobadorVolatil(falso('no', '3600 1'), 'la ráfaga', silencio).comprobar()).activa, false);
    assert.equal((await new ComprobadorVolatil(falso('no', ''), 'la ráfaga', silencio).comprobar()).activa, true);
  });

  it('la ráfaga y el historial se conectan al Redis volátil, no al de la cola', async () => {
    entorno({ REDIS_VOLATIL_URL: 'redis://127.0.0.1:2' });
    const configuracion = new Configuracion();
    const rafaga = new Rafaga(configuracion);
    const historial = new Historial(configuracion);
    try {
      assert.equal(puerto(rafaga), 2);
      assert.equal(puerto(historial), 2);
    } finally {
      await rafaga.onModuleDestroy();
      await historial.onModuleDestroy();
    }
  });

  it('juzga la persistencia de un Redis: solo appendonly=no y save vacío pasan', () => {
    assert.deepEqual(persistenciaDeRedis('no', ''), []);
    assert.deepEqual(persistenciaDeRedis('yes', ''), ['appendonly=yes']);
    assert.deepEqual(persistenciaDeRedis('no', '3600 1 300 100 60 10000'), ['save=«3600 1 300 100 60 10000»']);
    assert.equal(persistenciaDeRedis(null, null).length, 2, 'sin respuesta no se da por bueno');
  });

  it('el verificador del servidor comprueba el Redis volátil (appendonly, save, montajes y la URL del agente)', () => {
    assert.match(VERIFICADOR, /agente-ia-redis-volatil/);
    assert.match(VERIFICADOR, /\[ "\$aof" = no \] && \[ -z "\$save" \]/);
    assert.match(VERIFICADOR, /REDIS_VOLATIL_URL/);
    assert.match(VERIFICADOR, /memoriaVolatil/, 'y que /salud diga que la ráfaga está activa');
  });
});
