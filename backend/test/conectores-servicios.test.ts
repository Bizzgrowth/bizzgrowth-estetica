import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { PERMISO_CONEXIONES, bucketDesde, leerCuentaServicio } from '../../contratos/src/index';
import { AlmacenConectores } from '../src/modulos/conectores-servicios/almacen-conectores';
import { type OpcionesConectores } from '../src/modulos/conectores-servicios/casos-conectores';
import { CasosCopiaExterna } from '../src/modulos/conectores-servicios/copia-externa';
import {
  ControladorConectores,
  ControladorCopiaExterna,
  ControladorInternoRespaldo,
  GuardiaRespaldo,
  VARIABLE_TOKEN_RESPALDO,
} from '../src/modulos/conectores-servicios/controlador-conectores';
import { jwtCuentaServicio, type FetchGcs } from '../src/modulos/conectores-servicios/gcs';
import { SaldosProveedores } from '../src/modulos/claves-api/saldos';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { PERMISO, PUBLICO, SIN_CUENTA } from '../src/nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (migración 141): los conectores de la copia externa.
 * PostgreSQL real (PGlite) con las migraciones del migrador. Lo que se fija:
 * - el secreto se guarda cifrado y ninguna vista lo devuelve; cambiar un secreto o un destino pide el segundo factor;
 * - copia externa: atajos (gs://, enlace de la consola, archivo JSON); «Probar» sube y borra con un JWT RS256;
 *   la ruta interna solo entrega con loopback y el token; el resultado del servidor vuelve a la tarjeta;
 * 403 por rol en las rutas nuevas: todas con `conexiones:administrar` (el módulo «Conexiones»).
 * Datos inventados; ninguna llamada sale a la red.
 */

let pg: PGlite;
let cuentaId: string;
let admin: string;
const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const almacen = () => new AlmacenConectores(comoBaseDatos(pg) as never, cifrador);
const auditor = () => new Auditor(baseConTransaccion(pg) as never);

/** Doble del segundo factor: «123456» vale; anota cuántas veces se pidió. */
const mfa = {
  pedidos: 0,
  async exigirSegundoFactor(_c: unknown, codigo: unknown) {
    this.pedidos++;
    if (codigo !== '123456') throw new ErrorValidacion('El código no es válido.', [{ campo: 'codigo', mensaje: 'x' }]);
  },
};

function copia(opciones: Partial<OpcionesConectores> = {}) {
  return new CasosCopiaExterna(almacen(), auditor(), mfa as never, { entorno: {}, ...opciones });
}

const ctx = () => contextoDe(cuentaId, admin, 'user', 'Administración [EJEMPLO]');

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  admin = await crearUsuario(pg, cuentaId, 'Administración [EJEMPLO]', ['ADMIN']);
});

after(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.query('DELETE FROM conectores_servicio');
  mfa.pedidos = 0;
});

describe('atajos (contratos)', () => {
  it('bucket: nombre, gs://, enlace de la consola y enlace público', () => {
    assert.equal(bucketDesde('respaldos-negocio'), 'respaldos-negocio');
    assert.equal(bucketDesde('gs://respaldos-negocio/diario/'), 'respaldos-negocio');
    assert.equal(bucketDesde('https://console.cloud.google.com/storage/browser/respaldos-negocio;tab=objects?project=p'), 'respaldos-negocio');
    assert.equal(bucketDesde('https://storage.googleapis.com/respaldos-negocio/x'), 'respaldos-negocio');
    assert.equal(bucketDesde('https://otro.invalid/respaldos-negocio'), null);
    assert.equal(bucketDesde('Con Espacios'), null);
  });

  it('cuenta de servicio: saca proyecto y correo; rechaza lo que no es', () => {
    const json = cuentaFalsa().texto;
    const leida = leerCuentaServicio(json);
    assert.ok(leida.ok);
    if (leida.ok) {
      assert.equal(leida.proyecto, 'proyecto-ejemplo');
      assert.equal(leida.correo, 'respaldo@proyecto-ejemplo.iam.gserviceaccount.com');
    }
    assert.equal(leerCuentaServicio('{"type":"authorized_user"}').ok, false);
    assert.equal(leerCuentaServicio('no es json').ok, false);
  });
});

/** Una cuenta de servicio inventada con una llave RSA de verdad (para firmar y verificar el JWT). */
function cuentaFalsa() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const datos = {
    type: 'service_account',
    project_id: 'proyecto-ejemplo',
    private_key_id: 'id-de-ejemplo-abcd',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    client_email: 'respaldo@proyecto-ejemplo.iam.gserviceaccount.com',
  };
  return { texto: JSON.stringify(datos), datos, publicKey };
}

/** Google falso: token, subida y borrado; anota cada llamada. */
function googleFalso(estados: { token?: number; subida?: number; borrado?: number } = {}) {
  const llamadas: { url: string; metodo: string; cuerpo?: string }[] = [];
  const fetch: FetchGcs = async (url, init) => {
    llamadas.push({ url, metodo: init.method, ...(init.body ? { cuerpo: init.body } : {}) });
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const status = estados.token ?? 200;
      return { status, json: async () => (status === 200 ? { access_token: 'token-falso' } : {}) };
    }
    if (url.includes('/upload/storage/v1/')) return { status: estados.subida ?? 200, json: async () => ({}) };
    if (init.method === 'GET') return { status: 200, json: async () => ({}) };
    return { status: estados.borrado ?? 204, json: async () => ({}) };
  };
  return { fetch, llamadas };
}

describe('copia externa en Google Cloud', () => {
  it('guarda cuenta, bucket (desde el enlace), hora y retención; pide el código y no devuelve la clave', async () => {
    const cuenta = cuentaFalsa();
    const c = copia();
    await assert.rejects(c.guardar(ctx(), { cuentaServicioJson: cuenta.texto, bucket: 'gs://respaldos-negocio' }), ErrorValidacion);
    const v = await c.guardar(ctx(), {
      cuentaServicioJson: cuenta.texto,
      bucket: 'https://console.cloud.google.com/storage/browser/respaldos-negocio;tab=objects',
      hora: '03:15',
      retencion: { diarias: 5 },
      codigoSegundoFactor: '123456',
    });
    assert.deepEqual(v, {
      activa: false,
      bucket: 'respaldos-negocio',
      cuentaServicio: { guardada: true, correo: 'respaldo@proyecto-ejemplo.iam.gserviceaccount.com' },
      hora: '03:15',
      retencion: { diarias: 5, semanales: 4, mensuales: 6 },
      ultima: null,
    });
    assert.ok(!JSON.stringify(v).includes('PRIVATE KEY'));
    for (const malo of [{ hora: '25:00' }, { hora: '3:15' }, { retencion: { diarias: 0 } }, { retencion: { mensuales: 99 } }, { retencion: { semanales: 1.5 } }, { bucket: 'No Vale' }]) {
      await assert.rejects(c.guardar(ctx(), malo), ErrorValidacion, JSON.stringify(malo));
    }
    await assert.rejects(c.guardar(ctx(), { cuentaServicioJson: '{"type":"otra"}', codigoSegundoFactor: '123456' }), ErrorValidacion);
  });

  it('solo se enciende con cuenta, bucket y una prueba buena; desconectar la cuenta la apaga', async () => {
    const cuenta = cuentaFalsa();
    const google = googleFalso();
    const c = copia({ fetchGcs: google.fetch });
    await assert.rejects(c.guardar(ctx(), { activa: true }), ErrorConflicto);
    await c.guardar(ctx(), { cuentaServicioJson: cuenta.texto, bucket: 'respaldos-negocio', codigoSegundoFactor: '123456' });
    await assert.rejects(c.guardar(ctx(), { activa: true }), /prueba la conexión/);
    const prueba = await c.probar(ctx());
    assert.equal(prueba.ok, true, prueba.mensaje);
    assert.deepEqual(google.llamadas.map(l => l.metodo), ['POST', 'POST', 'GET', 'DELETE']);
    assert.equal((await c.guardar(ctx(), { activa: true })).activa, true);
    const sin = await c.guardar(ctx(), { cuentaServicioJson: null, codigoSegundoFactor: '123456' });
    assert.equal(sin.activa, false);
    assert.deepEqual(sin.cuentaServicio, { guardada: false, correo: null });
  });

  it('«Probar» firma el JWT (RS256), sube, lee y borra; explica el bucket que no existe y el permiso que falta', async () => {
    const cuenta = cuentaFalsa();
    const google = googleFalso();
    const c = copia({ fetchGcs: google.fetch });
    await c.guardar(ctx(), { cuentaServicioJson: cuenta.texto, bucket: 'respaldos-negocio', codigoSegundoFactor: '123456' });
    await c.probar(ctx());
    assert.match(google.llamadas[1]?.url ?? '', /\/upload\/storage\/v1\/b\/respaldos-negocio\/o\?uploadType=media&name=prueba-conexion%2F/);
    const jwt = decodeURIComponent((google.llamadas[0]?.cuerpo ?? '').split('assertion=')[1] ?? '');
    const [cab, carga, firma] = jwt.split('.');
    assert.ok(createVerify('RSA-SHA256').update(`${cab}.${carga}`).verify(cuenta.publicKey, Buffer.from(firma ?? '', 'base64url')), 'firma válida');
    const claims = JSON.parse(Buffer.from(carga ?? '', 'base64url').toString()) as Record<string, unknown>;
    assert.equal(claims['iss'], 'respaldo@proyecto-ejemplo.iam.gserviceaccount.com');
    assert.ok(jwtCuentaServicio(cuenta.datos, 1).split('.').length === 3);
    for (const [estados, texto] of [
      [{ subida: 404 }, /No existe un bucket/],
      [{ subida: 403 }, /Usuario de objetos/],
      [{ borrado: 403 }, /no puede borrar archivos/],
    ] as const) {
      const otro = copia({ fetchGcs: googleFalso(estados).fetch });
      const r = await otro.probar(ctx());
      assert.equal(r.ok, false);
      assert.match(r.mensaje, texto);
    }
  });

  it('la ruta interna entrega solo encendida (con hora y retención), recibe el resultado y dice qué podar', async () => {
    const cuenta = cuentaFalsa();
    const c = copia({ fetchGcs: googleFalso().fetch });
    assert.deepEqual(await c.credencial(), { encendido: false });
    await c.guardar(ctx(), { cuentaServicioJson: cuenta.texto, bucket: 'respaldos-negocio', hora: '02:00', retencion: { diarias: 2, semanales: 0, mensuales: 0 }, codigoSegundoFactor: '123456' });
    await c.probar(ctx());
    await c.guardar(ctx(), { activa: true });
    const entrega = await c.credencial();
    assert.equal(entrega.encendido, true);
    if (entrega.encendido) {
      assert.equal(entrega.bucket, 'respaldos-negocio');
      assert.equal(entrega.hora, '02:00');
      assert.deepEqual(entrega.retencion, { diarias: 2, semanales: 0, mensuales: 0 });
      assert.equal((entrega.cuentaServicio as { type: string }).type, 'service_account');
    }
    assert.equal((await auditoriaDe(pg, 'conector_credencial_entregada')).length >= 1, true);
    const ahora = new Date('2026-11-24T10:00:00Z');
    await c.resultado({ estado: 'en-curso', detalle: 'Subiendo.' }, ahora);
    assert.equal((await c.vista(ahora)).ultima?.estado, 'en-curso');
    assert.equal((await c.vista(new Date('2026-11-24T20:00:00Z'))).ultima?.estado, 'error', 'una copia que nunca cerró se da por fallida');
    await c.resultado({ estado: 'ok', detalle: 'Copia subida.<script>', tamanoBytes: 2_000_000_000 }, ahora);
    const ultima = (await c.vista(ahora)).ultima;
    assert.deepEqual(ultima, { fecha: ahora.toISOString(), estado: 'ok', tamanoBytes: 2_000_000_000, mensaje: 'Copia subida.script' });
    const nombres = ['20261120T073000Z.tar.age', '20261121T073000Z.tar.age', '20261122T073000Z.tar.age'];
    assert.deepEqual((await c.podar({ nombres })).borrar, ['20261120T073000Z.tar.age']);
  });

  it('GuardiaRespaldo: sin token, desde otra IP o con otro token, 404; desde dentro y con el token, pasa', () => {
    const token = 'x'.repeat(40);
    const peticion = (ip: string, auth?: string) =>
      ({ switchToHttp: () => ({ getRequest: () => ({ socket: { remoteAddress: ip }, headers: auth ? { authorization: auth } : {} }) }) }) as never;
    assert.throws(() => new GuardiaRespaldo({}).canActivate(peticion('127.0.0.1', `Bearer ${token}`)), ErrorNoEncontrado);
    const guardia = new GuardiaRespaldo({ [VARIABLE_TOKEN_RESPALDO]: token });
    assert.throws(() => guardia.canActivate(peticion('172.18.0.5', `Bearer ${token}`)), ErrorNoEncontrado, 'el nginx o el agente no pasan');
    assert.throws(() => guardia.canActivate(peticion('127.0.0.1', 'Bearer otro')), ErrorNoEncontrado);
    assert.throws(() => guardia.canActivate(peticion('127.0.0.1')), ErrorNoEncontrado);
    assert.equal(guardia.canActivate(peticion('::ffff:127.0.0.1', `Bearer ${token}`)), true);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorInternoRespaldo), true);
  });
});

describe('saldo de la voz (Conexiones › Voz)', () => {
  beforeEach(async () => {
    await pg.query('DELETE FROM saldos_umbrales');
    await pg.query('DELETE FROM claves_api_proveedores');
  });
  function conSaldos() {
    return { saldos: new SaldosProveedores(baseConTransaccion(pg) as never, auditor()) };
  }

  it('ElevenLabs: lo usado y el límite del plan, el umbral en créditos y su aviso; sin clave lo dice', async () => {
    const { saldos } = conSaldos();
    const vacia = await saldos.vistaElevenlabs(true);
    assert.equal(vacia.estado, 'sin_revisar');
    // Antes de la primera lectura ya dice en qué se mide el aviso, no habla de revisiones del servidor, y dice cuántos
    // correos lo reciben (la lista de «Avisos de la plataforma»).
    assert.equal(vacia.umbralAviso.moneda, 'créditos');
    assert.equal(vacia.saldo.motivo, 'Todavía no se ha leído: aparece cuando la clave esté puesta y el servidor la revise.');
    await pg.query(`DELETE FROM avisos_plataforma`);
    assert.equal((await saldos.vistaElevenlabs(true)).umbralAviso.destinatarios, 0);
    await pg.query(`INSERT INTO avisos_plataforma (id, destinatarios) VALUES (1, ARRAY['gerencia@ejemplo.invalid'])`);
    assert.equal((await saldos.vistaElevenlabs(true)).umbralAviso.destinatarios, 1);
    await pg.query(`DELETE FROM avisos_plataforma`);
    await pg.query(
      `INSERT INTO claves_api_proveedores (proveedor, clave_presente, huella_actual, saldo_estado, saldo, moneda, consumo, limite, renueva_en)
       VALUES ('elevenlabs', true, 'YY34', 'ok', 18000, 'creditos', 12000, 30000, '2026-12-01T00:00:00Z')`,
    );
    const v = await saldos.vistaElevenlabs(true);
    assert.equal(v.estado, 'conectado');
    assert.equal(v.resumen, '12.000 de 30.000 créditos usados en este periodo del plan.');
    assert.deepEqual(v.saldo.consumo, { usado: 12000, limite: 30000, unidad: 'créditos', renuevaEn: '2026-12-01T00:00:00.000Z' });
    assert.equal(v.huellaClave, 'YY34');
    assert.equal(v.rutaClave, '/panel/ia/proveedores-y-claves');
    await saldos.guardarUmbral(ctx(), 'elevenlabs', { valor: 20000 });
    const baja = await saldos.vistaElevenlabs(true);
    assert.deepEqual([baja.bajoUmbral, baja.umbralAviso.valor, baja.umbralAviso.moneda], [true, 20000, 'créditos']);
    const servidor = await saldos.paraElServidor(new Set(['elevenlabs']));
    assert.deepEqual(servidor.proveedores.map(p => [p.proveedor, p.nombre, p.bajo, p.moneda]), [['elevenlabs', 'ElevenLabs', true, 'créditos']]);
    // La clave no deja leer la cuenta (el servidor la deja `sin_api`): conectado, sin cifra y sin hablar de fallas.
    await pg.query(
      `UPDATE claves_api_proveedores SET saldo_estado = 'sin_api', saldo = NULL, moneda = NULL, consumo = NULL, limite = NULL WHERE proveedor = 'elevenlabs'`,
    );
    const sinPublicar = await saldos.vistaElevenlabs(true);
    assert.equal(sinPublicar.estado, 'conectado');
    assert.equal(sinPublicar.saldo.disponible, false);
    assert.equal(sinPublicar.saldo.paginaFacturacion, 'https://elevenlabs.io/app/subscription');
    assert.equal(sinPublicar.resumen, 'Con clave. Su saldo no se muestra aquí: revísalo en la página de ElevenLabs.');
    assert.doesNotMatch(sinPublicar.resumen, /No se pudo|intentar/);
    assert.equal((await saldos.paraElServidor(new Set(['elevenlabs']))).proveedores[0]?.lectura, 'sin_dato');
    await pg.query(`UPDATE claves_api_proveedores SET clave_presente = false, saldo_estado = 'sin_clave', saldo = NULL WHERE proveedor = 'elevenlabs'`);
    const sinClave = await saldos.vistaElevenlabs(true);
    assert.equal(sinClave.estado, 'falta_clave');
    assert.match(sinClave.resumen, /Falta la clave/);
    assert.equal((await saldos.vistaElevenlabs(false)).estado, 'no_autorizado');
  });
});

describe('403 por rol en las rutas nuevas', () => {
  function guardia(usuarioId: string): GuardiaAcceso {
    return new GuardiaAcceso(new Reflector(), { leerAcceso: () => ({ sub: usuarioId, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
  }
  function peticion(manejador: Function, metodo: string) {
    const p = { method: metodo, header: (n: string) => (n === 'authorization' ? 'Bearer t' : n === 'x-cuenta-id' ? cuentaId : undefined) };
    return { getHandler: () => manejador, getClass: () => ControladorConectores, switchToHttp: () => ({ getRequest: () => p }) } as never;
  }
  const proto = ControladorConectores.prototype;
  const RUTAS: [string, Function, string][] = [
    ['GET copia-externa', ControladorCopiaExterna.prototype.vista, 'GET'],
    ['PUT copia-externa', ControladorCopiaExterna.prototype.guardar, 'PUT'],
    ['POST copia-externa/probar', ControladorCopiaExterna.prototype.probar, 'POST'],
    ['GET elevenlabs', proto.vistaElevenlabs, 'GET'],
    ['PUT elevenlabs/umbral', proto.guardarUmbralElevenlabs, 'PUT'],
  ];

  it('cada ruta declara el permiso del módulo «Conexiones» y va sin cuenta; la interna del respaldo sigue con su token', () => {
    for (const [nombre, manejador] of RUTAS) assert.equal(Reflect.getMetadata(PERMISO, manejador), PERMISO_CONEXIONES, nombre);
    assert.equal(Reflect.getMetadata(SIN_CUENTA, ControladorConectores), true);
    assert.equal(Reflect.getMetadata(SIN_CUENTA, ControladorCopiaExterna), true);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorInternoRespaldo), true);
    for (const m of ['credencial', 'resultado', 'podar', 'saldosProveedores'] as const) assert.equal(Reflect.getMetadata(PERMISO, ControladorInternoRespaldo.prototype[m]), undefined, m);
  });

  it('solo quien tiene «Conexiones» (ADMIN) pasa; SUPERVISOR (ia:gestionar), IA, AUDITORIA y el resto: 403, también al leer', async () => {
    const sinPermiso = await Promise.all(
      ['ASESOR', 'RECEPCION', 'PROFESIONAL', 'AUDITORIA', 'IA', 'SUPERVISOR'].map(r => crearUsuario(pg, cuentaId, `${r} [EJEMPLO]`, [r])),
    );
    for (const [nombre, manejador, metodo] of RUTAS) {
      for (const u of sinPermiso) await assert.rejects(guardia(u).canActivate(peticion(manejador, metodo)), ErrorProhibido, nombre);
      assert.equal(await guardia(admin).canActivate(peticion(manejador, metodo)), true, `ADMIN ${nombre}`);
    }
  });
});
