import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  ACCIONES_DE_ROL,
  ACCIONES_RESERVADAS,
  AJUSTES_MATRIZ_092,
  AJUSTES_ACCESOS_101,
  AJUSTES_PROMOCIONES_099,
  AJUSTES_PROMOCIONES_102,
  AJUSTES_CAMPANAS_111,
  AJUSTES_PROTOCOLOS_122,
  AJUSTES_CONEXIONES_140,
  AJUSTES_USUARIOS_147,
  AJUSTES_INVENTARIO_166,
  AJUSTES_INVENTARIO_182,
  AJUSTES_CLIENTES_183,
  PERMISOS_099,
  PERMISOS_101,
  PERMISOS_111,
  PERMISOS_122,
  PERMISOS_140,
  PERMISOS_147,
  PERMISOS_166,
  PERMISOS_183,
  FabricaRol,
  MATRIZ_ROLES,
  MODULOS,
  PERMISOS_SIN_MOSTRAR,
  ROLES_DE_CUENTA,
  ROLES_NEGOCIO,
  ROLES_TECNICOS,
  ValidadorUsuario,
  contenidoDelRol,
  permisoParaOtorgar,
  permisosDelRolDeCuenta,
  rolDeCuentaDe,
  type NombreRol,
} from '../src/comun/contratos';
import { ControladorClientes, ControladorPerfil } from '../src/modulos/http/controladores';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { ControladorYaGestionado } from '../src/modulos/ya-gestionado/controlador-ya-gestionado';
import { CasosRoles } from '../src/modulos/identidad/casos-roles';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { GuardiaAcceso, permisosEfectivos } from '../src/nucleo/guardia';
import { PERMISOS_MULTICUENTA } from '../src/nucleo/instalacion';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Una cuenta, un rol (migración 091).
 *
 * - La lista que se ofrece (`ROLES_DE_CUENTA`) cubre los roles de negocio salvo los técnicos, y sus nombres y
 *   descripciones son los de la tabla `roles` tras la 091.
 * - Lo que muestra cada rol sale de la misma fuente que la guardia.
 * - La 091 alinea la matriz la configuración (`AJUSTES_MATRIZ_092`): de las 7 cuentas de producción (forma medida
 * datos inventados) solo la asesora cambia (gana Documentos, ámbito propios); las demás tienen lo
 *   mismo antes y después, y todas lo que dice su rol de cuenta.
 * - AUDITORÍA es de solo lectura: la guardia le niega todo lo que escribe, salvo su sesión y los `@SoloLee()`.
 * - La API acepta exactamente un rol, en el alta y en el cambio de rol; dos o más, 422.
 * - Se siguen respetando las reglas de quién nombra a quién.
 */

const SQL_091 = '';
/** La matriz la configuración: va aparte porque la 091 ya corrió en producción. */
const SQL_092 = '';
const ordenado = (lista: Iterable<string>) => [...new Set(lista)].sort();
/** Lo que la 091 escribió para Gestión del negocio; la 147 lo cambia por el de `ROLES_DE_CUENTA`. */
const DESCRIPCION_GESTION_ANTES_147 =
  'Toda su negocio: todos los módulos, borrar registros, enviar campañas y exportar datos. Cambia el rol de su equipo, pero no crea usuarios.';
/** Lo que la 091 escribió para Supervisión e IA; la 172 lo cambia por el de `ROLES_DE_CUENTA` («la IA», no «el agente»). */
const DESCRIPCIONES_ANTES_172: Record<string, string> = {
  SUPERVISOR: 'Coordina al equipo y al agente: leads, agenda, campañas, pagos y configuración del pipeline.',
  IA: 'Solo el módulo Inteligencia artificial: lo que sabe y dice el agente. Es la cuenta de soporte de ese módulo.',
  // La de Auxiliar de aplicaciones la cambia la 182 (Inventario).
  AUXILIAR: 'Acompaña al cliente, cotiza con precios, arma órdenes y hace el seguimiento.',
};

async function baseSin091(): Promise<PGlite> {
  const pg = await baseNueva();
  const todas = await migracionesDelMigrador();
  const m091 = todas.find(m => m.version === '091');
  assert.ok(m091, 'la 091 está en el migrador');
  assert.equal(m091.sql, SQL_091);
  assert.equal(todas.find(m => m.version === '092')?.sql, SQL_092, 'la 092 está en el migrador');
  await aplicar(pg, todas.filter(m => m.version < '091'));
  return pg;
}

async function plataforma(pg: PGlite, rol: 'admin' | 'owner'): Promise<string> {
  const id = randomUUID();
  await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', $4, NULL)`, [
    id,
    `Plataforma ${rol}`,
    `${id}@prueba.co`,
    rol,
  ]);
  return id;
}

async function rolesDe(pg: PGlite, usuarioId: string): Promise<string[]> {
  const r = await pg.query<{ codigo: string }>(
    `SELECT r.codigo FROM usuario_roles ur JOIN roles r ON r.id = ur.rol_id WHERE ur.usuario_id = $1 ORDER BY r.codigo`,
    [usuarioId],
  );
  return r.rows.map(f => f.codigo);
}

/** Lo que puede hacer una cuenta: sus permisos efectivos (la regla de la guardia) y el ámbito de cada permiso de negocio. */
async function foto(pg: PGlite, usuarioId: string): Promise<{ permisos: string[]; ambitos: string[] }> {
  const fila = (await pg.query<{ rol: NombreRol }>(`SELECT rol FROM usuarios WHERE id = $1`, [usuarioId])).rows[0]!;
  const permisos = await permisosEfectivos(comoBaseDatos(pg) as never, usuarioId, FabricaRol.desde(fila.rol));
  const ambitos = await pg.query<{ a: string }>(
    `SELECT rp.permiso_codigo || ' ' || rp.ambito AS a FROM usuario_roles ur JOIN rol_permisos rp ON rp.rol_id = ur.rol_id WHERE ur.usuario_id = $1`,
    [usuarioId],
  );
  return { permisos: ordenado(permisos), ambitos: ordenado(ambitos.rows.map(f => f.a)) };
}

//*****************************************************//
//****  La lista que se ofrece y lo que muestra     ****//
//*****************************************************//

describe('contratos: la lista de roles de cuenta', () => {
  it('Dirección, Administración y un rol por cada rol de negocio salvo SISTEMA y ETIQUETAS; sin dos «Administración»', () => {
    assert.deepEqual(
      ROLES_DE_CUENTA.map(rol => rol.nombre),
      [
        'Dirección',
        'Administración',
        'Gestión del negocio',
        'Supervisión',
        'Asesor comercial',
        'Profesional',
        'Auxiliar de aplicaciones',
        'Recepción',
        'Auditoría',
        'Inteligencia artificial',
      ],
    );
    const ofrecidos = ROLES_DE_CUENTA.flatMap(rol => (rol.negocio ? [rol.negocio] : []));
    assert.deepEqual(ordenado([...ofrecidos, ...Object.keys(ROLES_TECNICOS)]), ordenado(ROLES_NEGOCIO));
    assert.ok(!ofrecidos.includes('SISTEMA' as never) && !ofrecidos.includes('ETIQUETAS' as never));
    assert.equal(new Set(ROLES_DE_CUENTA.map(rol => rol.nombre)).size, ROLES_DE_CUENTA.length, 'nombres sin repetir');
    for (const rol of ROLES_DE_CUENTA) {
      assert.equal(rol.plataforma === 'user', rol.negocio !== null, `${rol.nombre}: el equipo lleva rol de negocio; Dirección y Administración no`);
    }
  });

  it('cada permiso que trae un rol se ve como módulo o como acción, salvo los de sesión y los sin pantalla', () => {
    const deModulo = new Set<string>(MODULOS.map(modulo => modulo.permiso));
    const deAccion = new Set<string>(ACCIONES_DE_ROL.map(accion => accion.permiso));
    for (const accion of Object.keys(ACCIONES_RESERVADAS)) assert.ok(deAccion.has(accion), `${accion} se muestra`);
    for (const rol of ROLES_DE_CUENTA) {
      for (const permiso of permisosDelRolDeCuenta(rol)) {
        assert.ok(
          deModulo.has(permiso) || deAccion.has(permiso) || PERMISOS_SIN_MOSTRAR.includes(permiso),
          `${rol.nombre}: ${permiso} no se muestra en ningún lado`,
        );
      }
    }
  });

  it('lo que muestra cada rol: muestras de la matriz', () => {
    const de = (codigo: string) => contenidoDelRol(ROLES_DE_CUENTA.find(rol => rol.codigo === codigo)!);
    assert.deepEqual(de('IA'), { modulos: ['Inteligencia artificial'], acciones: [], soloLectura: false });
    assert.ok(de('ADMIN').acciones.includes('Borrar leads') && de('ADMIN').modulos.includes('Exportar datos'));
    // (147): Gestión del negocio gestiona a las personas de SU negocio, con su permiso de negocio; el de
    // plataforma («Crear usuarios», en todos los negocios) no lo tiene.
    assert.ok(!de('ADMIN').acciones.includes('Crear usuarios'), 'Gestión del negocio no tiene el permiso de plataforma');
    assert.ok(de('ADMIN').acciones.includes('Crear, suspender y eliminar a las personas de su negocio'));
    for (const codigo of ['SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'AUDITORIA', 'IA']) {
      assert.ok(!de(codigo).acciones.includes('Crear, suspender y eliminar a las personas de su negocio'), codigo);
    }
    assert.ok(de('admin').acciones.includes('Crear usuarios') && !de('admin').modulos.includes('Exportar datos'));
    assert.ok(de('owner').acciones.includes('Nombrar Dirección'));
    // un solo módulo «Servicios»; administrarlo (con los precios) es una acción, no otro módulo.
    const administrar = 'Crear, editar y borrar servicios, con sus precios';
    assert.ok(MODULOS.every(modulo => modulo.nombre !== 'Catálogo y precios'));
    assert.ok(de('ASESOR').modulos.includes('Servicios') && !de('ASESOR').acciones.includes(administrar));
    assert.ok(de('AUXILIAR').modulos.includes('Servicios') && de('AUXILIAR').acciones.includes(administrar));
    assert.ok(de('ADMIN').acciones.includes(administrar) && !de('RECEPCION').acciones.includes(administrar));
  });

  it('quién nombra a quién: Dirección con otorgar-owner; Administración y los administrativos con otorgar-admin; el resto, nada más', () => {
    const permiso = Object.fromEntries(ROLES_DE_CUENTA.map(rol => [rol.codigo, permisoParaOtorgar(rol)]));
    assert.deepEqual(permiso, {
      owner: 'usuario:otorgar-owner',
      admin: 'usuario:otorgar-admin',
      ADMIN: 'usuario:otorgar-admin',
      SUPERVISOR: 'usuario:otorgar-admin',
      ASESOR: null,
      PROFESIONAL: null,
      AUXILIAR: null,
      RECEPCION: null,
      AUDITORIA: 'usuario:otorgar-admin',
      IA: null,
    });
  });

  it('el alta valida un solo rol: el equipo con exactamente uno; Dirección y Administración sin ninguno', () => {
    const cuentaId = randomUUID();
    const base = { nombreCompleto: 'Persona inventada', email: 'persona@prueba.co', contrasena: 'una-clave-larga-1' };
    const validar = (extra: Record<string, unknown>) => new ValidadorUsuario().validar({ ...base, ...extra });
    assert.equal(validar({ rol: 'user', cuentaId, roles: ['ASESOR'] }).valor?.rolNegocio, 'ASESOR');
    for (const roles of [undefined, [], ['ASESOR', 'RECEPCION'], ['ASESOR', 'ASESOR'], ['SISTEMA'], ['ETIQUETAS'], ['owner'], ['NADA'], 'ASESOR']) {
      const r = validar({ rol: 'user', cuentaId, roles });
      assert.equal(r.valor, null, JSON.stringify(roles));
      assert.ok(r.detalles.some(d => d.campo === 'roles'), JSON.stringify(roles));
    }
    assert.equal(validar({ rol: 'owner' }).valor?.rolNegocio, null);
    assert.equal(validar({ rol: 'admin', roles: [] }).valor?.rolNegocio, null);
    assert.equal(validar({ rol: 'admin', roles: ['AUDITORIA'] }).valor, null);
  });
});

//*****************************************************//
//****  091 con las cuentas de producción           ****//
//*****************************************************//



describe('172 · la base completa dice lo mismo que contratos', () => {

});

describe('091 aborta y no aplica nada', () => {

});

//*****************************************************//
//****  La API: exactamente un rol                  ****//
//*****************************************************//

describe('API: una cuenta, un rol', () => {
  let pg: PGlite;
  let cuentaId: string;
  let owner: string;
  let admin: string;
  const db = () => baseConTransaccion(pg);
  const auditor = () => new Auditor(db() as never);
  const roles = () => new CasosRoles(db() as never, auditor());
  const identidad = () => new CasosIdentidad(db() as never, { hash: async (t: string) => t } as never, {} as never, auditor(), {} as never);
  const ctxOwner = () => contextoDe(cuentaId, owner, 'owner');
  const ctxAdmin = () => contextoDe(cuentaId, admin, 'admin');
  const es422 = (error: unknown) => error instanceof ErrorValidacion && error.estadoHttp === 422;
  let n = 0;
  const alta = (extra: Record<string, unknown>) => ({
    nombreCompleto: 'Persona inventada',
    email: `persona${++n}@prueba.co`,
    contrasena: 'una-clave-larga-1',
    ...extra,
  });

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    owner = await plataforma(pg, 'owner');
    admin = await plataforma(pg, 'admin');
  });

  after(async () => {
    await pg?.close();
  });

  it('el alta guarda la persona con su único rol, en el mismo paso', async () => {
    const creada = await identidad().crear(ctxAdmin(), alta({ rol: 'user', cuentaId, roles: ['ASESOR'] }));
    assert.equal(creada.rolNegocio, 'ASESOR');
    assert.deepEqual(await rolesDe(pg, creada.id), ['ASESOR']);
    const lista = await identidad().listar(ctxAdmin());
    assert.equal(lista.items.find(u => u.id === creada.id)?.rolNegocio, 'ASESOR');
  });

  it('el alta con dos roles, sin rol o con uno técnico: 422 y no se crea nadie', async () => {
    for (const roles of [['ASESOR', 'RECEPCION'], [], ['SISTEMA']]) {
      const pedido = alta({ rol: 'user', cuentaId, roles });
      await assert.rejects(identidad().crear(ctxOwner(), pedido), es422, JSON.stringify(roles));
      const hay = await pg.query(`SELECT 1 FROM usuarios WHERE email = $1`, [pedido.email]);
      assert.equal(hay.rows.length, 0);
    }
  });

  it('un admin no crea Dirección, Administración ni los roles administrativos del equipo; el owner sí', async () => {
    await assert.rejects(identidad().crear(ctxAdmin(), alta({ rol: 'owner' })), ErrorProhibido);
    await assert.rejects(identidad().crear(ctxAdmin(), alta({ rol: 'admin' })), ErrorProhibido);
    for (const codigo of ['ADMIN', 'SUPERVISOR', 'AUDITORIA']) {
      await assert.rejects(identidad().crear(ctxAdmin(), alta({ rol: 'user', cuentaId, roles: [codigo] })), ErrorProhibido, codigo);
    }
    const nuevoAdmin = await identidad().crear(ctxOwner(), alta({ rol: 'admin' }));
    assert.deepEqual(await rolesDe(pg, nuevoAdmin.id), []);
    const supervisora = await identidad().crear(ctxOwner(), alta({ rol: 'user', cuentaId, roles: ['SUPERVISOR'] }));
    assert.deepEqual(await rolesDe(pg, supervisora.id), ['SUPERVISOR']);
  });

  it('cambiar el rol: se envía uno y sustituye al anterior', async () => {
    const persona = await crearUsuario(pg, cuentaId, 'Recepcionista', ['RECEPCION']);
    assert.deepEqual(await roles().asignar(ctxAdmin(), persona, { roles: ['ASESOR'] }), { roles: ['ASESOR'] });
    assert.deepEqual(await rolesDe(pg, persona), ['ASESOR']);
  });

  it('cambiar el rol con dos o más, ninguno o uno que no se ofrece: 422 y no cambia nada', async () => {
    const persona = await crearUsuario(pg, cuentaId, 'Profesional', ['PROFESIONAL']);
    for (const lista of [['ASESOR', 'RECEPCION'], ['ASESOR', 'RECEPCION', 'IA'], [], ['SISTEMA'], ['ETIQUETAS'], ['admin']]) {
      await assert.rejects(roles().asignar(ctxOwner(), persona, { roles: lista }), es422, JSON.stringify(lista));
    }
    assert.deepEqual(await rolesDe(pg, persona), ['PROFESIONAL']);
  });

  it('Dirección y Administración no llevan rol de negocio', async () => {
    const otroAdmin = await plataforma(pg, 'admin');
    await assert.rejects(roles().asignar(ctxOwner(), otroAdmin, { roles: ['AUDITORIA'] }), es422);
    assert.deepEqual(await rolesDe(pg, otroAdmin), []);
  });

  it('pasar a alguien del equipo a Administración le quita su rol de negocio', async () => {
    const persona = await crearUsuario(pg, cuentaId, 'Asesora que sube', ['ASESOR']);
    await identidad().actualizar(ctxOwner(), persona, { rol: 'admin' });
    assert.deepEqual(await rolesDe(pg, persona), []);
  });

  it('un admin no da ni quita un rol administrativo; el owner sí', async () => {
    const persona = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    await assert.rejects(roles().asignar(ctxAdmin(), persona, { roles: ['SUPERVISOR'] }), ErrorProhibido);
    assert.deepEqual(await roles().asignar(ctxOwner(), persona, { roles: ['SUPERVISOR'] }), { roles: ['SUPERVISOR'] });
    await assert.rejects(roles().asignar(ctxAdmin(), persona, { roles: ['ASESOR'] }), ErrorProhibido, 'quitar Supervisión');
    assert.deepEqual(await rolesDe(pg, persona), ['SUPERVISOR']);
  });
});

//*****************************************************//
//****  Auditoría: solo lectura  ****//
//*****************************************************//

describe('AUDITORÍA ve sus módulos y no escribe nada', () => {
  let pg: PGlite;
  let cuentaId: string;
  let auditora: string;
  let asesora: string;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
    auditora = await crearUsuario(pg, cuentaId, 'Auditora', ['AUDITORIA']);
    asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
  });

  after(async () => {
    await pg?.close();
  });

  /** La guardia real ante `metodo` en el manejador `nombre` de `clase`: true si deja pasar, false si 403. */
  async function pasa(usuarioId: string, clase: Function, nombre: string, metodo: string): Promise<boolean> {
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: () => ({ sub: usuarioId, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    const peticion = { method: metodo, header: (h: string) => (h === 'authorization' ? 'Bearer t' : undefined) };
    const contexto = {
      getHandler: () => (clase.prototype as Record<string, unknown>)[nombre],
      getClass: () => clase,
      switchToHttp: () => ({ getRequest: () => peticion }),
    };
    try {
      return await guardia.canActivate(contexto as never);
    } catch (error) {
      if (error instanceof ErrorProhibido) return false;
      throw error;
    }
  }

  it('lee Clientes, pero no crea ni edita; la asesora sí escribe', async () => {
    assert.equal(await pasa(auditora, ControladorClientes, 'listar', 'GET'), true);
    assert.equal(await pasa(auditora, ControladorClientes, 'crear', 'POST'), false);
    assert.equal(await pasa(auditora, ControladorClientes, 'actualizar', 'PATCH'), false);
    assert.equal(await pasa(asesora, ControladorClientes, 'crear', 'POST'), true);
  });

  it('su sesión sí: cambiar la contraseña; y un POST que solo consulta (`@SoloLee`), la exportación de «ya gestionados»', async () => {
    assert.equal(await pasa(auditora, ControladorPerfil, 'contrasena', 'POST'), true);
    assert.equal(await pasa(auditora, ControladorYaGestionado, 'exportar', 'POST'), true);
  });

  it('/sesion/yo dice que es de solo lectura; a la asesora, no', async () => {
    const identidad = new CasosIdentidad(comoBaseDatos(pg) as never, {} as never, {} as never, {} as never, {} as never);
    assert.equal((await identidad.yo(contextoDe(cuentaId, auditora))).usuario.soloLectura, true);
    assert.equal((await identidad.yo(contextoDe(cuentaId, asesora))).usuario.soloLectura, false);
  });

  it('/sesion/yo trae su rol de negocio: el menú dice «Auditoría» o «Asesor…», no «Equipo»', async () => {
    const identidad = new CasosIdentidad(comoBaseDatos(pg) as never, {} as never, {} as never, {} as never, {} as never);
    assert.equal((await identidad.yo(contextoDe(cuentaId, auditora))).usuario.rolNegocio, 'AUDITORIA');
    assert.equal((await identidad.yo(contextoDe(cuentaId, asesora))).usuario.rolNegocio, 'ASESOR');
  });

  it('en el panel, su tarjeta no ofrece acciones y dice que solo consulta', () => {
    const contenido = contenidoDelRol(ROLES_DE_CUENTA.find(rol => rol.codigo === 'AUDITORIA')!);
    assert.equal(contenido.soloLectura, true);
    assert.deepEqual(contenido.acciones, []);
    assert.ok(contenido.modulos.includes('Clientes') && !contenido.modulos.includes('Órdenes'));
  });
});
