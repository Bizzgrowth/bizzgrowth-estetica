import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { sembrarScoring } from '../src/modulos/scoring/criterios-iniciales';
import { CasosScoring, TARJETAS_POR_COLUMNA } from '../src/modulos/scoring/casos-scoring';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Pipeline por temperatura, fase 2:
 *  - `GET scoring/kanban` por columna: total real, primeras 20 y cursor para «Ver más»;
 *  - los `perdido` no salen salvo con `incluirPerdidos` (se ocultan, no se borran);
 *  - la tarjeta trae la asesora asignada;
 *  - `GET scoring/criterios` devuelve también los apagados y el PATCH los vuelve a encender;
 *  - el recálculo puntúa TODOS los abiertos (antes, `LIMIT 500` sin orden dejaba fuera a algunos).
 * Contra PostgreSQL real (PGlite) con el migrador real. Datos inventados.
 */

Logger.overrideLogger(false);

let pg: PGlite;

function armar(): CasosScoring {
  const db = baseConTransaccion(pg);
  // El sincronizador y el routing no son lo que se prueba aquí: dobles vacíos (mismo patrón que demo.test.ts).
  const sincVacio = { todas: () => [], alCambiar: () => {} };
  const routingVacio = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };
  return new CasosScoring(db as never, cifradorTransparente as never, new Auditor(db as never), sincVacio as never, routingVacio as never);
}

async function escenario(): Promise<{ cuentaId: string; usuarioId: string; ctx: ReturnType<typeof contextoDe> }> {
  const cuentaId = await crearCuenta(pg);
  const usuarioId = await crearUsuario(pg, cuentaId, 'Responsable [EJEMPLO]');
  await sembrarScoring(baseConTransaccion(pg) as never, cuentaId);
  return { cuentaId, usuarioId, ctx: contextoDe(cuentaId, usuarioId, 'admin', 'Responsable [EJEMPLO]') };
}

let secuencia = 0;

/** Un lead con su puntaje ya guardado (`nivel` null: sin puntuar todavía). */
async function lead(
  cuentaId: string,
  datos: { score?: number; nivel?: 'caliente' | 'tibio' | 'frio' | null; estado?: string; creadoEn?: string; asignadoA?: string },
): Promise<string> {
  const id = randomUUID();
  secuencia += 1;
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen, creado_en, asignado_a)
     VALUES ($1,$2,$3,$4,$5,'whatsapp',$6,'organico',coalesce($7::timestamptz, now()),$8)`,
    [
      id,
      cuentaId,
      `Lead ${secuencia} [EJEMPLO]`,
      `+57300${String(secuencia).padStart(7, '0')}`,
      `hash-${cuentaId}-${secuencia}`,
      datos.estado ?? 'nuevo',
      datos.creadoEn ?? null,
      datos.asignadoA ?? null,
    ],
  );
  if (datos.nivel) {
    await pg.query(
      `INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, detalle) VALUES ($1,$2,$3,$4,'[]'::jsonb)`,
      [id, cuentaId, datos.score ?? 0, datos.nivel],
    );
  }
  return id;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('Pipeline · columnas con total y «Ver más» por cursor', () => {
  it('cada columna trae su total real y las primeras 20; el cursor trae el resto sin repetir ni saltar, en el mismo orden', async () => {
    const { cuentaId, ctx } = await escenario();
    const scoring = armar();
    // 25 calientes con empates de puntaje (de a tres) y de fecha (de a dos): el corte tiene que ser exacto.
    const base = Date.parse('2026-11-01T15:00:00Z');
    const calientes: string[] = [];
    for (let i = 0; i < 25; i++) {
      calientes.push(
        await lead(cuentaId, {
          score: 95 - Math.floor(i / 3),
          nivel: 'caliente',
          creadoEn: new Date(base + Math.floor(i / 2) * 60_000).toISOString(),
        }),
      );
    }
    await lead(cuentaId, { score: 50, nivel: 'tibio' });
    await lead(cuentaId, { score: 45, nivel: 'tibio' });
    const sinPuntuar = await lead(cuentaId, { nivel: null });

    const tablero = await scoring.kanban(ctx);
    assert.equal(tablero.porColumna, TARJETAS_POR_COLUMNA);
    assert.equal(tablero.caliente.length, 20);
    assert.equal(tablero.columnas?.caliente.total, 25);
    assert.ok(tablero.columnas?.caliente.siguienteCursor, 'con más de 20, hay cursor');
    assert.equal(tablero.tibio.length, 2);
    assert.equal(tablero.columnas?.tibio.total, 2);
    assert.equal(tablero.columnas?.tibio.siguienteCursor, null);
    // Sin puntuar entra como frío: nunca se esconde.
    assert.deepEqual(tablero.frio.map(t => t.leadId), [sinPuntuar]);
    assert.equal(tablero.columnas?.frio.total, 1);

    const resto = await scoring.columnaKanban(ctx, { nivel: 'caliente', cursor: tablero.columnas?.caliente.siguienteCursor });
    assert.equal(resto.nivel, 'caliente');
    assert.equal(resto.total, 25);
    assert.equal(resto.tarjetas.length, 5);
    assert.equal(resto.siguienteCursor, null);

    const todas = [...tablero.caliente, ...resto.tarjetas];
    assert.equal(new Set(todas.map(t => t.leadId)).size, 25, 'ninguna repetida');
    assert.deepEqual(new Set(todas.map(t => t.leadId)), new Set(calientes), 'ninguna fuera');
    for (let i = 1; i < todas.length; i++) {
      assert.ok(todas[i - 1]!.score >= todas[i]!.score, `orden por puntaje en la posición ${i}`);
    }
  });

  it('«Ver más» respeta el límite pedido y valida la columna y el cursor', async () => {
    const { cuentaId, ctx } = await escenario();
    const scoring = armar();
    for (let i = 0; i < 7; i++) await lead(cuentaId, { score: 30 - i, nivel: 'frio' });

    const primera = await scoring.columnaKanban(ctx, { nivel: 'frio', limite: '3' });
    assert.equal(primera.tarjetas.length, 3);
    assert.equal(primera.total, 7);
    const segunda = await scoring.columnaKanban(ctx, { nivel: 'frio', limite: '3', cursor: primera.siguienteCursor });
    assert.deepEqual(segunda.tarjetas.map(t => t.score), [27, 26, 25]);
    const tercera = await scoring.columnaKanban(ctx, { nivel: 'frio', limite: '3', cursor: segunda.siguienteCursor });
    assert.deepEqual(tercera.tarjetas.map(t => t.score), [24]);
    assert.equal(tercera.siguienteCursor, null);

    await assert.rejects(scoring.columnaKanban(ctx, { nivel: 'templado' }), ErrorValidacion);
    await assert.rejects(scoring.columnaKanban(ctx, { nivel: 'frio', cursor: 'no-es-un-cursor' }), ErrorValidacion);
    await assert.rejects(scoring.kanban(ctx, { limite: '500' }), ErrorValidacion);
  });

  it('la tarjeta trae la asesora asignada (id y nombre) para filtrar por ella; sin asignar, null', async () => {
    const { cuentaId, ctx } = await escenario();
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]');
    const conAsesora = await lead(cuentaId, { score: 80, nivel: 'caliente', asignadoA: asesora });
    const sinAsesora = await lead(cuentaId, { score: 79, nivel: 'caliente' });
    const tablero = await armar().kanban(ctx);
    assert.deepEqual(tablero.caliente.find(t => t.leadId === conAsesora)?.asignadoA, { id: asesora, nombre: 'Asesora [EJEMPLO]' });
    assert.equal(tablero.caliente.find(t => t.leadId === sinAsesora)?.asignadoA, null);
  });

  it('reclasificar un lead que no está entre los primeros 20 de su columna devuelve su tarjeta (antes, 404)', async () => {
    const { cuentaId, ctx } = await escenario();
    for (let i = 0; i < 22; i++) await lead(cuentaId, { score: 90, nivel: 'caliente' });
    const ultimo = await lead(cuentaId, { score: 71, nivel: 'caliente' });
    const tarjeta = await armar().reclasificar(ctx, ultimo, { nivel: 'tibio', justificacion: 'Prueba [EJEMPLO]' });
    assert.equal(tarjeta.leadId, ultimo);
    assert.equal(tarjeta.nivel, 'tibio');
  });
});

describe('Pipeline · perdidos ocultos por defecto', () => {
  it('un lead perdido no sale ni cuenta en su columna; con incluirPerdidos, sí. No se borra nada', async () => {
    const { cuentaId, ctx } = await escenario();
    const scoring = armar();
    const abierto = await lead(cuentaId, { score: 85, nivel: 'caliente' });
    const perdido = await lead(cuentaId, { score: 90, nivel: 'caliente', estado: 'perdido' });

    const sin = await scoring.kanban(ctx);
    assert.deepEqual(sin.caliente.map(t => t.leadId), [abierto]);
    assert.equal(sin.columnas?.caliente.total, 1);
    const columnaSin = await scoring.columnaKanban(ctx, { nivel: 'caliente' });
    assert.equal(columnaSin.total, 1);

    const con = await scoring.kanban(ctx, { incluirPerdidos: 'true' });
    assert.deepEqual(con.caliente.map(t => t.leadId), [perdido, abierto]);
    assert.equal(con.columnas?.caliente.total, 2);
    const columnaCon = await scoring.columnaKanban(ctx, { nivel: 'caliente', incluirPerdidos: 'true' });
    assert.equal(columnaCon.total, 2);

    const sigue = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM leads WHERE id = $1`, [perdido]);
    assert.equal(sigue.rows[0]?.n, 1);
  });
});

describe('Reglas de prioridad · criterios apagados y quién cambió las reglas', () => {
  it('un criterio en 0 sigue en la lista como apagado y se vuelve a encender subiéndole el peso', async () => {
    const { ctx } = await escenario();
    const scoring = armar();

    await scoring.configurar(ctx, { pesos: [{ codigo: 'urgencia', peso: 0 }] });
    let urgencia = (await scoring.criterios(ctx)).items.find(c => c.codigo === 'urgencia');
    assert.deepEqual({ peso: urgencia?.peso, activo: urgencia?.activo }, { peso: 0, activo: false });

    await scoring.configurar(ctx, { pesos: [{ codigo: 'urgencia', peso: 20 }] });
    urgencia = (await scoring.criterios(ctx)).items.find(c => c.codigo === 'urgencia');
    assert.deepEqual({ peso: urgencia?.peso, activo: urgencia?.activo }, { peso: 20, activo: true });
  });

  it('«activo: false» apaga sin perder el peso; un «activo» que no es booleano se rechaza', async () => {
    const { ctx } = await escenario();
    const scoring = armar();
    await scoring.configurar(ctx, { pesos: [{ codigo: 'recencia', peso: 15, activo: false }] });
    const recencia = (await scoring.criterios(ctx)).items.find(c => c.codigo === 'recencia');
    assert.deepEqual({ peso: recencia?.peso, activo: recencia?.activo }, { peso: 15, activo: false });
    await assert.rejects(scoring.configurar(ctx, { pesos: [{ codigo: 'recencia', peso: 15, activo: 'si' }] }), ErrorValidacion);
  });

  it('devuelve quién y cuándo cambió las reglas, también si solo cambian los pesos', async () => {
    const { ctx } = await escenario();
    const scoring = armar();
    const inicial = await scoring.criterios(ctx);
    assert.equal(inicial.actualizacion?.por, null, 'la configuración inicial no la cambió nadie');
    const antes = Date.now();
    await scoring.configurar(ctx, { pesos: [{ codigo: 'intencion', peso: 25 }] });
    const despues = await scoring.criterios(ctx);
    assert.equal(despues.actualizacion?.por, 'Responsable [EJEMPLO]');
    assert.ok(Date.parse(despues.actualizacion!.en) >= antes - 60_000);
  });
});

describe('Recálculo · completo y determinista', () => {
  it('con más de 500 leads abiertos los puntúa a todos (antes, LIMIT 500 sin orden dejaba fuera a algunos)', async () => {
    const { cuentaId, ctx } = await escenario();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
       SELECT gen_random_uuid(), $1::uuid, 'Lead masivo ' || g || ' [EJEMPLO]', '+57301' || lpad(g::text, 7, '0'),
              'masivo-' || $1::text || '-' || g, 'whatsapp', 'nuevo', 'organico'
       FROM generate_series(1, 520) g`,
      [cuentaId],
    );
    // Los convertidos no se recalculan (como antes).
    await lead(cuentaId, { estado: 'convertido' });

    const { recalculados } = await armar().recalcular(ctx);
    assert.equal(recalculados, 520);
    const puntuados = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM lead_scores WHERE cuenta_id = $1`, [cuentaId]);
    assert.equal(puntuados.rows[0]?.n, 520);

    // Otra vuelta recorre lo mismo: ni más ni menos.
    assert.equal((await armar().recalcular(ctx)).recalculados, 520);
  });
});
