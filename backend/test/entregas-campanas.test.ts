import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../src/app.module';
import { LectorChatwoot } from '../src/integraciones/lector-chatwoot';
import {
  codigoDeError,
  entregaDeMensaje,
  ENTREGAS_POR_MINUTO_POR_DEFECTO,
  entregaDefinitiva,
  errorGuardable,
  esperaRevision,
  MOTIVOS_META,
  motivoNoEntregado,
  NO_ENTREGADO_SIN_CODIGO,
  opcionesEntregasDesdeEntorno,
  type OpcionesEntregas,
  resumirEntregas,
  textoEntrega,
} from '../src/modulos/supervision/campanas-entregas';
import { ENTREGA_SIN_CONSULTA, FORMULA_ENTREGA, NADIE_LO_RECIBIO, type OpcionesMetricasCampanas } from '../src/modulos/supervision/campanas-metricas';
import { CasosMetricasCampanas } from '../src/modulos/supervision/casos-campanas-metricas';
import { estadoEnvioDesdeEntorno } from '../src/modulos/supervision/envio-campanas';
import { OPCIONES_ENTREGAS_CAMPANAS, TrabajoEntregasCampanas } from '../src/modulos/supervision/trabajo-entregas-campanas';
import { contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * : la entrega real de cada mensaje de campaña (entregado, leído o
 * no entregado con su motivo), preguntada a Chatwoot y anotada en la 113.
 *
 * Los mensajes de Chatwoot tienen la forma de `GET …/messages` de v4.17.1
 * (`_message.json.jbuilder`: `status` por nombre, `content_attributes` con
 * `external_error`). El caso de la campaña de prueba (mensaje
 * 48062, conversación 4284, `failed`, 131049) va tal cual. Personas sintéticas.
 */

const MINUTO = 60_000;
const HORA = 60 * MINUTO;
const AHORA = new Date('2026-11-20T15:00:00.000Z');
const ERROR_131049 = '131049: This message was not delivered to maintain healthy ecosystem engagement.';

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

//*************************************************//
//****  Reglas puras                           ****//
//*************************************************//

describe('cómo se lee un mensaje de Chatwoot', () => {
  it('el estado sale por nombre (como lo da la API) y por número (sent 0, delivered 1, read 2, failed 3)', () => {
    const casos: [unknown, string][] = [
      ['sent', 'enviado'],
      ['delivered', 'entregado'],
      ['read', 'leido'],
      ['failed', 'no_entregado'],
      [0, 'enviado'],
      [1, 'entregado'],
      [2, 'leido'],
      [3, 'no_entregado'],
    ];
    for (const [status, estado] of casos) assert.equal(entregaDeMensaje({ id: 7, status })?.estado, estado, String(status));
    assert.equal(entregaDeMensaje({ id: 7, status: 'progress' }), null, 'un estado que v4.17.1 no tiene no se anota');
    assert.equal(entregaDeMensaje({ status: 'read' }), null, 'sin id, nada');
  });

  it('el mensaje de la campaña de prueba: failed con 131049, en content_attributes como objeto o como texto JSON', () => {
    const objeto = entregaDeMensaje({ id: 48062, status: 'failed', content_attributes: { external_error: ERROR_131049 } });
    assert.deepEqual(objeto, { id: 48062, estado: 'no_entregado', codigo: '131049', error: ERROR_131049 });
    const texto = entregaDeMensaje({ id: 48062, status: 'failed', content_attributes: JSON.stringify({ external_error: ERROR_131049 }) });
    assert.deepEqual(texto, objeto);
    // Fallido sin error: no entregado, sin código.
    assert.deepEqual(entregaDeMensaje({ id: 9, status: 'failed', content_attributes: {} }), { id: 9, estado: 'no_entregado', codigo: null, error: null });
    // Un entregado no guarda error aunque traiga uno viejo (Chatwoot solo lo deja con failed).
    assert.deepEqual(entregaDeMensaje({ id: 9, status: 'delivered', content_attributes: { external_error: 'x' } }), { id: 9, estado: 'entregado', codigo: null, error: null });
  });

  it('el código: «131049: …», «(#131026) …» o solo el número; nada si no empieza por un código', () => {
    assert.equal(codigoDeError(ERROR_131049), '131049');
    assert.equal(codigoDeError('(#131026) Message Undeliverable.'), '131026');
    assert.equal(codigoDeError('131047'), '131047');
    assert.equal(codigoDeError('Re-engagement message'), null);
    assert.equal(codigoDeError(null), null);
  });

  it('el error que se guarda va recortado y sin números largos (por si fuera un teléfono)', () => {
    assert.equal(errorGuardable('131026: no se pudo entregar a +57 300 123 4567'), '131026: no se pudo entregar a [número]');
    assert.equal(errorGuardable('x'.repeat(500))?.length, 300);
    assert.equal(errorGuardable('   '), null);
    assert.equal(errorGuardable(ERROR_131049), ERROR_131049, 'el código de Meta (6 cifras) se queda');
  });
});

describe('motivos en español', () => {
  it('los códigos comunes tienen su motivo, sin códigos ni inglés en el texto', () => {
    assert.equal(motivoNoEntregado('131049'), 'Meta no lo entregó para no saturar a la persona con mensajes de marketing');
    assert.equal(motivoNoEntregado('131026'), 'el número no tiene WhatsApp o no pudo recibirlo');
    assert.match(motivoNoEntregado('131047'), /24 horas/);
    assert.match(motivoNoEntregado('131050'), /no recibir mensajes de marketing/);
    assert.match(motivoNoEntregado('130472'), /grupo de prueba de Meta/);
    for (const [codigo, motivo] of Object.entries(MOTIVOS_META)) {
      assert.doesNotMatch(motivo, /\d{5,}|CRM_|external_error|status/, codigo);
      assert.doesNotMatch(motivo, /\b(the|message|not|delivered)\b/i, `${codigo}: en español`);
    }
  });

  it('un código que no está en la lista dice el genérico con el código; sin código, el de «no dijo por qué»', () => {
    assert.equal(motivoNoEntregado('139999'), 'Meta no lo entregó (código de Meta 139999, sin explicación en el CRM todavía)');
    assert.equal(motivoNoEntregado(null), NO_ENTREGADO_SIN_CODIGO);
  });

  it('las palabras de cada estado y cuáles son definitivos', () => {
    assert.deepEqual(
      [textoEntrega('entregado'), textoEntrega('leido'), textoEntrega('no_entregado'), textoEntrega('enviado'), textoEntrega(null)],
      ['entregado', 'leído', 'no entregado', 'sin confirmar', 'sin confirmar'],
    );
    assert.deepEqual([entregaDefinitiva('leido'), entregaDefinitiva('no_entregado'), entregaDefinitiva('entregado'), entregaDefinitiva(null)], [true, true, false, false]);
  });

  it('el resumen cuenta leídos dentro de los que llegaron y agrupa los no entregados por motivo, el más frecuente primero', () => {
    const r = resumirEntregas([
      { entrega: 'leido' },
      { entrega: 'entregado' },
      { entrega: 'no_entregado', codigo: '131049' },
      { entrega: 'no_entregado', codigo: '131049' },
      { entrega: 'no_entregado', codigo: '131026' },
      { entrega: 'no_entregado', codigo: null },
      { entrega: 'enviado' },
      { entrega: null },
      {},
    ]);
    assert.deepEqual([r.entregados, r.leidos, r.noEntregados, r.sinConfirmar], [2, 1, 4, 3]);
    assert.deepEqual(
      r.porMotivo.map(m => [m.codigo, m.total]),
      [
        ['131049', 2],
        [null, 1],
        ['131026', 1],
      ],
    );
    assert.equal(r.porMotivo[0]!.motivo, MOTIVOS_META['131049']);
  });

  it('cada cuánto se vuelve a preguntar: un cuarto de la edad, entre 5 min y 6 h', () => {
    assert.equal(esperaRevision(0), 5 * MINUTO);
    assert.equal(esperaRevision(HORA), 15 * MINUTO);
    assert.equal(esperaRevision(8 * HORA), 2 * HORA);
    assert.equal(esperaRevision(48 * HORA), 6 * HORA);
  });

  it('configuración: encendido por defecto; «apagado» (o sin leer Chatwoot) lo apaga; un ritmo raro deja 120 con aviso', () => {
    const e = (v: Record<string, string>) => opcionesEntregasDesdeEntorno(v as NodeJS.ProcessEnv);
    assert.deepEqual(e({}), { activo: true, porMinuto: ENTREGAS_POR_MINUTO_POR_DEFECTO, avisos: [] });
    assert.equal(e({ CRM_ENTREGAS_CAMPANAS: 'apagado' }).activo, false);
    assert.equal(e({ CRM_LEER_CHATWOOT: 'apagado' }).activo, false);
    assert.equal(e({ CRM_ENTREGAS_CAMPANAS_POR_MINUTO: '30' }).porMinuto, 30);
    const raro = e({ CRM_ENTREGAS_CAMPANAS_POR_MINUTO: '9000', CRM_ENTREGAS_CAMPANAS: 'quizas' });
    assert.equal(raro.porMinuto, 120);
    assert.equal(raro.activo, true);
    assert.equal(raro.avisos.length, 2);
  });
});

//*************************************************//
//****  Lector de Chatwoot                     ****//
//*************************************************//

describe('LectorChatwoot.mensajesDesde', () => {
  it('pide ?after=<id−1> de la conversación con el token de lectura; un 429 devuelve el código y el Retry-After, sin lanzar', async () => {
    const original = globalThis.fetch;
    const pedidas: string[] = [];
    let respuesta = new Response(JSON.stringify({ payload: [{ id: 48062, status: 'failed' }] }), { status: 200 });
    globalThis.fetch = (async (url: string) => {
      pedidas.push(url);
      return respuesta;
    }) as typeof fetch;
    try {
      const lector = new LectorChatwoot({ chatwoot: { url: 'http://chatwoot.prueba', token: 'admin', cuentaId: '1' } } as never);
      const ok = await lector.mensajesDesde(4284, 48062);
      assert.deepEqual(ok, { ok: true, mensajes: [{ id: 48062, status: 'failed' }] });
      assert.equal(pedidas[0], 'http://chatwoot.prueba/api/v1/accounts/1/conversations/4284/messages?after=48061');
      respuesta = new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
      assert.deepEqual(await lector.mensajesDesde(4284, 48062), { ok: false, http: 429, reintentarEnMs: 30_000 });
      respuesta = new Response('{}', { status: 404 });
      assert.deepEqual(await lector.mensajesDesde(4284, 48062), { ok: false, http: 404, reintentarEnMs: null });
    } finally {
      globalThis.fetch = original;
    }
  });
});

//*************************************************//
//****  El trabajo, sobre PostgreSQL           ****//
//*************************************************//

interface Escenario {
  cuentaId: string;
  campanaId: string;
  supervisora: string;
}

async function escenario (nombre = 'Prueba autorización '): Promise<Escenario> {
  const cuentaId = await crearCuenta(pg);
  const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
  const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']);
  const campanaId = randomUUID();
  await pg.query(
    `INSERT INTO campanas (id, cuenta_id, nombre, segmento, mensaje, estado, creada_por, aprobada_por, aprobada_en, enviada_en)
     VALUES ($1, $2, $3, 'no_asistio', 'Hola {{1}}', 'enviada', $4, $5, $6, $6)`,
    [campanaId, cuentaId, nombre, asesora, supervisora, new Date(AHORA.getTime() - 2 * HORA)],
  );
  return { cuentaId, campanaId, supervisora };
}

/** Un mensaje de campaña que Chatwoot aceptó (`enviado`), con su id y su conversación de Chatwoot. */
async function envio(
  e: Escenario,
  mensaje: number,
  conversacion: number,
  enviadoEn: Date,
  datos: { entrega?: string | null; revisadaEn?: Date | null; demo?: boolean; estado?: string } = {},
): Promise<string> {
  const id = randomUUID();
  const clienteId = await crearCliente(pg, e.cuentaId);
  const estado = datos.estado ?? 'enviado';
  await pg.query(
    `INSERT INTO envios_campana (id, campana_id, cuenta_id, cliente_id, estado, enviado_en, reservado_en, token_envio, id_externo, conversacion_externa,
                                 entrega_estado, entrega_revisada_en, es_demo)
     VALUES ($1, $2, $3, $4, $5, $6, $13, $7, $8, $9, $10, $11, $12)`,
    [
      id,
      e.campanaId,
      e.cuentaId,
      clienteId,
      estado,
      estado === 'enviado' ? enviadoEn : null,
      randomUUID(),
      String(mensaje),
      String(conversacion),
      datos.entrega ?? null,
      datos.revisadaEn ?? null,
      datos.demo ?? false,
      // Tomado siempre (también el fallido del CRM): reserva y token van juntos (036).
      enviadoEn,
    ],
  );
  return id;
}

async function entregaDe(id: string) {
  const r = await pg.query<{ entrega_estado: string | null; entrega_codigo: string | null; entrega_error: string | null; entrega_revisada_en: Date | null; entrega_actualizada_en: Date | null }>(
    `SELECT entrega_estado, entrega_codigo, entrega_error, entrega_revisada_en, entrega_actualizada_en FROM envios_campana WHERE id = $1`,
    [id],
  );
  return r.rows[0]!;
}

/** Chatwoot de mentira: por conversación, los mensajes que devolvería `GET …/messages?after=`. */
function chatwoot(conversaciones: Record<number, unknown[] | number>) {
  const llamadas: { conversacion: number; desde: number }[] = [];
  const lector = {
    configurado: () => true,
    async mensajesDesde(conversacion: number, desde: number) {
      llamadas.push({ conversacion, desde });
      const c = conversaciones[conversacion];
      if (typeof c === 'number') return { ok: false as const, http: c, reintentarEnMs: c === 429 ? 30_000 : null };
      return { ok: true as const, mensajes: (c ?? []).filter(m => Number((m as { id: number }).id) >= desde).slice(0, 100) };
    },
  };
  return { lector, llamadas };
}

const OPCIONES: OpcionesEntregas = { activo: true, porMinuto: 600, avisos: [] };

function trabajo(lector: ReturnType<typeof chatwoot>['lector'], opciones: OpcionesEntregas = OPCIONES, modo: 'api' | 'worker' | 'todo' = 'api') {
  return new TrabajoEntregasCampanas(comoBaseDatos(pg) as never, { modoProceso: modo } as never, lector, opciones);
}

const sinEspera = () => Promise.resolve();

/** Envíos que toca preguntar en las pruebas: aislados por cuenta, para que no se mezclen entre pruebas. */
async function limpiarOtras(cuentaId: string): Promise<void> {
  await pg.query(`UPDATE envios_campana SET entrega_estado = 'leido' WHERE cuenta_id <> $1 AND (entrega_estado IS NULL OR entrega_estado IN ('enviado', 'entregado'))`, [cuentaId]);
}

describe('el trabajo que pregunta a Chatwoot', () => {
  it('la campaña de prueba: el mensaje 48062 de la conversación 4284 queda «no entregado · 131049»; los demás, entregado, leído y sin confirmar', async () => {
    const e = await escenario();
    await limpiarOtras(e.cuentaId);
    const hace = (min: number) => new Date(AHORA.getTime() - min * MINUTO);
    const fallido = await envio(e, 48062, 4284, hace(30));
    const entregado = await envio(e, 48070, 4290, hace(30));
    const leido = await envio(e, 48071, 4291, hace(30));
    const enviado = await envio(e, 48072, 4292, hace(30));
    const { lector, llamadas } = chatwoot({
      4284: [
        { id: 48062, status: 'failed', content_attributes: { external_error: ERROR_131049 } },
        { id: 48063, status: 'sent', content: 'otro mensaje' },
      ],
      4290: [{ id: 48070, status: 'delivered' }],
      4291: [{ id: 48071, status: 'read' }],
      4292: [{ id: 48072, status: 'sent' }],
    });
    const r = await trabajo(lector).vuelta(() => AHORA, sinEspera);
    assert.deepEqual([r.estado, r.revisados, r.cambiados, r.consultas, r.corte], ['hecha', 4, 4, 4, null]);
    assert.deepEqual(
      llamadas.find(l => l.conversacion === 4284),
      { conversacion: 4284, desde: 48062 },
    );
    const f = await entregaDe(fallido);
    assert.deepEqual([f.entrega_estado, f.entrega_codigo, f.entrega_error], ['no_entregado', '131049', ERROR_131049]);
    assert.equal(new Date(f.entrega_actualizada_en!).toISOString(), AHORA.toISOString());
    assert.equal((await entregaDe(entregado)).entrega_estado, 'entregado');
    assert.equal((await entregaDe(leido)).entrega_estado, 'leido');
    assert.equal((await entregaDe(enviado)).entrega_estado, 'enviado');
    // El estado del CRM no cambia: sigue «enviado» (lo que hizo el CRM).
    const estados = await pg.query<{ estado: string }>(`SELECT DISTINCT estado FROM envios_campana WHERE campana_id = $1`, [e.campanaId]);
    assert.deepEqual(estados.rows.map(x => x.estado), ['enviado']);

    // Enseguida no se vuelve a preguntar (5 min como mínimo); lo definitivo, nunca.
    const otra = chatwoot({ 4290: [{ id: 48070, status: 'read' }], 4292: [{ id: 48072, status: 'delivered' }] });
    assert.equal((await trabajo(otra.lector).vuelta(() => new Date(AHORA.getTime() + MINUTO), sinEspera)).revisados, 0);
    // A los 8 min (edad 38 min → espera 9,5 min), todavía no; a los 12 min (edad 42 → 10,5 min), sí, pero solo entregado y enviado.
    assert.equal((await trabajo(otra.lector).vuelta(() => new Date(AHORA.getTime() + 8 * MINUTO), sinEspera)).revisados, 0);
    const despues = await trabajo(otra.lector).vuelta(() => new Date(AHORA.getTime() + 12 * MINUTO), sinEspera);
    assert.equal(despues.revisados, 2);
    assert.deepEqual(otra.llamadas.map(l => l.conversacion).sort(), [4290, 4292]);
    assert.equal((await entregaDe(entregado)).entrega_estado, 'leido');
    assert.equal((await entregaDe(enviado)).entrega_estado, 'entregado');
  });

  it('nunca baja de entregado a enviado', async () => {
    const e = await escenario('Sin bajar');
    await limpiarOtras(e.cuentaId);
    const id = await envio(e, 500, 50, new Date(AHORA.getTime() - 2 * HORA), { entrega: 'entregado', revisadaEn: new Date(AHORA.getTime() - 2 * HORA) });
    const { lector } = chatwoot({ 50: [{ id: 500, status: 'sent' }] });
    const r = await trabajo(lector).vuelta(() => AHORA, sinEspera);
    assert.deepEqual([r.revisados, r.cambiados], [1, 0]);
    assert.equal((await entregaDe(id)).entrega_estado, 'entregado');
  });

  it('qué se pregunta: solo enviados con id de Chatwoot, no de demostración; uno nunca mirado, hasta 30 días; uno ya mirado, solo 72 h', async () => {
    const e = await escenario('Qué se pregunta');
    await limpiarOtras(e.cuentaId);
    const dias = (n: number) => new Date(AHORA.getTime() - n * 24 * HORA);
    const viejoSinMirar = await envio(e, 601, 61, dias(10));
    const muyViejo = await envio(e, 602, 62, dias(40));
    const viejoMirado = await envio(e, 603, 63, dias(4), { entrega: 'enviado', revisadaEn: dias(3) });
    const demo = await envio(e, 604, 64, dias(1), { demo: true });
    const fallidoCrm = await envio(e, 605, 65, dias(1), { estado: 'fallido' });
    const { lector, llamadas } = chatwoot({ 61: [{ id: 601, status: 'read' }] });
    const r = await trabajo(lector).vuelta(() => AHORA, sinEspera);
    assert.equal(r.revisados, 1);
    assert.deepEqual(llamadas, [{ conversacion: 61, desde: 601 }]);
    assert.equal((await entregaDe(viejoSinMirar)).entrega_estado, 'leido');
    for (const id of [muyViejo, demo, fallidoCrm]) assert.equal((await entregaDe(id)).entrega_revisada_en, null);
    assert.equal(new Date((await entregaDe(viejoMirado)).entrega_revisada_en!).toISOString(), dias(3).toISOString(), 'pasadas las 72 h no se vuelve a preguntar');
  });

  it('suave con Chatwoot: un 429 corta la vuelta, espera y devuelve lo no preguntado; un 404 se salta la conversación', async () => {
    const e = await escenario('Chatwoot saturado');
    await limpiarOtras(e.cuentaId);
    const hace = new Date(AHORA.getTime() - 10 * MINUTO);
    const noVisible = await envio(e, 701, 71, hace);
    const saturada = await envio(e, 702, 72, hace);
    const { lector } = chatwoot({ 71: 404, 72: 429 });
    const t = trabajo(lector);
    const r = await t.vuelta(() => AHORA, sinEspera);
    assert.equal(r.corte, 'Chatwoot pidió esperar (429)');
    assert.equal(r.sinAcceso, 1);
    // El de la conversación saturada vuelve a «sin preguntar»; el de la que no se ve queda mirado (no se insiste).
    assert.equal((await entregaDe(saturada)).entrega_revisada_en, null);
    assert.notEqual((await entregaDe(noVisible)).entrega_revisada_en, null);
    // Mientras dura la espera del 429 (30 s), no se pregunta nada.
    assert.equal((await t.vuelta(() => new Date(AHORA.getTime() + 10_000), sinEspera)).estado, 'en_espera');
  });

  it('el ritmo: entre consulta y consulta, 60 s ÷ por minuto', async () => {
    const e = await escenario('Ritmo');
    await limpiarOtras(e.cuentaId);
    const hace = new Date(AHORA.getTime() - 10 * MINUTO);
    await envio(e, 801, 81, hace);
    await envio(e, 802, 82, hace);
    await envio(e, 803, 83, hace);
    const { lector } = chatwoot({ 81: [{ id: 801, status: 'read' }], 82: [{ id: 802, status: 'read' }], 83: [{ id: 803, status: 'read' }] });
    const esperas: number[] = [];
    await trabajo(lector, { activo: true, porMinuto: 120, avisos: [] }).vuelta(
      () => AHORA,
      ms => {
        esperas.push(ms);
        return Promise.resolve();
      },
    );
    assert.deepEqual(esperas, [500, 500]);
  });

  it('apagado o en el worker no se programa ni pregunta', async () => {
    const { lector, llamadas } = chatwoot({});
    assert.equal(trabajo(lector, { activo: false, porMinuto: 120, avisos: [] }).arrancar(), false);
    assert.equal((await trabajo(lector, { activo: false, porMinuto: 120, avisos: [] }).vuelta(() => AHORA, sinEspera)).estado, 'apagado');
    assert.equal(trabajo(lector, OPCIONES, 'worker').arrancar(), false);
    assert.equal(llamadas.length, 0);
    const t = trabajo(lector);
    assert.equal(t.arrancar(), true);
    t.onModuleDestroy();
  });
});

//*************************************************//
//****  Métricas                               ****//
//*************************************************//

describe('métricas de la campaña con la entrega', () => {
  const opciones = (parcial: Partial<OpcionesMetricasCampanas> = {}): OpcionesMetricasCampanas => ({
    ventanaDias: 30,
    ventanaPropuesta: true,
    respuestas: true,
    avisos: [],
    reloj: () => new Date(AHORA.getTime() + 60 * 24 * HORA),
    ...parcial,
  });

  it('entregados, leídos, no entregados por motivo y sin confirmar; la tasa no cuenta lo que Meta no entregó', async () => {
    const e = await escenario('Métricas con entrega');
    const hace = new Date(AHORA.getTime() - HORA);
    await envio(e, 901, 91, hace, { entrega: 'leido' });
    await envio(e, 902, 92, hace, { entrega: 'entregado' });
    const noLlego = await envio(e, 903, 93, hace, { entrega: 'no_entregado' });
    await pg.query(`UPDATE envios_campana SET entrega_codigo = '131049' WHERE id = $1`, [noLlego]);
    await envio(e, 904, 94, hace);
    // La persona a la que no le llegó agenda después: no se le atribuye a la campaña (no vio el mensaje).
    const cliente = (await pg.query<{ cliente_id: string }>(`SELECT cliente_id FROM envios_campana WHERE id = $1`, [noLlego])).rows[0]!.cliente_id;
    const profesionalId = await crearProfesional(pg, e.cuentaId);
    const creadaEn = new Date(AHORA.getTime() + 2 * HORA);
    await crearCitaDirecta(pg, {
      cuentaId: e.cuentaId,
      clienteId: cliente,
      profesionalId,
      tipo: 'asesoria',
      inicio: new Date(creadaEn.getTime() + 7 * 24 * HORA).toISOString(),
      creadoEn: creadaEn.toISOString(),
    });

    const casos = new CasosMetricasCampanas(comoBaseDatos(pg) as never, opciones());
    const fila = (await casos.reporte(contextoDe(e.cuentaId, e.supervisora))).items.find(x => x.campanaId === e.campanaId)!;
    assert.equal(fila.enviados, 4, 'salieron 4');
    assert.equal(fila.alcanzados, 3, 'la base de la tasa: sin el que no le llegó');
    assert.deepEqual(
      [fila.entregados.valor, fila.entregados.leidos, fila.entregados.noEntregados, fila.entregados.sinConfirmar, fila.entregados.motivo, fila.entregados.formula],
      [2, 1, 1, 1, null, FORMULA_ENTREGA],
    );
    assert.deepEqual(fila.entregados.porMotivo, [{ codigo: '131049', motivo: MOTIVOS_META['131049'], total: 1 }]);
    assert.equal('costo' in fila, false, 'sin costo');
    assert.equal(fila.agendaron, 0, 'la cita de quien no recibió el mensaje no cuenta');
    assert.equal(fila.reactivacion.valor, 0);
    // El detalle trae lo mismo.
    const detalle = await casos.detalle(contextoDe(e.cuentaId, e.supervisora), e.campanaId);
    assert.deepEqual(detalle.entregados, fila.entregados);
    // Sin preguntar a Chatwoot, lo dice.
    const apagado = new CasosMetricasCampanas(comoBaseDatos(pg) as never, opciones({ entregas: false }));
    const sinConsulta = (await apagado.reporte(contextoDe(e.cuentaId, e.supervisora))).items.find(x => x.campanaId === e.campanaId)!;
    assert.equal(sinConsulta.entregados.motivo, ENTREGA_SIN_CONSULTA);
  });

  it('si Meta no le entregó a nadie, la tasa es «sin dato»', async () => {
    const e = await escenario('Nadie la recibió');
    await envio(e, 950, 95, new Date(AHORA.getTime() - HORA), { entrega: 'no_entregado' });
    const casos = new CasosMetricasCampanas(comoBaseDatos(pg) as never, opciones());
    const fila = (await casos.reporte(contextoDe(e.cuentaId, e.supervisora))).items.find(x => x.campanaId === e.campanaId)!;
    assert.deepEqual([fila.enviados, fila.alcanzados, fila.entregados.valor, fila.entregados.noEntregados], [1, 0, 0, 1]);
    assert.deepEqual([fila.reactivacion.valor, fila.reactivacion.motivo], [null, NADIE_LO_RECIBIO]);
    assert.deepEqual(fila.entregados.porMotivo, [{ codigo: null, motivo: NO_ENTREGADO_SIN_CODIGO, total: 1 }]);
  });
});

//*************************************************//
//****  Migración y registro                   ****//
//*************************************************//

describe('migración 113 y registro', () => {


  it('AppModule registra el trabajo y sus opciones; crm.env.example trae las dos variables vacías (encendido, 120)', () => {
    const proveedores = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[];
    assert.ok(proveedores.includes(TrabajoEntregasCampanas));
    assert.ok(proveedores.some(p => typeof p === 'object' && p !== null && (p as { provide?: unknown }).provide === OPCIONES_ENTREGAS_CAMPANAS));
    const texto = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match(texto, /^CRM_ENTREGAS_CAMPANAS=$/m);
    assert.match(texto, /^CRM_ENTREGAS_CAMPANAS_POR_MINUTO=$/m);
  });
});
