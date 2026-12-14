import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { PERMISOS_DE_PLATAFORMA, type CodigoPermiso, type NombreRol } from '../src/comun/contratos';
import { CasosAjustes } from '../src/modulos/ajustes/casos-ajustes';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import * as controladores from '../src/modulos/http/controladores';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosOrdenes } from '../src/modulos/ordenes/casos-ordenes';
import { CasosPagos } from '../src/modulos/pagos/casos-pagos';
import { CasosProtocolos } from '../src/modulos/protocolos/casos-protocolos';
import { sembrarProtocolos } from '../src/modulos/protocolos/sembrar-protocolos';
import { CasosKillSwitch } from '../src/modulos/supervision/casos-kill-switch';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido } from '../src/nucleo/errores-http';
import { GuardiaAcceso, puedeEfectivo } from '../src/nucleo/guardia';
import {
  PERMISOS_MULTICUENTA,
  VARIABLE_MULTICUENTA,
  avisoVariableMulticuenta,
  multicuentaEncendida,
  permisoApagadoEnInstalacion,
} from '../src/nucleo/instalacion';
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
 * Separación de la información entre instituciones.
 *
 * 1. En una instalación de una sola institución (el modo por defecto), las
 *    funciones que alcanzan a otras instituciones o a todas a la vez (crear,
 *    archivar, reactivar y eliminar instituciones, la pausa del asistente en
 *    todas, los ajustes globales) no existen para nadie: 404 en la API y
 *    ausentes de `/sesion/yo`, también para Dirección y Administración de
 *    plataforma.
 * 2. Ningún rol de negocio de la institución alcanza una ruta de
 *    administración de plataforma: 403 o 404, nunca pasa.
 * 3. Una institución no lee ni modifica los datos de otra aunque conozca sus
 *    identificadores: 403 al pedir otra institución por encabezado, 404 al
 *    pedir un registro ajeno por su id, listados solo con lo propio.
 *
 * Con la guardia real, los casos de uso reales y PostgreSQL (PGlite).
 */

let pg: PGlite;
let multicuentaAntes: string | undefined;
const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const crm = () => new CasosCrm(db() as never, cifradorTransparente as never, { hash: (t: string) => t } as never, auditor());
const identidad = () =>
  new CasosIdentidad(db() as never, { hash: async (t: string) => t } as never, {} as never, auditor(), {} as never);
const ajustes = () => new CasosAjustes(db() as never, auditor());
const pagos = () =>
  new CasosPagos(db() as never, auditor(), { crearEnlace: async () => ({ url: 'https://pago.example/x', idExterno: 'x' }) } as never, { cifradoClave: Buffer.alloc(32, 7) });
const ordenes = () => new CasosOrdenes(db() as never, auditor(), cifradorTransparente as never);
const protocolos = () => new CasosProtocolos(db() as never, cifradorTransparente as never, auditor());

/** Un MFA que no deja pasar: si se llega a él, el permiso ya se concedió. */
class MfaAlcanzado extends Error {}
const killSwitchHastaMfa = () =>
  new CasosKillSwitch(db() as never, {} as never, auditor(), {
    segundoFactorParaCorte: async () => {
      throw new MfaAlcanzado();
    },
  } as never);
const killSwitchConMfa = () =>
  new CasosKillSwitch(
    db() as never,
    { reanudar: async () => ({ reanudadas: [] }) } as never,
    auditor(),
    { segundoFactorParaCorte: async () => 'codigo' } as never,
  );

/**
 * Todos los roles de negocio que puede tener una persona de la institución, leídos del catálogo de la base (la cuenta
 * de servicio no es una persona). Una persona tiene un solo rol, así que se prueba cada uno por separado.
 */
let ROLES_DE_NEGOCIO: string[] = [];

before(async () => {
  multicuentaAntes = process.env[VARIABLE_MULTICUENTA];
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  await pg.query(`INSERT INTO ajustes_plataforma (id, bot_pausado_global) VALUES (1, false) ON CONFLICT (id) DO NOTHING`);
  ROLES_DE_NEGOCIO = (await pg.query<{ codigo: string }>(`SELECT codigo FROM roles WHERE codigo <> 'SISTEMA' ORDER BY codigo`)).rows.map(
    fila => fila.codigo,
  );
});

beforeEach(() => {
  delete process.env[VARIABLE_MULTICUENTA];
});

after(async () => {
  if (multicuentaAntes === undefined) delete process.env[VARIABLE_MULTICUENTA];
  else process.env[VARIABLE_MULTICUENTA] = multicuentaAntes;
  await pg.close();
});

//*********************************************//
//****  Apoyo: las rutas reales y la guardia  ****//
//*********************************************//

interface Ruta {
  nombre: string;
  clase: Function;
  manejador: Function;
  permiso: CodigoPermiso;
}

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
      if (permiso) lista.push({ nombre: `${valor.name}.${metodo}`, clase: valor, manejador, permiso });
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
    method: 'POST',
    header: (nombre: string) => (nombre === 'authorization' ? 'Bearer t' : nombre === 'x-cuenta-id' ? cuentaId : undefined),
  };
  return {
    getHandler: () => ruta.manejador,
    getClass: () => ruta.clase,
    switchToHttp: () => ({ getRequest: () => p }),
  } as never;
}

/** Lo que responde la guardia: «pasa», 403 o 404. Cualquier otro error hace fallar la prueba. */
async function respuesta(usuarioId: string, rol: NombreRol, ruta: Ruta, cuentaId?: string): Promise<'pasa' | 403 | 404> {
  try {
    await guardia(usuarioId, rol).canActivate(peticion(ruta, cuentaId));
    return 'pasa';
  } catch (error) {
    if (error instanceof ErrorProhibido) return 403;
    if (error instanceof ErrorNoEncontrado) return 404;
    throw error;
  }
}

/** Los accesos rechazados de una persona, como quedaron en la auditoría. */
async function rechazosDe(usuarioId: string): Promise<{ cuenta_id: string | null; permiso: string; motivo: string }[]> {
  const filas = await pg.query<{ cuenta_id: string | null; despues: { permiso: string; motivo: string } }>(
    `SELECT cuenta_id, despues FROM auditoria WHERE actor_id = $1 AND accion = 'acceso_rechazado' ORDER BY ocurrido_en`,
    [usuarioId],
  );
  return filas.rows.map(f => ({ cuenta_id: f.cuenta_id, permiso: f.despues.permiso, motivo: f.despues.motivo }));
}

async function crearDePlataforma(rol: 'owner' | 'admin', nombre: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', $4, NULL)`,
    [id, nombre, `${id}@prueba.co`, rol],
  );
  return id;
}

function contextoPlataforma(cuentaId: string, usuarioId: string, rol: 'owner' | 'admin'): Contexto {
  const base = contextoDe(cuentaId, usuarioId, rol);
  return { ...base, actor: { ...base.actor, cuentaId: null } };
}

const NOMBRE_RUTA_MULTICUENTA = [
  'ControladorCuentas.crear',
  'ControladorCuentas.archivar',
  'ControladorCuentas.reactivar',
  'ControladorCuentas.eliminar',
];

//*********************************************//
//****  1. Instalación de una sola institución  ****//
//*********************************************//

describe('Instalación de una sola institución: las funciones sobre otras instituciones no existen', () => {
  it('solo «encendido» admite varias instituciones; vacío, «apagado» o un valor que no se entiende, no', () => {
    assert.equal(multicuentaEncendida({}), false);
    assert.equal(multicuentaEncendida({ CRM_MULTICUENTA: '' }), false);
    assert.equal(multicuentaEncendida({ CRM_MULTICUENTA: 'apagado' }), false);
    assert.equal(multicuentaEncendida({ CRM_MULTICUENTA: 'si' }), false);
    assert.equal(multicuentaEncendida({ CRM_MULTICUENTA: ' Encendido ' }), true);
    assert.equal(avisoVariableMulticuenta({}), null);
    assert.equal(avisoVariableMulticuenta({ CRM_MULTICUENTA: 'apagado' }), null);
    assert.match(avisoVariableMulticuenta({ CRM_MULTICUENTA: 'si' }) ?? '', /una sola institución/);
    for (const permiso of PERMISOS_MULTICUENTA) {
      assert.equal(permisoApagadoEnInstalacion(permiso, {}), true, permiso);
      assert.equal(permisoApagadoEnInstalacion(permiso, { CRM_MULTICUENTA: 'encendido' }), false, permiso);
      assert.ok((PERMISOS_DE_PLATAFORMA as readonly string[]).includes(permiso), `${permiso} es de plataforma`);
    }
    assert.equal(permisoApagadoEnInstalacion('cliente:leer', {}), false);
    const ejemplo = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match(ejemplo, /^CRM_MULTICUENTA=apagado$/m, 'el .env de ejemplo del servidor la trae apagada');
  });

  it('crear, archivar, reactivar y eliminar instituciones, la pausa de todas y los ajustes globales dan 404 a todos, también a Dirección y Administración de plataforma', async () => {
    const cuentaId = await crearCuenta(pg);
    const owner = await crearDePlataforma('owner', 'Dirección de plataforma');
    const admin = await crearDePlataforma('admin', 'Administración de plataforma');
    assert.ok(ROLES_DE_NEGOCIO.length >= 8, `roles de negocio: ${ROLES_DE_NEGOCIO.join(', ')}`);
    const porRol = await Promise.all(ROLES_DE_NEGOCIO.map(rol => crearUsuario(pg, cuentaId, `Con ${rol}`, [rol])));

    const apagadas = rutas().filter(r => (PERMISOS_MULTICUENTA as readonly string[]).includes(r.permiso));
    const nombres = apagadas.map(r => r.nombre);
    for (const esperada of NOMBRE_RUTA_MULTICUENTA) assert.ok(nombres.includes(esperada), `falta ${esperada}: ${nombres.join(', ')}`);

    for (const ruta of apagadas) {
      assert.equal(await respuesta(owner, 'owner', ruta, cuentaId), 404, `Dirección · ${ruta.nombre}`);
      assert.equal(await respuesta(admin, 'admin', ruta, cuentaId), 404, `Administración · ${ruta.nombre}`);
      for (const persona of porRol) assert.equal(await respuesta(persona, 'user', ruta), 404, ruta.nombre);
    }

    const delOwner = await rechazosDe(owner);
    assert.equal(delOwner.length, apagadas.length, 'cada intento de Dirección queda en la auditoría');
    assert.ok(delOwner.every(r => r.motivo === 'no_existe_en_instalacion'));

    // Control: con la instalación en modo de varias, el owner sí las alcanza.
    process.env[VARIABLE_MULTICUENTA] = 'encendido';
    for (const ruta of apagadas) assert.equal(await respuesta(owner, 'owner', ruta, cuentaId), 'pasa', `owner multicuenta · ${ruta.nombre}`);
  });

  it('/sesion/yo no anuncia esas funciones a nadie y los chequeos internos tampoco las conceden', async () => {
    const cuentaId = await crearCuenta(pg);
    const owner = await crearDePlataforma('owner', 'Dirección de plataforma');
    const admin = await crearDePlataforma('admin', 'Administración de plataforma');
    const gerente = await crearUsuario(pg, cuentaId, 'Gerente', ['ADMIN']);
    const contextos = [
      contextoPlataforma(cuentaId, owner, 'owner'),
      contextoPlataforma(cuentaId, admin, 'admin'),
      contextoDe(cuentaId, gerente),
    ];
    for (const ctx of contextos) {
      const yo = new Set<string>((await identidad().yo(ctx)).usuario.permisos);
      for (const permiso of PERMISOS_MULTICUENTA) {
        assert.equal(yo.has(permiso), false, `${ctx.actor.rol}: /sesion/yo no anuncia ${permiso}`);
        assert.equal(await puedeEfectivo(db(), ctx, permiso), false, `${ctx.actor.rol}: no puede ${permiso}`);
      }
      // Lo de su institución sigue igual.
      assert.equal(yo.has('ia:gestionar'), true, `${ctx.actor.rol} sigue pudiendo pausar el asistente de su institución`);
    }
    // Lo de plataforma que no cruza instituciones sigue en Dirección: nombrar administradores y ver la institución.
    const delOwner = new Set<string>((await identidad().yo(contextos[0]!)).usuario.permisos);
    for (const permiso of ['cuenta:leer', 'cuenta:editar', 'usuario:otorgar-admin'] as const) assert.ok(delOwner.has(permiso), permiso);
  });

  it('pausar el asistente en todas las instituciones: Dirección recibe 403; pausarlo en la suya sigue disponible', async () => {
    const cuentaId = await crearCuenta(pg);
    const owner = await crearDePlataforma('owner', 'Dirección de plataforma');
    const ctx = contextoPlataforma(cuentaId, owner, 'owner');
    await assert.rejects(
      killSwitchHastaMfa().cortar(ctx, { alcance: 'plataforma', motivo: 'Prueba de la pausa global', confirmo: true }),
      ErrorProhibido,
    );
    await assert.rejects(
      killSwitchHastaMfa().cortar(ctx, { alcance: 'cuenta', motivo: 'Prueba de la pausa propia', confirmo: true }),
      MfaAlcanzado,
      'la pausa de su institución llega al segundo factor',
    );
  });

  it('un corte de toda la plataforma que quedó activo lo reanuda quien pausa el asistente de su institución', async () => {
    const cuentaId = await crearCuenta(pg);
    const owner = await crearDePlataforma('owner', 'Dirección de plataforma');
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
    const crearCorte = async (): Promise<string> => {
      const id = randomUUID();
      await pg.query(
        `INSERT INTO cortes_agente (id, cuenta_id, alcance, motivo, activado_por) VALUES ($1, NULL, 'plataforma', 'Corte anterior', $2)`,
        [id, owner],
      );
      await pg.query(`UPDATE ajustes_plataforma SET bot_pausado_global = true WHERE id = 1`);
      return id;
    };
    const ctx = contextoDe(cuentaId, supervisora);

    // Con varias instituciones, reanudar el de todas exige el permiso global.
    process.env[VARIABLE_MULTICUENTA] = 'encendido';
    const primero = await crearCorte();
    await assert.rejects(killSwitchConMfa().reanudar(ctx, primero, { motivo: 'Se resolvió el incidente', codigo: '000000' }), ErrorProhibido);

    // Con una sola, lo reanuda quien puede pausar el de su institución.
    delete process.env[VARIABLE_MULTICUENTA];
    assert.deepEqual(
      await killSwitchConMfa().reanudar(ctx, primero, { motivo: 'Se resolvió el incidente', codigo: '000000' }),
      { reanudado: true },
    );
    const global = await pg.query<{ bot_pausado_global: boolean }>(`SELECT bot_pausado_global FROM ajustes_plataforma WHERE id = 1`);
    assert.equal(global.rows[0]?.bot_pausado_global, false);
  });
});

//*********************************************//
//****  2. Roles de la institución frente a la plataforma  ****//
//*********************************************//

describe('Ningún rol de la institución alcanza la administración de plataforma', () => {
  it('cada rol de negocio recibe 403 o 404 en todas las rutas de plataforma; nunca pasa', async () => {
    const cuentaId = await crearCuenta(pg);
    assert.ok(ROLES_DE_NEGOCIO.length >= 8, `roles de negocio: ${ROLES_DE_NEGOCIO.join(', ')}`);
    const porRol = await Promise.all(ROLES_DE_NEGOCIO.map(rol => crearUsuario(pg, cuentaId, `Con ${rol}`, [rol])));
    const dePlataforma = rutas().filter(r => (PERMISOS_DE_PLATAFORMA as readonly string[]).includes(r.permiso));
    assert.ok(dePlataforma.length >= 10, `rutas de plataforma: ${dePlataforma.length}`);

    for (const ruta of dePlataforma) {
      const esperado = (PERMISOS_MULTICUENTA as readonly string[]).includes(ruta.permiso) ? 404 : 403;
      for (const persona of porRol) assert.equal(await respuesta(persona, 'user', ruta), esperado, ruta.nombre);
    }
    const rechazos = await rechazosDe(porRol[0]!);
    assert.equal(rechazos.length, dePlataforma.length, 'cada intento queda en la auditoría');
    assert.ok(rechazos.every(r => r.cuenta_id === cuentaId), 'en la cuenta de la persona, que su institución puede revisar');
    assert.deepEqual(
      [...new Set(rechazos.map(r => r.motivo))].sort(),
      ['no_existe_en_instalacion', 'sin_permiso_de_plataforma'],
    );
  });
});

//*********************************************//
//****  3. Una institución no alcanza los datos de otra  ****//
//*********************************************//

describe('Una institución no lee ni modifica los datos de otra', () => {
  it('pedir otra institución por encabezado da 403, también con el rol ADMIN', async () => {
    const propia = await crearCuenta(pg);
    const ajena = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, propia, 'Gerente', ['ADMIN']);
    const listar = rutas().find(r => r.nombre === 'ControladorClientes.listar');
    assert.ok(listar);
    assert.equal(await respuesta(gerente, 'user', listar, ajena), 403);
    assert.equal(await respuesta(gerente, 'user', listar, propia), 'pasa', 'control: su propia institución');
    const rechazos = await rechazosDe(gerente);
    assert.deepEqual(rechazos, [{ cuenta_id: propia, permiso: 'cliente:leer', motivo: 'otra_cuenta' }], 'queda en la auditoría de su institución');
  });

  it('clientes y leads de otra institución: no salen en los listados y abrirlos, editarlos o borrarlos por su id da 404', async () => {
    const propia = await crearCuenta(pg);
    const ajena = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, propia, 'Gerente', ['ADMIN']);
    const ctx = contextoDe(propia, gerente);
    const clientePropio = await crearCliente(pg, propia, { telefono: '+573001110001' });
    const clienteAjeno = await crearCliente(pg, ajena, { nombres: 'Ajena', telefono: '+573001110002' });
    const leadAjeno = await crearLead(pg, ajena);

    const lista = (await crm().listarClientes(ctx, undefined, undefined)).items.map(p => p.id);
    assert.ok(lista.includes(clientePropio));
    assert.equal(lista.includes(clienteAjeno), false);
    assert.equal((await crm().listarLeads(ctx, undefined, undefined)).items.some(l => l.id === leadAjeno), false);

    await assert.rejects(crm().obtenerCliente(ctx, clienteAjeno), ErrorNoEncontrado);
    await assert.rejects(crm().actualizarCliente(ctx, clienteAjeno, { nombres: 'Cambiada' }), ErrorNoEncontrado);
    await assert.rejects(crm().eliminarCliente(ctx, clienteAjeno), ErrorNoEncontrado);
    await assert.rejects(crm().datosFichaLead(ctx, leadAjeno), ErrorNoEncontrado);
    await assert.rejects(crm().eliminarLead(ctx, leadAjeno), ErrorNoEncontrado);

    const siguen = await pg.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM clientes WHERE id = $1 AND nombres_cifrado = 'Ajena') + (SELECT count(*) FROM leads WHERE id = $2) AS n`,
      [clienteAjeno, leadAjeno],
    );
    assert.equal(Number(siguen.rows[0]?.n), 2, 'los registros de la otra institución siguen intactos');
  });

  it('el equipo y la auditoría: el ADMIN y la AUDITORÍA de una institución solo ven lo suyo, aunque pidan otra', async () => {
    const propia = await crearCuenta(pg);
    const ajena = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, propia, 'Gerente', ['ADMIN']);
    const auditora = await crearUsuario(pg, propia, 'Auditora', ['AUDITORIA']);
    const deLaOtra = await crearUsuario(pg, ajena, 'De la otra institución');
    await auditor().registrar({ cuentaId: ajena, actorId: deLaOtra, accion: 'cliente_leido', recurso: 'cliente', recursoId: null, solicitudId: randomUUID() });
    await auditor().registrar({ cuentaId: propia, actorId: gerente, accion: 'cliente_leido', recurso: 'cliente', recursoId: null, solicitudId: randomUUID() });

    const equipo = (await identidad().listar(contextoDe(propia, gerente))).items;
    assert.equal(equipo.some(u => u.id === deLaOtra), false);
    await assert.rejects(identidad().actualizar(contextoDe(propia, gerente), deLaOtra, { nombreCompleto: 'Renombrada' }), ErrorNoEncontrado);

    const registros = (await ajustes().auditoria(contextoDe(propia, auditora), ajena)).items;
    assert.ok(registros.length > 0);
    assert.ok(registros.every(r => r.cuentaId === propia), 'pidiendo la otra institución, solo recibe la suya');
  });

  it('al registrar un pago, una orden, un seguimiento o una llamada no se puede enlazar un registro de otra institución', async () => {
    const propia = await crearCuenta(pg);
    const ajena = await crearCuenta(pg);
    const gerente = await crearUsuario(pg, propia, 'Gerente', ['ADMIN']);
    const ctx = contextoDe(propia, gerente);
    const cliente = await crearCliente(pg, propia, { telefono: '+573001110003' });
    const clienteAjeno = await crearCliente(pg, ajena, { telefono: '+573001110004' });
    const profesionalAjeno = await crearProfesional(pg, ajena, 'Profesional de otra institución');
    const citaAjena = await crearCitaDirecta(pg, { cuentaId: ajena, clienteId: clienteAjeno, profesionalId: profesionalAjeno, inicio: '2026-12-01T15:00:00Z' });
    const servicio = randomUUID();
    await pg.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica) VALUES ($1, $2, 'P-SEP', 'Limpieza', 'general', 'Limpieza')`,
      [servicio, propia],
    );

    // Pago ligado a la cita de otra institución.
    await assert.rejects(
      pagos().crear(ctx, { clienteId: cliente, concepto: 'Abono asesoría', montoCop: 100000, citaId: citaAjena }),
      ErrorNoEncontrado,
    );
    // Orden con el profesional de otra institución.
    await assert.rejects(
      ordenes().crear(ctx, { clienteId: cliente, profesionalId: profesionalAjeno, items: [{ servicioId: servicio }] }),
      ErrorNoEncontrado,
    );
    // Seguimiento con el profesional y el ítem de orden de otra institución.
    await sembrarProtocolos(db() as never, propia);
    const protocolo = (await pg.query<{ id: string }>(`SELECT id FROM protocolos WHERE cuenta_id = $1 AND activo LIMIT 1`, [propia])).rows[0];
    assert.ok(protocolo, 'hay un protocolo activo en la institución');
    await assert.rejects(
      protocolos().instanciar(ctx, { protocoloId: protocolo.id, clienteId: cliente, profesionalId: profesionalAjeno }),
      ErrorNoEncontrado,
    );
    const servicioAjeno = randomUUID();
    await pg.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica) VALUES ($1, $2, 'P-AJ', 'Ajeno', 'general', 'Ajeno')`,
      [servicioAjeno, ajena],
    );
    const ordenAjena = randomUUID();
    const itemAjeno = randomUUID();
    await pg.query(`INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, estado) VALUES ($1, $2, $3, 'borrador')`, [ordenAjena, ajena, clienteAjeno]);
    await pg.query(
      `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, cantidad) VALUES ($1, $2, $3, 'Ajeno', 1)`,
      [itemAjeno, ordenAjena, servicioAjeno],
    );
    await assert.rejects(
      protocolos().instanciar(ctx, { protocoloId: protocolo.id, clienteId: cliente, itemOrdenId: itemAjeno }),
      ErrorNoEncontrado,
    );

    const creados = await pg.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM pagos WHERE cuenta_id = $1) + (SELECT count(*) FROM ordenes_servicio WHERE cuenta_id = $1)
            + (SELECT count(*) FROM instancias_protocolo WHERE cuenta_id = $1) AS n`,
      [propia],
    );
    assert.equal(Number(creados.rows[0]?.n), 0, 'no quedó nada creado a medias');

    // Control: con lo propio, el pago y la orden se crean.
    assert.ok((await pagos().crear(ctx, { clienteId: cliente, concepto: 'Abono asesoría', montoCop: 100000 })).id);
    assert.ok((await ordenes().crear(ctx, { clienteId: cliente, items: [{ servicioId: servicio }] })).id);
  });
});
