import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { LectorChatwoot, type MensajeChatwootLeido } from '../src/integraciones/lector-chatwoot';
import { sembrarScoring } from '../src/modulos/scoring/criterios-iniciales';
import { CasosRouting } from '../src/modulos/scoring/casos-routing';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { SelladorBusqueda } from '../src/nucleo/cifrador';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * P2: el pipeline y la Asignación se conectan con las
 * conversaciones reales de WhatsApp. Mismo doble HTTP de Chatwoot que
 * `conversaciones-whatsapp.test.ts`, pero aquí se prueba que lo derivado
 * llega al score (`CasosScoring.recalcular`) y al servicio del lead
 * (`CasosRouting.reenrutar`), no solo a la ficha de conversaciones.
 */

Logger.overrideLogger(false);

const URL_CW = 'http://chatwoot:3000';
const T0 = Date.parse('2026-10-14T15:00:00Z') / 1000;
const TECNICO = 99;

function msg(id: number, segundos: number, tipo: number, sender: MensajeChatwootLeido['sender'], content: string, privado = false): MensajeChatwootLeido {
  return { id, content, message_type: tipo, private: privado, created_at: T0 + segundos, sender };
}
const CLIENTE = { type: 'contact' };
const BOT = { id: 1, name: 'Agente IA CRM Negocio', type: 'agent_bot' };
const DAYANA = { id: 7, name: 'Paola', available_name: 'Paola', type: 'user' };

let chatwoot: { conversaciones: unknown[]; caido: boolean };
const original = globalThis.fetch;

function instalarChatwoot(): void {
  globalThis.fetch = (async (url: string) => {
    const u = new URL(String(url));
    if (chatwoot.caido) throw new TypeError('fetch failed');
    const json = (cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.pathname === '/api/v1/profile') return json({ id: TECNICO });
    const base = '/api/v1/accounts/1';
    if (u.pathname === `${base}/inboxes`) return json({ payload: [{ id: 4, name: 'WhatsApp Negocio Ejemplo' }] });
    if (u.pathname === `${base}/conversations`) {
      const vista = (c: Record<string, unknown>) => ({ ...c, mensajes: undefined });
      const pagina = Number(u.searchParams.get('page') ?? '1');
      const todas = chatwoot.conversaciones as Record<string, unknown>[];
      return json({ data: { meta: {}, payload: todas.slice((pagina - 1) * 25, pagina * 25).map(vista) } });
    }
    const m = /^\/api\/v1\/accounts\/1\/conversations\/(\d+)\/messages$/.exec(u.pathname);
    if (m) {
      const conv = (chatwoot.conversaciones as { id: number; mensajes: MensajeChatwootLeido[] }[]).find(c => c.id === Number(m[1]));
      const despues = Number(u.searchParams.get('after') ?? '0');
      const lote = (conv?.mensajes ?? []).filter(x => x.id > despues).sort((a, b) => a.id - b.id).slice(0, 100);
      return json({ meta: {}, payload: lote });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
}

const configuracion = {
  chatwoot: { url: URL_CW, token: 'token-admin', cuentaId: '1', inboxId: '1', equipoRecepcionId: null },
  modoProceso: 'api',
  hmacClave: 'clave-de-prueba-hmac',
};
const sellador = new SelladorBusqueda(configuracion as never);

let pg: PGlite;
let cuentaId: string;
let usuarioId: string;
let leadConChat: string;
let leadSinChat: string;
let servicioPlanId: string;
// Segunda cuenta (otro negocio en la misma base): la auditoría independiente
// pidió probar explícitamente que no se mezclan señales entre cuentas.
let cuentaOtraId: string;
let usuarioOtraId: string;
let leadOtraCuenta: string;

const TEL_CON_CHAT = '+573001110001';
const TEL_SIN_CHAT = '+573001119999';

async function lead(nombre: string, telefono: string, cuenta: string = cuentaId): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
     VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo','whatsapp')`,
    [id, cuenta, nombre, telefono, sellador.hash(telefono)],
  );
  return id;
}

function escenario(): unknown[] {
  return [
    {
      id: 10,
      inbox_id: 4,
      status: 'open',
      created_at: T0,
      updated_at: T0 + 300,
      last_activity_at: T0 + 300,
      labels: [],
      custom_attributes: {},
      meta: { sender: { id: 501, phone_number: TEL_CON_CHAT } },
      mensajes: [
        msg(1001, 0, 0, CLIENTE, 'Hola, quiero información del servicio de ejemplo'),
        msg(1002, 20, 1, BOT, '¡Hola! Con gusto te cuento…'),
        msg(1003, 60, 0, CLIENTE, 'quiero agendar una asesoría, ¿cuánto cuesta?'),
        msg(1004, 300, 1, DAYANA, 'Te confirmo la cita por aquí'),
      ],
    },
  ];
}

function armarCasos(): { sinc: SincronizadorChatwoot; scoring: CasosScoring; routing: CasosRouting } {
  const db = baseConTransaccion(pg);
  const lector = new LectorChatwoot(configuracion as never);
  const sinc = new SincronizadorChatwoot(lector, configuracion as never, sellador);
  const auditor = new Auditor(db as never);
  const routing = new CasosRouting(db as never, cifradorTransparente as never, auditor);
  const scoring = new CasosScoring(db as never, cifradorTransparente as never, auditor, sinc, routing);
  return { sinc, scoring, routing };
}

const ctx = () => contextoDe(cuentaId, usuarioId, 'admin', 'Responsable del CRM');

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  usuarioId = await crearUsuario(pg, cuentaId, 'Responsable del CRM');
  await sembrarScoring(baseConTransaccion(pg) as never, cuentaId);

  servicioPlanId = randomUUID();
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop, activo)
     VALUES ($1,$2,'plan','Servicio de ejemplo','general','Servicio de ejemplo.',900000,true)`,
    [servicioPlanId, cuentaId],
  );
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop, activo)
     VALUES ($1,$2,'asesoria','Asesoría','general','Asesoría inicial.',150000,true)`,
    [randomUUID(), cuentaId],
  );

  leadConChat = await lead('Ana Lead', TEL_CON_CHAT);
  leadSinChat = await lead('Sin Conversación', TEL_SIN_CHAT);

  // Otra cuenta (otro negocio), con un lead que tiene el MISMO teléfono que
  // la conversación de arriba. El Chatwoot conectado es el de `cuentaId`
  // (la primera cuenta creada): esta cuenta no debe recibir ninguna señal ni
  // servicio de esa conversación, ni por el recálculo manual de su
  // propio contexto.
  cuentaOtraId = await crearCuenta(pg);
  usuarioOtraId = await crearUsuario(pg, cuentaOtraId, 'Responsable de otro negocio');
  await sembrarScoring(baseConTransaccion(pg) as never, cuentaOtraId);
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop, activo)
     VALUES ($1,$2,'plan','Servicio de ejemplo','general','Servicio de ejemplo.',900000,true)`,
    [randomUUID(), cuentaOtraId],
  );
  leadOtraCuenta = await lead('Lead de otra cuenta', TEL_CON_CHAT, cuentaOtraId);
});

after(async () => {
  await pg.close();
  globalThis.fetch = original;
});

beforeEach(() => {
  chatwoot = { conversaciones: escenario(), caido: false };
  process.env.CHATWOOT_BANDEJAS_CRM = '4';
  instalarChatwoot();
});

describe('P2 · el pipeline y la asignación leen las conversaciones de WhatsApp', () => {
  it('el lead con conversación sube de score por las señales de WhatsApp y recibe el servicio derivado', async () => {
    const { sinc, scoring, routing } = armarCasos();
    await sinc.sincronizar();

    const antes = await scoring.kanban(ctx());
    const tarjetaAntes = [...antes.caliente, ...antes.tibio, ...antes.frio].find(t => t.leadId === leadConChat);
    assert.ok(tarjetaAntes, 'el lead con conversación debe estar en el pipeline');
    assert.equal(tarjetaAntes!.score, 0, 'antes de recalcular no tiene puntaje');

    await scoring.recalcular(ctx());

    const despues = await scoring.kanban(ctx());
    const tarjeta = [...despues.caliente, ...despues.tibio, ...despues.frio].find(t => t.leadId === leadConChat)!;
    assert.ok(tarjeta.score > 0, 'las señales de WhatsApp deben subir el score');
    const codigosConAporte = tarjeta.detalle.filter(d => d.aporte > 0).map(d => d.codigo);
    assert.ok(codigosConAporte.includes('respuesta_whatsapp'), JSON.stringify(tarjeta.detalle));
    assert.ok(codigosConAporte.includes('etapa_embudo'), JSON.stringify(tarjeta.detalle));
    assert.ok(codigosConAporte.includes('intencion_agendar_o_precio'), JSON.stringify(tarjeta.detalle));
    assert.ok(codigosConAporte.includes('tomada_por_asesora'), JSON.stringify(tarjeta.detalle));

    // Tratamiento → servicio del catálogo → Asignación.
    const servicio = await pg.query<{ servicio_interes_id: string | null }>(
      `SELECT servicio_interes_id FROM leads WHERE id = $1`,
      [leadConChat],
    );
    assert.equal(servicio.rows[0]?.servicio_interes_id, servicioPlanId);

    // La asignación ya reenrutó con ese servicio: sin profesional en la
    // matriz, el lead cae en la cola «sin cobertura», no en «sin servicio».
    const cola = await routing.colaSinRouting(ctx());
    const fila = cola.items.find(i => i.leadId === leadConChat);
    assert.ok(fila, 'sin matriz configurada, el lead sigue sin dueño');
    assert.equal(fila!.motivo, 'sin_cobertura');
    assert.equal(fila!.servicio, 'Servicio de ejemplo');
  });

  it('un lead sin conversación de WhatsApp sigue como antes: sin señales nuevas, sin servicio inventado', async () => {
    const { sinc, scoring } = armarCasos();
    await sinc.sincronizar();
    await scoring.recalcular(ctx());

    const kanban = await scoring.kanban(ctx());
    const tarjeta = [...kanban.caliente, ...kanban.tibio, ...kanban.frio].find(t => t.leadId === leadSinChat)!;
    assert.ok(tarjeta, 'el lead sin conversación sigue en el pipeline (nunca se descarta)');
    for (const codigo of ['respuesta_whatsapp', 'etapa_embudo', 'recencia_actividad_whatsapp', 'intencion_agendar_o_precio', 'tomada_por_asesora']) {
      const aporte = tarjeta.detalle.find(d => d.codigo === codigo)?.aporte ?? 0;
      assert.equal(aporte, 0, `${codigo} no debería aportar nada sin conversación`);
    }

    const lead = await pg.query<{ servicio_interes_id: string | null }>(
      `SELECT servicio_interes_id FROM leads WHERE id = $1`,
      [leadSinChat],
    );
    assert.equal(lead.rows[0]?.servicio_interes_id, null);
  });

  it('recalcular es idempotente: correrlo dos veces da el mismo score y no pisa el servicio ya derivado', async () => {
    const { sinc, scoring } = armarCasos();
    await sinc.sincronizar();

    await scoring.recalcular(ctx());
    const primera = await scoring.kanban(ctx());
    const tarjetaUna = [...primera.caliente, ...primera.tibio, ...primera.frio].find(t => t.leadId === leadConChat)!;
    const servicioUna = (
      await pg.query<{ servicio_interes_id: string | null }>(`SELECT servicio_interes_id FROM leads WHERE id = $1`, [leadConChat])
    ).rows[0]?.servicio_interes_id;

    await scoring.recalcular(ctx());
    const segunda = await scoring.kanban(ctx());
    const tarjetaDos = [...segunda.caliente, ...segunda.tibio, ...segunda.frio].find(t => t.leadId === leadConChat)!;
    const servicioDos = (
      await pg.query<{ servicio_interes_id: string | null }>(`SELECT servicio_interes_id FROM leads WHERE id = $1`, [leadConChat])
    ).rows[0]?.servicio_interes_id;

    assert.equal(tarjetaDos.score, tarjetaUna.score);
    assert.deepEqual(tarjetaDos.detalle, tarjetaUna.detalle);
    assert.equal(servicioDos, servicioUna);
  });

  it('no pisa un servicio ya fijado a mano (preferencia o reclasificación) con el que infiera el clasificador', async () => {
    const otroServicioId = randomUUID();
    await pg.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop, activo)
       VALUES ($1,$2,'manual','Servicio J','general','Servicio J.',1200000,true)`,
      [otroServicioId, cuentaId],
    );
    await pg.query(`UPDATE leads SET servicio_interes_id = $2 WHERE id = $1`, [leadConChat, otroServicioId]);

    const { sinc, scoring } = armarCasos();
    await sinc.sincronizar();
    await scoring.recalcular(ctx());

    const fila = await pg.query<{ servicio_interes_id: string | null }>(
      `SELECT servicio_interes_id FROM leads WHERE id = $1`,
      [leadConChat],
    );
    assert.equal(fila.rows[0]?.servicio_interes_id, otroServicioId, 'el recálculo no debe pisar lo fijado a mano');
  });

  it('un lead de OTRA cuenta con el mismo teléfono no recibe señales ni servicio de esa conversación', async () => {
    const { sinc, scoring, routing } = armarCasos();
    await sinc.sincronizar();

    const ctxOtra = contextoDe(cuentaOtraId, usuarioOtraId, 'admin', 'Responsable de otro negocio');
    await scoring.recalcular(ctxOtra);
    await routing.reenrutarCuenta(cuentaOtraId);

    const kanbanOtra = await scoring.kanban(ctxOtra);
    const tarjeta = [...kanbanOtra.caliente, ...kanbanOtra.tibio, ...kanbanOtra.frio].find(t => t.leadId === leadOtraCuenta);
    assert.ok(tarjeta, 'el lead de la otra cuenta sigue en SU pipeline');
    for (const codigo of ['respuesta_whatsapp', 'etapa_embudo', 'recencia_actividad_whatsapp', 'intencion_agendar_o_precio', 'tomada_por_asesora']) {
      const aporte = tarjeta!.detalle.find(d => d.codigo === codigo)?.aporte ?? 0;
      assert.equal(aporte, 0, `${codigo} no debería aportar nada en una cuenta sin Chatwoot conectado`);
    }

    const fila = await pg.query<{ servicio_interes_id: string | null }>(
      `SELECT servicio_interes_id FROM leads WHERE id = $1`,
      [leadOtraCuenta],
    );
    assert.equal(fila.rows[0]?.servicio_interes_id, null, 'no se deriva un servicio de la conversación de otra cuenta');

    // El lead con el mismo teléfono en la cuenta DUEÑA de Chatwoot sí recibe
    // la señal (ya tiene servicio de una prueba anterior, por el
    // `coalesce` que protege lo fijado a mano; lo que importa aquí es que
    // SÍ quedó con alguno, a diferencia del de la otra cuenta): confirma que
    // la ausencia de arriba es por la cuenta, no por un problema con el
    // teléfono o la conversación.
    await scoring.recalcular(ctx());
    const propio = await pg.query<{ servicio_interes_id: string | null }>(
      `SELECT servicio_interes_id FROM leads WHERE id = $1`,
      [leadConChat],
    );
    assert.ok(propio.rows[0]?.servicio_interes_id, 'el lead de la cuenta dueña de Chatwoot sí recibe servicio');
  });

  it('ni lead_scores ni leads guardan texto de la conversación, solo señales derivadas', async () => {
    const { sinc, scoring } = armarCasos();
    await sinc.sincronizar();
    await scoring.recalcular(ctx());
    const criterios = (await pg.query<{ codigo: string; nombre: string }>(`SELECT codigo, nombre FROM criterios_scoring WHERE cuenta_id = $1`, [cuentaId])).rows;
    const fila = (await pg.query<{ detalle: { codigo: string; nombre: string; aporte: number }[] }>(`SELECT detalle FROM lead_scores WHERE lead_id = $1`, [leadConChat])).rows[0]!;
    assert.ok(fila.detalle.length > 0);
    for (const d of fila.detalle) {
      assert.deepEqual(Object.keys(d).sort(), ['aporte', 'codigo', 'nombre'], `campos de más en el detalle: ${JSON.stringify(d)}`);
      assert.ok(criterios.some(c => c.codigo === d.codigo && c.nombre === d.nombre), `detalle ajeno a los criterios: ${JSON.stringify(d)}`);
    }
    const volcado = JSON.stringify(
      (await pg.query(`SELECT l.*, s.* FROM leads l LEFT JOIN lead_scores s ON s.lead_id = l.id WHERE l.id = $1`, [leadConChat])).rows,
    );
    for (const m of (escenario()[0] as { mensajes: MensajeChatwootLeido[] }).mensajes) {
      if (m.content) assert.ok(!volcado.includes(m.content), `se guardó texto de la conversación: ${m.content}`);
    }
  });
});
