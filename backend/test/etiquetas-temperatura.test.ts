import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { AdministracionChatwoot } from '../src/integraciones/chatwoot';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import {
  EtiquetasTemperatura,
  INTERRUPTOR_ETIQUETAS_TEMPERATURA,
  ESTABLE_MS,
  MAX_ESCRITURAS_POR_VUELTA,
  REENVIO_MS,
  VARIABLE_FRENO_MAXIMO,
  VARIABLE_FRENO_PORCENTAJE,
  deltaDe,
  excedeFreno,
  limitesFreno,
  yaTiene,
} from '../src/modulos/crm/etiquetas-temperatura';
import { Configuracion } from '../src/nucleo/configuracion';
import { baseConTransaccion, contextoDe } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (opción por defecto 2 de; corrección A14 del
 * ): la temperatura del lead como etiqueta de su conversación de
 * Chatwoot.
 *
 * Lo que se fija: el cambio va como DELTA en el servidor (`POST
 * /bulk_actions` con add y, si hay algo que quitar, remove), así que una
 * etiqueta que otro escritor ponga entre la foto y la escritura sobrevive;
 * las demás etiquetas quedan intactas; antes se lee (si ya está, no se pide
 * nada) y después se relee hasta verlo hecho (el candado por conversación no
 * se suelta antes: `etiquetas-concurrentes.test.ts`); no se reenvía en bucle; un lead sin conversación, convertido o de demo no
 * provoca ninguna llamada; con el interruptor apagado no se toca nada.
 *
 * Datos inventados.
 */

const MINIMAS: Record<string, string> = {
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/d',
  JWT_SECRETO: 'secreto-de-prueba-largo',
  CIFRADO_CLAVE: 'a'.repeat(64),
  HMAC_CLAVE: 'b'.repeat(64),
  CHATWOOT_URL: 'http://chatwoot.prueba',
  CHATWOOT_TOKEN: 'token-administracion-de-prueba',
  CHATWOOT_CUENTA_ID: '1',
};

describe('etiquetas de temperatura · la regla', () => {
  it('el delta quita las otras dos temperaturas y pone la del nivel; no nombra ninguna otra etiqueta', () => {
    assert.deepEqual(deltaDe('caliente'), { quitar: ['frio', 'tibio'], poner: ['caliente'] });
    assert.deepEqual(deltaDe('frio'), { quitar: ['tibio', 'caliente'], poner: ['frio'] });
    assert.deepEqual(deltaDe('tibio'), { quitar: ['frio', 'caliente'], poner: ['tibio'] });
  });

  it('ya está solo si tiene la suya y ninguna otra temperatura', () => {
    assert.equal(yaTiene(['precio', 'caliente'], 'caliente'), true);
    assert.equal(yaTiene(['caliente', 'frio'], 'caliente'), false);
    assert.equal(yaTiene(['precio'], 'caliente'), false);
  });
});

/**
 * Doble HTTP de Chatwoot v4.17.1 para las etiquetas. `POST /bulk_actions`
 * responde 200 y ENCOLA (bulk_actions_controller.rb:2-6,22-28); enseguida
 * (`procesar()`) corre lo encolado como `BulkActionsJob`: primero `label_list - remove`
 * (bulk_actions_job.rb:54-59) y luego `labels + add` (bulk_actions_job.rb:46-48,
 * labelable.rb:12-18), sobre lo que haya EN ESE MOMENTO en el servidor.
 * `POST /conversations/:id/labels` reemplazaría el conjunto: si el CRM lo
 * usara, la prueba de la carrera lo vería. `llamadas` son solo las escrituras;
 * las lecturas de la lista van en `lecturas`.
 */
function chatwootDoble(inicial: Record<number, string[]>) {
  const etiquetas = new Map<number, string[]>(Object.entries(inicial).map(([k, v]) => [Number(k), [...v]]));
  const llamadas: { metodo: string; ruta: string; cuerpo: unknown }[] = [];
  let lecturas = 0;
  const cola: { ids: number[]; add: string[]; remove: string[] }[] = [];
  /** Otro escritor que actúa justo después de una lectura de etiquetas del CRM (la carrera de la sonda de A14). */
  const control = { alLeer: null as (() => void) | null };
  const falso = (async (url: string, init?: RequestInit) => {
    const ruta = new URL(url).pathname.replace('/api/v1/accounts/1', '');
    const metodo = init?.method ?? 'GET';
    const cuerpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (metodo === 'GET') lecturas += 1;
    else llamadas.push({ metodo, ruta, cuerpo });
    if (metodo === 'POST' && ruta === '/bulk_actions') {
      const c = cuerpo as { type: string; ids: number[]; labels?: { add?: string[]; remove?: string[] } };
      if (c.type !== 'Conversation') return Response.json({ success: false }, { status: 422 });
      cola.push({ ids: c.ids, add: c.labels?.add ?? [], remove: c.labels?.remove ?? [] });
      queueMicrotask(() => procesar());
      return new Response(null, { status: 200 });
    }
    const m = /^\/conversations\/(\d+)\/labels$/.exec(ruta);
    if (!m) return new Response('{}', { status: 404 });
    const id = Number(m[1]);
    if (metodo === 'POST') etiquetas.set(id, [...(cuerpo as { labels: string[] }).labels]);
    const respuesta = Response.json({ payload: [...(etiquetas.get(id) ?? [])] });
    if (metodo === 'GET' && control.alLeer) {
      const actuar = control.alLeer;
      control.alLeer = null;
      actuar();
    }
    return respuesta;
  }) as typeof fetch;
  /** El trabajo de Chatwoot, cuando le toca. */
  const procesar = () => {
    for (const trabajo of cola.splice(0)) {
      for (const id of trabajo.ids) {
        const sinQuitar = (etiquetas.get(id) ?? []).filter(e => !trabajo.remove.includes(e));
        etiquetas.set(id, [...new Set([...sinQuitar, ...trabajo.add])]);
      }
    }
  };
  /** Otro escritor (la macro «Apagar IA», el agente) que suma en el servidor. */
  const otroEscritorSuma = (id: number, etiqueta: string) => etiquetas.set(id, [...(etiquetas.get(id) ?? []), etiqueta]);
  return { etiquetas, llamadas, lecturas: () => lecturas, cola, control, falso, procesar, otroEscritorSuma };
}

function conversacion(id: number, datos: Partial<ConversacionDerivada>): ConversacionDerivada {
  return {
    id,
    bandejaId: 4,
    estado: 'open',
    creadaEn: 0,
    ultimaActividad: 1_000,
    marca: '',
    etiquetas: [],
    contactoId: id,
    identidadHash: null,
    ficha: null,
    ultimoMensajeId: 0,
    mensajesCompletos: true,
    mensajesCliente: 0,
    primerEntrante: null,
    primeraAgente: null,
    primeraAsesora: null,
    mensajesAgente: 0,
    asesoras: {},
    intenciones: [],
    tratamientos: {},
    notas: [],
    ...datos,
  };
}

let pg: PGlite;
let previo: NodeJS.ProcessEnv;
let fetchPrevio: typeof fetch;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});
after(async () => {
  await pg.close();
});
beforeEach(async () => {
  previo = { ...process.env };
  fetchPrevio = globalThis.fetch;
  Object.assign(process.env, MINIMAS);
  process.env[INTERRUPTOR_ETIQUETAS_TEMPERATURA] = 'encendido';
  // La regla de siempre, sin el freno de (adenda): el freno tiene sus propias pruebas al final.
  process.env[VARIABLE_FRENO_MAXIMO] = '0';
  process.env[VARIABLE_FRENO_PORCENTAJE] = '0';
  // Una sola cuenta activa por prueba: la del negocio (la misma regla que el agente).
  await pg.query(`UPDATE cuentas SET estado = 'archivada'`);
});
afterEach(() => {
  process.env = previo;
  globalThis.fetch = fetchPrevio;
});

async function escenario(conversaciones: ConversacionDerivada[], inicial: Record<number, string[]>, estable = false, auditor?: { registrar: (r: unknown) => Promise<void> }) {
  const cuentaId = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio de prueba')`, [cuentaId]);
  const lead = async (nivel: string, hash = randomUUID().replace(/-/g, ''), estado = 'nuevo') => {
    const id = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1,$2,'Lead','+573000000000',$3,'whatsapp',$4)`,
      [id, cuentaId, hash, estado],
    );
    await pg.query(`INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel) VALUES ($1,$2,50,$3)`, [id, cuentaId, nivel]);
    return { id, hash };
  };
  const doble = chatwootDoble(inicial);
  globalThis.fetch = doble.falso;
  const sincronizador = { estado: () => ({ disponible: true }), todas: () => conversaciones };
  const configuracion = new Configuracion();
  const etiquetas = new EtiquetasTemperatura(baseConTransaccion(pg) as never, configuracion, sincronizador as never, new AdministracionChatwoot(configuracion), auditor as never);
  // La regla de siempre (escribe en la primera vuelta); la espera de tiene sus propias pruebas.
  if (!estable) etiquetas.estableMs = 0;
  return { cuentaId, lead, doble, etiquetas, conversaciones };
}

describe('etiquetas de temperatura · la reconciliación contra Chatwoot', () => {
  it('frío → caliente: un delta (quita frio y tibio, pone caliente) y las demás etiquetas quedan intactas', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 41: ['frio', 'agendar-asesoria', 'recordatorio-cita'] });
    const { hash } = await e.lead('caliente');
    lista.push(conversacion(41, { identidadHash: hash, etiquetas: ['agendar-asesoria', 'frio', 'recordatorio-cita'] }));
    const r = await e.etiquetas.reconciliar();
    assert.equal(r.escrituras, 1);
    assert.deepEqual(e.doble.llamadas, [
      { metodo: 'POST', ruta: '/bulk_actions', cuerpo: { type: 'Conversation', ids: [41], labels: { add: ['caliente'], remove: ['frio'] } } },
    ], 'un solo POST del delta (quita solo la temperatura que está), nunca el reemplazo del conjunto');
    assert.equal(e.doble.lecturas(), 2, 'lee antes y relee hasta verlo hecho');
    e.doble.procesar();
    assert.deepEqual(e.doble.etiquetas.get(41), ['agendar-asesoria', 'recordatorio-cita', 'caliente']);
  });

  it('carrera: una etiqueta que otro escritor pone entre la foto y la escritura sobrevive', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 42: ['frio', 'agendar-asesoria'] });
    const { hash } = await e.lead('caliente');
    // La foto del sincronizador es anterior a la macro «Apagar IA». La macro
    // actúa en cuanto el CRM lea (si leyera, como hacía el reemplazo) o, si no
    // lee, antes de que Chatwoot procese el trabajo: en los dos casos, entre
    // lo que el CRM sabe y lo que se escribe.
    lista.push(conversacion(42, { identidadHash: hash, etiquetas: ['agendar-asesoria', 'frio'] }));
    e.doble.control.alLeer = () => e.doble.otroEscritorSuma(42, 'ia-apagada');
    await e.etiquetas.reconciliar();
    if (e.doble.control.alLeer) e.doble.control.alLeer();
    e.doble.procesar();
    assert.deepEqual([...(e.doble.etiquetas.get(42) ?? [])].sort(), ['agendar-asesoria', 'caliente', 'ia-apagada'], 'ia-apagada sobrevive');
  });

  it('cruza también por la ficha del CRM y elige la conversación más reciente del lead', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 50: [], 51: [] });
    const { id, hash } = await e.lead('tibio');
    lista.push(conversacion(50, { identidadHash: hash, ultimaActividad: 1_000 }));
    lista.push(conversacion(51, { ficha: { tipo: 'lead', id }, ultimaActividad: 9_000 }));
    await e.etiquetas.reconciliar();
    e.doble.procesar();
    assert.deepEqual(e.doble.etiquetas.get(51), ['tibio']);
    assert.deepEqual(e.doble.etiquetas.get(50), [], 'la anterior no se reescribe');
  });

  it('sin conversación → ninguna llamada a Chatwoot', async () => {
    const e = await escenario([], {});
    await e.lead('caliente');
    const r = await e.etiquetas.reconciliar();
    assert.equal(r.sinConversacion, 1);
    assert.equal(e.doble.llamadas.length, 0);
  });

  it('idempotente y sin bucle: lo que ya está no se toca; un delta sin ver aplicado no se reenvía hasta REENVIO_MS', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 60: ['precio', 'tibio'], 61: ['frio'] });
    const a = await e.lead('tibio');
    const b = await e.lead('caliente');
    lista.push(conversacion(60, { identidadHash: a.hash, etiquetas: ['precio', 'tibio'] }));
    const c61 = conversacion(61, { identidadHash: b.hash, etiquetas: ['frio'] });
    lista.push(c61);
    const t0 = 1_000_000;
    const primera = await e.etiquetas.reconciliar(t0);
    assert.deepEqual([primera.escrituras, primera.sinCambio], [1, 1]);
    assert.equal(e.doble.llamadas.filter(l => JSON.stringify(l.cuerpo).includes('"ids":[60]')).length, 0, 'la que ya estaba bien ni se toca');

    // La foto todavía no ve el delta (Chatwoot no lo ha aplicado o el sincronizador no ha pasado): no se reenvía.
    const segunda = await e.etiquetas.reconciliar(t0 + 60_000);
    assert.deepEqual([segunda.escrituras, segunda.pendientes], [0, 1]);
    assert.equal(e.doble.llamadas.length, 1);

    // Pasado REENVIO_MS sin verlo en la foto, una vez más (una por vuelta, nunca en bucle): Chatwoot ya lo tiene, así
    // que la lectura previa lo ve y no se pide nada.
    const tercera = await e.etiquetas.reconciliar(t0 + REENVIO_MS + 1);
    assert.equal(tercera.escrituras, 1);
    assert.equal(e.doble.llamadas.length, 1);

    // Chatwoot lo aplica y el sincronizador lo trae: ya no se llama nada.
    e.doble.procesar();
    c61.etiquetas = [...(e.doble.etiquetas.get(61) ?? [])].sort();
    const cuarta = await e.etiquetas.reconciliar(t0 + REENVIO_MS + 60_000);
    assert.deepEqual([cuarta.escrituras, cuarta.sinCambio, cuarta.pendientes], [0, 2, 0]);
    assert.equal(e.doble.llamadas.length, 1);
  });

  it('un lead demo no se etiqueta', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 71: [] });
    const { id, hash } = await e.lead('caliente');
    await pg.query(`UPDATE leads SET es_demo = true WHERE id = $1`, [id]);
    lista.push(conversacion(71, { identidadHash: hash }));
    await e.etiquetas.reconciliar();
    assert.equal(e.doble.llamadas.length, 0);
  });

  it('un lead convertido no se etiqueta', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 70: [] });
    const { hash } = await e.lead('caliente', undefined, 'convertido');
    lista.push(conversacion(70, { identidadHash: hash }));
    await e.etiquetas.reconciliar();
    assert.equal(e.doble.llamadas.length, 0);
  });

  it('un lead perdido no se etiqueta (no es activo: `sqlLeadActivo`)', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 69: [] });
    const { hash } = await e.lead('caliente', undefined, 'perdido');
    lista.push(conversacion(69, { identidadHash: hash }));
    await e.etiquetas.reconciliar();
    assert.equal(e.doble.llamadas.length, 0);
  });

  it('interruptor apagado, vacío o «devolver» → no toca Chatwoot; un fallo de Chatwoot no lanza', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 80: ['frio'] });
    const { hash } = await e.lead('caliente');
    lista.push(conversacion(80, { identidadHash: hash, etiquetas: ['frio'] }));
    for (const valor of ['apagado', '', 'devolver']) {
      process.env[INTERRUPTOR_ETIQUETAS_TEMPERATURA] = valor;
      assert.equal((await e.etiquetas.reconciliar()).estado, 'apagado');
    }
    assert.equal(e.doble.llamadas.length, 0);
    process.env[INTERRUPTOR_ETIQUETAS_TEMPERATURA] = 'encendido';
    globalThis.fetch = (async () => new Response('{}', { status: 401 })) as typeof fetch;
    const r = await e.etiquetas.reconciliar();
    assert.equal(r.fallidas, 1);
    assert.equal(r.escrituras, 0);
  });
});

/**
 * tras mover la temperatura desde la Ficha CRM de
 * Chatwoot, la vuelta de UN lead, sin esperar los 60 s. Misma regla que la
 * periódica; no la pisa ni le borra lo que recuerda; nunca en el worker.
 */
describe('etiquetas de temperatura · al instante, un lead', () => {
  it('interruptor encendido → una llamada, solo para ese lead; los demás desajustados esperan a la vuelta periódica', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 90: ['frio'], 91: ['frio'] });
    const a = await e.lead('caliente');
    const b = await e.lead('tibio');
    lista.push(conversacion(90, { identidadHash: a.hash, etiquetas: ['frio'] }));
    lista.push(conversacion(91, { identidadHash: b.hash, etiquetas: ['frio'] }));

    const r = await e.etiquetas.reconciliarLead(a.id);

    assert.deepEqual([r.estado, r.escrituras], ['hecha', 1]);
    assert.deepEqual(e.doble.llamadas, [
      { metodo: 'POST', ruta: '/bulk_actions', cuerpo: { type: 'Conversation', ids: [90], labels: { add: ['caliente'], remove: ['frio'] } } },
    ]);
  });

  it('interruptor apagado (o vacío) → ninguna llamada', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 92: ['frio'] });
    const a = await e.lead('caliente');
    lista.push(conversacion(92, { identidadHash: a.hash, etiquetas: ['frio'] }));
    for (const valor of ['apagado', '']) {
      process.env[INTERRUPTOR_ETIQUETAS_TEMPERATURA] = valor;
      assert.equal((await e.etiquetas.reconciliarLead(a.id)).estado, 'apagado');
    }
    assert.equal(e.doble.llamadas.length, 0);
  });

  it('en el worker no hace nada, aunque el interruptor esté encendido', async () => {
    const lista: ConversacionDerivada[] = [];
    process.env.MODO_PROCESO = 'worker';
    const e = await escenario(lista, { 93: ['frio'] });
    const a = await e.lead('caliente');
    lista.push(conversacion(93, { identidadHash: a.hash, etiquetas: ['frio'] }));
    assert.equal((await e.etiquetas.reconciliarLead(a.id)).escrituras, 0);
    assert.equal(e.doble.llamadas.length, 0);
  });

  it('no rompe la vuelta periódica: no le olvida los deltas pendientes de otros leads ni se reenvía lo que ya pidió', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 94: ['frio'], 95: ['frio'] });
    const a = await e.lead('caliente');
    const b = await e.lead('tibio');
    lista.push(conversacion(94, { identidadHash: a.hash, etiquetas: ['frio'] }));
    lista.push(conversacion(95, { identidadHash: b.hash, etiquetas: ['frio'] }));
    const t0 = 5_000_000;

    // La periódica pide el delta de los dos (Chatwoot aún no lo aplica).
    assert.equal((await e.etiquetas.reconciliar(t0)).escrituras, 2);
    // El lead A se mueve a mano a tibio: la vuelta de A pide SU delta nuevo.
    await pg.query(`UPDATE lead_scores SET nivel = 'tibio' WHERE lead_id = $1`, [a.id]);
    const deA = await e.etiquetas.reconciliarLead(a.id, t0 + 10_000);
    assert.equal(deA.escrituras, 1);
    assert.equal(e.doble.llamadas.length, 3);

    // La periódica siguiente: los dos deltas van de camino y ninguno se reenvía (B no se olvidó).
    const siguiente = await e.etiquetas.reconciliar(t0 + 60_000);
    assert.deepEqual([siguiente.escrituras, siguiente.pendientes], [0, 2]);
    assert.equal(e.doble.llamadas.length, 3);
  });

  it('no pisa una vuelta en curso: devuelve «en_curso» y no llama', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 96: ['frio'] });
    const a = await e.lead('caliente');
    lista.push(conversacion(96, { identidadHash: a.hash, etiquetas: ['frio'] }));
    const periodica = e.etiquetas.reconciliar();
    const inmediata = await e.etiquetas.reconciliarLead(a.id);
    await periodica;
    assert.equal(inmediata.estado, 'en_curso');
    assert.equal(e.doble.llamadas.length, 1, 'solo la periódica');
  });
});

describe('etiquetas de temperatura · sin vaivén', () => {
  it('un nivel que cambia y vuelve antes de ESTABLE_MS nunca llega a Chatwoot; el que se queda, una sola vez', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 70: ['tibio'] }, true);
    const { id, hash } = await e.lead('tibio');
    lista.push(conversacion(70, { identidadHash: hash, etiquetas: ['tibio'] }));
    const t0 = 5_000_000;
    assert.equal((await e.etiquetas.reconciliar(t0)).sinCambio, 1);
    // Un recálculo con datos a medias (tras un reinicio) la baja a frío...
    await pg.query(`UPDATE lead_scores SET nivel = 'frio' WHERE lead_id = $1`, [id]);
    const bajada = await e.etiquetas.reconciliar(t0 + 60_000);
    assert.deepEqual([bajada.escrituras, bajada.esperando], [0, 1]);
    // ...y 5 min después vuelve a tibio: nada se escribió.
    await pg.query(`UPDATE lead_scores SET nivel = 'tibio' WHERE lead_id = $1`, [id]);
    assert.equal((await e.etiquetas.reconciliar(t0 + 6 * 60_000)).sinCambio, 1);
    assert.equal(e.doble.llamadas.length, 0, 'el vaivén no deja ni un mensaje de actividad');
    // Un cambio que se queda: se escribe cuando lleva ESTABLE_MS.
    await pg.query(`UPDATE lead_scores SET nivel = 'caliente' WHERE lead_id = $1`, [id]);
    const t1 = t0 + 10 * 60_000;
    assert.equal((await e.etiquetas.reconciliar(t1)).esperando, 1);
    assert.equal((await e.etiquetas.reconciliar(t1 + ESTABLE_MS - 1)).escrituras, 0);
    assert.equal((await e.etiquetas.reconciliar(t1 + ESTABLE_MS)).escrituras, 1);
    assert.deepEqual(e.doble.llamadas.map(l => l.cuerpo), [{ type: 'Conversation', ids: [70], labels: { add: ['caliente'], remove: ['tibio'] } }]);
  });

  it('tras un reinicio (memoria vacía) no escribe nada hasta ESTABLE_MS, ni con los mensajes leídos a medias', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 71: [], 72: [] }, true);
    const a = await e.lead('caliente');
    const b = await e.lead('frio');
    lista.push(conversacion(71, { identidadHash: a.hash }));
    lista.push(conversacion(72, { identidadHash: b.hash, mensajesCompletos: false }));
    const t0 = 9_000_000;
    assert.deepEqual([(await e.etiquetas.reconciliar(t0)).esperando, e.doble.llamadas.length], [2, 0]);
    const despues = await e.etiquetas.reconciliar(t0 + ESTABLE_MS);
    assert.deepEqual([despues.escrituras, despues.esperando], [1, 1], 'la 72 espera a tener sus mensajes completos');
    assert.deepEqual(e.doble.llamadas.map(l => (l.cuerpo as { ids: number[] }).ids), [[71]]);
  });

  it('la ficha (una persona la fijó) no espera', async () => {
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, { 73: ['frio'] }, true);
    const { id, hash } = await e.lead('caliente');
    lista.push(conversacion(73, { identidadHash: hash, etiquetas: ['frio'] }));
    assert.equal((await e.etiquetas.reconciliarLead(id, 1_000)).escrituras, 1);
  });

  it('dos leads en la misma conversación: gana siempre el de la ficha del CRM, en cualquier orden de la base', async () => {
    for (const orden of ['ficha-primero', 'telefono-primero']) {
      await pg.query(`UPDATE cuentas SET estado = 'archivada'`); // una sola cuenta activa por vuelta
      const lista: ConversacionDerivada[] = [];
      const e = await escenario(lista, { 74: [] });
      const porTelefono = orden === 'ficha-primero' ? null : await e.lead('tibio');
      const porFicha = await e.lead('caliente');
      const segundo = porTelefono ?? (await e.lead('tibio'));
      lista.push(conversacion(74, { identidadHash: segundo.hash, ficha: { tipo: 'lead', id: porFicha.id } }));
      await e.etiquetas.reconciliar();
      assert.deepEqual(e.doble.llamadas.map(l => (l.cuerpo as { labels: { add: string[] } }).labels.add), [['caliente']], orden);
    }
  });

  it('tope por vuelta: MAX_ESCRITURAS_POR_VUELTA y el resto en la siguiente', async () => {
    const lista: ConversacionDerivada[] = [];
    const total = MAX_ESCRITURAS_POR_VUELTA + 5;
    const e = await escenario(lista, {});
    for (let i = 0; i < total; i++) {
      const { hash } = await e.lead('tibio');
      lista.push(conversacion(1000 + i, { identidadHash: hash }));
    }
    const primera = await e.etiquetas.reconciliar(1_000);
    assert.deepEqual([primera.escrituras, primera.aplazadas], [MAX_ESCRITURAS_POR_VUELTA, 5]);
    const segunda = await e.etiquetas.reconciliar(2_000);
    assert.deepEqual([segunda.escrituras, segunda.pendientes], [5, MAX_ESCRITURAS_POR_VUELTA]);
  });
});

/**
 * un recálculo malo (la foto de Chatwoot a medio leer dejó fríos 4.282 de 4.283 leads) no
 * debe re-etiquetar miles de conversaciones. Si una vuelta cambiaría demasiadas, se frena hasta que alguien confirme.
 */
describe('etiquetas de temperatura · el freno', () => {
  it('los límites: más del máximo, o más del porcentaje desde 20 cambios; 0 apaga ese límite; mal escrito, el de por defecto', () => {
    const limites = { maximo: 200, porcentaje: 30 };
    assert.equal(excedeFreno(201, 10_000, limites), true, 'pasa el máximo');
    assert.equal(excedeFreno(200, 10_000, limites), false);
    assert.equal(excedeFreno(20, 40, limites), true, '50 % de las conversaciones');
    assert.equal(excedeFreno(19, 20, limites), false, 'en una cuenta pequeña, pocos cambios no son una ola');
    assert.equal(excedeFreno(20, 100, limites), false, '20 % no pasa del 30 %');
    assert.equal(excedeFreno(5_000, 5_000, { maximo: 0, porcentaje: 0 }), false, 'sin límites no frena');
    assert.deepEqual(limitesFreno({}), { maximo: 200, porcentaje: 30 });
    assert.deepEqual(limitesFreno({ [VARIABLE_FRENO_MAXIMO]: '0', [VARIABLE_FRENO_PORCENTAJE]: 'mucho' }), { maximo: 0, porcentaje: 30 });
  });

  it('frena lo del recálculo (lo puesto a mano no), avisa una vez y aplica cuando alguien confirma en Supervisión', async () => {
    process.env[VARIABLE_FRENO_MAXIMO] = '3';
    const auditoria: { accion: string; despues: unknown }[] = [];
    const lista: ConversacionDerivada[] = [];
    const e = await escenario(lista, {}, false, { registrar: async r => void auditoria.push(r as { accion: string; despues: unknown }) });
    for (let i = 0; i < 5; i++) {
      const { hash } = await e.lead('frio');
      lista.push(conversacion(2000 + i, { identidadHash: hash, etiquetas: ['caliente'] }));
    }
    const aMano = await e.lead('caliente');
    await pg.query(`UPDATE lead_scores SET nivel_fijado = 'caliente', fijado_en = now() WHERE lead_id = $1`, [aMano.id]);
    lista.push(conversacion(2099, { identidadHash: aMano.hash, etiquetas: ['frio'] }));

    const frenada = await e.etiquetas.reconciliar(1_000);
    assert.deepEqual([frenada.escrituras, frenada.frenadas], [1, 5], 'solo la puesta a mano');
    assert.deepEqual(e.doble.llamadas.map(l => (l.cuerpo as { ids: number[] }).ids), [[2099]]);
    const estado = e.etiquetas.estadoFreno();
    assert.deepEqual([estado.frenado, estado.porCambiar, estado.conversaciones, estado.limite.maximo], [true, 5, 6, 3]);
    assert.deepEqual(auditoria.map(a => a.accion), ['etiquetas_temperatura_frenadas'], 'avisa una vez');
    await e.etiquetas.reconciliar(2_000);
    assert.equal(auditoria.length, 1, 'no repite el aviso en cada vuelta');

    const confirmado = await e.etiquetas.confirmarFreno(contextoDe(e.cuentaId, randomUUID()), { porCambiar: 5 }, 3_000);
    assert.equal(confirmado.frenado, false);
    assert.equal(confirmado.autorizado?.porCambiar, 5);
    assert.equal(auditoria.at(-1)?.accion, 'etiquetas_temperatura_confirmadas');
    const aplicada = await e.etiquetas.reconciliar(4_000);
    assert.deepEqual([aplicada.escrituras, aplicada.frenadas], [5, 0]);
  });

  it('confirmar exige el número visto; sin freno no hace nada', async () => {
    const e = await escenario([], {});
    await assert.rejects(() => e.etiquetas.confirmarFreno(contextoDe(e.cuentaId, randomUUID()), {}), /Falta cuántas/);
    const estado = await e.etiquetas.confirmarFreno(contextoDe(e.cuentaId, randomUUID()), { porCambiar: 0 });
    assert.deepEqual([estado.frenado, estado.autorizado], [false, null]);
  });
});
