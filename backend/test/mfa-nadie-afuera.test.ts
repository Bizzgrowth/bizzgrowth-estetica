import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { diaEnBogota, type NombreRol } from '../../contratos/src/index';
import * as controladores from '../src/modulos/http/controladores';
import { CasosIdentidad, type SesionConSegundoFactor } from '../src/modulos/identidad/casos-identidad';
import { CasosMfa } from '../src/modulos/identidad/casos-mfa';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorMfaRequerida, ErrorNoAutenticado, ErrorProhibido } from '../src/nucleo/errores-http';
import { GuardiaAcceso, VARIABLE_MFA_OBLIGATORIA, VARIABLE_MFA_OBLIGATORIA_DESDE } from '../src/nucleo/guardia';
import { PASO_SEGUNDOS, codigoPara, pasoActual, verificarCodigo } from '../src/nucleo/totp';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Código de seguridad obligatorio: nadie queda afuera. De punta a punta, con PostgreSQL real (PGlite), las migraciones
 * del migrador, el login real (`CasosIdentidad`), la activación real (`CasosMfa`) y la guardia real:
 * (a) sin código el día exigido → el login lo dice (`mfaPorActivar`), solo «Mi cuenta» está abierta, lo activa y entra;
 * (b) perdió el celular → entra con un código de respaldo;
 * (c) perdió todo → Gestión o Dirección se lo restablece desde Usuarios y, al entrar, lo vuelve a activar;
 * (d) la única persona de Dirección pierde todo → otra persona de Dirección o el comando de soporte, sin tocar la base;
 * (e) «Recordar este equipo» 30 días, también con la política en vigor;
 * (f) el reloj del celular corrido unos segundos (±30 s) no deja afuera;
 * (g) con la política apagada, quien lo activó por su cuenta sigue entrando con su código y puede desactivarlo.
 * Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;

const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const mfa = () => new CasosMfa(db() as never, cifradorTransparente as never, auditor());
const hasher = { coincide: async (h: string, p: string) => h === `hash:${p}` };
const tokens = { firmarAcceso: () => ({ token: 'acceso-de-prueba', expiraEn: 900 }) };
const identidad = () => new CasosIdentidad(db() as never, hasher as never, tokens as never, auditor(), mfa());

const CLAVE = 'clave-larga-de-prueba-1';
const AYER = diaEnBogota(new Date(Date.now() - 86_400_000));
const ROLES_SUGERIDOS = ['owner', 'admin', 'ADMIN', 'SUPERVISOR', 'AUDITORIA'];

interface Persona {
  id: string;
  email: string;
  rol: NombreRol;
}

async function delEquipo(nombre: string, roles: string[]): Promise<Persona> {
  const id = await crearUsuario(pg, cuentaId, `${nombre} [EJEMPLO]`, roles);
  await pg.query(`UPDATE usuarios SET password_hash = $2 WHERE id = $1`, [id, `hash:${CLAVE}`]);
  return { id, email: `${id}@prueba.co`, rol: 'user' };
}

async function deDireccion(nombre = 'Dirección'): Promise<Persona> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, $4, 'owner', NULL)`,
    [id, `${nombre} [EJEMPLO]`, `${id}@prueba.co`, `hash:${CLAVE}`],
  );
  return { id, email: `${id}@prueba.co`, rol: 'owner' };
}

async function politica(encendida: boolean, desde: string | null = null, roles: string[] = ROLES_SUGERIDOS): Promise<void> {
  await pg.query(`UPDATE politica_mfa SET encendida = $1, exigida_desde = $2::date, roles = $3::text[] WHERE id = 1`, [encendida, desde, roles]);
}

const ctx = (p: Persona) => contextoDe(cuentaId, p.id, p.rol);

/** Activa como la pantalla: QR, primer código (el de `paso`) y los 10 códigos de respaldo. */
async function activar(p: Persona, paso = pasoActual()): Promise<{ secreto: string; codigos: string[] }> {
  const inicio = await mfa().iniciar(ctx(p));
  const { codigosRecuperacion } = await mfa().confirmar(ctx(p), { codigo: codigoPara(inicio.secreto, paso) });
  return { secreto: inicio.secreto, codigos: codigosRecuperacion };
}

/** Entra con la contraseña; si pide el código, lo da con `codigo`. */
async function entrar(p: Persona, codigo?: string, extra: Record<string, unknown> = {}): Promise<SesionConSegundoFactor> {
  const primero = await identidad().entrar({ email: p.email, contrasena: CLAVE, ...extra }, randomUUID());
  if (!('mfaRequerido' in primero)) return primero;
  assert.ok(codigo, 'pidió el código y la prueba no lo dio');
  return identidad().verificarMfa({ ticket: primero.ticket, codigo, ...extra }, randomUUID());
}

/** La guardia real con las variables del servidor de este momento (se leen al construirla, como al arrancar). */
function guardia(p: Persona): GuardiaAcceso {
  const t = { leerAcceso: () => ({ sub: p.id, rol: p.rol }) };
  return new GuardiaAcceso(new Reflector(), t as never, comoBaseDatos(pg) as never);
}

function peticionA(manejador: Function, clase: Function, metodo: 'GET' | 'POST' = 'GET') {
  const peticion = {
    method: metodo,
    header: (nombre: string) => (nombre === 'authorization' ? 'Bearer t' : nombre === 'x-cuenta-id' ? cuentaId : undefined),
  };
  return { getHandler: () => manejador, getClass: () => clase, switchToHttp: () => ({ getRequest: () => peticion }) } as never;
}

const { ControladorMfa, ControladorClientes } = controladores;
const CLIENTES = () => peticionA(ControladorClientes.prototype.listar, ControladorClientes);
const ACTIVACION = () => [
  peticionA(ControladorMfa.prototype.estado, ControladorMfa),
  peticionA(ControladorMfa.prototype.iniciar, ControladorMfa, 'POST'),
  peticionA(ControladorMfa.prototype.confirmar, ControladorMfa, 'POST'),
];

const valorOriginal = process.env[VARIABLE_MFA_OBLIGATORIA];
const desdeOriginal = process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];

before(async () => {
  delete process.env[VARIABLE_MFA_OBLIGATORIA];
  delete process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
});

after(async () => {
  if (valorOriginal !== undefined) process.env[VARIABLE_MFA_OBLIGATORIA] = valorOriginal;
  if (desdeOriginal !== undefined) process.env[VARIABLE_MFA_OBLIGATORIA_DESDE] = desdeOriginal;
  await pg?.close();
});

afterEach(async () => {
  await politica(false);
});

describe('(a) sin código el día exigido: lo activa en el mismo flujo y entra', () => {
  it('Dirección: el login lo dice, solo la activación está abierta, lo activa con QR y código, recibe 10 códigos y entra', async () => {
    await politica(true, AYER);
    const direccion = await deDireccion();

    const sesion = await entrar(direccion);
    assert.equal(sesion.mfaPorActivar, true, 'el panel la lleva directo a activarlo');
    assert.equal(sesion.accessToken, 'acceso-de-prueba', 'tiene sesión: no queda afuera');
    await assert.rejects(guardia(direccion).canActivate(CLIENTES()), ErrorMfaRequerida);
    for (const ruta of ACTIVACION()) assert.equal(await guardia(direccion).canActivate(ruta), true, 'la activación sigue abierta');
    assert.equal((await mfa().estado(ctx(direccion))).accesoRestringido, true);

    const { secreto, codigos } = await activar(direccion);
    assert.equal(codigos.length, 10, 'los códigos de respaldo para descargar');
    assert.equal(await guardia(direccion).canActivate(CLIENTES()), true, 'con el código activo, todo abierto');

    const despues = await entrar(direccion, codigoPara(secreto, pasoActual() + 1));
    assert.equal(despues.mfaPorActivar, undefined);
  });

  it('una persona del equipo (Supervisión), igual; quien no tiene el rol marcado entra como siempre', async () => {
    await politica(true, AYER);
    const supervisora = await delEquipo('Supervisión', ['SUPERVISOR']);
    const asesora = await delEquipo('Asesora', ['ASESOR']);
    assert.equal((await entrar(supervisora)).mfaPorActivar, true);
    assert.equal((await entrar(asesora)).mfaPorActivar, undefined);
    await activar(supervisora);
    assert.equal(await guardia(supervisora).canActivate(CLIENTES()), true);
  });

  it('antes del día: entra al panel con el aviso, sin que la lleven a activarlo', async () => {
    await politica(true, '2999-01-01');
    const supervisora = await delEquipo('Supervisión', ['SUPERVISOR']);
    assert.equal((await entrar(supervisora)).mfaPorActivar, undefined);
    assert.equal(await guardia(supervisora).canActivate(CLIENTES()), true);
    assert.equal((await mfa().estado(ctx(supervisora))).exigidaDesde, '2999-01-01');
  });
});

describe('(b) perdió el celular: entra con un código de respaldo', () => {
  it('con la política en vigor, un código de respaldo abre la sesión y quedan 9', async () => {
    await politica(true, AYER);
    const gestion = await delEquipo('Gestión', ['ADMIN']);
    const { codigos } = await activar(gestion);
    const sesion = await entrar(gestion, codigos[3]!.toLowerCase().replace('-', ' '));
    assert.equal(sesion.codigosRecuperacionRestantes, 9);
    assert.equal(sesion.mfaPorActivar, undefined);
    assert.equal(await guardia(gestion).canActivate(CLIENTES()), true);
  });
});

describe('(c) perdió todo: se lo restablecen desde Usuarios y, al entrar, lo vuelve a activar', () => {
  it('Gestión del negocio restablece el de una asesora (rol exigido); ella entra, lo activa y sigue', async () => {
    await politica(true, AYER, ['ADMIN', 'ASESOR']);
    const gestion = await delEquipo('Gestión', ['ADMIN']);
    const asesora = await delEquipo('Asesora', ['ASESOR']);
    const deGestion = await activar(gestion);
    await activar(asesora);

    await mfa().restablecerDe(ctx(gestion), asesora.id, { motivo: 'Perdió el celular y los códigos', codigo: codigoPara(deGestion.secreto, pasoActual() + 1) });
    const sesion = await entrar(asesora);
    assert.equal(sesion.mfaPorActivar, true, 'sin código pendiente de pedir: entra a activarlo');
    const nuevo = await activar(asesora);
    assert.equal(nuevo.codigos.length, 10);
    assert.equal(await guardia(asesora).canActivate(CLIENTES()), true);
  });

  it('Dirección restablece el de Supervisión (rol administrativo); Gestión no puede', async () => {
    await politica(true, AYER);
    const direccion = await deDireccion();
    const gestion = await delEquipo('Gestión', ['ADMIN']);
    const supervisora = await delEquipo('Supervisión', ['SUPERVISOR']);
    const deDir = await activar(direccion);
    const deGestion = await activar(gestion);
    await activar(supervisora);
    await assert.rejects(
      mfa().restablecerDe(ctx(gestion), supervisora.id, { motivo: 'Cambió de celular', codigo: codigoPara(deGestion.secreto, pasoActual() + 1) }),
      ErrorProhibido,
    );
    await mfa().restablecerDe(ctx(direccion), supervisora.id, { motivo: 'Cambió de celular', codigo: codigoPara(deDir.secreto, pasoActual() + 1) });
    assert.equal((await entrar(supervisora)).mfaPorActivar, true);
  });
});

describe('(d) la única persona de Dirección pierde todo: nunca queda afuera', () => {
  it('otra persona de Dirección se lo restablece desde Usuarios; Administración no puede', async () => {
    await politica(true, AYER);
    const direccion = await deDireccion('Dirección principal');
    const otra = await deDireccion('Dirección suplente');
    const administracion: Persona = { ...(await deDireccion('Administración')), rol: 'admin' };
    await pg.query(`UPDATE usuarios SET rol = 'admin' WHERE id = $1`, [administracion.id]);
    await activar(direccion);
    const deOtra = await activar(otra);
    const deAdmin = await activar(administracion);
    await assert.rejects(
      mfa().restablecerDe(ctx(administracion), direccion.id, { motivo: 'Perdió todo', codigo: codigoPara(deAdmin.secreto, pasoActual() + 1) }),
      ErrorProhibido,
    );
    await mfa().restablecerDe(ctx(otra), direccion.id, { motivo: 'Perdió el celular y los códigos', codigo: codigoPara(deOtra.secreto, pasoActual() + 1) });
    assert.equal((await entrar(direccion)).mfaPorActivar, true);
    await activar(direccion);
    assert.equal(await guardia(direccion).canActivate(CLIENTES()), true);
  });

  it('sin otra persona de Dirección: el comando de soporte lo restablece por el correo, con auditoría; ella entra y lo activa', async () => {
    await politica(true, AYER);
    const direccion = await deDireccion('Dirección única');
    await activar(direccion);
    const r = await mfa().restablecerPorSoporte(direccion.email.toUpperCase(), 'Perdió el celular y los códigos', randomUUID());
    assert.equal(r.restablecida, true);
    const auditoria = await pg.query<{ actor_id: string | null; cuenta_id: string | null; despues: Record<string, unknown> }>(
      `SELECT actor_id, cuenta_id, despues FROM auditoria WHERE accion = 'mfa_restablecido' AND recurso_id = $1`,
      [direccion.id],
    );
    assert.equal(auditoria.rows.length, 1);
    assert.equal(auditoria.rows[0]!.actor_id, null);
    assert.ok(auditoria.rows[0]!.cuenta_id, 'queda en la auditoría del negocio, aunque Dirección no sea de una sola');
    assert.equal(auditoria.rows[0]!.despues['segundoFactor'], 'soporte');
    assert.equal(auditoria.rows[0]!.despues['codigosBorrados'], 10);

    const sesion = await entrar(direccion);
    assert.equal(sesion.mfaPorActivar, true);
    await activar(direccion);
    assert.equal(await guardia(direccion).canActivate(CLIENTES()), true);
  });

  it('el comando de soporte pide motivo y un correo que exista con el código configurado', async () => {
    const sinCodigo = await deDireccion('Sin código');
    await assert.rejects(mfa().restablecerPorSoporte(sinCodigo.email, 'ok', randomUUID()), /motivo/u);
    await assert.rejects(mfa().restablecerPorSoporte('nadie@prueba.co', 'Perdió el celular', randomUUID()), /No encontramos/u);
    await assert.rejects(mfa().restablecerPorSoporte(sinCodigo.email, 'Perdió el celular', randomUUID()), /no tiene el código/u);
  });
});

describe('(e) «Recordar este equipo» 30 días', () => {
  it('con la política en vigor, en el equipo recordado basta la contraseña durante 30 días; en otro, el código', async () => {
    await politica(true, AYER);
    const supervisora = await delEquipo('Supervisión', ['SUPERVISOR']);
    const { secreto } = await activar(supervisora);
    const sesion = await entrar(supervisora, codigoPara(secreto, pasoActual() + 1), { recordarEquipo: true });
    const equipo = sesion.equipoRecordado!;
    const dias = (Date.parse(equipo.expiraEn) - Date.now()) / 86_400_000;
    assert.ok(dias > 29.9 && dias <= 30, `30 días (${dias})`);
    const directa = await identidad().entrar({ email: supervisora.email, contrasena: CLAVE, equipos: [equipo.token] }, randomUUID());
    assert.ok('accessToken' in directa, 'sin pedir el código');
    assert.equal((directa as SesionConSegundoFactor).mfaPorActivar, undefined);
    const otroEquipo = await identidad().entrar({ email: supervisora.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in otroEquipo);
  });
});

describe('(f) el reloj del celular corrido unos segundos no deja afuera', () => {
  it('se aceptan los códigos de 30 s antes y 30 s después; 60 s, no', () => {
    const secreto = 'JBSWY3DPEHPK3PXP';
    const ahora = new Date();
    const paso = pasoActual(ahora);
    for (const delta of [-1, 0, 1]) assert.equal(verificarCodigo(secreto, codigoPara(secreto, paso + delta), ahora), paso + delta, `±${delta}`);
    for (const delta of [-2, 2]) assert.equal(verificarCodigo(secreto, codigoPara(secreto, paso + delta), ahora), null, `${delta}`);
    assert.equal(PASO_SEGUNDOS, 30);
  });

  it('activa con el celular atrasado y entra con el celular adelantado', async () => {
    await politica(true, AYER);
    const auditora = await delEquipo('Auditoría', ['AUDITORIA']);
    const { secreto } = await activar(auditora, pasoActual() - 1);
    const sesion = await entrar(auditora, codigoPara(secreto, pasoActual() + 1));
    assert.equal(sesion.accessToken, 'acceso-de-prueba');
  });
});

describe('(g) política apagada: quien lo activó por su cuenta sigue entrando con su código', () => {
  it('Dirección y una asesora lo activan con la política apagada: el login pide el código, con él entran; pueden desactivarlo', async () => {
    await politica(false);
    const direccion = await deDireccion();
    const asesora = await delEquipo('Asesora', ['ASESOR']);
    const deDir = await activar(direccion);
    const deAsesora = await activar(asesora);

    const sinCodigo = await identidad().entrar({ email: direccion.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in sinCodigo, 'con el código activo, siempre se pide');
    await assert.rejects(identidad().verificarMfa({ ticket: sinCodigo.ticket, codigo: '000000' }, randomUUID()), ErrorNoAutenticado);
    const otro = await identidad().entrar({ email: direccion.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in otro);
    const sesion = await identidad().verificarMfa({ ticket: otro.ticket, codigo: codigoPara(deDir.secreto, pasoActual() + 1) }, randomUUID());
    assert.equal(sesion.accessToken, 'acceso-de-prueba');
    assert.equal(sesion.mfaPorActivar, undefined);

    const estado = await mfa().estado(ctx(direccion));
    assert.equal(estado.obligatorio, false, 'apagada: no se impone por código');
    assert.equal(estado.exigidaDesde, null);
    assert.deepEqual(await mfa().desactivar(ctx(asesora), { codigo: codigoPara(deAsesora.secreto, pasoActual() + 1) }), { desactivado: true });
    assert.equal((await entrar(asesora)).mfaPorActivar, undefined, 'sin código y sin política: entra como siempre');
  });
});
