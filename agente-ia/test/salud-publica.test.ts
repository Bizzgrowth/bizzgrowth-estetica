import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import { ControladorSalud } from '../src/http/controladores';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';

/**
 * (monitoreo externo): `GET /salud/publica` es lo que Caddy publica para UptimeRobot. Solo dice ok o degradado:
 * nada de la configuración que sí da `/salud` (proveedor, tokens, saldo, bandejas).
 */
function controlador(base: boolean, cola: boolean | 'rompe'): ControladorSalud {
  const db = { query: async () => (base ? { rows: [{}], rowCount: 1 } : Promise.reject(new Error('sin base'))) } as unknown as BaseDatos;
  const colas = { viva: async () => (cola === 'rompe' ? Promise.reject(new Error('sin redis')) : cola) } as unknown as Colas;
  return new ControladorSalud(db, colas, {} as never, {} as never);
}

describe('/salud/publica', () => {
  it('sano: solo estado y servicio, sin configuración', async () => {
    assert.deepEqual(await controlador(true, true).publica(), { estado: 'ok', servicio: 'agente-ia' });
  });

  it('sin base, sin cola o con la cola rompiendo: 503 degradado, sin detalles', async () => {
    for (const [base, cola] of [[false, true], [true, false], [true, 'rompe']] as const) {
      await assert.rejects(controlador(base, cola).publica(), (error: unknown) => {
        assert.ok(error instanceof ServiceUnavailableException);
        assert.deepEqual(error.getResponse(), { estado: 'degradado', servicio: 'agente-ia' });
        return true;
      });
    }
  });
});
