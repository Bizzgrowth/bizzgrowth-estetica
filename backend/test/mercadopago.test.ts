import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import type { PGlite } from '@electric-sql/pglite';
import { PERMISO_CONEXIONES, claveAvisosMercadoPagoDesde, tokenMercadoPagoDesde } from '../../contratos/src/index';
import {
  ErrorFirmaMercadoPago,
  ErrorMercadoPago,
  buscarPorReferencia,
  crearPreferencia,
  estadoDeLaReferencia,
  estadoDesdeMercadoPago,
  isoBogota,
  manifiestoMercadoPago,
  obtenerPago,
  verificarFirmaMercadoPago,
  type OpcionesMercadoPago,
} from '../src/integraciones/mercadopago/cliente';
import { PagosSimulados } from '../src/integraciones/mocks';
import { AlmacenConectores } from '../src/modulos/conectores-servicios/almacen-conectores';
import { CasosConectorMercadoPago, direccionAvisosMercadoPago, estadoMercadoPago, resumenMercadoPago } from '../src/modulos/mercadopago/conector-mercadopago';
import { ControladorAvisosMercadoPago, ControladorConectorMercadoPago } from '../src/modulos/mercadopago/controlador-mercadopago';
import { PagosMercadoPago } from '../src/modulos/mercadopago/pagos-mercadopago';
import { ReceptorAvisosMercadoPago, rutaComprobanteMercadoPago } from '../src/modulos/mercadopago/receptor-mercadopago';
import { DETALLE_MERCADO_PAGO_SIN_CONECTAR, sondaMercadoPago } from '../src/modulos/supervision/sondas-integraciones';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { PERMISO, PUBLICO, SIN_CUENTA } from '../src/nucleo/decoradores';
import { ErrorConflicto, ErrorNoAutenticado, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Mercado Pago real, apagado por defecto. Sin red: Mercado Pago es un servidor HTTP falso en 127.0.0.1 y la base es
 * PostgreSQL real (PGlite) con las migraciones del migrador. Lo que se fija:
 * - la firma `x-signature` (manifiesto `id:…;request-id:…;ts:…;`, HMAC-SHA256, ±5 min) y lo que se rechaza;
 * - el cliente: preferencia en COP con la referencia del CRM, lectura de un pago, búsqueda, token rechazado;
 * - la fila de «Conexiones»: secretos cifrados que no vuelven, segundo factor, no se enciende sin una prueba buena;
 * - la pasarela conmutable: apagada sigue la simulada; encendida sin terminar no inventa enlaces; conectada crea el
 *   enlace real;
 * - los avisos: sin firma, 401; aprobado deja un comprobante y pasa a la cola de validación (nunca `validado_humano`);
 *   el reenvío no duplica; otro valor no pasa; si Mercado Pago no responde, 503 para que reintente;
 * - el semáforo dice «sin conectar», «apagada» o lo que respondió Mercado Pago.
 * Datos inventados.
 */

//****  Mercado Pago falso  ****//

interface Peticion {
  metodo: string;
  ruta: string;
  autorizacion: string | undefined;
  cuerpo: unknown;
}

const TOKEN = 'APP_USR-1234567890123456-112726-abcdefabcdefabcdefabcdefabcdef12-99999999';
const CLAVE_AVISOS = 'clave-de-avisos-de-prueba-0123456789abcdef';

let servidor: Server;
let base: string;
const peticiones: Peticion[] = [];
/** Pagos que conoce el Mercado Pago falso, por número. */
const pagosFalsos = new Map<string, Record<string, unknown>>();
let caido = false;

function json(respuesta: ServerResponse, status: number, cuerpo: unknown): void {
  respuesta.writeHead(status, { 'content-type': 'application/json' });
  respuesta.end(JSON.stringify(cuerpo));
}

function manejar(peticion: IncomingMessage, respuesta: ServerResponse, texto: string): void {
  const ruta = peticion.url ?? '';
  peticiones.push({ metodo: peticion.method ?? '', ruta, autorizacion: peticion.headers['authorization'], cuerpo: texto ? JSON.parse(texto) : null });
  if (caido) return json(respuesta, 500, { message: 'internal_error' });
  if (peticion.headers['authorization'] !== `Bearer ${TOKEN}`) return json(respuesta, 401, { message: 'invalid_token' });
  if (peticion.method === 'POST' && ruta === '/checkout/preferences') {
    return json(respuesta, 201, { id: 'PREF-123', init_point: 'https://www.mercadopago.com.co/checkout/v1/redirect?pref_id=PREF-123' });
  }
  const pago = /^\/v1\/payments\/(\d+)$/u.exec(ruta);
  if (peticion.method === 'GET' && pago) {
    const encontrado = pagosFalsos.get(pago[1]!);
    return encontrado ? json(respuesta, 200, encontrado) : json(respuesta, 404, { message: 'Payment not found' });
  }
  if (peticion.method === 'GET' && ruta.startsWith('/v1/payments/search?')) {
    const referencia = new URLSearchParams(ruta.slice(ruta.indexOf('?') + 1)).get('external_reference');
    const resultados = [...pagosFalsos.values()].filter(p => p['external_reference'] === referencia);
    return json(respuesta, 200, { paging: { total: resultados.length, limit: 30, offset: 0 }, results: resultados });
  }
  json(respuesta, 404, {});
}

const http = (): OpcionesMercadoPago => ({ base });

//****  Base de datos  ****//

let pg: PGlite;
let cuentaId: string;
let admin: string;
const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const almacen = () => new AlmacenConectores(comoBaseDatos(pg) as never, cifrador);
const auditor = () => new Auditor(baseConTransaccion(pg) as never);
const ctx = () => contextoDe(cuentaId, admin, 'user', 'Administración [EJEMPLO]');

const mfa = {
  pedidos: 0,
  async exigirSegundoFactor(_c: unknown, codigo: unknown) {
    this.pedidos++;
    if (codigo !== '123456') throw new ErrorValidacion('El código no es válido.', [{ campo: 'codigo', mensaje: 'x' }]);
  },
};

const opciones = (entorno: NodeJS.ProcessEnv = {}) => ({ entorno, http: http() });
const casos = (entorno: NodeJS.ProcessEnv = {}) => new CasosConectorMercadoPago(almacen(), auditor(), mfa as never, opciones(entorno));
const pasarela = (simulada = new PagosSimulados()) => new PagosMercadoPago(almacen(), simulada, opciones());
const receptor = () => new ReceptorAvisosMercadoPago(baseConTransaccion(pg) as never, auditor(), pasarela());

/** Deja la fila conectada: los dos datos, prueba buena y encendida. */
async function conectar(): Promise<void> {
  const c = casos();
  await c.guardar(ctx(), { accessToken: TOKEN, claveAvisos: CLAVE_AVISOS, codigoSegundoFactor: '123456' });
  const probada = await c.probar(ctx());
  assert.equal(probada.ultimaPrueba?.ok, true, probada.ultimaPrueba?.mensaje);
  await c.guardar(ctx(), { encendido: true });
}

async function crearPago(montoCop = 150_000): Promise<string> {
  const clienteId = await crearCliente(pg, cuentaId);
  const id = randomUUID();
  await pg.query(
    `INSERT INTO pagos (id, cuenta_id, cliente_id, concepto, monto_cop, estado) VALUES ($1, $2, $3, 'Anticipo de asesoría', $4, 'iniciado')`,
    [id, cuentaId, clienteId, montoCop],
  );
  return id;
}

/** Un aviso firmado como lo firma Mercado Pago. */
function avisoFirmado(dataId: string, opcionesAviso: { clave?: string; ts?: number; requestId?: string; tipo?: string } = {}) {
  const ts = String(opcionesAviso.ts ?? Math.floor(Date.now() / 1000));
  const requestId = opcionesAviso.requestId ?? randomUUID();
  const v1 = createHmac('sha256', opcionesAviso.clave ?? CLAVE_AVISOS).update(`id:${dataId};request-id:${requestId};ts:${ts};`).digest('hex');
  return {
    xSignature: `ts=${ts},v1=${v1}`,
    xRequestId: requestId,
    dataId,
    tipoConsulta: opcionesAviso.tipo ?? 'payment',
    cuerpoCrudo: JSON.stringify({ action: 'payment.updated', api_version: 'v1', data: { id: dataId }, type: 'payment', live_mode: true }),
  };
}

before(async () => {
  servidor = createServer((peticion, respuesta) => {
    let texto = '';
    peticion.on('data', trozo => (texto += String(trozo)));
    peticion.on('end', () => manejar(peticion, respuesta, texto));
  });
  await new Promise<void>(resolver => servidor.listen(0, '127.0.0.1', resolver));
  base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  admin = await crearUsuario(pg, cuentaId, 'Administración [EJEMPLO]', ['ADMIN']);
});

after(async () => {
  servidor.closeAllConnections();
  await new Promise<void>(resolver => servidor.close(() => resolver()));
  await pg.close();
});

beforeEach(async () => {
  await pg.query('DELETE FROM conectores_servicio');
  peticiones.length = 0;
  pagosFalsos.clear();
  caido = false;
  mfa.pedidos = 0;
});

//****  Pruebas  ****//

describe('firma de los avisos (x-signature)', () => {
  const ahora = new Date('2026-11-27T15:00:00Z');
  const ts = String(Math.floor(ahora.getTime() / 1000));
  const firmar = (manifiesto: string, clave = CLAVE_AVISOS) => createHmac('sha256', clave).update(manifiesto).digest('hex');

  it('acepta la firma del manifiesto id;request-id;ts y omite el par que falta', () => {
    assert.equal(manifiestoMercadoPago('123', 'req-1', ts), `id:123;request-id:req-1;ts:${ts};`);
    assert.equal(manifiestoMercadoPago(undefined, 'req-1', ts), `request-id:req-1;ts:${ts};`);
    assert.equal(manifiestoMercadoPago('123', undefined, ts), `id:123;ts:${ts};`);
    const v1 = firmar(`id:123;request-id:req-1;ts:${ts};`);
    verificarFirmaMercadoPago({ xSignature: `ts=${ts},v1=${v1}`, xRequestId: 'req-1', dataId: '123' }, CLAVE_AVISOS, ahora);
    // Con espacios y en otro orden, como lo parte el SDK oficial.
    verificarFirmaMercadoPago({ xSignature: ` v1=${v1} , ts=${ts} `, xRequestId: 'req-1', dataId: '123' }, CLAVE_AVISOS, ahora);
  });

  it('rechaza sin firma, mal formada, sin marca, otra clave, otro pago y fuera de tiempo', () => {
    const v1 = firmar(`id:123;request-id:req-1;ts:${ts};`);
    const casosMalos: [string | undefined, string, string, Date, string][] = [
      [undefined, '123', CLAVE_AVISOS, ahora, 'sin_firma'],
      ['basura', '123', CLAVE_AVISOS, ahora, 'firma_mal_formada'],
      [`v1=${v1}`, '123', CLAVE_AVISOS, ahora, 'sin_marca'],
      [`ts=${ts}`, '123', CLAVE_AVISOS, ahora, 'sin_hash'],
      [`ts=${ts},v1=${v1}`, '123', 'otra-clave-de-avisos-000000', ahora, 'no_coincide'],
      [`ts=${ts},v1=${v1}`, '124', CLAVE_AVISOS, ahora, 'no_coincide'],
      [`ts=${ts},v1=${v1}`, '123', CLAVE_AVISOS, new Date(ahora.getTime() + 301_000), 'fuera_de_tiempo'],
    ];
    for (const [cabecera, dataId, clave, cuando, motivo] of casosMalos) {
      assert.throws(
        () => verificarFirmaMercadoPago({ xSignature: cabecera, xRequestId: 'req-1', dataId }, clave, cuando),
        (e: unknown) => e instanceof ErrorFirmaMercadoPago && e.motivo === motivo,
        motivo,
      );
    }
  });
});

describe('cliente de Mercado Pago (servidor falso)', () => {
  it('estados, fecha con desfase del negocio y atajos de los datos', () => {
    assert.equal(estadoDesdeMercadoPago('approved'), 'aprobado');
    assert.equal(estadoDesdeMercadoPago('rejected'), 'rechazado');
    assert.equal(estadoDesdeMercadoPago('refunded'), 'reintegrado');
    assert.equal(estadoDesdeMercadoPago('in_process'), 'pendiente');
    assert.equal(estadoDesdeMercadoPago('algo_nuevo'), 'pendiente');
    assert.equal(isoBogota(new Date('2026-11-28T17:30:00.000Z')), '2026-11-28T12:30:00.000-05:00');
    assert.equal(estadoDeLaReferencia([]), 'pendiente');
    const p = (estado: 'aprobado' | 'rechazado') => ({ id: '1', estado, estadoOriginal: '', referencia: null, monto: null, moneda: null, aprobadoEn: null });
    assert.equal(estadoDeLaReferencia([p('rechazado'), p('aprobado')]), 'aprobado');
    assert.equal(estadoDeLaReferencia([p('rechazado')]), 'rechazado');
    assert.equal(tokenMercadoPagoDesde(`  Bearer ${TOKEN} `), TOKEN);
    assert.equal(tokenMercadoPagoDesde('con espacios no vale'), null);
    assert.equal(claveAvisosMercadoPagoDesde(CLAVE_AVISOS), CLAVE_AVISOS);
    assert.equal(claveAvisosMercadoPagoDesde('corta'), null);
  });

  it('crea la preferencia en COP con la referencia del CRM y el token en la cabecera', async () => {
    const referencia = randomUUID();
    const creada = await crearPreferencia(TOKEN, { referencia, titulo: 'Anticipo', montoCop: 150_000, expiraEn: new Date('2026-11-28T17:30:00Z') }, http());
    assert.deepEqual(creada, { id: 'PREF-123', url: 'https://www.mercadopago.com.co/checkout/v1/redirect?pref_id=PREF-123' });
    const [pedida] = peticiones;
    assert.equal(pedida?.autorizacion, `Bearer ${TOKEN}`);
    assert.deepEqual(pedida?.cuerpo, {
      items: [{ id: referencia, title: 'Anticipo', quantity: 1, unit_price: 150_000, currency_id: 'COP' }],
      external_reference: referencia,
      expires: true,
      expiration_date_to: '2026-11-28T12:30:00.000-05:00',
    });
  });

  it('lee un pago, busca por referencia y distingue un token rechazado', async () => {
    pagosFalsos.set('555', { id: 555, status: 'approved', external_reference: 'ref-1', transaction_amount: 1000, currency_id: 'COP', payer: { email: 'no@se.usa' } });
    const pago = await obtenerPago(TOKEN, '555', http());
    assert.deepEqual(pago, { id: '555', estado: 'aprobado', estadoOriginal: 'approved', referencia: 'ref-1', monto: 1000, moneda: 'COP', aprobadoEn: null });
    assert.equal((await buscarPorReferencia(TOKEN, 'ref-1', 90, http())).length, 1);
    assert.match(peticiones.at(-1)?.ruta ?? '', /sort=date_created&criteria=desc&external_reference=ref-1&range=date_created&begin_date=NOW-90DAYS&end_date=NOW/);
    await assert.rejects(obtenerPago('otro-token-que-no-vale-000000', '555', http()), (e: unknown) => e instanceof ErrorMercadoPago && e.tipo === 'credenciales');
    await assert.rejects(obtenerPago(TOKEN, '1/../x', http()), (e: unknown) => e instanceof ErrorMercadoPago && e.tipo === 'no_encontrado');
  });
});

describe('fila de Mercado Pago en «Conexiones»', () => {
  it('sin nada guardado: «Sin conectar», los enlaces son de prueba y la dirección de avisos sale de CRM_PANEL_URL', async () => {
    const v = await casos({ CRM_PANEL_URL: 'https://crm.negocio-ejemplo.invalid/' }).vista();
    assert.equal(v.estado, 'pendiente');
    assert.equal(v.encendido, false);
    assert.equal(v.datos.cobrosReales, false);
    assert.match(v.resumen, /de prueba/);
    assert.equal(v.datos.direccionAvisos, 'https://crm.negocio-ejemplo.invalid/api/webhooks/mercadopago');
    assert.equal(direccionAvisosMercadoPago({ CRM_PANEL_URL: 'http://localhost:3000' }), null);
    assert.equal(direccionAvisosMercadoPago({}), null);
  });

  it('guarda los secretos cifrados con el segundo factor; la vista solo enseña los 4 últimos', async () => {
    const c = casos();
    await assert.rejects(c.guardar(ctx(), { accessToken: TOKEN }), ErrorValidacion);
    const v = await c.guardar(ctx(), { accessToken: TOKEN, claveAvisos: CLAVE_AVISOS, codigoSegundoFactor: '123456' });
    assert.equal(v.estado, 'apagado');
    assert.equal(v.datos.huellaToken, TOKEN.slice(-4));
    assert.equal(v.datos.huellaClaveAvisos, CLAVE_AVISOS.slice(-4));
    const texto = JSON.stringify(v);
    assert.equal(texto.includes(TOKEN), false);
    assert.equal(texto.includes(CLAVE_AVISOS), false);
    const fila = await pg.query<{ secreto_cifrado: string; datos: unknown }>(`SELECT secreto_cifrado, datos FROM conectores_servicio WHERE servicio = 'mercadopago'`);
    assert.equal(JSON.stringify(fila.rows).includes(TOKEN), false);
    assert.equal(JSON.stringify(fila.rows).includes(CLAVE_AVISOS), false);
    assert.equal((await auditoriaDe(pg, 'conector_guardado')).some(a => a.despues?.servicio === 'mercadopago'), true);
  });

  it('no se enciende sin una prueba buena; probar solo consulta; cambiar el token olvida la prueba', async () => {
    const c = casos();
    await c.guardar(ctx(), { accessToken: TOKEN, claveAvisos: CLAVE_AVISOS, codigoSegundoFactor: '123456' });
    await assert.rejects(c.guardar(ctx(), { encendido: true }), ErrorConflicto);
    const probada = await c.probar(ctx());
    assert.equal(probada.ultimaPrueba?.ok, true);
    assert.deepEqual(peticiones.map(p => p.metodo), ['GET'], 'la prueba no crea nada');
    assert.match(peticiones[0]!.ruta, /^\/v1\/payments\/search\?/);
    const encendida = await c.guardar(ctx(), { encendido: true });
    assert.equal(encendida.estado, 'conectado');
    assert.equal(encendida.datos.cobrosReales, true);
    const otro = await c.guardar(ctx(), { accessToken: `${TOKEN}x`, codigoSegundoFactor: '123456' });
    assert.equal(otro.estado, 'falta');
    assert.equal(otro.ultimaPrueba, null);
    // Borrar el token apaga la fila.
    const sinToken = await c.guardar(ctx(), { accessToken: null });
    assert.equal(sinToken.encendido, false);
  });

  it('un token que Mercado Pago no acepta deja la prueba en falso con un texto para el negocio', async () => {
    const c = casos();
    await c.guardar(ctx(), { accessToken: 'APP_USR-token-que-no-acepta-mercado-pago', claveAvisos: CLAVE_AVISOS, codigoSegundoFactor: '123456' });
    const v = await c.probar(ctx());
    assert.equal(v.ultimaPrueba?.ok, false);
    assert.match(v.ultimaPrueba?.mensaje ?? '', /no aceptó el Access Token/);
  });

  it('estado puro: encendida sin prueba es «falta»', () => {
    const fila = { encendido: true, secretoCifrado: 'x', datos: { claveAvisosCifrada: 'y' }, pruebaOk: null } as never;
    assert.deepEqual(estadoMercadoPago(fila), { estado: 'falta', faltan: ['Probar la conexión'] });
    assert.equal(estadoMercadoPago(null).estado, 'pendiente');
    // Con los dos datos y la última prueba mala: «Falla» (no «Falta un dato»), y la pasarela no cobra de verdad.
    const mala = { encendido: true, secretoCifrado: 'x', datos: { claveAvisosCifrada: 'y' }, pruebaOk: false, pruebaDetalle: 'Mercado Pago no aceptó el Access Token.' } as never;
    assert.equal(estadoMercadoPago(mala).estado, 'falla');
    assert.match(resumenMercadoPago(mala), /^Encendida, pero la última prueba falló\. Mercado Pago no aceptó/);
  });
});

describe('pasarela conmutable (PROVEEDOR_PAGOS)', () => {
  const solicitud = () => {
    const referencia = randomUUID();
    return { pagoId: referencia, referencia, montoCop: 150_000, descripcion: 'Anticipo' };
  };

  it('apagada: sigue la simulada y no sale a la red', async () => {
    const p = pasarela();
    const enlace = await p.crearEnlace(solicitud());
    assert.match(enlace.url, /^https:\/\/sandbox\.local\//);
    assert.equal(await p.consultarEstado(enlace.idExterno), 'pendiente');
    assert.equal(peticiones.length, 0);
    assert.equal(await p.disponible(), true);
  });

  it('encendida sin terminar: no inventa enlaces', async () => {
    await casos().guardar(ctx(), { accessToken: TOKEN, claveAvisos: CLAVE_AVISOS, codigoSegundoFactor: '123456' });
    await pg.query(`UPDATE conectores_servicio SET encendido = true WHERE servicio = 'mercadopago'`);
    const p = pasarela();
    await assert.rejects(p.crearEnlace(solicitud()), /falta: probar la conexión/);
    assert.equal(await p.disponible(), false);
    assert.equal(peticiones.length, 0);
  });

  it('conectada: crea el enlace real, consulta por la referencia y anota el uso', async () => {
    await conectar();
    peticiones.length = 0;
    const p = pasarela();
    const s = solicitud();
    const enlace = await p.crearEnlace(s);
    assert.equal(enlace.idExterno, 'PREF-123');
    assert.match(enlace.url, /^https:\/\/www\.mercadopago\.com\.co\//);
    pagosFalsos.set('777', { id: 777, status: 'approved', external_reference: s.referencia, transaction_amount: 150_000, currency_id: 'COP' });
    assert.equal(await p.consultarEstado(s.referencia), 'aprobado');
    const fila = await pg.query<{ uso_ok: boolean }>(`SELECT uso_ok FROM conectores_servicio WHERE servicio = 'mercadopago'`);
    assert.equal(fila.rows[0]?.uso_ok, true);
  });
});

describe('avisos de Mercado Pago (webhook)', () => {
  it('sin la pasarela conectada, o sin firma válida: 401 y no se lee nada', async () => {
    await assert.rejects(receptor().recibir(avisoFirmado('900')), ErrorNoAutenticado);
    await conectar();
    peticiones.length = 0;
    await assert.rejects(receptor().recibir({ ...avisoFirmado('900'), xSignature: undefined }), ErrorNoAutenticado);
    await assert.rejects(receptor().recibir(avisoFirmado('900', { clave: 'otra-clave-de-avisos-falsa-0000' })), ErrorNoAutenticado);
    await assert.rejects(receptor().recibir(avisoFirmado('900', { ts: Math.floor(Date.now() / 1000) - 3600 })), ErrorNoAutenticado);
    assert.equal(peticiones.length, 0);
  });

  it('aprobado: un comprobante y a la cola de validación, nunca validado; el reenvío no duplica', async () => {
    await conectar();
    const pagoId = await crearPago(150_000);
    pagosFalsos.set('901', { id: 901, status: 'approved', external_reference: pagoId, transaction_amount: 150_000, currency_id: 'COP' });
    const r = receptor();
    assert.deepEqual(await r.recibir(avisoFirmado('901')), { recibido: true, aplicado: true, duplicado: false });
    const fila = await pg.query<{ estado: string; mp_payment_id: string; validado_por: string | null }>(`SELECT estado, mp_payment_id, validado_por FROM pagos WHERE id = $1`, [pagoId]);
    assert.deepEqual(fila.rows[0], { estado: 'pago_pendiente_validacion', mp_payment_id: '901', validado_por: null });
    const comprobantes = await pg.query<{ ruta_almacenamiento: string; subido_por: string | null }>(`SELECT ruta_almacenamiento, subido_por FROM comprobantes WHERE pago_id = $1`, [pagoId]);
    assert.deepEqual(comprobantes.rows, [{ ruta_almacenamiento: rutaComprobanteMercadoPago('901'), subido_por: null }]);
    const auditoria = (await auditoriaDe(pg, 'pago_mp_aprobado')).filter(a => a.recurso_id === pagoId);
    assert.equal(auditoria.length, 1);
    assert.equal(auditoria[0]?.actor_id, null);
    // Reenvío (mismo proceso) y reenvío tras reiniciar (otro receptor): nada cambia.
    assert.equal((await r.recibir(avisoFirmado('901'))).duplicado, true);
    assert.equal((await receptor().recibir(avisoFirmado('901'))).duplicado, true);
    const despues = await pg.query(`SELECT 1 FROM comprobantes WHERE pago_id = $1`, [pagoId]);
    assert.equal(despues.rows.length, 1);
  });

  it('otro valor u otra moneda no pasa a la cola y queda en la auditoría', async () => {
    await conectar();
    const pagoId = await crearPago(150_000);
    pagosFalsos.set('902', { id: 902, status: 'approved', external_reference: pagoId, transaction_amount: 1_000, currency_id: 'COP' });
    const r = await receptor().recibir(avisoFirmado('902'));
    assert.equal(r.aplicado, false);
    const fila = await pg.query<{ estado: string }>(`SELECT estado FROM pagos WHERE id = $1`, [pagoId]);
    assert.equal(fila.rows[0]?.estado, 'iniciado');
    assert.equal((await auditoriaDe(pg, 'pago_mp_valor_distinto')).some(a => a.recurso_id === pagoId), true);
  });

  it('rechazado: solo la auditoría; un aviso que no es de pagos o de una referencia ajena se contesta sin hacer nada', async () => {
    await conectar();
    const pagoId = await crearPago();
    pagosFalsos.set('903', { id: 903, status: 'rejected', external_reference: pagoId, transaction_amount: 150_000, currency_id: 'COP' });
    assert.equal((await receptor().recibir(avisoFirmado('903'))).aplicado, true);
    const fila = await pg.query<{ estado: string }>(`SELECT estado FROM pagos WHERE id = $1`, [pagoId]);
    assert.equal(fila.rows[0]?.estado, 'iniciado');
    assert.equal((await receptor().recibir(avisoFirmado('904', { tipo: 'merchant_order' }))).aplicado, false);
    pagosFalsos.set('905', { id: 905, status: 'approved', external_reference: 'otra-cosa', transaction_amount: 1, currency_id: 'COP' });
    assert.equal((await receptor().recibir(avisoFirmado('905'))).motivo, 'pago sin referencia del CRM');
  });

  it('si Mercado Pago no responde al leer el pago: 503 para que lo reintente', async () => {
    await conectar();
    caido = true;
    await assert.rejects(receptor().recibir(avisoFirmado('906')), ServiceUnavailableException);
  });

  it('las rutas: la fila con el permiso de «Conexiones» y sin cuenta; el aviso, público (lo autentica la firma)', () => {
    const proto = ControladorConectorMercadoPago.prototype;
    for (const manejador of [proto.vista, proto.guardar, proto.probar]) assert.equal(Reflect.getMetadata(PERMISO, manejador), PERMISO_CONEXIONES);
    assert.equal(Reflect.getMetadata(SIN_CUENTA, ControladorConectorMercadoPago), true);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorAvisosMercadoPago.prototype.recibir), true);
  });

  it('el controlador lee data.id y type de la dirección cruda', async () => {
    let recibido: unknown = null;
    const c = new ControladorAvisosMercadoPago({ recibir: async (a: unknown) => ((recibido = a), { recibido: true }) } as never);
    await c.recibir({ originalUrl: '/api/webhooks/mercadopago?data.id=123&type=payment', headers: { 'x-signature': 'ts=1,v1=a', 'x-request-id': 'r' }, rawBody: Buffer.from('{}') });
    assert.deepEqual(recibido, { xSignature: 'ts=1,v1=a', xRequestId: 'r', dataId: '123', tipoConsulta: 'payment', cuerpoCrudo: '{}' });
  });
});

describe('semáforo de integraciones: Mercado Pago', () => {
  const dep = (mercadoPago?: PagosMercadoPago) => ({ tiempoMs: 4_000, ...(mercadoPago ? { mercadoPago } : {}) }) as never;

  it('sin conectar, apagada, encendida sin terminar y conectada', async () => {
    assert.deepEqual(await sondaMercadoPago(dep()), { codigo: 'mercadopago', nombre: 'Mercado Pago', estado: 'simulado', detalle: DETALLE_MERCADO_PAGO_SIN_CONECTAR, ms: null });
    assert.equal((await sondaMercadoPago(dep(pasarela()))).estado, 'simulado');
    await casos().guardar(ctx(), { accessToken: TOKEN, claveAvisos: CLAVE_AVISOS, codigoSegundoFactor: '123456' });
    assert.equal((await sondaMercadoPago(dep(pasarela()))).estado, 'apagado');
    await pg.query(`UPDATE conectores_servicio SET encendido = true WHERE servicio = 'mercadopago'`);
    assert.equal((await sondaMercadoPago(dep(pasarela()))).estado, 'sin_configurar');
    await pg.query(`DELETE FROM conectores_servicio`);
    await conectar();
    const ok = await sondaMercadoPago(dep(pasarela()));
    assert.equal(ok.estado, 'ok');
    assert.equal(JSON.stringify(ok).includes(TOKEN), false);
    caido = true;
    assert.equal((await sondaMercadoPago(dep(pasarela()))).estado, 'error');
  });
});
