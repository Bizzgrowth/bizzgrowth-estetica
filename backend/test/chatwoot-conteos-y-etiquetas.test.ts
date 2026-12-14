import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { ConteosAtajos, leerPedidoConteos, type LlamarChatwoot } from '../src/modulos/chatwoot-botones/conteos-atajos';
import { seguirRenombres } from '../src/modulos/etiquetas/nombres-etiquetas';
import { baseConTransaccion, crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * :
 *  1. Los números de los atajos de la bandeja de Chatwoot, en una llamada al CRM: la cuenta (|P∪N| − |N|, por estado en
 *     «Todos», «sin asesora», «Sin responder» por páginas), la caché corta (compartida si no depende de quién mira) y el
 *     tope de peticiones a Chatwoot a la vez. Un pedido con otra forma no llega a Chatwoot.
 *  2. Una etiqueta renombrada en Chatwoot se renombra en las reglas del CRM (migración 154), sin tocar lo ya hecho.
 */

const cond = (c: Partial<{ pos: string[]; neg: string[]; estados: string[] | null; sinAsesora: boolean; espera: number | null; desconocida: boolean }>) => ({
  pos: [], neg: [], estados: null, sinAsesora: false, espera: null, desconocida: false, ...c,
});

/** Chatwoot de mentira: `meta` según las etiquetas pedidas; la lista por páginas de 25. */
function chatwootFalso(metas: Record<string, number>, lista: Record<string, unknown>[] = []) {
  const pedidas: string[] = [];
  let enVuelo = 0;
  let maximo = 0;
  const llamar: LlamarChatwoot = async (metodo, ruta) => {
    pedidas.push(`${metodo} ${ruta}`);
    enVuelo++;
    maximo = Math.max(maximo, enVuelo);
    await new Promise((r) => setTimeout(r, 5));
    enVuelo--;
    const u = new URL('http://x' + ruta);
    if (u.pathname.endsWith('/meta')) {
      const clave = `${u.searchParams.get('status')}|${u.searchParams.getAll('labels[]').join(',')}`;
      return { meta: { all_count: metas[clave] ?? 0, mine_count: metas[clave] ?? 0, unassigned_count: metas[`sin|${clave}`] ?? 0 } };
    }
    const p = Number(u.searchParams.get('page'));
    return { data: { payload: lista.slice((p - 1) * 25, p * 25) } };
  };
  return { llamar, pedidas, maximo: () => maximo };
}

describe('conteos de los atajos en el CRM', () => {
  const pedido = (atajos: unknown[], q = 'status=open&assignee_type=all&inbox_id=6') => leerPedidoConteos({ q, campo: 'all_count', corte: null, atajos })!;

  it('cuenta «alguna de P y ninguna de N» y una etiqueta; en «Todos», por estado', async () => {
    const cw = chatwootFalso({ 'open|caliente,cita-agendada': 9, 'open|cita-agendada': 4, 'open|caliente': 7, 'pending|caliente': 2 });
    const r = await new ConteosAtajos(4, 0).contar(cw.llamar, 1, pedido([
      { clave: 'calientes-sin-agendar', cond: cond({ pos: ['caliente'], neg: ['cita-agendada'] }) },
      { clave: 'caliente', cond: cond({ pos: ['caliente'] }) },
    ]));
    assert.deepEqual(r, { 'calientes-sin-agendar': { n: 5, mas: false }, caliente: { n: 7, mas: false } });
    const todos = await new ConteosAtajos(4, 0).contar(cw.llamar, 1, pedido([{ clave: 'caliente', cond: cond({ pos: ['caliente'], estados: ['open', 'pending'] }) }], 'status=all&assignee_type=all&inbox_id=6'));
    assert.deepEqual(todos, { caliente: { n: 9, mas: false } });
  });

  it('«Sin responder»: por páginas en su orden; más de 4 páginas, «mas»', async () => {
    const ahora = Math.floor(Date.now() / 1000);
    const esperando = Array.from({ length: 101 }, (_, i) => ({ status: 'open', labels: [], waiting_since: ahora - 3600 - i }));
    const cw = chatwootFalso({}, esperando);
    const r = await new ConteosAtajos(4, 0).contar(cw.llamar, 1, pedido([{ clave: 'sin-responder', cond: cond({ estados: ['open'], espera: 30 }) }]));
    assert.deepEqual(r['sin-responder'], { n: 100, mas: true });
    assert.ok(cw.pedidas.every((p) => p.includes('sort_by=waiting_since_asc')));
  });

  it('caché: la segunda vez no pregunta; compartida entre personas en una línea y no en «Mías»; tope de a 2', async () => {
    const cw = chatwootFalso({ 'open|caliente': 3, 'open|tibio': 1, 'open|frio': 0 });
    const conteos = new ConteosAtajos(2, 60_000);
    const atajos = ['caliente', 'tibio', 'frio'].map((e) => ({ clave: e, cond: cond({ pos: [e] }) }));
    await conteos.contar(cw.llamar, 1, pedido(atajos));
    assert.equal(cw.pedidas.length, 3);
    assert.ok(cw.maximo() <= 2, 'como mucho 2 a la vez');
    await conteos.contar(cw.llamar, 2, pedido(atajos));
    assert.equal(cw.pedidas.length, 3, 'otra asesora, misma línea y vista: de la caché');
    await conteos.contar(cw.llamar, 1, pedido(atajos, 'status=open&assignee_type=me&inbox_id=6'));
    await conteos.contar(cw.llamar, 2, pedido(atajos, 'status=open&assignee_type=me&inbox_id=6'));
    assert.equal(cw.pedidas.length, 9, '«Mías» es de cada una');
  });

  it('un pedido con otra forma no se acepta (ni parámetros ajenos ni etiquetas raras)', () => {
    assert.equal(leerPedidoConteos({ q: 'status=open&page=2', campo: 'all_count', corte: null, atajos: [{ clave: 'a', cond: cond({}) }] }), null);
    assert.equal(leerPedidoConteos({ q: 'status=open', campo: 'all_count', corte: null, atajos: [{ clave: 'a', cond: cond({ pos: ['DROP TABLE'] }) }] }), null);
    assert.equal(leerPedidoConteos({ q: 'status=open', campo: 'otro', corte: null, atajos: [{ clave: 'a', cond: cond({}) }] }), null);
  });
});

describe('etiqueta renombrada en Chatwoot (migración 154)', () => {
  let pg: PGlite;
  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
  });
  after(async () => {
    await pg.close();
  });

  it('la primera vez solo apunta los nombres; al renombrar, las reglas del CRM pasan al nombre nuevo, una vez y auditado', async () => {
    const db = baseConTransaccion(pg) as never as Parameters<typeof seguirRenombres>[0];
    const cuentaId = await crearCuenta(pg);
    const regla = randomUUID();
    await pg.query(
      `INSERT INTO etiqueta_reglas (id, cuenta_id, etiqueta, tipo, nombre, url) VALUES ($1, $2, 'vip', 'webhook', 'Aviso VIP [EJEMPLO]', 'https://ejemplo.invalid/gancho')`,
      [regla, cuentaId],
    );
    const auditadas: unknown[] = [];
    const auditor = { registrar: async (e: unknown) => { auditadas.push(e); } };
    assert.deepEqual(await seguirRenombres(db, auditor as never, cuentaId, [{ id: 5, titulo: 'vip', descripcion: '', color: '#000000' }]), []);
    const hechos = await seguirRenombres(db, auditor as never, cuentaId, [{ id: 5, titulo: 'vip-oro', descripcion: '', color: '#000000' }]);
    assert.deepEqual(hechos, [{ chatwootId: 5, antes: 'vip', despues: 'vip-oro', filas: 1 }]);
    const fila = await pg.query<{ etiqueta: string }>(`SELECT etiqueta FROM etiqueta_reglas WHERE id = $1`, [regla]);
    assert.equal(fila.rows[0]!.etiqueta, 'vip-oro');
    assert.equal(auditadas.length, 1);
    assert.deepEqual(await seguirRenombres(db, auditor as never, cuentaId, [{ id: 5, titulo: 'vip-oro', descripcion: '', color: '#000000' }]), [], 'una sola vez');
  });

  it('si el nombre viejo sigue existiendo con otro id, no mezcla dos etiquetas', async () => {
    const db = baseConTransaccion(pg) as never as Parameters<typeof seguirRenombres>[0];
    const cuentaId = await crearCuenta(pg);
    await seguirRenombres(db, null, cuentaId, [{ id: 1, titulo: 'frio', descripcion: '', color: '#000' }]);
    const hechos = await seguirRenombres(db, null, cuentaId, [
      { id: 1, titulo: 'frio-viejo', descripcion: '', color: '#000' },
      { id: 2, titulo: 'frio', descripcion: '', color: '#000' },
    ]);
    assert.deepEqual(hechos, []);
  });
});
