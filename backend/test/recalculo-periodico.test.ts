import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { CasosRouting } from '../src/modulos/scoring/casos-routing';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { sembrarScoring } from '../src/modulos/scoring/criterios-iniciales';
import {
  CADA_MS,
  conCandadoRecalculo,
  INTERRUPTOR_RECALCULO_PERIODICO,
  interruptorRecalculoPeriodico,
  PRIMERA_ESPERA_MS,
  TrabajoRecalculoPeriodico,
} from '../src/modulos/scoring/recalculo-periodico';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, cifradorTransparente, crearCuenta, crearProfesional, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Recálculo periódico del puntaje (sustituye al botón «Recalcular» del
 * Pipeline). Lo que se prueba:
 * - el trabajo recalcula de verdad (PostgreSQL real con PGlite y el
 *   `CasosScoring` real) y suelta el candado al terminar;
 * - el candado de PostgreSQL impide dos recálculos completos a la vez entre
 *   instancias (PGlite es una sola sesión y los advisory locks son reentrantes
 *   dentro de una sesión, así que la competencia entre sesiones se simula con
 *   un candado compartido que responde como PostgreSQL);
 * - si ya hay una vuelta corriendo en el proceso, no se lanza otra, tampoco
 *   desde el temporizador;
 * - con el interruptor apagado (el valor por defecto desde la corrección del
 *   PR #1) no hace nada;
 * - un lead cuyo profesional y servicio no cambian no se reescribe (su
 *   `actualizado_en` no se mueve).
 * Todos los datos son inventados.
 */

/** El trabajo solo corre con el interruptor en «encendido» (vacío = apagado). */
const ENCENDIDO = { [INTERRUPTOR_RECALCULO_PERIODICO]: 'encendido' };

const SIN_CHATWOOT = { estado: () => ({ configurado: false, ultimaSincronizacion: null }) };

/** Espera a que se cumpla una condición dejando correr las promesas pendientes (setImmediate es real). */
async function esperarA(condicion: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condicion(); i++) await new Promise(resolve => setImmediate(resolve));
}

/** Una promesa que se resuelve desde fuera: deja «colgado» un recálculo el tiempo que la prueba quiera. */
function diferida(): { promesa: Promise<void>; soltar: () => void } {
  let soltar: () => void = () => undefined;
  const promesa = new Promise<void>(resolve => {
    soltar = resolve;
  });
  return { promesa, soltar };
}

/**
 * Un candado de sesión compartido por varias «conexiones», con la semántica de
 * `pg_try_advisory_lock` / `pg_advisory_unlock` entre sesiones distintas.
 */
function candadoCompartido(opciones: { falloAlSoltar?: boolean } = {}) {
  let dueno: number | null = null;
  let sesiones = 0;
  const eventos: string[] = [];
  const pool = {
    async connect() {
      const sesion = ++sesiones;
      eventos.push('conectada');
      return {
        async query(texto: string) {
          if (texto.includes('pg_try_advisory_lock')) {
            if (dueno === null || dueno === sesion) {
              dueno = sesion;
              return { rows: [{ tomado: true }], rowCount: 1 };
            }
            return { rows: [{ tomado: false }], rowCount: 1 };
          }
          if (texto.includes('pg_advisory_unlock')) {
            if (opciones.falloAlSoltar) throw new Error('conexión caída');
            if (dueno === sesion) dueno = null;
            eventos.push('soltado');
            return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
          }
          throw new Error(`consulta inesperada en la conexión del candado: ${texto}`);
        },
        release(destruir?: boolean) {
          eventos.push(destruir ? 'destruida' : 'devuelta');
        },
      };
    },
  };
  return { pool, eventos, tomado: () => dueno !== null };
}

/** Un `CasosScoring` falso: cuenta las llamadas y, si se pide, se queda colgado hasta `soltar()`. */
function scoringFalso(opciones: { colgado?: Promise<void>; falla?: Error } = {}) {
  const cuentas: string[] = [];
  return {
    cuentas,
    async recalcular(contexto: { cuentaId: string | null }) {
      cuentas.push(contexto.cuentaId ?? '');
      if (opciones.colgado) await opciones.colgado;
      if (opciones.falla) throw opciones.falla;
      return { recalculados: 3 };
    },
  };
}

const CUENTA_FALSA = '11111111-1111-4111-8111-111111111111';

function trabajoFalso(
  pool: ReturnType<typeof candadoCompartido>['pool'],
  scoring: ReturnType<typeof scoringFalso>,
  extras: { modoProceso?: string; sincronizador?: unknown } = {},
) {
  const db = { query: async () => ({ rows: [{ id: CUENTA_FALSA }], rowCount: 1 }), pool };
  return new TrabajoRecalculoPeriodico(
    db as never,
    { modoProceso: extras.modoProceso ?? 'todo' } as never,
    scoring as never,
    (extras.sincronizador ?? SIN_CHATWOOT) as never,
  );
}

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

describe('Recálculo periódico · recalcula con PostgreSQL real', () => {
  let pg: PGlite;
  let cuentaId: string;
  let leadId: string;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    await crearUsuario(pg, cuentaId, 'Responsable de prueba');
    await sembrarScoring(baseConTransaccion(pg) as never, cuentaId);
    leadId = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
       VALUES ($1,$2,'Lead de prueba','+573000000000','hash-de-prueba','whatsapp','nuevo','whatsapp')`,
      [leadId, cuentaId],
    );
  });

  after(async () => {
    await pg.close();
  });

  it('una vuelta puntúa los leads abiertos, reenruta la cuenta entera (como el botón) y suelta el candado', async () => {
    const reenrutadas: { cuentaId: string; hashes: readonly string[] | undefined }[] = [];
    const base = baseConTransaccion(pg);
    const scoring = new CasosScoring(
      base as never,
      cifradorTransparente as never,
      new Auditor(base as never),
      { todas: () => [], alCambiar: () => undefined } as never,
      {
        reenrutarCuenta: async (id: string, hashes?: readonly string[]) => {
          reenrutadas.push({ cuentaId: id, hashes });
          return { enrutados: 0, sinRouting: 0 };
        },
      } as never,
    );
    // El pool del candado sobre la misma sesión de PGlite: ejecuta el SQL real de pg_try_advisory_lock.
    const pool = {
      async connect() {
        return {
          async query(texto: string, params: unknown[] = []) {
            const r = await pg.query(texto, params);
            return { rows: r.rows as any[], rowCount: r.rows.length };
          },
          release: () => undefined,
        };
      },
    };
    const trabajo = new TrabajoRecalculoPeriodico(
      { ...base, pool } as never,
      { modoProceso: 'todo' } as never,
      scoring as never,
      SIN_CHATWOOT as never,
    );

    const resultado = await trabajo.vuelta(ENCENDIDO);

    assert.equal(resultado.estado, 'hecha');
    assert.equal(resultado.fallidas, 0);
    assert.ok(resultado.recalculados >= 1, 'debió recalcular al menos el lead de prueba');
    const puntaje = await pg.query<{ nivel: string }>(`SELECT nivel FROM lead_scores WHERE lead_id = $1`, [leadId]);
    assert.equal(puntaje.rows.length, 1, 'el lead quedó puntuado');
    assert.ok(
      reenrutadas.some(r => r.cuentaId === cuentaId && r.hashes === undefined),
      'reenruta toda la cuenta, igual que el botón con un administrador',
    );
    const candados = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'`);
    assert.equal(candados.rows[0]?.n, 0, 'el candado de PostgreSQL quedó suelto al terminar');
  });
});

describe('Recálculo periódico · solo escribe en el lead lo que cambia (PostgreSQL real)', () => {
  let pg: PGlite;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
  });

  after(async () => {
    await pg.close();
  });

  it('reenruta solo el lead cuyo profesional cambia; el que no cambia conserva su actualizado_en', async () => {
    const cuentaId = await crearCuenta(pg);
    await crearUsuario(pg, cuentaId, 'Responsable de prueba');
    const base = baseConTransaccion(pg);
    await sembrarScoring(base as never, cuentaId);
    const profesionalA = await crearProfesional(pg, cuentaId, '[EJEMPLO] Marcos');
    const otra = await crearProfesional(pg, cuentaId, '[EJEMPLO] Profesional Otra');
    const servicio = randomUUID();
    await pg.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, activo)
       VALUES ($1, $2, 'PRUEBA-RUTA', 'Servicio de prueba (inventado)', 'prueba', 'Inventado para la prueba', true)`,
      [servicio, cuentaId],
    );
    const fila = randomUUID();
    await pg.query(`INSERT INTO matriz_routing (id, cuenta_id, servicio_id, profesional_id, prioridad) VALUES ($1, $2, $3, $4, 1)`, [
      fila,
      cuentaId,
      servicio,
      profesionalA,
    ]);
    const lead = async (telefono: string, preferido: string | null) => {
      const id = randomUUID();
      await pg.query(
        `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, servicio_interes_id, profesional_preferido_id)
         VALUES ($1, $2, '[EJEMPLO] Lead', $3, $4, 'whatsapp', 'nuevo', $5, $6)`,
        [id, cuentaId, telefono, `hash-${id}`, servicio, preferido],
      );
      return id;
    };
    // Uno sigue la matriz; el otro tiene preferencia fija por «otra» (no cambia aunque cambie la matriz).
    const porMatriz = await lead('+573000000101', null);
    const conPreferencia = await lead('+573000000102', otra);

    const routing = new CasosRouting(base as never, cifradorTransparente as never, new Auditor(base as never));
    const scoring = new CasosScoring(
      base as never,
      cifradorTransparente as never,
      new Auditor(base as never),
      { todas: () => [], alCambiar: () => undefined } as never,
      routing,
    );
    const pool = {
      async connect() {
        return {
          async query(texto: string, params: unknown[] = []) {
            const r = await pg.query(texto, params);
            return { rows: r.rows as any[], rowCount: r.rows.length };
          },
          release: () => undefined,
        };
      },
    };
    const trabajo = new TrabajoRecalculoPeriodico({ ...base, pool } as never, { modoProceso: 'todo' } as never, scoring as never, SIN_CHATWOOT as never);
    const estado = async (id: string) =>
      (
        await pg.query<{ profesional_asignado_id: string | null; actualizado_en: Date }>(
          `SELECT profesional_asignado_id, actualizado_en FROM leads WHERE id = $1`,
          [id],
        )
      ).rows[0]!;

    // Primera vuelta: los dos reciben profesional (cambian de NULL a algo).
    assert.equal((await trabajo.vuelta(ENCENDIDO)).estado, 'hecha');
    const primeroMatriz = await estado(porMatriz);
    const primeroPreferencia = await estado(conPreferencia);
    assert.equal(primeroMatriz.profesional_asignado_id, profesionalA);
    assert.equal(primeroPreferencia.profesional_asignado_id, otra);

    // Se marca un actualizado_en viejo para ver si la vuelta lo mueve (now() es el mismo dentro de una transacción de PGlite).
    const viejo = '2026-01-01T00:00:00.000Z';
    await pg.query(`ALTER TABLE leads DISABLE TRIGGER leads_touch`);
    await pg.query(`UPDATE leads SET actualizado_en = $2 WHERE id = ANY($1::uuid[])`, [[porMatriz, conPreferencia], viejo]);
    await pg.query(`ALTER TABLE leads ENABLE TRIGGER leads_touch`);

    // Segunda vuelta sin cambios: nadie se reescribe.
    assert.equal((await trabajo.vuelta(ENCENDIDO)).estado, 'hecha');
    assert.equal(new Date((await estado(porMatriz)).actualizado_en).toISOString(), viejo, 'sin cambios: no se reescribe');
    assert.equal(new Date((await estado(conPreferencia)).actualizado_en).toISOString(), viejo, 'sin cambios: no se reescribe');

    // La matriz pasa el servicio a «otra»: solo el que sigue la matriz cambia y se reescribe.
    await pg.query(`UPDATE matriz_routing SET profesional_id = $2 WHERE id = $1`, [fila, otra]);
    assert.equal((await trabajo.vuelta(ENCENDIDO)).estado, 'hecha');
    const tercero = await estado(porMatriz);
    assert.equal(tercero.profesional_asignado_id, otra);
    assert.notEqual(new Date(tercero.actualizado_en).toISOString(), viejo, 'el que cambió sí se reescribe');
    assert.equal(new Date((await estado(conPreferencia)).actualizado_en).toISOString(), viejo, 'el de la preferencia no cambió');
  });
});

describe('Recálculo periódico · candado, vuelta en curso e interruptor', () => {
  it('el candado impide dos recálculos completos a la vez entre instancias (y frente a otro recálculo que lo tome)', async () => {
    const candado = candadoCompartido();
    const colgado = diferida();
    const scoringA = scoringFalso({ colgado: colgado.promesa });
    const scoringB = scoringFalso();
    const instanciaA = trabajoFalso(candado.pool, scoringA);
    const instanciaB = trabajoFalso(candado.pool, scoringB);

    const vueltaA = instanciaA.vuelta(ENCENDIDO);
    await esperarA(() => scoringA.cuentas.length === 1);
    assert.equal(candado.tomado(), true, 'la instancia A tiene el candado mientras recalcula');

    const resultadoB = await instanciaB.vuelta(ENCENDIDO);
    assert.equal(resultadoB.estado, 'ocupado');
    assert.equal(scoringB.cuentas.length, 0, 'la instancia B no recalculó');

    // Otro recálculo completo (p. ej. el del PATCH de criterios) que use el mismo candado tampoco entra.
    let otroCorrio = false;
    const otro = await conCandadoRecalculo({ pool: candado.pool } as never, async () => {
      otroCorrio = true;
    });
    assert.equal(otro.tomado, false);
    assert.equal(otroCorrio, false);

    colgado.soltar();
    const resultadoA = await vueltaA;
    assert.equal(resultadoA.estado, 'hecha');
    assert.equal(resultadoA.recalculados, 3);
    assert.equal(candado.tomado(), false, 'al terminar, A suelta el candado');

    const despues = await instanciaB.vuelta(ENCENDIDO);
    assert.equal(despues.estado, 'hecha', 'con el candado libre, B ya recalcula');
    assert.equal(scoringB.cuentas.length, 1);
    assert.ok(!candado.eventos.includes('destruida'), 'ninguna conexión se destruyó: todas soltaron bien');
  });

  it('si ya hay una vuelta corriendo en el proceso, no lanza otra', async () => {
    const candado = candadoCompartido();
    const colgado = diferida();
    const scoring = scoringFalso({ colgado: colgado.promesa });
    const trabajo = trabajoFalso(candado.pool, scoring);

    const primera = trabajo.vuelta(ENCENDIDO);
    const segunda = await trabajo.vuelta(ENCENDIDO);
    assert.equal(segunda.estado, 'en_curso');

    colgado.soltar();
    assert.equal((await primera).estado, 'hecha');
    assert.equal(scoring.cuentas.length, 1, 'una sola corrida');
    assert.equal(candado.eventos.filter(e => e === 'conectada').length, 1, 'la segunda ni siquiera pidió conexión');
  });

  it('el temporizador no lanza otra vuelta mientras la anterior sigue; la siguiente se programa al terminar', async () => {
    const candado = candadoCompartido();
    const colgado = diferida();
    const scoring = scoringFalso({ colgado: colgado.promesa });
    const trabajo = trabajoFalso(candado.pool, scoring);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      assert.equal(trabajo.arrancar(ENCENDIDO), true, 'encendido a propósito');
      mock.timers.tick(PRIMERA_ESPERA_MS - 1);
      await esperarA(() => false);
      assert.equal(scoring.cuentas.length, 0, 'antes de la primera espera no corre');
      mock.timers.tick(1);
      await esperarA(() => scoring.cuentas.length === 1);
      assert.equal(scoring.cuentas.length, 1);

      // La vuelta sigue colgada: pasen las horas que pasen, no arranca otra.
      mock.timers.tick(CADA_MS * 3);
      await esperarA(() => false);
      assert.equal(scoring.cuentas.length, 1, 'no se amontonan vueltas');

      colgado.soltar();
      await esperarA(() => candado.eventos.includes('devuelta'));
      await esperarA(() => false);
      mock.timers.tick(CADA_MS);
      await esperarA(() => scoring.cuentas.length === 2);
      assert.equal(scoring.cuentas.length, 2, 'una hora después de terminar, corre la siguiente');
    } finally {
      trabajo.onModuleDestroy();
    }
  });

  it('sin la variable (por defecto) se programa, pero mientras el negocio no lo encienda no pide conexión ni recalcula', async () => {
    const candado = candadoCompartido();
    const scoring = scoringFalso();
    const trabajo = trabajoFalso(candado.pool, scoring);
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      assert.equal(trabajo.arrancar({}), true, 'vacío = manda el CRM: queda programado');
      mock.timers.tick(PRIMERA_ESPERA_MS + CADA_MS * 5);
      await esperarA(() => false);
      assert.equal((await trabajo.vuelta({})).estado, 'apagado');
      assert.equal(scoring.cuentas.length, 0);
      assert.deepEqual(candado.eventos, [], 'no tocó la base');
    } finally {
      trabajo.onModuleDestroy();
    }
  });

  it('con el interruptor apagado no hace nada: ni programa, ni pide conexión, ni recalcula', async () => {
    const candado = candadoCompartido();
    const scoring = scoringFalso();
    const trabajo = trabajoFalso(candado.pool, scoring);
    const apagado = { [INTERRUPTOR_RECALCULO_PERIODICO]: 'apagado' };
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      assert.equal(trabajo.arrancar(apagado), false);
      mock.timers.tick(PRIMERA_ESPERA_MS + CADA_MS * 5);
      await esperarA(() => false);
      const resultado = await trabajo.vuelta(apagado);
      assert.equal(resultado.estado, 'apagado');
      assert.equal(scoring.cuentas.length, 0);
      assert.deepEqual(candado.eventos, [], 'no tocó la base');
    } finally {
      trabajo.onModuleDestroy();
    }
  });

  it('el interruptor: solo «encendido» enciende; vacío (por defecto) y «apagado» apagan; un valor desconocido también; el worker nunca lo programa', () => {
    assert.equal(interruptorRecalculoPeriodico({}), 'apagado', 'apagado por defecto (corrección del PR #1)');
    assert.equal(interruptorRecalculoPeriodico({ [INTERRUPTOR_RECALCULO_PERIODICO]: '' }), 'apagado');
    assert.equal(interruptorRecalculoPeriodico({ [INTERRUPTOR_RECALCULO_PERIODICO]: ' Encendido ' }), 'encendido');
    assert.equal(interruptorRecalculoPeriodico({ [INTERRUPTOR_RECALCULO_PERIODICO]: 'apagado' }), 'apagado');
    assert.equal(interruptorRecalculoPeriodico({ [INTERRUPTOR_RECALCULO_PERIODICO]: 'quizas' }), 'desconocido');

    mock.timers.enable({ apis: ['setTimeout'] });
    const candado = candadoCompartido();
    const desconocido = trabajoFalso(candado.pool, scoringFalso());
    const worker = trabajoFalso(candado.pool, scoringFalso(), { modoProceso: 'worker' });
    const api = trabajoFalso(candado.pool, scoringFalso(), { modoProceso: 'api' });
    try {
      assert.equal(desconocido.arrancar({ [INTERRUPTOR_RECALCULO_PERIODICO]: 'quizas' }), false, 'un valor mal escrito queda apagado');
      assert.equal(worker.arrancar(ENCENDIDO), false, 'el worker no tiene la foto de Chatwoot: no recalcula');
      assert.equal(api.arrancar(ENCENDIDO), true, 'la API sí, encendido');
    } finally {
      desconocido.onModuleDestroy();
      worker.onModuleDestroy();
      api.onModuleDestroy();
    }
  });

  it('si Chatwoot se lee pero aún no hay foto en este proceso, aplaza la vuelta en vez de puntuar sin WhatsApp', async () => {
    const candado = candadoCompartido();
    const scoring = scoringFalso();
    const sinFoto = { estado: () => ({ configurado: true, ultimaSincronizacion: null }) };
    const trabajo = trabajoFalso(candado.pool, scoring, { sincronizador: sinFoto });

    assert.equal((await trabajo.vuelta(ENCENDIDO)).estado, 'esperando_chatwoot');
    assert.equal(scoring.cuentas.length, 0);
    assert.deepEqual(candado.eventos, []);

    // Con la lectura de Chatwoot apagada no hay foto que esperar: corre como lo haría el botón.
    assert.equal((await trabajo.vuelta({ ...ENCENDIDO, CRM_LEER_CHATWOOT: 'apagado' })).estado, 'hecha');
    assert.equal(scoring.cuentas.length, 1);
  });

  it('una cuenta que falla no tumba la vuelta, suelta el candado y el log no lleva el mensaje del error', async () => {
    const lineas: string[] = [];
    for (const nivel of ['log', 'warn', 'error'] as const) {
      mock.method(Logger.prototype, nivel, (...args: unknown[]) => {
        lineas.push(args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
    const candado = candadoCompartido();
    const scoring = scoringFalso({ falla: new Error('Key (nombre)=(Cliente Inventada) ya existe') });
    const trabajo = trabajoFalso(candado.pool, scoring);

    const resultado = await trabajo.vuelta(ENCENDIDO);
    assert.equal(resultado.estado, 'hecha');
    assert.equal(resultado.fallidas, 1);
    assert.equal(candado.tomado(), false, 'el candado quedó suelto');
    assert.ok(candado.eventos.includes('soltado'));
    assert.ok(lineas.length > 0, 'se registró el fallo');
    assert.ok(!lineas.some(l => l.includes('Cliente Inventada')), 'el log no copia el mensaje del error');
  });

  it('si soltar el candado falla, la conexión se destruye en vez de volver al pool con el candado tomado', async () => {
    const candado = candadoCompartido({ falloAlSoltar: true });
    const resultado = await conCandadoRecalculo({ pool: candado.pool } as never, async () => 'listo');
    assert.deepEqual(resultado, { tomado: true, valor: 'listo' });
    assert.ok(candado.eventos.includes('destruida'));
    assert.ok(!candado.eventos.includes('devuelta'));
  });
});
