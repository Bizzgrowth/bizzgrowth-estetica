import 'reflect-metadata';
import assert from 'node:assert/strict';
import crypto, { createHmac, randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import { Module, RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { NestFactory } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import type { PipelineVista } from '../../contratos/src/index';
import { ControladorWebhookChatwoot } from '../src/modulos/chatwoot-webhook/controlador-chatwoot-webhook';
import { CONTROLADORES_CHATWOOT_WEBHOOK, PROVEEDORES_CHATWOOT_WEBHOOK } from '../src/modulos/chatwoot-webhook/index';
import { ReceptorWebhookChatwoot } from '../src/modulos/chatwoot-webhook/receptor-chatwoot';
import { MAX_INTENTOS } from '../src/modulos/pipeline-asesoras/acciones-etapa';
import {
  MARCA_VIGENCIA_MS,
  RegistroReceptorEtiquetas,
  cadenaPermite,
  cambioDeEtiquetas,
  configuracionReceptor,
} from '../src/modulos/pipeline-asesoras/acciones-etiqueta';
import { CasosAccionesEtiqueta } from '../src/modulos/pipeline-asesoras/casos-acciones-etiqueta';
import { CasosAccionesPipeline } from '../src/modulos/pipeline-asesoras/casos-acciones-pipeline';
import { CasosEquiposPipeline } from '../src/modulos/pipeline-asesoras/casos-equipos-pipeline';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { ControladorEquiposAccionesPipeline } from '../src/modulos/pipeline-asesoras/controlador-equipos-acciones';
import { EjecutorAccionesPipeline, type PuertoWebhook } from '../src/modulos/pipeline-asesoras/ejecutor-acciones-pipeline';
import type { PersonaPipeline } from '../src/modulos/pipeline-asesoras/persona-de-conversacion';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import type { Contexto } from '../src/nucleo/contexto';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { ErrorNoAutenticado, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { VerificadorFirma } from '../src/nucleo/firma-webhook';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * por etiqueta, contra PostgreSQL real
 * (PGlite): el receptor de webhooks de cuenta de Chatwoot y las acciones al
 * AÑADIRSE una etiqueta, APAGADAS por defecto.
 *
 * Lo que se fija:
 * - sin firma de Chatwoot (o mala, vieja, sin secreto): 401 y nada guardado ni
 *   encolado; la comparación es en tiempo constante;
 * - con `CRM_ACCIONES_ETIQUETA` o `CRM_PIPELINE_ACCIONES` apagados: 200 y nada;
 * - el mismo evento dos veces: una vez; solo la cuenta y las bandejas
 *   configuradas; solo ids y etiquetas (ni el mensaje ni el contacto);
 * - etiqueta añadida encola, quitada no;
 * - mover por etiqueta respeta una persona en un solo pipeline (030) y la
 *   visibilidad por equipo (032);
 * - el tope de la cadena: la misma regla no se dispara dos veces y no más de 3;
 * - el webhook por etiqueta usa la misma salida https anti-SSRF, reintentos y
 *   tope que las acciones de etapa.
 * Ninguna prueba sale a la red: Chatwoot, la persona de la conversación y el
 * webhook son dobles. Todo dato es inventado ([EJEMPLO], @ejemplo.invalid).
 */

const SECRETO = 'secretoChatwootFalsoR2etq1234';
const ENCENDIDO = {
  CRM_ACCIONES_ETIQUETA: 'encendido',
  CRM_PIPELINE_ACCIONES: 'encendido',
  CRM_CHATWOOT_WEBHOOK_SECRETO: SECRETO,
  CHATWOOT_CUENTA_ID: '1',
  CRM_ACCIONES_ETIQUETA_BANDEJAS: '4,7',
} as NodeJS.ProcessEnv;

let pg: PGlite;
let cuentaId: string;
let admin: Contexto;
let asesora: Contexto;
let siguienteConversacion = 100;
let marcaChatwoot = 1_730_000_000.5;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  // La cuenta del negocio: la activa más antigua (el receptor usa esa).
  cuentaId = await crearCuenta(pg);
  admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']));
  asesora = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']));
});

after(async () => {
  await pg.close();
});

afterEach(async () => {
  delete process.env['CRM_PIPELINE_ACCIONES'];
  mock.restoreAll();
  // Cada prueba empieza sin reglas, sin colas pendientes y sin marcas de las anteriores.
  await pg.query(`UPDATE etiqueta_acciones_pendientes SET estado = 'omitida', terminado_en = now() WHERE estado = 'pendiente'`);
  await pg.query(`UPDATE pipeline_acciones_pendientes SET estado = 'omitida', terminado_en = now() WHERE estado = 'pendiente'`);
  await pg.query(`DELETE FROM etiqueta_reglas`);
  await pg.query(`DELETE FROM pipeline_etapa_acciones`);
  await pg.query(`DELETE FROM etiqueta_marcas_crm`);
});

const db = () => baseConTransaccion(pg);
const registro = new RegistroReceptorEtiquetas();
const receptor = () => new ReceptorWebhookChatwoot(db() as never, registro);
const sinChatwoot = { resolver: async () => assert.fail('este archivo no consulta Chatwoot desde los casos') };
const casosPipeline = () => new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), sinChatwoot as never);
const etiquetas = () => new CasosAccionesEtiqueta(db() as never, new Auditor(db() as never), registro);
const accionesEtapa = () => new CasosAccionesPipeline(db() as never, new Auditor(db() as never));
const equipos = () => new CasosEquiposPipeline(db() as never, new Auditor(db() as never));

/** Un `conversation_updated` como el de Chatwoot 4.17.1 (con el último mensaje y el contacto, que NO se guardan). */
function cuerpoChatwoot(o: { conversacion: number; antes?: string[]; despues?: string[]; bandeja?: number; cuenta?: number; evento?: string; actualizado?: number }): string {
  marcaChatwoot += 1;
  const despues = o.despues ?? ['asesoria'];
  return JSON.stringify({
    additional_attributes: {},
    can_reply: true,
    channel: 'Channel::Whatsapp',
    id: o.conversacion,
    inbox_id: o.bandeja ?? 4,
    messages: [{ id: 9001, content: 'Mensaje de prueba [EJEMPLO] que no se guarda', message_type: 0 }],
    labels: despues,
    meta: { sender: { id: 77, name: 'Contacto [EJEMPLO]', email: 'contacto@ejemplo.invalid', phone_number: null }, assignee: null, team: null },
    status: 'open',
    account: { id: o.cuenta ?? 1, name: 'Negocio [EJEMPLO]' },
    updated_at: o.actualizado ?? marcaChatwoot,
    timestamp: 1_730_000_000,
    event: o.evento ?? 'conversation_updated',
    changed_attributes: [{ label_list: { previous_value: o.antes ?? [], current_value: despues } }],
  });
}

const segundos = (fecha: Date) => String(Math.floor(fecha.getTime() / 1000));
const firmar = (cuerpo: string, marca: string, secreto = SECRETO) => `sha256=${createHmac('sha256', secreto).update(`${marca}.${cuerpo}`).digest('hex')}`;

/** Lo que haría Chatwoot: firma «marca.cuerpo» con el secreto del webhook. */
function entregar(cuerpo: string, o: { ahora?: Date; entrega?: string; entorno?: NodeJS.ProcessEnv; firma?: string; marca?: string } = {}) {
  const ahora = o.ahora ?? new Date();
  const marca = o.marca ?? segundos(ahora);
  return receptor().recibir({ cuerpoCrudo: cuerpo, marca, firma: o.firma ?? firmar(cuerpo, marca), entrega: o.entrega ?? randomUUID() }, ahora, o.entorno ?? ENCENDIDO);
}

async function cuenta(tabla: 'chatwoot_eventos_etiqueta' | 'etiqueta_acciones_pendientes'): Promise<number> {
  const r = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla}`);
  return r.rows[0]!.n;
}

async function pendientes(conversacion: number) {
  const r = await pg.query<{ id: string; regla_id: string | null; tipo: string; estado: string; cadena_reglas: string[]; profundidad: number; intentos: number; ultimo_error: string | null; lead_id: string | null; cliente_id: string | null }>(
    `SELECT id, regla_id, tipo, estado, cadena_reglas, profundidad, intentos, ultimo_error, lead_id, cliente_id
     FROM etiqueta_acciones_pendientes WHERE chatwoot_conversacion_id = $1 ORDER BY creado_en, profundidad, nombre`,
    [conversacion],
  );
  return r.rows;
}

async function pipelineCon(nombre: string, etapas: string[], equipo: 'contact_center' | 'marketing' | 'recepcion' = 'contact_center', tipoPersona: 'lead' | 'cliente' = 'lead') {
  let p = await casosPipeline().crearPipeline(admin, { nombre: `${nombre} ${randomUUID().slice(0, 6)} [EJEMPLO]`, equipo, tipoPersona });
  for (const e of etapas) p = await casosPipeline().crearEtapa(admin, p.id, { nombre: e });
  return p;
}

function etapa(vista: PipelineVista, nombre: string): string {
  const e = vista.etapas.find(x => x.nombre === nombre);
  assert.ok(e, nombre);
  return e.id;
}

async function posicionesDe(leadId: string) {
  const r = await pg.query<{ pipeline_id: string; etapa_id: string; movido_por: string | null }>(`SELECT pipeline_id, etapa_id, movido_por FROM pipeline_posiciones WHERE lead_id = $1`, [leadId]);
  return r.rows;
}

/** El ejecutor real con dobles: Chatwoot (etiquetas), la persona de cada conversación y el webhook. */
function ejecutor(o: { personas?: Map<number, PersonaPipeline>; webhook?: () => number | Error } = {}) {
  const etiquetasPuestas: { conversacion: number; poner: readonly string[] }[] = [];
  const llamadas: { url: string; cabeceras: Record<string, string>; cuerpo: string }[] = [];
  const resoluciones: number[] = [];
  const webhook: PuertoWebhook = {
    async enviar(url, datos) {
      llamadas.push({ url, cabeceras: datos.cabeceras, cuerpo: datos.cuerpo });
      const r = o.webhook ? o.webhook() : 200;
      if (r instanceof Error) throw r;
      return { estado: r };
    },
  };
  const chatwoot = {
    configurada: () => true,
    async cambiarEtiquetas(conversacion: number, _quitar: readonly string[], poner: readonly string[]) {
      etiquetasPuestas.push({ conversacion, poner });
    },
  };
  const conversaciones = { estado: () => ({ disponible: true }) as never, todas: () => [] };
  const personas = {
    async resolver(_cuenta: string, conversacion: unknown) {
      resoluciones.push(Number(conversacion));
      return { conversacionId: Number(conversacion), persona: o.personas?.get(Number(conversacion)) ?? null };
    },
  };
  const e = new EjecutorAccionesPipeline(db() as never, { modoProceso: 'api' } as never, conversaciones as never, chatwoot as never, webhook, personas as never, casosPipeline());
  return { ejecutor: e, etiquetasPuestas, llamadas, resoluciones };
}

const ENCENDIDO_EJECUTOR = { CRM_PIPELINE_ACCIONES: 'encendido' } as NodeJS.ProcessEnv;

//*****************************************************************//
//****  Autenticación: firma de Chatwoot o 401                  ****//
//*****************************************************************//

describe('receptor: sin la firma de Chatwoot, 401 y nada', () => {
  it('sin secreto, sin firma, firma de otro secreto, cuerpo cambiado, sin «sha256=», fuera de la ventana: 401; nada guardado ni encolado', async () => {
    await etiquetas().crear(admin, { etiqueta: 'asesoria', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/v' });
    const conversacion = siguienteConversacion++;
    const cuerpo = cuerpoChatwoot({ conversacion });
    const ahora = new Date();
    const marca = segundos(ahora);
    const antes = { eventos: await cuenta('chatwoot_eventos_etiqueta'), pendientes: await cuenta('etiqueta_acciones_pendientes') };
    const sinSecreto = { ...ENCENDIDO, CRM_CHATWOOT_WEBHOOK_SECRETO: '' } as NodeJS.ProcessEnv;
    const corto = { ...ENCENDIDO, CRM_CHATWOOT_WEBHOOK_SECRETO: 'corto' } as NodeJS.ProcessEnv;
    const intentos: Promise<unknown>[] = [
      entregar(cuerpo, { entorno: sinSecreto }),
      entregar(cuerpo, { entorno: corto, firma: firmar(cuerpo, marca, 'corto') }),
      receptor().recibir({ cuerpoCrudo: cuerpo, marca, firma: undefined, entrega: randomUUID() }, ahora, ENCENDIDO),
      receptor().recibir({ cuerpoCrudo: cuerpo, marca: undefined, firma: firmar(cuerpo, marca), entrega: randomUUID() }, ahora, ENCENDIDO),
      receptor().recibir({ cuerpoCrudo: undefined, marca, firma: firmar(cuerpo, marca), entrega: randomUUID() }, ahora, ENCENDIDO),
      entregar(cuerpo, { firma: firmar(cuerpo, marca, 'otroSecretoDeAlguienMas1234') }),
      entregar(cuerpo, { firma: firmar(cuerpo.replace('"inbox_id":4', '"inbox_id":7'), marca) }),
      entregar(cuerpo, { firma: firmar(cuerpo, marca).replace('sha256=', '') }),
      entregar(cuerpo, { firma: `sha256=${'0'.repeat(64)}` }),
      entregar(cuerpo, { marca: String(Number(marca) - 301) }),
      entregar(cuerpo, { ahora, marca: String(Number(marca) + 301) }),
    ];
    for (const [i, intento] of intentos.entries()) {
      await assert.rejects(intento, ErrorNoAutenticado, `intento ${i}`);
      assert.equal(registro.ultimoEvento()?.autenticado, false);
    }
    assert.deepEqual({ eventos: await cuenta('chatwoot_eventos_etiqueta'), pendientes: await cuenta('etiqueta_acciones_pendientes') }, antes);
    // La firma va ANTES de cualquier consulta: con una base que falla al tocarla, sigue siendo 401 (A-ETQ).
    const sinBase = { query: async () => assert.fail('consulta antes de autenticar'), transaccion: async () => assert.fail('transacción antes de autenticar') };
    await assert.rejects(
      new ReceptorWebhookChatwoot(sinBase as never, registro).recibir({ cuerpoCrudo: cuerpo, marca, firma: firmar(cuerpo, marca, 'otroSecretoDeAlguienMas1234'), entrega: randomUUID() }, ahora, ENCENDIDO),
      ErrorNoAutenticado,
    );
    // La misma entrega bien firmada sí entra (lo que falla arriba es solo la firma).
    assert.equal((await entregar(cuerpo, { ahora })).procesado, true);
    assert.equal(await cuenta('etiqueta_acciones_pendientes'), antes.pendientes + 1);
  });

  it('la firma se compara en tiempo constante (crypto.timingSafeEqual), también cuando no coincide', async () => {
    const llamada = mock.method(crypto, 'timingSafeEqual');
    const cuerpo = cuerpoChatwoot({ conversacion: siguienteConversacion++ });
    await assert.rejects(entregar(cuerpo, { firma: `sha256=${'a'.repeat(64)}` }), ErrorNoAutenticado);
    assert.equal(llamada.mock.callCount(), 1, 'una firma mala del mismo largo pasa por timingSafeEqual');
    await entregar(cuerpo);
    assert.equal(llamada.mock.callCount(), 2, 'y la buena también');
  });

  it('la ruta es POST /api/webhooks/chatwoot-etiquetas, pública (la autentica la firma); la configuración exige pipeline:administrar', () => {
    const rutas = (controlador: Function) => {
      const base = String(Reflect.getMetadata(PATH_METADATA, controlador));
      const salida = new Map<string, { permiso?: string; publico?: boolean }>();
      for (const propiedad of Object.getOwnPropertyNames(controlador.prototype)) {
        const manejador = (controlador.prototype as Record<string, unknown>)[propiedad];
        if (propiedad === 'constructor' || typeof manejador !== 'function') continue;
        const camino = Reflect.getMetadata(PATH_METADATA, manejador) as string | undefined;
        if (camino === undefined) continue;
        const metodo = RequestMethod[Reflect.getMetadata(METHOD_METADATA, manejador) as RequestMethod];
        salida.set(`${metodo} /api/${base}/${camino}`.replace(/\/+$/, ''), {
          permiso: Reflect.getMetadata(PERMISO, manejador) as string | undefined,
          publico: Reflect.getMetadata(PUBLICO, manejador) as boolean | undefined,
        });
      }
      return salida;
    };
    assert.deepEqual([...rutas(ControladorWebhookChatwoot).entries()], [['POST /api/webhooks/chatwoot-etiquetas', { permiso: undefined, publico: true }]]);
    const config = [...rutas(ControladorEquiposAccionesPipeline).entries()].filter(([ruta]) => ruta.includes('/etiquetas/'));
    assert.deepEqual(config.map(([ruta]) => ruta).sort(), [
      'DELETE /api/pipeline-asesoras/etiquetas/reglas/:id',
      'GET /api/pipeline-asesoras/etiquetas/estado',
      'GET /api/pipeline-asesoras/etiquetas/registro',
      'GET /api/pipeline-asesoras/etiquetas/reglas',
      'PATCH /api/pipeline-asesoras/etiquetas/reglas/:id',
      'POST /api/pipeline-asesoras/etiquetas/reglas',
    ]);
    for (const [, meta] of config) assert.deepEqual(meta, { permiso: 'pipeline:administrar', publico: undefined });
  });
});

describe('receptor por HTTP (Nest con rawBody y el filtro de errores del CRM)', () => {
  let app: INestApplication;
  let base: string;
  const previo = { ...process.env };

  before(async () => {
    Object.assign(process.env, ENCENDIDO);
    @Module({
      controllers: CONTROLADORES_CHATWOOT_WEBHOOK,
      providers: [...PROVEEDORES_CHATWOOT_WEBHOOK, RegistroReceptorEtiquetas, { provide: BaseDatos, useValue: baseConTransaccion(pg) }],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: false, rawBody: true });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app.close();
    process.env = previo;
  });

  it('sin firma: 401 con el cuerpo de error del CRM y nada guardado; firmada sobre los bytes crudos (con espacios): 200 y encola', async () => {
    await etiquetas().crear(admin, { etiqueta: 'asesoria', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/v' });
    const conversacion = siguienteConversacion++;
    const cuerpo = `  ${cuerpoChatwoot({ conversacion }).replace('{', '{ ')}  `;
    const eventos = await cuenta('chatwoot_eventos_etiqueta');
    const sin = await fetch(`${base}/api/webhooks/chatwoot-etiquetas`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: cuerpo });
    assert.equal(sin.status, 401);
    assert.equal(((await sin.json()) as { codigo: string }).codigo, 'no_autenticado');
    assert.equal(await cuenta('chatwoot_eventos_etiqueta'), eventos);
    const marca = segundos(new Date());
    const con = await fetch(`${base}/api/webhooks/chatwoot-etiquetas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Chatwoot-Timestamp': marca, 'X-Chatwoot-Signature': firmar(cuerpo, marca), 'X-Chatwoot-Delivery': randomUUID() },
      body: cuerpo,
    });
    assert.equal(con.status, 200);
    assert.deepEqual(await con.json(), { recibido: true, procesado: true, encoladas: 1, cortadas: 0 });
    assert.equal((await pendientes(conversacion)).length, 1);
  });
});

//*****************************************************************//
//****  Interruptores, idempotencia, cuenta y bandejas          ****//
//*****************************************************************//

describe('receptor autenticado', () => {
  it('apagado por defecto: CRM_ACCIONES_ETIQUETA vacío, «apagado» o «1» → 200 sin encolar; con CRM_PIPELINE_ACCIONES apagado, tampoco', async () => {
    await etiquetas().crear(admin, { etiqueta: 'asesoria', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/v' });
    const conversacion = siguienteConversacion++;
    for (const valor of [undefined, '', 'apagado', '1', 'ENCENDIDO ya']) {
      const entorno = { ...ENCENDIDO, CRM_ACCIONES_ETIQUETA: valor } as NodeJS.ProcessEnv;
      const r = await entregar(cuerpoChatwoot({ conversacion }), { entorno });
      assert.deepEqual([r.recibido, r.procesado], [true, false], String(valor));
      assert.match(r.motivo ?? '', /CRM_ACCIONES_ETIQUETA apagado/);
    }
    const sinEjecutor = await entregar(cuerpoChatwoot({ conversacion }), { entorno: { ...ENCENDIDO, CRM_PIPELINE_ACCIONES: '' } as NodeJS.ProcessEnv });
    assert.equal(sinEjecutor.procesado, false);
    assert.match(sinEjecutor.motivo ?? '', /CRM_PIPELINE_ACCIONES apagado/);
    assert.deepEqual(await pendientes(conversacion), []);
    const ev = await pg.query(`SELECT 1 FROM chatwoot_eventos_etiqueta WHERE chatwoot_conversacion_id = $1`, [conversacion]);
    assert.equal(ev.rows.length, 0, 'apagado no guarda ni el evento');
    assert.deepEqual([registro.ultimoEvento()?.autenticado, registro.ultimoEvento()?.procesado], [true, false]);
  });

  it('etiqueta añadida: encola una por regla activa, con la cadena y la profundidad; quitada (o sin cambio de etiquetas): no encola', async () => {
    const r1 = await etiquetas().crear(admin, { etiqueta: 'asesoria', tipo: 'webhook', nombre: 'Avisar 1', url: 'https://hooks.ejemplo.com/1' });
    const apagada = await etiquetas().crear(admin, { etiqueta: 'asesoria', tipo: 'webhook', nombre: 'Avisar 2', url: 'https://hooks.ejemplo.com/2' });
    await etiquetas().editar(admin, apagada.id, { activa: false });
    await etiquetas().crear(admin, { etiqueta: 'otra', tipo: 'webhook', nombre: 'Otra', url: 'https://hooks.ejemplo.com/3' });
    const conversacion = siguienteConversacion++;
    const r = await entregar(cuerpoChatwoot({ conversacion, antes: ['frio'], despues: ['frio', 'Asesoria'] }));
    assert.deepEqual(r, { recibido: true, procesado: true, encoladas: 1, cortadas: 0 });
    const [fila] = await pendientes(conversacion);
    assert.deepEqual([fila?.regla_id, fila?.tipo, fila?.estado, fila?.profundidad, fila?.cadena_reglas], [r1.id, 'webhook', 'pendiente', 1, [r1.id]]);

    const quitada = await entregar(cuerpoChatwoot({ conversacion, antes: ['frio', 'asesoria'], despues: ['frio'] }));
    assert.deepEqual([quitada.procesado, quitada.motivo], [false, 'No se añadió ninguna etiqueta: no se dispara nada.']);
    const otroCambio = cuerpoChatwoot({ conversacion }).replace(/"changed_attributes":\[.*\]/, '"changed_attributes":[{"status":{"previous_value":"open","current_value":"resolved"}}]');
    assert.equal((await entregar(otroCambio)).procesado, false);
    assert.equal((await pendientes(conversacion)).length, 1, 'quitar no encola');
  });

  it('el mismo evento dos veces se procesa una vez: misma entrega (reintento) o mismo cambio con otra entrega', async () => {
    await etiquetas().crear(admin, { etiqueta: 'asesoria', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/v' });
    const conversacion = siguienteConversacion++;
    const cuerpo = cuerpoChatwoot({ conversacion });
    const entrega = randomUUID();
    assert.equal((await entregar(cuerpo, { entrega })).procesado, true);
    const repetida = await entregar(cuerpo, { entrega });
    assert.deepEqual([repetida.procesado, repetida.duplicado], [false, true]);
    const otraEntrega = await entregar(cuerpo, { entrega: randomUUID() });
    assert.deepEqual([otraEntrega.procesado, otraEntrega.duplicado], [false, true]);
    // A la vez (dos entregas iguales en paralelo): una sola.
    const cuerpo2 = cuerpoChatwoot({ conversacion });
    const dos = await Promise.all([entregar(cuerpo2), entregar(cuerpo2)]);
    assert.deepEqual(dos.map(x => x.procesado).sort(), [false, true]);
    assert.equal((await pendientes(conversacion)).length, 2, 'una por evento distinto');
    const eventos = await pg.query(`SELECT 1 FROM chatwoot_eventos_etiqueta WHERE chatwoot_conversacion_id = $1`, [conversacion]);
    assert.equal(eventos.rows.length, 2);
    // La base también: el mismo evento no entra dos veces.
    await assert.rejects(
      pg.query(`INSERT INTO etiqueta_acciones_pendientes (id, cuenta_id, evento_id, regla_id, tipo, nombre, etiqueta, url, chatwoot_conversacion_id, cadena_reglas, profundidad)
                SELECT gen_random_uuid(), cuenta_id, evento_id, regla_id, tipo, nombre, etiqueta, url, chatwoot_conversacion_id, cadena_reglas, profundidad
                FROM etiqueta_acciones_pendientes WHERE chatwoot_conversacion_id = $1 LIMIT 1`, [conversacion]),
      /etiqueta_acciones_pendientes_unica/,
    );
  });

  it('solo la cuenta de Chatwoot y las bandejas configuradas; otro evento, no', async () => {
    await etiquetas().crear(admin, { etiqueta: 'asesoria', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/v' });
    const conversacion = siguienteConversacion++;
    const casos: [string, NodeJS.ProcessEnv | undefined, RegExp][] = [
      [cuerpoChatwoot({ conversacion, cuenta: 2 }), undefined, /Otra cuenta/],
      [cuerpoChatwoot({ conversacion, bandeja: 5 }), undefined, /Bandeja no configurada/],
      [cuerpoChatwoot({ conversacion }), { ...ENCENDIDO, CRM_ACCIONES_ETIQUETA_BANDEJAS: '' } as NodeJS.ProcessEnv, /Bandeja no configurada/],
      [cuerpoChatwoot({ conversacion }), { ...ENCENDIDO, CHATWOOT_CUENTA_ID: '' } as NodeJS.ProcessEnv, /Otra cuenta/],
      [cuerpoChatwoot({ conversacion, evento: 'message_created' }), undefined, /solo se procesa conversation_updated/],
      ['[1,2,3]', undefined, /no es un objeto JSON/],
    ];
    for (const [cuerpo, entorno, motivo] of casos) {
      const r = await entregar(cuerpo, { entorno });
      assert.equal(r.procesado, false);
      assert.match(r.motivo ?? '', motivo);
    }
    assert.deepEqual(await pendientes(conversacion), []);
    assert.equal((await entregar(cuerpoChatwoot({ conversacion, bandeja: 7 }))).procesado, true, 'la otra bandeja configurada sí');
    assert.deepEqual(configuracionReceptor({ CRM_ACCIONES_ETIQUETA_BANDEJAS: ' 7, 4,x,-1,4 ', CHATWOOT_CUENTA_ID: '1' } as NodeJS.ProcessEnv).bandejas, [4, 7]);
  });

  it('guarda solo ids y etiquetas: ni el texto del mensaje ni los datos del contacto', async () => {
    await etiquetas().crear(admin, { etiqueta: 'asesoria', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/v' });
    const conversacion = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion, antes: ['frio'], despues: ['asesoria'] }));
    const filas = await pg.query<{ t: string }>(
      `SELECT row_to_json(e)::text AS t FROM chatwoot_eventos_etiqueta e WHERE chatwoot_conversacion_id = $1
       UNION ALL SELECT row_to_json(p)::text FROM etiqueta_acciones_pendientes p WHERE chatwoot_conversacion_id = $1`,
      [conversacion],
    );
    assert.equal(filas.rows.length, 2);
    for (const { t } of filas.rows) assert.doesNotMatch(t, /Mensaje de prueba|Contacto \[EJEMPLO\]|ejemplo\.invalid|9001/);
    // Tampoco en el registro en memoria que enseña /panel/equipos (A-ETQ).
    assert.doesNotMatch(JSON.stringify(registro.ultimoEvento()), /Mensaje de prueba|Contacto \[EJEMPLO\]|ejemplo\.invalid|9001/);
    const ev = await pg.query<{ etiquetas_anadidas: string[]; etiquetas_quitadas: string[]; bandeja_id: number; chatwoot_cuenta_id: number }>(
      `SELECT etiquetas_anadidas, etiquetas_quitadas, bandeja_id, chatwoot_cuenta_id FROM chatwoot_eventos_etiqueta WHERE chatwoot_conversacion_id = $1`,
      [conversacion],
    );
    assert.deepEqual(ev.rows[0], { etiquetas_anadidas: ['asesoria'], etiquetas_quitadas: ['frio'], bandeja_id: 4, chatwoot_cuenta_id: 1 });
  });

  it('cambioDeEtiquetas: la forma de Chatwoot (arreglo) y la de objeto; minúsculas; sin repetidas; ignora lo que no es etiqueta', () => {
    // también las que quedaron (`actuales`), para la temperatura a mano.
    assert.deepEqual(cambioDeEtiquetas([{ status: {} }, { label_list: { previous_value: ['a'], current_value: ['A', 'b', 'b', ' c ', 'con espacio', 3] } }]), { anadidas: ['b', 'c'], quitadas: [], actuales: ['a', 'b', 'c'] });
    assert.deepEqual(cambioDeEtiquetas({ label_list: { previous_value: ['x', 'y'], current_value: null } }), { anadidas: [], quitadas: ['x', 'y'], actuales: [] });
    assert.equal(cambioDeEtiquetas([{ custom_attributes: {} }]), null);
    assert.equal(cambioDeEtiquetas(undefined), null);
  });
});

//*****************************************************************//
//****  Mover por etiqueta: un solo pipeline y visibilidad       ****//
//*****************************************************************//

describe('mover por etiqueta', () => {
  it('entra al pipeline; si está en otro sin equipos, se traslada (una persona en un solo pipeline); queda como Chatwoot, sin persona que mueva, con la regla en la auditoría', async () => {
    const destino = await pipelineCon('Destino', ['Nuevo', 'Asesoría']);
    const otro = await pipelineCon('Otro', ['Uno'], 'marketing');
    const regla = await etiquetas().crear(admin, { etiqueta: 'agendar', tipo: 'mover_etapa', nombre: 'A asesoría', etapaId: etapa(destino, 'Asesoría') });
    assert.deepEqual([regla.pipelineId, regla.etapaNombre], [destino.id, 'Asesoría']);
    const libre = await crearLead(pg, cuentaId);
    const enOtro = await crearLead(pg, cuentaId);
    await casosPipeline().mover(admin, otro.id, { persona: { tipo: 'lead', id: enOtro }, etapaId: etapa(otro, 'Uno') });
    const c1 = siguienteConversacion++;
    const c2 = siguienteConversacion++;
    const d = ejecutor({ personas: new Map([[c1, { tipo: 'lead', id: libre }], [c2, { tipo: 'lead', id: enOtro }]]) });
    await entregar(cuerpoChatwoot({ conversacion: c1, despues: ['agendar'] }));
    await entregar(cuerpoChatwoot({ conversacion: c2, despues: ['agendar'] }));
    const resumen = await d.ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO_EJECUTOR);
    assert.equal(resumen.hechas, 2);
    assert.deepEqual(await posicionesDe(libre), [{ pipeline_id: destino.id, etapa_id: etapa(destino, 'Asesoría'), movido_por: null }]);
    assert.deepEqual(await posicionesDe(enOtro), [{ pipeline_id: destino.id, etapa_id: etapa(destino, 'Asesoría'), movido_por: null }], 'sale del otro: un solo pipeline');
    const mov = await pg.query<{ origen: string; tipo: string; movido_por: string | null }>(`SELECT origen, tipo, movido_por FROM pipeline_movimientos WHERE lead_id = $1 ORDER BY movido_en DESC LIMIT 1`, [enOtro]);
    assert.deepEqual(mov.rows[0], { origen: 'chatwoot', tipo: 'cambio_de_pipeline', movido_por: null });
    const audit = (await auditoriaDe(pg, 'pipeline_persona_movida')).filter(a => a.recurso_id === libre);
    assert.deepEqual([audit[0]?.actor_id, audit[0]?.despues.regla, audit[0]?.despues.etiqueta, audit[0]?.despues.profundidad], [null, regla.id, 'agendar', 1]);
    const [fila] = await pendientes(c1);
    assert.deepEqual([fila?.estado, fila?.lead_id], ['hecha', libre]);
  });

  it('visibilidad por equipo: no saca a nadie de un pipeline de otro equipo («omitida», no se mueve); sí si comparten equipo activo; desactivar el equipo vuelve a cerrar', async () => {
    const destino = await pipelineCon('Destino equipo', ['Nuevo', 'Asesoría']);
    const ajeno = await pipelineCon('Ajeno', ['Uno'], 'marketing');
    const equipoAjeno = await equipos().crearEquipo(admin, { nombre: `Marketing ${randomUUID().slice(0, 6)} [EJEMPLO]`, area: 'marketing' });
    await equipos().fijarAcceso(admin, ajeno.id, { equipos: [equipoAjeno.id] });
    await etiquetas().crear(admin, { etiqueta: 'agendar', tipo: 'mover_etapa', nombre: 'A asesoría', etapaId: etapa(destino, 'Asesoría') });
    const lead = await crearLead(pg, cuentaId);
    await casosPipeline().mover(admin, ajeno.id, { persona: { tipo: 'lead', id: lead }, etapaId: etapa(ajeno, 'Uno') });
    const conversacion = siguienteConversacion++;
    const personas = new Map([[conversacion, { tipo: 'lead' as const, id: lead }]]);

    await entregar(cuerpoChatwoot({ conversacion, despues: ['agendar'] }));
    const r1 = await ejecutor({ personas }).ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO_EJECUTOR);
    assert.equal(r1.omitidas, 1);
    assert.deepEqual((await posicionesDe(lead)).map(p => p.pipeline_id), [ajeno.id], 'sigue en el pipeline de su equipo');
    assert.match((await pendientes(conversacion))[0]?.ultimo_error ?? '', /otro equipo: la regla no la mueve/);

    // El destino comparte un equipo activo con el pipeline donde está: sí se traslada.
    await equipos().fijarAcceso(admin, destino.id, { equipos: [equipoAjeno.id] });
    await entregar(cuerpoChatwoot({ conversacion, antes: [], despues: ['agendar'] }));
    const r2 = await ejecutor({ personas }).ejecutor.ejecutar(new Date(Date.now() + 2_000), ENCENDIDO_EJECUTOR);
    assert.equal(r2.hechas, 1);
    assert.deepEqual((await posicionesDe(lead)).map(p => p.pipeline_id), [destino.id]);

    // Equipo desactivado: falla cerrado (como en la visibilidad de las personas).
    await casosPipeline().mover(admin, ajeno.id, { persona: { tipo: 'lead', id: lead }, etapaId: etapa(ajeno, 'Uno') });
    await equipos().editarEquipo(admin, equipoAjeno.id, { activo: false });
    await entregar(cuerpoChatwoot({ conversacion, despues: ['agendar'] }));
    const r3 = await ejecutor({ personas }).ejecutor.ejecutar(new Date(Date.now() + 3_000), ENCENDIDO_EJECUTOR);
    assert.equal(r3.omitidas, 1);
    assert.deepEqual((await posicionesDe(lead)).map(p => p.pipeline_id), [ajeno.id]);
  });

  it('sin ficha en el CRM, un cliente hacia un pipeline de leads o la regla desactivada: «omitida» sin mover; si Chatwoot no responde, se reintenta', async () => {
    const destino = await pipelineCon('Destino omitir', ['Nuevo', 'Asesoría']);
    const regla = await etiquetas().crear(admin, { etiqueta: 'agendar', tipo: 'mover_etapa', nombre: 'A asesoría', etapaId: etapa(destino, 'Asesoría') });
    const cliente = await crearCliente(pg, cuentaId, { telefono: '' });
    const sinFicha = siguienteConversacion++;
    const deCliente = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion: sinFicha, despues: ['agendar'] }));
    await entregar(cuerpoChatwoot({ conversacion: deCliente, despues: ['agendar'] }));
    const d = ejecutor({ personas: new Map([[deCliente, { tipo: 'cliente', id: cliente }]]) });
    assert.equal((await d.ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO_EJECUTOR)).omitidas, 2);
    assert.match((await pendientes(sinFicha))[0]?.ultimo_error ?? '', /no tiene ficha/);
    assert.match((await pendientes(deCliente))[0]?.ultimo_error ?? '', /es de leads/);

    const desactivada = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion: desactivada, despues: ['agendar'] }));
    await etiquetas().editar(admin, regla.id, { activa: false });
    assert.equal((await ejecutor().ejecutor.ejecutar(new Date(Date.now() + 2_000), ENCENDIDO_EJECUTOR)).omitidas, 1);
    assert.match((await pendientes(desactivada))[0]?.ultimo_error ?? '', /se desactivó o se borró/);

    await etiquetas().editar(admin, regla.id, { activa: true });
    const caido = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion: caido, despues: ['agendar'] }));
    const roto = ejecutor();
    (roto as unknown as { ejecutor: { personas: unknown } }).ejecutor.personas = { resolver: async () => { throw new Error('Chatwoot no responde'); } };
    const r = await roto.ejecutor.ejecutar(new Date(Date.now() + 3_000), ENCENDIDO_EJECUTOR);
    assert.equal(r.reintentos, 1);
    assert.deepEqual([(await pendientes(caido))[0]?.estado, (await pendientes(caido))[0]?.intentos], ['pendiente', 1]);
  });
});

//*****************************************************************//
//****  Bucles: tope de cadena                                  ****//
//*****************************************************************//

describe('tope de cadena', () => {
  it('a → mover a E1 (que pone b) → mover a E2 (que pone a): la misma regla no se dispara otra vez en la cadena', async () => {
    process.env['CRM_PIPELINE_ACCIONES'] = 'encendido'; // las acciones de etapa se encolan al mover
    const p = await pipelineCon('Cadena', ['Nuevo', 'E1', 'E2']);
    await accionesEtapa().crear(admin, etapa(p, 'E1'), { tipo: 'etiqueta_chatwoot', nombre: 'Pone b', etiqueta: 'b' });
    await accionesEtapa().crear(admin, etapa(p, 'E2'), { tipo: 'etiqueta_chatwoot', nombre: 'Pone a', etiqueta: 'a' });
    const r1 = await etiquetas().crear(admin, { etiqueta: 'a', tipo: 'mover_etapa', nombre: 'a a E1', etapaId: etapa(p, 'E1') });
    const r2 = await etiquetas().crear(admin, { etiqueta: 'b', tipo: 'mover_etapa', nombre: 'b a E2', etapaId: etapa(p, 'E2') });
    const lead = await crearLead(pg, cuentaId);
    const conversacion = siguienteConversacion++;
    const d = ejecutor({ personas: new Map([[conversacion, { tipo: 'lead', id: lead }]]) });
    let t = Date.now();
    const vuelta = async () => {
      t += 60_000;
      return d.ejecutor.ejecutar(new Date(t), ENCENDIDO_EJECUTOR);
    };

    // Una persona pone «a» en Chatwoot.
    assert.deepEqual(await entregar(cuerpoChatwoot({ conversacion, despues: ['a'] })), { recibido: true, procesado: true, encoladas: 1, cortadas: 0 });
    await vuelta(); // R1 mueve a E1 → encola «pone b» con la cadena [R1]
    await vuelta(); // pone b: marca (b, [R1]) y lo pide a Chatwoot
    assert.deepEqual(d.etiquetasPuestas, [{ conversacion, poner: ['b'] }]);
    const etapaAcciones = await pg.query<{ cadena_reglas: string[]; estado: string }>(`SELECT cadena_reglas, estado FROM pipeline_acciones_pendientes WHERE lead_id = $1 ORDER BY creado_en`, [lead]);
    assert.deepEqual(etapaAcciones.rows, [{ cadena_reglas: [r1.id], estado: 'hecha' }]);

    // Chatwoot devuelve «b añadida»: sigue la cadena [R1] → R2 con [R1, R2].
    assert.equal((await entregar(cuerpoChatwoot({ conversacion, antes: ['a'], despues: ['a', 'b'] }))).encoladas, 1);
    await vuelta(); // R2 mueve a E2 → encola «pone a» con [R1, R2]
    await vuelta(); // pone a: marca (a, [R1, R2])
    assert.deepEqual(d.etiquetasPuestas.map(e => e.poner[0]), ['b', 'a']);
    const ultima = (await pendientes(conversacion)).at(-1);
    assert.deepEqual([ultima?.regla_id, ultima?.cadena_reglas, ultima?.profundidad], [r2.id, [r1.id, r2.id], 2]);

    // Una automatización de Chatwoot había quitado «a»; vuelve «a añadida» desde el CRM: R1 ya está en la cadena.
    const corte = await entregar(cuerpoChatwoot({ conversacion, antes: ['b'], despues: ['a', 'b'] }));
    assert.deepEqual(corte, { recibido: true, procesado: true, encoladas: 0, cortadas: 1 });
    const ev = await pg.query<{ acciones_cortadas: number }>(`SELECT acciones_cortadas FROM chatwoot_eventos_etiqueta WHERE chatwoot_conversacion_id = $1 ORDER BY recibido_en DESC LIMIT 1`, [conversacion]);
    assert.equal(ev.rows[0]?.acciones_cortadas, 1);
    assert.equal((await pendientes(conversacion)).length, 2, 'no hay una tercera vuelta de R1');
    assert.equal((await vuelta()).hechas, 0, 'y nada más que ejecutar');

    // Pasada la marca (10 min), una persona que vuelve a poner «a» empieza una cadena nueva.
    const nueva = await entregar(cuerpoChatwoot({ conversacion, antes: ['b'], despues: ['a', 'b'] }), { ahora: new Date(t + MARCA_VIGENCIA_MS + 1_000) });
    assert.equal(nueva.encoladas, 1);
  });

  it('tope de profundidad: con 3 reglas en la cadena no se dispara una cuarta; con 2, sí (y queda en profundidad 3)', async () => {
    const regla = await etiquetas().crear(admin, { etiqueta: 'd', tipo: 'webhook', nombre: 'Cuarta', url: 'https://hooks.ejemplo.com/d' });
    const conversacion = siguienteConversacion++;
    const marcar = async (cadena: string[]) =>
      pg.query(`INSERT INTO etiqueta_marcas_crm (id, cuenta_id, chatwoot_conversacion_id, etiqueta, cadena_reglas, expira_en) VALUES ($1, $2, $3, 'd', $4::uuid[], now() + interval '5 minutes')`, [randomUUID(), cuentaId, conversacion, cadena]);
    await marcar([randomUUID(), randomUUID(), randomUUID()]);
    assert.deepEqual(await entregar(cuerpoChatwoot({ conversacion, despues: ['d'] })), { recibido: true, procesado: true, encoladas: 0, cortadas: 1 });
    await marcar([randomUUID(), randomUUID()]);
    assert.equal((await entregar(cuerpoChatwoot({ conversacion, despues: ['d'] }))).encoladas, 1);
    const [fila] = await pendientes(conversacion);
    assert.deepEqual([fila?.regla_id, fila?.profundidad, fila?.cadena_reglas.length], [regla.id, 3, 3]);
    assert.equal(cadenaPermite(['x', 'y', 'z'], 'w'), false);
    assert.equal(cadenaPermite(['x', 'y'], 'x'), false);
    assert.equal(cadenaPermite(['x', 'y'], 'w'), true);
    // La base tampoco admite una profundidad que no cuadra con la cadena.
    await assert.rejects(pg.query(`UPDATE etiqueta_acciones_pendientes SET profundidad = 1 WHERE id = $1`, [fila!.id]), /etiqueta_acciones_pendientes_cadena/);
  });
});

//*****************************************************************//
//****  Webhook por etiqueta y el ejecutor                      ****//
//*****************************************************************//

describe('webhook por etiqueta y el ejecutor', () => {
  it('al configurar, solo https público (como las acciones de etapa); la base tampoco admite http', async () => {
    for (const url of ['http://hooks.ejemplo.com/a', 'https://127.0.0.1/a', 'https://10.1.2.3/a', 'https://crm-api/a', 'https://[::ffff:10.0.0.1]/a']) {
      await assert.rejects(etiquetas().crear(admin, { etiqueta: 'w', tipo: 'webhook', nombre: 'Avisar', url }), ErrorValidacion, url);
    }
    assert.deepEqual(await etiquetas().listar(admin), []);
    await assert.rejects(
      pg.query(`INSERT INTO etiqueta_reglas (id, cuenta_id, etiqueta, tipo, nombre, url) VALUES ($1, $2, 'w', 'webhook', 'x', 'http://hooks.ejemplo.com')`, [randomUUID(), cuentaId]),
      /etiqueta_reglas_forma/,
    );
  });

  it('2xx: «hecha», el cuerpo lleva ids (sin persona ni mensaje), X-CRM-Idempotencia y firma si hay secreto', async () => {
    const regla = await etiquetas().crear(admin, { etiqueta: 'w', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/etiqueta' });
    const conversacion = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion, despues: ['w'] }));
    const d = ejecutor({ webhook: () => 204 });
    const ahora = new Date(Date.now() + 1_000);
    const entorno = { ...ENCENDIDO_EJECUTOR, CRM_PIPELINE_WEBHOOK_SECRETO: 'secreto-de-prueba' } as NodeJS.ProcessEnv;
    assert.equal((await d.ejecutor.ejecutar(ahora, entorno)).hechas, 1);
    const [llamada] = d.llamadas;
    assert.equal(llamada?.url, 'https://hooks.ejemplo.com/etiqueta');
    const cuerpo = JSON.parse(llamada!.cuerpo) as Record<string, any>;
    assert.deepEqual(Object.keys(cuerpo).sort(), ['conversacion', 'etiqueta', 'evento', 'eventoId', 'id', 'ocurridoEn', 'profundidad', 'regla']);
    assert.deepEqual([cuerpo['evento'], cuerpo['etiqueta'], cuerpo['conversacion'], cuerpo['regla'].id, cuerpo['profundidad']], ['chatwoot.etiqueta', 'w', { id: conversacion }, regla.id, 1]);
    assert.doesNotMatch(llamada!.cuerpo, /Mensaje de prueba|Contacto|ejemplo\.invalid/);
    assert.equal(llamada!.cabeceras['X-CRM-Idempotencia'], cuerpo['id']);
    assert.equal(llamada!.cabeceras['X-CRM-Evento'], 'chatwoot.etiqueta');
    new VerificadorFirma('secreto-de-prueba').verificar(
      { cuerpoCrudo: llamada!.cuerpo, marcaTiempo: llamada!.cabeceras['X-CRM-Marca-Tiempo']!, firma: llamada!.cabeceras['X-CRM-Firma']!.replace('sha256=', '') },
      ahora,
    );
    assert.equal((await pendientes(conversacion))[0]?.estado, 'hecha');
  });

  it('webhook que siempre falla: los mismos reintentos y el mismo tope que las de etapa; una URL interna que entró por otro camino no se llama', async () => {
    await etiquetas().crear(admin, { etiqueta: 'w', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/falla' });
    const conversacion = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion, despues: ['w'] }));
    const d = ejecutor({ webhook: () => 503 });
    let ahora = new Date(Date.now() + 1_000);
    for (let intento = 1; intento <= MAX_INTENTOS; intento += 1) {
      await d.ejecutor.ejecutar(ahora, ENCENDIDO_EJECUTOR);
      ahora = new Date(ahora.getTime() + 31 * 60_000);
    }
    const [fila] = await pendientes(conversacion);
    assert.deepEqual([fila?.estado, fila?.intentos], ['fallida', MAX_INTENTOS]);
    await d.ejecutor.ejecutar(new Date(ahora.getTime() + 86_400_000), ENCENDIDO_EJECUTOR);
    assert.equal(d.llamadas.length, MAX_INTENTOS);

    const otra = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion: otra, despues: ['w'] }));
    await pg.query(`UPDATE etiqueta_acciones_pendientes SET url = 'https://10.0.0.9/x' WHERE chatwoot_conversacion_id = $1`, [otra]);
    const d2 = ejecutor();
    assert.equal((await d2.ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO_EJECUTOR)).reintentos, 1);
    assert.equal(d2.llamadas.length, 0);
    assert.match((await pendientes(otra))[0]?.ultimo_error ?? '', /no permitida/);
  });

  it('olvido (RETENCION_DIAS): lo terminado y el evento sin pendientes se borran pasados 90 días (A-ETQ)', async () => {
    await etiquetas().crear(admin, { etiqueta: 'w', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/x' });
    const conversacion = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion, despues: ['w'] }));
    const d = ejecutor();
    await d.ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO_EJECUTOR);
    assert.equal((await pendientes(conversacion))[0]?.estado, 'hecha');
    await d.ejecutor.ejecutar(new Date(Date.now() + 91 * 86_400_000), ENCENDIDO_EJECUTOR);
    assert.deepEqual(await pendientes(conversacion), []);
    const ev = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM chatwoot_eventos_etiqueta WHERE chatwoot_conversacion_id = $1`, [conversacion]);
    assert.equal(ev.rows[0]!.n, 0);
  });

  it('CRM_PIPELINE_ACCIONES manda sobre el ejecutor: apagado, lo encolado por etiqueta queda «omitida» y no se llama a nadie', async () => {
    await etiquetas().crear(admin, { etiqueta: 'w', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/x' });
    const conversacion = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion, despues: ['w'] }));
    const d = ejecutor();
    const resumen = await d.ejecutor.ejecutar(new Date(Date.now() + 1_000), {} as NodeJS.ProcessEnv);
    assert.equal(resumen.estado, 'apagado');
    assert.equal(d.llamadas.length, 0);
    const [fila] = await pendientes(conversacion);
    assert.equal(fila?.estado, 'omitida');
    assert.match(fila?.ultimo_error ?? '', /acciones automáticas del pipeline están apagadas/);
  });

  it('supresión: borrar al lead se lleva sus acciones por etiqueta; borrar la regla deja lo encolado «omitida»', async () => {
    const destino = await pipelineCon('Supresión', ['Nuevo', 'Asesoría']);
    await etiquetas().crear(admin, { etiqueta: 'agendar', tipo: 'mover_etapa', nombre: 'A asesoría', etapaId: etapa(destino, 'Asesoría') });
    const lead = await crearLead(pg, cuentaId);
    const conversacion = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion, despues: ['agendar'] }));
    await ejecutor({ personas: new Map([[conversacion, { tipo: 'lead', id: lead }]]) }).ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO_EJECUTOR);
    assert.equal((await pendientes(conversacion)).length, 1);
    await pg.query(`DELETE FROM leads WHERE id = $1`, [lead]);
    assert.deepEqual(await pendientes(conversacion), []);

    const regla = await etiquetas().crear(admin, { etiqueta: 'w2', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/x' });
    const otra = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion: otra, despues: ['w2'] }));
    await etiquetas().borrar(admin, regla.id);
    const d = ejecutor();
    assert.equal((await d.ejecutor.ejecutar(new Date(Date.now() + 2_000), ENCENDIDO_EJECUTOR)).omitidas, 1);
    assert.equal(d.llamadas.length, 0);
  });
});

//*****************************************************************//
//****  Configurar las reglas en /panel/equipos                  ****//
//*****************************************************************//

describe('configurar reglas', () => {
  it('crear, listar, desactivar y borrar; la etiqueta con formato de Chatwoot; máximo por etiqueta; la asesora no configura', async () => {
    const p = await pipelineCon('Config', ['Nuevo', 'Asesoría']);
    await assert.rejects(etiquetas().crear(admin, { etiqueta: 'con espacio', tipo: 'webhook', nombre: 'X', url: 'https://hooks.ejemplo.com/x' }), ErrorValidacion);
    await assert.rejects(etiquetas().crear(admin, { etiqueta: 'ok', tipo: 'mover_etapa', nombre: 'X' }), ErrorValidacion, 'mover sin etapa');
    await assert.rejects(etiquetas().crear(admin, { etiqueta: 'ok', tipo: 'mover_etapa', nombre: 'X', etapaId: etapa(p, 'Nuevo'), url: 'https://hooks.ejemplo.com/x' }), ErrorValidacion);
    await assert.rejects(etiquetas().crear(admin, { etiqueta: 'ok', tipo: 'webhook', nombre: 'X', url: 'https://hooks.ejemplo.com/x', etapaId: etapa(p, 'Nuevo') }), ErrorValidacion);
    await assert.rejects(etiquetas().crear(admin, { etiqueta: 'ok', tipo: 'enviar_mensaje', nombre: 'X' }), ErrorValidacion);
    await assert.rejects(etiquetas().crear(admin, { etiqueta: 'ok', tipo: 'mover_etapa', nombre: 'X', etapaId: randomUUID() }), ErrorNoEncontrado);
    const mover = await etiquetas().crear(admin, { etiqueta: ' Agendar-Asesoria ', tipo: 'mover_etapa', nombre: 'Mover', etapaId: etapa(p, 'Asesoría') });
    assert.deepEqual([mover.etiqueta, mover.tipo, mover.pipelineId, mover.etapaId, mover.url, mover.activa], ['agendar-asesoria', 'mover_etapa', p.id, etapa(p, 'Asesoría'), null, true]);
    assert.equal((await etiquetas().editar(admin, mover.id, { activa: false })).activa, false);
    await assert.rejects(etiquetas().editar(admin, mover.id, { etiqueta: 'otra' }), ErrorValidacion);
    for (let i = 0; i < 4; i += 1) await etiquetas().crear(admin, { etiqueta: 'agendar-asesoria', tipo: 'webhook', nombre: `W${i}`, url: `https://hooks.ejemplo.com/${i}` });
    await assert.rejects(etiquetas().crear(admin, { etiqueta: 'agendar-asesoria', tipo: 'webhook', nombre: 'Sexta', url: 'https://hooks.ejemplo.com/6' }), ErrorValidacion);
    assert.equal((await etiquetas().listar(admin)).length, 5);
    assert.deepEqual(await etiquetas().borrar(admin, mover.id), { borrada: true });
    await assert.rejects(etiquetas().crear(asesora, { etiqueta: 'mia', tipo: 'webhook', nombre: 'Mía', url: 'https://hooks.ejemplo.com/m' }), ErrorProhibido);
    await assert.rejects(etiquetas().estado(asesora), ErrorProhibido);
    await assert.rejects(etiquetas().registro(asesora, undefined, undefined), ErrorProhibido);
    // Una etapa de un pipeline desactivado no es destino.
    await casosPipeline().editarPipeline(admin, p.id, { activo: false });
    await assert.rejects(etiquetas().crear(admin, { etiqueta: 'tarde', tipo: 'mover_etapa', nombre: 'X', etapaId: etapa(p, 'Nuevo') }), ErrorValidacion);
    // Borrar la etapa se lleva sus reglas (como las acciones de etapa).
    const q = await pipelineCon('Config 2', ['Nuevo', 'Fin']);
    await etiquetas().crear(admin, { etiqueta: 'fin', tipo: 'mover_etapa', nombre: 'A fin', etapaId: etapa(q, 'Fin') });
    await casosPipeline().borrarEtapa(admin, etapa(q, 'Fin'), undefined);
    assert.equal((await etiquetas().listar(admin)).filter(r => r.etiqueta === 'fin').length, 0);
  });

  it('el estado dice que está apagado por defecto y qué le falta al receptor; con todo puesto, lo dice también', async () => {
    const vacio = await etiquetas().estado(admin, {} as NodeJS.ProcessEnv);
    assert.deepEqual(
      { ...vacio, ultimoEvento: null },
      {
        encendidas: false,
        interruptor: 'CRM_ACCIONES_ETIQUETA',
        ejecutorEncendido: false,
        interruptorEjecutor: 'CRM_PIPELINE_ACCIONES',
        secretoConfigurado: false,
        cuentaChatwoot: null,
        bandejas: [],
        profundidadMax: 3,
        maxIntentos: MAX_INTENTOS,
        ruta: '/api/webhooks/chatwoot-etiquetas',
        ultimoEvento: null,
      },
    );
    const lleno = await etiquetas().estado(admin, ENCENDIDO);
    assert.deepEqual([lleno.encendidas, lleno.ejecutorEncendido, lleno.secretoConfigurado, lleno.cuentaChatwoot, lleno.bandejas], [true, true, true, 1, [4, 7]]);
    assert.equal(JSON.stringify(lleno).includes(SECRETO), false, 'el estado nunca devuelve el secreto');
  });

  it('el registro: lo encolado con su estado, sin datos de la persona; otra cuenta no lo ve', async () => {
    await etiquetas().crear(admin, { etiqueta: 'w', tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/registro?token=no-se-ve' });
    const conversacion = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion, despues: ['w'] }));
    const filas = (await etiquetas().registro(admin, 'pendiente', '10')).filter(f => f.conversacionId === conversacion);
    assert.equal(filas.length, 1);
    assert.deepEqual([filas[0]?.destino, filas[0]?.etiqueta, filas[0]?.profundidad, filas[0]?.persona, filas[0]?.estado], ['hooks.ejemplo.com', 'w', 1, null, 'pendiente']);
    await assert.rejects(etiquetas().registro(admin, 'rara', undefined), ErrorValidacion);
    const otra = await crearCuenta(pg);
    const adminOtra = contextoDe(otra, await crearUsuario(pg, otra, 'Admin otra', ['ADMIN']));
    assert.deepEqual(await etiquetas().registro(adminOtra, undefined, undefined), []);
    assert.deepEqual(await etiquetas().listar(adminOtra), []);
  });
});
