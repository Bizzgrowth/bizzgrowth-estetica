import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { ControladorWebhook } from '../src/http/controladores';
import type { Colas } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import type { CasosTurno } from '../src/turnos/casos-turno';
import { clasificar } from '../src/turnos/evento';
import {
  claveIndiceRafaga,
  claveTextoRafaga,
  conPlazo,
  instanteMs,
  MemoriaRafaga,
  previosDeLaRafaga,
  RAFAGA_TTL_SEGUNDOS,
  type MensajeRafaga,
  type Rafaga,
} from '../src/turnos/rafaga';
import { redisRafagaEnMemoria } from './apoyo';

/**
 * Contexto de ráfaga: el webhook apunta cada entrante en el Redis
 * del agente, con caducidad de 5 minutos y solo los 3 últimos por
 * conversación; el turno los lee de ahí. Chatwoot no se los da al bot (su
 * token no puede leer mensajes: 401, medido en v4.17.1). El turno completo
 * está en casos-turno.test.ts y, contra PostgreSQL, en pglite.test.ts.
 */

Logger.overrideLogger(false);

const AHORA = Date.parse('2026-10-11T15:00:00Z');
const m = (id: number, texto: string, creadoEnMs = AHORA - (1000 - id) * 1000): MensajeRafaga => ({ id: String(id), texto, creadoEnMs });
const sinLog = { warn: () => undefined };

describe('qué mensajes forman la ráfaga', () => {
  it('los anteriores al actual, en orden y como mucho 2 (se guardan 3 con el actual)', () => {
    const mensajes = [m(996, 'dos'), m(997, 'tres'), m(995, 'uno'), m(999, 'cinco'), m(998, 'cuatro')];
    assert.deepEqual(previosDeLaRafaga(mensajes, { id: '1000', creadoEnMs: AHORA }), ['cuatro', 'cinco']);
  });

  it('no cuentan el actual, los posteriores, los vacíos ni un id repetido', () => {
    const mensajes = [m(992, '   '), m(993, 'este sí'), m(993, 'este sí'), m(1001, 'llegó después'), m(1000, 'el actual')];
    assert.deepEqual(previosDeLaRafaga(mensajes, { id: '1000', creadoEnMs: AHORA }), ['este sí']);
  });

  it('solo los de los 5 minutos anteriores al mensaje', () => {
    const mensajes = [m(990, 'hace 6 minutos', AHORA - 6 * 60_000), m(991, 'hace 4 minutos', AHORA - 4 * 60_000)];
    assert.deepEqual(previosDeLaRafaga(mensajes, { id: '1000', creadoEnMs: AHORA }), ['hace 4 minutos']);
  });

  it('un id que no es un número no rompe nada: no hay ráfaga', () => {
    assert.deepEqual(previosDeLaRafaga([m(1, 'x')], { id: 'abc', creadoEnMs: AHORA }), []);
  });

  it('la hora de Chatwoot: segundos Unix, milisegundos o ISO', () => {
    assert.equal(instanteMs(1_760_108_400), 1_760_108_400_000);
    assert.equal(instanteMs(1_760_108_400_000), 1_760_108_400_000);
    assert.equal(instanteMs('2026-10-11T15:00:00Z'), AHORA);
    assert.equal(instanteMs('1760108400'), 1_760_108_400_000);
    assert.equal(instanteMs('no es una fecha'), null);
    assert.equal(instanteMs(undefined), null);
  });

  it('una promesa que no responde se corta en el plazo', async () => {
    const inicio = Date.now();
    await assert.rejects(conPlazo(new Promise(() => undefined), 30), /sin respuesta en 30 ms/);
    // La promesa no responde nunca: que se rechace ya prueba el plazo; el reloj, solo como protección amplia.
    assert.ok(Date.now() - inicio < 5_000);
    assert.equal(await conPlazo(Promise.resolve(7), 30), 7);
  });
});

describe('lo que se guarda en Redis (minimización, protección de datos)', () => {
  it('cada texto, normalizado y recortado, en su clave con caducidad de 5 minutos; el índice, solo ids', async () => {
    const redis = redisRafagaEnMemoria();
    const r = new MemoriaRafaga(redis.cliente, sinLog);
    await r.anotar('12', '500', 'Es para mi HIJO, tiene 13 años ' + 'x'.repeat(2000), AHORA);
    const contenido = redis.contenido();
    assert.deepEqual(Object.keys(contenido).sort(), [claveIndiceRafaga('12'), claveTextoRafaga('12', '500')].sort());
    assert.deepEqual(contenido[claveIndiceRafaga('12')], ['500']);
    const guardado = JSON.parse(String(contenido[claveTextoRafaga('12', '500')])) as { t: string; en: number };
    assert.ok(guardado.t.startsWith('es para mi hijo, tiene 13 anos'), 'normalizado: sin tildes ni mayúsculas');
    assert.equal(guardado.t.length, 1000, 'como mucho 1.000 caracteres');
    assert.equal(guardado.en, AHORA);
    assert.equal(RAFAGA_TTL_SEGUNDOS, 300);
  });

  it('caduca: a los 5 minutos ya no está ni el texto ni el índice', async () => {
    const redis = redisRafagaEnMemoria();
    const r = new MemoriaRafaga(redis.cliente, sinLog);
    await r.anotar('12', '500', 'a ella le hicieron el servicio', AHORA);
    redis.pasar(299_000);
    assert.equal((await r.leer('12')).length, 1, 'a los 4:59 sigue');
    redis.pasar(1_001);
    assert.deepEqual(await r.leer('12'), []);
    assert.deepEqual(redis.contenido(), {});
  });

  it('cada texto caduca a sus 5 minutos aunque lleguen mensajes nuevos', async () => {
    const redis = redisRafagaEnMemoria();
    const r = new MemoriaRafaga(redis.cliente, sinLog);
    await r.anotar('12', '500', 'primero', AHORA);
    redis.pasar(200_000);
    await r.anotar('12', '501', 'segundo', AHORA + 200_000);
    redis.pasar(100_001);
    assert.deepEqual((await r.leer('12')).map((x) => x.texto), ['segundo']);
  });

  it('solo los 3 últimos por conversación: el texto del cuarto más viejo se borra; reentregar no duplica', async () => {
    const redis = redisRafagaEnMemoria();
    const r = new MemoriaRafaga(redis.cliente, sinLog);
    for (const [id, t] of [['500', 'uno'], ['501', 'dos'], ['501', 'dos'], ['502', 'tres'], ['503', 'cuatro']] as const) await r.anotar('12', id, t, AHORA);
    assert.deepEqual((await r.leer('12')).map((x) => x.texto), ['dos', 'tres', 'cuatro']);
    assert.equal(redis.contenido()[claveTextoRafaga('12', '500')], undefined, 'el texto del que sobra se borra, no solo el índice');
    await r.anotar('13', '600', 'otra conversación', AHORA);
    assert.deepEqual((await r.leer('13')).map((x) => x.texto), ['otra conversacion']);
  });

  it('si Redis falla, apuntar no lanza (se avisa en el log, sin el texto) y leer sí (el turno decide sin ráfaga)', async () => {
    const avisos: string[] = [];
    const r = new MemoriaRafaga(redisRafagaEnMemoria({ fallar: true }).cliente, { warn: (t: string) => avisos.push(t) });
    await r.anotar('12', '500', 'me hice el servicio y me duele', AHORA);
    assert.equal(avisos.length, 1);
    assert.ok(!avisos[0]?.includes('servicio'), 'el aviso no lleva el texto');
    await assert.rejects(r.leer('12'), /ECONNREFUSED/);
    const colgada = new MemoriaRafaga(redisRafagaEnMemoria({ colgar: true }).cliente, sinLog, 30);
    await colgada.anotar('12', '500', 'x', AHORA);
    await assert.rejects(colgada.leer('12'), /sin respuesta/);
  });
});

describe('el webhook apunta el entrante antes de encolarlo', () => {
  const secreto = 'secreto-del-bot';
  const configuracion = { chatwoot: { secretoBot: secreto } } as unknown as Configuracion;
  const firmar = (cuerpo: string) => {
    const ts = String(Math.floor(Date.now() / 1000));
    return { 'x-chatwoot-timestamp': ts, 'x-chatwoot-signature': 'sha256=' + createHmac('sha256', secreto).update(`${ts}.${cuerpo}`).digest('hex') };
  };
  function montar() {
    const orden: string[] = [];
    const redis = redisRafagaEnMemoria();
    const rafaga = new MemoriaRafaga(redis.cliente, sinLog);
    const anotar = rafaga.anotar.bind(rafaga);
    rafaga.anotar = async (...a: Parameters<MemoriaRafaga['anotar']>) => {
      orden.push('ráfaga');
      return anotar(...a);
    };
    const colas = { encolar: async () => void orden.push('cola') } as unknown as Colas;
    const controlador = new ControladorWebhook(configuracion, colas, {} as CasosTurno, rafaga as unknown as Rafaga);
    return { controlador, orden, redis, rafaga };
  }
  const evento = (cambios: Record<string, unknown>) => ({
    event: 'message_created', id: 345, content: 'Es para mi hijo', message_type: 'incoming', private: false,
    created_at: Math.floor(AHORA / 1000), conversation: { id: 12, status: 'pending' }, sender: { id: 7 }, ...cambios,
  });

  it('un entrante: primero la ráfaga, luego la cola', async () => {
    const { controlador, orden, rafaga } = montar();
    const cuerpo = JSON.stringify(evento({}));
    await controlador.recibir({ rawBody: Buffer.from(cuerpo), headers: firmar(cuerpo) }, JSON.parse(cuerpo));
    assert.deepEqual(orden, ['ráfaga', 'cola']);
    assert.deepEqual(await rafaga.leer('12'), [{ id: '345', texto: 'es para mi hijo', creadoEnMs: AHORA }]);
  });

  it('lo que no es un turno (saliente, nota, sin texto) no se apunta', async () => {
    const { controlador, orden, redis } = montar();
    for (const cambios of [{ message_type: 'outgoing' }, { private: true }, { content: '' }]) {
      const cuerpo = JSON.stringify(evento(cambios));
      await controlador.recibir({ rawBody: Buffer.from(cuerpo), headers: firmar(cuerpo) }, JSON.parse(cuerpo));
    }
    assert.ok(!orden.includes('ráfaga'));
    assert.deepEqual(redis.contenido(), {});
  });

  it('con Redis caído, el webhook sigue: la cola decide (503 si tampoco está)', async () => {
    const { controlador, orden } = montar();
    const cuerpo = JSON.stringify(evento({}));
    const fallida = new MemoriaRafaga(redisRafagaEnMemoria({ fallar: true }).cliente, sinLog);
    const c = new ControladorWebhook(configuracion, { encolar: async () => void orden.push('cola') } as unknown as Colas, {} as CasosTurno, fallida as unknown as Rafaga);
    assert.deepEqual(await c.recibir({ rawBody: Buffer.from(cuerpo), headers: firmar(cuerpo) }, JSON.parse(cuerpo)), { procesado: true, motivo: 'encolado' });
    assert.deepEqual(orden, ['cola']);
    void controlador;
  });

  it('la hora del mensaje llega en el trabajo para medir la ventana desde el mensaje y no desde el reintento', () => {
    const c = clasificar(evento({ created_at: 1_760_108_400 }));
    assert.equal(c.tipo === 'turno' && c.trabajo.creadoEn, new Date(1_760_108_400_000).toISOString());
  });
});
