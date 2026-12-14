import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { MATRIZ_ROLES, ROLES_NEGOCIO, esRolSoloLectura, type CodigoRolNegocio, type NombreRol } from '../../contratos/src/index';
import { ControladorMfa } from '../src/modulos/http/controladores';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosMfa, normalizarCodigoRecuperacion } from '../src/modulos/identidad/casos-mfa';
import { CasosKillSwitch } from '../src/modulos/supervision/casos-kill-switch';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import {
  ErrorNoAutenticado,
  ErrorNoEncontrado,
  ErrorProhibido,
  ErrorReglaNegocio,
  ErrorValidacion,
} from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { codigoPara, pasoActual } from '../src/nucleo/totp';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * la verificación en dos pasos con la experiencia del proyecto Inmobiliaria, contra PostgreSQL
 * real (PGlite) con las migraciones del migrador (incluida la 133).
 *
 * Lo que se fija:
 * - activar: QR, primer código y 10 códigos de recuperación; entrar con el código o con uno de recuperación escrito
 *   como venga (minúsculas, sin guion), que queda gastado y dice cuántos quedan;
 * - «Recordar este equipo» 30 días: con su token no se pide el código (la contraseña sí); un token ajeno, viejo u
 *   olvidado no sirve; desactivar y «Olvidar los equipos recordados» los borran;
 * - códigos nuevos: solo con un código de la aplicación; los anteriores dejan de servir;
 * - restablecer la de otra persona: mismo negocio, mismas reglas que el enlace de contraseña, código propio si quien
 *   restablece tiene la suya, motivo obligatorio y fila `mfa_restablecido` en la auditoría;
 * el corte del agente: un equipo recordado no reemplaza el código; tras restablecerla, el punto 3 sigue igual;
 * - permisos por HTTP con la guardia real: 403 por rol exactamente donde el panel no ofrece el botón.
 * Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let otraCuentaId: string;

const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const mfa = () => new CasosMfa(db() as never, cifradorTransparente as never, auditor());
const hasher = { coincide: async (h: string, p: string) => h === `hash:${p}` };
const tokens = { firmarAcceso: () => ({ token: 'acceso-de-prueba', expiraEn: 900 }) };
const identidad = () => new CasosIdentidad(db() as never, hasher as never, tokens as never, auditor(), mfa());
const colas = { cortar: async () => ({ detenidas: ['wa-outbound'], descartados: 0 }), reanudar: async () => undefined };
const corte = () => new CasosKillSwitch(db() as never, colas as never, auditor(), mfa());

const CLAVE = 'clave-larga-de-prueba-1';

async function persona(nombre: string, roles: string[] = [], cuenta = cuentaId): Promise<{ id: string; email: string }> {
  const id = await crearUsuario(pg, cuenta, `${nombre} [EJEMPLO]`, roles);
  await pg.query(`UPDATE usuarios SET password_hash = $2 WHERE id = $1`, [id, `hash:${CLAVE}`]);
  return { id, email: `${id}@prueba.co` };
}

async function dePlataforma(rol: 'owner' | 'admin', nombre: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, $4, $5, NULL)`,
    [id, `${nombre} [EJEMPLO]`, `${id}@prueba.co`, `hash:${CLAVE}`, rol],
  );
  return id;
}

/** Activa la verificación como lo hace la pantalla: iniciar, primer código, códigos de recuperación. */
async function activar(usuarioId: string, rol: NombreRol = 'user'): Promise<{ secreto: string; codigos: string[] }> {
  const ctx = contextoDe(cuentaId, usuarioId, rol);
  const inicio = await mfa().iniciar(ctx);
  assert.match(inicio.uri, /^otpauth:\/\/totp\/Negocio%20Ejemplo%3A/u);
  const { codigosRecuperacion } = await mfa().confirmar(ctx, { codigo: codigoPara(inicio.secreto, pasoActual()) });
  // El paso usado queda gastado (anti-replay): para el login siguiente se usa el próximo paso.
  return { secreto: inicio.secreto, codigos: codigosRecuperacion };
}

/** Un código válido distinto del último aceptado: el del paso siguiente (la ventana acepta ±1). */
const siguiente = (secreto: string) => codigoPara(secreto, pasoActual() + 1);

async function ultimaAuditoria(accion: string): Promise<{ actor: string | null; recurso: string | null; despues: Record<string, unknown> }> {
  const r = await pg.query<{ actor_id: string | null; recurso_id: string | null; despues: Record<string, unknown> }>(
    `SELECT actor_id, recurso_id, despues FROM auditoria WHERE accion = $1 ORDER BY ocurrido_en DESC LIMIT 1`,
    [accion],
  );
  const fila = r.rows[0];
  assert.ok(fila, `sin auditoría ${accion}`);
  return { actor: fila.actor_id, recurso: fila.recurso_id, despues: fila.despues };
}

const desdeOriginal = process.env['CRM_MFA_OBLIGATORIA_DESDE'];

before(async () => {
  delete process.env['CRM_MFA_OBLIGATORIA'];
  delete process.env['CRM_MFA_OBLIGATORIA_DESDE'];
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  otraCuentaId = await crearCuenta(pg);
});

after(async () => {
  await pg?.close();
});

afterEach(() => {
  if (desdeOriginal === undefined) delete process.env['CRM_MFA_OBLIGATORIA_DESDE'];
  else process.env['CRM_MFA_OBLIGATORIA_DESDE'] = desdeOriginal;
});

describe('activar y entrar', () => {
  it('normaliza el código de recuperación como venga escrito', () => {
    assert.equal(normalizarCodigoRecuperacion('abcde fghjk'), 'ABCDE-FGHJK');
    assert.equal(normalizarCodigoRecuperacion(' ABCDE-FGHJK '), 'ABCDE-FGHJK');
    assert.equal(normalizarCodigoRecuperacion('abcdefghjk'), 'ABCDE-FGHJK');
    assert.equal(normalizarCodigoRecuperacion('123456'), '123456');
  });

  it('activar da 10 códigos de recuperación y la auditoría; entrar pide el código; uno de recuperación se gasta', async () => {
    const yo = await persona('Asesora', ['ASESOR']);
    const { secreto, codigos } = await activar(yo.id);
    assert.equal(codigos.length, 10);
    for (const c of codigos) assert.match(c, /^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/u);
    assert.equal((await ultimaAuditoria('mfa_activado')).actor, yo.id);
    const estado = await mfa().estado(contextoDe(cuentaId, yo.id));
    assert.equal(estado.estado, 'activo');
    assert.equal(estado.codigosDisponibles, 10);
    assert.equal(estado.equiposRecordados, 0);

    const desafio = await identidad().entrar({ email: yo.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in desafio);
    const sesion = await identidad().verificarMfa({ ticket: desafio.ticket, codigo: siguiente(secreto) }, randomUUID());
    assert.equal(sesion.accessToken, 'acceso-de-prueba');
    assert.equal(sesion.codigosRecuperacionRestantes, undefined, 'con el código de la app no se avisa de los códigos');
    assert.equal(sesion.equipoRecordado, undefined, 'sin marcar, no recuerda el equipo');

    // Recuperación: en minúsculas y sin guion también vale; dice cuántos quedan; no vale dos veces.
    const escrito = codigos[0]!.replace('-', '').toLowerCase();
    const otro = await identidad().entrar({ email: yo.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in otro);
    const conPapel = await identidad().verificarMfa({ ticket: otro.ticket, codigo: escrito }, randomUUID());
    assert.equal(conPapel.codigosRecuperacionRestantes, 9);
    const tercero = await identidad().entrar({ email: yo.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in tercero);
    await assert.rejects(identidad().verificarMfa({ ticket: tercero.ticket, codigo: codigos[0]! }, randomUUID()), ErrorNoAutenticado);
  });

  it('«Recordar este equipo»: 30 días sin código en ese navegador; la contraseña se sigue pidiendo; ajeno o vencido no sirve', async () => {
    const yo = await persona('Recepción', ['RECEPCION']);
    const colega = await persona('Colega', ['RECEPCION']);
    const { secreto } = await activar(yo.id);
    await activar(colega.id);

    const desafio = await identidad().entrar({ email: yo.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in desafio);
    const sesion = await identidad().verificarMfa({ ticket: desafio.ticket, codigo: siguiente(secreto), recordarEquipo: true }, randomUUID());
    const equipo = sesion.equipoRecordado;
    assert.ok(equipo && equipo.token.length >= 40);
    const dias = (Date.parse(equipo.expiraEn) - Date.now()) / 86_400_000;
    assert.ok(dias > 29.9 && dias <= 30, `caduca a los 30 días (${dias})`);
    const guardado = await pg.query<{ token_hash: string }>(`SELECT token_hash FROM mfa_dispositivos_confiables WHERE usuario_id = $1`, [yo.id]);
    assert.equal(guardado.rows.length, 1);
    assert.notEqual(guardado.rows[0]!.token_hash, equipo.token, 'en la base solo queda el hash');
    assert.equal((await mfa().estado(contextoDe(cuentaId, yo.id))).equiposRecordados, 1);

    // Con el token, la contraseña basta (y queda dicho en la auditoría).
    const directa = await identidad().entrar({ email: yo.email, contrasena: CLAVE, equipos: ['otro-token-de-otra-persona-xx', equipo.token] }, randomUUID());
    assert.ok('accessToken' in directa);
    assert.equal((await ultimaAuditoria('login')).despues['segundoFactor'], 'equipo_recordado');
    // La contraseña se sigue pidiendo.
    await assert.rejects(identidad().entrar({ email: yo.email, contrasena: 'mala-clave-1', equipos: [equipo.token] }, randomUUID()), ErrorNoAutenticado);
    // El token de otra persona no le sirve a la colega.
    const ajena = await identidad().entrar({ email: colega.email, contrasena: CLAVE, equipos: [equipo.token] }, randomUUID());
    assert.ok('mfaRequerido' in ajena);
    // Vencido, tampoco.
    await pg.query(`UPDATE mfa_dispositivos_confiables SET expira_en = now() - interval '1 minute' WHERE usuario_id = $1`, [yo.id]);
    const vencida = await identidad().entrar({ email: yo.email, contrasena: CLAVE, equipos: [equipo.token] }, randomUUID());
    assert.ok('mfaRequerido' in vencida);
    assert.equal((await mfa().estado(contextoDe(cuentaId, yo.id))).equiposRecordados, 0);
  });

  it('olvidar los equipos y desactivar la verificación borran los equipos recordados', async () => {
    const yo = await persona('Profesional', ['PROFESIONAL']);
    const { secreto } = await activar(yo.id);
    const recordar = async (paso: number) => {
      const d = await identidad().entrar({ email: yo.email, contrasena: CLAVE }, randomUUID());
      assert.ok('mfaRequerido' in d);
      return (await identidad().verificarMfa({ ticket: d.ticket, codigo: codigoPara(secreto, paso), recordarEquipo: true }, randomUUID())).equipoRecordado!.token;
    };
    const token = await recordar(pasoActual() + 1);
    const ctx = contextoDe(cuentaId, yo.id);
    assert.deepEqual(await mfa().olvidarEquipos(ctx), { olvidados: 1 });
    assert.equal((await ultimaAuditoria('mfa_equipos_olvidados')).despues['equipos'], 1);
    const otra = await identidad().entrar({ email: yo.email, contrasena: CLAVE, equipos: [token] }, randomUUID());
    assert.ok('mfaRequerido' in otra, 'olvidado, vuelve a pedir el código');

    // PROFESIONAL no la tiene obligatoria: puede desactivarla, y se lleva los equipos.
    await pg.query(`INSERT INTO mfa_dispositivos_confiables (id, usuario_id, token_hash, expira_en) VALUES ($1, $2, 'x', now() + interval '1 day')`, [randomUUID(), yo.id]);
    await mfa().desactivar(ctx, { codigo: codigoPara(secreto, pasoActual()) });
    const quedan = await pg.query(`SELECT 1 FROM mfa_dispositivos_confiables WHERE usuario_id = $1`, [yo.id]);
    assert.equal(quedan.rows.length, 0);
  });

  it('códigos nuevos: solo con un código de la aplicación; los anteriores dejan de servir', async () => {
    const yo = await persona('Auxiliar', ['AUXILIAR']);
    const { secreto, codigos } = await activar(yo.id);
    const ctx = contextoDe(cuentaId, yo.id);
    await assert.rejects(mfa().regenerarCodigos(ctx, { codigo: '000000' === codigoPara(secreto, pasoActual()) ? '111111' : '000000' }), ErrorValidacion);
    await assert.rejects(mfa().regenerarCodigos(ctx, { codigo: codigos[1]! }), ErrorValidacion, 'un código de papel no rehace los códigos');
    const nuevos = await mfa().regenerarCodigos(ctx, { codigo: codigoPara(secreto, pasoActual()) });
    assert.equal(nuevos.codigosRecuperacion.length, 10);
    assert.equal((await ultimaAuditoria('mfa_codigos_regenerados')).actor, yo.id);
    const d = await identidad().entrar({ email: yo.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in d);
    await assert.rejects(identidad().verificarMfa({ ticket: d.ticket, codigo: codigos[1]! }, randomUUID()), ErrorNoAutenticado, 'el viejo ya no sirve');
    const conNuevo = await identidad().verificarMfa({ ticket: d.ticket, codigo: nuevos.codigosRecuperacion[0]! }, randomUUID());
    assert.equal(conNuevo.codigosRecuperacionRestantes, 9);
    // Sin la verificación activa, no hay códigos que rehacer.
    const sin = await persona('Sin MFA', ['ASESOR']);
    await assert.rejects(mfa().regenerarCodigos(contextoDe(cuentaId, sin.id), { codigo: '123456' }), ErrorNoEncontrado);
  });
});

describe('restablecer la verificación de otra persona', () => {
  it('Gestión del negocio restablece la de una asesora: borra todo, pide motivo y queda en la auditoría', async () => {
    const admin = await persona('Gestión', ['ADMIN']);
    const asesora = await persona('Asesora que perdió el celular', ['ASESOR']);
    const { secreto } = await activar(asesora.id);
    const d = await identidad().entrar({ email: asesora.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in d);
    const token = (await identidad().verificarMfa({ ticket: d.ticket, codigo: siguiente(secreto), recordarEquipo: true }, randomUUID())).equipoRecordado!.token;
    const pendiente = await identidad().entrar({ email: asesora.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in pendiente);

    const ctx = contextoDe(cuentaId, admin.id, 'user', 'Gestión');
    await assert.rejects(mfa().restablecerDe(ctx, asesora.id, {}), ErrorValidacion, 'el motivo es obligatorio');
    const r = await mfa().restablecerDe(ctx, asesora.id, { motivo: 'Cambió de celular' });
    assert.equal(r.restablecida, true);
    assert.match(r.persona, /Asesora/u);

    const a = await ultimaAuditoria('mfa_restablecido');
    assert.equal(a.actor, admin.id);
    assert.equal(a.recurso, asesora.id);
    assert.equal(a.despues['motivo'], 'Cambió de celular');
    assert.equal(a.despues['segundoFactor'], 'sin_mfa');
    assert.equal(a.despues['codigosBorrados'], 10);
    assert.equal(a.despues['equiposOlvidados'], 1);

    assert.equal((await mfa().estado(contextoDe(cuentaId, asesora.id))).estado, 'inactivo');
    await assert.rejects(identidad().verificarMfa({ ticket: pendiente.ticket, codigo: siguiente(secreto) }, randomUUID()), ErrorNoAutenticado, 'el paso a medio hacer ya no vale');
    const despues = await identidad().entrar({ email: asesora.email, contrasena: CLAVE, equipos: [token] }, randomUUID());
    assert.ok('accessToken' in despues, 'sin verificación, entra con su contraseña y la vuelve a activar');
    await activar(asesora.id);
  });

  it('quien restablece y tiene la suya activa da su código en el momento', async () => {
    const admin = await persona('Gestión con MFA', ['ADMIN']);
    const { secreto } = await activar(admin.id);
    const asesora = await persona('Asesora', ['ASESOR']);
    await activar(asesora.id);
    const ctx = contextoDe(cuentaId, admin.id);
    await assert.rejects(mfa().restablecerDe(ctx, asesora.id, { motivo: 'Cambió de celular' }), ErrorValidacion);
    await assert.rejects(mfa().restablecerDe(ctx, asesora.id, { motivo: 'Cambió de celular', codigo: '12345' }), ErrorValidacion);
    await mfa().restablecerDe(ctx, asesora.id, { motivo: 'Cambió de celular', codigo: codigoPara(secreto, pasoActual()) });
    assert.equal((await ultimaAuditoria('mfa_restablecido')).despues['segundoFactor'], 'codigo');
  });

  it('reglas por persona: no a uno mismo, no a otro negocio, no a quien no la tiene; lo administrativo, solo Dirección', async () => {
    const admin = await persona('Gestión', ['ADMIN']);
    const ctx = contextoDe(cuentaId, admin.id);
    await activar(admin.id);
    await assert.rejects(mfa().restablecerDe(ctx, admin.id, { motivo: 'Probar conmigo' }), ErrorReglaNegocio);

    const deOtra = await persona('De otro negocio', ['ASESOR'], otraCuentaId);
    await activar(deOtra.id);
    await assert.rejects(mfa().restablecerDe(ctx, deOtra.id, { motivo: 'Cambió de celular' }), ErrorNoEncontrado);

    const sinMfa = await persona('Sin MFA', ['ASESOR']);
    await assert.rejects(mfa().restablecerDe(contextoDe(cuentaId, (await persona('Gestión 2', ['ADMIN'])).id), sinMfa.id, { motivo: 'Cambió de celular' }), ErrorReglaNegocio);

    // Una supervisora tiene rol administrativo: Gestión del negocio no la restablece; Dirección, sí.
    const supervisora = await persona('Supervisora', ['SUPERVISOR']);
    await activar(supervisora.id);
    const gestionSinMfa = await persona('Gestión 3', ['ADMIN']);
    await assert.rejects(mfa().restablecerDe(contextoDe(cuentaId, gestionSinMfa.id), supervisora.id, { motivo: 'Cambió de celular' }), ErrorProhibido);
    const owner = await dePlataforma('owner', 'Dirección');
    await mfa().restablecerDe(contextoDe(cuentaId, owner, 'owner'), supervisora.id, { motivo: 'Cambió de celular' });
    // Y a Dirección no la restablece la administración de la plataforma.
    const otraDireccion = await dePlataforma('owner', 'Dirección 2');
    await activar(otraDireccion, 'owner');
    const plataforma = await dePlataforma('admin', 'Administración');
    await assert.rejects(mfa().restablecerDe(contextoDe(cuentaId, plataforma, 'admin'), otraDireccion, { motivo: 'Cambió de celular' }), ErrorProhibido);
  });
});

describe('el corte del agente no cambia', () => {
  const cuerpo = (extra: Record<string, unknown> = {}) => ({ alcance: 'cuenta', motivo: 'Prueba del corte con MFA', confirmo: true, ...extra });

  it('un equipo recordado no reemplaza el código del corte', async () => {
    const admin = await persona('Gestión con equipo recordado', ['ADMIN']);
    const { secreto } = await activar(admin.id);
    const d = await identidad().entrar({ email: admin.email, contrasena: CLAVE }, randomUUID());
    assert.ok('mfaRequerido' in d);
    const token = (await identidad().verificarMfa({ ticket: d.ticket, codigo: siguiente(secreto), recordarEquipo: true }, randomUUID())).equipoRecordado!.token;
    const ctx = contextoDe(cuentaId, admin.id);
    assert.equal((await mfa().estado(ctx)).corteSinCodigo, false);
    await assert.rejects(corte().cortar(ctx, cuerpo({ equipos: [token] })), ErrorValidacion);
    const r = await corte().cortar(ctx, cuerpo({ codigo: codigoPara(secreto, pasoActual()) }));
    assert.equal((await ultimaAuditoria('kill_switch_activado')).despues['segundoFactor'], 'codigo');
    await corte().reanudar(ctx, r.corteId, { motivo: 'Prueba terminada, se reanuda', codigo: codigoPara(secreto, pasoActual()) });
  });

  it('tras restablecerla sigue igual: sin obligatoria corta sin código; con obligatoria, no', async () => {
    const admin = await persona('Gestión a restablecer', ['ADMIN']);
    await activar(admin.id);
    const owner = await dePlataforma('owner', 'Dirección que restablece');
    await mfa().restablecerDe(contextoDe(cuentaId, owner, 'owner'), admin.id, { motivo: 'Cambió de celular' });
    const ctx = contextoDe(cuentaId, admin.id);
    assert.equal((await mfa().estado(ctx)).corteSinCodigo, true);
    const r = await corte().cortar(ctx, cuerpo({ esSimulacro: true }));
    assert.ok(r.corteId);
    assert.equal((await ultimaAuditoria('kill_switch_simulacro')).despues['segundoFactor'], 'sin_mfa_transitorio');

    process.env['CRM_MFA_OBLIGATORIA_DESDE'] = '2026-01-01';
    assert.equal((await mfa().estado(ctx)).corteSinCodigo, false);
    await assert.rejects(corte().cortar(ctx, cuerpo({ esSimulacro: true })), ErrorReglaNegocio);
  });
});

//****  Permisos iguales en el panel y en la API  ****//

describe('permisos: 403 por rol exactamente donde el panel no ofrece el botón', () => {
  const RAIZ = join(__dirname, '..', '..');
  const leerPanel = (ruta: string) => readFileSync(join(RAIZ, 'frontend-crm', 'src', 'app', ruta), 'utf8');
  const personas = new Map<string, { id: string; rol: NombreRol }>();
  let app: INestApplication;
  let base = '';
  const llamadas: string[] = [];
  const anota = (nombre: string) => async () => {
    llamadas.push(nombre);
    return { ok: nombre };
  };
  const ID = '00000000-0000-4000-8000-000000000001';
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };

  /** El panel ofrece «Restablecer» con `puedeEscribir(sesion, 'usuario:leer')`: tener Usuarios y no ser de solo consulta. */
  const restablece = (rol: CodigoRolNegocio) => MATRIZ_ROLES[rol]['usuario:leer'] !== undefined && !esRolSoloLectura(rol);

  before(async () => {
    for (const rol of ROLES_NEGOCIO) personas.set(rol, { id: (await persona(`${rol} permisos`, [rol])).id, rol: 'user' });
    personas.set('owner', { id: await dePlataforma('owner', 'Dirección permisos'), rol: 'owner' });
    personas.set('admin', { id: await dePlataforma('admin', 'Administración permisos'), rol: 'admin' });
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: [ControladorMfa],
      providers: [{ provide: APP_GUARD, useValue: guardia }],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    // `ControladorMfa` recibe `CasosMfa` por el tipo del constructor (sin `@Inject`), y tsx no emite esos metadatos:
    // el doble se pone en la instancia del controlador.
    (app.get(ControladorMfa) as unknown as { casos: unknown }).casos = {
      estado: anota('estado'),
      iniciar: anota('iniciar'),
      confirmar: anota('confirmar'),
      desactivar: anota('desactivar'),
      regenerarCodigos: anota('regenerarCodigos'),
      olvidarEquipos: anota('olvidarEquipos'),
      restablecerDe: anota('restablecerDe'),
    };
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
  });

  it('cada ruta nueva pide su permiso; el panel ofrece «Restablecer» con el mismo', () => {
    const permiso = (metodo: string) => Reflect.getMetadata(PERMISO, (ControladorMfa.prototype as unknown as Record<string, object>)[metodo]!);
    assert.equal(permiso('regenerarCodigos'), 'perfil:editar');
    assert.equal(permiso('olvidarEquipos'), 'perfil:editar');
    assert.equal(permiso('restablecerDe'), 'usuario:leer');
    const usuarios = leerPanel('paginas/panel/usuarios/usuarios.component.ts');
    assert.match(usuarios, /readonly puedeRestablecer = puedeEscribir\(this\.sesion, 'usuario:leer'\)/u);
    assert.match(usuarios, /puedeRestablecerMfaA\(usuario: UsuarioVista\): boolean \{\s*return this\.puedeRestablecerA\(usuario\) && usuario\.segundoFactorActivo === true;/u);
  });

  /** [método, ruta, caso, ¿la persona la usa sobre sí misma?]. */
  const RUTAS: [string, string, boolean][] = [
    ['mfa/codigos', 'regenerarCodigos', true],
    ['mfa/olvidar-equipos', 'olvidarEquipos', true],
    [`mfa/usuarios/${ID}/restablecer`, 'restablecerDe', false],
  ];

  for (const rol of [...ROLES_NEGOCIO, 'owner', 'admin'] as const) {
    it(`${rol}: lo suyo siempre; restablecer a otra persona solo si el panel le ofrece el botón`, async () => {
      const quien = personas.get(rol)!;
      const deja = (propia: boolean) => propia || rol === 'owner' || rol === 'admin' || restablece(rol as CodigoRolNegocio);
      for (const [ruta, caso, propia] of RUTAS) {
        llamadas.length = 0;
        const r = await fetch(`${base}/api/${ruta}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${quien.id}:${quien.rol}`, 'X-Cuenta-Id': cuentaId },
          body: '{}',
        });
        const texto = await r.text();
        if (deja(propia)) {
          assert.equal(r.status, 201, `${rol} ${ruta}: ${texto}`);
          assert.deepEqual(llamadas, [caso], `${rol} ${ruta}`);
        } else {
          assert.equal(r.status, 403, `${rol} ${ruta}`);
          assert.deepEqual(llamadas, [], `${rol} ${ruta}: no llega al caso de uso`);
        }
      }
    });
  }
});
