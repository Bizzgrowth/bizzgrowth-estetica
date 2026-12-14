import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { INestApplication } from '@nestjs/common';
import { AVISO_BANDEJA_FUERA, AVISO_OTRO_PIPELINE, AVISO_SIN_VERIFICAR, AVISO_SOLO_LEAD } from '../src/modulos/chatwoot-botones/ficha-contacto';
import { EtiquetasTemperatura } from '../src/modulos/crm/etiquetas-temperatura';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { EntradaPipelineEstandar, pipelineEstandar } from '../src/modulos/pipeline-asesoras/pipeline-estandar';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { ErrorConflicto } from '../src/nucleo/errores-http';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { chatwootFalso, levantarPanel, sellador, SESION_ADMIN, SESION_AGENTE, type ChatwootFalso, type ConvFalsa } from './apoyo-panel-chatwoot';

/**
 * («acá deberíamos poder escribir y modificar los datos de estas secciones, todas
 * las etapas entren a un pipeline estandarizado del inicio»), decisiones de las preguntas de opciones de ese día:
 *
 * 1. «Toda conversación entra a la primera etapa»: el lead que crea el agente entra YA en la primera etapa (General)
 *    del pipeline estandarizado (`EntradaPipelineEstandar`), solo si su conversación es de una bandeja del CRM
 *    (CHATWOOT_BANDEJAS_CRM) y con CRM_PIPELINE_AUTO=encendido; por el camino del motor (historial `automatico`,
 *    `general.alta_lead`, sin fijar). (Lo de las conversaciones resueltas, en `pipeline-automatico.test.ts`.)
 * 2. «Etapa y temperatura» editables desde la ficha del panel «Contacto»:
 *    - PATCH /api/chatwoot-botones/ficha/etapa: por `moverNucleo` (historial, auditoría con el id de Chatwoot y
 *      `vista: 'ficha_chatwoot'`, 409 si alguien la movió), fijada a mano;
 *    - PATCH /api/chatwoot-botones/ficha/temperatura: fijada (nivel, nombre en Chatwoot y fecha; el recálculo no la
 *      pisa) o de vuelta a automática; la auditoría lleva el id, nunca el nombre; `lead_scores.nivel` (lo que leen
 *      las etiquetas de Chatwoot y los segmentos de campañas) es el fijado;
 *    - la misma puerta que el PATCH de datos: sesión de Chatwoot que ve la conversación, teléfono verificado con el
 *      wa_id (un contacto sintético de una bandeja API, bloqueado) y un lead sin convertir.
 * 059 se aplica dos veces sin cambiar nada; su restricción solo exige la coherencia de las columnas del fijado (no
 * `nivel = nivel_fijado`), para que el código anterior a la 059 (vuelta atrás al sha anterior) no falle con 23514.
 * Datos inventados ([EJEMPLO], .invalid, +5700…).
 */

let pg: PGlite;
let chatwoot: ChatwootFalso;
let app: INestApplication;
let base = '';
let cuentaId = '';
let pipelineId = '';
const etapas: Record<string, string> = {};
let scoring: CasosScoring;
let casosPipeline: CasosPipelineAsesoras;
const convsBase: ConvFalsa[] = [];
let siguiente = 900;

const db = () => baseConTransaccion(pg);
/** Los leads cuya etiqueta de temperatura de Chatwoot se pidió reconciliar al instante (corrección 6). */
const etiquetasPedidas: string[] = [];
const routingFalso = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };

async function leadCon(conv: Partial<ConvFalsa> = {}, estado = 'nuevo'): Promise<{ id: string; conv: number; tel: string }> {
  const n = siguiente++;
  const tel = `+570000000${n}`;
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1,$2,'Lead [EJEMPLO]',$3,$4,'whatsapp',$5)`,
    [id, cuentaId, tel, sellador.hash(tel), estado],
  );
  const c: ConvFalsa = { id: n, inbox_id: 4, status: 'open', telefono: tel, ...conv };
  convsBase.push(c);
  chatwoot.convs.push({ ...c });
  return { id, conv: n, tel };
}

const pedir = (conv: number, cabeceras: Record<string, string> = SESION_AGENTE) => fetch(`${base}/api/chatwoot-botones/ficha?conversacion=${conv}`, { headers: cabeceras });
const ficha = async (conv: number) => {
  const r = await pedir(conv);
  assert.equal(r.status, 200);
  return (await r.json()) as any;
};
const patch = (ruta: 'etapa' | 'temperatura', cuerpo: unknown, cabeceras: Record<string, string> = SESION_AGENTE) =>
  fetch(`${base}/api/chatwoot-botones/ficha/${ruta}`, { method: 'PATCH', headers: { ...cabeceras, 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
const posicion = async (leadId: string) =>
  (await pg.query<{ etapa_id: string; fijada_a_mano: boolean; movido_por: string | null }>(`SELECT etapa_id, fijada_a_mano, movido_por FROM pipeline_posiciones WHERE lead_id = $1`, [leadId])).rows[0] ?? null;
const puntaje = async (leadId: string) =>
  (await pg.query<{ nivel: string; score: number; nivel_fijado: string | null; fijado_por_chatwoot_id: number | null; fijado_por_nombre: string | null; fijado_en: Date | null }>(
    `SELECT nivel, score, nivel_fijado, fijado_por_chatwoot_id, fijado_por_nombre, fijado_en FROM lead_scores WHERE lead_id = $1`,
    [leadId],
  )).rows[0] ?? null;
const auditorias = async (accion: string, leadId: string) =>
  (await pg.query<{ actor_id: string | null; antes: any; despues: any }>(`SELECT actor_id, antes, despues FROM auditoria WHERE accion = $1 AND recurso_id = $2 ORDER BY ocurrido_en`, [accion, leadId])).rows;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  await pg.query(`UPDATE cuentas SET estado = 'archivada'`);
  cuentaId = await crearCuenta(pg);
  // El pipeline estandarizado: el único activo de leads con reglas automáticas (057), con General primero.
  pipelineId = randomUUID();
  await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1,$2,'Contact center [EJEMPLO]','contact_center','lead')`, [pipelineId, cuentaId]);
  for (const [orden, nombre, regla] of [[0, 'General', 'general'], [1, 'potencial', 'potencial'], [2, 'Asesoría', 'asesoria']] as const) {
    etapas[nombre] = randomUUID();
    await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden) VALUES ($1,$2,$3,$4)`, [etapas[nombre], pipelineId, nombre, orden]);
    await pg.query(`INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1,$2,$3)`, [etapas[nombre], pipelineId, regla]);
  }
  // Otro pipeline de leads SIN reglas: no es el estandarizado.
  const otro = randomUUID();
  etapas['Otra'] = randomUUID();
  await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1,$2,'Marketing [EJEMPLO]','marketing','lead')`, [otro, cuentaId]);
  await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden) VALUES ($1,$2,'Otra',0)`, [etapas['Otra'], otro]);
  // Criterios de WhatsApp para que el recálculo dé un puntaje (sin conversación: solo recencia aplica).
  await pg.query(`UPDATE criterios_scoring SET peso = 0, activo = false WHERE cuenta_id = $1 AND codigo IN ('servicio','ticket','intencion','urgencia')`, [cuentaId]);

  chatwoot = await chatwootFalso();
  chatwoot.bandejasDe['tok-agente'] = [4, 5];
  scoring = new CasosScoring(db() as never, cifradorTransparente as never, new Auditor(db() as never), { todas: () => [], alCambiar: () => {} } as never, routingFalso as never);
  casosPipeline = new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), {} as never);
  ({ app, base } = await levantarPanel(pg, chatwoot, null, {}, {
    proveedores: [
      { provide: CasosPipelineAsesoras, useValue: casosPipeline },
      { provide: CasosScoring, useValue: scoring },
      {
        provide: EtiquetasTemperatura,
        useValue: { reconciliarLead: async (id: string) => (etiquetasPedidas.push(id), { estado: 'hecha', escrituras: 1, sinCambio: 0, sinConversacion: 0, pendientes: 0, fallidas: 0 }) },
      },
    ],
  }));
});

after(async () => {
  await app.close();
  await chatwoot.cerrar();
  await pg.close();
});

beforeEach(() => {
  olvidarSesionesChatwoot();
  chatwoot.convs = convsBase.map((c) => ({ ...c }));
});

describe('059 · temperatura fijada', () => {


  it('vuelta atrás: el código anterior a la 059 recalcula y reclasifica un lead fijado sin 23514 (pisa `nivel`, deja lo fijado)', async () => {
    const l = await leadCon();
    await pg.query(`INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, detalle) VALUES ($1,$2,10,'frio','[]')`, [l.id, cuentaId]);
    await pg.query(
      `UPDATE lead_scores SET nivel = 'caliente', nivel_fijado = 'caliente', fijado_por_chatwoot_id = 9, fijado_por_nombre = 'Asesora [EJEMPLO]', fijado_en = now() WHERE lead_id = $1`,
      [l.id],
    );
    // El UPSERT del recálculo del código anterior, literal.
    await pg.query(
      `INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, detalle, valor_estimado_cop, calculado_en, es_demo)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6, now(), $7)
         ON CONFLICT (lead_id) DO UPDATE
         SET score = EXCLUDED.score, nivel = EXCLUDED.nivel, detalle = EXCLUDED.detalle,
             valor_estimado_cop = EXCLUDED.valor_estimado_cop, calculado_en = now(), es_demo = EXCLUDED.es_demo`,
      [l.id, cuentaId, 12, 'frio', '[]', null, false],
    );
    assert.deepEqual([(await puntaje(l.id))?.nivel, (await puntaje(l.id))?.nivel_fijado], ['frio', 'caliente']);
    // El UPSERT de la reclasificación del código anterior, literal.
    await pg.query(
      `INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, detalle, es_demo)
         VALUES ($1,$2,$3,$4,'[]'::jsonb,$5)
         ON CONFLICT (lead_id) DO UPDATE SET nivel = EXCLUDED.nivel, calculado_en = now(), es_demo = EXCLUDED.es_demo`,
      [l.id, cuentaId, 12, 'tibio', false],
    );
    const s = await puntaje(l.id);
    assert.deepEqual([s?.nivel, s?.nivel_fijado, s?.fijado_por_chatwoot_id], ['tibio', 'caliente', 9]);
  });
});

describe('decisión 2 · la ficha ofrece editar etapa y temperatura', () => {
  it('un lead verificado: las etapas del pipeline estandarizado en su orden, sin etapa todavía, y la temperatura editable', async () => {
    const l = await leadCon();
    const f = await ficha(l.conv);
    assert.deepEqual(f.editar.etapa.etapas.map((e: any) => e.nombre), ['General', 'potencial', 'Asesoría']);
    assert.equal(f.editar.etapa.pipelineId, pipelineId);
    assert.equal(f.editar.etapa.actualId, null);
    assert.equal(f.editar.etapa.enOtroPipeline, false);
    assert.equal(f.editar.temperatura, true);
    assert.equal(f.temperaturaFijada, null);
  });

  it('un cliente, un contacto sin ficha o un teléfono sin verificar: no se ofrece editar', async () => {
    const tel = '+570000000977';
    await crearCliente(pg, cuentaId, { telefono: tel });
    await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE telefono_cifrado = $1`, [tel, sellador.hash(tel)]);
    chatwoot.convs.push({ id: 977, inbox_id: 4, status: 'open', telefono: tel });
    chatwoot.convs.push({ id: 978, inbox_id: 4, status: 'open', telefono: '+570000000978' });
    assert.equal((await ficha(977)).editar, null);
    assert.equal((await ficha(978)).editar, null);
    const l = await leadCon({ contactInboxes: [{ source_id: '570000000111', inbox: { id: 4, channel_type: 'Channel::Whatsapp' } }] });
    assert.equal((await ficha(l.conv)).editar, null);
  });

  it('corrección (c): fuera de las bandejas del CRM (la 6) no hay ficha (panel nativo); el PATCH responde 422 sin escribir', async () => {
    const previo = process.env.CHATWOOT_BANDEJAS_CRM;
    process.env.CHATWOOT_BANDEJAS_CRM = '4';
    try {
      const fuera = await leadCon({ inbox_id: 6 });
      const r = await pedir(fuera.conv, SESION_ADMIN);
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { activo: false });
      for (const [ruta, cuerpo] of [['etapa', { etapaId: etapas['General'], desdeEtapaId: null }], ['temperatura', { nivel: 'caliente' }]] as const) {
        const p = await patch(ruta, { conversacion: fuera.conv, ...cuerpo }, SESION_ADMIN);
        assert.equal(p.status, 422, ruta);
        assert.equal(((await p.json()) as any).errores.general, AVISO_BANDEJA_FUERA);
      }
      assert.equal(await posicion(fuera.id), null);
      assert.equal(await puntaje(fuera.id), null);
      // En la 4, como siempre.
      const dentro = await leadCon();
      const fd = await ficha(dentro.conv);
      assert.equal(fd.editar.temperatura, true);
      assert.equal(fd.motivoNoEditable, null);
    } finally {
      if (previo === undefined) delete process.env.CHATWOOT_BANDEJAS_CRM;
      else process.env.CHATWOOT_BANDEJAS_CRM = previo;
    }
  });
});

describe('decisión 2 · PATCH /ficha/etapa', () => {
  it('mueve por el camino del panel: posición fijada a mano, historial «chatwoot» y auditoría con el id de Chatwoot y la vista; la ficha vuelve con la etapa', async () => {
    const l = await leadCon();
    const r = await patch('etapa', { conversacion: l.conv, etapaId: etapas['potencial'], desdeEtapaId: null });
    assert.equal(r.status, 200, await r.clone().text());
    const f = (await r.json()) as any;
    assert.equal(f.pipeline[0].etapa, 'potencial');
    assert.equal(f.editar.etapa.actualId, etapas['potencial']);
    const pos = await posicion(l.id);
    assert.deepEqual([pos?.etapa_id, pos?.fijada_a_mano, pos?.movido_por], [etapas['potencial'], true, null]);
    const mov = (await pg.query<{ origen: string; etapa_destino_nombre: string }>(`SELECT origen, etapa_destino_nombre FROM pipeline_movimientos WHERE lead_id = $1`, [l.id])).rows;
    assert.deepEqual(mov, [{ origen: 'chatwoot', etapa_destino_nombre: 'potencial' }]);
    const [a] = await auditorias('pipeline_persona_movida', l.id);
    assert.equal(a!.actor_id, null);
    assert.equal(a!.despues.vista, 'ficha_chatwoot');
    assert.equal(a!.despues.chatwootUsuarioId, 9);
    assert.equal(JSON.stringify(a).includes('Asesora'), false, 'nunca el nombre');
  });

  it('409 si alguien la movió mientras tanto (la etapa que vio ya no es la suya); la misma etapa no deja historia', async () => {
    const l = await leadCon();
    assert.equal((await patch('etapa', { conversacion: l.conv, etapaId: etapas['General'], desdeEtapaId: null })).status, 200);
    const tarde = await patch('etapa', { conversacion: l.conv, etapaId: etapas['Asesoría'], desdeEtapaId: null });
    assert.equal(tarde.status, 409);
    assert.equal((await posicion(l.id))?.etapa_id, etapas['General']);
    assert.equal((await patch('etapa', { conversacion: l.conv, etapaId: etapas['General'], desdeEtapaId: etapas['General'] })).status, 200);
    assert.equal(Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM pipeline_movimientos WHERE lead_id = $1`, [l.id])).rows[0]!.n), 1);
  });

  it('422 con una etapa de otro pipeline o sin etapa; nada se escribe', async () => {
    const l = await leadCon();
    for (const etapaId of [etapas['Otra'], undefined, 'no-es-un-id']) {
      const r = await patch('etapa', { conversacion: l.conv, etapaId, desdeEtapaId: null });
      assert.equal(r.status, 422);
      assert.ok(((await r.json()) as any).errores.etapa);
    }
    assert.equal(await posicion(l.id), null);
  });

  it('en otro pipeline (no el estandarizado): la ficha lo dice (`enOtroPipeline`) y el PATCH no la saca de allí (422), ni a un administrador', async () => {
    const l = await leadCon();
    await pg.query(
      `INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, lead_id, etapa_id, movido_por, fijada_a_mano)
       SELECT $1, e.pipeline_id, $2, 'lead', $3, e.id, NULL, true FROM pipeline_etapas e WHERE e.id = $4`,
      [randomUUID(), cuentaId, l.id, etapas['Otra']],
    );
    const f = await ficha(l.conv);
    assert.deepEqual([f.editar.etapa.enOtroPipeline, f.editar.etapa.actualId], [true, null]);
    for (const [cabeceras, desdeEtapaId] of [[SESION_AGENTE, null], [SESION_ADMIN, etapas['Otra']]] as const) {
      const r = await patch('etapa', { conversacion: l.conv, etapaId: etapas['General'], desdeEtapaId }, cabeceras);
      assert.equal(r.status, 422);
      assert.equal(((await r.json()) as any).errores.etapa, AVISO_OTRO_PIPELINE);
    }
    assert.equal((await posicion(l.id))?.etapa_id, etapas['Otra']);
  });

  it('la misma puerta que el PATCH de datos: sin sesión 401; teléfono no verificado (o un contacto sintético de una bandeja API) 422; un cliente 422', async () => {
    const l = await leadCon();
    assert.equal((await patch('etapa', { conversacion: l.conv, etapaId: etapas['General'], desdeEtapaId: null }, {})).status, 401);
    const cambiado = await leadCon({ contactInboxes: [{ source_id: '570000000111', inbox: { id: 4, channel_type: 'Channel::Whatsapp' } }] });
    const sintetico = await leadCon({ inbox_id: 5, contactInboxes: [{ source_id: 'api-x', inbox: { id: 5, channel_type: 'Channel::Api' } }] });
    for (const x of [cambiado, sintetico]) {
      const r = await patch('etapa', { conversacion: x.conv, etapaId: etapas['General'], desdeEtapaId: null });
      assert.equal(r.status, 422);
      assert.equal(((await r.json()) as any).errores.general, AVISO_SIN_VERIFICAR);
      assert.equal(await posicion(x.id), null);
    }
    const tel = '+570000000979';
    await crearCliente(pg, cuentaId, { telefono: tel });
    await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE telefono_cifrado = $1`, [tel, sellador.hash(tel)]);
    chatwoot.convs.push({ id: 979, inbox_id: 4, status: 'open', telefono: tel });
    const p = await patch('etapa', { conversacion: 979, etapaId: etapas['General'], desdeEtapaId: null });
    assert.equal(p.status, 422);
    assert.equal(((await p.json()) as any).errores.general, AVISO_SOLO_LEAD);
  });
});

describe('decisión 2 · PATCH /ficha/temperatura', () => {
  it('fija la temperatura: nivel, quién (nombre en Chatwoot) y cuándo; auditoría con el id, sin nombre; el recálculo NO la pisa', async () => {
    const l = await leadCon();
    const r = await patch('temperatura', { conversacion: l.conv, nivel: 'caliente' });
    assert.equal(r.status, 200, await r.clone().text());
    const f = (await r.json()) as any;
    assert.equal(f.temperatura, 'caliente');
    assert.equal(f.temperaturaFijada.por, 'Asesora [EJEMPLO]');
    assert.ok(Date.parse(f.temperaturaFijada.en) > Date.now() - 60_000);
    const s = await puntaje(l.id);
    assert.deepEqual([s?.nivel, s?.nivel_fijado, s?.fijado_por_chatwoot_id, s?.fijado_por_nombre], ['caliente', 'caliente', 9, 'Asesora [EJEMPLO]']);
    const [a] = await auditorias('lead_temperatura_fijada', l.id);
    assert.equal(a!.despues.chatwootUsuarioId, 9);
    assert.equal(a!.despues.nivel, 'caliente');
    assert.equal(JSON.stringify(a).includes('Asesora'), false, 'la auditoría no lleva el nombre');

    // El recálculo de toda la cuenta (el automático o el botón) deja el nivel fijado y actualiza el puntaje.
    await (scoring as any).recalcularCuenta(cuentaId);
    const despues = await puntaje(l.id);
    assert.equal(despues?.nivel, 'caliente');
    assert.equal(despues?.nivel_fijado, 'caliente');
    // Lo que leen las etiquetas de Chatwoot (crm/etiquetas-temperatura.ts) y los segmentos de campañas: `nivel`.
    const leido = await pg.query<{ nivel: string }>(`SELECT s.nivel FROM lead_scores s JOIN leads l ON l.id = s.lead_id WHERE l.id = $1`, [l.id]);
    assert.equal(leido.rows[0]!.nivel, 'caliente');
  });

  it('«Volver a automático» quita lo fijado, deja el nivel del motor y lo audita; repetirlo no hace nada', async () => {
    const l = await leadCon();
    await patch('temperatura', { conversacion: l.conv, nivel: 'frio' });
    const r = await patch('temperatura', { conversacion: l.conv, nivel: 'automatica' });
    assert.equal(r.status, 200);
    const f = (await r.json()) as any;
    assert.equal(f.temperaturaFijada, null);
    const s = await puntaje(l.id);
    assert.equal(s?.nivel_fijado, null);
    assert.equal(s?.fijado_por_nombre, null);
    // El del motor: el que corresponde a su puntaje con los umbrales de la cuenta (40 y 70 por defecto).
    assert.equal(s?.nivel, s!.score >= 70 ? 'caliente' : s!.score >= 40 ? 'tibio' : 'frio');
    assert.equal((await auditorias('lead_temperatura_automatica', l.id)).length, 1);
    await patch('temperatura', { conversacion: l.conv, nivel: 'automatica' });
    assert.equal((await auditorias('lead_temperatura_automatica', l.id)).length, 1);
  });

  it('cambiar a otro nivel la vuelve a fijar (con quien la cambió); el mismo nivel y la misma persona, no audita otra vez', async () => {
    const l = await leadCon();
    await patch('temperatura', { conversacion: l.conv, nivel: 'tibio' });
    await patch('temperatura', { conversacion: l.conv, nivel: 'tibio' });
    assert.equal((await auditorias('lead_temperatura_fijada', l.id)).length, 1);
    const r = await patch('temperatura', { conversacion: l.conv, nivel: 'frio' }, SESION_ADMIN);
    assert.equal(r.status, 200);
    const s = await puntaje(l.id);
    assert.deepEqual([s?.nivel, s?.fijado_por_chatwoot_id, s?.fijado_por_nombre], ['frio', 5, 'Admin [EJEMPLO]']);
  });

  it('422 con un nivel que no existe; la misma puerta (sin verificar, cliente); un lead convertido no se toca', async () => {
    const l = await leadCon();
    const malo = await patch('temperatura', { conversacion: l.conv, nivel: 'templado' });
    assert.equal(malo.status, 422);
    assert.ok(((await malo.json()) as any).errores.temperatura);
    assert.equal(await puntaje(l.id), null);
    const cambiado = await leadCon({ contactInboxes: [{ source_id: '570000000111', inbox: { id: 4, channel_type: 'Channel::Whatsapp' } }] });
    assert.equal((await patch('temperatura', { conversacion: cambiado.conv, nivel: 'caliente' })).status, 422);
    assert.equal(await puntaje(cambiado.id), null);
    const convertido = await leadCon({}, 'convertido');
    assert.equal((await patch('temperatura', { conversacion: convertido.conv, nivel: 'caliente' })).status, 422);
  });

  it(' (antes  a): reclasificar desde el panel del CRM es otra decisión a mano: reemplaza la de la ficha y el recálculo no la pisa', async () => {
    const l = await leadCon();
    await patch('temperatura', { conversacion: l.conv, nivel: 'caliente' });
    const ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Supervisión', ['ADMIN']));
    const reclasificaciones = async () => Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM reclasificaciones_lead WHERE lead_id = $1`, [l.id])).rows[0]!.n);
    const tarjeta = await scoring.reclasificar(ctx, l.id, { nivel: 'tibio', justificacion: 'Lo pidió la supervisora [EJEMPLO]' });
    assert.equal(tarjeta.temperaturaFijada?.vista, 'panel_crm');
    assert.equal(tarjeta.temperaturaFijada?.por, 'Supervisión');
    const s = await puntaje(l.id);
    assert.deepEqual([s?.nivel, s?.nivel_fijado, s?.fijado_por_chatwoot_id], ['tibio', 'tibio', null]);
    assert.equal(await reclasificaciones(), 1);
    assert.equal((await auditorias('lead_reclasificado', l.id)).length, 1);
    // El recálculo no la pisa (antes, sin fijar en Chatwoot, la devolvía a la del motor).
    await scoring.recalcular(ctx);
    assert.deepEqual([(await puntaje(l.id))?.nivel, (await puntaje(l.id))?.nivel_fijado], ['tibio', 'tibio']);
    // «Volver a automática» desde el CRM la suelta.
    const suelta = await scoring.volverAAutomatica(ctx, l.id);
    assert.equal(suelta.temperaturaFijada, null);
    assert.equal((await puntaje(l.id))?.nivel_fijado, null);
  });

  it('059: la tarjeta del kanban del CRM dice que está a mano (quién, dónde y cuándo); suelta, `null`', async () => {
    const l = await leadCon();
    await patch('temperatura', { conversacion: l.conv, nivel: 'tibio' });
    const ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Supervisión kanban', ['ADMIN']));
    const tarjeta = async () => {
      const k = await scoring.kanban(ctx);
      return [...k.caliente, ...k.tibio, ...k.frio].find((t) => t.leadId === l.id);
    };
    const fijada = await tarjeta();
    assert.equal(fijada?.nivel, 'tibio');
    assert.equal(fijada?.temperaturaFijada?.por, 'Asesora [EJEMPLO]');
    assert.equal(fijada?.temperaturaFijada?.vista, 'ficha_chatwoot');
    assert.ok(Date.parse(fijada!.temperaturaFijada!.en) > Date.now() - 60_000);
    await patch('temperatura', { conversacion: l.conv, nivel: 'automatica' });
    assert.equal((await tarjeta())?.temperaturaFijada, null);
  });

  it('fijar o soltar con cambio pide la etiqueta de Chatwoot al instante (sin esperar); sin cambio, no', async () => {
    const l = await leadCon();
    const pedidas = () => etiquetasPedidas.filter((id) => id === l.id).length;
    await patch('temperatura', { conversacion: l.conv, nivel: 'tibio' });
    assert.equal(pedidas(), 1);
    await patch('temperatura', { conversacion: l.conv, nivel: 'tibio' });
    assert.equal(pedidas(), 1, 'el mismo nivel no cambia nada');
    await patch('temperatura', { conversacion: l.conv, nivel: 'automatica' });
    assert.equal(pedidas(), 2);
    await patch('temperatura', { conversacion: l.conv, nivel: 'automatica' });
    assert.equal(pedidas(), 2, 'ya automática');
  });

  it('«Volver a automático» es atómico: si otra asesora la fija otra vez entre la lectura y el UPDATE, 409 y la suya se queda', async () => {
    const l = await leadCon();
    await patch('temperatura', { conversacion: l.conv, nivel: 'frio' });
    const base = db();
    let metida = false;
    const conCarrera = {
      ...base,
      query: async (texto: string, params?: unknown[]) => {
        if (!metida && /UPDATE lead_scores SET nivel = \$3, nivel_fijado = NULL/.test(texto)) {
          metida = true;
          // Otra asesora (la 5) la fija en tibio justo antes del UPDATE.
          await pg.query(
            `UPDATE lead_scores SET nivel = 'tibio', nivel_fijado = 'tibio', fijado_por_chatwoot_id = 5, fijado_por_nombre = 'Admin [EJEMPLO]', fijado_en = now() WHERE lead_id = $1`,
            [l.id],
          );
        }
        return base.query(texto, params);
      },
    };
    const otro = new CasosScoring(conCarrera as never, cifradorTransparente as never, new Auditor(db() as never), { todas: () => [], alCambiar: () => {} } as never, routingFalso as never);
    await assert.rejects(otro.soltarNivel(cuentaId, l.id, { chatwootUsuarioId: 9, conversacionId: l.conv }), ErrorConflicto);
    assert.equal(metida, true);
    const s = await puntaje(l.id);
    assert.deepEqual([s?.nivel, s?.nivel_fijado, s?.fijado_por_chatwoot_id], ['tibio', 'tibio', 5]);
    assert.equal((await auditorias('lead_temperatura_automatica', l.id)).length, 0);
  });
});

describe('decisión 1 · el lead nuevo entra en la primera etapa', () => {
  const entorno = { ...process.env };
  const conEntorno = async <T>(vars: Record<string, string | undefined>, f: () => Promise<T>): Promise<T> => {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      return await f();
    } finally {
      for (const k of Object.keys(vars)) {
        if (entorno[k] === undefined) delete process.env[k];
        else process.env[k] = entorno[k];
      }
    }
  };
  const leadSuelto = async () => {
    const id = randomUUID();
    await pg.query(`INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1,$2,'Lead [EJEMPLO]','+57',$3,'whatsapp','nuevo')`, [id, cuentaId, `h-${id}`]);
    return id;
  };
  const entrada = (bandejas: Record<number, number>, lector: { configurado: () => boolean; bandejaDe: (n: number) => Promise<number | null> } | null = null) =>
    new EntradaPipelineEstandar(db() as never, casosPipeline, { conversacion: (id: number) => (bandejas[id] ? ({ bandejaId: bandejas[id] } as never) : undefined) }, lector);

  it('el pipeline estandarizado: el único activo de leads con reglas; su primera etapa, la de «general»', async () => {
    const e = await pipelineEstandar(db() as never, cuentaId);
    assert.deepEqual([e?.pipelineId, e?.primeraEtapaId], [pipelineId, etapas['General']]);
  });

  it('con CRM_PIPELINE_AUTO=encendido y la conversación en una bandeja del CRM: entra en General por el camino del motor (automatico, general.alta_lead, sin fijar)', async () => {
    const id = await leadSuelto();
    const r = await conEntorno({ CRM_PIPELINE_AUTO: 'encendido', CHATWOOT_BANDEJAS_CRM: '4' }, () => entrada({ 1200: 4 }).colocarNuevoLead(cuentaId, id, '1200'));
    assert.equal(r, 'colocado');
    const pos = await posicion(id);
    assert.deepEqual([pos?.etapa_id, pos?.fijada_a_mano], [etapas['General'], false]);
    const mov = (await pg.query<{ origen: string; regla_auto: string }>(`SELECT origen, regla_auto FROM pipeline_movimientos WHERE lead_id = $1`, [id])).rows;
    assert.deepEqual(mov, [{ origen: 'automatico', regla_auto: 'general.alta_lead' }]);
    // Otra vez: ya estaba.
    assert.equal(await conEntorno({ CRM_PIPELINE_AUTO: 'encendido', CHATWOOT_BANDEJAS_CRM: '4' }, () => entrada({ 1200: 4 }).colocarNuevoLead(cuentaId, id, '1200')), 'ya_estaba');
  });

  it('no entra: otra bandeja (las pruebas de la 5), bandeja desconocida, interruptor apagado o en ensayo', async () => {
    const id = await leadSuelto();
    const encendido = { CRM_PIPELINE_AUTO: 'encendido', CHATWOOT_BANDEJAS_CRM: '4' };
    assert.equal(await conEntorno(encendido, () => entrada({ 1201: 5 }).colocarNuevoLead(cuentaId, id, '1201')), 'otra_bandeja');
    assert.equal(await conEntorno(encendido, () => entrada({}).colocarNuevoLead(cuentaId, id, '1202')), 'bandeja_desconocida');
    const falla = { configurado: () => true, bandejaDe: async () => { throw new Error('Chatwoot no contesta'); } };
    assert.equal(await conEntorno(encendido, () => entrada({}, falla).colocarNuevoLead(cuentaId, id, '1202')), 'bandeja_desconocida');
    for (const modo of [undefined, 'apagado', 'ensayo']) {
      assert.equal(await conEntorno({ CRM_PIPELINE_AUTO: modo, CHATWOOT_BANDEJAS_CRM: '4' }, () => entrada({ 1200: 4 }).colocarNuevoLead(cuentaId, id, '1200')), 'apagado');
    }
    assert.equal(await posicion(id), null);
  });

  it('si la foto del sincronizador aún no tiene la conversación, pregunta a Chatwoot su bandeja (una lectura)', async () => {
    const id = await leadSuelto();
    const pedidas: number[] = [];
    const lector = { configurado: () => true, bandejaDe: async (n: number) => (pedidas.push(n), 4) };
    assert.equal(await conEntorno({ CRM_PIPELINE_AUTO: 'encendido', CHATWOOT_BANDEJAS_CRM: '4' }, () => entrada({}, lector).colocarNuevoLead(cuentaId, id, 1300)), 'colocado');
    assert.deepEqual(pedidas, [1300]);
  });

  it('el alta del agente (CasosAgenteInterno.contexto) coloca al lead que crea SIN esperar a colocarlo; a uno que ya existía no lo toca', async () => {
    // La colocación se retiene hasta que la prueba la suelte: el contexto vuelve antes (no se come el tope de 8 s del agente).
    const real = entrada({ 1400: 4, 1401: 4 });
    let soltar: () => void = () => {};
    const retenida = new Promise<void>((r) => (soltar = r));
    const colocadas: Promise<unknown>[] = [];
    const lenta = { colocarNuevoLead: (...a: Parameters<EntradaPipelineEstandar['colocarNuevoLead']>) => {
      const p = retenida.then(() => real.colocarNuevoLead(...a));
      colocadas.push(p);
      return p;
    } };
    const agente = new CasosAgenteInterno(db() as never, cifradorTransparente as never, sellador as never, new Auditor(db() as never), lenta as never);
    const r = await conEntorno({ CRM_PIPELINE_AUTO: 'encendido', CHATWOOT_BANDEJAS_CRM: '4' }, async () => {
      const respuesta = await agente.contexto({ telefono: '+573009990140', chatwootContactoId: '8140', nombre: 'Nueva [EJEMPLO]', chatwootConversacionId: '1400' });
      assert.equal(colocadas.length, 1, 'pidió colocarla');
      assert.equal(await posicion(respuesta.persona.id), null, 'el contexto volvió sin esperar a colocarla');
      soltar();
      await Promise.all(colocadas);
      return respuesta;
    });
    assert.equal(r.persona.nueva, true);
    assert.equal((await posicion(r.persona.id))?.etapa_id, etapas['General']);
    // La misma persona otra vez (ya existe): nada nuevo.
    await pg.query(`DELETE FROM pipeline_posiciones WHERE lead_id = $1`, [r.persona.id]);
    const otra = await conEntorno({ CRM_PIPELINE_AUTO: 'encendido', CHATWOOT_BANDEJAS_CRM: '4' }, () =>
      agente.contexto({ telefono: '+573009990140', chatwootContactoId: '8140', nombre: 'Nueva [EJEMPLO]', chatwootConversacionId: '1401' }),
    );
    assert.equal(otra.persona.nueva, false);
    assert.equal(colocadas.length, 1, 'a una persona que ya existía no la coloca');
    assert.equal(await posicion(r.persona.id), null);
  });

  it('el alta del agente no falla aunque la colocación falle (sin esperar ni rechazos sueltos)', async () => {
    const falla = { colocarNuevoLead: async () => { throw new Error('caída [EJEMPLO]'); } };
    const agente = new CasosAgenteInterno(db() as never, cifradorTransparente as never, sellador as never, new Auditor(db() as never), falla as never);
    const r = await agente.contexto({ telefono: '+573009990141', chatwootContactoId: '8141', nombre: 'Otra [EJEMPLO]', chatwootConversacionId: '1402' });
    assert.equal(r.persona.nueva, true);
    await new Promise((res) => setImmediate(res));
  });

  it('sin pipeline estandarizado (dos pipelines con reglas): no adivina', async () => {
    const id = await leadSuelto();
    const segundo = randomUUID();
    const etapa = randomUUID();
    await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1,$2,'Contact center 2 [EJEMPLO]','contact_center','lead')`, [segundo, cuentaId]);
    await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden) VALUES ($1,$2,'General',0)`, [etapa, segundo]);
    await pg.query(`INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1,$2,'general')`, [etapa, segundo]);
    try {
      assert.equal(await conEntorno({ CRM_PIPELINE_AUTO: 'encendido', CHATWOOT_BANDEJAS_CRM: '4' }, () => entrada({ 1500: 4 }).colocarNuevoLead(cuentaId, id, 1500)), 'sin_pipeline');
      assert.equal(await posicion(id), null);
    } finally {
      await pg.query(`DELETE FROM pipelines WHERE id = $1`, [segundo]);
    }
  });
});
