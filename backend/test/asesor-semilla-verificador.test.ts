import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Semilla } from '../src/nucleo/semilla';
import { baseConTransaccion, cifradorTransparente, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Sin el rol de plataforma `user`, las gestiones solo las da el rol de negocio
 * ASESOR (o SUPERVISOR). Aquí se prueba que la semilla se lo da a la asesora y
 * que el verificador de despliegue
 * (`scripts/verificar-rol-asesor.sql`) falla si nadie lo tiene.
 */

const VERIFICADOR = readFileSync(join(process.cwd(), 'scripts', 'verificar-rol-asesor.sql'), 'utf8');

const CONFIGURACION = {
  semilla: {
    ownerEmail: 'owner@semilla.local',
    ownerPassword: 'x'.repeat(12),
    adminEmail: 'admin@semilla.local',
    adminPassword: 'x'.repeat(12),
    asesoraEmail: 'asesora@semilla.local',
    asesoraPassword: 'x'.repeat(12),
    profesionalEmail: 'profesional@semilla.local',
    profesionalPassword: 'x'.repeat(12),
  },
};

describe('la semilla da ASESOR a la asesora', () => {
  let pg: PGlite;
  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    const db = baseConTransaccion(pg);
    const sellador = { hash: (texto: string) => `h-${texto}` };
    await new Semilla(db as never, { hash: async () => 'hash' } as never, cifradorTransparente as never, sellador as never, CONFIGURACION as never).aplicar();
  });
  after(async () => {
    await pg.close();
  });

  it('la asesora de la semilla tiene el rol de negocio ASESOR', async () => {
    const roles = await pg.query<{ codigo: string }>(
      `SELECT r.codigo FROM usuarios u JOIN usuario_roles ur ON ur.usuario_id = u.id JOIN roles r ON r.id = ur.rol_id
       WHERE u.email = $1`,
      [CONFIGURACION.semilla.asesoraEmail],
    );
    assert.deepEqual(roles.rows.map(f => f.codigo), ['ASESOR']);
  });

  it('el verificador pasa con la base de la semilla', async () => {
    await pg.exec(VERIFICADOR);
  });
});

describe('verificador de despliegue: alguien tiene ASESOR', () => {
  let pg: PGlite;
  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
  });
  after(async () => {
    await pg.close();
  });

  it('falla si ningún usuario activo de una cuenta activa tiene ASESOR, y pasa cuando alguien lo tiene', async () => {
    const cuentaId = await crearCuenta(pg);
    await crearUsuario(pg, cuentaId, 'Sin rol');
    await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    await assert.rejects(pg.exec(VERIFICADOR), /Ningún usuario activo tiene el rol de negocio ASESOR/);

    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    await pg.exec(VERIFICADOR);

    await pg.query(`UPDATE usuarios SET estado = 'suspendido' WHERE id = $1`, [asesora]);
    await assert.rejects(pg.exec(VERIFICADOR), /ASESOR/, 'una asesora suspendida no cuenta');

    await pg.query(`UPDATE usuarios SET estado = 'activo' WHERE id = $1`, [asesora]);
    await pg.query(`UPDATE cuentas SET estado = 'archivada' WHERE id = $1`, [cuentaId]);
    await assert.rejects(pg.exec(VERIFICADOR), /ASESOR/, 'una cuenta archivada no cuenta');
  });

  it('solo lee: no cambia nada en la base', async () => {
    const antes = await pg.query(`SELECT count(*)::int AS n FROM usuario_roles`);
    await pg.exec(VERIFICADOR).catch(() => undefined);
    const despues = await pg.query(`SELECT count(*)::int AS n FROM usuario_roles`);
    assert.deepEqual(despues.rows, antes.rows);
    assert.ok(!/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i.test(VERIFICADOR.replace(/--[^\n]*/g, '')));
  });
});
