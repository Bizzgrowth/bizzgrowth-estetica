import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  AJUSTES_USUARIOS_147,
  FabricaRol,
  MATRIZ_ROLES,
  PERMISO_GESTIONAR_CUENTA,
  ROLES_DE_CUENTA,
  ROLES_NEGOCIO,
  esPermisoDePlataforma,
  puedeOtorgarRol,
  type CodigoPermiso,
  type NombreRol,
} from '../src/comun/contratos';
import { ControladorRoles, ControladorUsuarios } from '../src/modulos/http/controladores';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosRoles } from '../src/modulos/identidad/casos-roles';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { GuardiaAcceso, permisosEfectivos } from '../src/nucleo/guardia';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Gestión del negocio (rol de negocio ADMIN) crea, suspende, reactiva y elimina a las
 * personas de SU negocio y les da cualquier rol del negocio, con `usuario:gestionar-cuenta` (de negocio, no de
 * plataforma). Nunca crea ni nombra Dirección ni Administración, no toca a la plataforma ni a otros negocios, no se
 * elimina ni se suspende a sí misma y el negocio no queda sin Gestión activa. Los demás roles siguen sin poder (403).
 * Datos inventados; guardia, casos de uso y PostgreSQL (PGlite) reales.
 */

const SQL_147 = '';

let pg: PGlite;
const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const identidad = () => new CasosIdentidad(db() as never, { hash: async (t: string) => t } as never, {} as never, auditor(), {} as never);
const roles = () => new CasosRoles(db() as never, auditor());
let n = 0;
const alta = (cuentaId: string | null, codigo: string | null, rol: NombreRol = 'user') => ({
  nombreCompleto: 'Persona inventada',
  email: `gestion${++n}@prueba.co`,
  contrasena: 'una-clave-larga-1',
  rol,
  ...(cuentaId ? { cuentaId } : {}),
  roles: codigo ? [codigo] : [],
});

async function dePlataforma(rol: 'owner' | 'admin'): Promise<string> {
  const id = randomUUID();
  await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', $4, NULL)`, [
    id,
    `Plataforma ${rol}`,
    `${id}@prueba.co`,
    rol,
  ]);
  return id;
}

function contextoPlataforma(cuentaId: string, usuarioId: string, rol: 'owner' | 'admin'): Contexto {
  const base = contextoDe(cuentaId, usuarioId, rol);
  return { ...base, actor: { ...base.actor, cuentaId: null } };
}

async function rolesDe(usuarioId: string): Promise<string[]> {
  const r = await pg.query<{ codigo: string }>(`SELECT r.codigo FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = $1`, [usuarioId]);
  return r.rows.map(f => f.codigo);
}

async function estadoDe(usuarioId: string): Promise<string | undefined> {
  return (await pg.query<{ estado: string }>(`SELECT estado FROM usuarios WHERE id = $1`, [usuarioId])).rows[0]?.estado;
}

async function existe(usuarioId: string): Promise<boolean> {
  return (await pg.query(`SELECT 1 FROM usuarios WHERE id = $1`, [usuarioId])).rows.length === 1;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg?.close();
});

//*****************************************************************//
//****  La guardia: 403 por rol en las rutas de Usuarios         ****//
//*****************************************************************//

interface Ruta {
  nombre: string;
  clase: Function;
  manejador: Function;
  metodo: string;
}

const RUTAS: Ruta[] = [
  ['ControladorUsuarios.crear', ControladorUsuarios, 'crear'],
  ['ControladorUsuarios.actualizar', ControladorUsuarios, 'actualizar'],
  ['ControladorUsuarios.eliminar', ControladorUsuarios, 'eliminar'],
  ['ControladorRoles.asignar', ControladorRoles, 'asignar'],
].map(([nombre, clase, metodo]) => {
  const manejador = (clase as { prototype: Record<string, Function> }).prototype[metodo as string]!;
  const verbo = RequestMethod[new Reflector().get<RequestMethod>(METHOD_METADATA, manejador)];
  return { nombre: nombre as string, clase: clase as Function, manejador, metodo: verbo };
});

async function pasa(usuarioId: string, rol: NombreRol, ruta: Ruta, cuentaId?: string): Promise<boolean> {
  const tokens = { leerAcceso: () => ({ sub: usuarioId, rol }) };
  const guardia = new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
  const p = {
    method: ruta.metodo,
    header: (nombre: string) => (nombre === 'authorization' ? 'Bearer t' : nombre === 'x-cuenta-id' ? cuentaId : undefined),
  };
  try {
    return await guardia.canActivate({ getHandler: () => ruta.manejador, getClass: () => ruta.clase, switchToHttp: () => ({ getRequest: () => p }) } as never);
  } catch (error) {
    if (error instanceof ErrorProhibido) return false;
    throw error;
  }
}

describe('la guardia de Usuarios por rol', () => {
  it('crear, cambiar, eliminar y cambiar el rol: solo Gestión del negocio entre los roles de negocio (Auditoría solo consulta); la plataforma pasa', async () => {
    const cuentaId = await crearCuenta(pg);
    for (const rol of ['ADMIN', 'SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'AUDITORIA', 'IA', 'ETIQUETAS']) {
      const persona = await crearUsuario(pg, cuentaId, `Con ${rol}`, [rol]);
      for (const ruta of RUTAS) {
        assert.equal(await pasa(persona, 'user', ruta), rol === 'ADMIN', `${rol} en ${ruta.nombre} (${ruta.metodo})`);
      }
    }
    const sinRol = await crearUsuario(pg, cuentaId, 'Sin rol');
    for (const ruta of RUTAS) assert.equal(await pasa(sinRol, 'user', ruta), false, `sin rol en ${ruta.nombre}`);
    for (const rol of ['owner', 'admin'] as const) {
      const id = await dePlataforma(rol);
      for (const ruta of RUTAS) assert.equal(await pasa(id, rol, ruta, cuentaId), true, `${rol} en ${ruta.nombre}`);
    }
  });

  it('el permiso es de negocio y solo lo trae Gestión del negocio; /sesion/yo lo dice', async () => {
    assert.equal(esPermisoDePlataforma(PERMISO_GESTIONAR_CUENTA), false, 'no es de plataforma (carta, NOVENO)');
    assert.deepEqual(ROLES_NEGOCIO.filter(rol => PERMISO_GESTIONAR_CUENTA in MATRIZ_ROLES[rol]), ['ADMIN']);
    const cuentaId = await crearCuenta(pg);
    const gestion = await crearUsuario(pg, cuentaId, 'Gestión', ['ADMIN']);
    const supervision = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);
    const deGestion = await permisosEfectivos(comoBaseDatos(pg) as never, gestion, FabricaRol.desde('user'));
    assert.ok(deGestion.includes(PERMISO_GESTIONAR_CUENTA));
    for (const dePlataformaCodigo of ['usuario:crear', 'usuario:suspender', 'usuario:eliminar', 'usuario:otorgar-admin', 'usuario:otorgar-owner'] as CodigoPermiso[]) {
      assert.ok(!deGestion.includes(dePlataformaCodigo), `Gestión no recibe ${dePlataformaCodigo}`);
    }
    assert.ok(!(await permisosEfectivos(comoBaseDatos(pg) as never, supervision, FabricaRol.desde('user'))).includes(PERMISO_GESTIONAR_CUENTA));
  });
});

//*****************************************************************//
//****  Los casos de uso: lo que puede y lo que no               ****//
//*****************************************************************//

describe('Gestión del negocio gestiona a su equipo', () => {
  let cuentaId: string;
  let otraCuenta: string;
  let gestion: string;
  let ctx: Contexto;

  before(async () => {
    cuentaId = await crearCuenta(pg);
    otraCuenta = await crearCuenta(pg);
    gestion = await crearUsuario(pg, cuentaId, 'Gestión del negocio', ['ADMIN']);
    ctx = contextoDe(cuentaId, gestion);
  });

  it('crea a una persona de su negocio con cualquier rol del negocio, también Gestión, Supervisión y Auditoría', async () => {
    for (const rol of ROLES_DE_CUENTA.filter(r => r.plataforma === 'user')) {
      const creada = await identidad().crear(ctx, alta(cuentaId, rol.negocio));
      assert.equal(creada.cuentaId, cuentaId, rol.codigo);
      assert.deepEqual(await rolesDe(creada.id), [rol.negocio], rol.codigo);
    }
    const auditado = await pg.query(`SELECT 1 FROM auditoria WHERE accion = 'usuario_creado' AND actor_id = $1`, [gestion]);
    assert.ok(auditado.rows.length > 0, 'queda en la auditoría');
  });

  it('no crea Dirección ni Administración, ni en otro negocio, ni cuentas de servicio', async () => {
    await assert.rejects(identidad().crear(ctx, alta(null, null, 'owner')), ErrorProhibido);
    await assert.rejects(identidad().crear(ctx, alta(null, null, 'admin')), ErrorProhibido);
    await assert.rejects(identidad().crear(ctx, alta(otraCuenta, 'ASESOR')), ErrorNoEncontrado);
    for (const tecnico of ['SISTEMA', 'ETIQUETAS']) {
      await assert.rejects(identidad().crear(ctx, alta(cuentaId, tecnico)), ErrorValidacion, tecnico);
    }
    const enOtra = await pg.query(`SELECT 1 FROM usuarios WHERE cuenta_id = $1`, [otraCuenta]);
    assert.equal(enOtra.rows.length, 0);
    const plataforma = await pg.query(`SELECT 1 FROM usuarios WHERE email LIKE 'gestion%' AND rol <> 'user'`);
    assert.equal(plataforma.rows.length, 0);
  });

  it('suspende, retira y reactiva a una persona de su equipo', async () => {
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    assert.equal((await identidad().actualizar(ctx, asesora, { estado: 'suspendido' })).estado, 'suspendido');
    assert.equal((await identidad().actualizar(ctx, asesora, { estado: 'retirado' })).estado, 'retirado');
    assert.equal((await identidad().actualizar(ctx, asesora, { estado: 'activo' })).estado, 'activo');
  });

  it('elimina a una persona de su equipo, con su registro en la auditoría', async () => {
    const recepcion = await crearUsuario(pg, cuentaId, 'Recepción', ['RECEPCION']);
    assert.deepEqual(await identidad().eliminar(ctx, recepcion), { eliminado: true });
    assert.equal(await existe(recepcion), false);
    const auditado = await pg.query<{ antes: { rol: string } }>(
      `SELECT antes FROM auditoria WHERE accion = 'usuario_eliminado' AND recurso_id = $1 AND actor_id = $2`,
      [recepcion, gestion],
    );
    assert.equal(auditado.rows.length, 1);
  });

  it('da y quita cualquier rol del negocio a su equipo, también los administrativos', async () => {
    const persona = await crearUsuario(pg, cuentaId, 'Persona', ['ASESOR']);
    for (const codigo of ['SUPERVISOR', 'AUDITORIA', 'ADMIN', 'RECEPCION']) {
      assert.deepEqual(await roles().asignar(ctx, persona, { roles: [codigo] }), { roles: [codigo] });
      assert.deepEqual(await rolesDe(persona), [codigo]);
    }
    await assert.rejects(roles().asignar(ctx, persona, { roles: ['SISTEMA'] }), ErrorValidacion);
    await assert.rejects(roles().asignar(ctx, persona, { roles: ['admin'] }), ErrorValidacion);
  });

  it('no toca a Dirección, Administración ni a personas de otro negocio (no las encuentra)', async () => {
    const owner = await dePlataforma('owner');
    const admin = await dePlataforma('admin');
    const ajena = await crearUsuario(pg, otraCuenta, 'De otro negocio', ['ASESOR']);
    for (const destino of [owner, admin, ajena]) {
      await assert.rejects(identidad().actualizar(ctx, destino, { estado: 'suspendido' }), ErrorNoEncontrado);
      await assert.rejects(identidad().eliminar(ctx, destino), ErrorNoEncontrado);
      await assert.rejects(roles().asignar(ctx, destino, { roles: ['ASESOR'] }), ErrorNoEncontrado);
      assert.equal(await estadoDe(destino), 'activo');
    }
    assert.deepEqual(await rolesDe(ajena), ['ASESOR']);
  });

  it('no vuelve a nadie Dirección ni Administración', async () => {
    const persona = await crearUsuario(pg, cuentaId, 'Persona', ['ASESOR']);
    await assert.rejects(identidad().actualizar(ctx, persona, { rol: 'admin' }), ErrorProhibido);
    await assert.rejects(identidad().actualizar(ctx, persona, { rol: 'owner' }), ErrorProhibido);
    const fila = await pg.query<{ rol: string }>(`SELECT rol FROM usuarios WHERE id = $1`, [persona]);
    assert.equal(fila.rows[0]?.rol, 'user');
  });

  it('no se elimina, no se suspende y no se cambia el rol a sí misma', async () => {
    await assert.rejects(identidad().eliminar(ctx, gestion), ErrorReglaNegocio);
    await assert.rejects(identidad().actualizar(ctx, gestion, { estado: 'suspendido' }), ErrorReglaNegocio);
    await assert.rejects(roles().asignar(ctx, gestion, { roles: ['ASESOR'] }), ErrorReglaNegocio);
    assert.equal(await estadoDe(gestion), 'activo');
    assert.deepEqual(await rolesDe(gestion), ['ADMIN']);
  });

  it('no toca una cuenta de servicio (SISTEMA) de su negocio', async () => {
    const servicio = await crearUsuario(pg, cuentaId, 'Integración', ['SISTEMA']);
    await assert.rejects(identidad().eliminar(ctx, servicio), ErrorProhibido);
    await assert.rejects(identidad().actualizar(ctx, servicio, { estado: 'suspendido' }), ErrorProhibido);
    await assert.rejects(roles().asignar(ctx, servicio, { roles: ['ASESOR'] }), ErrorProhibido);
    assert.equal(await existe(servicio), true);
    assert.deepEqual(await rolesDe(servicio), ['SISTEMA']);
  });

  it('con otra Gestión activa, suspende, quita el rol y elimina a la otra Gestión', async () => {
    const otraGestion = await crearUsuario(pg, cuentaId, 'Otra Gestión', ['ADMIN']);
    await identidad().actualizar(ctx, otraGestion, { estado: 'suspendido' });
    await identidad().actualizar(ctx, otraGestion, { estado: 'activo' });
    await roles().asignar(ctx, otraGestion, { roles: ['SUPERVISOR'] });
    await roles().asignar(ctx, otraGestion, { roles: ['ADMIN'] });
    assert.deepEqual(await identidad().eliminar(ctx, otraGestion), { eliminado: true });
  });

  it('Auditoría ve Usuarios pero no crea, no suspende y no elimina, ni llamando al caso de uso', async () => {
    const auditora = await crearUsuario(pg, cuentaId, 'Auditora', ['AUDITORIA']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const ctxAuditora = contextoDe(cuentaId, auditora);
    await assert.rejects(identidad().crear(ctxAuditora, alta(cuentaId, 'ASESOR')), ErrorProhibido);
    await assert.rejects(identidad().actualizar(ctxAuditora, asesora, { estado: 'suspendido' }), ErrorProhibido);
    await assert.rejects(identidad().eliminar(ctxAuditora, asesora), ErrorProhibido);
    await assert.rejects(roles().asignar(ctxAuditora, asesora, { roles: ['SUPERVISOR'] }), ErrorProhibido);
    assert.equal(await estadoDe(asesora), 'activo');
  });
});

describe('el negocio nunca queda sin Gestión activa', () => {
  // Quien gestiona es siempre una Gestión activa que no se toca a sí misma, así que con las reglas de hoy nunca deja la
  // negocio sin Gestión. La salvaguarda queda para cuando otro rol reciba el permiso: se prueba dándoselo aquí, solo en
  // esta base, a Supervisión.
  it('si quien gestiona no es Gestión, no suspende, no quita el rol ni elimina a la única Gestión activa', async () => {
    const aislada = await baseNueva();
    try {
      await aplicar(aislada, await migracionesDelMigrador());
      await aislada.query(
        `INSERT INTO rol_permisos (rol_id, permiso_codigo, ambito) SELECT id, 'usuario:leer', 'todos' FROM roles WHERE codigo = 'SUPERVISOR'
         UNION ALL SELECT id, 'usuario:gestionar-cuenta', 'todos' FROM roles WHERE codigo = 'SUPERVISOR'`,
      );
      const base = baseConTransaccion(aislada);
      const ident = new CasosIdentidad(base as never, { hash: async (t: string) => t } as never, {} as never, new Auditor(base as never), {} as never);
      const rol = new CasosRoles(base as never, new Auditor(base as never));
      const cuenta = await crearCuenta(aislada);
      const unica = await crearUsuario(aislada, cuenta, 'Única Gestión', ['ADMIN']);
      const ctxSup = contextoDe(cuenta, await crearUsuario(aislada, cuenta, 'Supervisión', ['SUPERVISOR']));
      await assert.rejects(ident.actualizar(ctxSup, unica, { estado: 'suspendido' }), ErrorReglaNegocio);
      await assert.rejects(rol.asignar(ctxSup, unica, { roles: ['ASESOR'] }), ErrorReglaNegocio);
      await assert.rejects(ident.eliminar(ctxSup, unica), ErrorReglaNegocio);
      // Con una Gestión suspendida no cuenta: sigue siendo la única activa.
      await crearUsuario(aislada, cuenta, 'Gestión suspendida', ['ADMIN']).then(id => aislada.query(`UPDATE usuarios SET estado = 'suspendido' WHERE id = $1`, [id]));
      await assert.rejects(ident.eliminar(ctxSup, unica), ErrorReglaNegocio);
      // Con otra activa, sí.
      await crearUsuario(aislada, cuenta, 'Otra Gestión', ['ADMIN']);
      assert.deepEqual(await ident.eliminar(ctxSup, unica), { eliminado: true });
    } finally {
      await aislada.close();
    }
  });
});

describe('la plataforma sigue como estaba', () => {
  it('el admin de plataforma crea, suspende y elimina en cualquier negocio, pero no da roles administrativos; el owner sí', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await dePlataforma('admin');
    const owner = await dePlataforma('owner');
    const ctxAdmin = contextoPlataforma(cuentaId, admin, 'admin');
    const creada = await identidad().crear(ctxAdmin, alta(cuentaId, 'ASESOR'));
    assert.equal((await identidad().actualizar(ctxAdmin, creada.id, { estado: 'suspendido' })).estado, 'suspendido');
    await assert.rejects(identidad().crear(ctxAdmin, alta(cuentaId, 'ADMIN')), ErrorProhibido);
    await assert.rejects(roles().asignar(ctxAdmin, creada.id, { roles: ['SUPERVISOR'] }), ErrorProhibido);
    assert.deepEqual(await roles().asignar(contextoPlataforma(cuentaId, owner, 'owner'), creada.id, { roles: ['SUPERVISOR'] }), { roles: ['SUPERVISOR'] });
    // La única Gestión de un negocio sí la puede eliminar la plataforma (la regla es para quien gestiona desde el negocio).
    const unica = await crearUsuario(pg, cuentaId, 'Única Gestión', ['ADMIN']);
    assert.deepEqual(await identidad().eliminar(ctxAdmin, unica), { eliminado: true });
    assert.deepEqual(await identidad().eliminar(ctxAdmin, creada.id), { eliminado: true });
  });

  it('contratos: Gestión del negocio da cualquier rol del negocio, nunca Dirección ni Administración; los demás, lo de siempre', () => {
    const tiene = (lista: string[]) => (permiso: CodigoPermiso) => lista.includes(permiso);
    const gestion = tiene(['usuario:leer', PERMISO_GESTIONAR_CUENTA]);
    const ofrecidos = (puede: (p: CodigoPermiso) => boolean, deUnNegocio: boolean) =>
      ROLES_DE_CUENTA.filter(rol => puedeOtorgarRol(rol, puede, deUnNegocio)).map(rol => rol.codigo);
    assert.deepEqual(ofrecidos(gestion, true), ['ADMIN', 'SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'AUDITORIA', 'IA']);
    assert.deepEqual(ofrecidos(gestion, false), ['ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'IA'], 'el permiso solo vale desde un negocio');
    assert.deepEqual(ofrecidos(tiene(['usuario:leer']), true), ['ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'IA']);
    assert.deepEqual(ofrecidos(tiene(FabricaRol.desde('owner').codigos()), false), ROLES_DE_CUENTA.map(rol => rol.codigo));
  });
});

//*****************************************************************//
//****  La migración 147                                         ****//
//*****************************************************************//

describe('147 · el permiso, solo para Gestión del negocio', () => {



});
