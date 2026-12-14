import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosPanelEjecutivo } from '../src/modulos/supervision/casos-panel-ejecutivo';
import { contextoDe, crearCuenta, crearLead, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * `GET /api/ejecutivo/resumen` (Indicadores): solo los números que el
 * Dashboard no tiene, cada uno con su fórmula. Los leads, el embudo, la
 * conversión, el SLA de primera respuesta, los clientes y las citas tienen su
 * única fuente en el Dashboard (`GET /api/panel/metricas`); aquí no se repiten
 * ni se calculan. Datos inventados, PostgreSQL real (PGlite) con
 * el migrador.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

const casos = () => new CasosPanelEjecutivo(comoBaseDatos(pg) as never, null as never, null as never);

/** Una orden emitida con dos ítems de 100.000: uno ejecutado y otro no. */
async function ordenEmitida(cuentaId: string): Promise<void> {
  const clienteId = await crearCliente(pg, cuentaId);
  const servicioId = await crearServicio(pg, cuentaId, 'Plan de prueba');
  const ordenId = randomUUID();
  await pg.query(
    `INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, estado, emitida_en) VALUES ($1, $2, $3, 'emitida', now() - interval '3 days')`,
    [ordenId, cuentaId, clienteId],
  );
  for (const ejecutado of [true, false]) {
    await pg.query(
      `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, precio_unitario_cop, ejecutado)
       VALUES ($1, $2, $3, 'Sesión [EJEMPLO]', 100000, $4)`,
      [randomUUID(), ordenId, servicioId, ejecutado],
    );
  }
}

describe('Indicadores · no repiten el Dashboard', () => {
  it('sin leads, primera respuesta, minutos ni asistencia: solo los seguimientos y la cartera', async () => {
    const cuentaId = await crearCuenta(pg);
    const usuarioId = await crearUsuario(pg, cuentaId, '[EJEMPLO] Gerencia', ['ADMIN']);
    await crearLead(pg, cuentaId);
    await crearLead(pg, cuentaId, await crearCliente(pg, cuentaId));
    await ordenEmitida(cuentaId);

    const panel = await casos().resumen(contextoDe(cuentaId, usuarioId));

    assert.equal('embudo' in panel, false);
    assert.deepEqual(
      panel.kpis.map(kpi => kpi.codigo),
      ['seguimientos_pendientes', 'seguimientos_escalados', 'seguimientos_vencidos', 'cartera_pendiente'],
    );
    for (const kpi of panel.kpis) assert.ok(kpi.formula.length > 0, `${kpi.codigo} lleva su fórmula`);
    assert.equal(panel.incluyeValores, true);
    assert.equal(panel.kpis.find(kpi => kpi.codigo === 'cartera_pendiente')?.valor, 100000, 'solo el ítem sin ejecutar de la orden emitida');
  });

  it('sin permiso para ver importes, la cartera no viaja', async () => {
    const cuentaId = await crearCuenta(pg);
    const usuarioId = await crearUsuario(pg, cuentaId, '[EJEMPLO] Sin órdenes');
    await ordenEmitida(cuentaId);

    const panel = await casos().resumen(contextoDe(cuentaId, usuarioId));

    assert.equal(panel.incluyeValores, false);
    assert.deepEqual(
      panel.kpis.map(kpi => kpi.codigo),
      ['seguimientos_pendientes', 'seguimientos_escalados', 'seguimientos_vencidos'],
    );
  });
});
