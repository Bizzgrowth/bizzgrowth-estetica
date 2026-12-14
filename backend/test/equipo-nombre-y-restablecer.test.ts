import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { ControladorRestablecer, ControladorUsuarios } from '../src/modulos/http/controladores';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido } from '../src/nucleo/errores-http';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * en Equipo, «Cambiar el nombre» (`PATCH /usuarios/:id`)
 * y «Restablecer contraseña» (`POST /restablecer/usuarios/:id`). Las dos rutas
 * ya existían; el panel les puso botón. Aquí, el 403 por rol de las dos (las
 * mismas reglas que decide el botón en `usuarios.component.ts`) y que el
 * cambio de nombre queda en auditoría sin el nombre. Datos inventados.
 */

let pg: PGlite;
const db = () => baseConTransaccion(pg);
const identidad = () => new CasosIdentidad(db() as never, {} as never, {} as never, new Auditor(db() as never), {} as never);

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

/** ¿La guardia deja pasar a esta persona por esta ruta? `false` = 403. */
async function pasa(
  usuarioId: string,
  rol: 'owner' | 'admin' | 'user',
  metodo: 'POST' | 'PATCH',
  controlador: typeof ControladorUsuarios | typeof ControladorRestablecer,
  manejador: (...args: never[]) => unknown,
): Promise<boolean> {
  const tokens = { leerAcceso: () => ({ sub: usuarioId, rol }) };
  const guardia = new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
  const peticion = { method: metodo, header: (n: string) => (n === 'authorization' ? 'Bearer t' : undefined) };
  const ruta = {
    getHandler: () => manejador,
    getClass: () => controlador,
    switchToHttp: () => ({ getRequest: () => peticion }),
  } as never;
  try {
    return await guardia.canActivate(ruta);
  } catch (error) {
    if (error instanceof ErrorProhibido) return false;
    throw error;
  }
}

const RUTAS = [
  { nombre: 'PATCH /usuarios/:id (cambiar el nombre)', metodo: 'PATCH', controlador: ControladorUsuarios, manejador: ControladorUsuarios.prototype.actualizar },
  { nombre: 'POST /restablecer/usuarios/:id', metodo: 'POST', controlador: ControladorRestablecer, manejador: ControladorRestablecer.prototype.generar },
] as const;

describe('403 por rol en cambiar el nombre y restablecer la contraseña', () => {
  it('sin Usuarios (asesora, recepción, profesional, auxiliar, supervisión, sin rol) y AUDITORÍA (solo consulta): 403', async () => {
    const cuentaId = await crearCuenta(pg);
    const sinPermiso = ['ASESOR', 'RECEPCION', 'PROFESIONAL', 'AUXILIAR', 'SUPERVISOR', 'AUDITORIA'];
    const personas = await Promise.all(sinPermiso.map(rol => crearUsuario(pg, cuentaId, `Prueba ${rol}`, [rol])));
    personas.push(await crearUsuario(pg, cuentaId, 'Prueba sin rol'));
    for (const ruta of RUTAS) {
      for (const [i, persona] of personas.entries()) {
        assert.equal(
          await pasa(persona, 'user', ruta.metodo, ruta.controlador, ruta.manejador),
          false,
          `${sinPermiso[i] ?? 'sin rol'} no pasa ${ruta.nombre}`,
        );
      }
    }
  });

  it('control: Gestión del negocio (ADMIN de negocio), Administración y Dirección sí pasan la guardia', async () => {
    const cuentaId = await crearCuenta(pg);
    const gestion = await crearUsuario(pg, cuentaId, 'Gestión Prueba', ['ADMIN']);
    const admin = await crearDePlataforma('admin', 'Administración Prueba');
    const owner = await crearDePlataforma('owner', 'Dirección Prueba');
    for (const ruta of RUTAS) {
      assert.equal(await pasa(gestion, 'user', ruta.metodo, ruta.controlador, ruta.manejador), true, `ADMIN pasa ${ruta.nombre}`);
      assert.equal(await pasa(admin, 'admin', ruta.metodo, ruta.controlador, ruta.manejador), true, `admin pasa ${ruta.nombre}`);
      assert.equal(await pasa(owner, 'owner', ruta.metodo, ruta.controlador, ruta.manejador), true, `owner pasa ${ruta.nombre}`);
    }
  });
});

describe('cambiar el nombre de alguien del equipo', () => {
  function contextoPlataforma(usuarioId: string, rol: 'owner' | 'admin'): Contexto {
    const base = contextoDe(randomUUID(), usuarioId, rol);
    return { ...base, cuentaId: null, actor: { ...base.actor, cuentaId: null } };
  }

  it('Gestión del negocio corrige el nombre de una compañera; la auditoría dice que cambió, sin el nombre', async () => {
    const cuentaId = await crearCuenta(pg);
    const gestion = await crearUsuario(pg, cuentaId, 'Gestión Prueba', ['ADMIN']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora Mal Escrita', ['ASESOR']);
    const vista = await identidad().actualizar(contextoDe(cuentaId, gestion), asesora, { nombreCompleto: '  Asesora Bien Escrita ' });
    assert.equal(vista.nombreCompleto, 'Asesora Bien Escrita');
    assert.equal(vista.rol, 'user');
    assert.equal(vista.estado, 'activo');
    const registro = await pg.query<{ despues: Record<string, unknown> }>(
      `SELECT despues FROM auditoria WHERE recurso_id = $1 AND accion = 'usuario_actualizado' ORDER BY ocurrido_en DESC LIMIT 1`,
      [asesora],
    );
    assert.equal(registro.rows[0]?.despues.nombreCambiado, true);
    assert.ok(!JSON.stringify(registro.rows[0]?.despues).includes('Escrita'), 'el nombre no entra en auditoría');
  });

  it('el nombre va de 3 a 200 caracteres', async () => {
    const cuentaId = await crearCuenta(pg);
    const gestion = await crearUsuario(pg, cuentaId, 'Gestión Prueba', ['ADMIN']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora Prueba', ['ASESOR']);
    await assert.rejects(identidad().actualizar(contextoDe(cuentaId, gestion), asesora, { nombreCompleto: 'ab' }));
  });

  it('Gestión del negocio no toca a alguien de otro negocio ni a Administración; Administración no toca a Dirección', async () => {
    const cuentaId = await crearCuenta(pg);
    const otra = await crearCuenta(pg);
    const gestion = await crearUsuario(pg, cuentaId, 'Gestión Prueba', ['ADMIN']);
    const ajena = await crearUsuario(pg, otra, 'Ajena Prueba', ['ASESOR']);
    const admin = await crearDePlataforma('admin', 'Administración Prueba');
    const owner = await crearDePlataforma('owner', 'Dirección Prueba');
    const ctx = contextoDe(cuentaId, gestion);
    await assert.rejects(identidad().actualizar(ctx, ajena, { nombreCompleto: 'Otro Nombre' }), ErrorNoEncontrado);
    await assert.rejects(identidad().actualizar(ctx, admin, { nombreCompleto: 'Otro Nombre' }), ErrorNoEncontrado);
    await assert.rejects(identidad().actualizar(contextoPlataforma(admin, 'admin'), owner, { nombreCompleto: 'Otro Nombre' }), ErrorProhibido);
    const sinCambios = await pg.query<{ nombre_completo: string }>(`SELECT nombre_completo FROM usuarios WHERE id = ANY($1)`, [[ajena, admin, owner]]);
    assert.deepEqual(sinCambios.rows.map(f => f.nombre_completo).sort(), ['Administración Prueba', 'Ajena Prueba', 'Dirección Prueba']);
  });
});
