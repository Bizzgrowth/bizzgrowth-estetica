import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it, mock } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { sembrarScoring } from '../src/modulos/scoring/criterios-iniciales';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, cifradorTransparente, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Correcciones (alta/media) de la auditoría independiente de P2:
 * el recálculo automático por cambios del sincronizador de Chatwoot debe
 * acotarse a los leads afectados (no recorrer ni reenrutar TODA la cuenta
 * en cada cambio) y agrupar varios avisos seguidos en una sola corrida,
 * respetando un intervalo mínimo entre corridas.
 *
 * Se prueba `CasosScoring` directo, con un sincronizador y un routing
 * falsos (solo interesa cuántas veces y con qué `telefonosHash` se llama),
 * pero con PostgreSQL real (PGlite) para el propio recálculo: así se ve si
 * de verdad solo tocó los leads afectados y no el resto de la cuenta.
 */

let pg: PGlite;
let cuentaId: string;
let leadAfectado: string;
let leadNoAfectado: string;
const HASH_AFECTADO = 'hash-del-telefono-que-cambio';
const HASH_NO_USADO = 'hash-de-un-telefono-que-no-cambio';

async function lead(nombre: string, telefono: string, hash: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
     VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo','whatsapp')`,
    [id, cuentaId, nombre, telefono, hash],
  );
  return id;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  await crearUsuario(pg, cuentaId, 'Responsable del CRM');
  await sembrarScoring(baseConTransaccion(pg) as never, cuentaId);
  leadAfectado = await lead('Lead afectado', '+573000000001', HASH_AFECTADO);
  leadNoAfectado = await lead('Lead no afectado', '+573000000002', HASH_NO_USADO);
});

after(async () => {
  await pg.close();
});

describe('CasosScoring · recálculo automático acotado a lo que cambió (correcciones de la auditoría de P2)', () => {
  it('dos avisos seguidos del sincronizador producen una sola corrida, y solo tocan los leads de esos teléfonos', async () => {
    process.env.RECALCULO_AUTOMATICO_INTERVALO_MIN = '1';
    let avisoCapturado: ((hashes: ReadonlySet<string>) => void) | null = null;
    const sincFalso = {
      todas: () => [],
      alCambiar: (oyente: (hashes: ReadonlySet<string>) => void) => {
        avisoCapturado = oyente;
      },
    };
    const llamadasReenrutar: (readonly string[] | undefined)[] = [];
    const routingFalso = {
      reenrutarCuenta: async (_cuentaId: string, hashes?: readonly string[]) => {
        llamadasReenrutar.push(hashes);
        return { enrutados: 0, sinRouting: 0 };
      },
    };

    const db = baseConTransaccion(pg);
    const scoring = new CasosScoring(
      db as never,
      cifradorTransparente as never,
      new Auditor(db as never),
      sincFalso as never,
      routingFalso as never,
    );
    scoring.onModuleInit();
    assert.ok(avisoCapturado, 'CasosScoring debió suscribirse a los cambios del sincronizador en onModuleInit');

    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      // Dos avisos seguidos, antes de que corra el temporizador: deben agruparse.
      avisoCapturado!(new Set([HASH_AFECTADO]));
      avisoCapturado!(new Set([HASH_AFECTADO]));

      mock.timers.tick(60_000); // el intervalo mínimo configurado arriba (1 min).

      // El temporizador ya disparó la corrida (asíncrona, con DB real): se
      // espera a que termine sin usar temporizadores falsos (setImmediate
      // queda real porque solo se mockeó `setTimeout`).
      for (let intento = 0; intento < 100 && llamadasReenrutar.length === 0; intento++) {
        await new Promise(resolve => setImmediate(resolve));
      }
    } finally {
      mock.timers.reset();
      delete process.env.RECALCULO_AUTOMATICO_INTERVALO_MIN;
    }

    assert.equal(llamadasReenrutar.length, 1, 'dos avisos seguidos deben producir UNA sola corrida');
    assert.deepEqual([...(llamadasReenrutar[0] ?? [])], [HASH_AFECTADO]);

    const scores = await pg.query<{ lead_id: string }>(`SELECT lead_id FROM lead_scores`);
    assert.deepEqual(
      scores.rows.map(fila => fila.lead_id),
      [leadAfectado],
      'solo el lead del teléfono que cambió se recalculó; el otro lead de la cuenta no se tocó',
    );
    assert.equal(
      (await pg.query(`SELECT 1 FROM lead_scores WHERE lead_id = $1`, [leadNoAfectado])).rowCount,
      0,
    );
  });

  function armar(db: unknown = baseConTransaccion(pg)) {
    let aviso: ((hashes: ReadonlySet<string>) => void) | null = null;
    const llamadas: (readonly string[] | undefined)[] = [];
    const scoring = new CasosScoring(
      db as never,
      cifradorTransparente as never,
      new Auditor(db as never),
      { todas: () => [], alCambiar: (o: (h: ReadonlySet<string>) => void) => { aviso = o; } } as never,
      { reenrutarCuenta: async (_c: string, h?: readonly string[]) => { llamadas.push(h); return { enrutados: 0, sinRouting: 0 }; } } as never,
    );
    scoring.onModuleInit();
    const esperar = async (n: number) => {
      for (let i = 0; i < 100 && llamadas.length < n; i++) await new Promise(r => setImmediate(r));
    };
    return { scoring, avisar: (h: string[]) => aviso!(new Set(h)), llamadas, esperar };
  }

  it('R5 · intervalo mínimo: un aviso justo después de una corrida espera a que se cumpla el intervalo', async () => {
    process.env.RECALCULO_AUTOMATICO_INTERVALO_MIN = '1';
    const { avisar, llamadas, esperar } = armar();
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      avisar([HASH_AFECTADO]);
      mock.timers.tick(0);
      await esperar(1);
      assert.equal(llamadas.length, 1, 'la primera corrida sale de inmediato');
      avisar([HASH_AFECTADO]);
      mock.timers.tick(30_000);
      await esperar(2);
      assert.equal(llamadas.length, 1, 'a mitad del intervalo de 1 min no debe correr otra vez');
      mock.timers.tick(30_000);
      await esperar(2);
      assert.equal(llamadas.length, 2, 'cumplido el intervalo, corre');
    } finally {
      mock.timers.reset();
      delete process.env.RECALCULO_AUTOMATICO_INTERVALO_MIN;
    }
  });

  it('R7 · al cerrar el módulo no queda vivo el temporizador del recálculo automático', async () => {
    const { scoring, avisar, llamadas, esperar } = armar();
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      avisar([HASH_AFECTADO]);
      scoring.onModuleDestroy();
      avisar([HASH_AFECTADO]);
      mock.timers.tick(10 * 60_000);
      await esperar(1);
    } finally {
      mock.timers.reset();
    }
    assert.equal(llamadas.length, 0, 'tras onModuleDestroy no debe correr ningún recálculo');
  });

  it('R7 · un fallo del recálculo automático no deja una promesa rechazada sin capturar', async () => {
    const sinCapturar: unknown[] = [];
    const oyente = (razon: unknown) => { sinCapturar.push(razon); };
    process.on('unhandledRejection', oyente);
    const { avisar } = armar({ query: async () => { throw new Error('base caída'); } });
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      avisar([HASH_AFECTADO]);
      mock.timers.tick(0);
    } finally {
      mock.timers.reset();
    }
    for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
    process.off('unhandledRejection', oyente);
    assert.deepEqual(sinCapturar, [], 'el temporizador dejó una promesa rechazada sin capturar');
  });

  it('R7 · un oyente que lanza no tira la pasada del sincronizador ni frena a los demás oyentes', async () => {
    const { SincronizadorChatwoot } = await import('../src/modulos/crm/sincronizador-chatwoot');
    const conv = { id: 1, inbox_id: 4, status: 'open', created_at: 1, updated_at: 2, last_activity_at: 2, labels: [], custom_attributes: {}, meta: { sender: { id: 1, phone_number: '+573000000001' } } };
    const lector = {
      configurado: () => true,
      bandejas: async () => [{ id: 4, name: 'WhatsApp' }],
      todasLasConversaciones: async () => [conv],
      conversacionesActualizadas: async () => [conv],
      mensajesDespuesDe: async () => ({ mensajes: [], completo: true }),
      idDelToken: async () => null,
      cuenta: () => '1',
    };
    const sinc = new SincronizadorChatwoot(lector as never, { modoProceso: 'api' } as never, { hash: (t: string) => `h-${t}` } as never);
    const recibidos: string[][] = [];
    sinc.alCambiar(() => { throw new Error('oyente roto'); });
    sinc.alCambiar(h => recibidos.push([...h]));
    const fallo = await sinc.sincronizar().then(() => null, (error: unknown) => error);
    assert.equal(fallo, null, 'la pasada no debe lanzar por un oyente roto');
    assert.equal(sinc.estado().error, null, 'un oyente roto no debe dejar la pasada en error');
    assert.deepEqual(recibidos, [['h-+573000000001']], 'el segundo oyente recibe el aviso');
  });
});
