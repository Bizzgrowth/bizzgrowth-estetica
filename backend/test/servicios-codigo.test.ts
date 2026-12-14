import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorConflicto, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Servicios sin código en el panel. La columna
 * `servicios.codigo` sigue siendo NOT NULL y única por cuenta, y otros
 * módulos la leen, así que el backend:
 * - al crear sin código, genera `PROC0001`, `PROC0002`… por cuenta (solo letras y
 *   números, como pide el catálogo del agente);
 * - al editar sin código, conserva el que había;
 * - con código explícito, lo usa y respeta la unicidad como antes.
 * Con PostgreSQL real (PGlite) y las migraciones del migrador.
 */

let pg: PGlite;

type Base = ReturnType<typeof baseConTransaccion>;

function crm(db: Base = baseConTransaccion(pg)): CasosCrm {
  return new CasosCrm(db as never, cifradorTransparente as never, { hash: (t: string) => t } as never, new Auditor(db as never));
}

function cuerpo(nombre: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    nombre,
    categoria: 'Aplicaciones',
    descripcionPublica: 'Descripción de prueba del servicio.',
    precioReferenciaCop: 0,
    requiereAsesoria: true,
    activo: true,
    ...extra,
  };
}

async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const usuarioId = await crearUsuario(pg, cuentaId, 'Admin Prueba');
  return { cuentaId, ctx: contextoDe(cuentaId, usuarioId, 'user', 'Admin Prueba') };
}

async function codigoEnBase(id: string): Promise<string> {
  const resultado = await pg.query<{ codigo: string }>(`SELECT codigo FROM servicios WHERE id = $1`, [id]);
  return resultado.rows[0]?.codigo ?? '';
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('Servicios · código generado al crear', () => {
  it('crear sin código genera PROC0001, PROC0002… correlativos por cuenta', async () => {
    const { ctx } = await escenario();
    const primero = await crm().guardarServicio(ctx, cuerpo('Servicio de ejemplo'));
    const segundo = await crm().guardarServicio(ctx, cuerpo('Servicio J'));
    const tercero = await crm().guardarServicio(ctx, cuerpo('Limpieza general', { codigo: '' }));

    assert.equal(primero.codigo, 'PROC0001');
    assert.match(primero.codigo, /^[A-Z0-9]{2,30}$/, 'el formato que admite el catálogo del agente');
    assert.equal(segundo.codigo, 'PROC0002');
    assert.equal(tercero.codigo, 'PROC0003');
    assert.equal(primero.nombre, 'Servicio de ejemplo');
    assert.equal(await codigoEnBase(segundo.id), 'PROC0002');
  });

  it('cada cuenta lleva su propia numeración', async () => {
    const a = await escenario();
    const b = await escenario();
    await crm().guardarServicio(a.ctx, cuerpo('Uno'));
    await crm().guardarServicio(a.ctx, cuerpo('Dos'));
    const deB = await crm().guardarServicio(b.ctx, cuerpo('Uno'));
    assert.equal(deB.codigo, 'PROC0001');
  });

  it('los códigos escritos a mano no cuentan; sigue tras el mayor PROCnnnn de la cuenta', async () => {
    const { ctx } = await escenario();
    await crm().guardarServicio(ctx, cuerpo('Manual', { codigo: 'pln' }));
    await crm().guardarServicio(ctx, cuerpo('Importado', { codigo: 'PROC0041' }));
    const nuevo = await crm().guardarServicio(ctx, cuerpo('Nuevo'));
    assert.equal(nuevo.codigo, 'PROC0042');
  });

  it('si otra alta se lleva el mismo número a la vez, reintenta con el siguiente', async () => {
    const { ctx } = await escenario();
    await crm().guardarServicio(ctx, cuerpo('Primero'));
    // La primera vez que se pregunta por el último número se contesta como si
    // no hubiera ninguno: el INSERT con PROC0001 choca, igual que en una carrera.
    const base = baseConTransaccion(pg);
    let engano = true;
    const db: Base = {
      ...base,
      async query(texto: string, params: unknown[] = []) {
        if (engano && texto.includes('MAX(CAST(SUBSTRING(codigo')) {
          engano = false;
          return { rows: [{ ultimo: 0 }], rowCount: 1 };
        }
        return base.query(texto, params);
      },
    };
    const segundo = await crm(db).guardarServicio(ctx, cuerpo('Segundo'));
    assert.equal(engano, false);
    assert.equal(segundo.codigo, 'PROC0002');
  });
});

describe('Servicios · editar sin código', () => {
  it('conserva el código que tenía', async () => {
    const { ctx } = await escenario();
    const creado = await crm().guardarServicio(ctx, cuerpo('Servicio H químico'));
    const editado = await crm().guardarServicio(ctx, cuerpo('Servicio H químico suave', { activo: false }), creado.id);

    assert.equal(editado.id, creado.id);
    assert.equal(editado.codigo, creado.codigo);
    assert.equal(editado.nombre, 'Servicio H químico suave');
    assert.equal(editado.activo, false);
    assert.equal(await codigoEnBase(creado.id), 'PROC0001');
  });

  it('con código explícito lo cambia, como antes', async () => {
    const { ctx } = await escenario();
    const creado = await crm().guardarServicio(ctx, cuerpo('Plan'));
    const editado = await crm().guardarServicio(ctx, cuerpo('Plan', { codigo: 'pln' }), creado.id);
    assert.equal(editado.codigo, 'PLN');
  });
});

describe('Servicios · unicidad del código', () => {
  it('un código explícito repetido en la misma cuenta es un conflicto (al crear y al editar)', async () => {
    const { ctx } = await escenario();
    await crm().guardarServicio(ctx, cuerpo('Plan', { codigo: 'PLN' }));
    await assert.rejects(crm().guardarServicio(ctx, cuerpo('Otro plan', { codigo: 'pln' })), ErrorConflicto);

    const generado = await crm().guardarServicio(ctx, cuerpo('Premium'));
    await assert.rejects(crm().guardarServicio(ctx, cuerpo('Premium', { codigo: 'PLN' }), generado.id), ErrorConflicto);
    assert.equal(await codigoEnBase(generado.id), generado.codigo);
  });

  it('un código generado no pisa uno explícito con el mismo valor: salta al siguiente', async () => {
    const { ctx } = await escenario();
    await crm().guardarServicio(ctx, cuerpo('Importado', { codigo: 'PROC0001' }));
    const nuevo = await crm().guardarServicio(ctx, cuerpo('Nuevo'));
    assert.equal(nuevo.codigo, 'PROC0002');
  });

  it('un código explícito mal escrito se sigue rechazando', async () => {
    const { ctx } = await escenario();
    await assert.rejects(crm().guardarServicio(ctx, cuerpo('Raro', { codigo: 'T' })), ErrorValidacion);
    await assert.rejects(crm().guardarServicio(ctx, cuerpo('Raro', { codigo: 'con espacio' })), ErrorValidacion);
    // Con guion tampoco: el catálogo del agente solo admite letras y números.
    await assert.rejects(crm().guardarServicio(ctx, cuerpo('Raro', { codigo: 'PROC-0007' })), ErrorValidacion);
  });
});
