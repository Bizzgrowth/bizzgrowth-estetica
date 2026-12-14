import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { ControladorSalud } from '../src/http/controladores';
import { Historial } from '../src/llm/historial';
import type { BaseDatos } from '../src/nucleo/base-datos';
import { cifrarCarga, descifrarCarga, esSobre } from '../src/nucleo/cifrado-cola';
import { Colas, procesarTrabajo, type TrabajoCola } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import { Rafaga } from '../src/turnos/rafaga';

/**
 * la carga de la cola de turnos va cifrada (AES-256-GCM)
 * porque la cola vive en un Redis con AOF; y /salud dice si la ráfaga y el
 * historial están activos.
 */

Logger.overrideLogger(false);

const CLAVE = randomBytes(32);
const TRABAJO = { mensajeId: '501', conversacionId: '12', texto: 'me quiero morir', telefono: '+573001112233', nombre: 'Laura Pérez', estadoChatwoot: 'pending' };

describe('la carga de la cola va cifrada', () => {
  it('el sobre no lleva el texto, el teléfono ni el nombre, y se abre con la misma clave y el mismo tipo', () => {
    const sobre = cifrarCarga('turno', TRABAJO, CLAVE);
    const crudo = JSON.stringify(sobre);
    for (const dato of ['me quiero morir', '3001112233', 'Laura', 'Pérez', '501']) assert.ok(!crudo.includes(dato), dato);
    assert.ok(esSobre(sobre));
    assert.deepEqual(descifrarCarga('turno', sobre, CLAVE), TRABAJO);
  });

  it('otra clave u otro tipo no lo abren (GCM autentica); cada sobre lleva su propio IV', () => {
    const sobre = cifrarCarga('turno', TRABAJO, CLAVE);
    assert.throws(() => descifrarCarga('turno', sobre, randomBytes(32)));
    assert.throws(() => descifrarCarga('respuesta-humana', sobre, CLAVE));
    assert.notEqual(cifrarCarga('turno', TRABAJO, CLAVE).iv, sobre.iv);
  });

  it('un trabajo en claro de antes de la se sigue procesando (solo durante el cambio de versión)', () => {
    assert.deepEqual(descifrarCarga('turno', TRABAJO, CLAVE), TRABAJO);
  });

  it('Colas sella lo que encola y el procesador lo abre antes de darlo al manejador', async () => {
    const colas = new Colas({ redisUrl: 'redis://127.0.0.1:1', claveCola: CLAVE } as unknown as Configuracion);
    const sellado = colas.sellar('turno', TRABAJO);
    assert.ok(esSobre(sellado) && !JSON.stringify(sellado).includes('me quiero morir'));
    const recibido: unknown[] = [];
    const job = { name: 'turno', data: sellado, moveToDelayed: async () => undefined } as unknown as TrabajoCola;
    await procesarTrabajo(new Map([['turno', { manejador: async (d) => recibido.push(d) }]]), job, 't', { warn: () => undefined }, (tipo, datos) => colas.abrir(tipo, datos));
    assert.deepEqual(recibido, [TRABAJO]);
  });

  it('lo que llega a la cola (Redis con AOF) es el sobre, nunca el texto', async () => {
    const colas = new Colas({ redisUrl: 'redis://127.0.0.1:1', claveCola: CLAVE } as unknown as Configuracion);
    const agregados: unknown[] = [];
    (colas as unknown as { cola: unknown }).cola = { add: async (_tipo: string, datos: unknown) => agregados.push(datos) };
    await colas.encolar('turno', TRABAJO, 'turno-501');
    assert.equal(agregados.length, 1);
    assert.ok(esSobre(agregados[0]));
    assert.ok(!JSON.stringify(agregados[0]).includes('me quiero morir'));
  });

  it('sin AGENTE_CLAVE_COLA no se encola nada en claro y la cola no arranca', () => {
    const colas = new Colas({ redisUrl: 'redis://127.0.0.1:1', claveCola: null } as unknown as Configuracion);
    assert.throws(() => colas.sellar('turno', TRABAJO), /AGENTE_CLAVE_COLA/);
    assert.throws(() => colas.onModuleInit(), /AGENTE_CLAVE_COLA/);
  });
});

describe('/salud dice si la ráfaga y el historial están activos', () => {
  it('sin Redis volátil: sano (el agente sigue atendiendo con el mensaje suelto) y memoriaVolatil inactiva con su motivo', async () => {
    const configuracion = { redisUrl: 'redis://127.0.0.1:1', redisVolatilUrl: null } as unknown as Configuracion;
    const rafaga = new Rafaga(configuracion);
    const historial = new Historial(configuracion);
    try {
      const salud = new ControladorSalud(
        { query: async () => ({ rows: [{}], rowCount: 1 }) } as unknown as BaseDatos,
        { viva: async () => true } as unknown as Colas,
        rafaga,
        historial,
      );
      const r = await salud.salud();
      assert.equal(r.estado, 'ok');
      assert.deepEqual(r.memoriaVolatil.rafaga, { activa: false, motivo: 'falta REDIS_VOLATIL_URL' });
      assert.equal(r.memoriaVolatil.historial.activa, false);
    } finally {
      await rafaga.onModuleDestroy();
      await historial.onModuleDestroy();
    }
  });
});
