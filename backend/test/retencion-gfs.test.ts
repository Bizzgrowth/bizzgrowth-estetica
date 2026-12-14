import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { leerPolitica, repartirCopias, RETENCION_POR_DEFECTO } from '../src/modulos/conectores-servicios/retencion-gfs';

/**
 * la política de copias viejas de la copia externa (7 diarias, 4 semanales, 6 mensuales por defecto).
 * Pura: nombres inventados, sin red ni base.
 */

/** Un paquete por día a las 07:30 UTC (02:30 en la zona del negocio), desde `inicio` durante `dias` días, el más viejo primero. */
function paquetes(inicio: string, dias: number): string[] {
  const salida: string[] = [];
  for (let i = 0; i < dias; i++) {
    const f = new Date(Date.parse(`${inicio}T07:30:00Z`) + i * 86_400_000);
    salida.push(`${f.toISOString().slice(0, 10).replace(/-/gu, '')}T073000Z.tar.age`);
  }
  return salida;
}

describe('política de copias viejas (GFS)', () => {
  it('con 400 copias diarias deja a lo sumo 7 + 4 + 6, siempre la última, y nombra solo paquetes', () => {
    const todos = [...paquetes('2025-10-20', 400), 'prueba-conexion.txt', 'ajeno.tar.age'];
    const { conservar, borrar } = repartirCopias(todos, RETENCION_POR_DEFECTO);
    assert.ok(conservar.length <= 17 && conservar.length >= 7, `quedan ${conservar.length}`);
    const ultima = paquetes('2025-10-20', 400).at(-1)!;
    assert.ok(conservar.includes(ultima));
    assert.ok(!borrar.includes(ultima));
    assert.equal(conservar.length + borrar.length, 400, 'lo que no es un paquete no se nombra');
    assert.ok(!borrar.includes('ajeno.tar.age') && !borrar.includes('prueba-conexion.txt'));
    // Las 7 más recientes están todas.
    for (const n of paquetes('2025-10-20', 400).slice(-7)) assert.ok(conservar.includes(n), n);
  });

  it('nunca borra la última aunque la política sea mínima, no borra nada con pocas copias y valida los topes', () => {
    const tres = paquetes('2026-11-20', 3);
    assert.deepEqual(repartirCopias(tres, RETENCION_POR_DEFECTO).borrar, []);
    const minima = repartirCopias(paquetes('2026-10-01', 40), { diarias: 1, semanales: 0, mensuales: 0 });
    assert.deepEqual(minima.conservar, ['20261109T073000Z.tar.age']);
    assert.deepEqual(repartirCopias([], RETENCION_POR_DEFECTO), { conservar: [], borrar: [] });
    // 02:30 UTC es a las 21:30 en la zona del negocio: es del mismo mes que la de las 07:30 UTC.
    const lista = ['20261031T073000Z.tar.age', '20261101T023000Z.tar.age'];
    const mensual = repartirCopias(lista, { diarias: 1, semanales: 0, mensuales: 2 });
    assert.deepEqual(mensual.borrar, ['20261031T073000Z.tar.age'], 'cuenta como octubre, no como noviembre');
    assert.equal(leerPolitica({ diarias: 0 }).ok, false);
    assert.equal(leerPolitica({ diarias: 32 }).ok, false);
    assert.equal(leerPolitica({ mensuales: -1 }).ok, false);
    assert.deepEqual(leerPolitica(undefined), { ok: true, politica: RETENCION_POR_DEFECTO });
  });
});
