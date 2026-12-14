import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Module, RequestMethod, type INestApplication, type LoggerService } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol, PERMISOS, PERMISO_IA_GESTIONAR } from '../../contratos/src/index';
import { CasosAgente } from '../src/modulos/agente/casos-agente';
import { CasosReglasAgente } from '../src/modulos/agente/casos-reglas';
import { CasosRespuestasIa } from '../src/modulos/agente/casos-respuestas-ia';
import { ControladorRespuestasIa } from '../src/modulos/agente/controlador-respuestas-ia';
import { CasosCatalogoAgente } from '../src/modulos/catalogo-agente/casos-catalogo-agente';
import { ControladorCatalogoAgentePanel } from '../src/modulos/catalogo-agente/controlador-catalogo-agente';
import { CasosClavesApi } from '../src/modulos/claves-api/casos-claves-api';
import { ControladorClavesApi } from '../src/modulos/claves-api/controlador-claves-api';
import { ControladorAgente, ControladorKillSwitch, ControladorReglasAgente } from '../src/modulos/http/controladores';
import { CasosIa } from '../src/modulos/modulo-ia/casos-ia';
import { CasosIaDatos } from '../src/modulos/modulo-ia/casos-ia-datos';
import { CasosPreguntasSinRespuesta } from '../src/modulos/modulo-ia/casos-preguntas-sin-respuesta';
import { CasosSolicitudesDatos } from '../src/modulos/modulo-ia/casos-solicitudes-datos';
import { CasosTransparenciaIa } from '../src/modulos/modulo-ia/casos-transparencia-ia';
import { ControladorIa } from '../src/modulos/modulo-ia/controladores-ia';
import { CasosPromptAgente } from '../src/modulos/prompt-agente/casos-prompt-agente';
import { ControladorPromptAgente } from '../src/modulos/prompt-agente/controlador-prompt-agente';
import { CasosKillSwitch } from '../src/modulos/supervision/casos-kill-switch';
import { PERMISO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso, permisosEfectivos } from '../src/nucleo/guardia';
import { crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, esquema, migracionesDelMigrador, type Migracion } from './apoyo-pglite';

/**
 * el módulo «Inteligencia artificial» se controla con UN solo permiso,
 * `ia:gestionar` (migración 074). Lo que se fija aquí:
 * - la migración 074: ADMIN, IA y SUPERVISOR con `ia:gestionar` (calculado de quien configuraba el agente), el rol IA
 *   solo con ese, DATOS_PERSONALES unido en IA (sus personas y sus categorías documentales, sin duplicar) y borrado,
 *   ningún permiso viejo en ninguna tabla; aplicarla dos veces no cambia nada;
 * - contratos: el catálogo y los roles de plataforma (admin y owner, que no tiene filas en `usuario_roles`);
 * - por HTTP, con la guardia real: sin `ia:gestionar`, 403 en una muestra de cada grupo de rutas que vive dentro del
 *   módulo (módulo IA, prompt, claves, catálogo del agente, configuración y reglas del agente, corte de emergencia,
 *   respuestas del panel); con él, pasa. Cada ruta de esos controladores declara `ia:gestionar`, salvo la ficha del
 *   servicio del catálogo, que sigue con los permisos de servicios;
 * - ningún código fuente nombra uno de los 13 permisos viejos (`backend/sql` y `docs` son historia y no se miran).
 *
 * Guardar y publicar con `ia:gestionar` por HTTP: `modulo-ia-permisos.test.ts` («el flujo completo por HTTP»).
 * Datos inventados.
 */

const VIEJOS = [
  'ia:leer',
  'ia:configurar',
  'agente:leer',
  'agente:configurar',
  'agente:reglas',
  'agente:cortar',
  'agente:simulacro',
  'respuesta-ia:leer',
  'respuesta-ia:marcar',
  'claves:administrar',
  'solicitud-datos:leer',
  'solicitud-datos:gestionar',
  'correccion-ia:atender',
] as const;

const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

let pg: PGlite;
let cuentaId: string;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
});

after(async () => {
  await pg?.close();
});

async function columna(sql: string, params: unknown[] = []): Promise<string[]> {
  return (await pg.query<{ f: string }>(sql, params)).rows.map(r => r.f);
}

//*****************************************************************//
//****  Migración 074                                           ****//
//*****************************************************************//

describe('074 · un solo permiso para el módulo IA', () => {
  it('ADMIN, IA y SUPERVISOR tienen ia:gestionar; ningún otro rol', async () => {
    assert.deepEqual(
      await columna(`SELECT r.codigo AS f FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE rp.permiso_codigo = 'ia:gestionar' ORDER BY 1`),
      ['ADMIN', 'IA', 'SUPERVISOR'],
    );
    assert.deepEqual(await columna(`SELECT descripcion AS f FROM permisos WHERE codigo = 'ia:gestionar'`), [
      // La 080 le pone a cada permiso de módulo el texto que se ve en Usuarios.
      'Configuración del agente, transparencia, solicitudes de datos, corte y claves.',
    ]);
  });

  it('el rol IA solo da ia:gestionar y DATOS_PERSONALES ya no existe (ni en el CHECK)', async () => {
    assert.deepEqual(await columna(`SELECT rp.permiso_codigo AS f FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE r.codigo = 'IA'`), ['ia:gestionar']);
    assert.deepEqual(await columna(`SELECT codigo AS f FROM roles WHERE codigo = 'DATOS_PERSONALES'`), []);
    await assert.rejects(
      pg.query(`INSERT INTO roles (id, codigo, nombre, descripcion) VALUES ($1, 'DATOS_PERSONALES', 'x', 'x')`, [randomUUID()]),
      /roles_codigo_check|check/i,
    );
  });

  it('ningún permiso viejo queda en `permisos` ni en `rol_permisos` (la única tabla con FK hacia `permisos`)', async () => {
    assert.deepEqual(await columna(`SELECT codigo AS f FROM permisos WHERE codigo = ANY($1::text[])`, [[...VIEJOS]]), []);
    assert.deepEqual(await columna(`SELECT permiso_codigo AS f FROM rol_permisos WHERE permiso_codigo = ANY($1::text[])`, [[...VIEJOS]]), []);
    const fks = await columna(
      `SELECT conrelid::regclass::text AS f FROM pg_constraint WHERE contype = 'f' AND confrelid = 'permisos'::regclass ORDER BY 1`,
    );
    assert.deepEqual(fks, ['rol_permisos']);
  });


});

//*****************************************************************//
//****  Contratos y roles de plataforma                         ****//
//*****************************************************************//

describe('contratos · ia:gestionar en el catálogo y en la plataforma', () => {
  it('el catálogo tiene ia:gestionar y ninguno de los 13 viejos', () => {
    assert.equal(PERMISO_IA_GESTIONAR, 'ia:gestionar');
    assert.ok((PERMISOS as readonly string[]).includes(PERMISO_IA_GESTIONAR));
    for (const viejo of VIEJOS) assert.ok(!(PERMISOS as readonly string[]).includes(viejo), viejo);
  });

  it('admin y owner de plataforma lo tienen; user no', () => {
    assert.equal(FabricaRol.desde('admin').puede(PERMISO_IA_GESTIONAR), true);
    assert.equal(FabricaRol.desde('owner').puede(PERMISO_IA_GESTIONAR), true);
    assert.equal(FabricaRol.desde('user').puede(PERMISO_IA_GESTIONAR), false);
  });

  it('el owner sin roles de negocio (como owner@crm.local) termina con ia:gestionar en /sesion/yo', async () => {
    const id = randomUUID();
    await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, 'Owner inventado', $2, 'x', 'owner', NULL)`, [
      id,
      `${id}@prueba.co`,
    ]);
    assert.deepEqual(await columna(`SELECT rol_id::text AS f FROM usuario_roles WHERE usuario_id = $1`, [id]), []);
    const efectivos = await permisosEfectivos(comoBaseDatos(pg) as never, id, FabricaRol.desde('owner'));
    assert.ok(efectivos.includes(PERMISO_IA_GESTIONAR));
    for (const viejo of VIEJOS) assert.ok(!(efectivos as string[]).includes(viejo), viejo);
  });
});

//*****************************************************************//
//****  Por HTTP: cada grupo de rutas del módulo                ****//
//*****************************************************************//

/** Un caso de uso de mentira: cualquier método responde `{ ok: true }`. Si la guardia deja pasar, la ruta da 200/201. */
function doble(): object {
  return new Proxy(
    {},
    {
      get: (_objeto, nombre) => (typeof nombre === 'string' && nombre !== 'then' && !nombre.startsWith('on') ? async () => ({ ok: true }) : undefined),
    },
  );
}

const CONTROLADORES = [
  ControladorIa,
  ControladorPromptAgente,
  ControladorClavesApi,
  ControladorCatalogoAgentePanel,
  ControladorAgente,
  ControladorReglasAgente,
  ControladorKillSwitch,
  ControladorRespuestasIa,
] as const;

/** Las rutas de la ficha del servicio siguen con los permisos de servicios: no son del módulo. */
const FUERA_DEL_MODULO = new Set(['ControladorCatalogoAgentePanel.verFicha', 'ControladorCatalogoAgentePanel.guardarFicha']);

/** Una muestra por grupo: [grupo, método, ruta]. */
const MUESTRA: [string, 'GET' | 'POST' | 'PATCH' | 'PUT', string][] = [
  ['módulo IA', 'GET', 'ia'],
  ['módulo IA', 'POST', 'ia/publicar'],
  ['módulo IA (solicitudes de datos)', 'GET', 'ia/solicitudes-datos'],
  ['prompt', 'GET', 'prompt-agente'],
  ['claves', 'GET', 'claves-api'],
  ['claves', 'POST', 'claves-api/solicitudes'],
  ['catálogo del agente', 'GET', 'catalogo-agente/temas'],
  ['catálogo del agente', 'POST', 'catalogo-agente/si-preguntan'],
  ['configuración del agente', 'GET', 'agente-ia'],
  ['configuración del agente', 'PATCH', 'agente-ia'],
  ['reglas del agente', 'POST', 'agente-ia/reglas'],
  ['corte de emergencia', 'GET', 'agente/estado'],
  ['corte de emergencia', 'POST', 'agente/cortar'],
  ['respuestas del panel', 'GET', 'respuestas-ia'],
  ['respuestas del panel', 'PUT', 'respuestas-ia/123/marca'],
  ['respuestas del panel', 'POST', `respuestas-ia/correcciones/${randomUUID()}/atender`],
];

const METODOS: Record<number, string> = { [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.DELETE]: 'DELETE', [RequestMethod.PATCH]: 'PATCH' };

describe('por HTTP: sin ia:gestionar, 403 en cada grupo de rutas del módulo', () => {
  let app: INestApplication;
  let url: string;
  const usuarios: Record<'asesora' | 'auditoria' | 'ia' | 'supervisora', string> = { asesora: '', auditoria: '', ia: '', supervisora: '' };

  before(async () => {
    usuarios.asesora = await crearUsuario(pg, cuentaId, 'Asesora inventada', ['ASESOR']);
    usuarios.auditoria = await crearUsuario(pg, cuentaId, 'Auditora inventada', ['AUDITORIA']);
    usuarios.ia = await crearUsuario(pg, cuentaId, 'Persona de IA inventada', ['IA']);
    usuarios.supervisora = await crearUsuario(pg, cuentaId, 'Supervisora inventada', ['SUPERVISOR']);
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    // Bajo tsx no se emiten los tipos de los constructores (ver agenda-ia-http.test.ts).
    Reflect.defineMetadata('design:paramtypes', [CasosAgente], ControladorAgente);
    Reflect.defineMetadata('design:paramtypes', [CasosReglasAgente], ControladorReglasAgente);
    Reflect.defineMetadata('design:paramtypes', [CasosKillSwitch], ControladorKillSwitch);
    const casos = [
      CasosIa,
      CasosIaDatos,
      CasosSolicitudesDatos,
      CasosTransparenciaIa,
      CasosPreguntasSinRespuesta,
      CasosPromptAgente,
      CasosClavesApi,
      CasosCatalogoAgente,
      CasosAgente,
      CasosReglasAgente,
      CasosKillSwitch,
      CasosRespuestasIa,
    ];
    @Module({
      controllers: [...CONTROLADORES],
      providers: [...casos.map(provide => ({ provide, useValue: doble() })), { provide: APP_GUARD, useValue: guardia }],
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

  async function pedir(metodo: string, ruta: string, usuario: string) {
    const r = await fetch(`${url}/api/${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${usuario}` },
      body: metodo === 'GET' ? undefined : '{}',
    });
    const texto = await r.text();
    return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as Record<string, unknown> };
  }

  it('cada ruta de estos controladores declara ia:gestionar (salvo la ficha del servicio)', () => {
    let rutas = 0;
    for (const controlador of CONTROLADORES) {
      const proto = controlador.prototype as unknown as Record<string, unknown>;
      for (const nombre of Object.getOwnPropertyNames(proto)) {
        const manejador = proto[nombre];
        if (nombre === 'constructor' || typeof manejador !== 'function' || Reflect.getMetadata(PATH_METADATA, manejador) === undefined) continue;
        const clave = `${controlador.name}.${nombre}`;
        const metodo = METODOS[Reflect.getMetadata(METHOD_METADATA, manejador) as number];
        const permiso = Reflect.getMetadata(PERMISO, manejador) as string | undefined;
        if (FUERA_DEL_MODULO.has(clave)) {
          assert.match(String(permiso), /^servicio:/, clave);
          continue;
        }
        assert.equal(permiso, PERMISO_IA_GESTIONAR, `${clave} (${metodo})`);
        rutas += 1;
      }
    }
    assert.ok(rutas >= 60, `solo ${rutas} rutas`);
  });

  it('ASESOR y AUDITORÍA: 403 en la muestra de cada grupo', async () => {
    for (const [grupo, metodo, ruta] of MUESTRA) {
      for (const [quien, usuario] of [['ASESOR', usuarios.asesora], ['AUDITORIA', usuarios.auditoria]] as const) {
        const r = await pedir(metodo, ruta, usuario);
        assert.equal(r.estado, 403, `${quien} ${grupo}: ${metodo} ${ruta} → ${JSON.stringify(r.json)}`);
        assert.equal(r.json['codigo'], 'prohibido');
      }
    }
  });

  it('IA y SUPERVISOR pasan la guardia en la misma muestra', async () => {
    for (const [grupo, metodo, ruta] of MUESTRA) {
      for (const [quien, usuario] of [['IA', usuarios.ia], ['SUPERVISOR', usuarios.supervisora]] as const) {
        const r = await pedir(metodo, ruta, usuario);
        assert.ok(r.estado === 200 || r.estado === 201, `${quien} ${grupo}: ${metodo} ${ruta} → ${r.estado} ${JSON.stringify(r.json)}`);
      }
    }
  });
});

//*****************************************************************//
//****  Ningún código nombra un permiso viejo                   ****//
//*****************************************************************//

describe('ningún código fuente nombra uno de los 13 permisos viejos', () => {
  // Límite de palabra a los dos lados: `auditoria:leer` contiene `ia:leer` y es otro permiso que se queda.
  const VIEJO = new RegExp(`(?<![\\w-])(${VIEJOS.map(v => v.replace(/[-:]/g, m => `\\${m}`)).join('|')})(?![\\w-])`);
  const RAIZ = join(process.cwd(), '..');
  const CARPETAS = ['backend/src', 'contratos/src', 'frontend-crm/src', 'agente-ia/src'];
  const IGNORAR = new Set(['node_modules', 'dist', '.angular']);

  function archivos(directorio: string): string[] {
    return readdirSync(directorio).flatMap(nombre => {
      if (IGNORAR.has(nombre)) return [];
      const ruta = join(directorio, nombre);
      return statSync(ruta).isDirectory() ? archivos(ruta) : [ruta];
    });
  }

  it('la expresión distingue los viejos de los que se quedan', () => {
    for (const viejo of VIEJOS) assert.match(`@Permiso('${viejo}')`, VIEJO, viejo);
    for (const queda of ['auditoria:leer', 'ia:gestionar', 'conversacion:leer', 'agenda-ia:ver']) assert.doesNotMatch(`@Permiso('${queda}')`, VIEJO, queda);
  });

  it('ni en backend/src, contratos/src, frontend-crm/src ni agente-ia/src (backend/sql y docs son historia)', () => {
    const hallazgos: string[] = [];
    for (const carpeta of CARPETAS) {
      for (const archivo of archivos(join(RAIZ, carpeta))) {
        readFileSync(archivo, 'utf8')
          .split('\n')
          .forEach((linea, i) => {
            const m = VIEJO.exec(linea);
            if (m) hallazgos.push(`${relative(RAIZ, archivo).replace(/\\/g, '/')}:${i + 1} ${m[1]}`);
          });
      }
    }
    assert.deepEqual(hallazgos, []);
  });
});
