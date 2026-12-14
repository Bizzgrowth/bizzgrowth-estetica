import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { validarNuevoPago, validarUnionOrden } from '../../contratos/src/index';
import { CasosAnonimizarCliente } from '../src/modulos/crm/anonimizar-cliente';
import { CasosOrdenes, saldoDeOrden } from '../src/modulos/ordenes/casos-ordenes';
import { CasosPagos } from '../src/modulos/pagos/casos-pagos';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Un pago unido a una orden (187): el saldo por cobrar de la orden es su total menos los pagos validados unidos a ella;
 * lo que espera validación se ve aparte y no lo baja; un rechazo no cuenta. Validar más que el saldo pide confirmarlo
 * («a favor del cliente»). Un pago viejo se une o se desune a mano y queda en la auditoría. La orden tiene que ser
 * del mismo cliente y estar emitida. Funciona igual con el cliente anonimizado. Datos inventados.
 */

const CLAVE = { cifradoClave: Buffer.alloc(32, 7) };
const PNG = (() => {
  const b = Buffer.alloc(2048, 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  return b.toString('base64');
})();

describe('contrato: orden en el cobro', () => {
  it('la orden es opcional y, si viene, es un UUID; unir acepta null para desunir', () => {
    const base = { clienteId: '00000000-0000-4000-8000-000000000001', concepto: 'Abono [EJEMPLO]', montoCop: 1000 };
    assert.equal(validarNuevoPago(base).valor?.ordenId, null);
    assert.deepEqual(validarNuevoPago({ ...base, ordenId: 'no-es-un-id' }).detalles.map(d => d.campo), ['ordenId']);
    assert.deepEqual(validarUnionOrden({ ordenId: null }).valor, { ordenId: null });
    assert.equal(validarUnionOrden({}).valor, null);
    assert.equal(validarUnionOrden({ ordenId: 'x' }).valor, null);
  });

  it('el saldo nunca es negativo: lo pagado de más queda a favor', () => {
    assert.deepEqual(saldoDeOrden(5_000_000, 1_000_000), { saldoCop: 4_000_000, aFavorCop: 0 });
    assert.deepEqual(saldoDeOrden(1_000_000, 1_200_000), { saldoCop: 0, aFavorCop: 200_000 });
  });
});

describe('casos: el saldo de la orden con abonos', () => {
  let pg: PGlite;
  let ctx: ReturnType<typeof contextoDe>;
  let cuentaId = '';
  let pagos: CasosPagos;
  let ordenes: CasosOrdenes;
  let db: ReturnType<typeof baseConTransaccion>;
  let cliente = '';
  let otroCliente = '';
  let ordenId = '';

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gestión [EJEMPLO]', ['ADMIN']));
    cliente = await crearCliente(pg, cuentaId);
    otroCliente = await crearCliente(pg, cuentaId, { telefono: '+573000000999' });
    const proc = await crearServicio(pg, cuentaId, 'Servicio [EJEMPLO]');
    await pg.query(`UPDATE servicios SET precio_referencia_cop = 1000000 WHERE id = $1`, [proc]);
    db = baseConTransaccion(pg);
    const auditor = new Auditor(db as never);
    pagos = new CasosPagos(db as never, auditor, { crearEnlace: async () => { throw new Error('sin pasarela'); } } as never, CLAVE);
    ordenes = new CasosOrdenes(db as never, auditor, cifradorTransparente as never);
    // Orden de $5.000.000 (cinco sesiones de $1.000.000), emitida.
    const orden = await ordenes.crear(ctx, { clienteId: cliente, items: [{ servicioId: proc, cantidad: 5 }] });
    await ordenes.emitir(ctx, orden.id);
    ordenId = orden.id;
  });
  after(async () => {
    await pg?.close();
  });

  const cobro = async (montoCop: number, conComprobante = true) => {
    const pago = await pagos.crear(ctx, { clienteId: cliente, ordenId, concepto: 'Abono [EJEMPLO]', montoCop });
    if (conComprobante) await pagos.registrarComprobante(ctx, pago.id, { nombreArchivo: `c-${montoCop}.png`, tipoMime: 'image/png', contenidoBase64: PNG });
    return pago;
  };

  it('un abono por validar no baja el saldo; validado, sí; el rechazado no cuenta', async () => {
    const primero = await cobro(1_000_000);
    assert.equal(primero.ordenId, ordenId);
    let orden = await ordenes.obtener(ctx, ordenId);
    assert.equal(orden.totalCop, 5_000_000);
    assert.equal(orden.porValidarCop, 1_000_000);
    assert.equal(orden.saldoCop, 5_000_000, 'lo que espera validación no baja el saldo');

    await pagos.validar(ctx, primero.id);
    orden = await ordenes.obtener(ctx, ordenId);
    assert.equal(orden.pagadoCop, 1_000_000);
    assert.equal(orden.porValidarCop, 0);
    assert.equal(orden.saldoCop, 4_000_000);
    assert.equal(orden.pendienteCop, 5_000_000, 'lo que falta por hacer no cambia con un pago');

    const rechazado = await cobro(500_000);
    await pagos.rechazar(ctx, rechazado.id, { motivo: 'No entró a la cuenta [EJEMPLO]' });
    orden = await ordenes.obtener(ctx, ordenId);
    assert.equal(orden.saldoCop, 4_000_000);
    assert.equal(orden.porValidarCop, 0);

    const cartera = await ordenes.cartera(ctx);
    assert.equal(cartera.items.find(i => i.clienteId === cliente)?.saldoCop, 4_000_000);
    assert.equal(cartera.totalSaldoCop, 4_000_000);
    assert.equal(cartera.totalPendienteCop, 5_000_000);
  });

  it('validar más que el saldo pide confirmar lo que queda a favor; confirmado, valida y lo deja en la auditoría', async () => {
    await cobro(3_000_000).then(p => pagos.validar(ctx, p.id));
    const excede = await cobro(1_500_000);
    await assert.rejects(pagos.validar(ctx, excede.id), (e: unknown) => {
      assert.ok(e instanceof ErrorReglaNegocio);
      assert.match((e as Error).message, /\$500\.000 a favor del cliente/);
      return true;
    });
    const validado = await pagos.validar(ctx, excede.id, { aceptarExcedente: true });
    assert.equal(validado.estado, 'validado_humano');
    const orden = await ordenes.obtener(ctx, ordenId);
    assert.equal(orden.saldoCop, 0);
    assert.equal(orden.aFavorCop, 500_000);
    const filas = await auditoriaDe(pg, 'pago_validado');
    assert.equal(filas.at(-1)?.despues.aFavorCop, 500_000);
    assert.equal(filas.at(-1)?.despues.ordenId, ordenId);
  });

  it('un pago viejo sin orden se une y se desune a mano, con auditoría; solo a una orden emitida del mismo cliente', async () => {
    const viejo = await pagos.crear(ctx, { clienteId: cliente, concepto: 'Abono viejo [EJEMPLO]', montoCop: 200_000 });
    assert.equal(viejo.ordenId, null);
    const unido = await pagos.unirOrden(ctx, viejo.id, { ordenId });
    assert.equal(unido.ordenId, ordenId);
    assert.equal(typeof unido.ordenNumero, 'number');
    const desunido = await pagos.unirOrden(ctx, viejo.id, { ordenId: null });
    assert.equal(desunido.ordenId, null);
    assert.equal((await auditoriaDe(pg, 'pago_unido_orden')).at(-1)?.despues.ordenId, ordenId);
    assert.equal((await auditoriaDe(pg, 'pago_desunido_orden')).at(-1)?.antes.ordenId, ordenId);

    await assert.rejects(pagos.unirOrden(ctx, viejo.id, { ordenId: 'x' }), ErrorValidacion);
    await assert.rejects(pagos.unirOrden(ctx, viejo.id, { ordenId: '00000000-0000-4000-8000-000000000999' }), ErrorNoEncontrado);
    const ajeno = await pagos.crear(ctx, { clienteId: otroCliente, concepto: 'Abono [EJEMPLO]', montoCop: 1000 });
    await assert.rejects(pagos.unirOrden(ctx, ajeno.id, { ordenId }), /otro cliente/);
    await assert.rejects(pagos.crear(ctx, { clienteId: otroCliente, ordenId, concepto: 'Abono [EJEMPLO]', montoCop: 1000 }), /otro cliente/);
    const borrador = await ordenes.crear(ctx, { clienteId: cliente, items: [{ servicioId: (await ordenes.obtener(ctx, ordenId)).items[0]!.servicioId }] });
    await assert.rejects(pagos.unirOrden(ctx, viejo.id, { ordenId: borrador.id }), /emitida/);
  });

  it('las órdenes del cliente para el cobro traen su saldo; el resumen cuenta lo validado hoy y este mes', async () => {
    const lista = await pagos.ordenesDeCliente(ctx, cliente);
    const orden = lista.find(o => o.id === ordenId);
    assert.deepEqual({ total: orden?.totalCop, pagado: orden?.pagadoCop, saldo: orden?.saldoCop }, { total: 5_000_000, pagado: 5_500_000, saldo: 0 });
    assert.equal((await pagos.ordenesDeCliente(ctx, otroCliente)).length, 0);
    const resumen = await pagos.resumen(ctx);
    assert.equal(resumen.cobradoHoy.montoCop, 5_500_000);
    assert.equal(resumen.cobradoMes.cantidad, 3);
    assert.equal(resumen.rechazados.cantidad, 1);
    assert.equal(resumen.porValidar.cantidad, 0);
  });

  it('con el cliente anonimizado, la orden, sus pagos y el saldo siguen funcionando', async () => {
    const anonimizar = new CasosAnonimizarCliente(db as never, cifradorTransparente as never, new Auditor(db as never), null, null);
    await anonimizar.anonimizar(ctx, cliente, { motivo: 'Lo pidió por correo [EJEMPLO]', confirmacion: 'ANONIMIZAR' });
    const orden = await ordenes.obtener(ctx, ordenId);
    assert.equal(orden.pagadoCop, 5_500_000);
    const nuevo = await pagos.crear(ctx, { clienteId: cliente, ordenId, concepto: 'Abono [EJEMPLO]', montoCop: 1000 });
    assert.equal(nuevo.ordenId, ordenId);
    assert.equal((await pagos.ordenesDeCliente(ctx, cliente)).length, 1);
  });

  it('orden de $5.000.000 con $1.000.000 hecho deja $4.000.000 por hacer; un abono de $2.000.000 deja $3.000.000 por pagar', async () => {
    const proc = (await ordenes.obtener(ctx, ordenId)).items[0]!.servicioId;
    const otro = await crearServicio(pg, cuentaId, 'Otro servicio [EJEMPLO]');
    await pg.query(`UPDATE servicios SET precio_referencia_cop = 4000000 WHERE id = $1`, [otro]);
    const orden = await ordenes.crear(ctx, { clienteId: otroCliente, items: [{ servicioId: proc }, { servicioId: otro }] });
    await ordenes.emitir(ctx, orden.id);
    const sesion = (await ordenes.obtener(ctx, orden.id)).items.find(i => i.precioUnitarioCop === 1_000_000)!;
    await ordenes.marcarItem(ctx, orden.id, sesion.id, true);
    let vista = await ordenes.obtener(ctx, orden.id);
    assert.deepEqual(
      { total: vista.totalCop, hecho: vista.ejecutadoCop, porHacer: vista.pendienteCop, pagado: vista.pagadoCop, porPagar: vista.saldoCop },
      { total: 5_000_000, hecho: 1_000_000, porHacer: 4_000_000, pagado: 0, porPagar: 5_000_000 },
      'lo hecho no es lo pagado',
    );
    const abono = await pagos.crear(ctx, { clienteId: otroCliente, ordenId: orden.id, concepto: 'Abono [EJEMPLO]', montoCop: 2_000_000 });
    await pagos.registrarComprobante(ctx, abono.id, { nombreArchivo: 'anexo11.png', tipoMime: 'image/png', contenidoBase64: PNG });
    await pagos.validar(ctx, abono.id);
    vista = await ordenes.obtener(ctx, orden.id);
    assert.deepEqual(
      { porHacer: vista.pendienteCop, pagado: vista.pagadoCop, porPagar: vista.saldoCop },
      { porHacer: 4_000_000, pagado: 2_000_000, porPagar: 3_000_000 },
      'lo pagado no es lo hecho',
    );
    const fila = (await ordenes.cartera(ctx)).items.find(i => i.clienteId === otroCliente);
    assert.deepEqual({ porHacer: fila?.pendienteCop, porPagar: fila?.saldoCop }, { porHacer: 4_000_000, porPagar: 3_000_000 });
  });

  it('el resumen cuenta los validados y todos, igual que la lista; los de demostración no salen en ninguno', async () => {
    const demo = await pagos.crear(ctx, { clienteId: otroCliente, concepto: 'Abono de demostración [EJEMPLO]', montoCop: 7000 });
    await pg.query(`UPDATE pagos SET es_demo = true WHERE id = $1`, [demo.id]);
    const resumen = await pagos.resumen(ctx);
    const todos = await pagos.listar(ctx, undefined, 50);
    const validados = await pagos.listar(ctx, 'validado_humano', 50);
    assert.ok(!todos.items.some(p => p.id === demo.id), 'el pago de demostración no sale en la lista');
    assert.equal(resumen.todos.cantidad, todos.items.length);
    assert.equal(resumen.validados.cantidad, validados.items.length);
    assert.equal(resumen.porValidar.cantidad, (await pagos.listar(ctx, 'pago_pendiente_validacion', 50)).items.length);
  });

  it('las órdenes salen por número, de la más nueva a la más vieja, sin las de demostración; el cursor sigue el número', async () => {
    const proc = (await ordenes.obtener(ctx, ordenId)).items[0]!.servicioId;
    const saldoAntes = (await ordenes.cartera(ctx)).items.find(i => i.clienteId === otroCliente)?.saldoCop;
    const demo = await ordenes.crear(ctx, { clienteId: otroCliente, items: [{ servicioId: proc }] });
    await ordenes.emitir(ctx, demo.id);
    await pg.query(`UPDATE ordenes_servicio SET es_demo = true, creado_en = now() + interval '1 day' WHERE id = $1`, [demo.id]);
    // Una orden vieja creada «después»: el orden lo da el número, no la fecha.
    await pg.query(`UPDATE ordenes_servicio SET creado_en = now() + interval '2 days' WHERE id = $1`, [ordenId]);
    const lista = await ordenes.listar(ctx, undefined, 50);
    const numeros = lista.items.map(o => o.numero);
    assert.deepEqual(numeros, [...numeros].sort((a, b) => b - a));
    assert.ok(!lista.items.some(o => o.id === demo.id));
    const primera = await ordenes.listar(ctx, undefined, 1);
    assert.equal(primera.items[0]!.numero, numeros[0]);
    const segunda = await ordenes.listar(ctx, undefined, 1, primera.siguienteCursor);
    assert.equal(segunda.items[0]!.numero, numeros[1]);
    await assert.rejects(ordenes.listar(ctx, undefined, 1, 'no-es-un-cursor'), ErrorValidacion);
    assert.equal((await ordenes.cartera(ctx)).items.find(i => i.clienteId === otroCliente)?.saldoCop, saldoAntes, 'la cartera no suma la de demostración');
  });

  it('una orden en borrador se borra con sus ítems y queda en la auditoría; una emitida no', async () => {
    const proc = (await ordenes.obtener(ctx, ordenId)).items[0]!.servicioId;
    const borrador = await ordenes.crear(ctx, { clienteId: otroCliente, items: [{ servicioId: proc, cantidad: 2 }] });
    assert.deepEqual(await ordenes.borrarBorrador(ctx, borrador.id), { borrada: true });
    await assert.rejects(ordenes.obtener(ctx, borrador.id), ErrorNoEncontrado);
    const items = await pg.query(`SELECT 1 FROM items_orden WHERE orden_id = $1`, [borrador.id]);
    assert.equal(items.rows.length, 0);
    const registro = (await auditoriaDe(pg, 'orden_borrada')).find(f => f.recurso_id === borrador.id);
    assert.equal(registro?.antes?.estado, 'borrador', 'queda en la auditoría con lo que tenía');
    await assert.rejects(ordenes.borrarBorrador(ctx, ordenId), /Solo se borra una orden en borrador/);
    await assert.rejects(ordenes.borrarBorrador(ctx, '00000000-0000-4000-8000-000000000999'), ErrorNoEncontrado);
    assert.equal((await ordenes.obtener(ctx, ordenId)).estado, 'emitida');
  });
});
