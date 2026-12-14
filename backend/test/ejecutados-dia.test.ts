import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol } from '../../contratos/src/index';
import { CasosOrdenes } from '../src/modulos/ordenes/casos-ordenes';
import { aCsv } from '../src/modulos/ordenes/csv';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import {
  auditoriaDe,
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCuenta,
  crearProfesional,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (opción por defecto, decidida): listado y exportación
 * diaria de «ítems ejecutados por orden, responsable y valor aplicado», con lo
 * que ya registra la orden, para que gerencia valide que lo realizado
 * concuerda con lo pagado sin la historia en papel.
 */

let pg: PGlite;

function ordenes(): CasosOrdenes {
  const db = baseConTransaccion(pg);
  return new CasosOrdenes(db as never, new Auditor(db as never), cifradorTransparente as never);
}

interface Item {
  descripcion: string;
  cantidad: number;
  precio: number | null;
  ejecutadoEn: string | null;
  ejecutadoPor?: string | null;
}

async function ordenCon(cuentaId: string, clienteId: string, items: Item[], estado = 'emitida'): Promise<{ ordenId: string; numero: number }> {
  const profesionalId = await crearProfesional(pg, cuentaId);
  const servicioId = randomUUID();
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica)
     VALUES ($1, $2, $3, 'Plan', 'general', 'Plan')`,
    [servicioId, cuentaId, `P-${servicioId.slice(0, 8)}`],
  );
  const ordenId = randomUUID();
  const orden = await pg.query<{ numero: number }>(
    `INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado, emitida_en)
     VALUES ($1, $2, $3, $4, $5, now() - interval '10 days') RETURNING numero`,
    [ordenId, cuentaId, clienteId, profesionalId, estado],
  );
  for (const item of items) {
    await pg.query(
      `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, cantidad, precio_unitario_cop, ejecutado, ejecutado_en, ejecutado_por)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [randomUUID(), ordenId, servicioId, item.descripcion, item.cantidad, item.precio, item.ejecutadoEn !== null, item.ejecutadoEn, item.ejecutadoPor ?? null],
    );
  }
  return { ordenId, numero: Number(orden.rows[0]?.numero) };
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('ítems ejecutados del día', () => {
  it('lista solo lo ejecutado ese día del negocio, con orden, cliente, responsable y valor aplicado, y suma el total', async () => {
    const cuentaId = await crearCuenta(pg);
    const auxiliar = await crearUsuario(pg, cuentaId, 'Clara Aplicaciones', ['AUXILIAR']);
    const clienteId = await crearCliente(pg, cuentaId, { nombres: 'Marta', primerApellido: 'Gómez', segundoApellido: 'Ruiz' });
    const { numero } = await ordenCon(cuentaId, clienteId, [
      // 9:15 del negocio = 14:15 UTC.
      { descripcion: 'Plan frente', cantidad: 2, precio: 350_000, ejecutadoEn: '2026-10-08T14:15:00Z', ejecutadoPor: auxiliar },
      // 23:30 del negocio = 04:30 UTC del 9: sigue siendo el 8 en el negocio.
      { descripcion: 'Hilos', cantidad: 1, precio: 1_200_000, ejecutadoEn: '2026-10-09T04:30:00Z', ejecutadoPor: auxiliar },
      // 23:59 del negocio = 04:59 UTC del 8: es del 7 en el negocio.
      { descripcion: 'Servicio I', cantidad: 1, precio: 200_000, ejecutadoEn: '2026-10-08T04:59:00Z', ejecutadoPor: auxiliar },
      { descripcion: 'Pendiente', cantidad: 1, precio: 900_000, ejecutadoEn: null },
    ]);

    const listado = await ordenes().ejecutadosDelDia(contextoDe(cuentaId, auxiliar, 'admin'), '2026-10-08');

    assert.equal(listado.dia, '2026-10-08');
    assert.deepEqual(
      listado.items.map(i => [i.descripcion, i.valorAplicadoCop]),
      [
        ['Plan frente', 700_000],
        ['Hilos', 1_200_000],
      ],
    );
    assert.equal(listado.totalCop, 1_900_000);
    const primero = listado.items[0]!;
    assert.equal(primero.ordenNumero, numero);
    assert.equal(primero.clienteNombre, 'Marta Gómez Ruiz');
    assert.equal(primero.responsableNombre, 'Clara Aplicaciones');
    assert.equal(primero.precioUnitarioCop, 350_000);
    assert.equal(primero.cantidad, 2);

    const anterior = await ordenes().ejecutadosDelDia(contextoDe(cuentaId, auxiliar, 'admin'), '2026-10-07');
    assert.deepEqual(anterior.items.map(i => i.descripcion), ['Servicio I']);
    assert.equal(anterior.totalCop, 200_000);
  });

  it('no mezcla cuentas y, sin día, usa el de hoy en la zona del negocio', async () => {
    const cuentaId = await crearCuenta(pg);
    const otra = await crearCuenta(pg);
    const auxiliar = await crearUsuario(pg, cuentaId, 'Aux');
    const ahora = new Date().toISOString();
    await ordenCon(cuentaId, await crearCliente(pg, cuentaId), [{ descripcion: 'Mía', cantidad: 1, precio: 100, ejecutadoEn: ahora }]);
    await ordenCon(otra, await crearCliente(pg, otra), [{ descripcion: 'Ajena', cantidad: 1, precio: 999, ejecutadoEn: ahora }]);

    const listado = await ordenes().ejecutadosDelDia(contextoDe(cuentaId, auxiliar, 'admin'));
    const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
    assert.equal(listado.dia, hoy);
    assert.deepEqual(listado.items.map(i => i.descripcion), ['Mía']);
    assert.equal(listado.totalCop, 100);
  });

  it('rechaza un día mal escrito', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = contextoDe(cuentaId, randomUUID(), 'admin');
    for (const dia of ['08/10/2026', '2026-13-45', '2026-02-30', 'hoy', 20261008]) {
      await assert.rejects(ordenes().ejecutadosDelDia(ctx, dia), ErrorValidacion, String(dia));
    }
  });

  it('el CSV trae BOM, una fila por ítem, la fila de total y neutraliza fórmulas; la descarga queda auditada', async () => {
    const cuentaId = await crearCuenta(pg);
    const auxiliar = await crearUsuario(pg, cuentaId, 'Clara');
    const clienteId = await crearCliente(pg, cuentaId, { nombres: 'Ana', primerApellido: 'Pérez' });
    await ordenCon(cuentaId, clienteId, [
      { descripcion: '=HYPERLINK("http://x")', cantidad: 1, precio: 50_000, ejecutadoEn: '2026-10-08T15:00:00Z', ejecutadoPor: auxiliar },
      { descripcion: 'Servicio H', cantidad: 3, precio: 80_000, ejecutadoEn: '2026-10-08T16:00:00Z', ejecutadoPor: auxiliar },
    ]);

    const { nombre, csv } = await ordenes().exportarEjecutados(contextoDe(cuentaId, auxiliar, 'admin'), '2026-10-08');

    assert.equal(nombre, 'ejecutados-2026-10-08.csv');
    assert.equal(csv.charCodeAt(0), 0xfeff);
    const lineas = csv.slice(1).split('\r\n');
    assert.equal(lineas.length, 4, 'cabecera + 2 ítems + total');
    assert.match(lineas[0]!, /"valor_aplicado_cop"/);
    assert.match(lineas[1]!, /"'=HYPERLINK\(""http:\/\/x""\)"/);
    assert.match(lineas[2]!, /"Ana Pérez".*"Servicio H","3","80000","240000","Clara"/);
    assert.match(lineas[3]!, /"TOTAL DEL DÍA","","","290000"/);
    assert.match(lineas[1]!, /"10:00"/, 'la hora va en la zona del negocio');

    const eventos = (await auditoriaDe(pg, 'ejecutados_exportados')).filter(e => e.actor_id === auxiliar);
    assert.equal(eventos.length, 1);
    assert.deepEqual(eventos[0]?.despues, { dia: '2026-10-08', filas: 2, totalCop: 290_000, separador: ',' });
  });

  it('consultar el listado también queda en auditoría: lleva nombres y valores', async () => {
    const cuentaId = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, cuentaId, 'Gerencia');
    await ordenCon(cuentaId, await crearCliente(pg, cuentaId), [
      { descripcion: 'Plan', cantidad: 1, precio: 100, ejecutadoEn: '2026-10-08T15:00:00Z' },
    ]);
    await ordenes().ejecutadosDelDia(contextoDe(cuentaId, gerente, 'admin'), '2026-10-08');
    const eventos = (await auditoriaDe(pg, 'ejecutados_consultados')).filter(e => e.actor_id === gerente);
    assert.equal(eventos.length, 1);
    assert.deepEqual(eventos[0]?.despues, { dia: '2026-10-08', filas: 1, totalCop: 100 });
  });

  it('una orden anulada no entra en el listado (como en la cartera)', async () => {
    const cuentaId = await crearCuenta(pg);
    const clienteId = await crearCliente(pg, cuentaId);
    await ordenCon(cuentaId, clienteId, [{ descripcion: 'Vale', cantidad: 1, precio: 100, ejecutadoEn: '2026-10-08T15:00:00Z' }]);
    await ordenCon(cuentaId, clienteId, [{ descripcion: 'Anulada', cantidad: 1, precio: 999, ejecutadoEn: '2026-10-08T15:00:00Z' }], 'anulada');
    await ordenCon(cuentaId, clienteId, [{ descripcion: 'Cumplida', cantidad: 1, precio: 10, ejecutadoEn: '2026-10-08T16:00:00Z' }], 'ejecutada');
    const listado = await ordenes().ejecutadosDelDia(contextoDe(cuentaId, randomUUID(), 'admin'), '2026-10-08');
    assert.deepEqual(listado.items.map(i => i.descripcion).sort(), ['Cumplida', 'Vale']);
    assert.equal(listado.totalCop, 110);
  });

  it('volver a marcar «ejecutado» no cambia el día ni el equipo (sonda S7)', async () => {
    const cuentaId = await crearCuenta(pg);
    const aux1 = await crearUsuario(pg, cuentaId, 'Aux1');
    const aux2 = await crearUsuario(pg, cuentaId, 'Aux2');
    const clienteId = await crearCliente(pg, cuentaId);
    const { ordenId } = await ordenCon(cuentaId, clienteId, [
      { descripcion: 'Plan', cantidad: 1, precio: 300_000, ejecutadoEn: '2026-10-08T15:00:00Z', ejecutadoPor: aux1 },
      { descripcion: 'Otro', cantidad: 1, precio: 1, ejecutadoEn: null },
    ]);
    const item = await pg.query<{ id: string }>(`SELECT id FROM items_orden WHERE orden_id = $1 AND descripcion = 'Plan'`, [ordenId]);
    const itemId = item.rows[0]!.id;
    const ctx = contextoDe(cuentaId, aux2, 'admin');
    const antes = await ordenes().ejecutadosDelDia(ctx, '2026-10-08');

    await ordenes().marcarItem(ctx, ordenId, itemId, true);

    const fila = await pg.query<{ ejecutado_en: Date; ejecutado_por: string }>(`SELECT ejecutado_en, ejecutado_por FROM items_orden WHERE id = $1`, [itemId]);
    assert.equal(fila.rows[0]?.ejecutado_en.toISOString(), '2026-10-08T15:00:00.000Z');
    assert.equal(fila.rows[0]?.ejecutado_por, aux1);
    assert.equal((await ordenes().ejecutadosDelDia(ctx, '2026-10-08')).totalCop, antes.totalCop);
    assert.equal((await auditoriaDe(pg, 'item_ejecutado')).filter(e => e.recurso_id === ordenId).length, 0, 'sin cambios, sin auditoría');
    await assert.rejects(ordenes().marcarItem(ctx, ordenId, randomUUID(), true), /No encontramos ese ítem/);
  });

  it('CSV con «;» para Excel en español y fórmulas neutralizadas aunque empiecen con blancos (sonda S8)', async () => {
    const cuentaId = await crearCuenta(pg);
    const auxiliar = await crearUsuario(pg, cuentaId, 'Clara');
    await ordenCon(cuentaId, await crearCliente(pg, cuentaId, { nombres: 'Ana', primerApellido: 'Pérez' }), [
      { descripcion: 'Servicio H', cantidad: 1, precio: 80_000, ejecutadoEn: '2026-10-08T16:00:00Z', ejecutadoPor: auxiliar },
    ]);
    const { csv } = await ordenes().exportarEjecutados(contextoDe(cuentaId, auxiliar, 'admin'), '2026-10-08', ';');
    assert.match(csv.slice(1).split('\r\n')[1]!, /^"2026-10-08";"11:00";".*";"Servicio H";"1";"80000";"80000";"Clara"$/u);
    await assert.rejects(ordenes().exportarEjecutados(contextoDe(cuentaId, auxiliar, 'admin'), '2026-10-08', '|'), ErrorValidacion);

    const variantes = aCsv(['a'], [[' =1+1'], ['\n=1+1'], ['＝1+1'], ['|cmd'], [-5000], ['texto']]);
    assert.deepEqual(variantes.slice(1).split('\r\n').slice(1), [
      `"' =1+1"`,
      `"'\n=1+1"`,
      `"'＝1+1"`,
      `"'|cmd"`,
      `"-5000"`,
      `"texto"`,
    ]);
  });

  it('solo quien tiene Órdenes (con sus valores, 080): el rol de plataforma user no lo trae', () => {
    assert.equal(FabricaRol.desde('user').puede('orden:leer'), false);
    assert.equal(FabricaRol.desde('admin').puede('orden:leer'), true);
  });
});
