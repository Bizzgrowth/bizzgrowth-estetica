import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosKillSwitch } from '../src/modulos/supervision/casos-kill-switch';
import { contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * `GET /api/agente/estado` para la línea del asistente en «Supervisión»: encendido o apagado, desde cuándo y
 * quién lo cambió. Datos inventados, PostgreSQL real (PGlite) con el migrador.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

const colas = { pausadas: async () => ({}) };
const casos = () => new CasosKillSwitch(comoBaseDatos(pg) as never, colas as never, null as never, null as never);

async function corte(
  cuentaId: string,
  activadoPor: string,
  activadoEn: string,
  reanudado?: { por: string; en: string },
): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO cortes_agente (id, cuenta_id, alcance, motivo, es_simulacro, duracion_ms, activado_por, activado_en,
                                reanudado_por, reanudado_en, motivo_reanudacion)
     VALUES ($1, $2, 'cuenta', '[EJEMPLO] Respuestas raras en WhatsApp', false, 80, $3, $4, $5, $6, $7)`,
    [id, cuentaId, activadoPor, activadoEn, reanudado?.por ?? null, reanudado?.en ?? null, reanudado ? '[EJEMPLO] Resuelto' : null],
  );
  return id;
}

describe('Supervisión · estado del asistente con quién y desde cuándo', () => {
  it('nunca apagado: sin cortes activos y sin último encendido', async () => {
    const cuentaId = await crearCuenta(pg);
    const usuarioId = await crearUsuario(pg, cuentaId, '[EJEMPLO] Dirección', ['ADMIN']);

    const estado = await casos().estado(contextoDe(cuentaId, usuarioId));

    assert.deepEqual(estado.cortesActivos, []);
    assert.equal(estado.ultimoEncendido, null);
  });

  it('apagado: el corte activo dice quién lo apagó', async () => {
    const cuentaId = await crearCuenta(pg);
    const ana = await crearUsuario(pg, cuentaId, '[EJEMPLO] Ana Dirección', ['ADMIN']);
    const id = await corte(cuentaId, ana, '2026-11-18T14:00:00.000Z');

    const estado = await casos().estado(contextoDe(cuentaId, ana));

    assert.equal(estado.cortesActivos.length, 1);
    assert.equal(estado.cortesActivos[0]!.id, id);
    assert.equal(estado.cortesActivos[0]!.activadoPor, '[EJEMPLO] Ana Dirección');
    assert.equal(estado.cortesActivos[0]!.activadoEn, '2026-11-18T14:00:00.000Z');
  });

  it('encendido de nuevo: el último encendido es el más reciente, con su nombre, y no hay corte activo', async () => {
    const cuentaId = await crearCuenta(pg);
    const ana = await crearUsuario(pg, cuentaId, '[EJEMPLO] Ana Dirección', ['ADMIN']);
    const luis = await crearUsuario(pg, cuentaId, '[EJEMPLO] Luis Administración', ['ADMIN']);
    await corte(cuentaId, ana, '2026-11-10T14:00:00.000Z', { por: ana, en: '2026-11-10T15:00:00.000Z' });
    await corte(cuentaId, ana, '2026-11-17T14:00:00.000Z', { por: luis, en: '2026-11-17T16:30:00.000Z' });

    const estado = await casos().estado(contextoDe(cuentaId, ana));

    assert.deepEqual(estado.cortesActivos, []);
    assert.deepEqual(estado.ultimoEncendido, { en: '2026-11-17T16:30:00.000Z', por: '[EJEMPLO] Luis Administración' });
  });

  it('no mezcla cuentas: el encendido de otro negocio no aparece', async () => {
    const otra = await crearCuenta(pg);
    const otraPersona = await crearUsuario(pg, otra, '[EJEMPLO] Otro negocio', ['ADMIN']);
    await corte(otra, otraPersona, '2026-11-17T14:00:00.000Z', { por: otraPersona, en: '2026-11-18T09:00:00.000Z' });
    const cuentaId = await crearCuenta(pg);
    const usuarioId = await crearUsuario(pg, cuentaId, '[EJEMPLO] Dirección', ['ADMIN']);

    const estado = await casos().estado(contextoDe(cuentaId, usuarioId));

    assert.equal(estado.ultimoEncendido, null);
  });
});
