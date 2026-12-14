import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, Module, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { AppModule } from '../src/app.module';
import { CONTROLADORES_PROMPT_AGENTE, PROVEEDORES_PROMPT_AGENTE } from '../src/modulos/prompt-agente';
import { CasosPromptAgente, PERMISO_PROMPT_AGENTE } from '../src/modulos/prompt-agente/casos-prompt-agente';
import { ClienteAgentePrompt, ErrorAgenteNoDisponible, URL_AGENTE_POR_DEFECTO, urlDelAgente } from '../src/modulos/prompt-agente/cliente-agente-prompt';
import { ControladorPromptAgente } from '../src/modulos/prompt-agente/controlador-prompt-agente';
import { NOMBRE_DE_SECRETO, vistaDesdeAgente } from '../src/modulos/prompt-agente/vista-prompt-agente';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * `GET /api/prompt-agente`, el prompt principal del agente en el
 * panel y en la Dashboard App «Prompt de la IA» (solo lectura), contra
 * PostgreSQL real (PGlite) con las migraciones del migrador, la guardia real y
 * un agente HTTP falso en 127.0.0.1 (ninguna prueba sale a la red).
 *
 * Lo que se fija:
 * - el único permiso del módulo IA, `ia:gestionar` (migración 074): ADMIN,
 *   SUPERVISOR e IA ven; el resto (también AUDITORÍA), 403 sin preguntar al
 *   agente; sin sesión, 401;
 * - el CRM pide al agente con el token de servicio, el tono y el valor de la
 *   asesoría de la cuenta del agente (la primera activa); otra cuenta, 404;
 * - lo que vuelve se revisa campo a campo: un interruptor con nombre de
 *   secreto no pasa, otra forma u otros ajustes dan 502; el token no sale;
 * - el agente caído, que rechaza el token, sin la ruta o que redirige: 502;
 * - `AGENTE_IA_URL` solo acepta el servicio interno.
 * Datos inventados.
 */

const TOKEN = 'token-de-servicio-de-prueba-0123456789-abcdef';

/** Una vista como la del agente (agente-ia/src/http/prompt-interno.ts), con los ajustes que se le pidieron. */
function vistaDelAgente(tono: string, costo: number, cambios: Record<string, unknown> = {}): Record<string, unknown> {
  const conteo = { VIGENTE: 1, 'POR CONFIRMAR': 2, CONTRADICTORIA: 3 };
  return {
    generadoEn: '2026-10-25T20:00:00.000Z',
    sha: 'd840329',
    shaMotivo: null,
    modelo: { modo: 'produccion', nombre: 'agente', nota: 'Alias del gateway [EJEMPLO].' },
    cerebro: { cargado: true, version: '0.1', huella: 'abcdef012345', motivo: null, conteo: { piezas: conteo, reglas: conteo, preguntas: conteo, hechos: conteo } },
    prompt: {
      texto: `Prompt [EJEMPLO] tono ${tono} valor ${costo}`,
      secciones: [{ titulo: 'Presentación', texto: `Prompt [EJEMPLO] tono ${tono} valor ${costo}` }],
      ajustes: { tono, costoAsesoriaCop: costo },
      marcadores: [{ marcador: '{{X}}', significado: 'Ejemplo [EJEMPLO].' }],
      variantes: [{ condicion: 'Si [EJEMPLO]', anade: ['línea'], quita: [] }],
      despues: ['El historial [EJEMPLO].'],
    },
    reglas: [{ titulo: 'Riesgo vital [EJEMPLO]', detalle: 'Detalle.', fuente: 'agente-ia/src/motor/reglas.ts', texto: 'Texto fijo [EJEMPLO].' }],
    cadenaMotor: [{ codigo: 'saludo', descripcion: 'Saludo.' }],
    interruptores: [
      { variable: 'AGENTE_LLM', valor: 'produccion', porDefecto: false, efecto: 'Modo del modelo.' },
      { variable: 'LLM_TOKENS_DIA', valor: '2000000', porDefecto: true, efecto: 'Tope diario.' },
    ],
    interruptoresOmitidos: 0,
    ...cambios,
  };
}

//*****************************************************************//
//****  Agente falso                                             ****//
//*****************************************************************//

interface Pedida {
  ruta: string;
  autorizacion: string | undefined;
  metodo: string;
}
let pedidas: Pedida[] = [];
let comportamiento: (req: IncomingMessage, consulta: URLSearchParams) => { estado: number; cuerpo: string; cabeceras?: Record<string, string> } = () => ({ estado: 500, cuerpo: '' });
let agente: Server;
let urlAgente = '';
let otro: Server;
let pedidasAlOtro = 0;
let urlOtro = '';

const comoAgente = (cambios: Record<string, unknown> = {}) => (req: IncomingMessage, q: URLSearchParams) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return { estado: 401, cuerpo: '{"message":"Token de servicio inválido."}' };
  return { estado: 200, cuerpo: JSON.stringify(vistaDelAgente(q.get('tono') ?? '', Number(q.get('costo')), cambios)) };
};

before(async () => {
  agente = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    pedidas.push({ ruta: `${url.pathname}${url.search}`, autorizacion: req.headers.authorization, metodo: req.method ?? '' });
    if (url.pathname !== '/interno/prompt') {
      res.writeHead(404).end('{}');
      return;
    }
    const r = comportamiento(req, url.searchParams);
    res.writeHead(r.estado, { 'Content-Type': 'application/json', ...(r.cabeceras ?? {}) }).end(r.cuerpo);
  });
  otro = createServer((_req, res) => {
    pedidasAlOtro += 1;
    res.writeHead(200).end('{}');
  });
  await new Promise<void>((resolver) => agente.listen(0, '127.0.0.1', () => resolver()));
  await new Promise<void>((resolver) => otro.listen(0, '127.0.0.1', () => resolver()));
  urlAgente = `http://127.0.0.1:${(agente.address() as AddressInfo).port}`;
  urlOtro = `http://127.0.0.1:${(otro.address() as AddressInfo).port}`;
});
after(() => {
  agente.close();
  otro.close();
});

//*****************************************************************//
//****  Base y casos                                            ****//
//*****************************************************************//

let pg: PGlite;
let cuentaAgente: string;
let otraCuenta: string;
const db = () => baseConTransaccion(pg);

function cliente(token: string | null = TOKEN, url: string = urlAgente): ClienteAgentePrompt {
  const c = new ClienteAgentePrompt({ agenteTokenServicio: token });
  c.entorno = { AGENTE_IA_URL: url };
  return c;
}
const casos = (c: ClienteAgentePrompt = cliente()) => new CasosPromptAgente(db() as never, c);

async function persona(cuentaId: string, rol: string | null) {
  const id = await crearUsuario(pg, cuentaId, rol ? `${rol} [EJEMPLO]` : 'Sin rol [EJEMPLO]', rol ? [rol] : []);
  return contextoDe(cuentaId, id);
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  // El agente atiende la primera cuenta activa (CasosAgenteInterno.cuentaActiva).
  cuentaAgente = await crearCuenta(pg, 300000);
  await pg.query(`UPDATE ajustes_cuenta SET tono = 'formal' WHERE cuenta_id = $1`, [cuentaAgente]);
  otraCuenta = await crearCuenta(pg, 1000);
});
after(async () => {
  await pg.close();
});
beforeEach(() => {
  pedidas = [];
  pedidasAlOtro = 0;
  comportamiento = comoAgente();
});

describe('prompt del agente · el caso', () => {
  it('pide al agente con el token, el tono y el valor de la cuenta del agente, y devuelve la vista revisada', async () => {
    const ctx = await persona(cuentaAgente, 'ADMIN');
    const vista = await casos().ver(ctx);
    assert.deepEqual(pedidas, [{ ruta: '/interno/prompt?tono=formal&costo=300000', autorizacion: `Bearer ${TOKEN}`, metodo: 'GET' }]);
    assert.equal(vista.prompt.texto, 'Prompt [EJEMPLO] tono formal valor 300000');
    assert.deepEqual(vista.prompt.ajustes, { tono: 'formal', costoAsesoriaCop: 300000 });
    assert.equal(vista.sha, 'd840329');
    assert.equal(vista.cerebro.conteo?.piezas['POR CONFIRMAR'], 2);
    // el tope de tokens no se enseña (y no cuenta como omitido por parecer un secreto).
    assert.deepEqual(vista.interruptores.map((i) => i.variable), ['AGENTE_LLM']);
    assert.equal(vista.interruptoresOmitidos, 0);
    assert.match(vista.consultadoEn, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(!JSON.stringify(vista).includes(TOKEN), 'el token no sale');
  });

  it('otra cuenta del CRM: 404 sin preguntar al agente; sin cuenta: 422', async () => {
    const ctx = await persona(otraCuenta, 'ADMIN');
    await assert.rejects(casos().ver(ctx), ErrorNoEncontrado);
    await assert.rejects(casos().ver({ ...ctx, cuentaId: null }), ErrorValidacion);
    assert.deepEqual(pedidas, []);
  });

  it('sin `ia:gestionar` (también AUDITORÍA, desde la 074): 403 antes de preguntar al agente', async () => {
    for (const rol of ['ASESOR', 'PROFESIONAL', 'RECEPCION', 'AUDITORIA', null]) {
      await assert.rejects(casos().ver(await persona(cuentaAgente, rol)), ErrorProhibido, String(rol));
    }
    assert.deepEqual(pedidas, []);
  });

  it('un interruptor con nombre de secreto no pasa (y se cuenta); otra forma u otros ajustes: 502', async () => {
    const ctx = await persona(cuentaAgente, 'SUPERVISOR');
    comportamiento = comoAgente({
      interruptores: [
        { variable: 'AGENTE_LLM', valor: 'produccion', porDefecto: false, efecto: 'Modo.' },
        { variable: 'LLM_CLAVE', valor: 'sk-secreta-de-ejemplo', porDefecto: false, efecto: 'x' },
        { variable: 'DEEPSEEK_API_KEY', valor: 'sk-otra', porDefecto: false, efecto: 'x' },
        { variable: 'CHATWOOT_BOT_TOKEN', valor: 'tok', porDefecto: false, efecto: 'x' },
        { variable: 'DATABASE_URL', valor: 'postgres://u:p@h/d', porDefecto: false, efecto: 'x' },
        { variable: 'minusculas_raras', valor: 'x', porDefecto: false, efecto: 'x' },
      ],
    });
    const vista = await casos().ver(ctx);
    assert.deepEqual(vista.interruptores.map((i) => i.variable), ['AGENTE_LLM']);
    assert.equal(vista.interruptoresOmitidos, 5);
    for (const fuga of ['sk-secreta', 'sk-otra', 'postgres://']) assert.ok(!JSON.stringify(vista).includes(fuga), fuga);

    for (const cambios of [
      { prompt: { ...(vistaDelAgente('formal', 300000)['prompt'] as object), ajustes: { tono: 'calido', costoAsesoriaCop: 300000 } } },
      { prompt: { ...(vistaDelAgente('formal', 300000)['prompt'] as object), ajustes: { tono: 'formal', costoAsesoriaCop: 1 } } },
      { modelo: { modo: 'otro', nombre: 'x', nota: 'x' } },
      { sha: 'no-es-un-sha' },
      { interruptores: 'todos' },
      { cerebro: null },
    ]) {
      comportamiento = comoAgente(cambios);
      await assert.rejects(casos().ver(ctx), ErrorAgenteNoDisponible, JSON.stringify(cambios).slice(0, 80));
    }
  });

  it('lo que el CRM no conoce no pasa: un campo de más en la respuesta del agente no llega', () => {
    const vista = vistaDesdeAgente({ ...vistaDelAgente('calido', 0), entorno: { DEEPSEEK_API_KEY: 'sk-x' } }, { tono: 'calido', costoAsesoriaCop: 0 }, new Date());
    assert.ok(!('entorno' in vista));
    assert.ok(!JSON.stringify(vista).includes('sk-x'));
  });

  it('el agente caído, que rechaza el token, sin la ruta, con 500, que no es JSON o que redirige: 502', async () => {
    const ctx = await persona(cuentaAgente, 'IA');
    const casosQue = async (c: ClienteAgentePrompt, patron: RegExp) => {
      await assert.rejects(casos(c).ver(ctx), (e: unknown) => e instanceof ErrorAgenteNoDisponible && patron.test(e.message) && !e.message.includes(TOKEN));
    };
    await casosQue(cliente(TOKEN, 'http://127.0.0.1:1'), /no responde/);
    await casosQue(cliente('otro-token-de-servicio-que-no-es-el-del-agente'), /no reconoce la conexión del CRM/);
    comportamiento = () => ({ estado: 404, cuerpo: '{}' });
    await casosQue(cliente(), /no trae esta consulta: hay que actualizarla/);
    comportamiento = () => ({ estado: 500, cuerpo: '{}' });
    await casosQue(cliente(), /respondió con un error/);
    comportamiento = () => ({ estado: 200, cuerpo: '<html>' });
    await casosQue(cliente(), /respondió algo que no entendemos/);
    comportamiento = () => ({ estado: 302, cuerpo: '', cabeceras: { Location: `${urlOtro}/robar` } });
    await casosQue(cliente(), /no responde/);
    assert.equal(pedidasAlOtro, 0, 'no sigue la redirección: el token no viaja a otro sitio');
    await casosQue(cliente(null), /no está conectada al CRM/);
    // A-PROMPT: el tope de tamaño de la respuesta del agente.
    comportamiento = () => ({ estado: 200, cuerpo: JSON.stringify({ relleno: 'x'.repeat(600 * 1024) }) });
    await casosQue(cliente(), /respondió algo que no entendemos/);
  });
});

describe('prompt del agente · AGENTE_IA_URL', () => {
  it('por defecto, el servicio de la red interna', () => {
    assert.deepEqual(urlDelAgente({}), { url: URL_AGENTE_POR_DEFECTO });
    assert.equal(URL_AGENTE_POR_DEFECTO, 'http://agente-ia:4100');
    assert.deepEqual(urlDelAgente({ AGENTE_IA_URL: 'http://agente-ia:4100/' }), { url: 'http://agente-ia:4100' });
    assert.deepEqual(urlDelAgente({ AGENTE_IA_URL: 'http://127.0.0.1:9999' }), { url: 'http://127.0.0.1:9999' });
  });

  it('el token no sale de la red interna: ni un dominio, ni una ruta, ni un usuario', async () => {
    for (const mala of ['https://agente.ejemplo.invalid', 'http://agente-ia:4100/interno', 'http://u:p@agente-ia:4100', 'ftp://agente-ia', 'no es url', 'http://10.0.0.5:4100', 'http://agente-ia:4100?x=1']) {
      assert.ok('error' in urlDelAgente({ AGENTE_IA_URL: mala }), mala);
    }
    const ctx = await persona(cuentaAgente, 'ADMIN');
    await assert.rejects(casos(cliente(TOKEN, 'https://agente.ejemplo.invalid')).ver(ctx), /dirección de la IA está mal configurada/);
    assert.deepEqual(pedidas, []);
  });
});

describe('prompt del agente · permisos y registro', () => {
  it('la ruta es solo GET, lleva `ia:gestionar` y no es pública; el módulo y AppModule la registran', () => {
    assert.equal(PERMISO_PROMPT_AGENTE, 'ia:gestionar');
    assert.equal(Reflect.getMetadata(PERMISO, ControladorPromptAgente.prototype.ver), PERMISO_PROMPT_AGENTE);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorPromptAgente.prototype.ver), undefined);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorPromptAgente), undefined);
    assert.equal(Reflect.getMetadata(METHOD_METADATA, ControladorPromptAgente.prototype.ver), RequestMethod.GET);
    const manejadores = Object.getOwnPropertyNames(ControladorPromptAgente.prototype).filter((n) => n !== 'constructor');
    assert.deepEqual(manejadores, ['ver'], 'ninguna ruta para cambiar nada');
    assert.ok((CONTROLADORES_PROMPT_AGENTE as unknown[]).includes(ControladorPromptAgente));
    assert.ok((PROVEEDORES_PROMPT_AGENTE as unknown[]).includes(CasosPromptAgente));
    assert.ok((PROVEEDORES_PROMPT_AGENTE as unknown[]).includes(ClienteAgentePrompt));
    assert.ok((Reflect.getMetadata('controllers', AppModule) as unknown[]).includes(ControladorPromptAgente));
  });

  it('el patrón de secretos del CRM reconoce los de este despliegue y deja pasar los topes', () => {
    for (const s of ['LLM_CLAVE', 'DEEPSEEK_API_KEY', 'AGENTE_TOKEN_SERVICIO', 'CHATWOOT_TOKEN', 'CHATWOOT_BOT_SECRETO', 'JWT_SECRETO', 'DATABASE_URL', 'POSTGRES_PASSWORD', 'AGENTE_CLAVE_COLA']) {
      assert.match(s, NOMBRE_DE_SECRETO, s);
    }
    for (const s of ['LLM_TOKENS_DIA', 'AGENTE_LLM', 'AGENTE_VOZ_CADA', 'AGENTE_CEREBRO_POR_CONFIRMAR']) assert.doesNotMatch(s, NOMBRE_DE_SECRETO, s);
  });

  it('la guardia real: ADMIN, SUPERVISOR e IA pasan; AUDITORÍA, ASESOR, PROFESIONAL, RECEPCIÓN y sin rol, no', async () => {
    const guardia = (usuarioId: string) =>
      new GuardiaAcceso(new Reflector(), { leerAcceso: () => ({ sub: usuarioId, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    const peticion = {
      getHandler: () => ControladorPromptAgente.prototype.ver,
      getClass: () => ControladorPromptAgente,
      switchToHttp: () => ({ getRequest: () => ({ method: 'GET', header: (n: string) => (n === 'authorization' ? 'Bearer token' : undefined) }) }),
    } as never;
    const esperado: Record<string, boolean> = { ADMIN: true, SUPERVISOR: true, IA: true, AUDITORIA: false, ASESOR: false, PROFESIONAL: false, RECEPCION: false, sin_rol: false };
    for (const [rol, pasa] of Object.entries(esperado)) {
      const id = (await persona(cuentaAgente, rol === 'sin_rol' ? null : rol)).actor.id;
      let resultado: boolean;
      try {
        resultado = await guardia(id).canActivate(peticion);
      } catch (error) {
        if (!(error instanceof ErrorProhibido)) throw error;
        resultado = false;
      }
      assert.equal(resultado, pasa, rol);
    }
  });
});

/** Por HTTP, con Nest, la guardia real como `APP_GUARD` y el filtro de errores: lo que recibe la página. */
describe('prompt del agente · por HTTP', () => {
  let app: INestApplication;
  let base: string;

  before(async () => {
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: CONTROLADORES_PROMPT_AGENTE,
      providers: [
        { provide: CasosPromptAgente, useFactory: () => casos() },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  after(async () => {
    await app?.close();
  });

  async function pedir(usuarioId: string | null, metodo = 'GET') {
    const cabeceras: Record<string, string> = {};
    if (usuarioId) cabeceras['Authorization'] = `Bearer ${usuarioId}`;
    const r = await fetch(`${base}/api/prompt-agente`, { method: metodo, headers: cabeceras });
    return { estado: r.status, texto: await r.text() };
  }

  it('200 con permiso; 403 sin él (sin preguntar al agente); 401 sin sesión; 404 a cualquier otro método', async () => {
    const admin = (await persona(cuentaAgente, 'ADMIN')).actor.id;
    const ok = await pedir(admin);
    assert.equal(ok.estado, 200, ok.texto);
    assert.equal((JSON.parse(ok.texto) as { prompt: { texto: string } }).prompt.texto, 'Prompt [EJEMPLO] tono formal valor 300000');
    assert.ok(!ok.texto.includes(TOKEN));

    pedidas = [];
    const asesora = (await persona(cuentaAgente, 'ASESOR')).actor.id;
    const prohibido = await pedir(asesora);
    assert.equal(prohibido.estado, 403);
    assert.equal((JSON.parse(prohibido.texto) as { codigo: string }).codigo, 'prohibido');
    assert.deepEqual(pedidas, [], 'el 403 llega antes de preguntar al agente');

    assert.equal((await pedir(null)).estado, 401);
    for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await pedir(admin, metodo)).estado, 404, metodo);
  });

  it('el agente caído: 502 con el motivo, sin el token', async () => {
    comportamiento = () => ({ estado: 500, cuerpo: '{}' });
    const r = await pedir((await persona(cuentaAgente, 'SUPERVISOR')).actor.id);
    assert.equal(r.estado, 502, r.texto);
    assert.match(r.texto, /respondió con un error/);
    assert.ok(!r.texto.includes(TOKEN));
  });

  it('solo lectura: nada se escribe en la base', async () => {
    const tablas = (await pg.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)).rows.map((t) => t.tablename);
    const contar = async () => {
      const n: Record<string, number> = {};
      for (const t of tablas) n[t] = Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${t}"`)).rows[0]?.n ?? 0);
      return n;
    };
    const admin = (await persona(cuentaAgente, 'ADMIN')).actor.id;
    const antes = await contar();
    assert.equal((await pedir(admin)).estado, 200);
    assert.deepEqual(await contar(), antes);
  });
});
