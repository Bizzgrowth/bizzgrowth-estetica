import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { PipelineVista } from '../../contratos/src/index';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import {
  ESPERA_BASE_MS,
  MAX_INTENTOS,
  esIpPublica,
  esperaTras,
  validarUrlWebhook,
} from '../src/modulos/pipeline-asesoras/acciones-etapa';
import { CasosAccionesPipeline } from '../src/modulos/pipeline-asesoras/casos-acciones-pipeline';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { EjecutorAccionesPipeline, crearLookupSeguro, type PuertoWebhook } from '../src/modulos/pipeline-asesoras/ejecutor-acciones-pipeline';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { VerificadorFirma } from '../src/nucleo/firma-webhook';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * acciones al cambiar de etapa, APAGADAS por defecto (
 * después de; CIERRE, 032), contra PostgreSQL real (PGlite).
 *
 * Lo que se fija: un webhook solo a https público (nunca `http://`,
 * `127.0.0.1`, `10.x`, `localhost` ni nombres internos) al configurarlo y al
 * resolver el DNS; mover encola las acciones activas de la etapa EN LA MISMA
 * transacción (si el movimiento falla, no queda nada; si encolar falla, no se
 * mueve); con el interruptor apagado no se encola ni se ejecuta; reintentos
 * con espera creciente y tope: «fallida» tras el máximo, sin más llamadas.
 * Ninguna prueba sale a la red: Chatwoot y el webhook son dobles.
 */

const INTERRUPTOR = 'CRM_PIPELINE_ACCIONES';

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

afterEach(async () => {
  delete process.env[INTERRUPTOR];
  // El ejecutor recorre la cola de TODAS las cuentas: cada prueba empieza sin pendientes de las anteriores.
  await pg.query(`UPDATE pipeline_acciones_pendientes SET estado = 'omitida', terminado_en = now() WHERE estado = 'pendiente'`);
});

const encender = () => {
  process.env[INTERRUPTOR] = 'encendido';
};
const ENCENDIDO = { [INTERRUPTOR]: 'encendido' } as NodeJS.ProcessEnv;
const APAGADO = {} as NodeJS.ProcessEnv;

const sinChatwoot = { resolver: async () => assert.fail('este archivo no resuelve conversaciones') };
const casosCon = (db: unknown) => new CasosPipelineAsesoras(db as never, cifradorTransparente as never, new Auditor(baseConTransaccion(pg) as never), sinChatwoot as never);
const casos = () => casosCon(baseConTransaccion(pg));
const acciones = () => new CasosAccionesPipeline(baseConTransaccion(pg) as never, new Auditor(baseConTransaccion(pg) as never));

/** Dobles del ejecutor: Chatwoot, sus conversaciones y el webhook. Registran lo que se les pide. */
function dobles(opciones: { webhook?: (url: string) => number | Error; conversaciones?: ConversacionDerivada[]; disponible?: boolean } = {}) {
  const etiquetas: { conversacion: number; quitar: readonly string[]; poner: readonly string[] }[] = [];
  const llamadas: { url: string; cabeceras: Record<string, string>; cuerpo: string }[] = [];
  const webhook: PuertoWebhook = {
    async enviar(url, datos) {
      llamadas.push({ url, cabeceras: datos.cabeceras, cuerpo: datos.cuerpo });
      const r = opciones.webhook ? opciones.webhook(url) : 200;
      if (r instanceof Error) throw r;
      return { estado: r };
    },
  };
  const chatwoot = {
    configurada: () => true,
    async cambiarEtiquetas(conversacion: number, quitar: readonly string[], poner: readonly string[]) {
      etiquetas.push({ conversacion, quitar, poner });
    },
  };
  const conversaciones = {
    estado: () => ({ disponible: opciones.disponible ?? true }) as never,
    todas: () => opciones.conversaciones ?? [],
  };
  const ejecutor = new EjecutorAccionesPipeline(
    baseConTransaccion(pg) as never,
    { modoProceso: 'api' } as never,
    conversaciones as never,
    chatwoot as never,
    webhook,
  );
  return { ejecutor, etiquetas, llamadas };
}

async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']));
  const asesora = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']));
  let pipeline = await casos().crearPipeline(admin, { nombre: `P ${randomUUID().slice(0, 8)}`, equipo: 'contact_center', tipoPersona: 'lead' });
  for (const nombre of ['Nuevo', 'Asesoría', 'Caliente']) pipeline = await casos().crearEtapa(admin, pipeline.id, { nombre });
  return { cuentaId, admin, asesora, pipeline };
}

function etapa(vista: PipelineVista, nombre: string): string {
  const e = vista.etapas.find(x => x.nombre === nombre);
  assert.ok(e, nombre);
  return e.id;
}

async function pendientes(cuentaId: string) {
  const r = await pg.query<{ id: string; accion_id: string | null; movimiento_id: string; tipo: string; etiqueta: string | null; url: string | null; estado: string; intentos: number; ultimo_error: string | null; proximo_intento_en: Date; lead_id: string | null; origen: string }>(
    `SELECT id, accion_id, movimiento_id, tipo, etiqueta, url, estado, intentos, ultimo_error, proximo_intento_en, lead_id, origen
     FROM pipeline_acciones_pendientes WHERE cuenta_id = $1 ORDER BY creado_en, nombre`,
    [cuentaId],
  );
  return r.rows;
}

async function posicionDe(leadId: string) {
  const r = await pg.query<{ etapa_id: string }>(`SELECT etapa_id FROM pipeline_posiciones WHERE lead_id = $1`, [leadId]);
  return r.rows[0]?.etapa_id ?? null;
}

async function movimientosDe(leadId: string) {
  const r = await pg.query<{ id: string; etapa_destino_nombre: string }>(`SELECT id, etapa_destino_nombre FROM pipeline_movimientos WHERE lead_id = $1 ORDER BY movido_en`, [leadId]);
  return r.rows;
}

//*****************************************************************//
//****  Webhook: solo https público                             ****//
//*****************************************************************//

describe('URL del webhook', () => {
  it('rechaza http://, direcciones IP privadas, de bucle y reservadas (también en IPv6), localhost y nombres internos', () => {
    const rechazadas = [
      'http://hooks.ejemplo.com/x',
      'ftp://hooks.ejemplo.com/x',
      'https://127.0.0.1/x',
      'https://127.8.9.10/x',
      'https://10.0.0.5/x',
      'https://10.255.1.2:8443/x',
      'https://172.16.0.1/x',
      'https://172.31.255.255/x',
      'https://192.168.1.10/x',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.0.1/x',
      'https://0.0.0.0/x',
      'https://2130706433/x',
      'https://0x7f.1/x',
      'https://[::1]/x',
      'https://[::ffff:10.0.0.1]/x',
      'https://[::ffff:127.0.0.1]/x',
      'https://[fd00::1]/x',
      'https://[fe80::1]/x',
      'https://[64:ff9b::a00:1]/x',
      'https://[2002:a00:1::]/x',
      'https://localhost/x',
      'https://api.localhost/x',
      'https://crm-api/x',
      'https://postgres:5432/x',
      'https://chatwoot.internal/x',
      'https://impresora.local/x',
      'https://usuario:clave@hooks.ejemplo.com/x',
      'no es una url',
      `https://hooks.ejemplo.com/${'a'.repeat(500)}`,
    ];
    for (const url of rechazadas) assert.throws(() => validarUrlWebhook(url), ErrorValidacion, url);
  });

  it('acepta https a un dominio o a una IP pública, y la normaliza', () => {
    assert.equal(validarUrlWebhook(' https://Hooks.Ejemplo.com/pipeline?x=1 '), 'https://hooks.ejemplo.com/pipeline?x=1');
    assert.equal(validarUrlWebhook('https://8.8.8.8/x'), 'https://8.8.8.8/x');
    assert.equal(validarUrlWebhook('https://[2606:4700::1111]/x'), 'https://[2606:4700::1111]/x');
    assert.ok(esIpPublica('172.32.0.1') && esIpPublica('100.128.0.1') && !esIpPublica('172.20.1.1'));
  });

  it('al llamar, el DNS también: un dominio que resuelve a una IP privada no conecta (rebinding)', async () => {
    const resolver = (direcciones: string[]) => (_h: string, _o: unknown, listo: (e: null, d: { address: string; family: number }[]) => void) =>
      listo(null, direcciones.map(address => ({ address, family: address.includes(':') ? 6 : 4 })));
    const probar = (direcciones: string[]) =>
      new Promise<{ error: Error | null; resto: unknown[] }>(resuelto => {
        crearLookupSeguro(resolver(direcciones) as never)('hooks.ejemplo.com', { all: true }, (error: unknown, ...resto: unknown[]) =>
          resuelto({ error: (error as Error | null) ?? null, resto }),
        );
      });
    assert.match((await probar(['10.0.0.7'])).error?.message ?? '', /IP privada/);
    assert.match((await probar(['93.184.216.34', '127.0.0.1'])).error?.message ?? '', /IP privada/, 'basta una privada');
    assert.match((await probar([])).error?.message ?? '', /ninguna dirección/);
    const buena = await probar(['93.184.216.34']);
    assert.equal(buena.error, null);
    assert.deepEqual(buena.resto, [[{ address: '93.184.216.34', family: 4 }]]);
  });

  it('la salida real usa ese lookup: https://localhost no conecta (se corta al resolver, sin red)', async () => {
    const { SalidaWebhookPipeline } = await import('../src/modulos/pipeline-asesoras/ejecutor-acciones-pipeline');
    await assert.rejects(
      new SalidaWebhookPipeline().enviar('https://localhost:9/x', { cabeceras: {}, cuerpo: '{}', tiempoMs: 2_000 }),
      /IP privada/,
    );
  });
});

//*****************************************************************//
//****  Configurar acciones                                     ****//
//*****************************************************************//

describe('configurar acciones de una etapa', () => {
  it('webhook a http://, a 127.0.0.1 o a 10.x: rechazado al configurarlo y no se guarda nada; la base tampoco admite http', async () => {
    const e = await escenario();
    const etapaId = etapa(e.pipeline, 'Asesoría');
    for (const url of ['http://hooks.ejemplo.com/a', 'https://127.0.0.1/a', 'https://10.1.2.3/a']) {
      await assert.rejects(acciones().crear(e.admin, etapaId, { tipo: 'webhook', nombre: 'Avisar', url }), ErrorValidacion, url);
    }
    assert.deepEqual(await acciones().listar(e.admin, e.pipeline.id), []);
    await assert.rejects(
      pg.query(
        `INSERT INTO pipeline_etapa_acciones (id, cuenta_id, pipeline_id, etapa_id, tipo, nombre, url) VALUES ($1, $2, $3, $4, 'webhook', 'x', 'http://hooks.ejemplo.com')`,
        [randomUUID(), e.cuentaId, e.pipeline.id, etapaId],
      ),
      /pipeline_etapa_acciones_forma/,
    );
  });

  it('crear, listar, desactivar y borrar; etiqueta con formato de Chatwoot; máximo por etapa; la asesora no configura', async () => {
    const e = await escenario();
    const etapaId = etapa(e.pipeline, 'Asesoría');
    await assert.rejects(acciones().crear(e.admin, etapaId, { tipo: 'etiqueta_chatwoot', nombre: 'Etiquetar', etiqueta: 'con espacio' }), ErrorValidacion);
    await assert.rejects(acciones().crear(e.admin, etapaId, { tipo: 'etiqueta_chatwoot', nombre: 'Etiquetar', etiqueta: 'ok', url: 'https://hooks.ejemplo.com' }), ErrorValidacion);
    await assert.rejects(acciones().crear(e.admin, etapaId, { tipo: 'enviar_mensaje', nombre: 'No' }), ErrorValidacion);
    const etiqueta = await acciones().crear(e.admin, etapaId, { tipo: 'etiqueta_chatwoot', nombre: 'Poner asesoría', etiqueta: ' Asesoria-Agendada ' });
    assert.deepEqual([etiqueta.tipo, etiqueta.etiqueta, etiqueta.url, etiqueta.activa], ['etiqueta_chatwoot', 'asesoria-agendada', null, true]);
    const webhook = await acciones().crear(e.admin, etapaId, { tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/p' });
    assert.equal((await acciones().editar(e.admin, webhook.id, { activa: false })).activa, false);
    await assert.rejects(acciones().editar(e.admin, webhook.id, { url: 'https://otro.ejemplo.com' }), ErrorValidacion);
    assert.deepEqual((await acciones().listar(e.admin, e.pipeline.id)).map(a => [a.nombre, a.activa]), [['Poner asesoría', true], ['Avisar', false]]);
    for (let i = 0; i < 3; i += 1) await acciones().crear(e.admin, etapaId, { tipo: 'etiqueta_chatwoot', nombre: `E${i}`, etiqueta: `e${i}` });
    await assert.rejects(acciones().crear(e.admin, etapaId, { tipo: 'etiqueta_chatwoot', nombre: 'Sexta', etiqueta: 'sexta' }), ErrorValidacion);
    assert.deepEqual(await acciones().borrar(e.admin, webhook.id), { borrada: true });
    await assert.rejects(acciones().crear(e.asesora, etapaId, { tipo: 'etiqueta_chatwoot', nombre: 'Mía', etiqueta: 'mia' }), ErrorProhibido);
    await assert.rejects(acciones().registro(e.asesora, undefined, undefined), ErrorProhibido);
  });

  it('el estado del interruptor: apagado por defecto (la pantalla lo dice); solo «encendido» lo enciende', async () => {
    const e = await escenario();
    assert.deepEqual(await acciones().estado(e.admin), { encendidas: false, interruptor: INTERRUPTOR, maxIntentos: MAX_INTENTOS });
    process.env[INTERRUPTOR] = '1';
    assert.equal((await acciones().estado(e.admin)).encendidas, false, '«1» no enciende: solo «encendido»');
    encender();
    assert.equal((await acciones().estado(e.admin)).encendidas, true);
  });
});

//*****************************************************************//
//****  Encolar en la misma transacción del movimiento          ****//
//*****************************************************************//

describe('mover encola en la misma transacción', () => {
  it('encendido: encola una por acción ACTIVA de la etapa destino, ligada al movimiento; repetir no encola', async () => {
    encender();
    const e = await escenario();
    const asesoria = etapa(e.pipeline, 'Asesoría');
    await acciones().crear(e.admin, asesoria, { tipo: 'etiqueta_chatwoot', nombre: 'Etiquetar', etiqueta: 'asesoria' });
    const apagada = await acciones().crear(e.admin, asesoria, { tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/p' });
    await acciones().editar(e.admin, apagada.id, { activa: false });
    await acciones().crear(e.admin, etapa(e.pipeline, 'Caliente'), { tipo: 'etiqueta_chatwoot', nombre: 'Otra etapa', etiqueta: 'caliente-x' });
    const leadId = await crearLead(pg, e.cuentaId);

    await casos().mover(e.asesora, e.pipeline.id, { persona: { tipo: 'lead', id: leadId }, etapaId: asesoria });
    const encoladas = await pendientes(e.cuentaId);
    const [movimiento] = await movimientosDe(leadId);
    assert.equal(encoladas.length, 1);
    assert.deepEqual(
      [encoladas[0]!.tipo, encoladas[0]!.etiqueta, encoladas[0]!.estado, encoladas[0]!.intentos, encoladas[0]!.movimiento_id, encoladas[0]!.lead_id, encoladas[0]!.origen],
      ['etiqueta_chatwoot', 'asesoria', 'pendiente', 0, movimiento!.id, leadId, 'panel'],
    );
    await casos().mover(e.asesora, e.pipeline.id, { persona: { tipo: 'lead', id: leadId }, etapaId: asesoria });
    assert.equal((await pendientes(e.cuentaId)).length, 1, 'ya estaba ahí: ni movimiento ni acción');
  });

  it('apagado (por defecto): mover no encola nada aunque haya acciones activas', async () => {
    const e = await escenario();
    const asesoria = etapa(e.pipeline, 'Asesoría');
    await acciones().crear(e.admin, asesoria, { tipo: 'etiqueta_chatwoot', nombre: 'Etiquetar', etiqueta: 'asesoria' });
    const leadId = await crearLead(pg, e.cuentaId);
    process.env[INTERRUPTOR] = 'apagado';
    await casos().mover(e.asesora, e.pipeline.id, { persona: { tipo: 'lead', id: leadId }, etapaId: asesoria });
    assert.equal(await posicionDe(leadId), asesoria, 'el movimiento sí se hace');
    assert.deepEqual(await pendientes(e.cuentaId), []);
  });

  it('si el movimiento falla después de encolar (al confirmar), no queda nada encolado ni movido', async () => {
    encender();
    const e = await escenario();
    const asesoria = etapa(e.pipeline, 'Asesoría');
    await acciones().crear(e.admin, asesoria, { tipo: 'etiqueta_chatwoot', nombre: 'Etiquetar', etiqueta: 'asesoria' });
    const leadId = await crearLead(pg, e.cuentaId);
    const base = baseConTransaccion(pg);
    let encolo = false;
    type Cliente = { query: (texto: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number }> };
    const rota = {
      ...base,
      transaccion: <T>(trabajo: (cliente: Cliente) => Promise<T>) =>
        base.transaccion(async cliente => {
          await trabajo({
            query: async (texto: string, params?: unknown[]) => {
              const r = await cliente.query(texto, params);
              if (/INSERT INTO pipeline_acciones_pendientes/.test(texto)) encolo = r.rowCount > 0;
              return r;
            },
          });
          throw new Error('fallo simulado al confirmar');
        }),
    };
    await assert.rejects(casosCon(rota).mover(e.asesora, e.pipeline.id, { persona: { tipo: 'lead', id: leadId }, etapaId: asesoria }), /fallo simulado/);
    assert.equal(encolo, true, 'se encoló dentro de la transacción');
    assert.deepEqual(await pendientes(e.cuentaId), [], 'nada encolado');
    assert.equal(await posicionDe(leadId), null);
    assert.deepEqual(await movimientosDe(leadId), []);
  });

  it('si encolar falla, el movimiento no se hace', async () => {
    encender();
    const e = await escenario();
    const asesoria = etapa(e.pipeline, 'Asesoría');
    await acciones().crear(e.admin, asesoria, { tipo: 'etiqueta_chatwoot', nombre: 'Etiquetar', etiqueta: 'asesoria' });
    const leadId = await crearLead(pg, e.cuentaId);
    const base = baseConTransaccion(pg);
    type Cliente = { query: (texto: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number }> };
    const rota = {
      ...base,
      query: (texto: string, params?: unknown[]) =>
        /INSERT INTO pipeline_acciones_pendientes/.test(texto) ? Promise.reject(new Error('fallo simulado al encolar')) : base.query(texto, params),
      transaccion: <T>(trabajo: (cliente: Cliente) => Promise<T>) =>
        base.transaccion(cliente =>
          trabajo({
            query: (texto: string, params?: unknown[]) =>
              /INSERT INTO pipeline_acciones_pendientes/.test(texto) ? Promise.reject(new Error('fallo simulado al encolar')) : cliente.query(texto, params),
          }),
        ),
    };
    await assert.rejects(casosCon(rota).mover(e.asesora, e.pipeline.id, { persona: { tipo: 'lead', id: leadId }, etapaId: asesoria }), /fallo simulado/);
    assert.equal(await posicionDe(leadId), null, 'no se movió');
    assert.deepEqual(await movimientosDe(leadId), []);
  });
});

//*****************************************************************//
//****  Ejecutar: estado, reintentos acotados e interruptor      ****//
//*****************************************************************//

async function conAccion(tipo: 'etiqueta' | 'webhook') {
  encender();
  const e = await escenario();
  const asesoria = etapa(e.pipeline, 'Asesoría');
  const accion = tipo === 'etiqueta'
    ? await acciones().crear(e.admin, asesoria, { tipo: 'etiqueta_chatwoot', nombre: 'Etiquetar', etiqueta: 'asesoria' })
    : await acciones().crear(e.admin, asesoria, { tipo: 'webhook', nombre: 'Avisar', url: 'https://hooks.ejemplo.com/pipeline' });
  const leadId = await crearLead(pg, e.cuentaId);
  await casos().mover(e.asesora, e.pipeline.id, { persona: { tipo: 'lead', id: leadId }, etapaId: asesoria });
  return { ...e, accion, leadId, asesoria };
}

describe('ejecutar las acciones encoladas', () => {
  it('webhook que siempre falla: reintentos con espera creciente y «fallida» tras el máximo; después no se vuelve a llamar', async () => {
    const e = await conAccion('webhook');
    const d = dobles({ webhook: () => 503 });
    let ahora = new Date(Date.now() + 1_000);
    const esperas: number[] = [];
    for (let intento = 1; intento <= MAX_INTENTOS; intento += 1) {
      const resumen = await d.ejecutor.ejecutar(ahora, ENCENDIDO);
      const [fila] = await pendientes(e.cuentaId);
      assert.equal(fila!.intentos, intento);
      if (intento < MAX_INTENTOS) {
        assert.deepEqual([resumen.reintentos, fila!.estado], [1, 'pendiente'], `intento ${intento}`);
        assert.match(fila!.ultimo_error ?? '', /503/);
        const espera = new Date(fila!.proximo_intento_en).getTime() - ahora.getTime();
        esperas.push(espera);
        // Antes de la espera no se reintenta.
        assert.equal((await d.ejecutor.ejecutar(new Date(ahora.getTime() + espera - 1_000), ENCENDIDO)).reintentos, 0);
        ahora = new Date(ahora.getTime() + espera);
      } else {
        assert.deepEqual([resumen.fallidas, fila!.estado], [1, 'fallida']);
      }
    }
    assert.deepEqual(esperas, [1, 2, 3, 4].map(esperaTras));
    assert.deepEqual(esperas, [ESPERA_BASE_MS, 2 * ESPERA_BASE_MS, 4 * ESPERA_BASE_MS, 8 * ESPERA_BASE_MS]);
    assert.equal(d.llamadas.length, MAX_INTENTOS);
    await d.ejecutor.ejecutar(new Date(ahora.getTime() + 24 * 3_600_000), ENCENDIDO);
    assert.equal(d.llamadas.length, MAX_INTENTOS, 'sin tope no hay fin: aquí no se vuelve a llamar');
    const registro = await acciones().registro(e.admin, 'fallida', undefined);
    assert.deepEqual([registro[0]?.estado, registro[0]?.intentos, registro[0]?.maxIntentos, registro[0]?.destino], ['fallida', MAX_INTENTOS, MAX_INTENTOS, 'hooks.ejemplo.com']);
  });

  it('un proceso que murió en el último intento no deja la acción pendiente para siempre', async () => {
    const e = await conAccion('webhook');
    await pg.query(`UPDATE pipeline_acciones_pendientes SET intentos = max_intentos WHERE cuenta_id = $1`, [e.cuentaId]);
    const d = dobles();
    const resumen = await d.ejecutor.ejecutar(new Date(Date.now() + 60_000), ENCENDIDO);
    assert.equal(resumen.fallidas, 1);
    assert.equal((await pendientes(e.cuentaId))[0]?.estado, 'fallida');
    assert.equal(d.llamadas.length, 0);
  });

  it('webhook que responde 2xx: «hecha»; el cuerpo lleva ids y nunca datos de la persona; firmado si hay secreto', async () => {
    const e = await conAccion('webhook');
    const d = dobles({ webhook: () => 204 });
    const ahora = new Date(Date.now() + 1_000);
    const secreto = { ...ENCENDIDO, CRM_PIPELINE_WEBHOOK_SECRETO: 'secreto-de-prueba' } as NodeJS.ProcessEnv;
    assert.equal((await d.ejecutor.ejecutar(ahora, secreto)).hechas, 1);
    assert.equal((await pendientes(e.cuentaId))[0]?.estado, 'hecha');
    const [llamada] = d.llamadas;
    assert.equal(llamada?.url, 'https://hooks.ejemplo.com/pipeline');
    const cuerpo = JSON.parse(llamada!.cuerpo) as Record<string, any>;
    assert.deepEqual(Object.keys(cuerpo).sort(), ['etapa', 'evento', 'id', 'movimientoId', 'ocurridoEn', 'origen', 'persona', 'pipeline']);
    assert.deepEqual(cuerpo['persona'], { tipo: 'lead', id: e.leadId });
    assert.doesNotMatch(llamada!.cuerpo, /Lead Prueba|\+57/, 'ni nombre ni teléfono');
    assert.equal(llamada!.cabeceras['X-CRM-Idempotencia'], cuerpo['id']);
    new VerificadorFirma('secreto-de-prueba').verificar(
      { cuerpoCrudo: llamada!.cuerpo, marcaTiempo: llamada!.cabeceras['X-CRM-Marca-Tiempo']!, firma: llamada!.cabeceras['X-CRM-Firma']!.replace('sha256=', '') },
      ahora,
    );
  });

  it('una redirección no se sigue: cuenta como fallo y se reintenta', async () => {
    const e = await conAccion('webhook');
    const d = dobles({ webhook: () => 302 });
    assert.equal((await d.ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO)).reintentos, 1);
    assert.match((await pendientes(e.cuentaId))[0]?.ultimo_error ?? '', /redirecciones/);
  });

  it('etiqueta: en la conversación más reciente de la persona; sin conversación, «omitida»', async () => {
    const e = await conAccion('etiqueta');
    const vieja = { id: 70, ficha: { tipo: 'lead', id: e.leadId }, identidadHash: null, ultimaActividad: 1 } as unknown as ConversacionDerivada;
    const nueva = { id: 71, ficha: { tipo: 'lead', id: e.leadId }, identidadHash: null, ultimaActividad: 2 } as unknown as ConversacionDerivada;
    const d = dobles({ conversaciones: [vieja, nueva] });
    assert.equal((await d.ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO)).hechas, 1);
    assert.deepEqual(d.etiquetas, [{ conversacion: 71, quitar: [], poner: ['asesoria'] }], 'un delta: solo pone, no quita nada');

    const otra = await conAccion('etiqueta');
    const sin = dobles({ conversaciones: [] });
    assert.equal((await sin.ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO)).omitidas, 1);
    const [fila] = await pendientes(otra.cuentaId);
    assert.deepEqual([fila?.estado, fila?.ultimo_error], ['omitida', 'La persona no tiene conversación en Chatwoot.']);
    assert.deepEqual(sin.etiquetas, []);
  });

  it('sin lectura de Chatwoot todavía: falla y se reintenta (no se omite)', async () => {
    const e = await conAccion('etiqueta');
    const d = dobles({ disponible: false });
    assert.equal((await d.ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO)).reintentos, 1);
    assert.equal((await pendientes(e.cuentaId))[0]?.estado, 'pendiente');
  });

  it('una acción desactivada o borrada después de encolarla queda «omitida» y no se ejecuta', async () => {
    const e = await conAccion('webhook');
    await acciones().editar(e.admin, e.accion.id, { activa: false });
    const d = dobles();
    assert.equal((await d.ejecutor.ejecutar(new Date(Date.now() + 1_000), ENCENDIDO)).omitidas, 1);
    assert.equal(d.llamadas.length, 0);
    assert.equal((await pendientes(e.cuentaId))[0]?.estado, 'omitida');
  });

  it('con el interruptor apagado, el ejecutor no llama a nadie: lo pendiente queda «omitida»', async () => {
    const e = await conAccion('webhook');
    delete process.env[INTERRUPTOR];
    const d = dobles();
    const resumen = await d.ejecutor.ejecutar(new Date(Date.now() + 1_000), APAGADO);
    assert.deepEqual([resumen.estado, resumen.omitidas], ['apagado', 1]);
    assert.equal(d.llamadas.length, 0);
    const [fila] = await pendientes(e.cuentaId);
    assert.equal(fila?.estado, 'omitida');
    assert.match(fila?.ultimo_error ?? '', /acciones automáticas del pipeline están apagadas/);
  });

  it('la base pone tope a los intentos y exige fecha de fin a las terminadas', async () => {
    const e = await conAccion('webhook');
    await assert.rejects(pg.query(`UPDATE pipeline_acciones_pendientes SET intentos = max_intentos + 1 WHERE cuenta_id = $1`, [e.cuentaId]), /pipeline_acciones_pendientes_tope/);
    await assert.rejects(pg.query(`UPDATE pipeline_acciones_pendientes SET estado = 'hecha' WHERE cuenta_id = $1`, [e.cuentaId]), /pipeline_acciones_pendientes_fin/);
  });
});

describe('supresión y otra cuenta', () => {
  it('borrar al lead (supresión) se lleva sus acciones encoladas', async () => {
    const e = await conAccion('etiqueta');
    await pg.query(`DELETE FROM leads WHERE id = $1`, [e.leadId]);
    assert.deepEqual(await pendientes(e.cuentaId), []);
  });

  it('contexto de otra cuenta no ve el registro de esta', async () => {
    const e = await conAccion('etiqueta');
    const otra = await crearCuenta(pg);
    const adminOtra: Contexto = contextoDe(otra, await crearUsuario(pg, otra, 'Admin otra', ['ADMIN']));
    assert.deepEqual(await acciones().registro(adminOtra, undefined, undefined), []);
    assert.equal((await acciones().registro(e.admin, 'pendiente', '10')).length, 1);
    await assert.rejects(acciones().registro(e.admin, 'rara', undefined), ErrorValidacion);
  });
});

//*****************************************************************//
//**** «Enviar a Meta (agendó asesoría)» en una etapa ****//
//*****************************************************************//

describe('acción de etapa «Enviar a Meta»', () => {
  const META = { ...ENCENDIDO, CRM_META_CAPI: 'encendido' } as NodeJS.ProcessEnv;

  function ejecutorMeta(conversaciones: ConversacionDerivada[]) {
    return new EjecutorAccionesPipeline(
      baseConTransaccion(pg) as never,
      { modoProceso: 'api', chatwoot: { cuentaId: '1' } } as never,
      { estado: () => ({ disponible: true }) as never, todas: () => conversaciones } as never,
      { configurada: () => true, cambiarEtiquetas: async () => assert.fail('no pone etiquetas') } as never,
      { enviar: async () => assert.fail('no llama a webhooks') },
    );
  }

  async function envios(cuentaId: string) {
    return (
      await pg.query<{ event_id: string; origen: string; chatwoot_conversacion_id: number | null; lead_id: string | null; estado: string }>(
        `SELECT event_id, origen, chatwoot_conversacion_id, lead_id, estado FROM meta_capi_envios WHERE cuenta_id = $1 ORDER BY creado_en`,
        [cuentaId],
      )
    ).rows;
  }

  it('se crea sin etiqueta ni URL, se edita, se desactiva y se borra; con etiqueta o URL, rechazada', async () => {
    const e = await escenario();
    const asesoria = etapa(e.pipeline, 'Asesoría');
    await assert.rejects(acciones().crear(e.admin, asesoria, { tipo: 'meta_pagina', nombre: 'Meta', etiqueta: 'x' } as never), ErrorValidacion);
    await assert.rejects(acciones().crear(e.admin, asesoria, { tipo: 'meta_pagina', nombre: 'Meta', url: 'https://hooks.ejemplo.com/x' } as never), ErrorValidacion);
    await assert.rejects(acciones().crear(e.asesora, asesoria, { tipo: 'meta_pagina', nombre: 'Meta' }), ErrorProhibido);
    const accion = await acciones().crear(e.admin, asesoria, { tipo: 'meta_pagina', nombre: 'Enviar a Meta' });
    assert.deepEqual([accion.tipo, accion.etiqueta, accion.url, accion.activa], ['meta_pagina', null, null, true]);
    assert.equal((await acciones().editar(e.admin, accion.id, { nombre: 'Agendó asesoría' })).nombre, 'Agendó asesoría');
    assert.equal((await acciones().editar(e.admin, accion.id, { activa: false })).activa, false);
    await acciones().borrar(e.admin, accion.id);
    // La base tampoco admite un meta_pagina con etiqueta.
    await assert.rejects(
      pg.query(`INSERT INTO pipeline_etapa_acciones (id, cuenta_id, pipeline_id, etapa_id, tipo, nombre, etiqueta) VALUES ($1,$2,$3,$4,'meta_pagina','x','cita-agendada')`, [randomUUID(), e.cuentaId, e.pipeline.id, asesoria]),
      /check constraint/i,
    );
  });

  it('al entrar a la etapa: encola en la cola de Meta con la marca de la etiqueta (su conversación) o de la ficha (sin conversación); apagado, «omitida»', async () => {
    encender();
    const e = await escenario();
    await pg.query(`UPDATE ajustes_cuenta SET meta_capi_activo = true WHERE cuenta_id = $1`, [e.cuentaId]);
    const asesoria = etapa(e.pipeline, 'Asesoría');
    await acciones().crear(e.admin, asesoria, { tipo: 'meta_pagina', nombre: 'Enviar a Meta' });
    const conConversacion = await crearLead(pg, e.cuentaId);
    const sinConversacion = await crearLead(pg, e.cuentaId);
    const conversacion = { id: 4242, ficha: { tipo: 'lead', id: conConversacion }, identidadHash: null, ultimaActividad: 1 } as unknown as ConversacionDerivada;
    for (const id of [conConversacion, sinConversacion]) await casos().mover(e.asesora, e.pipeline.id, { persona: { tipo: 'lead', id }, etapaId: asesoria });
    const r = await ejecutorMeta([conversacion]).ejecutar(new Date(Date.now() + 1_000), META);
    assert.equal(r.hechas, 2);
    const filas = await envios(e.cuentaId);
    assert.equal(filas.length, 2);
    assert.match(filas.find(f => f.chatwoot_conversacion_id === 4242)!.event_id, /^cita-agendada-cw1-c4242-\d{8}$/);
    const deFicha = filas.find(f => f.chatwoot_conversacion_id === null)!;
    assert.deepEqual([deFicha.lead_id, deFicha.origen], [sinConversacion, 'etapa']);
    assert.match(deFicha.event_id, new RegExp(`^cita-agendada-l${sinConversacion}-[0-9]{8}$`));

    // La etiqueta cita-agendada el mismo día en la misma conversación: misma marca, no hay una segunda fila.
    await pg.query(
      `INSERT INTO meta_capi_envios (id, cuenta_id, chatwoot_conversacion_id, etiqueta, event_name, event_id, event_time, modo)
       VALUES ($1, $2, 4242, 'cita-agendada', 'Schedule', $3, now(), 'encendido') ON CONFLICT DO NOTHING`,
      [randomUUID(), e.cuentaId, filas.find(f => f.chatwoot_conversacion_id === 4242)!.event_id],
    );
    assert.equal((await envios(e.cuentaId)).length, 2);

    // Panel apagado: la acción queda «omitida» con el motivo y no encola.
    await pg.query(`UPDATE ajustes_cuenta SET meta_capi_activo = false WHERE cuenta_id = $1`, [e.cuentaId]);
    const otro = await crearLead(pg, e.cuentaId);
    await casos().mover(e.asesora, e.pipeline.id, { persona: { tipo: 'lead', id: otro }, etapaId: asesoria });
    assert.equal((await ejecutorMeta([]).ejecutar(new Date(Date.now() + 2_000), META)).omitidas, 1);
    assert.match((await pendientes(e.cuentaId)).at(-1)!.ultimo_error ?? '', /apagado en «Conexiones»/);
    assert.equal((await envios(e.cuentaId)).length, 2);
  });
});
