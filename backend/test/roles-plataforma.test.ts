import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  METODOS_QUE_ESCRIBEN,
  PERMISOS,
  PERMISOS_DE_PLATAFORMA,
  PERMISOS_DE_SESION,
  RolUsuario,
  esRolSoloLectura,
  type CodigoPermiso,
  type NombreRol,
} from '../src/comun/contratos';
import { CasosAgenda } from '../src/modulos/agenda/casos-agenda';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { CasosCuentas } from '../src/modulos/cuentas/casos-cuentas';
import * as controladores from '../src/modulos/http/controladores';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosRoles } from '../src/modulos/identidad/casos-roles';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { CasosKillSwitch } from '../src/modulos/supervision/casos-kill-switch';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { PERMISO, PERMISOS_ACEPTADOS, SOLO_LEE } from '../src/nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { GuardiaAcceso, puedeEfectivo } from '../src/nucleo/guardia';
import {
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  crearProfesional,
  crearLead,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * sondas ESC y S10.
 *
 * Punto 1: el rol de negocio ADMIN recibe en `004_rbac.sql` el catálogo
 * entero, y la guardia unía plataforma y negocio sin excepción: una persona
 * del equipo con ADMIN borraba OTRA cuenta. Un rol de negocio nunca da poder
 * de plataforma, y crear, archivar o eliminar cuentas exige el rol `owner`.
 *
 * Punto 2: `/sesion/yo`, la guardia y los chequeos internos (precios, kill
 * switch global, nombrar admins) aplican la misma regla, `puedeEfectivo`.
 *
 * Punto 4: quitar un rol
 * administrativo exige lo mismo que darlo. Punto 5: a 0 días.
 *
 * Todo con la guardia real, los casos de uso reales y PostgreSQL (PGlite).
 */

let pg: PGlite;
const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const cuentas = () => new CasosCuentas(db() as never, auditor());
const roles = () => new CasosRoles(db() as never, auditor());
const crm = () => new CasosCrm(db() as never, cifradorTransparente as never, { hash: (t: string) => t } as never, auditor());
const sincVacio = { todas: () => [], alCambiar: () => {} };
const routingVacio = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };
const scoring = () =>
  new CasosScoring(db() as never, cifradorTransparente as never, auditor(), sincVacio as never, routingVacio as never);
const agenda = (base: unknown = db()) => new CasosAgenda(base as never, auditor(), cifradorTransparente as never);
const identidad = () =>
  new CasosIdentidad(db() as never, { hash: async (t: string) => t } as never, {} as never, auditor(), {} as never);

/** Un MFA que no deja pasar: si se llega a él, el permiso ya se concedió. */
class MfaAlcanzado extends Error {}
const killSwitch = () =>
  new CasosKillSwitch(db() as never, {} as never, auditor(), {
    exigirSegundoFactor: async () => {
      throw new MfaAlcanzado();
    },
    // 2.3 /: el corte pide el segundo factor por aquí.
    segundoFactorParaCorte: async () => {
      throw new MfaAlcanzado();
    },
  } as never);

/**
 * Estas pruebas miran el reparto entre plataforma y negocio con todas las
 * funciones de plataforma presentes, es decir, con la instalación en modo de
 * varias instituciones. El modo por defecto (una sola) lo prueba
 * `separacion-instituciones.test.ts`.
 */
let multicuentaAntes: string | undefined;

before(async () => {
  multicuentaAntes = process.env.CRM_MULTICUENTA;
  process.env.CRM_MULTICUENTA = 'encendido';
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  if (multicuentaAntes === undefined) delete process.env.CRM_MULTICUENTA;
  else process.env.CRM_MULTICUENTA = multicuentaAntes;
  await pg.close();
});

//*********************************************//
//****  Las rutas reales de la API, una a una  ****//
//*********************************************//

interface Ruta {
  nombre: string;
  clase: Function;
  manejador: Function;
  permiso: CodigoPermiso;
  /** Los que acepta la ruta: el de su módulo y, si los hay, los de los módulos que la leen. */
  aceptados: CodigoPermiso[];
  /** Su método HTTP (`GET`, `POST`…), de los metadatos de Nest. */
  metodo: string;
  /** Marcada `@SoloLee()`: un POST que solo consulta. */
  soloLee: boolean;
}

/** Todas las rutas de `controladores.ts` con su `@Permiso`, leídas de los metadatos. */
function rutas(): Ruta[] {
  const reflector = new Reflector();
  const lista: Ruta[] = [];
  for (const valor of Object.values(controladores)) {
    if (typeof valor !== 'function' || !valor.prototype) continue;
    for (const metodo of Object.getOwnPropertyNames(valor.prototype)) {
      if (metodo === 'constructor') continue;
      const manejador = valor.prototype[metodo];
      if (typeof manejador !== 'function') continue;
      const permiso = reflector.get<CodigoPermiso | undefined>(PERMISO, manejador);
      const aceptados = reflector.get<CodigoPermiso[] | undefined>(PERMISOS_ACEPTADOS, manejador) ?? (permiso ? [permiso] : []);
      const verbo = RequestMethod[reflector.get<RequestMethod>(METHOD_METADATA, manejador) ?? RequestMethod.GET];
      const soloLee = reflector.get<boolean | undefined>(SOLO_LEE, manejador) === true;
      if (permiso) lista.push({ nombre: `${valor.name}.${metodo}`, clase: valor, manejador, permiso, aceptados, metodo: verbo, soloLee });
    }
  }
  return lista;
}

function guardia(usuarioId: string, rol: NombreRol): GuardiaAcceso {
  const tokens = { leerAcceso: () => ({ sub: usuarioId, rol }) };
  return new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
}

function peticion(ruta: Ruta, cuentaId?: string) {
  const p = {
    method: ruta.metodo,
    header: (nombre: string) => (nombre === 'authorization' ? 'Bearer t' : nombre === 'x-cuenta-id' ? cuentaId : undefined),
  };
  return {
    getHandler: () => ruta.manejador,
    getClass: () => ruta.clase,
    switchToHttp: () => ({ getRequest: () => p }),
  } as never;
}

/** true si la guardia deja pasar; false si responde 403. Cualquier otro error, falla la prueba. */
async function pasa(usuarioId: string, rol: NombreRol, ruta: Ruta, cuentaId?: string): Promise<boolean> {
  try {
    return await guardia(usuarioId, rol).canActivate(peticion(ruta, cuentaId));
  } catch (error) {
    if (error instanceof ErrorProhibido) return false;
    throw error;
  }
}

async function crearDePlataforma(rol: 'owner' | 'admin', nombre: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', $4, NULL)`,
    [id, nombre, `${id}@prueba.co`, rol],
  );
  return id;
}

/** Contexto de alguien de plataforma: sin cuenta propia, operando una por encabezado. */
function contextoPlataforma(cuentaId: string, usuarioId: string, rol: 'owner' | 'admin'): Contexto {
  const base = contextoDe(cuentaId, usuarioId, rol);
  return { ...base, actor: { ...base.actor, cuentaId: null } };
}

/** Todos los roles de negocio que puede tener una persona (SISTEMA no es una persona). */
const TODOS_LOS_ROLES = ['ADMIN', 'SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'AUDITORIA'];

//*********************************************//
//****  Punto 1: plataforma solo por plataforma  ****//
//*********************************************//

describe('Punto 1 · un rol de negocio nunca da poder de plataforma', () => {
  it('la lista de permisos de plataforma es la acordada, está en el catálogo y el rol `user` no tiene ninguno', () => {
    assert.deepEqual([...PERMISOS_DE_PLATAFORMA].sort(), [
      'ajuste:cuenta',
      'ajuste:plataforma',
      'chatbot:pausar-plataforma',
      'cuenta:archivar',
      'cuenta:crear',
      'cuenta:editar',
      'cuenta:eliminar',
      'cuenta:leer',
      'usuario:crear',
      'usuario:eliminar',
      'usuario:otorgar-admin',
      'usuario:otorgar-owner',
      'usuario:suspender',
    ]);
    const catalogo: readonly string[] = PERMISOS;
    for (const codigo of PERMISOS_DE_PLATAFORMA) {
      assert.ok(catalogo.includes(codigo), `${codigo} no está en el catálogo`);
      assert.equal(new RolUsuario().puede(codigo), false, `el rol user no puede traer ${codigo}`);
    }
  });

  it('sonda ESC: una persona del equipo con ADMIN de negocio recibe 403 en DELETE /cuentas/:otra y la otra cuenta sigue', async () => {
    const cuentaId = await crearCuenta(pg);
    const otraCuenta = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, cuentaId, 'Gerente', ['ADMIN']);
    const eliminar = rutas().find(r => r.nombre === 'ControladorCuentas.eliminar');
    assert.ok(eliminar, 'la ruta DELETE /cuentas/:id existe');

    assert.equal(await pasa(gerente, 'user', eliminar), false, 'la guardia la para');
    await assert.rejects(cuentas().eliminar(contextoDe(cuentaId, gerente), otraCuenta), ErrorProhibido, 'y el caso de uso también');
    const queda = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM cuentas WHERE id = $1`, [otraCuenta]);
    assert.equal(queda.rows[0]?.n, 1);
  });

  // Una cuenta, un rol: ya nadie suma roles, así que se prueba cada uno por separado.
  it('todas las rutas con permiso de plataforma dan 403 a cualquier rol de negocio; el owner pasa', async () => {
    const cuentaId = await crearCuenta(pg);
    const porRol = await Promise.all(TODOS_LOS_ROLES.map(rol => crearUsuario(pg, cuentaId, `Con ${rol}`, [rol])));
    const owner = await crearDePlataforma('owner', 'Dirección');

    const dePlataforma = rutas().filter(r => (PERMISOS_DE_PLATAFORMA as readonly string[]).includes(r.permiso));
    const nombres = dePlataforma.map(r => r.nombre);
    for (const esperada of [
      'ControladorCuentas.listar',
      'ControladorCuentas.crear',
      'ControladorCuentas.renombrar',
      'ControladorCuentas.archivar',
      'ControladorCuentas.reactivar',
      'ControladorCuentas.eliminar',
      // (147): `POST /usuarios` y `DELETE /usuarios/:id` van con el permiso del módulo (`usuario:leer`), como
      // `PATCH`; el caso de uso exige el de plataforma o el de Gestión del negocio, acotado a su equipo
      // (`gestion-usuarios-negocio.test.ts`).
    ]) {
      assert.ok(nombres.includes(esperada), `falta la ruta ${esperada} entre las de plataforma: ${nombres.join(', ')}`);
    }

    for (const ruta of dePlataforma) {
      for (const persona of porRol) {
        assert.equal(await pasa(persona, 'user', ruta), false, `${ruta.nombre} (${ruta.permiso})`);
      }
      assert.equal(await pasa(owner, 'owner', ruta, cuentaId), true, `el owner sí pasa ${ruta.nombre}`);
    }
  });

  it('lo que no es de plataforma sigue saliendo del rol de negocio (control positivo)', async () => {
    const cuentaId = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, cuentaId, 'Gerente', ['ADMIN']);
    const sinRol = await crearUsuario(pg, cuentaId, 'Sin rol');
    const todas = rutas();
    for (const nombre of ['ControladorProfesionales.crear', 'ControladorRoles.asignar', 'ControladorExportacion.exportar']) {
      const ruta = todas.find(r => r.nombre === nombre);
      assert.ok(ruta, `existe ${nombre}`);
      assert.equal(await pasa(gerente, 'user', ruta), true, `ADMIN de negocio pasa ${nombre}`);
      assert.equal(await pasa(sinRol, 'user', ruta), false, `sin rol de negocio no pasa ${nombre}`);
    }
  });

  it('crear, archivar, reactivar y eliminar cuentas exige el rol de plataforma owner, también dentro del caso de uso', async () => {
    const cuentaId = await crearCuenta(pg);
    const victima = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, cuentaId, 'Gerente', ['ADMIN']);
    const admin = await crearDePlataforma('admin', 'Administración');
    const owner = await crearDePlataforma('owner', 'Dirección');

    for (const contexto of [contextoDe(cuentaId, gerente), contextoPlataforma(victima, admin, 'admin')]) {
      await assert.rejects(cuentas().crear(contexto, { nombre: 'Negocio nueva' }), ErrorProhibido);
      await assert.rejects(cuentas().fijarEstado(contexto, victima, 'archivada'), ErrorProhibido);
      await assert.rejects(cuentas().fijarEstado(contexto, victima, 'activa'), ErrorProhibido);
      await assert.rejects(cuentas().eliminar(contexto, victima), ErrorProhibido);
    }
    const estado = await pg.query<{ estado: string }>(`SELECT estado FROM cuentas WHERE id = $1`, [victima]);
    assert.equal(estado.rows[0]?.estado, 'activa');

    const ctxOwner = contextoPlataforma(victima, owner, 'owner');
    const nueva = await cuentas().crear(ctxOwner, { nombre: 'Negocio nueva' });
    assert.equal((await cuentas().fijarEstado(ctxOwner, nueva.id, 'archivada')).estado, 'archivada');
    assert.equal((await cuentas().fijarEstado(ctxOwner, nueva.id, 'activa')).estado, 'activa');
    assert.deepEqual(await cuentas().eliminar(ctxOwner, nueva.id), { eliminado: true });
  });

  it('el ADMIN de negocio solo ve y edita al equipo de su cuenta: ni dirección, ni administración, ni otros negocios', async () => {
    const cuentaId = await crearCuenta(pg);
    const otraCuenta = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, cuentaId, 'Gerente', ['ADMIN']);
    const companera = await crearUsuario(pg, cuentaId, 'Compañera');
    const ajena = await crearUsuario(pg, otraCuenta, 'De otro negocio');
    const owner = await crearDePlataforma('owner', 'Dirección');
    const admin = await crearDePlataforma('admin', 'Administración');
    const ctx = contextoDe(cuentaId, gerente);

    const vistos = (await identidad().listar(ctx)).items;
    assert.ok(vistos.some(u => u.id === companera));
    assert.ok(vistos.every(u => u.rol === 'user' && u.cuentaId === cuentaId), 'solo el equipo de su cuenta');
    for (const oculto of [ajena, owner, admin]) assert.equal(vistos.some(u => u.id === oculto), false);

    for (const destino of [ajena, owner, admin]) {
      await assert.rejects(identidad().actualizar(ctx, destino, { nombreCompleto: 'Renombrado' }), ErrorNoEncontrado);
      await assert.rejects(identidad().eliminar(ctx, destino), ErrorNoEncontrado);
    }
    const nombre = await pg.query<{ nombre_completo: string }>(`SELECT nombre_completo FROM usuarios WHERE id = $1`, [owner]);
    assert.equal(nombre.rows[0]?.nombre_completo, 'Dirección');
    assert.equal((await identidad().actualizar(ctx, companera, { nombreCompleto: 'Compañera Ruiz' })).nombreCompleto, 'Compañera Ruiz');

    // Control: el admin de plataforma sigue viendo al equipo de todas las cuentas.
    const delAdmin = (await identidad().listar(contextoPlataforma(cuentaId, admin, 'admin'))).items;
    assert.ok(delAdmin.some(u => u.id === ajena) && delAdmin.some(u => u.id === companera));
  });
});

//*********************************************//
//****  Punto 2: una sola regla en todo el CRM  ****//
//*********************************************//

describe('Punto 2 · /sesion/yo, la guardia y los chequeos internos dicen lo mismo', () => {
  for (const rolNegocio of ['AUXILIAR', 'SUPERVISOR', 'ADMIN', 'AUDITORIA']) {
    it(`${rolNegocio}: cada permiso de /sesion/yo coincide con la guardia en cada ruta y con los chequeos internos`, async () => {
      const cuentaId = await crearCuenta(pg);
      const persona = await crearUsuario(pg, cuentaId, `Persona ${rolNegocio}`, [rolNegocio]);
      const otra = await crearUsuario(pg, cuentaId, 'Otra persona');
      const ctx = contextoDe(cuentaId, persona);
      const yo = new Set((await identidad().yo(ctx)).usuario.permisos);

      for (const codigo of PERMISOS) {
        assert.equal(await puedeEfectivo(db(), ctx, codigo), yo.has(codigo), `${codigo} en /sesion/yo`);
      }
      for (const codigo of PERMISOS_DE_PLATAFORMA) assert.equal(yo.has(codigo), false, `/sesion/yo no anuncia ${codigo}`);
      for (const ruta of rutas()) {
        // un rol de solo lectura no pasa por nada que escribe, salvo su sesión y los `@SoloLee()`.
        const conPermiso = ruta.aceptados.find(c => yo.has(c));
        const escribe =
          METODOS_QUE_ESCRIBEN.includes(ruta.metodo) && !ruta.soloLee && !(PERMISOS_DE_SESION as readonly string[]).includes(conPermiso ?? '');
        const esperado = conPermiso !== undefined && !(esRolSoloLectura(rolNegocio) && escribe);
        assert.equal(await pasa(persona, 'user', ruta), esperado, `${ruta.nombre} ${ruta.metodo} (${ruta.aceptados.join(', ')})`);
      }

      // Precios internos: solo para quien administra «Servicios»; el catálogo sin administrar y Leads no los llevan.
      await pg.query(
        `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop)
         VALUES ($1, $2, '', 'Servicio H', 'general', 'Servicio H', 250000)`,
        [randomUUID(), cuentaId],
      );
      assert.equal((await crm().listarServicios(ctx, false)).items[0]?.precioReferenciaCop, undefined, 'Servicios, sin precio');
      const catalogo = rutas().find(r => r.nombre === 'ControladorServicios.catalogo')!;
      assert.equal(await pasa(persona, 'user', catalogo), yo.has('servicio:administrar'), 'precios de Servicios');
      const leadId = await crearLead(pg, cuentaId);
      await pg.query(
        `INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, valor_estimado_cop) VALUES ($1, $2, 80, 'caliente', 900000)`,
        [leadId, cuentaId],
      );
      const tarjeta = (await scoring().kanban(ctx)).caliente.find(t => t.leadId === leadId);
      assert.equal(tarjeta && 'valorEstimadoCop' in tarjeta, false, 'Leads no muestra pesos');

      // Kill switch de toda la plataforma.
      const corte = killSwitch().cortar(ctx, { alcance: 'plataforma', motivo: 'Prueba de permisos del corte', confirmo: true });
      await assert.rejects(corte, yo.has('chatbot:pausar-plataforma') ? MfaAlcanzado : ErrorProhibido);

      // Nombrar administradores: por roles de negocio y por rol de plataforma. (147): Gestión del negocio da
      // los roles administrativos del negocio a su equipo (`usuario:gestionar-cuenta`), pero nunca Administración.
      const nombrar = yo.has('usuario:otorgar-admin');
      const asignar = roles().asignar(ctx, otra, { roles: ['ADMIN'] });
      if (nombrar || yo.has('usuario:gestionar-cuenta')) await asignar;
      else await assert.rejects(asignar, ErrorProhibido);
      const crearAdmin = identidad().crear(ctx, {
        nombreCompleto: 'Admin nuevo',
        email: `${randomUUID()}@prueba.co`,
        contrasena: 'una-contrasena-larga',
        rol: 'admin',
      });
      if (nombrar) await crearAdmin;
      else await assert.rejects(crearAdmin, ErrorProhibido);
    });
  }

  it('AUXILIAR ve precios por su rol de negocio (administra «Servicios») y ASESOR no; Leads no lleva pesos para nadie', async () => {
    const cuentaId = await crearCuenta(pg);
    const auxiliar = await crearUsuario(pg, cuentaId, 'Auxiliar', ['AUXILIAR']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    await pg.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop)
       VALUES ($1, $2, '', 'Servicio I', 'general', 'Servicio I', 400000)`,
      [randomUUID(), cuentaId],
    );
    const catalogo = rutas().find(r => r.nombre === 'ControladorServicios.catalogo')!;
    assert.equal(await pasa(auxiliar, 'user', catalogo), true);
    assert.equal(await pasa(asesora, 'user', catalogo), false);
    assert.equal((await crm().listarServicios(contextoDe(cuentaId, auxiliar), true)).items[0]?.precioReferenciaCop, 400000);
    assert.equal((await crm().listarServicios(contextoDe(cuentaId, asesora), false)).items[0]?.precioReferenciaCop, undefined);
    const leadId = await crearLead(pg, cuentaId);
    await pg.query(
      `INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, valor_estimado_cop) VALUES ($1, $2, 80, 'caliente', 700000)`,
      [leadId, cuentaId],
    );
    const tarjetaDe = async (id: string) => (await scoring().kanban(contextoDe(cuentaId, id))).caliente.find(t => t.leadId === leadId);
    for (const id of [auxiliar, asesora]) {
      const tarjeta = await tarjetaDe(id);
      assert.equal(tarjeta === undefined || !('valorEstimadoCop' in tarjeta), true);
    }
  });

  it('el owner sigue pudiendo cortar la plataforma y nombrar administradores (control positivo)', async () => {
    const cuentaId = await crearCuenta(pg);
    const owner = await crearDePlataforma('owner', 'Dirección');
    const persona = await crearUsuario(pg, cuentaId, 'Persona');
    const ctx = contextoPlataforma(cuentaId, owner, 'owner');
    await assert.rejects(
      killSwitch().cortar(ctx, { alcance: 'plataforma', motivo: 'Prueba de permisos del corte', confirmo: true }),
      MfaAlcanzado,
    );
    assert.deepEqual(await roles().asignar(ctx, persona, { roles: ['ADMIN'] }), { roles: ['ADMIN'] });
  });
});

//*********************************************//
//****  Punto 4: quitar exige lo mismo que dar  ****//
//*********************************************//

describe('Punto 4 · añadir o quitar un rol administrativo exige poder nombrar administradores', () => {
  it('sonda ESC: el admin de plataforma no quita la SUPERVISIÓN que nombró el owner, pero sí cambia un rol no administrativo', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearDePlataforma('admin', 'Administración');
    // Cuentas nuevas (sin el acceso anterior de la 079): la sonda mira la lista exacta de roles.
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    const ctx = contextoPlataforma(cuentaId, admin, 'admin');

    await assert.rejects(roles().asignar(ctx, supervisora, { roles: ['ASESOR'] }), ErrorProhibido, 'cambiarla por otro también es quitar');
    assert.deepEqual(await roles().rolesDe(supervisora), ['SUPERVISOR']);

    // Una cuenta, un rol: lo no administrativo sí lo cambia; dar ADMIN, no.
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    assert.deepEqual(await roles().asignar(ctx, asesora, { roles: ['RECEPCION'] }), { roles: ['RECEPCION'] });
    assert.deepEqual(await roles().rolesDe(asesora), ['RECEPCION']);
    await assert.rejects(roles().asignar(ctx, asesora, { roles: ['ADMIN'] }), ErrorProhibido);
  });

  it('AUDITORÍA exporta por su rol de negocio: la guardia la deja pasar en GET /exportar/:entidad', async () => {
    const cuentaId = await crearCuenta(pg);
    const auditora = await crearUsuario(pg, cuentaId, 'Auditora', ['AUDITORIA']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const exportar = rutas().find(r => r.nombre === 'ControladorExportacion.exportar');
    assert.ok(exportar);
    assert.equal(await pasa(auditora, 'user', exportar), true);
    assert.equal(await pasa(asesora, 'user', exportar), false);
    assert.ok((await identidad().yo(contextoDe(cuentaId, auditora))).usuario.permisos.includes('exportar:gestionar'));
  });

  it('sonda ESC: un admin de plataforma ya no se da AUDITORÍA, ni se la da a otra persona, ni se la quita', async () => {
    const cuentaId = await crearCuenta(pg);
    const admin = await crearDePlataforma('admin', 'Administración');
    const persona = await crearUsuario(pg, cuentaId, 'Persona', ['ASESOR']);
    // Cuenta nueva (sin el acceso anterior de la 079): la sonda mira la lista exacta de roles.
    const auditora = await crearUsuario(pg, cuentaId, 'Auditora', ['AUDITORIA']);
    const gerente = await crearUsuario(pg, cuentaId, 'Gerente', ['ADMIN']);
    const companera = await crearUsuario(pg, cuentaId, 'Compañera', ['ASESOR']);
    const ctx = contextoPlataforma(cuentaId, admin, 'admin');

    // Desde ni siquiera llega a la regla de nombrar: el admin de
    // plataforma no toca roles de negocio de quien no es del equipo, él incluido.
    await assert.rejects(roles().asignar(ctx, admin, { roles: ['AUDITORIA'] }), ErrorNoEncontrado, 'darse AUDITORÍA');
    await assert.rejects(roles().asignar(ctx, persona, { roles: ['AUDITORIA'] }), ErrorProhibido, 'darla a otra');
    await assert.rejects(roles().asignar(ctx, auditora, { roles: ['ASESOR'] }), ErrorProhibido, 'quitarla');
    // (147): el ADMIN de negocio (Gestión del negocio) sí, a su propio equipo (`gestion-usuarios-negocio.test.ts`).
    assert.deepEqual(await roles().asignar(contextoDe(cuentaId, gerente), companera, { roles: ['AUDITORIA'] }), { roles: ['AUDITORIA'] });
    assert.deepEqual(await roles().rolesDe(admin), []);
    assert.deepEqual(await roles().rolesDe(persona), ['ASESOR']);
    assert.deepEqual(await roles().rolesDe(auditora), ['AUDITORIA']);

    const owner = await crearDePlataforma('owner', 'Dirección');
    const ctxOwner = contextoPlataforma(cuentaId, owner, 'owner');
    assert.deepEqual(await roles().asignar(ctxOwner, persona, { roles: ['AUDITORIA'] }), { roles: ['AUDITORIA'] });
    assert.deepEqual(await roles().asignar(ctxOwner, auditora, { roles: ['ASESOR'] }), { roles: ['ASESOR'] });
  });

  it('el owner quita y da roles administrativos, pero no se los da a sí mismo', async () => {
    const cuentaId = await crearCuenta(pg);
    const owner = await crearDePlataforma('owner', 'Dirección');
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    const ctx = contextoPlataforma(cuentaId, owner, 'owner');
    assert.deepEqual(await roles().asignar(ctx, supervisora, { roles: ['ASESOR'] }), { roles: ['ASESOR'] });
    // Dirección no lleva rol de negocio: darse ADMIN ni siquiera es una asignación válida.
    await assert.rejects(roles().asignar(ctx, owner, { roles: ['ADMIN'] }), ErrorValidacion);
    assert.deepEqual(await roles().rolesDe(owner), []);
  });
});

