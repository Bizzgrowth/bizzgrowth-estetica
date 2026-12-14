import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { sqlLeadActivo } from '../src/modulos/crm/lead-activo';
import {
  estadoSla,
  porcentajeSla,
  sqlPorcentajeSla,
  slaDeLead,
  SLA_MINUTOS_POR_DEFECTO,
  UMBRALES_SLA,
  venceSlaEn,
} from '../src/modulos/scoring/motor-scoring';
import { detenerRelojSla } from '../src/modulos/scoring/reloj-sla';
import { TrabajosSla } from '../src/modulos/scoring/trabajos-sla';
import { Auditor } from '../src/nucleo/auditor';
import { crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Plan «leads y pipeline»:
 *  - T1: una sola regla del SLA en `motor-scoring.ts` (`SLA_MINUTOS_POR_DEFECTO`,
 *    `UMBRALES_SLA`, `porcentajeSla`, `venceSlaEn`), probada en los bordes
 *    49,9 / 50 / 100 / 150 % y con primera respuesta;
 *  - T2: un solo «Ya le respondí» (`detenerRelojSla`);
 *  - T10: una sola definición de «lead activo» (`sqlLeadActivo`): ni
 *    convertidos ni perdidos (decisión 3), salvo «Mostrar perdidos».
 * Las partes con base corren contra PostgreSQL real (PGlite) con el migrador
 * real. Datos inventados.
 */

const MIN = 60_000;
/** 10:00 del negocio. */
const AHORA = Date.parse('2026-10-27T15:00:00.000Z');
const SLA = 30;

const creadoHace = (minutos: number): Date => new Date(AHORA - minutos * MIN);

describe('T1 · regla única del SLA (funciones puras)', () => {
  it('valores por defecto: 30 minutos y umbrales 50 / 100 / 150 %', () => {
    assert.equal(SLA_MINUTOS_POR_DEFECTO, 30);
    assert.deepEqual(UMBRALES_SLA, { porVencer: 50, vencido: 100, critico: 150 });
  });

  it('bordes 49,9 / 50 / 100 / 150 %: el porcentaje y el estado dicen lo mismo', () => {
    const casos: [number, number, string][] = [
      [0.499 * SLA, 49.9, 'a_tiempo'],
      [0.5 * SLA, 50, 'por_vencer'],
      [0.999 * SLA, 99.9, 'por_vencer'],
      [1 * SLA, 100, 'vencido'],
      [1.499 * SLA, 149.9, 'vencido'],
      [1.5 * SLA, 150, 'critico'],
    ];
    for (const [minutos, esperado, estado] of casos) {
      const porcentaje = porcentajeSla(creadoHace(minutos), null, SLA, AHORA);
      assert.ok(porcentaje !== null, `${minutos} min`);
      assert.ok(Math.abs(porcentaje - esperado) < 1e-9, `${minutos} min → ${porcentaje} %`);
      assert.equal(estadoSla(minutos, SLA), estado, `${minutos} min`);
      assert.equal(slaDeLead(creadoHace(minutos), null, SLA, AHORA), estado, `${minutos} min`);
    }
    // Justo por debajo de cada umbral, el estado anterior.
    assert.ok(porcentajeSla(creadoHace(0.499 * SLA), null, SLA, AHORA)! < UMBRALES_SLA.porVencer);
    assert.ok(porcentajeSla(creadoHace(1.499 * SLA), null, SLA, AHORA)! < UMBRALES_SLA.critico);
  });

  it('vence a la hora de entrada más los minutos del SLA', () => {
    const creado = creadoHace(10);
    assert.equal(venceSlaEn(creado, null, SLA)?.toISOString(), new Date(creado.getTime() + SLA * MIN).toISOString());
    assert.equal(venceSlaEn(creadoHace(SLA), null, SLA)?.toISOString(), new Date(AHORA).toISOString(), 'al 100 % vence exactamente ahora');
  });

  it('con primera respuesta el reloj se detiene: sin porcentaje, sin vencimiento y a tiempo', () => {
    const creado = creadoHace(10 * SLA);
    const respondido = new Date(AHORA - 5 * MIN);
    assert.equal(porcentajeSla(creado, respondido, SLA, AHORA), null);
    assert.equal(venceSlaEn(creado, respondido, SLA), null);
    assert.equal(slaDeLead(creado, respondido, SLA, AHORA), 'a_tiempo');
  });

  it('un SLA no positivo no inventa incumplimientos y un reloj adelantado cuenta 0 %', () => {
    assert.equal(porcentajeSla(creadoHace(1000), null, 0, AHORA), null);
    assert.equal(estadoSla(1000, 0), 'a_tiempo');
    assert.equal(porcentajeSla(new Date(AHORA + 10 * MIN), null, SLA, AHORA), 0);
  });
});

describe('T10 · lead activo (fragmento SQL)', () => {
  it('sin «Mostrar perdidos» deja fuera convertidos y perdidos; con él, solo convertidos (la etapa que cierra)', () => {
    assert.ok(sqlLeadActivo('l').startsWith(`(l.estado <> 'convertido' AND l.estado <> 'perdido' AND NOT EXISTS (`));
    assert.ok(sqlLeadActivo('l', '$2::boolean').startsWith(`(l.estado <> 'convertido' AND ($2::boolean OR l.estado <> 'perdido') AND NOT EXISTS (`));
    // La etapa que cierra se lee de la posición (094); el detalle se prueba contra la base en leads-activos-por-etapa.test.ts.
    assert.match(sqlLeadActivo('l'), /la_pe\.resultado IS NOT NULL/);
    assert.match(sqlLeadActivo('l', '$2::boolean'), /la_pe\.resultado = 'perdido' AND NOT \$2::boolean/);
  });

  it('solo acepta un alias y un parámetro booleano escritos en el código', () => {
    assert.throws(() => sqlLeadActivo('l; DROP TABLE leads'));
    assert.throws(() => sqlLeadActivo('l', 'true'));
    assert.throws(() => sqlLeadActivo('l', '$2'));
  });
});

//*************************************************//
//****  Con PostgreSQL (PGlite)                 ****//
//*************************************************//

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

let secuencia = 0;

async function lead(
  cuentaId: string,
  datos: { estado?: string; minutos?: number; respondidoHaceMin?: number | null; asignadoA?: string | null } = {},
): Promise<string> {
  const id = randomUUID();
  secuencia += 1;
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, creado_en, primera_respuesta_en, asignado_a)
     VALUES ($1, $2, $3, '+573000000000', $4, 'whatsapp', $5,
             now() - make_interval(mins => $6::int),
             CASE WHEN $7::int IS NULL THEN NULL ELSE now() - make_interval(mins => $7::int) END,
             $8)`,
    [
      id,
      cuentaId,
      `Lead sintético ${secuencia} [EJEMPLO]`,
      `hash-sla-${cuentaId}-${secuencia}`,
      datos.estado ?? 'nuevo',
      datos.minutos ?? 0,
      datos.respondidoHaceMin ?? null,
      datos.asignadoA ?? null,
    ],
  );
  return id;
}

describe('T10 · lead activo contra la base', () => {
  it('el mismo fragmento filtra igual en PostgreSQL', async () => {
    const cuentaId = await crearCuenta(pg);
    const nuevo = await lead(cuentaId, { estado: 'nuevo' });
    const enAtencion = await lead(cuentaId, { estado: 'en_atencion' });
    const perdido = await lead(cuentaId, { estado: 'perdido' });
    await lead(cuentaId, { estado: 'convertido' });

    const activos = async (incluirPerdidos?: boolean): Promise<string[]> => {
      const consulta =
        incluirPerdidos === undefined
          ? await pg.query<{ id: string }>(`SELECT l.id FROM leads l WHERE l.cuenta_id = $1 AND ${sqlLeadActivo('l')}`, [cuentaId])
          : await pg.query<{ id: string }>(`SELECT l.id FROM leads l WHERE l.cuenta_id = $1 AND ${sqlLeadActivo('l', '$2::boolean')}`, [cuentaId, incluirPerdidos]);
      return consulta.rows.map(fila => fila.id).sort();
    };
    assert.deepEqual(await activos(), [nuevo, enAtencion].sort());
    assert.deepEqual(await activos(false), [nuevo, enAtencion].sort());
    assert.deepEqual(await activos(true), [nuevo, enAtencion, perdido].sort());
  });

  it('los avisos del SLA (TrabajosSla) no salen para perdidos ni convertidos, ni para lo ya respondido', async () => {
    const cuentaId = await crearCuenta(pg);
    // Sin umbrales_scoring: SLA por defecto (30 min). 200 min ≈ 667 %: los tres escalones.
    const activo = await lead(cuentaId, { estado: 'nuevo', minutos: 200 });
    await lead(cuentaId, { estado: 'perdido', minutos: 200 });
    await lead(cuentaId, { estado: 'convertido', minutos: 200 });
    await lead(cuentaId, { estado: 'nuevo', minutos: 200, respondidoHaceMin: 190 });
    // 20 min de 30 ≈ 67 %: solo el primer escalón.
    const porVencer = await lead(cuentaId, { estado: 'en_atencion', minutos: 20 });

    const db = comoBaseDatos(pg);
    const trabajos = new TrabajosSla(db as never, new Auditor(db as never));
    const primera = await trabajos.revisar(cuentaId);
    assert.equal(primera.avisos, 4);

    const avisos = await pg.query<{ lead_id: string; nivel: string }>(
      `SELECT lead_id, nivel FROM avisos_sla WHERE cuenta_id = $1 ORDER BY lead_id, nivel::int`,
      [cuentaId],
    );
    assert.deepEqual(
      avisos.rows.filter(fila => fila.lead_id === activo).map(fila => fila.nivel),
      ['50', '100', '150'],
    );
    assert.deepEqual(
      avisos.rows.filter(fila => fila.lead_id === porVencer).map(fila => fila.nivel),
      ['50'],
    );
    assert.equal(avisos.rows.length, 4, 'nada para el perdido, el convertido ni el respondido');

    // Idempotente: otra pasada no duplica.
    assert.equal((await trabajos.revisar(cuentaId)).avisos, 0);
  });
});

describe('T1 · el porcentaje del SLA en SQL', () => {
  it('sqlPorcentajeSla da lo mismo que porcentajeSla en PostgreSQL: bordes, primera respuesta, SLA 0 y reloj adelantado', async () => {
    const enSql = async (creado: Date, respondido: Date | null, sla: number): Promise<number | null> => {
      const fragmento = sqlPorcentajeSla({ creadoEn: '$1::timestamptz', primeraRespuestaEn: '$2::timestamptz', slaMinutos: '$3::numeric', ahora: '$4::timestamptz' });
      const r = await pg.query<{ p: string | null }>(`SELECT ${fragmento}::text AS p`, [creado.toISOString(), respondido?.toISOString() ?? null, sla, new Date(AHORA).toISOString()]);
      const p = r.rows[0]?.p;
      return p === null || p === undefined ? null : Number(p);
    };
    const casos: [Date, Date | null, number][] = [
      ...[0, 0.499, 0.5, 0.999, 1, 1.499, 1.5, 6.67].map((f): [Date, null, number] => [creadoHace(f * SLA), null, SLA]),
      [creadoHace(10 * SLA), new Date(AHORA - 5 * MIN), SLA],
      [creadoHace(1000), null, 0],
      [new Date(AHORA + 10 * MIN), null, SLA],
    ];
    for (const [creado, respondido, sla] of casos) {
      const esperado = porcentajeSla(creado, respondido, sla, AHORA);
      const obtenido = await enSql(creado, respondido, sla);
      if (esperado === null) assert.equal(obtenido, null, creado.toISOString());
      else assert.ok(obtenido !== null && Math.abs(obtenido - esperado) < 1e-9, `${creado.toISOString()}: ${obtenido} ≠ ${esperado}`);
    }
  });
});

describe('T2 · un solo «Ya le respondí»', () => {
  it('detiene el reloj una sola vez, asigna a quien respondió si no había asesora y no toca otra cuenta', async () => {
    const cuentaId = await crearCuenta(pg);
    const otraCuenta = await crearCuenta(pg);
    const ana = await crearUsuario(pg, cuentaId, '[EJEMPLO] Asesora Ana', ['ASESOR']);
    const bea = await crearUsuario(pg, cuentaId, '[EJEMPLO] Asesora Bea', ['ASESOR']);
    const sinAsesora = await lead(cuentaId, { minutos: 40 });
    const deBea = await lead(cuentaId, { minutos: 40, asignadoA: bea });
    const db = comoBaseDatos(pg);
    const fila = async (id: string) =>
      (await pg.query<{ primera_respuesta_en: Date | null; asignado_a: string | null }>(
        `SELECT primera_respuesta_en, asignado_a FROM leads WHERE id = $1`,
        [id],
      )).rows[0]!;

    assert.equal(await detenerRelojSla(db, sinAsesora, otraCuenta, { asignarA: ana }), false, 'otra cuenta: no cambia nada');
    assert.equal((await fila(sinAsesora)).primera_respuesta_en, null);

    assert.equal(await detenerRelojSla(db, sinAsesora, cuentaId, { asignarA: ana }), true);
    const tras = await fila(sinAsesora);
    assert.ok(tras.primera_respuesta_en);
    assert.equal(tras.asignado_a, ana);

    assert.equal(await detenerRelojSla(db, sinAsesora, cuentaId, { asignarA: bea }), false, 'la segunda vez no cambia nada');
    const otraVez = await fila(sinAsesora);
    assert.equal(otraVez.primera_respuesta_en?.getTime(), tras.primera_respuesta_en?.getTime());
    assert.equal(otraVez.asignado_a, ana);

    assert.equal(await detenerRelojSla(db, deBea, cuentaId, { asignarA: ana }), true);
    assert.equal((await fila(deBea)).asignado_a, bea, 'la asesora que ya tenía se queda');
  });

  it('la primera respuesta humana que trae el agente: guarda la hora del mensaje, no asigna asesora y no pisa una previa', async () => {
    const cuentaId = await crearCuenta(pg);
    const ana = await crearUsuario(pg, cuentaId, '[EJEMPLO] Asesora Ana', ['ASESOR']);
    const sinAsesora = await lead(cuentaId, { minutos: 40 });
    const yaRespondido = await lead(cuentaId, { minutos: 40, respondidoHaceMin: 30 });
    const db = comoBaseDatos(pg);
    const respondidoEn = new Date(Date.now() - 20 * MIN).toISOString();
    const fila = async (id: string) =>
      (await pg.query<{ primera_respuesta_en: Date | null; asignado_a: string | null }>(`SELECT primera_respuesta_en, asignado_a FROM leads WHERE id = $1`, [id])).rows[0]!;

    assert.equal(await detenerRelojSla(db, sinAsesora, cuentaId, { asignarA: null, respondidoEn }), true);
    assert.deepEqual(await fila(sinAsesora), { primera_respuesta_en: new Date(respondidoEn), asignado_a: null });

    const antes = await fila(yaRespondido);
    assert.equal(await detenerRelojSla(db, yaRespondido, cuentaId, { asignarA: null, respondidoEn }), false, 'una respuesta previa no se pisa');
    assert.deepEqual(await fila(yaRespondido), antes);
    assert.equal(await detenerRelojSla(db, sinAsesora, cuentaId, { asignarA: ana }), false, 'ya detenido: ni hora ni asesora');
    assert.equal((await fila(sinAsesora)).asignado_a, null);
  });
});
