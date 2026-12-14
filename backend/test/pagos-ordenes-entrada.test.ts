import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Module, type LoggerService } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { PGlite } from '@electric-sql/pglite';
import {
  CANTIDAD_MAXIMA_ITEM_ORDEN,
  NOTAS_ORDEN_MAX,
  TAMANO_MAXIMO_COMPROBANTE,
  TAMANO_MINIMO_COMPROBANTE,
  esBase64,
  pdfCompleto,
  nombreComprobante,
  tipoComprobanteReal,
  validarComprobante,
  validarNuevaOrden,
  validarNuevoPago,
} from '../../contratos/src/index';
import { ControladorOrdenes, ControladorPagos } from '../src/modulos/http/controladores';
import { CasosOrdenes } from '../src/modulos/ordenes/casos-ordenes';
import { CasosPagos } from '../src/modulos/pagos/casos-pagos';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { lectorComprobante } from '../src/nucleo/lector-comprobante';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Lo que entra por Pagos y Órdenes: ids con forma de UUID (404/422, nunca 500), tipos estrictos, topes que no
 * desbordan las columnas, y el comprobante comprobado por sus bytes (JPG, PNG, WEBP o PDF, hasta 5 MB), con la ruta
 * puesta por el servidor y un aviso si el mismo archivo ya está en otro pago. Datos inventados.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const lectorJson = (require('body-parser') as { json: (o: { limit: string | number }) => (req: unknown, res: unknown, next: (e?: unknown) => void) => void }).json;
/** Clave de cifrado de prueba (la de producción vive en el entorno, nunca aquí). */
const CLAVE = { cifradoClave: Buffer.alloc(32, 7) };
const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

const GUIONES = '-'.repeat(36);
const ID = '00000000-0000-4000-8000-000000000001';
/** Un archivo de `bytes` bytes que empieza como un PNG (la firma basta para el tipo). Por omisión, del tamaño mínimo y algo más. */
const png = (bytes = 2048) => {
  const b = Buffer.alloc(bytes, 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  return b;
};
const jpg = (bytes = 2048) => {
  const b = Buffer.alloc(bytes, 3);
  b[0] = 0xff;
  b[1] = 0xd8;
  b[2] = 0xff;
  return b;
};

describe('contrato: pagos y órdenes', () => {
  it('el pago exige ids UUID de verdad y el valor como número entero', () => {
    const base = { clienteId: ID, concepto: 'Abono de asesoría', montoCop: 50000 };
    assert.deepEqual(validarNuevoPago(base).detalles, []);
    assert.deepEqual(validarNuevoPago({ ...base, clienteId: GUIONES }).detalles.map(d => d.campo), ['clienteId']);
    assert.deepEqual(validarNuevoPago({ ...base, citaId: GUIONES }).detalles.map(d => d.campo), ['citaId']);
    assert.deepEqual(validarNuevoPago({ ...base, montoCop: '50000' }).detalles.map(d => d.campo), ['montoCop']);
    assert.deepEqual(validarNuevoPago({ ...base, montoCop: 50_000_001 }).detalles.map(d => d.campo), ['montoCop']);
    assert.deepEqual(validarNuevoPago({ ...base, concepto: 'x'.repeat(201) }).detalles.map(d => d.campo), ['concepto']);
  });

  it('la orden limita cantidad, renglones y notas, y exige ids UUID', () => {
    const base = { clienteId: ID, items: [{ servicioId: ID }] };
    assert.deepEqual(validarNuevaOrden(base).valor?.items, [{ servicioId: ID, cantidad: 1 }]);
    const campos = (extra: Record<string, unknown>) => validarNuevaOrden({ ...base, ...extra }).detalles.map(d => d.campo);
    assert.deepEqual(campos({ clienteId: GUIONES }), ['clienteId']);
    assert.deepEqual(campos({ profesionalId: GUIONES }), ['profesionalId']);
    assert.deepEqual(campos({ items: [{ servicioId: GUIONES }] }), ['items']);
    assert.deepEqual(campos({ items: [{ servicioId: ID, cantidad: 3_000_000_000 }] }), ['items']);
    assert.deepEqual(campos({ items: [{ servicioId: ID, cantidad: CANTIDAD_MAXIMA_ITEM_ORDEN + 1 }] }), ['items']);
    assert.deepEqual(campos({ items: [{ servicioId: ID, cantidad: '2' }] }), ['items']);
    assert.deepEqual(campos({ items: [{ servicioId: ID, cantidad: CANTIDAD_MAXIMA_ITEM_ORDEN }] }), []);
    assert.deepEqual(campos({ items: Array.from({ length: 51 }, () => ({ servicioId: ID })) }), ['items']);
    assert.deepEqual(campos({ notas: 'n'.repeat(NOTAS_ORDEN_MAX) }), []);
    assert.deepEqual(campos({ notas: 'n'.repeat(100_000) }), ['notas']);
    assert.deepEqual(campos({ notas: 12 }), ['notas']);
  });

  it('el tipo del comprobante sale de sus bytes; el base64 tiene que estar bien formado', () => {
    assert.equal(tipoComprobanteReal(png()), 'image/png');
    assert.equal(tipoComprobanteReal(jpg()), 'image/jpeg');
    assert.equal(tipoComprobanteReal(Buffer.from('%PDF-1.7\n...')), 'application/pdf');
    assert.equal(tipoComprobanteReal(Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 ', 'latin1')), 'image/webp');
    assert.equal(tipoComprobanteReal(Buffer.from('esto no es una imagen')), null);
    assert.equal(tipoComprobanteReal(Buffer.from('MZ\x90\x00', 'latin1')), null);
    assert.equal(esBase64('esto no es base64 !!! <script>'), false);
    assert.equal(esBase64(png().toString('base64')), true);
    // Un PDF entero empieza con %PDF- y cierra con %%EOF (con saltos de línea detrás); cortado o sin cabecera, no.
    const cuerpo = Buffer.alloc(2000, 0x41);
    assert.equal(pdfCompleto(Buffer.concat([Buffer.from('%PDF-1.7\n'), cuerpo, Buffer.from('\n%%EOF\r\n\n')])), true);
    assert.equal(pdfCompleto(Buffer.concat([Buffer.from('%PDF-1.7\n'), cuerpo])), false);
    assert.equal(pdfCompleto(Buffer.concat([Buffer.from('%PDF-1.7\n%%EOF\n'), cuerpo])), false, 'el %%EOF tiene que estar al final');
    assert.equal(pdfCompleto(Buffer.concat([cuerpo, Buffer.from('\n%%EOF')])), false);
  });

  it('/012: el comprobante pesa hasta 5 MB, el nombre cabe en la columna y la «ruta» del cliente se ignora', () => {
    const base = { nombreArchivo: 'comprobante.png', tipoMime: 'image/png', contenidoBase64: png().toString('base64') };
    assert.deepEqual(validarComprobante({ ...base, ruta: '/etc/shadow' }).valor, { nombreArchivo: 'comprobante.png', contenidoBase64: base.contenidoBase64 });
    assert.deepEqual(validarComprobante({ ...base, contenidoBase64: 'esto no es base64 !!! <script>' }).detalles.map(d => d.campo), ['contenidoBase64']);
    assert.deepEqual(validarComprobante({ ...base, contenidoBase64: png(TAMANO_MAXIMO_COMPROBANTE).toString('base64') }).detalles, []);
    assert.deepEqual(validarComprobante({ ...base, contenidoBase64: png(TAMANO_MAXIMO_COMPROBANTE + 1).toString('base64') }).detalles, [
      { campo: 'contenidoBase64', mensaje: 'El comprobante pesa más de 5 MB.' },
    ]);
    assert.deepEqual(validarComprobante({ ...base, nombreArchivo: 'a'.repeat(100_000) }).detalles.map(d => d.campo), ['nombreArchivo']);
    assert.equal(validarComprobante({ ...base, nombreArchivo: '../../etc/passwd' }).valor?.nombreArchivo, 'passwd');
    // Nota del un archivo de menos de 1 KB no es un comprobante (ni el «PDF» de 8 bytes ni una foto vacía).
    assert.deepEqual(validarComprobante({ ...base, contenidoBase64: png(TAMANO_MINIMO_COMPROBANTE).toString('base64') }).detalles, []);
    for (const corto of [png(TAMANO_MINIMO_COMPROBANTE - 1), Buffer.from('%PDF-1.4')]) {
      assert.deepEqual(validarComprobante({ ...base, contenidoBase64: corto.toString('base64') }).detalles, [
        { campo: 'contenidoBase64', mensaje: 'El archivo está vacío o incompleto. Adjunta la foto o el PDF del comprobante.' },
      ]);
    }
    // El panel recorta el nombre largo antes de enviarlo, conservando la extensión.
    const largo = nombreComprobante(`${'f'.repeat(300)}.jpeg`);
    assert.equal(largo.length, 200);
    assert.ok(largo.endsWith('.jpeg'));
  });
});

describe('casos: pagos y órdenes con entradas malas', () => {
  let pg: PGlite;
  let ctx: ReturnType<typeof contextoDe>;
  let pagos: CasosPagos;
  let ordenes: CasosOrdenes;
  let cliente = '';
  let servicio = '';

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    const cuentaId = await crearCuenta(pg);
    ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Recepción [EJEMPLO]', ['ADMIN']));
    cliente = await crearCliente(pg, cuentaId);
    servicio = await crearServicio(pg, cuentaId, 'Servicio [EJEMPLO]');
    const db = baseConTransaccion(pg);
    const auditor = new Auditor(db as never);
    pagos = new CasosPagos(db as never, auditor, { crearEnlace: async () => { throw new Error('sin pasarela'); } } as never, CLAVE);
    ordenes = new CasosOrdenes(db as never, auditor, cifradorTransparente as never);
  });
  after(async () => {
    await pg?.close();
  });

  const nuevoPago = () => pagos.crear(ctx, { clienteId: cliente, concepto: 'Abono [EJEMPLO]', montoCop: 50000 });

  it('ids mal formados dan 422 al crear y 404 al pedir, sin llegar a la base', async () => {
    await assert.rejects(pagos.crear(ctx, { clienteId: GUIONES, concepto: 'Abono', montoCop: 1000 }), ErrorValidacion);
    await assert.rejects(pagos.crear(ctx, { clienteId: cliente, citaId: GUIONES, concepto: 'Abono', montoCop: 1000 }), ErrorValidacion);
    await assert.rejects(pagos.obtener(ctx, GUIONES), ErrorNoEncontrado);
    await assert.rejects(pagos.registrarComprobante(ctx, 'no-es-un-id', {}), ErrorNoEncontrado);
    await assert.rejects(ordenes.crear(ctx, { clienteId: GUIONES, items: [{ servicioId: servicio }] }), ErrorValidacion);
    await assert.rejects(ordenes.crear(ctx, { clienteId: cliente, items: [{ servicioId: GUIONES }] }), ErrorValidacion);
    await assert.rejects(ordenes.crear(ctx, { clienteId: cliente, profesionalId: GUIONES, items: [{ servicioId: servicio }] }), ErrorValidacion);
    await assert.rejects(ordenes.obtener(ctx, GUIONES), ErrorNoEncontrado);
    await assert.rejects(ordenes.emitir(ctx, GUIONES), ErrorNoEncontrado);
  });

  it('cantidad de 3.000 millones, notas de 100.000 caracteres y valor en texto dan 422', async () => {
    await assert.rejects(ordenes.crear(ctx, { clienteId: cliente, items: [{ servicioId: servicio, cantidad: 3_000_000_000 }] }), ErrorValidacion);
    await assert.rejects(ordenes.crear(ctx, { clienteId: cliente, notas: 'n'.repeat(100_000), items: [{ servicioId: servicio }] }), ErrorValidacion);
    await assert.rejects(pagos.crear(ctx, { clienteId: cliente, concepto: 'Abono', montoCop: '50000' }), ErrorValidacion);
    const orden = await ordenes.crear(ctx, { clienteId: cliente, notas: 'Plan de la asesoría', items: [{ servicioId: servicio, cantidad: 3 }] });
    assert.equal(orden.items[0]!.cantidad, 3);
    await ordenes.emitir(ctx, orden.id);
    await assert.rejects(ordenes.marcarItem(ctx, orden.id, GUIONES, true), ErrorNoEncontrado);
  });

  it('un comprobante que no es imagen ni PDF no entra y el pago no se puede validar', async () => {
    const pago = await nuevoPago();
    await assert.rejects(
      pagos.registrarComprobante(ctx, pago.id, { nombreArchivo: 'comprobante.png', tipoMime: 'image/png', contenidoBase64: 'esto no es base64 !!! <script>' }),
      ErrorValidacion,
    );
    await assert.rejects(
      pagos.registrarComprobante(ctx, pago.id, { nombreArchivo: 'comprobante.png', tipoMime: 'image/png', contenidoBase64: Buffer.from(`<script>alert(1)</script>${' '.repeat(2000)}`).toString('base64') }),
      (e: ErrorValidacion) => (assert.match(e.detalles[0]!.mensaje, /no es una imagen JPG, PNG, WEBP ni un PDF/), true),
    );
    assert.equal((await pagos.obtener(ctx, pago.id)).estado, 'iniciado');
    await assert.rejects(pagos.validar(ctx, pago.id), /No hay comprobante que validar/);
  });

  it('nota del un PDF cortado o de 8 bytes no entra como comprobante y el pago no se puede validar', async () => {
    const pago = await nuevoPago();
    await assert.rejects(
      pagos.registrarComprobante(ctx, pago.id, { nombreArchivo: 'c.pdf', tipoMime: 'application/pdf', contenidoBase64: Buffer.from('%PDF-1.4').toString('base64') }),
      (e: ErrorValidacion) => (assert.equal(e.message, 'El archivo está vacío o incompleto. Adjunta la foto o el PDF del comprobante.'), true),
    );
    const cortado = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(3000, 0x41)]);
    await assert.rejects(
      pagos.registrarComprobante(ctx, pago.id, { nombreArchivo: 'c.pdf', tipoMime: 'application/pdf', contenidoBase64: cortado.toString('base64') }),
      (e: ErrorValidacion) => (assert.equal(e.message, 'El PDF está dañado o incompleto. Descárgalo otra vez y vuelve a adjuntarlo.'), true),
    );
    assert.equal((await pagos.obtener(ctx, pago.id)).estado, 'iniciado');
    await assert.rejects(pagos.validar(ctx, pago.id), /No hay comprobante que validar/);
  });

  it('el tipo y la ruta los pone el servidor; el mismo archivo en otro pago trae un aviso (no bloquea)', async () => {
    const uno = await nuevoPago();
    const dos = await nuevoPago();
    const archivo = jpg(2048).toString('base64');
    // Declarado como PNG, con «ruta» y nombre con carpetas: se guarda JPEG, con la ruta del servidor y solo el nombre.
    const primero = await pagos.registrarComprobante(ctx, uno.id, { nombreArchivo: '../../etc/passwd', tipoMime: 'image/png', contenidoBase64: archivo, ruta: '/etc/shadow' });
    assert.equal(primero.estado, 'pago_pendiente_validacion');
    assert.equal(primero.aviso, null);
    const fila = (await pg.query<{ id: string; nombre_archivo: string; tipo_mime: string; ruta_almacenamiento: string | null; hash_contenido: string }>(
      `SELECT id, nombre_archivo, tipo_mime, ruta_almacenamiento, hash_contenido FROM comprobantes WHERE pago_id = $1`,
      [uno.id],
    )).rows[0]!;
    assert.deepEqual([fila.nombre_archivo, fila.tipo_mime, fila.ruta_almacenamiento], ['passwd', 'image/jpeg', `crm:comprobante/${fila.id}`]);
    assert.match(fila.hash_contenido, /^[0-9a-f]{64}$/);

    const segundo = await pagos.registrarComprobante(ctx, dos.id, { nombreArchivo: 'otro.jpg', tipoMime: 'image/jpeg', contenidoBase64: archivo });
    assert.equal(segundo.estado, 'pago_pendiente_validacion', 'el repetido no se bloquea');
    assert.equal(segundo.aviso, 'Este mismo comprobante ya está en otro pago. Revísalo antes de validar.');
    const auditoria = (await pg.query<{ despues: { mismoComprobanteEn?: string[] } }>(
      `SELECT despues FROM auditoria WHERE accion = 'comprobante_registrado' AND recurso_id = $1`,
      [dos.id],
    )).rows[0]!;
    assert.deepEqual(auditoria.despues.mismoComprobanteEn, [uno.id]);
    assert.equal((await pagos.validar(ctx, dos.id)).estado, 'validado_humano', 'quien valida decide');
  });

  it('también reconoce un comprobante guardado antes con la huella del texto en base64', async () => {
    const viejo = await nuevoPago();
    const nuevo = await nuevoPago();
    const archivo = png(4096).toString('base64');
    const huellaTexto = createHash('sha256').update(archivo).digest('hex');
    await pg.query(
      `INSERT INTO comprobantes (id, pago_id, nombre_archivo, tipo_mime, hash_contenido) VALUES (gen_random_uuid(), $1, 'viejo.png', 'image/png', $2)`,
      [viejo.id, huellaTexto],
    );
    const r = await pagos.registrarComprobante(ctx, nuevo.id, { nombreArchivo: 'nuevo.png', tipoMime: 'image/png', contenidoBase64: archivo });
    assert.match(r.aviso ?? '', /ya está en otro pago/);
    // El de antes no tiene archivo guardado: la lista lo dice y abrirlo explica dónde buscarlo.
    const [delViejo] = await pagos.comprobantes(ctx, viejo.id);
    assert.equal(delViejo!.disponible, false);
    await assert.rejects(pagos.archivoComprobante(ctx, viejo.id, delViejo!.id), /no tiene archivo guardado en el CRM/);
  });

  it('el archivo se guarda cifrado y quien valida lo abre desde el pago (queda en la auditoría)', async () => {
    const pago = await nuevoPago();
    const archivo = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(3000, 0x41), Buffer.from('\n%%EOF\n')]);
    await pagos.registrarComprobante(ctx, pago.id, { nombreArchivo: 'transferencia.pdf', tipoMime: 'application/pdf', contenidoBase64: archivo.toString('base64') });
    const guardado = (await pg.query<{ contenido: Uint8Array; tamano_bytes: number }>(`SELECT contenido, tamano_bytes FROM comprobantes WHERE pago_id = $1`, [pago.id])).rows[0]!;
    assert.equal(guardado.tamano_bytes, archivo.length);
    assert.equal(Buffer.from(guardado.contenido).includes(Buffer.from('%PDF-')), false, 'en la base no queda en claro');

    const lista = await pagos.comprobantes(ctx, pago.id);
    assert.deepEqual(lista.map(c => [c.nombreArchivo, c.tipoMime, c.tamanoBytes, c.disponible, c.deMercadoPago, c.subidoPor]), [
      ['transferencia.pdf', 'application/pdf', archivo.length, true, false, 'Recepción [EJEMPLO]'],
    ]);
    const abierto = await pagos.archivoComprobante(ctx, pago.id, lista[0]!.id);
    assert.equal(abierto.tipoMime, 'application/pdf');
    assert.ok(abierto.contenido.equals(archivo));
    assert.equal((await pg.query(`SELECT 1 FROM auditoria WHERE accion = 'comprobante_abierto' AND recurso_id = $1`, [pago.id])).rows.length, 1);
    // Con otra clave no se abre: el cifrado es de verdad.
    const otra = new CasosPagos(baseConTransaccion(pg) as never, new Auditor(baseConTransaccion(pg) as never), {} as never, { cifradoClave: Buffer.alloc(32, 9) });
    await assert.rejects(otra.archivoComprobante(ctx, pago.id, lista[0]!.id));
    await assert.rejects(pagos.archivoComprobante(ctx, pago.id, GUIONES), ErrorNoEncontrado);
  });


});

describe('API por HTTP: el comprobante de una foto real', () => {
  let pg: PGlite;
  let app: NestExpressApplication;
  let url = '';
  let cuentaId = '';
  let persona = '';
  let cliente = '';

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    persona = await crearUsuario(pg, cuentaId, 'Recepción [EJEMPLO]', ['ADMIN']);
    cliente = await crearCliente(pg, cuentaId);
    const db = baseConTransaccion(pg);
    const auditor = new Auditor(db as never);
    const pagos = new CasosPagos(db as never, auditor, { crearEnlace: async () => { throw new Error('sin pasarela'); } } as never, CLAVE);
    const ordenes = new CasosOrdenes(db as never, auditor, cifradorTransparente as never);
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    // tsx no emite los tipos del constructor: se le dicen a Nest a mano.
    Reflect.defineMetadata('design:paramtypes', [CasosPagos], ControladorPagos);
    Reflect.defineMetadata('design:paramtypes', [CasosOrdenes], ControladorOrdenes);
    @Module({
      controllers: [ControladorPagos, ControladorOrdenes],
      providers: [{ provide: CasosPagos, useValue: pagos }, { provide: CasosOrdenes, useValue: ordenes }, { provide: APP_GUARD, useValue: guardia }],
    })
    class ModuloPrueba {}
    app = await NestFactory.create<NestExpressApplication>(ModuloPrueba, { logger: silencio });
    // Como en main.ts: el lector del comprobante antes del de 300 KB.
    app.use('/api/pagos/:id/comprobante', lectorComprobante(lectorJson));
    app.useBodyParser('json', { limit: '300kb' });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    url = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  after(async () => {
    await app?.close();
    await pg?.close();
  });

  async function pedir(ruta: string, metodo = 'GET', cuerpo?: unknown): Promise<{ estado: number; cuerpo: any }> {
    const r = await fetch(`${url}/api/${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${persona}`, 'Content-Type': 'application/json', 'x-cuenta-id': cuentaId },
      ...(cuerpo === undefined ? {} : { body: typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo) }),
    });
    const texto = await r.text();
    return { estado: r.status, cuerpo: texto ? JSON.parse(texto) : null };
  }

  it('fotos de 250 KB, 1 MB y 3 MB entran (201)', async () => {
    for (const bytes of [250 * 1024, 1024 * 1024, 3 * 1024 * 1024]) {
      const pago = await pedir('pagos', 'POST', { clienteId: cliente, concepto: 'Abono [EJEMPLO]', montoCop: 50000 });
      assert.equal(pago.estado, 201);
      const r = await pedir(`pagos/${pago.cuerpo.id}/comprobante`, 'POST', { nombreArchivo: 'foto.jpg', tipoMime: 'image/jpeg', contenidoBase64: jpg(bytes).toString('base64') });
      assert.equal(r.estado, 201, `${bytes} bytes`);
      assert.equal(r.cuerpo.estado, 'pago_pendiente_validacion');
      // Quien valida lo ve: la lista y el archivo, con su tipo, para abrirlo en el navegador.
      const lista = await pedir(`pagos/${pago.cuerpo.id}/comprobantes`);
      assert.equal(lista.estado, 200);
      const a = await fetch(`${url}/api/pagos/${pago.cuerpo.id}/comprobantes/${lista.cuerpo[0].id}/archivo`, {
        headers: { Authorization: `Bearer ${persona}`, 'x-cuenta-id': cuentaId },
      });
      assert.equal(a.status, 200);
      assert.equal(a.headers.get('content-type'), 'image/jpeg');
      assert.equal(a.headers.get('x-content-type-options'), 'nosniff');
      assert.match(a.headers.get('content-disposition') ?? '', /^inline; filename="foto.jpg"/);
      assert.equal((await a.arrayBuffer()).byteLength, bytes);
    }
  });

  it('más de 5 MB da 413 o 422 con mensaje, nunca 500', async () => {
    const pago = (await pedir('pagos', 'POST', { clienteId: cliente, concepto: 'Abono [EJEMPLO]', montoCop: 50000 })).cuerpo;
    // Dentro del tope del cuerpo pero el archivo pasa de 5 MB: 422.
    const poco = await pedir(`pagos/${pago.id}/comprobante`, 'POST', { nombreArchivo: 'foto.jpg', tipoMime: 'image/jpeg', contenidoBase64: jpg(TAMANO_MAXIMO_COMPROBANTE + 1024).toString('base64') });
    assert.equal(poco.estado, 422);
    assert.equal(poco.cuerpo.detalles[0].mensaje, 'El comprobante pesa más de 5 MB.');
    // El cuerpo entero pasa del tope: 413.
    const mucho = await pedir(`pagos/${pago.id}/comprobante`, 'POST', { nombreArchivo: 'foto.jpg', tipoMime: 'image/jpeg', contenidoBase64: jpg(6 * 1024 * 1024).toString('base64') });
    assert.equal(mucho.estado, 413);
    assert.equal(mucho.cuerpo.mensaje, 'El comprobante pesa más de 5 MB.');
  });

  it('basura, nombre de 100.000 caracteres e ids de 36 guiones dan 422/404', async () => {
    const pago = (await pedir('pagos', 'POST', { clienteId: cliente, concepto: 'Abono [EJEMPLO]', montoCop: 50000 })).cuerpo;
    const basura = await pedir(`pagos/${pago.id}/comprobante`, 'POST', { nombreArchivo: 'comprobante.png', tipoMime: 'image/png', contenidoBase64: 'esto no es base64 !!! <script>' });
    assert.equal(basura.estado, 422);
    const nombre = await pedir(`pagos/${pago.id}/comprobante`, 'POST', { nombreArchivo: 'a'.repeat(100_000), tipoMime: 'image/png', contenidoBase64: png().toString('base64') });
    assert.equal(nombre.estado, 422);
    assert.equal((await pedir(`pagos/${pago.id}/validar`, 'POST')).estado, 422, 'sin comprobante no se valida');
    assert.equal((await pedir('pagos', 'POST', { clienteId: GUIONES, concepto: 'Abono', montoCop: 1000 })).estado, 422);
    assert.equal((await pedir(`pagos/${GUIONES}`)).estado, 404);
    assert.equal((await pedir(`pagos/${GUIONES}/comprobante`, 'POST', { nombreArchivo: 'a.png', tipoMime: 'image/png', contenidoBase64: png().toString('base64') })).estado, 404);
    assert.equal((await pedir('ordenes', 'POST', { clienteId: GUIONES, items: [{ servicioId: GUIONES }] })).estado, 422);
    assert.equal((await pedir(`ordenes/${GUIONES}`)).estado, 404);
  });
});
