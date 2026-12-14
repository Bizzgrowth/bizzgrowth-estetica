import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Module, RequestMethod, type INestApplication, type LoggerService } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { CasosReglasAgente } from '../src/modulos/agente/casos-reglas';
import { CasosCatalogoAgente } from '../src/modulos/catalogo-agente/casos-catalogo-agente';
import { CasosFichaIa } from '../src/modulos/modulo-ia/casos-ficha-ia';
import { CasosIa } from '../src/modulos/modulo-ia/casos-ia';
import { CasosIaAgente, CuentaDelAgente } from '../src/modulos/modulo-ia/casos-ia-agente';
import { CasosIaDatos } from '../src/modulos/modulo-ia/casos-ia-datos';
import { CasosSolicitudesDatos } from '../src/modulos/modulo-ia/casos-solicitudes-datos';
import { CasosPreguntasSinRespuesta } from '../src/modulos/modulo-ia/casos-preguntas-sin-respuesta';
import { CasosTransparenciaIa, ClienteAgenteIa } from '../src/modulos/modulo-ia/casos-transparencia-ia';
import { ControladorIa, ControladorIaAgenteInterno } from '../src/modulos/modulo-ia/controladores-ia';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { Configuracion } from '../src/nucleo/configuracion';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import { baseConTransaccion, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * MODULO-IA, paridad de permisos: cada ruta de `/api/ia` declara el único permiso del módulo, `ia:gestionar` (orden del
 * responsable, migración 074), y la guardia lo exige en el backend aunque el panel oculte el módulo. Por
 * cada ruta: sin el permiso, 403 (ASESOR y AUDITORÍA); con un rol que lo da (IA, SUPERVISOR, la plataforma), no 403. Las
 * rutas internas del agente no aceptan una sesión de persona (401 sin el token de servicio). Datos inventados.
 */

const TOKEN_AGENTE = 'token-de-servicio-de-prueba-modulo-ia-000000001';
const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

/** El contrato: «MÉTODO ruta» → permiso. Si el controlador y esta tabla difieren, la prueba falla. */
const CONTRATO: Record<string, string> = {
  'GET ia': 'ia:gestionar',
  'GET ia/secciones/:clave': 'ia:gestionar',
  'PATCH ia/secciones/:clave': 'ia:gestionar',
  'GET ia/listas/:tipo': 'ia:gestionar',
  'PUT ia/listas/:tipo/orden': 'ia:gestionar',
  'PUT ia/listas/:tipo/:clave': 'ia:gestionar',
  'DELETE ia/listas/:tipo/:clave': 'ia:gestionar',
  'GET ia/diferencias': 'ia:gestionar',
  'POST ia/publicar': 'ia:gestionar',
  'POST ia/descartar': 'ia:gestionar',
  'GET ia/versiones': 'ia:gestionar',
  'GET ia/versiones/:version': 'ia:gestionar',
  'POST ia/versiones/:version/restaurar': 'ia:gestionar',
  'GET ia/historial': 'ia:gestionar',
  'GET ia/reglas': 'ia:gestionar',
  'POST ia/reglas': 'ia:gestionar',
  'PATCH ia/reglas/:id': 'ia:gestionar',
  'DELETE ia/reglas/:id': 'ia:gestionar',
  'GET ia/horarios': 'ia:gestionar',
  'GET ia/conocimiento': 'ia:gestionar',
  'POST ia/conocimiento': 'ia:gestionar',
  'PATCH ia/conocimiento/:id': 'ia:gestionar',
  'GET ia/asesoria': 'ia:gestionar',
  'PATCH ia/asesoria': 'ia:gestionar',
  'GET ia/chatwoot-destinos': 'ia:gestionar',
  'GET ia/beneficiarios': 'ia:gestionar',
  'GET ia/fichas/:tipo/:id': 'ia:gestionar',
  'GET ia/solicitudes-datos': 'ia:gestionar',
  'POST ia/solicitudes-datos': 'ia:gestionar',
  'PATCH ia/solicitudes-datos/:id': 'ia:gestionar',
  'GET ia/preguntas-sin-respuesta': 'ia:gestionar',
  'PATCH ia/preguntas-sin-respuesta/:id': 'ia:gestionar',
  'POST ia/vista-previa': 'ia:gestionar',
  'GET ia/trazas': 'ia:gestionar',
  'GET ia/trazas/:turnoId': 'ia:gestionar',
  'POST ia/probar': 'ia:gestionar',
  'DELETE ia/probar/:sesionId': 'ia:gestionar',
};

const METODOS: Record<number, string> = { [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.DELETE]: 'DELETE', [RequestMethod.PATCH]: 'PATCH' };

interface Ruta {
  metodo: string;
  patron: string;
  permiso: string | undefined;
}

/** Las rutas de un controlador, leídas de sus metadatos de Nest (no de una lista a mano). */
function rutasDe(controlador: new (...args: never[]) => unknown): Ruta[] {
  const base = String(Reflect.getMetadata(PATH_METADATA, controlador) ?? '');
  const proto = controlador.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter(nombre => nombre !== 'constructor' && typeof proto[nombre] === 'function' && Reflect.getMetadata(PATH_METADATA, proto[nombre] as object) !== undefined)
    .map(nombre => {
      const manejador = proto[nombre] as object;
      const sub = String(Reflect.getMetadata(PATH_METADATA, manejador));
      return {
        metodo: METODOS[Reflect.getMetadata(METHOD_METADATA, manejador) as number] ?? '?',
        patron: [base, sub].filter(p => p && p !== '/').join('/'),
        permiso: Reflect.getMetadata(PERMISO, manejador) as string | undefined,
      };
    });
}

/** Una URL concreta para el patrón, con parámetros inventados que pasan la validación de formato. */
function concreta(patron: string): string {
  return patron
    .replace('secciones/:clave', 'secciones/comportamiento')
    .replace(':tipo/:clave', 'servicios/queja')
    .replace('listas/:tipo', 'listas/servicios')
    .replace('fichas/:tipo/:id', `fichas/lead/${randomUUID()}`)
    .replace(':version', '1')
    .replace(':turnoId', 't-1')
    .replace(':sesionId', randomUUID())
    .replace(':id', randomUUID());
}

let pg: PGlite;
let app: INestApplication;
let url: string;
let cuentaId: string;
const usuarios: Record<'sinPermiso' | 'auditoria' | 'ia' | 'supervisor' | 'plataforma', string> = {
  sinPermiso: '',
  auditoria: '',
  ia: '',
  supervisor: '',
  plataforma: '',
};

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 300000);
  // Un ASESOR tiene el rol de plataforma `user`: ve leads y clientes, pero nada del módulo.
  usuarios.sinPermiso = await crearUsuario(pg, cuentaId, 'Asesora inventada', ['ASESOR']);
  // AUDITORÍA veía la configuración del agente con el permiso viejo de lectura: desde la 074, nada del módulo.
  usuarios.auditoria = await crearUsuario(pg, cuentaId, 'Auditora inventada', ['AUDITORIA']);
  usuarios.ia = await crearUsuario(pg, cuentaId, 'Persona de IA inventada', ['IA']);
  usuarios.supervisor = await crearUsuario(pg, cuentaId, 'Supervisora inventada', ['SUPERVISOR']);
  usuarios.plataforma = await crearUsuario(pg, cuentaId, 'Plataforma inventada');
  await pg.query(`UPDATE usuarios SET rol = 'admin', cuenta_id = NULL WHERE id = $1`, [usuarios.plataforma]);

  const db = baseConTransaccion(pg);
  const auditor = new Auditor(db as never);
  const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
  const fichas = new CasosFichaIa(db as never, cifrador, auditor);
  const solicitudes = new CasosSolicitudesDatos(db as never, cifrador, auditor);
  const cliente = new ClienteAgenteIa({ agenteTokenServicio: TOKEN_AGENTE });
  // Ningún agente escucha aquí: las rutas de transparencia responden 502, que no es 403.
  cliente.entorno = { AGENTE_IA_URL: 'http://127.0.0.1:9' };
  const roles = new Map<string, string>([[usuarios.plataforma, 'admin']]);
  const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: roles.get(token) ?? 'user' }) } as never, comoBaseDatos(pg) as never);
  Reflect.defineMetadata('design:paramtypes', [Configuracion], GuardiaServicio);
  @Module({
    controllers: [ControladorIa, ControladorIaAgenteInterno],
    providers: [
      { provide: CasosIa, useValue: new CasosIa(db as never, auditor) },
      {
        provide: CasosIaDatos,
        useValue: new CasosIaDatos(db as never, auditor, new CasosReglasAgente(db as never, auditor), new CasosCatalogoAgente(db as never, auditor), fichas),
      },
      { provide: CasosSolicitudesDatos, useValue: solicitudes },
      { provide: CasosPreguntasSinRespuesta, useValue: new CasosPreguntasSinRespuesta(db as never, auditor) },
      { provide: CasosTransparenciaIa, useValue: new CasosTransparenciaIa(cliente, auditor, db as never) },
      { provide: CasosIaAgente, useValue: new CasosIaAgente(db as never) },
      { provide: CasosFichaIa, useValue: fichas },
      { provide: CuentaDelAgente, useValue: new CuentaDelAgente(db as never) },
      { provide: Configuracion, useValue: { agenteTokenServicio: TOKEN_AGENTE } },
      GuardiaServicio,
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
  await pg?.close();
});

async function pedir(metodo: string, ruta: string, token: string | null, cuerpo: unknown = {}) {
  const cabeceras: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) cabeceras.Authorization = `Bearer ${token}`;
  if (token === usuarios.plataforma) cabeceras['x-cuenta-id'] = cuentaId;
  const r = await fetch(`${url}/api/${ruta}`, { method: metodo, headers: cabeceras, body: metodo === 'GET' || metodo === 'DELETE' ? undefined : JSON.stringify(cuerpo) });
  const texto = await r.text();
  return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
}

describe('paridad de permisos de /api/ia', () => {
  const rutas = rutasDe(ControladorIa);

  it('cada ruta declara exactamente el permiso del contrato, y ninguna es pública', () => {
    const declarado = Object.fromEntries(rutas.map(r => [`${r.metodo} ${r.patron}`, r.permiso]));
    assert.deepEqual(declarado, CONTRATO);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorIa), undefined);
  });

  it('sin ia:gestionar (ASESOR, AUDITORÍA): 403 en cada ruta', async () => {
    for (const usuario of [usuarios.sinPermiso, usuarios.auditoria]) {
      for (const r of rutas) {
        const respuesta = await pedir(r.metodo, concreta(r.patron), usuario);
        assert.equal(respuesta.estado, 403, `${r.metodo} ${r.patron} debería ser 403 para quien no tiene ${r.permiso}`);
        assert.equal(respuesta.json.codigo, 'prohibido');
      }
    }
  });

  it('sin sesión: 401 en cada ruta', async () => {
    for (const r of rutas) assert.equal((await pedir(r.metodo, concreta(r.patron), null)).estado, 401, `${r.metodo} ${r.patron}`);
  });

  it('los roles IA y SUPERVISOR pasan en todas, también en las solicitudes de datos (ya no hay DATOS_PERSONALES)', async () => {
    for (const r of rutas) {
      for (const [rol, usuario] of [['IA', usuarios.ia], ['SUPERVISOR', usuarios.supervisor]] as const) {
        const respuesta = await pedir(r.metodo, concreta(r.patron), usuario);
        // Los datos de una persona son de Leads o Clientes (mínimo privilegio): la ficha pide además ese módulo, que la
        // cuenta de IA no tiene. Cómo enlazarla desde IA sigue abierto (auditoría de permisos, ).
        if (rol === 'IA' && r.patron.endsWith('fichas/:tipo/:id')) {
          assert.equal(respuesta.estado, 403, `${r.metodo} ${r.patron}`);
          continue;
        }
        assert.notEqual(respuesta.estado, 403, `${r.metodo} ${r.patron}: el rol ${rol} debería pasar (${JSON.stringify(respuesta.json).slice(0, 200)})`);
      }
    }
  });

  it('la plataforma admin pasa en todas', async () => {
    for (const r of rutas) assert.notEqual((await pedir(r.metodo, concreta(r.patron), usuarios.plataforma)).estado, 403, `${r.metodo} ${r.patron}`);
  });

  it('con el permiso, el flujo completo por HTTP: editar, publicar y leer lo publicado', async () => {
    const resumen = await pedir('GET', 'ia', usuarios.ia);
    assert.equal(resumen.estado, 200);
    assert.deepEqual(resumen.json.permisos, { gestionar: true, plataforma: false });
    const guardado = await pedir('PATCH', 'ia/secciones/horarios', usuarios.ia, { valor: { rafagaEsperaS: 8 }, revision: resumen.json.borrador.revision });
    assert.equal(guardado.estado, 200);
    const viejo = await pedir('PATCH', 'ia/secciones/horarios', usuarios.ia, { valor: null, revision: resumen.json.borrador.revision });
    assert.equal(viejo.estado, 409);
    const invalido = await pedir('PATCH', 'ia/secciones/horarios', usuarios.ia, { valor: { rafagaEsperaS: 500 }, revision: guardado.json.revision });
    assert.equal(invalido.estado, 422);
    assert.equal(invalido.json.detalles[0].campo, 'horarios.rafagaEsperaS');
    const publicado = await pedir('POST', 'ia/publicar', usuarios.ia, { revision: guardado.json.revision });
    assert.equal(publicado.estado, 200);
    assert.equal(publicado.json.version, 1);
  });
});

describe('rutas internas del agente', () => {
  const rutas = rutasDe(ControladorIaAgenteInterno);

  it('no aceptan una sesión de persona ni van sin token; con el token de servicio responden', async () => {
    assert.ok(rutas.length >= 7);
    for (const r of rutas) {
      const ruta = concreta(r.patron).replace(':clave', 'queja');
      assert.equal((await pedir(r.metodo, ruta, null)).estado, 401, `${r.metodo} ${r.patron} sin token`);
      assert.equal((await pedir(r.metodo, ruta, usuarios.plataforma)).estado, 401, `${r.metodo} ${r.patron} con sesión de persona`);
    }
    const configuracion = await pedir('GET', 'interno/agente/ia', TOKEN_AGENTE);
    assert.equal(configuracion.estado, 200);
    assert.equal(configuracion.json.version, 1);
  });

  it('GET ia responde 304 con el mismo ETag', async () => {
    const primera = await fetch(`${url}/api/interno/agente/ia`, { headers: { Authorization: `Bearer ${TOKEN_AGENTE}` } });
    const etag = primera.headers.get('etag');
    assert.ok(etag);
    await primera.text();
    const segunda = await fetch(`${url}/api/interno/agente/ia`, { headers: { Authorization: `Bearer ${TOKEN_AGENTE}`, 'If-None-Match': etag! } });
    assert.equal(segunda.status, 304);
    const servicios = await fetch(`${url}/api/interno/agente/ia/servicios?q=queja`, { headers: { Authorization: `Bearer ${TOKEN_AGENTE}` } });
    assert.equal(servicios.status, 200);
    assert.equal(((await servicios.json()) as any).servicios[0].clave, 'queja');
  });
});
