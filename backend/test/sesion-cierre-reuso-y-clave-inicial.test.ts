import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import jwt from 'jsonwebtoken';
import type { SesionEmitida } from '../src/comun/contratos';
import * as controladores from '../src/modulos/http/controladores';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosPerfil } from '../src/modulos/identidad/casos-perfil';
import { CasosRestablecer } from '../src/modulos/identidad/casos-restablecer';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorContrasenaPorCambiar, ErrorNoAutenticado } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { Tokens } from '../src/nucleo/tokens';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Sesión (): cerrar la sesión deja sin efecto el token de acceso en el acto, y reusar un refresh ya rotado
 * revoca la sesión entera (178). Contraseña inicial (): la cuenta que entra con la contraseña que le puso otra
 * persona solo usa su perfil hasta cambiarla (403 `contrasena_por_cambiar`). Guardia, tokens y casos reales sobre
 * PostgreSQL (PGlite) con las migraciones. Datos inventados.
 */

const SECRETO = 'secreto-de-prueba-'.repeat(4);
const CLAVE_INICIAL = 'Clave-Inicial-Prueba-1';
const CLAVE_NUEVA = 'Clave-Propia-Prueba-22';
/** Hasher de prueba: rápido y determinista (el real, argon2, se prueba aparte). */
const hasher = { hash: async (t: string) => `h:${t}`, coincide: async (h: string, t: string) => h === `h:${t}` };

let pg: PGlite;
let cuentaId: string;
const tokens = new Tokens({ jwtSecreto: SECRETO } as never);
const { ControladorClientes, ControladorPerfil, ControladorSesion } = controladores;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  // La política del segundo factor del panel no es lo que se prueba aquí.
  await pg.query(`UPDATE politica_mfa SET encendida = false, exigida_desde = NULL WHERE id = 1`);
  cuentaId = await crearCuenta(pg);
});

after(async () => {
  await pg.close();
});

function identidad(): CasosIdentidad {
  const db = comoBaseDatos(pg);
  return new CasosIdentidad(db as never, hasher as never, tokens, new Auditor(db as never), { exigido: async () => false } as never);
}

const guardia = () => new GuardiaAcceso(new Reflector(), tokens, comoBaseDatos(pg) as never);

function peticionA(manejador: Function, clase: Function, token: string, metodo: 'GET' | 'POST' = 'GET') {
  const peticion = {
    method: metodo,
    header: (nombre: string) => (nombre === 'authorization' ? `Bearer ${token}` : nombre === 'x-cuenta-id' ? cuentaId : undefined),
  };
  return { getHandler: () => manejador, getClass: () => clase, switchToHttp: () => ({ getRequest: () => peticion }) } as never;
}
const yo = (token: string) => peticionA(ControladorSesion.prototype.yo, ControladorSesion, token);
const clientes = (token: string) => peticionA(ControladorClientes.prototype.listar, ControladorClientes, token);
const cambiarClave = (token: string) => peticionA(ControladorPerfil.prototype.contrasena, ControladorPerfil, token, 'POST');

/** Una persona del negocio con Clientes (RECEPCIÓN); `debeCambiar` como la deja «Crear usuario» (`casos-identidad.ts`). */
async function persona(debeCambiar = false): Promise<{ id: string; email: string }> {
  const id = randomUUID();
  const email = `persona-${id.slice(0, 8)}@ejemplo.co`;
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id, debe_cambiar_contrasena) VALUES ($1, 'Persona Inventada', $2, $3, 'user', $4, $5)`,
    [id, email, `h:${CLAVE_INICIAL}`, cuentaId, debeCambiar],
  );
  await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = 'RECEPCION'`, [id]);
  return { id, email };
}

async function entrar(email: string, contrasena = CLAVE_INICIAL): Promise<SesionEmitida> {
  return (await identidad().entrar({ email, contrasena }, randomUUID())) as SesionEmitida;
}

const rechazaSinSesion = (e: unknown) => e instanceof ErrorNoAutenticado;

describe('� cerrar la sesión invalida el token de acceso', () => {
  it('el token sirve con la sesión abierta y deja de servir al cerrarla, aunque no haya vencido', async () => {
    const { email } = await persona();
    const sesion = await entrar(email);
    assert.equal(await guardia().canActivate(yo(sesion.accessToken)), true);
    await identidad().cerrar({ refreshToken: sesion.refreshToken }, randomUUID());
    await assert.rejects(guardia().canActivate(yo(sesion.accessToken)), rechazaSinSesion);
    await assert.rejects(identidad().refrescar({ refreshToken: sesion.refreshToken }), rechazaSinSesion);
  });

  it('cerrar una sesión no cierra la de otro equipo de la misma persona', async () => {
    const { email } = await persona();
    const equipoA = await entrar(email);
    const equipoB = await entrar(email);
    await identidad().cerrar({ refreshToken: equipoA.refreshToken }, randomUUID());
    await assert.rejects(guardia().canActivate(yo(equipoA.accessToken)), rechazaSinSesion);
    assert.equal(await guardia().canActivate(yo(equipoB.accessToken)), true);
  });

  it('un token emitido antes de la 178 (sin sesión) sigue valiendo hasta que vence: nadie pierde la sesión al desplegar', async () => {
    const { id } = await persona();
    const viejo = jwt.sign({ sub: id, rol: 'user', cuentaId }, SECRETO, { expiresIn: '15m' });
    assert.equal(await guardia().canActivate(yo(viejo)), true);
  });
});

describe('� rotación del refresh con detección de reúso', () => {
  it('el refresco rota: el refresh usado no vuelve a servir y la sesión sigue (el token anterior también)', async () => {
    const { email } = await persona();
    const primera = await entrar(email);
    const segunda = await identidad().refrescar({ refreshToken: primera.refreshToken });
    assert.notEqual(segunda.refreshToken, primera.refreshToken);
    assert.equal(await guardia().canActivate(yo(segunda.accessToken)), true);
    assert.equal(await guardia().canActivate(yo(primera.accessToken)), true);
    const tercera = await identidad().refrescar({ refreshToken: segunda.refreshToken });
    assert.equal(await guardia().canActivate(yo(tercera.accessToken)), true);
  });

  it('el mismo refresh repetido dentro del margen (no llegó la respuesta) da otro par de la misma sesión', async () => {
    const { id, email } = await persona();
    const primera = await entrar(email);
    const segunda = await identidad().refrescar({ refreshToken: primera.refreshToken });
    // El servidor rotó pero la respuesta se perdió (reinicio de la API, el proxy cortó): el navegador reintenta con el
    // refresh viejo 45 segundos después.
    await pg.query(`UPDATE sesiones SET rotada_en = now() - interval '45 seconds' WHERE usuario_id = $1 AND rotada_en IS NOT NULL`, [id]);
    const reintento = await identidad().refrescar({ refreshToken: primera.refreshToken });
    assert.notEqual(reintento.refreshToken, segunda.refreshToken);
    const sid = (token: string) => (jwt.decode(token) as { sid?: string }).sid;
    assert.equal(sid(reintento.accessToken), sid(primera.accessToken));
    assert.equal(await guardia().canActivate(yo(reintento.accessToken)), true);
    assert.equal(await guardia().canActivate(yo(segunda.accessToken)), true);
    // La sesión sigue entera y sin marca de robo.
    const siguiente = await identidad().refrescar({ refreshToken: reintento.refreshToken });
    assert.equal(await guardia().canActivate(yo(siguiente.accessToken)), true);
    const auditoria = await pg.query(`SELECT 1 FROM auditoria WHERE accion = 'sesion_revocada_por_reuso' AND recurso_id = $1`, [id]);
    assert.equal(auditoria.rows.length, 0);
  });

  it('dos renovaciones a la vez con el mismo refresh (dos pestañas) reciben las dos un par válido', async () => {
    const { email } = await persona();
    const primera = await entrar(email);
    const [a, b] = await Promise.all([
      identidad().refrescar({ refreshToken: primera.refreshToken }),
      identidad().refrescar({ refreshToken: primera.refreshToken }),
    ]);
    assert.notEqual(a.refreshToken, b.refreshToken);
    assert.equal(await guardia().canActivate(yo(a.accessToken)), true);
    assert.equal(await guardia().canActivate(yo(b.accessToken)), true);
  });

  it('un refresh de una sesión cerrada no revive dentro del margen', async () => {
    const { email } = await persona();
    const primera = await entrar(email);
    const segunda = await identidad().refrescar({ refreshToken: primera.refreshToken });
    await identidad().cerrar({ refreshToken: segunda.refreshToken }, randomUUID());
    await assert.rejects(identidad().refrescar({ refreshToken: primera.refreshToken }), rechazaSinSesion);
  });

  it('un refresh ya rotado que vuelve a llegar pasado el margen revoca toda la sesión y queda en la auditoría', async () => {
    const { id, email } = await persona();
    const primera = await entrar(email);
    const segunda = await identidad().refrescar({ refreshToken: primera.refreshToken });
    // El robo: alguien guardó el primer refresh y lo usa cinco minutos después (pasado el margen de reintento).
    await pg.query(`UPDATE sesiones SET rotada_en = now() - interval '5 minutes' WHERE usuario_id = $1 AND rotada_en IS NOT NULL`, [id]);
    await assert.rejects(identidad().refrescar({ refreshToken: primera.refreshToken }), rechazaSinSesion);
    // Cae todo lo que salió de ese inicio de sesión: el refresh nuevo y los tokens de acceso.
    await assert.rejects(identidad().refrescar({ refreshToken: segunda.refreshToken }), rechazaSinSesion);
    await assert.rejects(guardia().canActivate(yo(segunda.accessToken)), rechazaSinSesion);
    await assert.rejects(guardia().canActivate(yo(primera.accessToken)), rechazaSinSesion);
    const auditoria = await pg.query(`SELECT 1 FROM auditoria WHERE accion = 'sesion_revocada_por_reuso' AND recurso_id = $1`, [id]);
    assert.equal(auditoria.rows.length, 1);
  });

  it('cambiar la contraseña cierra todas las sesiones: sus tokens dejan de servir en el acto', async () => {
    const { id, email } = await persona();
    const sesion = await entrar(email);
    const perfil = new CasosPerfil(baseConTransaccion(pg) as never, hasher as never, cifradorTransparente as never, new Auditor(comoBaseDatos(pg) as never));
    await perfil.cambiarContrasena(contextoDe(cuentaId, id), { contrasenaActual: CLAVE_INICIAL, contrasenaNueva: CLAVE_NUEVA });
    await assert.rejects(guardia().canActivate(yo(sesion.accessToken)), rechazaSinSesion);
  });
});

describe('� la 178 sobre sesiones que ya existen', () => {

});

describe('� la contraseña que puso otra persona sirve solo para cambiarla', () => {
  it('con la marca, la sesión lo dice, el perfil y cambiar la contraseña pasan y lo demás es 403 contrasena_por_cambiar', async () => {
    const { email } = await persona(true);
    const sesion = await entrar(email);
    assert.equal(sesion.usuario.debeCambiarContrasena, true);
    assert.equal(await guardia().canActivate(yo(sesion.accessToken)), true);
    assert.equal(await guardia().canActivate(cambiarClave(sesion.accessToken)), true);
    let rechazo: unknown;
    await guardia().canActivate(clientes(sesion.accessToken)).catch((e: unknown) => (rechazo = e));
    assert.ok(rechazo instanceof ErrorContrasenaPorCambiar);
    // El cuerpo que recibe el panel: 403 con su código, para llevar a la persona a cambiarla.
    let enviado: { estado?: number; cuerpo?: { codigo?: string } } = {};
    const respuesta = { status: (estado: number) => ({ json: (cuerpo: { codigo?: string }) => (enviado = { estado, cuerpo }) }) };
    new FiltroErrores().catch(rechazo, { switchToHttp: () => ({ getResponse: () => respuesta, getRequest: () => ({}) }) } as never);
    assert.equal(enviado.estado, 403);
    assert.equal(enviado.cuerpo?.codigo, 'contrasena_por_cambiar');
  });

  it('al cambiarla, la marca se quita y con la contraseña nueva se usa todo lo de su rol', async () => {
    const { id, email } = await persona(true);
    const perfil = new CasosPerfil(baseConTransaccion(pg) as never, hasher as never, cifradorTransparente as never, new Auditor(comoBaseDatos(pg) as never));
    await perfil.cambiarContrasena(contextoDe(cuentaId, id), { contrasenaActual: CLAVE_INICIAL, contrasenaNueva: CLAVE_NUEVA });
    await assert.rejects(entrar(email, CLAVE_INICIAL), rechazaSinSesion);
    const sesion = await entrar(email, CLAVE_NUEVA);
    assert.equal(sesion.usuario.debeCambiarContrasena, false);
    assert.equal(await guardia().canActivate(clientes(sesion.accessToken)), true);
  });

  it('sin la marca (quien ya la cambió) nada cambia', async () => {
    const { email } = await persona(false);
    const sesion = await entrar(email);
    assert.equal(sesion.usuario.debeCambiarContrasena, false);
    assert.equal(await guardia().canActivate(clientes(sesion.accessToken)), true);
  });

  it('la contraseña que la persona fija con el enlace de restablecer es suya: quita la marca', async () => {
    const { id } = await persona(true);
    const restablecer = new CasosRestablecer(baseConTransaccion(pg) as never, hasher as never, new Auditor(comoBaseDatos(pg) as never));
    const token = 'enlace-de-prueba-'.repeat(3);
    await pg.query(
      `INSERT INTO restablecimientos (id, usuario_id, token_hash, solicitado_por, expira_en) VALUES ($1, $2, $3, NULL, now() + interval '1 hour')`,
      [randomUUID(), id, (await import('node:crypto')).createHash('sha256').update(token).digest('hex')],
    );
    await restablecer.consumir({ token, contrasena: CLAVE_NUEVA }, randomUUID());
    const fila = await pg.query<{ debe_cambiar_contrasena: boolean }>(`SELECT debe_cambiar_contrasena FROM usuarios WHERE id = $1`, [id]);
    assert.equal(fila.rows[0]?.debe_cambiar_contrasena, false);
  });
});
