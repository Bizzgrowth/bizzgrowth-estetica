import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Module, RequestMethod, type INestApplication, type LoggerService } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  ACCIONES_DE_ROL,
  ACCIONES_RESERVADAS,
  MATRIZ_ROLES,
  MODULOS,
  ROLES_NEGOCIO,
  type CodigoPermiso,
} from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import {
  ControladorCargaCatalogoAgente,
  ControladorCatalogoAgenteInterno,
  ControladorCatalogoAgentePanel,
} from '../src/modulos/catalogo-agente/controlador-catalogo-agente';
import { CasosCatalogoAgente } from '../src/modulos/catalogo-agente/casos-catalogo-agente';
import { ConfiguracionCargaCatalogo, GuardiaCargaCatalogo } from '../src/modulos/catalogo-agente/guardia-carga';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { ControladorServicios, ControladorRouting } from '../src/modulos/http/controladores';
import { CasosPrecios } from '../src/modulos/precios/casos-precios';
import { ControladorPreciosServicio } from '../src/modulos/precios/controlador-precios';
import { CasosRouting } from '../src/modulos/scoring/casos-routing';
import { TrabajosSla } from '../src/modulos/scoring/trabajos-sla';
import { Auditor } from '../src/nucleo/auditor';
import { Configuracion } from '../src/nucleo/configuracion';
import { PERMISO, PERMISOS_ACEPTADOS, PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso, puedeEfectivo } from '../src/nucleo/guardia';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import { Tokens } from '../src/nucleo/tokens';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearProfesional, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * un solo módulo «Servicios». «Catálogo y precios» deja de ser un módulo y
 * `servicio:administrar` pasa a acción reservada de «Servicios». Aquí: el contrato de permisos, cada ruta con
 * su permiso, la auditoría de cada cambio, quién atiende cada servicio (de la matriz, sin copiarla), la 119 y que el
 * asistente de IA solo lee (ni su token, ni su rol, ni su cuenta de servicio escriben servicios ni precios).
 * Datos inventados.
 */

const RAIZ = join(process.cwd(), '..');
const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

interface RutaApi {
  clase: string;
  metodo: string;
  ruta: string;
  aceptados: CodigoPermiso[];
  publico: boolean;
  guardas: unknown[];
}

/** Todas las rutas de `AppModule`, con su método, permisos, si son públicas y sus guardias de clase. */
function rutasDeLaApi(): RutaApi[] {
  const controladores = (Reflect.getMetadata('controllers', AppModule) ?? []) as (new (...args: never[]) => object)[];
  const salida: RutaApi[] = [];
  for (const controlador of controladores) {
    const base = String(Reflect.getMetadata('path', controlador) ?? '');
    const publicoClase = Reflect.getMetadata(PUBLICO, controlador) === true;
    const guardas = (Reflect.getMetadata('__guards__', controlador) ?? []) as unknown[];
    for (const nombre of Object.getOwnPropertyNames(controlador.prototype)) {
      const manejador = (controlador.prototype as Record<string, unknown>)[nombre];
      if (nombre === 'constructor' || typeof manejador !== 'function') continue;
      const metodo = Reflect.getMetadata('method', manejador) as RequestMethod | undefined;
      if (metodo === undefined) continue;
      const permiso = Reflect.getMetadata(PERMISO, manejador) as CodigoPermiso | undefined;
      const aceptados = (Reflect.getMetadata(PERMISOS_ACEPTADOS, manejador) ?? (permiso ? [permiso] : [])) as CodigoPermiso[];
      const sub = String(Reflect.getMetadata('path', manejador) ?? '');
      salida.push({
        clase: controlador.name,
        metodo: RequestMethod[metodo],
        ruta: `/${base}/${sub}`.replace(/\/+/g, '/').replace(/\/$/, ''),
        aceptados,
        publico: publicoClase || Reflect.getMetadata(PUBLICO, manejador) === true,
        guardas: [...guardas, ...((Reflect.getMetadata('__guards__', manejador) ?? []) as unknown[])],
      });
    }
  }
  return salida;
}

function archivos(carpeta: string): string[] {
  return readdirSync(carpeta).flatMap(nombre => {
    const ruta = join(carpeta, nombre);
    return statSync(ruta).isDirectory() ? archivos(ruta) : /\.ts$/.test(nombre) ? [ruta] : [];
  });
}

/** Lo que escribe servicios, sus precios, la ficha del asistente o quién los atiende. */
const ESCRIBE_CATALOGO =
  /(INSERT INTO|UPDATE|DELETE FROM)\s+(servicios|precios_servicio\w*|servicio_ficha_agente|matriz_routing)\b|guardarServicio|eliminarServicio|guardarFicha|asignarMatriz|cargarServicio|CasosPrecios/;

describe('el contrato de permisos', () => {
  it('«Catálogo y precios» ya no es un módulo; administrar es la acción reservada de «Servicios»', () => {
    assert.ok(MODULOS.every(m => m.nombre !== 'Catálogo y precios' && m.permiso !== 'servicio:administrar'));
    assert.deepEqual(MODULOS.filter(m => m.permiso === 'servicio:leer').map(m => [m.nombre, m.ruta]), [['Servicios', '/panel/servicios']]);
    assert.equal(ACCIONES_RESERVADAS['servicio:administrar'], 'servicio:leer');
    assert.ok(ACCIONES_DE_ROL.some(a => a.permiso === 'servicio:administrar'));
  });

  it('nadie gana ni pierde: administran ADMIN y AUXILIAR, que también ven el módulo; los precios no van a nadie más', () => {
    const administran = ROLES_NEGOCIO.filter(r => 'servicio:administrar' in MATRIZ_ROLES[r]);
    assert.deepEqual(administran, ['ADMIN', 'AUXILIAR']);
    for (const rol of administran) assert.ok('servicio:leer' in MATRIZ_ROLES[rol], `${rol} administra sin ver el módulo`);
    assert.deepEqual(
      ROLES_NEGOCIO.filter(r => 'servicio:leer' in MATRIZ_ROLES[r]),
      ['ADMIN', 'SUPERVISOR', 'ASESOR', 'PROFESIONAL', 'AUXILIAR', 'RECEPCION', 'SISTEMA'],
    );
  });

  it('el rol «Inteligencia artificial» no tiene nada de Servicios; la cuenta de servicio (SISTEMA), solo verlo', () => {
    const delRol = (rol: 'IA' | 'SISTEMA') => Object.keys(MATRIZ_ROLES[rol]).filter(p => p.startsWith('servicio:'));
    assert.deepEqual(delRol('IA'), []);
    assert.deepEqual(delRol('SISTEMA'), ['servicio:leer']);
  });
});

describe('cada ruta con su permiso', () => {
  const rutas = rutasDeLaApi();
  const de = (clase: string) => rutas.filter(r => r.clase === clase);

  it('ver el catálogo, la ficha y quién lo atiende pide «Servicios»; escribir y los precios, administrarlo', () => {
    const permisos = Object.fromEntries(
      [...de('ControladorServicios'), ...de('ControladorCatalogoAgentePanel').filter(r => r.ruta.includes('servicios'))].map(r => [
        `${r.metodo} ${r.ruta}`,
        r.aceptados,
      ]),
    );
    assert.deepEqual(permisos, {
      'GET /servicios': ['servicio:leer'],
      'GET /servicios/:id/profesionales': ['servicio:leer'],
      'GET /servicios/catalogo': ['servicio:administrar'],
      'POST /servicios': ['servicio:administrar'],
      'POST /servicios/categorias/renombrar': ['servicio:administrar'],
      'PATCH /servicios/:id': ['servicio:administrar'],
      'DELETE /servicios/:id': ['servicio:administrar'],
      'PATCH /servicios/:id/alto-valor': ['servicio:administrar'],
      'GET /catalogo-agente/servicios/:id/ficha': ['servicio:leer'],
      'PUT /catalogo-agente/servicios/:id/ficha': ['servicio:administrar'],
    });
    for (const r of de('ControladorPreciosServicio')) assert.deepEqual(r.aceptados, ['servicio:administrar'], `${r.metodo} ${r.ruta}`);
    assert.ok(de('ControladorPreciosServicio').length >= 6);
  });

  it('ninguna ruta que escribe servicios o precios es pública, interna ni acepta otro permiso', () => {
    const escriben = rutas.filter(r => r.metodo !== 'GET' && /^\/(servicios|precios-servicio|catalogo-agente\/servicios)/.test(r.ruta));
    assert.ok(escriben.length >= 8, `se leyeron ${escriben.length}`);
    for (const r of escriben) {
      assert.equal(r.publico, false, r.ruta);
      assert.deepEqual(r.guardas, [], `${r.ruta} no usa la guardia de servicio`);
      assert.deepEqual(r.aceptados, ['servicio:administrar'], r.ruta);
    }
  });
});

describe('el asistente de IA solo lee', () => {
  const rutas = rutasDeLaApi();

  it('con el token de servicio no hay ninguna ruta que escriba servicios, precios, su ficha o quién los atiende', () => {
    const delAgente = rutas.filter(r => r.guardas.includes(GuardiaServicio));
    assert.ok(delAgente.length > 20, `se leyeron ${delAgente.length}`);
    for (const r of delAgente) {
      assert.ok(r.ruta.startsWith('/interno/'), `${r.ruta}: el token de servicio solo abre /interno`);
      if (r.metodo !== 'GET') assert.doesNotMatch(r.ruta, /servicio|precio|catalogo|routing|matriz|profesionales/, `${r.metodo} ${r.ruta}`);
    }
    // Lo que el agente lee del catálogo, solo con GET.
    const catalogo = delAgente.filter(r => /catalogo|servicios|profesionales/.test(r.ruta));
    assert.ok(catalogo.length >= 4);
    for (const r of catalogo) assert.equal(r.metodo, 'GET', r.ruta);
  });

  it('el código que atiende al agente no escribe el catálogo: módulo IA, agenda de la IA, promociones e interno', () => {
    const carpetas = ['backend/src/modulos/modulo-ia', 'backend/src/modulos/agenda-ia', 'backend/src/modulos/promociones', 'backend/src/modulos/interno'];
    const culpables = carpetas.flatMap(c => archivos(join(RAIZ, c))).filter(a => ESCRIBE_CATALOGO.test(readFileSync(a, 'utf8')));
    assert.deepEqual(culpables.map(a => relative(RAIZ, a)), []);
    // El controlador del catálogo para el agente solo tiene GET.
    for (const nombre of Object.getOwnPropertyNames(ControladorCatalogoAgenteInterno.prototype).filter(n => n !== 'constructor')) {
      assert.equal(Reflect.getMetadata('method', (ControladorCatalogoAgenteInterno.prototype as never)[nombre]), RequestMethod.GET, nombre);
    }
  });

  it('el agente no tiene herramienta ni llamada que escriba servicios o precios: solo usa /api/interno/agente', () => {
    // Ninguna ruta del panel que escribe el catálogo, ni la credencial de la carga, aparece en el agente.
    const fuentes = archivos(join(RAIZ, 'agente-ia/src'));
    const prohibido = /precios-servicio|catalogo-agente\/(carga|servicios)|routing\/matriz|\/api\/servicios|CRM_TOKEN_CARGA_CATALOGO|interno\/catalogo-agente/;
    assert.deepEqual(fuentes.filter(a => prohibido.test(readFileSync(a, 'utf8'))).map(a => relative(RAIZ, a)), []);
    // Todo lo que pide al CRM cuelga de `crm.url`, la API interna del agente (`…/api/interno/agente`), cuyas rutas
    // revisa la prueba anterior: ninguna escribe el catálogo.
    assert.match(readFileSync(join(RAIZ, 'agente-ia/src/nucleo/configuracion.ts'), 'utf8'), /API interna del CRM: `http:\/\/crm-api:4000\/api\/interno\/agente`/);
    const crm = readFileSync(join(RAIZ, 'agente-ia/src/integraciones/crm.ts'), 'utf8');
    const bases = [...crm.matchAll(/`\$\{([\w.]+)\}\//g)].map(m => m[1]);
    assert.ok(bases.length > 10, `se leyeron ${bases.length}`);
    assert.deepEqual([...new Set(bases)], ['this.configuracion.crm.url']);
  });

  it('la carga del catálogo no acepta el token del agente, ni aunque alguien ponga el mismo valor en las dos variables', () => {
    const previos = { carga: process.env.CRM_TOKEN_CARGA_CATALOGO, agente: process.env.AGENTE_TOKEN_SERVICIO };
    const igual = 'mismo-valor-en-las-dos-variables-de-prueba-0001';
    try {
      process.env.CRM_TOKEN_CARGA_CATALOGO = igual;
      process.env.AGENTE_TOKEN_SERVICIO = igual;
      assert.equal(new ConfiguracionCargaCatalogo().token, null, 'con el mismo valor la carga queda apagada');
      const guardia = new GuardiaCargaCatalogo(new ConfiguracionCargaCatalogo());
      const peticion = { switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: `Bearer ${igual}` } }) }) } as never;
      assert.throws(() => guardia.canActivate(peticion), /no está habilitada/);
      process.env.AGENTE_TOKEN_SERVICIO = 'otro-valor-para-el-agente-de-prueba-000000001';
      assert.equal(new ConfiguracionCargaCatalogo().token, igual, 'con valores distintos la carga funciona como siempre');
    } finally {
      for (const [clave, valor] of [['CRM_TOKEN_CARGA_CATALOGO', previos.carga], ['AGENTE_TOKEN_SERVICIO', previos.agente]] as const) {
        if (valor === undefined) delete process.env[clave];
        else process.env[clave] = valor;
      }
    }
  });
});

describe('con la base: roles, auditoría, quién atiende y la 119', () => {
  let pg: PGlite;
  let cuentaId: string;
  const db = () => comoBaseDatos(pg) as never;

  before(async () => {
    pg = await baseNueva();
    await aplicar(pg, await migracionesDelMigrador());
    cuentaId = await crearCuenta(pg);
  });
  after(async () => {
    await pg?.close();
  });

  it('IA y la cuenta de servicio no administran; IA ni siquiera abre el módulo; ADMIN y AUXILIAR sí administran', async () => {
    const puede = async (rol: string, permiso: CodigoPermiso) =>
      puedeEfectivo(db(), contextoDe(cuentaId, await crearUsuario(pg, cuentaId, `Con ${rol}`, [rol])), permiso);
    assert.equal(await puede('IA', 'servicio:administrar'), false);
    assert.equal(await puede('IA', 'servicio:leer'), false);
    assert.equal(await puede('SISTEMA', 'servicio:administrar'), false);
    assert.equal(await puede('SISTEMA', 'servicio:leer'), true);
    assert.equal(await puede('RECEPCION', 'servicio:administrar'), false);
    assert.equal(await puede('ADMIN', 'servicio:administrar'), true);
    assert.equal(await puede('AUXILIAR', 'servicio:administrar'), true);
  });



  it('crear, editar y borrar quedan en la auditoría, con quién y qué cambió, sin el valor del precio', async () => {
    const base = baseConTransaccion(pg);
    const crm = new CasosCrm(base as never, cifradorTransparente as never, null as never, new Auditor(base as never));
    const admin = await crearUsuario(pg, cuentaId, 'Administradora inventada', ['ADMIN']);
    const ctx = contextoDe(cuentaId, admin);
    const cuerpo = { nombre: 'Servicio H inventado', categoria: 'General', descripcionPublica: 'Renueva la piel del rostro.', precioReferenciaCop: 321000, requiereAsesoria: true, activo: true };
    const creado = await crm.guardarServicio(ctx, cuerpo);
    await crm.guardarServicio(ctx, { ...cuerpo, nombre: 'Servicio H inventado suave', precioReferenciaCop: 333000 }, creado.id);
    await crm.eliminarServicio(ctx, creado.id);
    const eventos = await pg.query<{ accion: string; actor_id: string; antes: Record<string, unknown> | null; despues: Record<string, unknown> | null }>(
      `SELECT accion, actor_id, antes, despues FROM auditoria WHERE recurso = 'servicio' AND recurso_id = $1 ORDER BY ocurrido_en, id`,
      [creado.id],
    );
    assert.deepEqual(eventos.rows.map(e => e.accion).sort(), ['servicio_actualizado', 'servicio_creado', 'servicio_eliminado']);
    for (const e of eventos.rows) assert.equal(e.actor_id, admin, e.accion);
    const editado = eventos.rows.find(e => e.accion === 'servicio_actualizado')!;
    assert.equal(editado.antes?.servicio, 'Servicio H inventado');
    assert.equal(editado.despues?.servicio, 'Servicio H inventado suave');
    assert.equal(editado.despues?.precioReferenciaCambio, true);
    assert.equal(eventos.rows.find(e => e.accion === 'servicio_eliminado')!.antes?.servicio, 'Servicio H inventado suave');
    assert.doesNotMatch(JSON.stringify(eventos.rows), /321000|333000/, 'la auditoría no lleva el valor del precio');
  });

  it('la asesoría tiene un solo precio: el de «Inteligencia artificial › Asesoría»; cambiarlo aquí lo cambia allá', async () => {
    const base = baseConTransaccion(pg);
    const crm = new CasosCrm(base as never, cifradorTransparente as never, null as never, new Auditor(base as never));
    const admin = await crearUsuario(pg, cuentaId, 'Administradora de la asesoría', ['ADMIN']);
    const ctx = contextoDe(cuentaId, admin);
    await pg.query(`UPDATE ajustes_cuenta SET costo_asesoria_cop = 300000 WHERE cuenta_id = $1`, [cuentaId]);
    const val = await crm.guardarServicio(ctx, { nombre: 'Asesoría', categoria: 'consulta', descripcionPublica: 'Asesoría médica previa.', precioReferenciaCop: 0, requiereAsesoria: false, activo: true });
    // Al crearla con 0 no se toca el precio de la IA: la toma (la fila y la lista), con la marca.
    assert.equal((await pg.query<{ c: number }>(`SELECT precio_referencia_cop AS c FROM servicios WHERE id = $1`, [val.id])).rows[0]!.c, 300000);
    const lista = (await crm.listarServicios(ctx, true)).items.find(p => p.id === val.id)!;
    assert.equal(lista.precioReferenciaCop, 300000);
    assert.equal(lista.esAsesoria, true);
    assert.equal(lista.categoria, 'Consulta', 'con la primera letra en mayúscula');
    // Quien no ve precios no recibe ninguno, ni el de la asesoría.
    assert.equal((await crm.listarServicios(ctx, false)).items.find(p => p.id === val.id)!.precioReferenciaCop, undefined);
    // Cambiarlo en Servicios cambia el de la IA (y la fila que copian las órdenes).
    await crm.guardarServicio(ctx, { nombre: 'Asesoría', categoria: 'Consulta', descripcionPublica: 'Asesoría médica previa.', precioReferenciaCop: 350000, requiereAsesoria: false, activo: true }, val.id);
    assert.equal((await pg.query<{ c: number }>(`SELECT costo_asesoria_cop AS c FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId])).rows[0]!.c, 350000);
    assert.equal((await pg.query<{ c: number }>(`SELECT precio_referencia_cop AS c FROM servicios WHERE id = $1`, [val.id])).rows[0]!.c, 350000);
    // Cambiarlo en «Inteligencia artificial › Asesoría» (el dueño) deja la fila igual: lo hace la base (196).
    await pg.query(`UPDATE ajustes_cuenta SET costo_asesoria_cop = 280000 WHERE cuenta_id = $1`, [cuentaId]);
    assert.equal((await pg.query<{ c: number }>(`SELECT precio_referencia_cop AS c FROM servicios WHERE id = $1`, [val.id])).rows[0]!.c, 280000);
    assert.equal((await crm.listarServicios(ctx, true)).items.find(p => p.id === val.id)!.precioReferenciaCop, 280000);
    // Otro servicio con precio 0 sigue en 0 («Sin precio» en el panel) y no toca el de la IA.
    const otro = await crm.guardarServicio(ctx, { nombre: 'Hilos inventados', categoria: 'General', descripcionPublica: 'Servicio B.', precioReferenciaCop: 0, requiereAsesoria: true, activo: true });
    assert.equal(otro.precioReferenciaCop, 0);
    assert.equal(otro.esAsesoria, undefined);
  });

  it('las categorías no se repiten por escribirlas distinto, y se pueden renombrar o unir (queda en la auditoría)', async () => {
    const base = baseConTransaccion(pg);
    const crm = new CasosCrm(base as never, cifradorTransparente as never, null as never, new Auditor(base as never));
    const admin = await crearUsuario(pg, cuentaId, 'Administradora de categorías', ['ADMIN']);
    const ctx = contextoDe(cuentaId, admin);
    const cuerpo = (nombre: string, categoria: string) => ({ nombre, categoria, descripcionPublica: 'Inventado.', precioReferenciaCop: 0, requiereAsesoria: true, activo: true });
    const a = await crm.guardarServicio(ctx, cuerpo('Servicio I inventado', 'Spa y corporal'));
    const b = await crm.guardarServicio(ctx, cuerpo('Masaje inventado', 'spa y CORPORAL '));
    assert.equal(b.categoria, 'Spa y corporal', 'toma la escritura que ya existe');
    const c = await crm.guardarServicio(ctx, cuerpo('Drenaje inventado', 'corporal'));
    assert.equal(c.categoria, 'Corporal', 'una nueva, con la primera letra en mayúscula');
    const r = await crm.renombrarCategoria(ctx, { de: 'CORPORAL', a: 'spa y corporal' });
    assert.deepEqual(r, { cambiados: 1, categoria: 'Spa y corporal' });
    const categorias = (await crm.listarServicios(ctx, true)).items.filter(p => [a.id, b.id, c.id].includes(p.id)).map(p => p.categoria);
    assert.deepEqual([...new Set(categorias)], ['Spa y corporal']);
    assert.equal((await pg.query(`SELECT 1 FROM auditoria WHERE accion = 'servicios_categoria_renombrada' AND cuenta_id = $1`, [cuentaId])).rows.length, 1);
    await assert.rejects(crm.renombrarCategoria(ctx, { de: 'No existe', a: 'Otra' }), /No encontramos esa categoría/);
    await assert.rejects(crm.renombrarCategoria(ctx, { de: 'Spa y corporal', a: 'x' }), /Revisa la categoría/);
  });

  it('quién atiende un servicio sale de la matriz de Asignación y calificación, en su orden, también si está inactivo', async () => {
    const base = baseConTransaccion(pg);
    const routing = new CasosRouting(base as never, cifradorTransparente as never, new Auditor(base as never));
    const servicioId = randomUUID();
    await pg.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, activo) VALUES ($1, $2, 'INV1', 'Servicio I inventado', 'General', 'Servicio I inventado para pruebas.', false)`,
      [servicioId, cuentaId],
    );
    const ana = await crearProfesional(pg, cuentaId, 'Ana Inventada');
    const bea = await crearProfesional(pg, cuentaId, 'Bea Inventada');
    const admin = await crearUsuario(pg, cuentaId, 'Admin de la matriz', ['ADMIN']);
    const ctx = contextoDe(cuentaId, admin);
    assert.deepEqual((await routing.profesionalesDe(ctx, servicioId)).profesionales, []);
    await routing.asignarMatriz(ctx, { servicioId, profesionales: [bea, ana] });
    const fila = await routing.profesionalesDe(ctx, servicioId);
    assert.equal(fila.servicio, 'Servicio I inventado');
    assert.deepEqual(fila.profesionales.map(e => [e.profesionalId, e.prioridad]), [[bea, 1], [ana, 2]]);
    // La matriz completa sigue igual: solo servicios activos.
    assert.ok(!(await routing.matriz(ctx)).items.some(i => i.servicioId === servicioId));
    // De otra cuenta, no existe.
    const otra = await crearCuenta(pg);
    await assert.rejects(routing.profesionalesDe(contextoDe(otra, admin), servicioId), /No encontramos ese servicio/);
  });
});

describe('por HTTP: el token del agente no es una sesión', () => {
  const TOKEN_AGENTE = 'token-de-servicio-de-prueba-servicios-0001';
  const llamadas: string[] = [];
  let app: INestApplication;
  let url: string;

  /** Un caso de uso que anota cualquier llamada: si el agente llegara a escribir, quedaría aquí. */
  const espia = (nombre: string) =>
    new Proxy(
      {},
      {
        // Ni `then` (Nest lo esperaría como una promesa) ni los ganchos del ciclo de vida: solo los casos de uso.
        get: (_o, metodo) =>
          typeof metodo !== 'string' || metodo === 'then' || /^(on|before)[A-Z]/.test(metodo) || metodo === 'constructor'
            ? undefined
            : (...args: unknown[]) => {
                llamadas.push(`${nombre}.${metodo}`);
                return { args };
              },
      },
    );

  before(async () => {
    // Bajo tsx no se emiten los tipos de los constructores (ver agenda-ia-http.test.ts).
    Reflect.defineMetadata('design:paramtypes', [Configuracion], GuardiaServicio);
    Reflect.defineMetadata('design:paramtypes', [CasosCrm, CasosRouting], ControladorServicios);
    Reflect.defineMetadata('design:paramtypes', [CasosRouting, TrabajosSla], ControladorRouting);
    const tokens = new Tokens({ jwtSecreto: 'secreto-de-prueba-de-servicios-unico-0001' } as never);
    const guardia = new GuardiaAcceso(new Reflector(), tokens, { query: async () => ({ rows: [], rowCount: 0 }) } as never);
    @Module({
      controllers: [
        ControladorServicios,
        ControladorPreciosServicio,
        ControladorCatalogoAgentePanel,
        ControladorCatalogoAgenteInterno,
        ControladorCargaCatalogoAgente,
        ControladorRouting,
      ],
      providers: [
        { provide: CasosCrm, useValue: espia('crm') },
        { provide: CasosRouting, useValue: espia('routing') },
        { provide: TrabajosSla, useValue: espia('sla') },
        { provide: CasosPrecios, useValue: espia('precios') },
        { provide: CasosCatalogoAgente, useValue: espia('catalogo') },
        { provide: Configuracion, useValue: { agenteTokenServicio: TOKEN_AGENTE } },
        { provide: ConfiguracionCargaCatalogo, useValue: { token: 'token-de-carga-de-prueba-servicios-000001' } },
        GuardiaServicio,
        GuardiaCargaCatalogo,
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    url = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  after(async () => {
    await app?.close();
  });

  it('crear, editar, borrar, precios, ficha, matriz y carga responden 401 con el token del agente y no llaman a nada', async () => {
    const id = randomUUID();
    const intentos: [string, string][] = [
      ['POST', 'servicios'],
      ['PATCH', `servicios/${id}`],
      ['DELETE', `servicios/${id}`],
      ['GET', 'servicios/catalogo'],
      ['POST', 'precios-servicio'],
      ['PATCH', `precios-servicio/${id}`],
      ['POST', `precios-servicio/${id}/nuevo-valor`],
      ['POST', 'precios-servicio/importar'],
      ['PUT', `catalogo-agente/servicios/${id}/ficha`],
      ['POST', 'routing/matriz'],
      ['POST', 'interno/catalogo-agente/carga/servicio'],
    ];
    for (const [metodo, ruta] of intentos) {
      const r = await fetch(`${url}/api/${ruta}`, {
        method: metodo,
        headers: { Authorization: `Bearer ${TOKEN_AGENTE}`, 'Content-Type': 'application/json' },
        body: metodo === 'GET' || metodo === 'DELETE' ? undefined : JSON.stringify({ nombre: 'Inventado' }),
      });
      assert.equal(r.status, 401, `${metodo} ${ruta}`);
    }
    assert.deepEqual(llamadas, []);
    // Lo que sí puede: leer el catálogo por su ruta interna.
    const lee = await fetch(`${url}/api/interno/agente/catalogo/indice`, { headers: { Authorization: `Bearer ${TOKEN_AGENTE}` } });
    assert.equal(lee.status, 200);
    assert.deepEqual(llamadas, ['catalogo.indice']);
  });
});
