import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  ACCIONES_RESERVADAS,
  AJUSTES_INVENTARIO_166,
  AJUSTES_INVENTARIO_182,
  MATRIZ_ROLES,
  MODULOS,
  ROLES_NEGOCIO,
  bodegaAdmite,
  estadoVencimiento,
  existenciasDesde,
  limpiarCodigoBarras,
  validarMovimiento,
  validarProducto,
} from '../../contratos/src/index';
import { CasosInventario } from '../src/modulos/inventario/casos-inventario';
import { ControladorInventario } from '../src/modulos/inventario/controlador-inventario';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Módulo «Inventario» (166): reglas de existencias, lotes, traslados, arqueo y permisos, con la migración real sobre
 * PGlite y la guardia real por HTTP. Datos inventados.
 */

const SQL_166 = '';
const SQL_182 = '';
const HOY = '2026-12-01';
const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

const plan = {
  tipo: 'medicamento',
  nombre: 'Plan de prueba 100 U',
  casaComercial: 'Laboratorio Ficticio',
  presentacion: 'Frasco',
  unidad: 'frasco',
  unidadesPorPresentacion: 1,
  codigoBarras: '7700000000017',
  registroSanitario: 'REG 0000M-0000000',
  requiereFrio: true,
  stockMinimo: 5,
  activo: true,
};
const jeringa = { ...plan, tipo: 'insumo', nombre: 'Jeringa de prueba 1 ml', presentacion: 'Caja x 4', unidad: 'jeringa', unidadesPorPresentacion: 4, codigoBarras: '7700000000024', registroSanitario: null, requiereFrio: false, stockMinimo: 0 };

describe('contrato: reglas puras', () => {
  it('existencias: lo que entra a una bodega suma, lo que sale resta (traslado mueve; ajuste suma o resta)', () => {
    const e = existenciasDesde([
      { tipo: 'entrada', loteId: 'L', bodegaOrigenId: null, bodegaDestinoId: 'P', cantidad: 10 },
      { tipo: 'traslado', loteId: 'L', bodegaOrigenId: 'P', bodegaDestinoId: 'S', cantidad: 4 },
      { tipo: 'salida', loteId: 'L', bodegaOrigenId: 'S', bodegaDestinoId: null, cantidad: 1 },
      { tipo: 'ajuste', loteId: 'L', bodegaOrigenId: 'P', bodegaDestinoId: null, cantidad: 2 },
    ]);
    assert.equal(e.get('P|L'), 4);
    assert.equal(e.get('S|L'), 3);
  });

  it('vencimiento: vigente, por vencer (incluido el mismo día), vencido desde el día siguiente y sin fecha', () => {
    assert.equal(estadoVencimiento('2027-06-01', HOY, 30), 'vigente');
    assert.equal(estadoVencimiento('2026-12-31', HOY, 30), 'por_vencer');
    assert.equal(estadoVencimiento(HOY, HOY, 30), 'por_vencer');
    assert.equal(estadoVencimiento('2026-11-30', HOY, 30), 'vencido');
    assert.equal(estadoVencimiento(null, HOY, 30), 'sin_fecha');
  });

  it('no se mezclan grupos; una bodega sin grupo admite los dos', () => {
    assert.equal(bodegaAdmite('insumos', 'medicamento'), false);
    assert.equal(bodegaAdmite('productos_registrados', 'producto_registrado'), true);
    assert.equal(bodegaAdmite(null, 'insumo'), true);
  });

  it('el código del lector llega sin el Enter ni espacios; un producto de uso controlado exige registro sanitario', () => {
    assert.equal(limpiarCodigoBarras(' 7700000000017\r\n'), '7700000000017');
    assert.equal(limpiarCodigoBarras('   '), null);
    assert.deepEqual(validarProducto({ ...plan, registroSanitario: '' }).detalles.map(d => d.campo), ['registroSanitario']);
    assert.deepEqual(validarProducto(jeringa).detalles, []);
  });

  it('movimientos: salida con motivo, traslado a otra bodega, cantidad entera mayor que 0', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const campos = (c: unknown) => validarMovimiento(c).detalles.map(d => d.campo);
    assert.deepEqual(campos({ tipo: 'salida', productoId: id, cantidad: 1, bodegaOrigenId: id, loteId: id }), ['motivo']);
    assert.deepEqual(campos({ tipo: 'salida', productoId: id, cantidad: 1, bodegaOrigenId: id, loteId: id, motivo: 'otro' }), ['nota']);
    assert.deepEqual(campos({ tipo: 'traslado', productoId: id, cantidad: 1, bodegaOrigenId: id, bodegaDestinoId: id, loteId: id }), ['bodegaDestinoId']);
    assert.deepEqual(campos({ tipo: 'entrada', productoId: id, cantidad: 1.5, bodegaDestinoId: id }), ['cantidad']);
  });

  it('una entrada con vencimiento pasado no se recibe; el mismo día sí (se usa hasta su fecha, inclusive)', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const entrada = (vence: string) => validarMovimiento({ tipo: 'entrada', productoId: id, cantidad: 1, bodegaDestinoId: id, lote: 'L1', vence }, HOY);
    assert.deepEqual(entrada('2001-01-01').detalles, [{ campo: 'vence', mensaje: 'Ese lote ya está vencido: no se recibe.' }]);
    assert.deepEqual(entrada('2026-11-30').detalles.map(d => d.campo), ['vence']);
    assert.deepEqual(entrada(HOY).detalles, []);
    assert.deepEqual(entrada('2027-03-01').detalles, []);
    // Una salida o un traslado no llevan fecha: lo vencido que ya está en existencias sale como «vencido».
    assert.deepEqual(validarMovimiento({ tipo: 'salida', productoId: id, cantidad: 1, bodegaOrigenId: id, loteId: id, motivo: 'vencido', vence: '2001-01-01' }, HOY).detalles, []);
  });

  it('un módulo «Inventario» para Gestión del negocio y Auxiliar de aplicaciones; aprobar ajustes, su acción reservada, solo Gestión', () => {
    assert.deepEqual(MODULOS.filter(m => m.permiso.startsWith('inventario:')), [{ nombre: 'Inventario', ruta: '/panel/inventario', permiso: 'inventario:gestionar' }]);
    assert.equal(ACCIONES_RESERVADAS['inventario:aprobar-ajustes'], 'inventario:gestionar');
    assert.deepEqual(ROLES_NEGOCIO.filter(rol => 'inventario:gestionar' in MATRIZ_ROLES[rol]), ['ADMIN', 'AUXILIAR']);
    assert.deepEqual(ROLES_NEGOCIO.filter(rol => 'inventario:aprobar-ajustes' in MATRIZ_ROLES[rol]), ['ADMIN']);
  });
});

describe('166: migración', () => {
  let pg: PGlite;
  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
  });
  after(async () => {
    await pg?.close();
  });





  it('un movimiento no se cambia ni se borra; eliminar a la persona deja el movimiento sin nombre', async () => {
    const cuentaId = await crearCuenta(pg);
    const persona = await crearUsuario(pg, cuentaId, 'Bodega', ['ADMIN']);
    const base = baseConTransaccion(pg);
    const casos = new CasosInventario(base as never, new Auditor(base as never));
    const ctx = contextoDe(cuentaId, persona);
    const p = await casos.crearProducto(ctx, jeringa);
    const b = await casos.crearBodega(ctx, { nombre: 'Insumos', tipo: 'principal', grupo: 'insumos' });
    const m = await casos.registrarMovimiento(ctx, { tipo: 'entrada', productoId: p.id, cantidad: 8, bodegaDestinoId: b.id }, HOY);
    await assert.rejects(pg.query(`UPDATE inventario_movimientos SET cantidad = 80 WHERE id = $1`, [m.id]), /no se modifica/);
    await assert.rejects(pg.query(`DELETE FROM inventario_movimientos WHERE id = $1`, [m.id]), /no se borra/);
    await pg.query(`UPDATE inventario_movimientos SET usuario_id = NULL WHERE id = $1`, [m.id]);
    assert.equal((await casos.movimientos(ctx))[0]?.persona, null);
  });
});

describe('casos: existencias, lotes, traslados y arqueo', () => {
  let pg: PGlite;
  let casos: CasosInventario;
  let ctx: ReturnType<typeof contextoDe>;
  const ids: Record<string, string> = {};

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    const cuentaId = await crearCuenta(pg);
    const persona = await crearUsuario(pg, cuentaId, 'Gestión', ['ADMIN']);
    const base = baseConTransaccion(pg);
    casos = new CasosInventario(base as never, new Auditor(base as never));
    ctx = contextoDe(cuentaId, persona);
    ids.plan = (await casos.crearProducto(ctx, plan)).id;
    ids.jeringa = (await casos.crearProducto(ctx, jeringa)).id;
    ids.principal = (await casos.crearBodega(ctx, { nombre: 'Bodega principal', tipo: 'principal', grupo: 'productos_registrados' })).id;
    ids.insumos = (await casos.crearBodega(ctx, { nombre: 'Bodega de insumos', tipo: 'principal', grupo: 'insumos' })).id;
    ids.secundaria = (await casos.crearBodega(ctx, { nombre: 'Bodega secundaria', tipo: 'secundaria', grupo: 'productos_registrados' })).id;
    ids.consultorio = (await casos.crearBodega(ctx, { nombre: 'Consultorio 1', tipo: 'consultorio', grupo: null })).id;
  });
  after(async () => {
    await pg?.close();
  });

  const entrada = (extra: Record<string, unknown>) => casos.registrarMovimiento(ctx, { tipo: 'entrada', productoId: ids.plan, cantidad: 10, bodegaDestinoId: ids.principal, lote: 'A1', vence: '2027-03-01', ...extra }, HOY);

  it('el lector encuentra el producto por su código; un código repetido es un conflicto', async () => {
    assert.equal((await casos.productoPorCodigo(ctx, '7700000000017\n')).id, ids.plan);
    await assert.rejects(casos.productoPorCodigo(ctx, '0000000'), /ningún producto/);
    await assert.rejects(casos.crearProducto(ctx, { ...jeringa, nombre: 'Otra' }), /ya es de «Jeringa de prueba 1 ml»/);
  });

  it('un producto de uso controlado entra con lote y vencimiento; un código de lote tiene una sola fecha', async () => {
    await assert.rejects(entrada({ lote: null }), /lote y fecha de vencimiento/);
    const m = await entrada({ proveedor: 'Distribuidora', sinCosto: true });
    assert.equal(m.tipo, 'entrada');
    assert.equal(m.sinCosto, true);
    await assert.rejects(entrada({ vence: '2027-04-01' }), /ya está registrado con vencimiento 2027-03-01/);
    await entrada({ cantidad: 2 });
    const lotes = await casos.lotesDeProducto(ctx, ids.plan, HOY);
    assert.deepEqual(lotes.map(l => [l.lote, l.cantidad]), [['A1', 12]]);
  });

  it('un lote ya vencido no entra a existencias (ni uno nuevo ni más unidades de uno que ya venció)', async () => {
    await assert.rejects(entrada({ lote: 'L-VIEJO', vence: '2001-01-01' }), (e: Error & { detalles?: unknown }) => {
      assert.deepEqual(e.detalles, [{ campo: 'vence', mensaje: 'Ese lote ya está vencido: no se recibe.' }]);
      return true;
    });
    await assert.rejects(
      casos.registrarMovimiento(ctx, { tipo: 'entrada', productoId: ids.plan, cantidad: 1, bodegaDestinoId: ids.principal, lote: 'A1', vence: '2027-03-01' }, '2027-03-02'),
      /Revisa el movimiento/,
    );
    const lotes = await casos.lotesDeProducto(ctx, ids.plan, HOY);
    assert.deepEqual(lotes.map(l => [l.lote, l.cantidad]), [['A1', 12]], 'no se creó el lote vencido ni cambió A1');
  });

  it('no se mezclan grupos: un producto de uso controlado no entra a la bodega de insumos', async () => {
    await assert.rejects(entrada({ bodegaDestinoId: ids.insumos }), /no se mezclan/);
  });

  it('un insumo entra sin lote; una caja cuenta en unidades', async () => {
    await casos.registrarMovimiento(ctx, { tipo: 'entrada', productoId: ids.jeringa, cantidad: 8, bodegaDestinoId: ids.insumos }, HOY);
    const e = await casos.existencias(ctx, { productoId: ids.jeringa }, HOY);
    assert.deepEqual(e.map(x => [x.bodega, x.lote, x.cantidad, x.estado]), [['Bodega de insumos', '', 8, 'sin_fecha']]);
  });

  it('traslado: sale de una bodega y entra a la otra; nunca más de lo que hay', async () => {
    const lote = (await casos.lotesDeProducto(ctx, ids.plan, HOY))[0]!.id;
    ids.lote = lote;
    await casos.registrarMovimiento(ctx, { tipo: 'traslado', productoId: ids.plan, cantidad: 5, bodegaOrigenId: ids.principal, bodegaDestinoId: ids.secundaria, loteId: lote }, HOY);
    await assert.rejects(
      casos.registrarMovimiento(ctx, { tipo: 'traslado', productoId: ids.plan, cantidad: 8, bodegaOrigenId: ids.principal, bodegaDestinoId: ids.secundaria, loteId: lote }, HOY),
      /hay 7 frasco de ese lote/,
    );
    const e = await casos.existencias(ctx, { productoId: ids.plan }, HOY);
    assert.deepEqual(e.map(x => [x.bodega, x.cantidad]), [['Bodega principal', 7], ['Bodega secundaria', 5]]);
    await assert.rejects(
      casos.registrarMovimiento(ctx, { tipo: 'traslado', productoId: ids.plan, cantidad: 1, bodegaOrigenId: ids.secundaria, bodegaDestinoId: ids.insumos, loteId: lote }, HOY),
      /no se mezclan/,
    );
  });

  it('salida: con motivo y referencia interna; un lote vencido no se usa en clientes', async () => {
    const s = await casos.registrarMovimiento(ctx, { tipo: 'salida', productoId: ids.plan, cantidad: 1, bodegaOrigenId: ids.secundaria, loteId: ids.lote, motivo: 'cliente', referencia: 'Historia 0000' }, HOY);
    assert.equal(s.referencia, 'Historia 0000');
    await assert.rejects(
      casos.registrarMovimiento(ctx, { tipo: 'salida', productoId: ids.plan, cantidad: 1, bodegaOrigenId: ids.secundaria, loteId: ids.lote, motivo: 'cliente' }, '2027-03-02'),
      /venció el 2027-03-01/,
    );
    await casos.registrarMovimiento(ctx, { tipo: 'salida', productoId: ids.plan, cantidad: 1, bodegaOrigenId: ids.secundaria, loteId: ids.lote, motivo: 'vencido' }, '2027-03-02');
    const auditadas = await auditoriaDe(pg, 'inventario:salida');
    assert.equal(auditadas.length, 2);
    assert.equal(auditadas[0]!.actor_id, ctx.actor.id);
  });

  it('alertas: bajo el mínimo y lotes por vencer según los días configurados', async () => {
    let r = await casos.resumen(ctx, HOY);
    assert.deepEqual(r.bajoMinimo, []);
    assert.deepEqual(r.porVencer, []);
    await casos.guardarConfiguracion(ctx, { diasAvisoVencimiento: 120 });
    await casos.editarProducto(ctx, ids.plan, { ...plan, stockMinimo: 20 });
    r = await casos.resumen(ctx, HOY);
    assert.equal(r.diasAvisoVencimiento, 120);
    assert.deepEqual(r.bajoMinimo.map(a => [a.producto, a.existencias, a.stockMinimo]), [['Plan de prueba 100 U', 10, 20]]);
    assert.deepEqual(r.porVencer.map(a => [a.bodega, a.lote, a.cantidad, a.dias, a.vencido]), [['Bodega principal', 'A1', 7, 90, false], ['Bodega secundaria', 'A1', 3, 90, false]]);
  });

  it('una bodega con existencias no se desactiva', async () => {
    await assert.rejects(casos.editarBodega(ctx, ids.secundaria, { nombre: 'Bodega secundaria', tipo: 'secundaria', grupo: 'productos_registrados', activa: false }), /todavía tiene existencias/);
  });

  it('ajuste a mano: queda aprobado por quien lo hace y no deja existencias negativas', async () => {
    await assert.rejects(casos.ajustar(ctx, { productoId: ids.plan, bodegaId: ids.secundaria, loteId: ids.lote, diferencia: -4, nota: 'Se cayó' }), /hay 3 de ese lote/);
    const a = await casos.ajustar(ctx, { productoId: ids.plan, bodegaId: ids.secundaria, loteId: ids.lote, diferencia: -1, nota: 'Frasco roto' });
    assert.equal(a.origen, 'Bodega secundaria');
    assert.equal(a.aprobadoPor, 'Gestión');
  });

  it('arqueo: uno abierto por bodega; para aprobar se cuenta todo; las diferencias se vuelven ajustes', async () => {
    const arqueo = await casos.abrirArqueo(ctx, { bodegaId: ids.principal });
    await assert.rejects(casos.abrirArqueo(ctx, { bodegaId: ids.principal }), /Ya hay un arqueo en curso/);
    assert.deepEqual(arqueo.lineas.map(l => [l.lote, l.sistema, l.contado]), [['A1', 7, null]]);
    await assert.rejects(casos.aprobarArqueo(ctx, arqueo.id), /Faltan 1 línea por contar/);
    const contado = await casos.contar(ctx, arqueo.id, { loteId: ids.lote, contado: 6 });
    assert.equal(contado.conDiferencia, 1);
    const aprobado = await casos.aprobarArqueo(ctx, arqueo.id);
    assert.equal(aprobado.estado, 'aprobado');
    assert.deepEqual(aprobado.lineas.map(l => [l.sistema, l.contado, l.diferencia]), [[7, 6, -1]]);
    const ajustes = (await casos.movimientos(ctx, { tipo: 'ajuste' })).filter(m => m.arqueoId === arqueo.id);
    assert.deepEqual(ajustes.map(m => [m.origen, m.cantidad, m.nota]), [['Bodega principal', 1, 'Arqueo']]);
    assert.equal((await casos.existencias(ctx, { bodegaId: ids.principal }, HOY))[0]?.cantidad, 6);
    await assert.rejects(casos.contar(ctx, arqueo.id, { loteId: ids.lote, contado: 1 }), /ya se cerró/);
    assert.equal((await auditoriaDe(pg, 'inventario:arqueo-aprobado')).length, 1);
  });
});

describe('API por HTTP: permisos del módulo', () => {
  let pg: PGlite;
  let app: INestApplication;
  let url: string;
  let cuentaId: string;
  const quien: Record<'admin' | 'bodega' | 'asesora', string> = { admin: '', bodega: '', asesora: '' };

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    quien.admin = await crearUsuario(pg, cuentaId, 'Gestión', ['ADMIN']);
    // Quien maneja las bodegas sin aprobar ajustes: Auxiliar de aplicaciones (182).
    quien.bodega = await crearUsuario(pg, cuentaId, 'Auxiliar de bodega', ['AUXILIAR']);
    quien.asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const base = baseConTransaccion(pg);
    const casos = new CasosInventario(base as never, new Auditor(base as never));
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    @Module({ controllers: [ControladorInventario], providers: [{ provide: CasosInventario, useValue: casos }, { provide: APP_GUARD, useValue: guardia }] })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    url = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  after(async () => {
    await app?.close();
    await pg?.close();
  });

  async function pedir(ruta: string, token: string, metodo = 'GET', cuerpo?: unknown): Promise<{ estado: number; cuerpo: any }> {
    const r = await fetch(`${url}/api/${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'x-cuenta-id': cuentaId },
      ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
    });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null };
  }

  it('cada ruta pide el permiso del módulo; ajustar y aprobar, la acción reservada', () => {
    const p = ControladorInventario.prototype as unknown as Record<string, unknown>;
    const reservadas = ['ajustar', 'aprobar'];
    for (const nombre of Object.getOwnPropertyNames(ControladorInventario.prototype).filter(n => n !== 'constructor')) {
      assert.equal(Reflect.getMetadata(PERMISO, p[nombre] as object), reservadas.includes(nombre) ? 'inventario:aprobar-ajustes' : 'inventario:gestionar', nombre);
    }
  });

  it('Gestión del negocio lo usa entero; la asesora no ve el módulo (403)', async () => {
    const b = await pedir('inventario/bodegas', quien.admin, 'POST', { nombre: 'Bodega principal', tipo: 'principal', grupo: null });
    assert.equal(b.estado, 201);
    const p = await pedir('inventario/productos', quien.admin, 'POST', jeringa);
    assert.equal(p.estado, 201);
    assert.equal((await pedir('inventario/movimientos', quien.admin, 'POST', { tipo: 'entrada', productoId: p.cuerpo.id, cantidad: 4, bodegaDestinoId: b.cuerpo.id })).estado, 201);
    assert.equal((await pedir(`inventario/productos/codigo/${jeringa.codigoBarras}`, quien.admin)).cuerpo.existencias, 4);
    assert.equal((await pedir('inventario/productos/codigo/999999', quien.admin)).estado, 404);
    assert.equal((await pedir('inventario/resumen', quien.asesora)).estado, 403);
    assert.equal((await pedir('inventario/movimientos', quien.asesora, 'POST', {})).estado, 403);
  });

  it('con el módulo y sin la acción reservada: registra y cuenta, pero no ajusta ni aprueba (403)', async () => {
    const bodega = (await pedir('inventario/bodegas', quien.bodega)).cuerpo[0];
    const producto = (await pedir('inventario/productos', quien.bodega)).cuerpo[0];
    const lote = (await pedir(`inventario/productos/${producto.id}/lotes`, quien.bodega)).cuerpo[0];
    const arqueo = await pedir('inventario/arqueos', quien.bodega, 'POST', { bodegaId: bodega.id });
    assert.equal(arqueo.estado, 201);
    assert.equal((await pedir(`inventario/arqueos/${arqueo.cuerpo.id}/conteo`, quien.bodega, 'PUT', { loteId: lote.id, contado: 3 })).estado, 200);
    assert.equal((await pedir(`inventario/arqueos/${arqueo.cuerpo.id}/aprobar`, quien.bodega, 'POST')).estado, 403);
    assert.equal((await pedir('inventario/ajustes', quien.bodega, 'POST', { productoId: producto.id, bodegaId: bodega.id, loteId: lote.id, diferencia: 1, nota: 'x' })).estado, 403);
    const aprobado = await pedir(`inventario/arqueos/${arqueo.cuerpo.id}/aprobar`, quien.admin, 'POST');
    assert.equal(aprobado.estado, 200);
    assert.equal(aprobado.cuerpo.lineas[0].diferencia, -1);
  });
});
