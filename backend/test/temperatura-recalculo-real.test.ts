import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import type { ConversacionChatwootLeida, MensajeChatwootLeido } from '../src/integraciones/lector-chatwoot';
import { acumular, conMetadatos, conversacionNueva, type ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { fotoDeChatwootLista } from '../src/modulos/crm/sincronizador-chatwoot';
import { ControladorScoring } from '../src/modulos/http/controladores';
import { AlmacenAppMeta } from '../src/modulos/redes-sociales/app-meta';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { sembrarScoring } from '../src/modulos/scoring/criterios-iniciales';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorConflicto } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * el recálculo de la temperatura con lo que de verdad dijo el cliente.
 *
 * En producción, a las 04:55, `POST /api/scoring/recalcular` dejó 4.282 fríos, 1 tibio y 0 calientes, cuando
 * la simulación sobre las 375 conversaciones del día daba 42 calientes. Se corrió a los pocos minutos de desplegar, con
 * la primera pasada del sincronizador a medio leer: esa pasada lee de la conversación más vieja a la más nueva, así que
 * a las de hoy no había llegado. Aquí se fija:
 *  - una conversación real (simulada, datos inventados) que pasa por el MISMO camino que en producción (mensajes de
 *    Chatwoot → `acumular` con el clasificador del CRM → recálculo) da caliente;
 *  - la conversación unida al lead por la ficha del CRM también cuenta (la misma regla que las etiquetas);
 *  - simular no escribe nada y da lo mismo que recalcular;
 *  - con la foto a medias, recalcular y simular responden 409 y no tocan nada;
 *  - la aplicación de Meta espera al migrador y una tabla que aún no existe es «sin configurar» (sin error).
 */

Logger.overrideLogger(false);

let pg: PGlite;
before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});
after(async () => {
  await pg.close();
});
beforeEach(async () => {
  // La cuenta de Chatwoot es la activa más antigua: una sola por prueba.
  await pg.query(`UPDATE cuentas SET estado = 'archivada'`);
});

const AHORA = Date.now();
const MIN = 60_000;

/** Una conversación de WhatsApp como la entrega Chatwoot v4.17.1, inventada. `quien`: cliente, IA o una asesora. */
function conversacionReal(id: number, identidadHash: string, mensajes: ['cliente' | 'ia' | 'asesora', string][], extra: Partial<ConversacionChatwootLeida> = {}): ConversacionDerivada {
  const inicio = AHORA - mensajes.length * 2 * MIN;
  const crudos: MensajeChatwootLeido[] = mensajes.map(([quien, texto], i) => ({
    id: id * 100 + i + 1,
    content: texto,
    message_type: quien === 'cliente' ? 0 : 1,
    private: false,
    created_at: Math.floor((inicio + i * 2 * MIN) / 1000),
    sender: quien === 'cliente' ? { type: 'contact', id: 900 } : quien === 'ia' ? { type: 'agent_bot', id: 1 } : { type: 'user', id: 7, name: 'Asesora' },
  })) as MensajeChatwootLeido[];
  const leida = {
    id,
    inbox_id: 6,
    status: 'open',
    created_at: Math.floor(inicio / 1000),
    last_activity_at: Math.floor((inicio + mensajes.length * 2 * MIN) / 1000),
    labels: [],
    meta: { sender: { id: 900, phone_number: null } },
    custom_attributes: {},
    ...extra,
  } as unknown as ConversacionChatwootLeida;
  // El mismo camino que el sincronizador (`leerConversacion`): metadatos de la conversación y luego sus mensajes.
  return { ...acumular(conMetadatos(conversacionNueva(leida, identidadHash), leida, identidadHash), crudos, new Set()), mensajesCompletos: true };
}

/** Pide una asesoría: caliente. */
const PIDE_CITA: ['cliente' | 'ia' | 'asesora', string][] = [
  ['cliente', 'Hola buenas tardes'],
  ['ia', '¡Hola! Soy la asistente del negocio. ¿En qué te puedo ayudar?'],
  ['cliente', 'Quisiera información del plan premium'],
  ['ia', 'Con gusto. El plan premium se define después de una asesoría con el profesional.'],
  ['cliente', 'Quiero agendar una asesoría, ¿tienen cupo el sábado?'],
  ['ia', 'Claro, déjame revisar la agenda.'],
];

/** Solo saluda: frío. */
const SOLO_SALUDA: ['cliente' | 'ia' | 'asesora', string][] = [
  ['cliente', 'Hola'],
  ['ia', '¡Hola! ¿En qué te puedo ayudar?'],
];

const routingFalso = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };

function scoringCon(conversaciones: () => ConversacionDerivada[]) {
  const db = baseConTransaccion(pg);
  const sinc = { todas: conversaciones, alCambiar: () => undefined, estado: () => ({ configurado: true, ultimaSincronizacion: new Date(AHORA).toISOString() }) };
  return new CasosScoring(db as never, cifradorTransparente as never, new Auditor(db as never), sinc as never, routingFalso as never);
}

async function cuenta() {
  const cuentaId = await crearCuenta(pg);
  const usuarioId = await crearUsuario(pg, cuentaId, 'Coordinadora [EJEMPLO]', ['ADMIN']);
  await sembrarScoring(baseConTransaccion(pg) as never, cuentaId);
  return { cuentaId, ctx: contextoDe(cuentaId, usuarioId, 'admin') };
}

async function lead(cuentaId: string, hash = randomUUID().replace(/-/g, '')): Promise<{ id: string; hash: string }> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado)
     VALUES ($1,$2,'Lead [EJEMPLO]','+573000000000',$3,'whatsapp','nuevo')`,
    [id, cuentaId, hash],
  );
  return { id, hash };
}

async function nivel(leadId: string): Promise<string | undefined> {
  return (await pg.query<{ nivel: string }>(`SELECT nivel FROM lead_scores WHERE lead_id = $1`, [leadId])).rows[0]?.nivel;
}

describe(' (adenda) · la temperatura sale de lo que dijo el cliente', () => {
  it('una conversación real que pide cita da caliente; solo saludar da frío; sin conversación, frío', async () => {
    const { cuentaId, ctx } = await cuenta();
    const caliente = await lead(cuentaId);
    const frio = await lead(cuentaId);
    const sinConversacion = await lead(cuentaId);
    const foto = [conversacionReal(41, caliente.hash, PIDE_CITA), conversacionReal(42, frio.hash, SOLO_SALUDA)];
    assert.ok(foto[0]!.intenciones.includes('quiere_agendar'), 'el clasificador del CRM ve que pide agendar');

    const resultado = await scoringCon(() => foto).recalcular(ctx);
    assert.deepEqual(resultado, { recalculados: 3, distribucion: { caliente: 1, tibio: 0, frio: 2 } });
    assert.equal(await nivel(caliente.id), 'caliente');
    assert.equal(await nivel(frio.id), 'frio');
    assert.equal(await nivel(sinConversacion.id), 'frio');
  });

  it('la conversación unida al lead por la ficha del CRM también cuenta (la misma regla que las etiquetas)', async () => {
    const { cuentaId, ctx } = await cuenta();
    const unido = await lead(cuentaId);
    // Otro teléfono en Chatwoot, pero la ficha del CRM apunta al lead.
    const foto = [
      conversacionReal(51, 'otro-telefono', PIDE_CITA, {
        custom_attributes: { ficha_crm: `https://crm.ejemplo/panel/leads?ficha=${unido.id}` },
      } as Partial<ConversacionChatwootLeida>),
    ];
    assert.equal(foto[0]!.ficha?.id, unido.id);
    await scoringCon(() => foto).recalcular(ctx);
    assert.equal(await nivel(unido.id), 'caliente');
  });

  it('simular no escribe nada (puntajes, auditoría, servicios) y da lo mismo que recalcular', async () => {
    const { cuentaId, ctx } = await cuenta();
    const a = await lead(cuentaId);
    const b = await lead(cuentaId);
    const foto = [conversacionReal(61, a.hash, PIDE_CITA), conversacionReal(62, b.hash, SOLO_SALUDA)];
    const casos = scoringCon(() => foto);
    const contar = async () =>
      (
        await pg.query<{ puntajes: number; auditoria: number; servicios: number }>(
          `SELECT (SELECT count(*)::int FROM lead_scores WHERE cuenta_id = $1) AS puntajes,
                  (SELECT count(*)::int FROM auditoria WHERE cuenta_id = $1) AS auditoria,
                  (SELECT count(*)::int FROM leads WHERE cuenta_id = $1 AND servicio_interes_id IS NOT NULL) AS servicios`,
          [cuentaId],
        )
      ).rows[0];
    const antes = await contar();

    const simulacion = await casos.simular(ctx, undefined);
    assert.deepEqual(await contar(), antes, 'simular no escribe');
    assert.equal(simulacion.leads, 2);
    assert.equal(simulacion.porSenales, true);
    assert.deepEqual(simulacion.distribucion, { caliente: 1, tibio: 0, frio: 1 });
    assert.deepEqual(simulacion.actual, { caliente: 0, tibio: 0, frio: 0 }, 'aún no se había puntuado');
    assert.equal(simulacion.cambianDeTemperatura, 2);
    assert.deepEqual(simulacion.motivos.caliente.map(m => [m.motivo, m.cantidad]), [['pidio_cita', 1]]);
    assert.equal(simulacion.motivos.caliente[0]!.texto, 'Pidió cita o dio datos para agendar');
    assert.deepEqual(simulacion.foto, { conversaciones: 2, leadsConConversacion: 2 });
    // Las etiquetas: las dos conversaciones no tienen ninguna de temperatura, cambiarían las dos.
    assert.deepEqual({ cambian: simulacion.etiquetas.cambian, conversaciones: simulacion.etiquetas.conversaciones }, { cambian: 2, conversaciones: 2 });

    const recalculo = await casos.recalcular(ctx);
    assert.deepEqual(recalculo.distribucion, simulacion.distribucion, 'la simulación da lo que da el recálculo');
    const otraVez = await casos.simular(ctx, {});
    assert.equal(otraVez.cambianDeTemperatura, 0, 'ya recalculado, no cambia nadie');
  });

  it('simular con las reglas propuestas (sin guardarlas): por puntaje, la temperatura sale de los puntos', async () => {
    const { cuentaId, ctx } = await cuenta();
    const a = await lead(cuentaId);
    const foto = [conversacionReal(71, a.hash, PIDE_CITA)];
    const simulacion = await scoringCon(() => foto).simular(ctx, {
      pesos: [],
      umbrales: { umbralTibio: 40, umbralCaliente: 70, slaMinutos: 30, temperatura: { porSenales: false, diasEnfriarCaliente: 3, diasEnfriarTibio: 7, minMensajesTibio: 3 } },
    });
    assert.equal(simulacion.porSenales, false);
    assert.deepEqual(Object.values(simulacion.motivos).flat().map(m => m.motivo), ['por_puntaje']);
    const guardadas = await pg.query<{ temperatura_por_senales: boolean }>(`SELECT temperatura_por_senales FROM umbrales_scoring WHERE cuenta_id = $1`, [cuentaId]);
    assert.equal(guardadas.rows[0]!.temperatura_por_senales, true, 'las reglas guardadas no cambian');
  });
});

describe(' (adenda) · con la foto de Chatwoot a medias no se recalcula', () => {
  it('la regla: hace falta la primera pasada completa (sin Chatwoot o sin leerlo, no hay nada que esperar)', () => {
    assert.equal(fotoDeChatwootLista({ configurado: true, ultimaSincronizacion: null }, {}), false);
    assert.equal(fotoDeChatwootLista({ configurado: true, ultimaSincronizacion: '2026-11-24T09:55:00Z' }, {}), true);
    assert.equal(fotoDeChatwootLista({ configurado: false, ultimaSincronizacion: null }, {}), true);
    assert.equal(fotoDeChatwootLista({ configurado: true, ultimaSincronizacion: null }, { CRM_LEER_CHATWOOT: 'apagado' }), true);
  });

  it('recalcular, simular, guardar reglas y señales responden 409 y no llaman a nada mientras se lee Chatwoot', async () => {
    const llamadas: string[] = [];
    const anota = (nombre: string) => async () => {
      llamadas.push(nombre);
      return {};
    };
    const casos = { recalcular: anota('recalcular'), simular: anota('simular'), configurar: anota('configurar'), crearSenal: anota('senal') };
    const leyendo = new ControladorScoring(casos as never, { estado: () => ({ configurado: true, ultimaSincronizacion: null }) } as never);
    const peticion = { contexto: contextoDe(randomUUID(), randomUUID()) } as never;
    assert.throws(() => leyendo.recalcular(peticion), ErrorConflicto);
    assert.throws(() => leyendo.recalcular(peticion, '1', {}), ErrorConflicto);
    assert.throws(() => leyendo.simular(peticion, {}), ErrorConflicto);
    assert.throws(() => leyendo.configurar(peticion, {}), ErrorConflicto);
    assert.throws(() => leyendo.crearSenal(peticion, {}), ErrorConflicto);
    assert.deepEqual(llamadas, []);

    const lista = new ControladorScoring(casos as never, { estado: () => ({ configurado: true, ultimaSincronizacion: '2026-11-24T10:00:00Z' }) } as never);
    await lista.recalcular(peticion);
    await lista.recalcular(peticion, '1', {});
    await lista.simular(peticion, {});
    assert.deepEqual(llamadas, ['recalcular', 'simular', 'simular'], '`?simular=1` simula y no recalcula');
  });
});

describe(' (adenda) · la aplicación de Meta espera al migrador', () => {
  it('no lee su tabla hasta que el migrador termina; sin la tabla es «sin configurar», sin error', async () => {
    const consultas: string[] = [];
    const errores: string[] = [];
    const db = {
      query: async (sql: string) => {
        consultas.push(sql);
        throw Object.assign(new Error('relation "conexiones_meta_app" does not exist'), { code: '42P01' });
      },
    };
    let terminar: () => void = () => undefined;
    const migrador = { listo: new Promise<void>(r => (terminar = r)) };
    const almacen = new AlmacenAppMeta(db as never, cifradorTransparente as never, migrador as never);
    (almacen as unknown as { log: Pick<Logger, 'error' | 'warn'> }).log = { error: (m: string) => errores.push(m), warn: (m: string) => errores.push(m) } as never;

    const arranque = almacen.onModuleInit();
    await new Promise(r => setImmediate(r));
    assert.deepEqual(consultas, [], 'espera al migrador');
    terminar();
    await arranque;
    assert.equal(consultas.length, 1);
    assert.equal(almacen.actual(), null);
    assert.deepEqual(errores, [], 'sin «no se pudo descifrar»');
  });
});
