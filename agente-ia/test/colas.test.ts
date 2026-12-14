import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DelayedError } from 'bullmq';
import { EsperarTurno, procesarTrabajo, type Manejador, type TrabajoCola } from '../src/nucleo/colas';

/**
 * El procesador de la cola sin Redis: un turno que tiene que esperar al
 * anterior de su conversación se aplaza sin gastar un intento (N6).
 */

const silencio = { warn: () => undefined };

function trabajoFalso(name = 'turno') {
  const aplazados: { hasta: number; token: string | undefined }[] = [];
  const job = {
    name,
    data: { mensajeId: '1' },
    async moveToDelayed(hasta: number, token?: string) {
      aplazados.push({ hasta, token });
    },
  } as unknown as TrabajoCola;
  return { job, aplazados };
}

const con = (manejador: Manejador) => new Map([['turno', { manejador }]]);

describe('procesador de la cola de turnos', () => {
  it('EsperarTurno aplaza el trabajo y lanza DelayedError (BullMQ no lo cuenta como intento fallido)', async () => {
    const { job, aplazados } = trabajoFalso();
    const antes = Date.now();
    await assert.rejects(
      procesarTrabajo(con(async () => { throw new EsperarTurno(1_500, 'anterior en curso'); }), job, 'token-1', silencio),
      DelayedError,
    );
    assert.equal(aplazados.length, 1);
    assert.equal(aplazados[0]?.token, 'token-1');
    assert.ok((aplazados[0]?.hasta ?? 0) >= antes + 1_500);
  });

  it('cualquier otro error sigue el camino de los reintentos', async () => {
    const { job, aplazados } = trabajoFalso();
    await assert.rejects(procesarTrabajo(con(async () => { throw new Error('CRM caído'); }), job, 'token-1', silencio), /CRM caído/);
    assert.equal(aplazados.length, 0);
  });

  it('devuelve lo del manejador; sin manejador se descarta sin reintentar', async () => {
    assert.deepEqual(await procesarTrabajo(con(async () => ({ estado: 'enviado' })), trabajoFalso().job, 't', silencio), { estado: 'enviado' });
    assert.deepEqual(await procesarTrabajo(con(async () => 1), trabajoFalso('otro').job, 't', silencio), { ignorado: true });
  });
});
