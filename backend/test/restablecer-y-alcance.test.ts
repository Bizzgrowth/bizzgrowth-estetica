import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosMfa } from '../src/modulos/identidad/casos-mfa';
import { CasosRestablecer } from '../src/modulos/identidad/casos-restablecer';
import { CasosRoles } from '../src/modulos/identidad/casos-roles';
import { ControladorRestablecer } from '../src/modulos/http/controladores';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Verificación final de, hallazgo medio: SUPERVISOR y el
 * ADMIN de negocio tienen `usuario:restablecer` (015_restablecer.sql) y el
 * caso de uso solo exigía la misma cuenta. Generaban el enlace de un colega
 * con rol administrativo y, si no tenía el segundo factor activo, tomaban su
 * cuenta. El admin de plataforma, sin cuenta en el encabezado, hacía lo mismo
 * con el owner. Ahora el destino administrativo exige poder nombrarlo.
 *
 * También: una persona del equipo solo ve y asigna roles de su equipo (punto
 * 5), y el restablecimiento no se salta un segundo factor ya activo (punto 2).
 */

let pg: PGlite;
const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const hasher = { hash: async (t: string) => `h:${t}`, coincide: async (h: string, t: string) => h === `h:${t}` };
const restablecer = () => new CasosRestablecer(db() as never, hasher as never, auditor());
const roles = () => new CasosRoles(db() as never, auditor());

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

async function crearDePlataforma(rol: 'owner' | 'admin', nombre: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'h:vieja', $4, NULL)`,
    [id, nombre, `${id}@prueba.co`, rol],
  );
  return id;
}

/** Contexto de alguien de plataforma; `cuentaId` nulo es «sin cuenta en el encabezado». */
function contextoPlataforma(usuarioId: string, rol: 'owner' | 'admin', cuentaId: string | null = null): Contexto {
  const base = contextoDe(cuentaId ?? randomUUID(), usuarioId, rol);
  return { ...base, cuentaId, actor: { ...base.actor, cuentaId: null } };
}

async function enlacesDe(usuarioId: string): Promise<number> {
  const consulta = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM restablecimientos WHERE usuario_id = $1`, [usuarioId]);
  return consulta.rows[0]?.n ?? 0;
}

const ADMINISTRATIVOS = ['ADMIN', 'SUPERVISOR', 'AUDITORIA', 'SISTEMA'];

describe('Punto 1 · el enlace de restablecimiento de alguien administrativo exige poder nombrarlo', () => {
  it('el ADMIN de negocio (Usuarios) pasa la guardia, pero no genera el enlace de un colega administrativo; sí el de uno que no lo es. SUPERVISOR no tiene Usuarios (080)', async () => {
    const cuentaId = await crearCuenta(pg);
    const companera = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const colegas = await Promise.all(ADMINISTRATIVOS.map(rol => crearUsuario(pg, cuentaId, `Colega ${rol}`, [rol])));
    for (const rolActor of ['SUPERVISOR', 'ADMIN']) {
      const tieneUsuarios = rolActor === 'ADMIN';
      const actor = await crearUsuario(pg, cuentaId, `Actor ${rolActor}`, [rolActor]);
      const tokens = { leerAcceso: () => ({ sub: actor, rol: 'user' }) };
      const guardia = new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
      const peticion = { method: 'POST', header: (n: string) => (n === 'authorization' ? 'Bearer t' : undefined) };
      const ruta = {
        getHandler: () => ControladorRestablecer.prototype.generar,
        getClass: () => ControladorRestablecer,
        switchToHttp: () => ({ getRequest: () => peticion }),
      } as never;
      if (!tieneUsuarios) {
        await assert.rejects(guardia.canActivate(ruta), ErrorProhibido, `${rolActor} no tiene Usuarios`);
        continue;
      }
      assert.equal(await guardia.canActivate(ruta), true, `${rolActor} tiene Usuarios`);

      const ctx = contextoDe(cuentaId, actor);
      for (const [i, colega] of colegas.entries()) {
        await assert.rejects(restablecer().generar(ctx, colega), ErrorProhibido, `${rolActor} → ${ADMINISTRATIVOS[i]}`);
        assert.equal(await enlacesDe(colega), 0, 'no queda ningún enlace emitido');
      }
      const enlace = await restablecer().generar(ctx, companera);
      assert.ok(enlace.token.length >= 40, `${rolActor} sí restablece a una asesora`);
    }
  });

  it('el admin de plataforma no genera el enlace del owner ni de otro admin ni de un administrativo de cuenta; el owner sí', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearDePlataforma('admin', 'Administración');
    const otroAdmin = await crearDePlataforma('admin', 'Otra administración');
    const owner = await crearDePlataforma('owner', 'Dirección');
    const otroOwner = await crearDePlataforma('owner', 'Otra dirección');
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);

    const ctxAdmin = contextoPlataforma(admin, 'admin');
    for (const destino of [owner, otroAdmin, supervisora]) {
      await assert.rejects(restablecer().generar(ctxAdmin, destino), ErrorProhibido);
      assert.equal(await enlacesDe(destino), 0);
    }
    await assert.rejects(restablecer().generar(contextoPlataforma(admin, 'admin', cuentaId), supervisora), ErrorProhibido);
    assert.ok((await restablecer().generar(ctxAdmin, asesora)).token);

    const ctxOwner = contextoPlataforma(owner, 'owner');
    for (const destino of [otroOwner, admin, supervisora]) {
      assert.ok((await restablecer().generar(ctxOwner, destino)).token, 'el owner restablece a cualquiera');
    }
  });

  it('el aislamiento por cuenta va antes: un colega administrativo de OTRO negocio sigue siendo «no encontrado»', async () => {
    const cuentaId = await crearCuenta(pg);
    const otra = await crearCuenta(pg);
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    const ajena = await crearUsuario(pg, otra, 'Admin ajena', ['ADMIN']);
    await assert.rejects(restablecer().generar(contextoDe(cuentaId, supervisora), ajena), ErrorNoEncontrado);
  });
});

describe('Enlaces emitidos antes de ganar poder administrativo', () => {
  async function escenario() {
    const cuentaId = await crearCuenta(pg);
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const owner = await crearDePlataforma('owner', 'Dirección');
    const { token } = await restablecer().generar(contextoDe(cuentaId, supervisora), asesora);
    assert.equal((await restablecer().verificar(token)).valido, true, 'recién emitido vale');
    return { cuentaId, supervisora, asesora, owner, token };
  }

  async function pendientes(usuarioId: string): Promise<number> {
    const consulta = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM restablecimientos WHERE usuario_id = $1 AND usado_en IS NULL AND invalidado_en IS NULL`,
      [usuarioId],
    );
    return consulta.rows[0]?.n ?? 0;
  }

  async function noVale(token: string, asesora: string): Promise<void> {
    assert.equal((await restablecer().verificar(token)).valido, false);
    await assert.rejects(restablecer().consumir({ token, contrasena: 'una-contrasena-nueva' }, randomUUID()), ErrorValidacion);
    const hash = await pg.query<{ password_hash: string }>(`SELECT password_hash FROM usuarios WHERE id = $1`, [asesora]);
    assert.notEqual(hash.rows[0]?.password_hash, 'h:una-contrasena-nueva', 'la contraseña no cambió');
  }

  it('sonda: SUPERVISOR genera el enlace de una asesora → el owner le da AUDITORÍA → el enlace queda invalidado y ya no vale', async () => {
    const { asesora, owner, token } = await escenario();
    await roles().asignar(contextoPlataforma(owner, 'owner'), asesora, { roles: ['AUDITORIA'] });
    assert.equal(await pendientes(asesora), 0, 'asignar invalida en la tabla');
    await noVale(token, asesora);
  });

  it('cambiar el rol de plataforma (asesora → admin) invalida sus enlaces pendientes', async () => {
    const { asesora, owner, token } = await escenario();
    const identidad = new CasosIdentidad(db() as never, hasher as never, {} as never, auditor(), {} as never);
    await identidad.actualizar(contextoPlataforma(owner, 'owner'), asesora, { rol: 'admin' });
    assert.equal(await pendientes(asesora), 0);
    await noVale(token, asesora);
  });

  it('segunda llave: si se vuelve administrativa por fuera de asignar (SQL directo), el enlace no vale al verificar ni al consumir', async () => {
    const { asesora, token } = await escenario();
    // Un solo rol por persona (091): se le cambia el suyo por ADMIN.
    await pg.query(`UPDATE usuario_roles SET rol_id = (SELECT id FROM roles WHERE codigo = 'ADMIN') WHERE usuario_id = $1`, [asesora]);
    assert.equal(await pendientes(asesora), 1, 'nadie lo invalidó en la tabla');
    await noVale(token, asesora);
    assert.equal(await pendientes(asesora), 0, 'al detectarlo se invalida');
  });

  it('control: un rol NO administrativo no invalida el enlace, que se consume normalmente', async () => {
    const { asesora, owner, token } = await escenario();
    await roles().asignar(contextoPlataforma(owner, 'owner'), asesora, { roles: ['RECEPCION'] });
    assert.equal(await pendientes(asesora), 1);
    assert.deepEqual(await restablecer().consumir({ token, contrasena: 'una-contrasena-nueva' }, randomUUID()), { restablecida: true });
  });

  it('control: el enlace que pidió el owner sigue valiendo aunque la persona sea administrativa', async () => {
    const cuentaId = await crearCuenta(pg);
    const owner = await crearDePlataforma('owner', 'Dirección');
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    const { token } = await restablecer().generar(contextoPlataforma(owner, 'owner'), supervisora);
    assert.deepEqual(await restablecer().consumir({ token, contrasena: 'una-contrasena-nueva' }, randomUUID()), { restablecida: true });
  });
});

describe('Punto 2 · restablecer no se salta un segundo factor ya activo', () => {
  it('tras restablecer, quien tenía MFA activa sigue recibiendo el desafío al entrar, no una sesión', async () => {
    const cuentaId = await crearCuenta(pg);
    const owner = await crearDePlataforma('owner', 'Dirección');
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    await pg.query(
      `INSERT INTO mfa_totp (usuario_id, secreto_cifrado, estado, confirmado_en) VALUES ($1, 'JBSWY3DPEHPK3PXP', 'activo', now())`,
      [supervisora],
    );
    const { token } = await restablecer().generar(contextoPlataforma(owner, 'owner'), supervisora);
    await restablecer().consumir({ token, contrasena: 'una-contrasena-nueva' }, randomUUID());

    const mfa = new CasosMfa(db() as never, cifradorTransparente as never, auditor());
    const identidad = new CasosIdentidad(db() as never, hasher as never, {} as never, auditor(), mfa);
    const resultado = await identidad.entrar({ email: `${supervisora}@prueba.co`, contrasena: 'una-contrasena-nueva' }, randomUUID());
    assert.equal((resultado as { mfaRequerido?: boolean }).mfaRequerido, true, 'la contraseña nueva solo abre el primer paso');
    assert.equal('accessToken' in resultado, false);
    const sigue = await pg.query<{ estado: string }>(`SELECT estado FROM mfa_totp WHERE usuario_id = $1`, [supervisora]);
    assert.equal(sigue.rows[0]?.estado, 'activo', 'el restablecimiento no borra el segundo factor');
  });
});

describe('Punto 5 · una persona del equipo solo ve y asigna roles de su equipo', () => {
  it('el ADMIN de negocio no ve ni asigna roles a dirección, administración ni otro negocio; sí a su equipo', async () => {
    const cuentaId = await crearCuenta(pg);
    const otra = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, cuentaId, 'Gerente', ['ADMIN']);
    const companera = await crearUsuario(pg, cuentaId, 'Compañera');
    // Cuenta nueva (sin el acceso anterior de la 079): así «sin roles nuevos» es literalmente ninguno.
    const ajena = await crearUsuario(pg, otra, 'De otro negocio', []);
    const owner = await crearDePlataforma('owner', 'Dirección');
    const admin = await crearDePlataforma('admin', 'Administración');
    const ctx = contextoDe(cuentaId, gerente);

    for (const destino of [owner, admin, ajena]) {
      await assert.rejects(roles().rolesVisibles(ctx, destino), ErrorNoEncontrado);
      await assert.rejects(roles().asignar(ctx, destino, { roles: ['ASESOR'] }), ErrorNoEncontrado);
      assert.deepEqual(await roles().rolesDe(destino), [], 'sin roles nuevos');
    }
    assert.deepEqual(await roles().asignar(ctx, companera, { roles: ['ASESOR'] }), { roles: ['ASESOR'] });
    assert.deepEqual((await roles().rolesVisibles(ctx, companera)).roles, ['ASESOR']);
  });

  it('el admin de plataforma no ve ni cambia los roles de negocio del owner ni de otra administración', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearDePlataforma('admin', 'Administración');
    const otroAdmin = await crearDePlataforma('admin', 'Otra administración');
    const owner = await crearDePlataforma('owner', 'Dirección');
    for (const ctx of [contextoPlataforma(admin, 'admin'), contextoPlataforma(admin, 'admin', cuentaId)]) {
      for (const destino of [owner, otroAdmin]) {
        await assert.rejects(roles().rolesVisibles(ctx, destino), ErrorNoEncontrado);
        await assert.rejects(roles().asignar(ctx, destino, { roles: ['ASESOR'] }), ErrorNoEncontrado);
        assert.deepEqual(await roles().rolesDe(destino), []);
      }
    }
  });

  it('owner y admin de plataforma siguen como estaban (control)', async () => {
    const cuentaId = await crearCuenta(pg);
    const persona = await crearUsuario(pg, cuentaId, 'Persona');
    const admin = await crearDePlataforma('admin', 'Administración');
    const owner = await crearDePlataforma('owner', 'Dirección');
    assert.deepEqual(await roles().asignar(contextoPlataforma(admin, 'admin', cuentaId), persona, { roles: ['ASESOR'] }), { roles: ['ASESOR'] });
    assert.deepEqual((await roles().rolesVisibles(contextoPlataforma(owner, 'owner'), admin)).roles, []);
  });
});
