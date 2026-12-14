import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { AdministracionChatwoot } from '../src/integraciones/chatwoot';
import { LectorChatwoot, type ConversacionChatwootLeida } from '../src/integraciones/lector-chatwoot';
import { conMetadatos, conversacionNueva, identidadDe, type ConversacionDerivada, type FichaCrm } from '../src/modulos/crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { AltaDesdeChatwoot, INTENTOS_MAXIMOS, enlaceFicha, panelUrl } from '../src/modulos/interno/alta-desde-chatwoot';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { RepartoLineas } from '../src/modulos/crm/reparto-lineas';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { EntradaPipelineEstandar } from '../src/modulos/pipeline-asesoras/pipeline-estandar';
import { Auditor } from '../src/nucleo/auditor';
import { baseConTransaccion, cifradorTransparente, crearCuenta, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «El CRM crea la ficha». Con la IA apagada nadie abría el
 * lead de una conversación nueva de la bandeja 4: no entraba al pipeline y la ficha decía «Sin pipeline». Ahora lo abre
 * el CRM (`AltaDesdeChatwoot`, cada 60 s sobre la foto del sincronizador) por el MISMO camino que el alta del agente
 * (`CasosAgenteInterno.identificarDesdeChatwoot`): cliente primero, deduplicado por `telefono_hash`, `ficha_crm` en la
 * conversación y `colocarNuevoLead` en la primera etapa del pipeline estandarizado. Detrás de CRM_ALTA_DESDE_CHATWOOT,
 * solo bandejas de CHATWOOT_BANDEJAS_CRM y solo con un teléfono verificado con su wa_id. Chatwoot es un `fetch` de
 * mentira (ninguna prueba sale a la red); el CRM, PGlite con las migraciones. Datos inventados ([EJEMPLO], .invalid).
 */

const CW = 'http://chatwoot.prueba';
const PANEL = 'https://crm.ejemplo.invalid';
/** El hash de búsqueda, transparente: la prueba mira la regla, no el HMAC. */
const sellador = { hash: (texto: string) => `h:${texto}` };
const configuracion = { chatwoot: { url: CW, token: 'token-admin-de-prueba', cuentaId: '1', inboxId: null, equipoRecepcionId: null }, modoProceso: 'api' as const };

let pg: PGlite;
let cuentaId = '';
const etapas: Record<string, string> = {};
let casosPipeline: CasosPipelineAsesoras;
let fetchPrevio: typeof fetch;
const entornoPrevio = { ...process.env };

/** Lo que Chatwoot sabe de cada contacto (`contacts#show`); un número es el código con que responde. */
const contactos = new Map<number, Record<string, unknown> | number>();
/** Todo lo que el CRM le pidió a Chatwoot. */
const peticiones: { metodo: string; ruta: string; cuerpo: unknown }[] = [];
/** La foto del sincronizador. */
let foto: ConversacionDerivada[] = [];
const sincronizador = {
  estado: () => ({ disponible: true }),
  todas: () => foto,
  conversacion: (id: number) => foto.find((c) => c.id === id),
};

const db = () => baseConTransaccion(pg);
const ENCENDIDO = { CRM_ALTA_DESDE_CHATWOOT: 'encendido', CHATWOOT_BANDEJAS_CRM: '4', CRM_PIPELINE_AUTO: 'encendido', CRM_PANEL_URL: PANEL };

function montar(s: object = sincronizador) {
  const entrada = new EntradaPipelineEstandar(db() as never, casosPipeline, s as never, null);
  const agente = new CasosAgenteInterno(db() as never, cifradorTransparente as never, sellador as never, new Auditor(db() as never), entrada);
  const administracion = new AdministracionChatwoot(configuracion as never);
  const alta = new AltaDesdeChatwoot(
    db() as never,
    configuracion as never,
    sellador as never,
    s as never,
    new LectorChatwoot(configuracion as never),
    administracion,
    agente,
    new RepartoLineas(db() as never, s as never, administracion, new Auditor(db() as never)),
  );
  return { alta, agente };
}

/** Una conversación en la foto del sincronizador y su contacto en Chatwoot (por defecto, WhatsApp con su wa_id). */
function conversacion(
  id: number,
  o: { telefono?: string | null; bandeja?: number; ficha?: FichaCrm | null; nombre?: string; contactInboxes?: unknown[]; contacto?: number | 'sin' } = {},
): ConversacionDerivada {
  const bandeja = o.bandeja ?? 4;
  const contactoId = 8000 + id;
  const telefono = o.telefono === undefined ? `+5730099${String(id).padStart(5, '0')}` : o.telefono;
  const leida: ConversacionChatwootLeida = { id, inbox_id: bandeja, status: 'open', created_at: 1_760_000_000 + id, meta: { sender: { id: contactoId, phone_number: telefono } } };
  const identidad = identidadDe(leida);
  const derivada: ConversacionDerivada = { ...conversacionNueva(leida, identidad ? sellador.hash(identidad) : null), ficha: o.ficha ?? null, marca: `m${id}`, ultimaActividad: 1_760_000_000_000 + id };
  if (o.contacto === 'sin') contactos.delete(contactoId);
  else if (typeof o.contacto === 'number') contactos.set(contactoId, o.contacto);
  else
    contactos.set(contactoId, {
      id: contactoId,
      name: o.nombre ?? 'Nueva [EJEMPLO]',
      phone_number: telefono,
      contact_inboxes: o.contactInboxes ?? (telefono ? [{ source_id: telefono.replace(/^\+/, ''), inbox: { id: bandeja, channel_type: 'Channel::Whatsapp' } }] : []),
    });
  return derivada;
}

const leadsDe = async (telefono: string) =>
  (await pg.query<{ id: string; nombre_cifrado: string; telefono_cifrado: string; canal: string; estado: string; utm_origen: string }>(
    `SELECT id, nombre_cifrado, telefono_cifrado, canal, estado, utm_origen FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2`,
    [cuentaId, sellador.hash(telefono)],
  )).rows;
const posicion = async (leadId: string) =>
  (await pg.query<{ etapa_id: string; fijada_a_mano: boolean }>(`SELECT etapa_id, fijada_a_mano FROM pipeline_posiciones WHERE lead_id = $1`, [leadId])).rows[0] ?? null;
const movimientos = async (leadId: string) =>
  (await pg.query<{ origen: string; regla_auto: string }>(`SELECT origen, regla_auto FROM pipeline_movimientos WHERE lead_id = $1`, [leadId])).rows;
const escrituras = () => peticiones.filter((p) => p.metodo !== 'GET');
const fichaEscrita = (conv: number) => peticiones.filter((p) => p.metodo === 'POST' && p.ruta === `/conversations/${conv}/custom_attributes`).map((p) => p.cuerpo);

async function conEntorno<T>(vars: Record<string, string | undefined>, f: () => Promise<T>): Promise<T> {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await f();
  } finally {
    for (const k of Object.keys(vars)) {
      if (entornoPrevio[k] === undefined) delete process.env[k];
      else process.env[k] = entornoPrevio[k];
    }
  }
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  await pg.query(`UPDATE cuentas SET estado = 'archivada'`);
  cuentaId = await crearCuenta(pg);
  // El pipeline estandarizado: el único activo de leads con reglas automáticas (057), con General primero.
  const pipelineId = randomUUID();
  await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1,$2,'Contact center [EJEMPLO]','contact_center','lead')`, [pipelineId, cuentaId]);
  for (const [orden, nombre, regla] of [[0, 'General', 'general'], [1, 'potencial', 'potencial']] as const) {
    etapas[nombre] = randomUUID();
    await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden) VALUES ($1,$2,$3,$4)`, [etapas[nombre], pipelineId, nombre, orden]);
    await pg.query(`INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1,$2,$3)`, [etapas[nombre], pipelineId, regla]);
  }
  casosPipeline = new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), {} as never);
});

after(async () => {
  await pg.close();
});

beforeEach(() => {
  foto = [];
  contactos.clear();
  peticiones.length = 0;
  fetchPrevio = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const ruta = new URL(String(url)).pathname.replace('/api/v1/accounts/1', '');
    const metodo = init?.method ?? 'GET';
    peticiones.push({ metodo, ruta, cuerpo: init?.body ? JSON.parse(String(init.body)) : undefined });
    const m = /^\/contacts\/(\d+)$/.exec(ruta);
    if (m && metodo === 'GET') {
      const c = contactos.get(Number(m[1]));
      if (c === undefined) return new Response(JSON.stringify({ error: 'Resource could not be found' }), { status: 404 });
      if (typeof c === 'number') return new Response('{}', { status: c });
      return new Response(JSON.stringify({ payload: c }), { status: 200 });
    }
    if (/^\/conversations\/\d+\/(custom_attributes|assignments)$/.test(ruta) && metodo === 'POST') return new Response('{}', { status: 200 });
    // Quién la tiene ahora (el reparto lo lee antes de asignar): nadie.
    if (/^\/conversations\/\d+$/.test(ruta) && metodo === 'GET') return new Response(JSON.stringify({ id: Number(ruta.split('/')[2]), meta: {} }), { status: 200 });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = fetchPrevio;
});

describe(' decisión 3 · el CRM crea la ficha', () => {
  it('abre el lead por el camino del agente, lo coloca en General (automatico, general.alta_lead) y escribe ficha_crm; nada más', async () => {
    const c = conversacion(3001, { nombre: 'Nueva [EJEMPLO]' });
    foto = [c];
    const { alta } = montar();
    const r = await conEntorno(ENCENDIDO, () => alta.reconciliar());
    assert.deepEqual([r.estado, r.creados, r.colocados, r.fichas, r.identificados, r.fallidas], ['hecha', 1, 1, 1, 0, 0]);

    const tel = '+573009903001';
    const [lead, ...otros] = await leadsDe(tel);
    assert.equal(otros.length, 0);
    // Lo mismo que guarda el alta del agente: nombre y teléfono cifrados (el cifrador de la prueba es transparente), canal y origen.
    assert.deepEqual([lead!.nombre_cifrado, lead!.telefono_cifrado, lead!.canal, lead!.estado, lead!.utm_origen], ['Nueva [EJEMPLO]', tel, 'whatsapp', 'nuevo', 'whatsapp']);
    const auditoria = (await pg.query<{ despues: any }>(`SELECT despues FROM auditoria WHERE accion = 'lead_creado' AND recurso_id = $1`, [lead!.id])).rows;
    assert.equal(auditoria.length, 1);
    assert.deepEqual(auditoria[0]!.despues, { estado: 'nuevo', utmOrigen: 'whatsapp', chatwootConversacionId: '3001', origen: 'crm_chatwoot' });

    assert.deepEqual(await posicion(lead!.id), { etapa_id: etapas['General'], fijada_a_mano: false });
    assert.deepEqual(await movimientos(lead!.id), [{ origen: 'automatico', regla_auto: 'general.alta_lead' }]);

    // En Chatwoot: un contacts#show y el atributo ficha_crm con merge. Ningún mensaje, ninguna etiqueta.
    assert.deepEqual(peticiones.map((p) => `${p.metodo} ${p.ruta}`), [`GET /contacts/${8000 + 3001}`, 'POST /conversations/3001/custom_attributes']);
    assert.deepEqual(fichaEscrita(3001), [{ custom_attributes: { ficha_crm: `${PANEL}/panel/leads?ficha=${lead!.id}` }, merge: true }]);
  });

  it('idempotente: repetir la vuelta no abre ni escribe nada; tras un reinicio, tampoco abre otro lead', async () => {
    const c = conversacion(3002);
    foto = [c];
    const { alta } = montar();
    await conEntorno(ENCENDIDO, () => alta.reconciliar());
    const [lead] = await leadsDe('+573009903002');
    peticiones.length = 0;

    // La misma vuelta otra vez, con la foto todavía sin el enlace (el sincronizador no lo ha releído): nada.
    const otra = await conEntorno(ENCENDIDO, () => alta.reconciliar());
    assert.deepEqual([otra.creados, otra.fichas, otra.identificados, otra.candidatas], [0, 0, 0, 0]);
    assert.equal(peticiones.length, 0, 'ni una llamada a Chatwoot');

    // Reinicio con la foto ya al día (el enlace escrito): nada.
    foto = [{ ...c, ficha: { tipo: 'lead', id: lead!.id } }];
    const tras = await conEntorno(ENCENDIDO, () => montar().alta.reconciliar());
    assert.deepEqual([tras.creados, tras.fichas, tras.candidatas], [0, 0, 0]);
    assert.equal(peticiones.length, 0);

    // Reinicio con la foto aún sin el enlace: lo identifica (no abre otro) y vuelve a poner el MISMO enlace.
    foto = [c];
    const sinFoto = await conEntorno(ENCENDIDO, () => montar().alta.reconciliar());
    assert.deepEqual([sinFoto.creados, sinFoto.identificados, sinFoto.fichas], [0, 1, 1]);
    assert.deepEqual(fichaEscrita(3002), [{ custom_attributes: { ficha_crm: `${PANEL}/panel/leads?ficha=${lead!.id}` }, merge: true }]);
    assert.equal((await leadsDe('+573009903002')).length, 1);
    assert.equal((await movimientos(lead!.id)).length, 1, 'no lo vuelve a colocar');
  });

  it('un cliente que ya existe: no abre lead y el enlace va a su ficha de cliente', async () => {
    const tel = '+573009903003';
    const clienteId = await crearCliente(pg, cuentaId, { telefono: tel, documento: null });
    await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE id = $1`, [clienteId, sellador.hash(tel)]);
    foto = [conversacion(3003)];
    const r = await conEntorno(ENCENDIDO, () => montar().alta.reconciliar());
    assert.deepEqual([r.creados, r.identificados, r.fichas], [0, 1, 1]);
    assert.equal((await leadsDe(tel)).length, 0);
    assert.deepEqual(fichaEscrita(3003), [{ custom_attributes: { ficha_crm: `${PANEL}/panel/clientes?ficha=${clienteId}` }, merge: true }]);
  });

  it('un teléfono que ya es lead: no abre otro, no lo vuelve a colocar y el enlace va a ese lead', async () => {
    const tel = '+573009903004';
    const id = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1,$2,'Lead [EJEMPLO]',$3,$4,'whatsapp','nuevo')`,
      [id, cuentaId, tel, sellador.hash(tel)],
    );
    foto = [conversacion(3004)];
    const r = await conEntorno(ENCENDIDO, () => montar().alta.reconciliar());
    assert.deepEqual([r.creados, r.colocados, r.identificados, r.fichas], [0, 0, 1, 1]);
    assert.deepEqual((await leadsDe(tel)).map((l) => l.id), [id]);
    assert.deepEqual(await movimientos(id), []);
    assert.deepEqual(fichaEscrita(3004), [{ custom_attributes: { ficha_crm: `${PANEL}/panel/leads?ficha=${id}` }, merge: true }]);
  });

  it('solo las bandejas de CHATWOOT_BANDEJAS_CRM: la 6 no entra; sin la variable, no se da de alta a nadie', async () => {
    foto = [conversacion(3005, { bandeja: 6 })];
    const r = await conEntorno(ENCENDIDO, () => montar().alta.reconciliar());
    assert.deepEqual([r.estado, r.candidatas, r.creados], ['hecha', 0, 0]);
    foto = [conversacion(3006)];
    const sinLista = await conEntorno({ ...ENCENDIDO, CHATWOOT_BANDEJAS_CRM: undefined }, () => montar().alta.reconciliar());
    assert.equal(sinLista.estado, 'sin_bandejas');
    assert.equal(peticiones.length, 0);
    assert.equal((await leadsDe('+573009903005')).length + (await leadsDe('+573009903006')).length, 0);
  });

  it('interruptor apagado (sin definir, «apagado» u otro valor): nada, ni una llamada a Chatwoot', async () => {
    foto = [conversacion(3007)];
    for (const valor of [undefined, 'apagado', 'si', 'devolver']) {
      const r = await conEntorno({ ...ENCENDIDO, CRM_ALTA_DESDE_CHATWOOT: valor }, () => montar().alta.reconciliar());
      assert.equal(r.estado, 'apagado', String(valor));
    }
    assert.equal(peticiones.length, 0);
    assert.equal((await leadsDe('+573009903007')).length, 0);
  });

  it('el alta posterior del agente no duplica: encuentra el lead que abrió el CRM (aunque el teléfono llegue escrito de otra forma)', async () => {
    foto = [conversacion(3008)];
    const { alta, agente } = montar();
    await conEntorno(ENCENDIDO, () => alta.reconciliar());
    const [lead] = await leadsDe('+573009903008');
    const r = await conEntorno(ENCENDIDO, () =>
      agente.contexto({ telefono: '57 300 990 3008', chatwootContactoId: String(8000 + 3008), nombre: 'Nueva [EJEMPLO]', chatwootConversacionId: '3008' }),
    );
    assert.deepEqual([r.persona.tipo, r.persona.id, r.persona.nueva], ['lead', lead!.id, false]);
    assert.equal((await leadsDe('+573009903008')).length, 1);
    assert.equal((await movimientos(lead!.id)).length, 1, 'el agente no lo vuelve a colocar');
  });

  it('sin teléfono verificable no abre nada (canal API de la bandeja 5, wa_id distinto, sin teléfono) y no se vuelve a preguntar mientras no cambie', async () => {
    const api = conversacion(3009, { bandeja: 5, contactInboxes: [{ source_id: 'api-3009', inbox: { id: 5, channel_type: 'Channel::Api' } }] });
    const cambiado = conversacion(3010, { contactInboxes: [{ source_id: '573000000000', inbox: { id: 4, channel_type: 'Channel::Whatsapp' } }] });
    const sinTelefono = conversacion(3011, { telefono: null });
    foto = [api, cambiado, sinTelefono];
    const { alta } = montar();
    const r = await conEntorno({ ...ENCENDIDO, CHATWOOT_BANDEJAS_CRM: '4,5' }, () => alta.reconciliar());
    assert.deepEqual([r.creados, r.fichas, r.sinVerificar], [0, 0, 3]);
    // Sin teléfono: desde se mira su contacto (podría ser un usuario de WhatsApp sin número); este no lo es.
    assert.deepEqual(peticiones.map((p) => `${p.metodo} ${p.ruta}`).sort(), [`GET /contacts/${8000 + 3009}`, `GET /contacts/${8000 + 3010}`, `GET /contacts/${8000 + 3011}`]);
    assert.equal(escrituras().length, 0);
    assert.equal((await leadsDe('+573009903009')).length + (await leadsDe('+573009903010')).length, 0);
    peticiones.length = 0;
    await conEntorno({ ...ENCENDIDO, CHATWOOT_BANDEJAS_CRM: '4,5' }, () => alta.reconciliar());
    assert.equal(peticiones.length, 0, 'hasta que la conversación cambie');
  });

  it('quien escribe por WhatsApp con nombre de usuario (sin número) tiene su lead, identificado por su contacto', async () => {
    const usuario = conversacion(3020, { telefono: null, nombre: 'Usuaria [EJEMPLO]', contactInboxes: [{ source_id: 'CO.1234567890123456', inbox: { id: 4, channel_type: 'Channel::Whatsapp' } }] });
    foto = [usuario];
    const { alta } = montar();
    const r = await conEntorno({ ...ENCENDIDO, CHATWOOT_BANDEJAS_CRM: '4' }, () => alta.reconciliar());
    assert.equal(r.creados, 1);
    assert.equal((await leadsDe(`chatwoot:${8000 + 3020}`)).length, 1);
  });

  it('usuario de WhatsApp con un teléfono escrito a mano: el lead va por su contacto, no por ese teléfono', async () => {
    const usuario = conversacion(3021, { telefono: '+573009903021', contactInboxes: [{ source_id: 'CO.2234567890123456', inbox: { id: 4, channel_type: 'Channel::Whatsapp' } }] });
    foto = [usuario];
    const { alta } = montar();
    const r = await conEntorno({ ...ENCENDIDO, CHATWOOT_BANDEJAS_CRM: '4' }, () => alta.reconciliar());
    assert.equal(r.creados, 1);
    assert.equal((await leadsDe(`chatwoot:${8000 + 3021}`)).length, 1);
    assert.equal((await leadsDe('+573009903021')).length, 0, 'el teléfono escrito a mano no identifica');
  });

  it('si Chatwoot falla: cuenta el fallo, no abre nada y tras los intentos máximos deja la conversación hasta que cambie', async () => {
    const c = conversacion(3012, { contacto: 500 });
    foto = [c];
    const { alta } = montar();
    for (let i = 1; i <= INTENTOS_MAXIMOS; i++) {
      const r = await conEntorno(ENCENDIDO, () => alta.reconciliar());
      assert.equal(r.fallidas, 1, `intento ${i}`);
    }
    peticiones.length = 0;
    const quieta = await conEntorno(ENCENDIDO, () => alta.reconciliar());
    assert.equal(quieta.fallidas, 0);
    assert.equal(peticiones.length, 0, 'no se reintenta para siempre');
    // La conversación cambia (un mensaje nuevo) y Chatwoot ya responde: se da de alta.
    conversacion(3012);
    foto = [{ ...c, marca: 'm3012-b' }];
    const r = await conEntorno(ENCENDIDO, () => alta.reconciliar());
    assert.equal(r.creados, 1);
  });

  it('sin CRM_PANEL_URL abre y coloca el lead, pero no escribe el enlace', async () => {
    foto = [conversacion(3013)];
    const r = await conEntorno({ ...ENCENDIDO, CRM_PANEL_URL: undefined }, () => montar().alta.reconciliar());
    assert.deepEqual([r.creados, r.colocados, r.fichas], [1, 1, 0]);
    assert.equal(escrituras().length, 0);
  });

  it('el enlace es el del agente; CRM_PANEL_URL sin barra final y solo http(s)', () => {
    assert.equal(enlaceFicha('https://x.invalid', { tipo: 'lead', id: 'a b' }), 'https://x.invalid/panel/leads?ficha=a%20b');
    assert.equal(enlaceFicha('https://x.invalid', { tipo: 'cliente', id: 'p' }), 'https://x.invalid/panel/clientes?ficha=p');
    assert.equal(panelUrl({ CRM_PANEL_URL: 'https://crm.ejemplo.invalid/' }), 'https://crm.ejemplo.invalid');
    assert.equal(panelUrl({ CRM_PANEL_URL: 'javascript:alert(1)' }), null);
    assert.equal(panelUrl({}), null);
  });
});

describe('las líneas de WhatsApp por QR entran al CRM', () => {
  /** El sincronizador cuando Chatwoot tiene la bandeja 7 de un número por QR (la reconoce por su webhook). */
  const conQr = { ...sincronizador, bandejasQr: () => new Set([7]), filtroBandejas: () => new Set([4, 7]) };
  /** Una conversación de la 7 con el contacto como lo deja Evolution: `identifier` = JID y contact_inbox de la 7 (Channel::Api). */
  function deLineaQr(id: number, jid?: string): ConversacionDerivada {
    const c = conversacion(id, { bandeja: 7, contactInboxes: [{ source_id: 'uuid-aleatorio-de-chatwoot', inbox: { id: 7, channel_type: 'Channel::Api' } }] });
    const contacto = contactos.get(8000 + id) as Record<string, unknown>;
    contacto['identifier'] = jid ?? `${String(contacto['phone_number']).replace(/^\+/, '')}@s.whatsapp.net`;
    return c;
  }

  it('sin tocar CHATWOOT_BANDEJAS_CRM: abre el lead con origen whatsapp_qr, lo coloca en General y escribe ficha_crm; sin IA ni Meta', async () => {
    foto = [deLineaQr(3101)];
    const r = await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    assert.deepEqual([r.estado, r.creados, r.colocados, r.fichas, r.sinVerificar], ['hecha', 1, 1, 1, 0]);
    const [lead] = await leadsDe('+573009903101');
    assert.deepEqual([lead!.canal, lead!.estado, lead!.utm_origen], ['whatsapp', 'nuevo', 'whatsapp_qr']);
    const auditoria = (await pg.query<{ despues: any }>(`SELECT despues FROM auditoria WHERE accion = 'lead_creado' AND recurso_id = $1`, [lead!.id])).rows;
    assert.deepEqual(auditoria[0]!.despues, { estado: 'nuevo', utmOrigen: 'whatsapp_qr', chatwootConversacionId: '3101', origen: 'crm_chatwoot', bandejaId: 7 });
    assert.deepEqual(await posicion(lead!.id), { etapa_id: etapas['General'], fijada_a_mano: false });
    // En Chatwoot: un contacts#show y ficha_crm. Nada más (ni mensajes, ni etiquetas, ni el agente).
    assert.deepEqual(peticiones.map((p) => `${p.metodo} ${p.ruta}`), [`GET /contacts/${8000 + 3101}`, 'POST /conversations/3101/custom_attributes']);
    // Nada hacia Meta.
    assert.equal(Number((await pg.query<{ n: string }>(`SELECT count(*) AS n FROM meta_capi_envios WHERE chatwoot_conversacion_id = 3101`)).rows[0]!.n), 0);
  });

  it('la 7 entra aunque CHATWOOT_BANDEJAS_CRM esté vacía; sin el sincronizador que la reconozca, no', async () => {
    foto = [deLineaQr(3102)];
    const r = await conEntorno({ ...ENCENDIDO, CHATWOOT_BANDEJAS_CRM: undefined }, () => montar(conQr).alta.reconciliar());
    assert.equal(r.creados, 1);
    foto = [deLineaQr(3103)];
    const sin = await conEntorno(ENCENDIDO, () => montar().alta.reconciliar());
    assert.deepEqual([sin.creados, sin.candidatas], [0, 0]);
    assert.equal((await leadsDe('+573009903103')).length, 0);
  });

  it('el teléfono se verifica con el JID de Evolution: otro número, un JID @lid o sin contact_inbox de la 7, no abre nada', async () => {
    foto = [deLineaQr(3104, '573000000000@s.whatsapp.net'), deLineaQr(3105, '1234567890@lid')];
    const r = await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    assert.deepEqual([r.creados, r.sinVerificar], [0, 2]);
    // Con el JID bien pero el contact_inbox de otra bandeja, tampoco.
    const c = conversacion(3106, { bandeja: 7, contactInboxes: [{ source_id: 'x', inbox: { id: 5, channel_type: 'Channel::Api' } }] });
    (contactos.get(8000 + 3106) as Record<string, unknown>)['identifier'] = '573009903106@s.whatsapp.net';
    foto = [c];
    assert.equal((await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar())).creados, 0);
  });

  it('la de pruebas (Channel::Api sin webhook de Evolution) sigue fuera aunque su contacto tenga JID', async () => {
    const c = conversacion(3107, { bandeja: 5, contactInboxes: [{ source_id: 'x', inbox: { id: 5, channel_type: 'Channel::Api' } }] });
    (contactos.get(8000 + 3107) as Record<string, unknown>)['identifier'] = '573009903107@s.whatsapp.net';
    foto = [c];
    const r = await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    assert.deepEqual([r.creados, r.candidatas], [0, 0]);
  });
});

describe('línea por QR: quien escribe con el número oculto (@lid)', () => {
  const conQr = { ...sincronizador, bandejasQr: () => new Set([7]), filtroBandejas: () => new Set([4, 7]) };
  const API_7 = [{ source_id: 'uuid-aleatorio-de-chatwoot', inbox: { id: 7, channel_type: 'Channel::Api' } }];
  /** Como lo deja Evolution: sin teléfono y con `identifier` `<dígitos>@lid`. */
  function oculto(id: number, o: { contactInboxes?: unknown[]; bandeja?: number; identificador?: string } = {}): ConversacionDerivada {
    const c = conversacion(id, { telefono: null, bandeja: o.bandeja ?? 7, nombre: 'Anuncio [EJEMPLO]', contactInboxes: o.contactInboxes ?? API_7 });
    (contactos.get(8000 + id) as Record<string, unknown>)['identifier'] = o.identificador ?? `20507192${String(id).padStart(7, '0')}@lid`;
    return c;
  }
  /** Lo que hace Evolution cuando WhatsApp da el número: el MISMO contacto pasa a tener teléfono y JID. */
  function conNumero(id: number, telefono: string): ConversacionDerivada {
    const c = conversacion(id, { telefono, bandeja: 7, nombre: 'Anuncio [EJEMPLO]', contactInboxes: API_7 });
    (contactos.get(8000 + id) as Record<string, unknown>)['identifier'] = `${telefono.replace(/^\+/, '')}@s.whatsapp.net`;
    return c;
  }

  it('abre su lead por su contacto, con el origen y la línea de las QR, lo coloca y escribe ficha_crm', async () => {
    foto = [oculto(3501)];
    const r = await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    assert.deepEqual([r.creados, r.colocados, r.fichas, r.sinVerificar], [1, 1, 1, 0]);
    const [lead] = await leadsDe(`chatwoot:${8000 + 3501}`);
    assert.deepEqual([lead!.canal, lead!.estado, lead!.utm_origen, lead!.nombre_cifrado], ['whatsapp', 'nuevo', 'whatsapp_qr', 'Anuncio [EJEMPLO]']);
    const auditoria = (await pg.query<{ despues: any }>(`SELECT despues FROM auditoria WHERE accion = 'lead_creado' AND recurso_id = $1`, [lead!.id])).rows;
    assert.equal(auditoria[0]!.despues.bandejaId, 7);
    assert.deepEqual(await posicion(lead!.id), { etapa_id: etapas['General'], fijada_a_mano: false });
    assert.equal(fichaEscrita(3501).length, 1);
  });

  it('cuando aparece su número, se une al MISMO lead: ningún lead nuevo, el número queda como identidad y celular', async () => {
    foto = [oculto(3511)];
    await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    const [lead] = await leadsDe(`chatwoot:${8000 + 3511}`);
    const tel = '+573009903511';
    foto = [conNumero(3511, tel)];
    const r = await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    assert.deepEqual([r.creados, r.identificados, r.sinVerificar], [0, 1, 0]);
    assert.equal((await leadsDe(tel)).length, 0, 'ningún lead con ese número');
    const alias = (await pg.query<{ lead_id: string; origen: string }>(`SELECT lead_id, origen FROM leads_identidades WHERE identidad_hash = $1`, [sellador.hash(tel)])).rows;
    assert.deepEqual(alias, [{ lead_id: lead!.id, origen: 'celular' }]);
    const fila = (await pg.query<{ celular_contacto_cifrado: string }>(`SELECT celular_contacto_cifrado FROM leads WHERE id = $1`, [lead!.id])).rows[0]!;
    assert.equal(fila.celular_contacto_cifrado, tel);
    const unido = (await pg.query<{ despues: any }>(`SELECT despues FROM auditoria WHERE accion = 'lead_celular_unido' AND recurso_id = $1`, [lead!.id])).rows;
    assert.deepEqual(unido.map((f) => f.despues), [{ red: 'whatsapp', resultado: 'unido', chatwootConversacionId: '3511' }]);
    // La vuelta siguiente ya la conoce: no vuelve a preguntar a Chatwoot por ella.
    peticiones.length = 0;
    const otra = await conEntorno({ ...ENCENDIDO, CRM_PANEL_URL: undefined }, () => montar(conQr).alta.reconciliar());
    assert.deepEqual([otra.candidatas, otra.creados], [0, 0]);
    assert.deepEqual(peticiones, []);
  });

  it('un número que ya era de otro lead no se une: esa conversación va a ese lead (como siempre)', async () => {
    const tel = '+573009903521';
    foto = [conversacion(3520, { telefono: tel })];
    await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    const [delNumero] = await leadsDe(tel);
    foto = [oculto(3521)];
    await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    foto = [conNumero(3521, tel)];
    const r = await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    assert.deepEqual([r.creados, r.identificados], [0, 1]);
    assert.equal((await pg.query(`SELECT 1 FROM leads_identidades WHERE identidad_hash = $1`, [sellador.hash(tel)])).rows.length, 0);
    assert.equal((await leadsDe(tel))[0]!.id, delNumero!.id);
  });

  it('no abre nada: @lid sin contact_inbox de la 7, un identifier que no es @lid, o en una bandeja que no es por QR', async () => {
    foto = [
      oculto(3531, { contactInboxes: [{ source_id: 'x', inbox: { id: 5, channel_type: 'Channel::Api' } }] }),
      oculto(3532, { identificador: 'algo-raro' }),
      oculto(3533, { contactInboxes: [{ source_id: 'x', inbox: { id: 7, channel_type: 'Channel::Whatsapp' } }] }),
    ];
    const r = await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    assert.deepEqual([r.creados, r.sinVerificar], [0, 3]);
    foto = [oculto(3534, { bandeja: 4, contactInboxes: [{ source_id: 'y', inbox: { id: 4, channel_type: 'Channel::Api' } }] })];
    const r4 = await conEntorno(ENCENDIDO, () => montar(conQr).alta.reconciliar());
    assert.equal(r4.creados, 0);
    for (const id of [3531, 3532, 3533, 3534]) assert.equal((await leadsDe(`chatwoot:${8000 + id}`)).length, 0);
  });
});

describe('las líneas oficiales adicionales (Cloud API) entran al CRM', () => {
  /** El sincronizador cuando Chatwoot tiene la bandeja 9, Cloud API fuera de CHATWOOT_BANDEJAS_CRM («4»). */
  const conOficial = { ...sincronizador, bandejasOficiales: () => new Set([9]), filtroBandejas: () => new Set([4, 9]) };

  it('sin tocar CHATWOOT_BANDEJAS_CRM: abre el lead con origen whatsapp y la bandeja en la auditoría, lo coloca y escribe ficha_crm', async () => {
    foto = [conversacion(3201, { bandeja: 9 })];
    const r = await conEntorno(ENCENDIDO, () => montar(conOficial).alta.reconciliar());
    assert.deepEqual([r.estado, r.creados, r.colocados, r.fichas, r.sinVerificar], ['hecha', 1, 1, 1, 0]);
    const [lead] = await leadsDe('+573009903201');
    assert.deepEqual([lead!.canal, lead!.utm_origen], ['whatsapp', 'whatsapp']);
    const auditoria = (await pg.query<{ despues: any }>(`SELECT despues FROM auditoria WHERE accion = 'lead_creado' AND recurso_id = $1`, [lead!.id])).rows;
    assert.deepEqual(auditoria[0]!.despues, { estado: 'nuevo', utmOrigen: 'whatsapp', chatwootConversacionId: '3201', origen: 'crm_chatwoot', bandejaId: 9 });
    assert.deepEqual(await posicion(lead!.id), { etapa_id: etapas['General'], fijada_a_mano: false });
    // Nada hacia Meta.
    assert.equal(Number((await pg.query<{ n: string }>(`SELECT count(*) AS n FROM meta_capi_envios WHERE chatwoot_conversacion_id = 3201`)).rows[0]!.n), 0);
  });

  it('el teléfono se verifica con el wa_id de esa bandeja, como en la línea A; una de la 4 sigue sin bandeja en la auditoría', async () => {
    foto = [conversacion(3202, { bandeja: 9, contactInboxes: [{ source_id: '573000000000', inbox: { id: 9, channel_type: 'Channel::Whatsapp' } }] })];
    const r = await conEntorno(ENCENDIDO, () => montar(conOficial).alta.reconciliar());
    assert.deepEqual([r.creados, r.sinVerificar], [0, 1]);
    foto = [conversacion(3203, { bandeja: 4 })];
    await conEntorno(ENCENDIDO, () => montar(conOficial).alta.reconciliar());
    const [lead] = await leadsDe('+573009903203');
    const auditoria = (await pg.query<{ despues: any }>(`SELECT despues FROM auditoria WHERE accion = 'lead_creado' AND recurso_id = $1`, [lead!.id])).rows;
    assert.equal(auditoria[0]!.despues.bandejaId, undefined);
  });

  it('sin el sincronizador que la reconozca, la 9 no entra', async () => {
    foto = [conversacion(3204, { bandeja: 9 })];
    const r = await conEntorno(ENCENDIDO, () => montar().alta.reconciliar());
    assert.deepEqual([r.creados, r.candidatas], [0, 0]);
  });
});

describe('las bandejas de Instagram y Facebook entran al CRM con CRM_REDES_DM', () => {
  /** El sincronizador cuando Chatwoot tiene la 11 de Instagram y la 12 de Facebook. */
  const conRedes = { ...sincronizador, bandejasRedes: () => new Map([[11, 'instagram'], [12, 'facebook']]) };
  /** Sin celular: el contacto solo trae su contact_inbox de la red (`source_id`, el id de Meta). */
  function deRed(id: number, bandeja: number, canal: string, fuente = `55${id}`): ConversacionDerivada {
    return conversacion(id, { bandeja, telefono: null, contactInboxes: [{ source_id: fuente, inbox: { id: bandeja, channel_type: canal } }] });
  }
  const leadDeContacto = async (id: number) => (await leadsDe(`chatwoot:${8000 + id}`))[0];

  it('apagado (por defecto): ni la de Instagram ni la de Facebook abren nada', async () => {
    foto = [deRed(3301, 11, 'Channel::Instagram')];
    const r = await conEntorno(ENCENDIDO, () => montar(conRedes).alta.reconciliar());
    assert.deepEqual([r.creados, r.candidatas], [0, 0]);
  });

  it('encendido: abre el lead con canal y origen de la red, sin celular, y escribe ficha_crm', async () => {
    foto = [deRed(3302, 11, 'Channel::Instagram'), deRed(3303, 12, 'Channel::FacebookPage')];
    const r = await conEntorno({ ...ENCENDIDO, CRM_REDES_DM: 'encendido' }, () => montar(conRedes).alta.reconciliar());
    assert.deepEqual([r.creados, r.fichas, r.sinVerificar], [2, 2, 0]);
    const ig = await leadDeContacto(3302);
    const fb = await leadDeContacto(3303);
    assert.deepEqual([ig!.canal, ig!.utm_origen, fb!.canal, fb!.utm_origen], ['instagram', 'instagram', 'facebook', 'facebook']);
    // Una segunda vuelta no abre otro.
    const otra = await conEntorno({ ...ENCENDIDO, CRM_REDES_DM: 'encendido' }, () => montar(conRedes).alta.reconciliar());
    assert.equal(otra.creados, 0);
  });

  it('sin el contact_inbox de esa red en esa bandeja no se verifica; quien comentó antes queda en el lead del comentario', async () => {
    foto = [deRed(3304, 11, 'Channel::FacebookPage')];
    const mal = await conEntorno({ ...ENCENDIDO, CRM_REDES_DM: 'encendido' }, () => montar(conRedes).alta.reconciliar());
    assert.deepEqual([mal.creados, mal.sinVerificar], [0, 1]);
    // El lead que abrió el comentario (`instagram:<id de Meta>`).
    const delComentario = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen) VALUES ($1,$2,'Comentó en Instagram','instagram:7777',$3,'instagram','nuevo','instagram')`,
      [delComentario, cuentaId, sellador.hash('instagram:7777')],
    );
    foto = [deRed(3305, 11, 'Channel::Instagram', '7777')];
    const r = await conEntorno({ ...ENCENDIDO, CRM_REDES_DM: 'encendido' }, () => montar(conRedes).alta.reconciliar());
    assert.deepEqual([r.creados, r.identificados], [0, 1]);
    assert.equal(await leadDeContacto(3305), undefined, 'no abre otro');
    const alias = (await pg.query<{ lead_id: string; origen: string }>(`SELECT lead_id, origen FROM leads_identidades WHERE identidad_hash = $1`, [sellador.hash(`chatwoot:${8000 + 3305}`)])).rows;
    assert.deepEqual(alias, [{ lead_id: delComentario, origen: 'comentario' }]);
  });

  it('un DM de Instagram que entra por la bandeja de la página de Facebook abre un lead de Instagram, no de Facebook', async () => {
    // Chatwoot v4.17.1 lo marca en la conversación (`additional_attributes.type`); la foto lo guarda y lo olvida si se quita.
    const leida: ConversacionChatwootLeida = { id: 1, inbox_id: 12, status: 'open', created_at: 1_760_000_000, additional_attributes: { type: 'instagram_direct_message' } };
    const nueva = conversacionNueva(leida, null);
    assert.equal(nueva.dmInstagram, true);
    assert.equal(conMetadatos(nueva, { ...leida, additional_attributes: {} }, null).dmInstagram, undefined);
    assert.equal('dmInstagram' in conversacionNueva({ ...leida, additional_attributes: null }, null), false, 'las demás no traen el campo');

    // El contacto es de la bandeja 12 (Facebook): se verifica con ese contact_inbox; el lead nace instagram.
    foto = [{ ...deRed(3306, 12, 'Channel::FacebookPage'), dmInstagram: true }, deRed(3307, 12, 'Channel::FacebookPage')];
    const r = await conEntorno({ ...ENCENDIDO, CRM_REDES_DM: 'encendido' }, () => montar(conRedes).alta.reconciliar());
    assert.deepEqual([r.creados, r.sinVerificar], [2, 0]);
    const ig = await leadDeContacto(3306);
    const fb = await leadDeContacto(3307);
    assert.deepEqual([ig!.canal, ig!.utm_origen, fb!.canal, fb!.utm_origen], ['instagram', 'instagram', 'facebook', 'facebook']);
  });
});

describe('quien ya era lead escribe por otra línea', () => {
  /** La 9: una línea oficial adicional registrada (como una por QR: entra al CRM y al reparto de la línea B). */
  const conOficial = { ...sincronizador, bandejasOficiales: () => new Set([9]), filtroBandejas: () => new Set([4, 9]) };
  const nombreDe = async (leadId: string) => (await pg.query<{ nombre_cifrado: string }>(`SELECT nombre_cifrado FROM leads WHERE id = $1`, [leadId])).rows[0]!.nombre_cifrado;
  const renombres = async (leadId: string) =>
    (await pg.query<{ despues: any }>(`SELECT despues FROM auditoria WHERE accion = 'lead_nombre_desde_perfil' AND recurso_id = $1`, [leadId])).rows.map((f) => f.despues);

  /** El lead nace en la 4 con el nombre del perfil; luego la misma persona escribe por la 9 con otro nombre. */
  async function primeroPorLa4(id: number, telefono: string, nombre = 'Perfil Viejo [EJEMPLO]'): Promise<string> {
    foto = [conversacion(id, { telefono, nombre })];
    await conEntorno(ENCENDIDO, () => montar(conOficial).alta.reconciliar());
    const [lead] = await leadsDe(telefono);
    return lead!.id;
  }

  it('el nombre salió del perfil de WhatsApp: toma el del contacto nuevo y queda en la auditoría (sin nombres)', async () => {
    const tel = '+573009903401';
    const leadId = await primeroPorLa4(3401, tel);
    foto = [conversacion(3402, { telefono: tel, bandeja: 9, nombre: 'Perfil Nuevo [EJEMPLO]' })];
    const r = await conEntorno(ENCENDIDO, () => montar(conOficial).alta.reconciliar());
    assert.deepEqual([r.creados, r.identificados], [0, 1]);
    assert.equal(await nombreDe(leadId), 'Perfil Nuevo [EJEMPLO]');
    assert.deepEqual(await renombres(leadId), [{ campos: ['nombre'], origen: 'perfil_whatsapp', bandejaId: 9, chatwootConversacionId: '3402' }]);
    assert.equal((await leadsDe(tel)).length, 1);
  });

  it('no lo toca si alguien lo confirmó: editado a mano, «Datos para agendar» llenos, o un número en vez de nombre', async () => {
    const editado = await primeroPorLa4(3411, '+573009903411');
    const actor = await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]');
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, despues, solicitud_id) VALUES ($1,$2,$3,'lead_editado','lead',$4,$5::jsonb,$6)`,
      [randomUUID(), cuentaId, actor, editado, JSON.stringify({ campos: ['nombre', 'notas'] }), randomUUID()],
    );
    const conDatos = await primeroPorLa4(3412, '+573009903412');
    await pg.query(`UPDATE leads SET nombres_cifrado = 'Ana [EJEMPLO]' WHERE id = $1`, [conDatos]);
    const conNumero = await primeroPorLa4(3413, '+573009903413');

    foto = [
      conversacion(3414, { telefono: '+573009903411', bandeja: 9, nombre: 'Otro [EJEMPLO]' }),
      conversacion(3415, { telefono: '+573009903412', bandeja: 9, nombre: 'Otro [EJEMPLO]' }),
      conversacion(3416, { telefono: '+573009903413', bandeja: 9, nombre: '+57 300 990 3413' }),
    ];
    await conEntorno(ENCENDIDO, () => montar(conOficial).alta.reconciliar());
    for (const id of [editado, conDatos, conNumero]) {
      assert.equal(await nombreDe(id), 'Perfil Viejo [EJEMPLO]');
      assert.deepEqual(await renombres(id), []);
    }
  });

  it('en una línea registrada, la conversación va a la asesora que el lead ya tenía (vinculada a Chatwoot); sin asesora, la deja a la rueda', async () => {
    const tel = '+573009903421';
    const leadId = await primeroPorLa4(3421, tel);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora Lina [EJEMPLO]');
    await pg.query(`INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id) VALUES ($1,$2,55)`, [cuentaId, asesora]);
    await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [leadId, asesora]);
    const sinAsesora = '+573009903422';
    await primeroPorLa4(3422, sinAsesora);
    peticiones.length = 0;

    foto = [conversacion(3423, { telefono: tel, bandeja: 9 }), conversacion(3424, { telefono: sinAsesora, bandeja: 9 })];
    await conEntorno(ENCENDIDO, () => montar(conOficial).alta.reconciliar());
    const asignaciones = peticiones.filter((p) => p.ruta.endsWith('/assignments'));
    assert.deepEqual(asignaciones.map((p) => [p.ruta, p.cuerpo]), [['/conversations/3423/assignments', { assignee_id: 55 }]]);
  });

  it('en la línea principal (la 4) no reasigna nada: allí manda la rueda de siempre', async () => {
    const tel = '+573009903431';
    const leadId = await primeroPorLa4(3431, tel);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora Sol [EJEMPLO]');
    await pg.query(`INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id) VALUES ($1,$2,56)`, [cuentaId, asesora]);
    await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [leadId, asesora]);
    peticiones.length = 0;
    foto = [conversacion(3432, { telefono: tel, bandeja: 4 })];
    await conEntorno(ENCENDIDO, () => montar(conOficial).alta.reconciliar());
    assert.deepEqual(peticiones.filter((p) => p.ruta.endsWith('/assignments')), []);
  });
});
