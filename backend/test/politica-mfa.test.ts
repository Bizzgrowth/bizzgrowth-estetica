import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  ROLES_DE_CUENTA,
  ROLES_NEGOCIO,
  ROLES_POLITICA_MFA_POR_DEFECTO,
  diaEnBogota,
  diasHasta,
  politicaMfaVigente,
  validarPoliticaMfa,
  type NombreRol,
  type PoliticaMfa,
} from '../../contratos/src/index';
import * as controladores from '../src/modulos/http/controladores';
import { CasosMfa } from '../src/modulos/identidad/casos-mfa';
import { CasosPoliticaMfa } from '../src/modulos/identidad/casos-politica-mfa';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorMfaRequerida, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import {
  GuardiaAcceso,
  VARIABLE_MFA_OBLIGATORIA,
  VARIABLE_MFA_OBLIGATORIA_DESDE,
  mfaExigidaAhora,
  mfaExigidaDesde,
  reglaMfaObligatoria,
  situacionMfa,
} from '../src/nucleo/guardia';
import { codigoPara, pasoActual } from '../src/nucleo/totp';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * el código de seguridad (verificación en dos pasos) obligatorio por rol, desde el panel,
 * con fecha y aviso previo. PostgreSQL real (PGlite) con las migraciones del migrador (incluida la 137), la guardia
 * real y los controladores reales. Lo que se fija:
 * - la 137 nace apagada con los cinco roles de la propuesta: desplegar no bloquea a nadie;
 * - antes del día, aviso (`exigidaDesde`) y nadie bloqueado; desde el día, 403 `mfa_requerida` fuera de «Mi cuenta»
 *   para los roles marcados, no para los demás; con el código activo, todo abierto;
 * - no se desactiva el propio código si el rol lo exige (también en el periodo de aviso);
 * - encenderla pide un día a partir de mañana; quien la edita es solo quien nombra administradores (403 por rol);
 * - el piso del servidor (`CRM_MFA_OBLIGATORIA*`) sigue igual y el panel no lo afloja.
 * Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
const valorOriginal = process.env[VARIABLE_MFA_OBLIGATORIA];
const desdeOriginal = process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];

const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const mfa = () => new CasosMfa(db() as never, cifradorTransparente as never, auditor());
const politica = () => new CasosPoliticaMfa(db() as never, auditor());

const AYER = diaEnBogota(new Date(Date.now() - 86_400_000));
const HOY = diaEnBogota();
const MANANA = diaEnBogota(new Date(Date.now() + 86_400_000));
const LEJOS = '2999-01-01';

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
});

after(async () => {
  await pg.close();
});

afterEach(async () => {
  if (valorOriginal === undefined) delete process.env[VARIABLE_MFA_OBLIGATORIA];
  else process.env[VARIABLE_MFA_OBLIGATORIA] = valorOriginal;
  if (desdeOriginal === undefined) delete process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];
  else process.env[VARIABLE_MFA_OBLIGATORIA_DESDE] = desdeOriginal;
  // La política es una sola fila para toda la plataforma: cada prueba la deja como la crea la 137.
  await pg.query(
    `UPDATE politica_mfa SET encendida = false, exigida_desde = NULL,
       roles = ARRAY['owner', 'admin', 'ADMIN', 'SUPERVISOR', 'AUDITORIA']::text[], actualizado_por = NULL, actualizado_en = NULL
     WHERE id = 1`,
  );
});

/** Pone la política directamente en la base (para fijar un día ya pasado, que el panel no deja elegir). */
async function fijarPolitica(encendida: boolean, desde: string | null, roles: readonly string[] = ROLES_POLITICA_MFA_POR_DEFECTO): Promise<void> {
  await pg.query(`UPDATE politica_mfa SET encendida = $1, exigida_desde = $2::date, roles = $3::text[] WHERE id = 1`, [encendida, desde, [...roles]]);
}

/** La guardia real, sin el piso del servidor (las variables se leen al construirla, como al arrancar). */
function guardia(usuarioId: string, rol: NombreRol): GuardiaAcceso {
  const tokens = { leerAcceso: () => ({ sub: usuarioId, rol }) };
  return new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
}

function peticionA(manejador: Function, clase: Function, metodo: 'GET' | 'POST' | 'PATCH' | 'PUT' = 'GET') {
  const peticion = {
    method: metodo,
    header: (nombre: string) => (nombre === 'authorization' ? 'Bearer t' : nombre === 'x-cuenta-id' ? cuentaId : undefined),
  };
  return { getHandler: () => manejador, getClass: () => clase, switchToHttp: () => ({ getRequest: () => peticion }) } as never;
}

const { ControladorMfa, ControladorClientes, ControladorPerfil, ControladorSesion, ControladorLeads } = controladores;
const LISTAR_CLIENTES = () => peticionA(ControladorClientes.prototype.listar, ControladorClientes);
const LISTAR_LEADS = () => peticionA(ControladorLeads.prototype.listar, ControladorLeads);
const MI_CUENTA = () => [
  peticionA(ControladorSesion.prototype.yo, ControladorSesion),
  peticionA(ControladorPerfil.prototype.obtener, ControladorPerfil),
  peticionA(ControladorMfa.prototype.estado, ControladorMfa),
  peticionA(ControladorMfa.prototype.iniciar, ControladorMfa, 'POST'),
  peticionA(ControladorMfa.prototype.confirmar, ControladorMfa, 'POST'),
];

async function dePlataforma(rol: 'owner' | 'admin', nombre: string): Promise<string> {
  const id = randomUUID();
  await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', $4, NULL)`, [
    id,
    `${nombre} [EJEMPLO]`,
    `${id}@prueba.co`,
    rol,
  ]);
  return id;
}

async function ponerMfa(usuarioId: string, estado: 'pendiente' | 'activo', secreto = 'secreto'): Promise<void> {
  await pg.query(
    `INSERT INTO mfa_totp (usuario_id, secreto_cifrado, estado) VALUES ($1, $2, $3)
     ON CONFLICT (usuario_id) DO UPDATE SET estado = EXCLUDED.estado, secreto_cifrado = EXCLUDED.secreto_cifrado`,
    [usuarioId, secreto, estado],
  );
}

const APAGADA: PoliticaMfa = { encendida: false, exigidaDesde: null, roles: [...ROLES_POLITICA_MFA_POR_DEFECTO] };

describe('Instalación nueva: la política nace apagada (137, 160 y 186)', () => {
  it('una sola fila, apagada, sin día ni «modificado por», con los cinco roles sugeridos marcados', async () => {
    const filas = await pg.query<{ encendida: boolean; exigida_desde: string | null; roles: string[]; actualizado_por: string | null; actualizado_en: Date | null }>(
      `SELECT encendida, to_char(exigida_desde, 'YYYY-MM-DD') AS exigida_desde, roles, actualizado_por, actualizado_en FROM politica_mfa`,
    );
    assert.equal(filas.rows.length, 1);
    assert.equal(filas.rows[0]!.encendida, false, 'una instalación nueva no obliga a nadie');
    assert.equal(filas.rows[0]!.exigida_desde, null);
    assert.equal(filas.rows[0]!.actualizado_por, null);
    assert.equal(filas.rows[0]!.actualizado_en, null);
    assert.deepEqual(filas.rows[0]!.roles, [...ROLES_POLITICA_MFA_POR_DEFECTO]);
    await assert.rejects(pg.query(`INSERT INTO politica_mfa (id) VALUES (2)`), 'no admite una segunda fila');
    await assert.rejects(pg.query(`UPDATE politica_mfa SET encendida = true, exigida_desde = NULL WHERE id = 1`), 'encendida sin día no se guarda');
  });

  it('sin variables del servidor y con la política de fábrica, Dirección, Administración y los cinco roles sin código pasan, sin aviso', async () => {
    delete process.env[VARIABLE_MFA_OBLIGATORIA];
    delete process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];
    const owner = await dePlataforma('owner', 'Dirección');
    const admin = await dePlataforma('admin', 'Administración');
    assert.equal(await guardia(owner, 'owner').canActivate(LISTAR_CLIENTES()), true);
    assert.equal(await guardia(admin, 'admin').canActivate(LISTAR_CLIENTES()), true);
    const deDireccion = await mfa().estado(contextoDe(cuentaId, owner));
    assert.equal(deDireccion.obligatorio, false, 'apagada: nada se impone por código, tampoco a Dirección');
    assert.equal(deDireccion.exigidaDesde, null);
    for (const codigo of ['ADMIN', 'SUPERVISOR', 'AUDITORIA']) {
      const persona = await crearUsuario(pg, cuentaId, codigo, [codigo]);
      assert.equal(await guardia(persona, 'user').canActivate(LISTAR_CLIENTES()), true, codigo);
      const estado = await mfa().estado(contextoDe(cuentaId, persona));
      assert.equal(estado.accesoRestringido, false, codigo);
      assert.equal(estado.obligatorio, false, codigo);
      assert.equal(estado.exigidaDesde, null, `${codigo}: sin aviso`);
      assert.equal(estado.diasParaExigir, null, codigo);
    }
  });
});

describe('186 · no cambia una instalación que ya existe; una nueva nace apagada', () => {
  const sql160 = () => readFile(join(__dirname, '..', 'sql', '160_politica_mfa_1_dic.sql'), 'utf8');
  const sql186 = () => readFile(join(__dirname, '..', 'sql', '186_politica_mfa_apagada_al_instalar.sql'), 'utf8');
  const fila = async () =>
    (
      await pg.query<{ encendida: boolean; d: string | null; por: string | null; en: Date | null }>(
        `SELECT encendida, to_char(exigida_desde, 'YYYY-MM-DD') AS d, actualizado_por AS por, actualizado_en AS en FROM politica_mfa WHERE id = 1`,
      )
    ).rows[0]!;






});

describe('la 160 no pisa lo que Dirección decidió en el panel', () => {
  const sql160 = () => readFile(join(__dirname, '..', 'sql', '160_politica_mfa_1_dic.sql'), 'utf8');



  it('GET /mfa cuenta los días que faltan (diasParaExigir) con el día del negocio; diasHasta es pura', async () => {
    await fijarPolitica(true, LEJOS);
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);
    const estado = await mfa().estado(contextoDe(cuentaId, supervisora));
    assert.equal(estado.exigidaDesde, LEJOS);
    assert.equal(estado.diasParaExigir, diasHasta(LEJOS, HOY));
    assert.ok((estado.diasParaExigir ?? 0) > 300);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    assert.equal((await mfa().estado(contextoDe(cuentaId, asesora))).diasParaExigir, null, 'sin día para su rol, sin cuenta atrás');
    assert.equal(diasHasta('2026-12-01', '2026-11-24'), 7);
    assert.equal(diasHasta('2026-12-01', '2026-12-01'), 0);
    assert.equal(diasHasta('2026-12-01', '2026-12-05'), 0, 'ya pasó: 0, nunca negativo');
    assert.equal(diasHasta('2027-01-01', '2026-12-31'), 1);
    assert.equal(diasHasta('2026-02-30', '2026-01-01'), null);
  });

  it('las rutas públicas y la API interna del agente no pasan por el código de seguridad', async () => {
    await fijarPolitica(true, AYER);
    const owner = await dePlataforma('owner', 'Dirección');
    // Con la política vigente y sin código, Dirección queda restringida…
    await assert.rejects(guardia(owner, 'owner').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);
    // …pero una ruta pública (la salud que mira el monitor externo) no pide sesión ni código.
    const { ControladorSalud } = controladores;
    assert.equal(await guardia(owner, 'owner').canActivate(peticionA(ControladorSalud.prototype.publica, ControladorSalud)), true);
    // La API interna (agente → CRM) usa su propia guardia con el token de servicio: no hay persona ni código.
    const servicio = new GuardiaServicio({ agenteTokenServicio: 'token-de-servicio-de-prueba' } as never);
    const conToken = { switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: 'Bearer token-de-servicio-de-prueba' } }) }) } as never;
    assert.equal(servicio.canActivate(conToken), true);
  });
});

describe('validarPoliticaMfa (contratos, la misma regla en el panel y en la API)', () => {
  it('encenderla pide un día a partir de mañana y al menos un rol', () => {
    const conDia = (dia: string) => validarPoliticaMfa({ encendida: true, exigidaDesde: dia, roles: ['owner'] }, APAGADA, HOY);
    assert.equal(conDia(MANANA).ok, true);
    for (const malo of [HOY, AYER]) {
      const r = conDia(malo);
      assert.equal(r.ok, false, malo);
      if (!r.ok) assert.match(r.errores[0]!.mensaje, /a partir de mañana/u);
    }
    const sinDia = validarPoliticaMfa({ encendida: true, exigidaDesde: null, roles: ['owner'] }, APAGADA, HOY);
    assert.equal(sinDia.ok, false);
    const sinRoles = validarPoliticaMfa({ encendida: true, exigidaDesde: MANANA, roles: [] }, APAGADA, HOY);
    assert.equal(sinRoles.ok, false);
    assert.equal(validarPoliticaMfa({ encendida: true, exigidaDesde: '2026-02-30', roles: ['owner'] }, APAGADA, HOY).ok, false);
  });

  it('roles desconocidos se rechazan; repetidos se quitan y quedan en el orden de ROLES_DE_CUENTA', () => {
    assert.equal(validarPoliticaMfa({ encendida: false, exigidaDesde: null, roles: ['SISTEMA'] }, APAGADA, HOY).ok, false);
    assert.equal(validarPoliticaMfa({ encendida: false, exigidaDesde: null, roles: ['user'] }, APAGADA, HOY).ok, false);
    const r = validarPoliticaMfa({ encendida: false, exigidaDesde: null, roles: ['AUDITORIA', 'owner', 'AUDITORIA'] }, APAGADA, HOY);
    assert.deepEqual(r.ok && r.valor.roles, ['owner', 'AUDITORIA']);
  });

  it('con la política ya vigente se puede guardar otra cosa sin cambiar el día (sumar un rol), pero no mover el día al pasado', () => {
    const vigente: PoliticaMfa = { encendida: true, exigidaDesde: AYER, roles: ['owner'] };
    assert.equal(validarPoliticaMfa({ encendida: true, exigidaDesde: AYER, roles: ['owner', 'ASESOR'] }, vigente, HOY).ok, true);
    assert.equal(validarPoliticaMfa({ encendida: true, exigidaDesde: HOY, roles: ['owner'] }, vigente, HOY).ok, false);
    assert.equal(validarPoliticaMfa({ encendida: false, exigidaDesde: AYER, roles: ['owner'] }, vigente, HOY).ok, true, 'apagarla siempre se puede');
  });

  it('vigente desde las 00:00 del negocio de su día (05:00 UTC)', () => {
    const p = { encendida: true, exigidaDesde: '2026-12-01' };
    assert.equal(politicaMfaVigente(p, new Date('2026-12-01T04:59:59Z')), false);
    assert.equal(politicaMfaVigente(p, new Date('2026-12-01T05:00:00Z')), true);
    assert.equal(politicaMfaVigente({ ...p, encendida: false }, new Date('2027-01-01T00:00:00Z')), false);
  });
});

describe('antes del día: aviso, nadie bloqueado y no se desactiva', () => {
  it('Supervisión sin código: pasa, «obligatorio» y exigidaDesde con el día; Asesor (no marcado), sin aviso', async () => {
    await fijarPolitica(true, LEJOS);
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    assert.equal(await guardia(supervisora, 'user').canActivate(LISTAR_CLIENTES()), true);
    const estado = await mfa().estado(contextoDe(cuentaId, supervisora));
    assert.equal(estado.obligatorio, true);
    assert.equal(estado.accesoRestringido, false);
    assert.equal(estado.exigidaDesde, LEJOS);
    const deAsesora = await mfa().estado(contextoDe(cuentaId, asesora));
    assert.equal(deAsesora.exigidaDesde, null);
    assert.equal(deAsesora.obligatorio, false);
  });

  it('un rol marcado no puede desactivar su código, ni en el periodo de aviso; uno sin marcar, sí', async () => {
    const secreto = 'JBSWY3DPEHPK3PXP';
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    await ponerMfa(asesora, 'activo', secreto);
    await fijarPolitica(true, LEJOS, ['ASESOR']);
    await assert.rejects(mfa().desactivar(contextoDe(cuentaId, asesora), { codigo: codigoPara(secreto, pasoActual()) }), ErrorReglaNegocio);
    await fijarPolitica(true, LEJOS, ['owner']);
    assert.deepEqual(await mfa().desactivar(contextoDe(cuentaId, asesora), { codigo: codigoPara(secreto, pasoActual()) }), { desactivado: true });
  });
});

describe('desde el día: solo «Mi cuenta» hasta activarlo', () => {
  it('los roles marcados sin código reciben 403 mfa_requerida; los no marcados pasan; «Mi cuenta» sigue abierta', async () => {
    delete process.env[VARIABLE_MFA_OBLIGATORIA];
    delete process.env[VARIABLE_MFA_OBLIGATORIA_DESDE];
    await fijarPolitica(true, AYER, ['owner', 'ASESOR']);
    const owner = await dePlataforma('owner', 'Dirección');
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);
    await assert.rejects(guardia(owner, 'owner').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);
    await assert.rejects(guardia(asesora, 'user').canActivate(LISTAR_LEADS()), ErrorMfaRequerida);
    assert.equal(await guardia(supervisora, 'user').canActivate(LISTAR_CLIENTES()), true, 'Supervisión no está marcada');
    for (const ruta of MI_CUENTA()) {
      assert.equal(await guardia(owner, 'owner').canActivate(ruta), true);
      assert.equal(await guardia(asesora, 'user').canActivate(ruta), true);
    }
    const estado = await mfa().estado(contextoDe(cuentaId, asesora));
    assert.equal(estado.accesoRestringido, true);
    assert.equal(estado.exigidaDesde, null);
  });

  it('con el código activo pasa; con el QR sin confirmar, no', async () => {
    await fijarPolitica(true, AYER, ['AUDITORIA']);
    const auditora = await crearUsuario(pg, cuentaId, 'Auditoría', ['AUDITORIA']);
    const ruta = peticionA(controladores.ControladorAuditoria.prototype.listar, controladores.ControladorAuditoria);
    await ponerMfa(auditora, 'pendiente');
    await assert.rejects(guardia(auditora, 'user').canActivate(ruta), ErrorMfaRequerida);
    await ponerMfa(auditora, 'activo');
    assert.equal(await guardia(auditora, 'user').canActivate(ruta), true);
  });

  it('apagarla devuelve todo como antes, aunque el día haya pasado', async () => {
    await fijarPolitica(false, AYER, ['ASESOR']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    assert.equal(await guardia(asesora, 'user').canActivate(LISTAR_LEADS()), true);
  });

  it('el corte del agente sin código deja de valer para quien ya le rige la política', async () => {
    const gestora = await crearUsuario(pg, cuentaId, 'Gestión', ['ADMIN']);
    const ctx = contextoDe(cuentaId, gestora);
    assert.equal((await mfa().estado(ctx)).corteSinCodigo, true, 'apagada: como hoy');
    await fijarPolitica(true, LEJOS, ['ADMIN']);
    assert.equal((await mfa().estado(ctx)).corteSinCodigo, true, 'antes del día: como hoy');
    await fijarPolitica(true, AYER, ['ADMIN']);
    assert.equal((await mfa().estado(ctx)).corteSinCodigo, false);
    await assert.rejects(mfa().segundoFactorParaCorte(ctx, undefined), ErrorReglaNegocio);
  });
});

describe('el piso del servidor sigue y el panel no lo afloja', () => {
  it('CRM_MFA_OBLIGATORIA=encendido bloquea a Supervisión aunque la política esté apagada o no la marque', async () => {
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);
    process.env[VARIABLE_MFA_OBLIGATORIA] = 'encendido';
    await assert.rejects(guardia(supervisora, 'user').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);
    await fijarPolitica(true, LEJOS, ['owner']);
    await assert.rejects(guardia(supervisora, 'user').canActivate(LISTAR_CLIENTES()), ErrorMfaRequerida);
  });

  it('el aviso dice el día más cercano entre la política y CRM_MFA_OBLIGATORIA_DESDE', async () => {
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);
    await fijarPolitica(true, '2999-06-01', ['SUPERVISOR']);
    const situacion = await situacionMfa(comoBaseDatos(pg) as never, supervisora, 'user');
    assert.equal(mfaExigidaDesde(situacion, reglaMfaObligatoria({ CRM_MFA_OBLIGATORIA_DESDE: '2999-01-01' })), '2999-01-01');
    assert.equal(mfaExigidaDesde(situacion, reglaMfaObligatoria({})), '2999-06-01');
    assert.equal(mfaExigidaAhora(situacion, reglaMfaObligatoria({})), false);
  });
});

describe('guardar la política (CasosPoliticaMfa)', () => {
  it('guarda, deja auditoría y resume cada rol con quién falta', async () => {
    const owner = await dePlataforma('owner', 'Dirección Política');
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisión Política [EJEMPLO]', ['SUPERVISOR']);
    await ponerMfa(owner, 'activo');
    const resumen = await politica().guardar(contextoDe(cuentaId, owner, 'owner'), {
      encendida: true,
      exigidaDesde: MANANA,
      roles: ['SUPERVISOR', 'owner'],
    });
    assert.equal(resumen.encendida, true);
    assert.equal(resumen.exigidaDesde, MANANA);
    assert.deepEqual(resumen.roles, ['owner', 'SUPERVISOR']);
    assert.equal(resumen.vigente, false);
    assert.equal(resumen.hoy, HOY);
    assert.deepEqual(resumen.personas.map(p => p.rol), ROLES_DE_CUENTA.map(r => r.codigo));
    const dePersonas = resumen.personas.find(p => p.rol === 'owner')!;
    assert.ok(dePersonas.conCodigo >= 1 && dePersonas.total >= dePersonas.conCodigo);
    assert.ok(resumen.pendientes.some(p => p.nombre === 'Supervisión Política [EJEMPLO]' && p.rol === 'Supervisión'));
    assert.ok(!resumen.pendientes.some(p => p.nombre === 'Dirección Política [EJEMPLO]'), 'con el código activo no está pendiente');
    const [registro] = await auditoriaDe(pg, 'politica_mfa_cambiada');
    assert.equal(registro?.actor_id, owner);
    assert.equal(registro?.antes.encendida, false);
    assert.equal(registro?.despues.exigidaDesde, MANANA);
    void supervisora;
  });

  it('un día de hoy o pasado no se guarda (ErrorValidacion) y la política queda como estaba', async () => {
    const owner = await dePlataforma('owner', 'Dirección');
    await assert.rejects(politica().guardar(contextoDe(cuentaId, owner, 'owner'), { encendida: true, exigidaDesde: HOY, roles: ['owner'] }), ErrorValidacion);
    assert.equal((await politica().obtener(contextoDe(cuentaId, owner, 'owner'))).encendida, false);
  });

  it('las rutas piden usuario:otorgar-admin y no están entre las abiertas sin código', () => {
    const permiso = (metodo: string) => Reflect.getMetadata(PERMISO, (ControladorMfa.prototype as unknown as Record<string, object>)[metodo]!);
    assert.equal(permiso('verPolitica'), 'usuario:otorgar-admin');
    assert.equal(permiso('guardarPolitica'), 'usuario:otorgar-admin');
  });

  it('Dirección sin código, con la política ya vigente para su rol, no la edita hasta activarlo (mfa_requerida)', async () => {
    await fijarPolitica(true, AYER, ['owner']);
    const owner = await dePlataforma('owner', 'Dirección');
    await assert.rejects(guardia(owner, 'owner').canActivate(peticionA(ControladorMfa.prototype.guardarPolitica, ControladorMfa, 'PUT')), ErrorMfaRequerida);
    await ponerMfa(owner, 'activo');
    assert.equal(await guardia(owner, 'owner').canActivate(peticionA(ControladorMfa.prototype.guardarPolitica, ControladorMfa, 'PUT')), true);
  });
});

describe('permisos por HTTP con la guardia real (403 por rol)', () => {
  const silencio: LoggerService = { log() {}, error() {}, warn() {}, debug() {}, verbose() {} };
  const personas = new Map<string, { id: string; rol: NombreRol }>();
  const llamadas: string[] = [];
  let app: INestApplication;
  let base = '';

  before(async () => {
    for (const rol of ROLES_NEGOCIO) personas.set(rol, { id: await crearUsuario(pg, cuentaId, `${rol} http`, [rol]), rol: 'user' });
    personas.set('owner', { id: await dePlataforma('owner', 'Dirección http'), rol: 'owner' });
    personas.set('admin', { id: await dePlataforma('admin', 'Administración http'), rol: 'admin' });
    const guardiaHttp = new GuardiaAcceso(
      new Reflector(),
      { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never,
      comoBaseDatos(pg) as never,
    );
    @Module({ controllers: [ControladorMfa], providers: [{ provide: APP_GUARD, useValue: guardiaHttp }] })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    // tsx no emite los metadatos del constructor: el doble se pone en la instancia (como en verificacion-dos-pasos).
    (app.get(ControladorMfa) as unknown as { politica: unknown }).politica = {
      obtener: async () => (llamadas.push('obtener'), {}),
      guardar: async () => (llamadas.push('guardar'), {}),
    };
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
  });

  for (const rol of [...ROLES_NEGOCIO, 'owner', 'admin'] as const) {
    it(`${rol}: ${rol === 'owner' ? 've y guarda la política' : '403 en ver y en guardar'}`, async () => {
      const quien = personas.get(rol)!;
      for (const [metodo, caso] of [['GET', 'obtener'], ['PUT', 'guardar']] as const) {
        llamadas.length = 0;
        const r = await fetch(`${base}/api/mfa/politica`, {
          method: metodo,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${quien.id}:${quien.rol}`, 'X-Cuenta-Id': cuentaId },
          ...(metodo === 'PUT' ? { body: '{}' } : {}),
        });
        const cuerpo = (await r.json()) as { codigo?: string };
        if (rol === 'owner') {
          assert.equal(r.status, 200, `${rol} ${metodo}`);
          assert.deepEqual(llamadas, [caso]);
        } else {
          assert.equal(r.status, 403, `${rol} ${metodo}`);
          assert.equal(cuerpo.codigo, 'prohibido');
          assert.deepEqual(llamadas, [], 'no llega al caso de uso');
        }
      }
    });
  }

  it('con la política vigente para Dirección y sin su código: 403 mfa_requerida', async () => {
    await fijarPolitica(true, AYER, ['owner']);
    const quien = personas.get('owner')!;
    const r = await fetch(`${base}/api/mfa/politica`, { headers: { Authorization: `Bearer ${quien.id}:${quien.rol}` } });
    assert.equal(r.status, 403);
    assert.equal(((await r.json()) as { codigo?: string }).codigo, 'mfa_requerida');
  });
});
