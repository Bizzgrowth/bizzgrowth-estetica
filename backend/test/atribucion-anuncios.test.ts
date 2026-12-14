import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { type INestApplication, Logger, type LoggerService } from '@nestjs/common';
import { origenDe } from '../src/modulos/chatwoot-botones/ficha-contacto';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { objetoJson, referralDe } from '../src/integraciones/referral-chatwoot';
import { anuncioDeReferral, LARGO_TITULAR, primerAnuncio, titularLimpio, urlSegura, type AnuncioDerivado } from '../src/modulos/crm/anuncio-derivado';
import {
  ACCION_AUDITORIA,
  atribuirAnuncio,
  AtribucionAnuncios,
  enOrdenDePrimerToque,
  INTENTOS_MAXIMOS,
  INTERRUPTOR_ATRIBUCION_ANUNCIOS,
} from '../src/modulos/crm/atribucion-anuncios';
import { acumular, conversacionNueva, type ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { clicDeAnuncio } from '../src/modulos/meta-capi/reglas-meta-capi';
import { baseConTransaccion, crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';
import { chatwootFalso, levantarPanel, sellador, SESION_AGENTE, type ChatwootFalso } from './apoyo-panel-chatwoot';

/**
 * CRM-ANUNCIO («el cliente vino de esta publicidad, debo obtener todos los datos
 * de por donde vino»; conversación 816 de la bandeja 4, anuncio 100000000000021).
 *
 * Cada regla, una prueba que falla si se quita:
 *  - el lector acepta el `referral` como objeto (la API) y como texto (así está en la base: `content_attributes` es un
 *    texto JSON), y el clic de la API de conversiones usa el mismo lector;
 *  - solo cuenta el primer mensaje entrante y público con `source_type = 'ad'`; el enlace solo https; el titular limpio;
 *  - el `ctwa_clid` no se guarda en ninguna parte: ni en lo derivado, ni en el lead, ni en la auditoría, ni en los
 * registros, ni en la ficha;
 *  - primer toque: un anuncio escrito no se pisa (código y trigger de la 058), y entre dos conversaciones gana la más
 *    antigua aunque se lean en otro orden;
 *  - idempotencia: la segunda vez no escribe ni audita; la auditoría no lleva datos de la persona;
 *  - relleno: la primera vuelta del sincronizador deja el anuncio en el lead que ya existía;
 *  - sin lead todavía, se reintenta cuando la conversación cambia, con tope; apagado o en el worker, no escucha;
 *  - la ficha de Chatwoot enseña el origen (del lead, de la conversación o de los atributos del agente), sin el clic.
 * Datos inventados ([EJEMPLO], +5700…, .invalid); el id del anuncio y el titular son los del caso real (no son datos
 * de una persona).
 */

const CLID = 'ARAkLkA8rmlFeiCktEJQ-QTwRV-CTWA-CLID-EJEMPLO-0123456789';
const ID_ANUNCIO = '100000000000021';
const TITULAR = 'Servicio C Corporal con soporte y proyección';
const URL_ANUNCIO = 'https://fb.me/cZtWfZ0l2';
const EN_S = 1_793_545_122; // , el created_at del mensaje medido

/** El `referral` con las 10 claves medidas en producción (valores inventados salvo id, titular, medio y enlace). */
function referral(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    body: 'Texto del anuncio [EJEMPLO]',
    ctwa_clid: CLID,
    headline: TITULAR,
    media_type: 'video',
    source_id: ID_ANUNCIO,
    source_type: 'ad',
    source_url: URL_ANUNCIO,
    thumbnail_url: 'https://scontent.ejemplo.invalid/miniatura.jpg',
    video_url: 'https://video.ejemplo.invalid/v.mp4',
    welcome_message: { text: 'Hola [EJEMPLO]' },
    ...extra,
  };
}

/** Un mensaje como lo da `GET …/messages`. `forma`: el referral como objeto, como texto, o todo `content_attributes` como texto (la base). */
function mensaje(id: number, opciones: { tipo?: number | string; privado?: boolean; ref?: Record<string, unknown> | null; forma?: 'objeto' | 'referral_texto' | 'todo_texto'; en?: number | null } = {}) {
  const ref = opciones.ref === undefined ? referral() : opciones.ref;
  const forma = opciones.forma ?? 'objeto';
  let atributos: unknown = {};
  if (ref) {
    if (forma === 'objeto') atributos = { referral: ref };
    else if (forma === 'referral_texto') atributos = { referral: JSON.stringify(ref) };
    else atributos = JSON.stringify({ referral: ref });
  }
  return {
    id,
    content: 'Hola, quiero información [EJEMPLO]',
    message_type: opciones.tipo ?? 0,
    private: opciones.privado ?? false,
    created_at: opciones.en === null ? undefined : (opciones.en ?? EN_S),
    sender: { id: 1, type: 'contact' },
    content_attributes: atributos,
  };
}

const ESPERADO: AnuncioDerivado = { id: ID_ANUNCIO, titular: TITULAR, url: URL_ANUNCIO, tipoMedio: 'video', en: EN_S * 1000, mensajeId: 7134 };

// ─────────────────────────────── lector ───────────────────────────────

describe('CRM-ANUNCIO · el lector del referral', () => {
  it('referral como objeto (la API), como texto, y content_attributes entero como texto (la base): el mismo anuncio', () => {
    for (const forma of ['objeto', 'referral_texto', 'todo_texto'] as const) {
      assert.deepEqual(primerAnuncio([mensaje(7134, { forma })]), ESPERADO, forma);
    }
    assert.equal(objetoJson('no es json'), null);
    assert.equal(objetoJson('[1,2]'), null);
    assert.equal(referralDe({ content_attributes: { referral: 'no' } }), null);
  });

  it('el clic de la API de conversiones usa el mismo lector: también lee el referral en texto', () => {
    for (const forma of ['objeto', 'referral_texto', 'todo_texto'] as const) {
      assert.equal(clicDeAnuncio([mensaje(1, { forma })]), CLID, forma);
    }
  });

  it('solo el PRIMER mensaje entrante y público con source_type «ad» y un id válido; el resto no cuenta', () => {
    const otro = referral({ source_id: '999999999999999999', headline: 'Otro anuncio [EJEMPLO]' });
    const lista = [
      mensaje(20, { ref: otro }),
      mensaje(15, { tipo: 1 }), // saliente
      mensaje(16, { privado: true }), // nota privada
      mensaje(17, { ref: referral({ source_type: 'post' }) }), // una publicación, no un anuncio
      mensaje(18, { ref: referral({ source_id: '12ab' }) }), // id raro
      mensaje(19, { en: null }), // sin fecha
      mensaje(25, { ref: null }), // sin referral
    ];
    assert.equal(primerAnuncio(lista)?.id, '999999999999999999', 'ordena por id y descarta lo que no es un anuncio entrante');
    assert.equal(primerAnuncio([...lista, mensaje(14, { tipo: 'incoming' })])?.id, ID_ANUNCIO, 'los webhooks dicen «incoming»');
    assert.equal(primerAnuncio({ payload: [] }), null);
    assert.equal(primerAnuncio([null, 'x', 3]), null);
  });

  it('el enlace solo https; el titular sin caracteres de control ni de dirección y con tope; el medio, en minúsculas', () => {
    assert.equal(urlSegura('javascript:alert(1)'), null);
    assert.equal(urlSegura('http://fb.me/x'), null);
    assert.equal(urlSegura('HTTPS://fb.me/x'), null, 'A-3: el CHECK de la 058 pide «https://» en minúsculas');
    assert.equal(urlSegura('https://fb.me/x y'), null);
    assert.equal(urlSegura(`https://fb.me/${'a'.repeat(600)}`), null);
    assert.equal(urlSegura(URL_ANUNCIO), URL_ANUNCIO);
    assert.equal(titularLimpio('  Bio‮estimulación\n\tcorporal\u0000 '), 'Bio estimulación corporal');
    assert.equal(titularLimpio('x'.repeat(500))!.length, LARGO_TITULAR);
    const a = anuncioDeReferral(referral({ source_url: 'javascript:alert(1)', media_type: 'VIDEO' }), 1, 1000)!;
    assert.equal(a.url, null);
    assert.equal(a.tipoMedio, 'video');
    assert.equal(anuncioDeReferral(referral({ media_type: '<b>raro</b>' }), 1, 1000)!.tipoMedio, null);
  });

  it('lo derivado NUNCA lleva el ctwa_clid (ni el texto del anuncio, ni los enlaces firmados de la imagen o el video)', () => {
    const texto = JSON.stringify(primerAnuncio([mensaje(1, { forma: 'todo_texto' })]));
    for (const prohibido of [CLID, 'ctwa', 'Texto del anuncio', 'scontent', 'video.ejemplo', 'welcome']) assert.ok(!texto.includes(prohibido), prohibido);
  });
});

// ─────────────────────────────── derivación ───────────────────────────────

const conv816 = { id: 816, inbox_id: 4, status: 'open', created_at: EN_S, updated_at: EN_S + 5, last_activity_at: EN_S + 5, labels: [], custom_attributes: {}, meta: { sender: { id: 1, phone_number: '+573000000816' } } };

describe('CRM-ANUNCIO · la conversación derivada', () => {
  it('se queda con el anuncio del primer mensaje; otro anuncio después no lo cambia; repetir no cambia nada; sin el clic', () => {
    const base = conversacionNueva(conv816, 'h-+573000000816');
    assert.equal(base.anuncio, null);
    const primera = acumular(base, [mensaje(7134, { forma: 'todo_texto' }), mensaje(7135, { tipo: 1, ref: null })], new Set());
    assert.deepEqual(primera.anuncio, ESPERADO);
    const otraVez = acumular(primera, [mensaje(7134), mensaje(7135, { tipo: 1, ref: null })], new Set());
    assert.deepEqual(otraVez, primera, 'idempotente por id de mensaje');
    const despues = acumular(otraVez, [mensaje(7200, { ref: referral({ source_id: '555', headline: 'Otro [EJEMPLO]' }), en: EN_S + 999 })], new Set());
    assert.deepEqual(despues.anuncio, ESPERADO, 'primer toque dentro de la conversación');
    assert.ok(!JSON.stringify(despues).includes(CLID));
  });
});

// ─────────────────────────────── base de datos ───────────────────────────────

let pg: PGlite;
let db: ReturnType<typeof baseConTransaccion>;
let cuentaId = '';
let n = 100;

async function lead(tel: string, opciones: { utmOrigen?: string } = {}): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen) VALUES ($1,$2,'Lead [EJEMPLO]',$3,$4,'whatsapp','nuevo',$5)`,
    [id, cuentaId, tel, `h-${tel}`, opciones.utmOrigen ?? 'whatsapp'],
  );
  return id;
}
const filaLead = async (id: string) =>
  (await pg.query<Record<string, unknown>>(`SELECT anuncio_id, anuncio_titular, anuncio_url, anuncio_tipo_medio, anuncio_en, utm_origen, utm_campana FROM leads WHERE id = $1`, [id])).rows[0]!;
const auditorias = async (leadId: string) =>
  (await pg.query<{ despues: Record<string, unknown> }>(`SELECT despues FROM auditoria WHERE accion = $1 AND recurso_id = $2`, [ACCION_AUDITORIA, leadId])).rows;
const anuncio = (extra: Partial<AnuncioDerivado> = {}): AnuncioDerivado => ({ ...ESPERADO, ...extra });

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  db = baseConTransaccion(pg);
});
after(async () => {
  await pg.close();
});

describe('CRM-ANUNCIO · el lead (migración 058)', () => {
  it('escribe id, titular, enlace, medio y fecha en el lead del teléfono; el canal (utm_origen) no cambia; audita sin datos de la persona', async () => {
    const tel = `+5700000${n++}`;
    const id = await lead(tel);
    const r = await atribuirAnuncio(db, { cuentaId, identidadHash: `h-${tel}`, conversacionId: 816, anuncio: anuncio() });
    assert.deepEqual(r, { resultado: 'atribuido', leadId: id });
    const f = await filaLead(id);
    assert.equal(f['anuncio_id'], ID_ANUNCIO);
    assert.equal(f['anuncio_titular'], TITULAR);
    assert.equal(f['anuncio_url'], URL_ANUNCIO);
    assert.equal(f['anuncio_tipo_medio'], 'video');
    assert.equal(new Date(f['anuncio_en'] as string).getTime(), EN_S * 1000);
    assert.equal(f['utm_origen'], 'whatsapp', 'el canal es inmutable (009) y no se toca');
    assert.equal(f['utm_campana'], null);
    const a = await auditorias(id);
    assert.equal(a.length, 1);
    assert.deepEqual(Object.keys(a[0]!.despues).sort(), ['anuncioEn', 'anuncioId', 'chatwootConversacionId', 'chatwootMensajeId', 'tipoMedio']);
    const texto = JSON.stringify(a[0]!.despues);
    for (const prohibido of [CLID, tel, 'Lead [EJEMPLO]', TITULAR]) assert.ok(!texto.includes(prohibido), prohibido);
    // Todo el lead: el clic no está en ninguna columna.
    const todo = JSON.stringify((await pg.query(`SELECT * FROM leads WHERE id = $1`, [id])).rows[0]);
    assert.ok(!todo.includes(CLID) && !todo.includes('ctwa'));
  });

  it('primer toque: con un anuncio ya escrito, otro no lo pisa (ya_tenia), no audita, y la base rechaza cambiarlo a mano', async () => {
    const tel = `+5700000${n++}`;
    const id = await lead(tel);
    await atribuirAnuncio(db, { cuentaId, identidadHash: `h-${tel}`, conversacionId: 900, anuncio: anuncio() });
    const otro = anuncio({ id: '555555555', titular: 'Otro anuncio [EJEMPLO]', url: 'https://fb.me/otro', en: (EN_S + 86_400) * 1000 });
    const r = await atribuirAnuncio(db, { cuentaId, identidadHash: `h-${tel}`, conversacionId: 901, anuncio: otro });
    assert.deepEqual(r, { resultado: 'ya_tenia', leadId: id });
    assert.equal((await filaLead(id))['anuncio_id'], ID_ANUNCIO);
    assert.equal((await auditorias(id)).length, 1);
    await assert.rejects(pg.query(`UPDATE leads SET anuncio_id = '555' WHERE id = $1`, [id]), /primer toque/);
    await assert.rejects(pg.query(`UPDATE leads SET anuncio_titular = 'Cambiado' WHERE id = $1`, [id]), /primer toque/);
    await assert.rejects(pg.query(`UPDATE leads SET anuncio_id = NULL, anuncio_en = NULL WHERE id = $1`, [id]), /primer toque/);
    // Lo demás del lead se sigue editando.
    await pg.query(`UPDATE leads SET estado = 'contactado' WHERE id = $1`, [id]);
  });

  it('idempotente: el mismo anuncio dos veces escribe y audita una sola vez', async () => {
    const tel = `+5700000${n++}`;
    const id = await lead(tel);
    const e = { cuentaId, identidadHash: `h-${tel}`, conversacionId: 902, anuncio: anuncio() };
    assert.equal((await atribuirAnuncio(db, e)).resultado, 'atribuido');
    assert.equal((await atribuirAnuncio(db, e)).resultado, 'ya_tenia');
    assert.equal((await auditorias(id)).length, 1);
  });

  it('sin lead de ese teléfono: sin_lead, sin escribir ni auditar nada', async () => {
    const antes = Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM auditoria WHERE accion = $1`, [ACCION_AUDITORIA])).rows[0]!.n);
    const r = await atribuirAnuncio(db, { cuentaId, identidadHash: 'h-+570000009999', conversacionId: 903, anuncio: anuncio() });
    assert.deepEqual(r, { resultado: 'sin_lead', leadId: null });
    assert.equal(Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM auditoria WHERE accion = $1`, [ACCION_AUDITORIA])).rows[0]!.n), antes);
  });

  it('la base rechaza un enlace que no es https, un id con letras y un id sin fecha', async () => {
    const id = await lead(`+5700000${n++}`);
    await assert.rejects(pg.query(`UPDATE leads SET anuncio_id = '1', anuncio_en = now(), anuncio_url = 'javascript:alert(1)' WHERE id = $1`, [id]), /check constraint/i);
    await assert.rejects(pg.query(`UPDATE leads SET anuncio_id = 'abc', anuncio_en = now() WHERE id = $1`, [id]), /check constraint/i);
    await assert.rejects(pg.query(`UPDATE leads SET anuncio_id = '1' WHERE id = $1`, [id]), /check constraint/i);
    await assert.rejects(pg.query(`UPDATE leads SET anuncio_titular = 'Sin id' WHERE id = $1`, [id]), /check constraint/i);
  });


});

// ─────────────────────────────── el servicio ───────────────────────────────

/** Lo que el servicio usa del sincronizador: se suscribe y lee la foto. */
function sincronizadorFalso(conversaciones: ConversacionDerivada[]) {
  const oyentes: ((h: ReadonlySet<string>) => void)[] = [];
  return {
    oyentes,
    conversaciones,
    alCambiar: (o: (h: ReadonlySet<string>) => void) => oyentes.push(o),
    todas: () => conversaciones,
  };
}
function derivada(id: number, hash: string, a: AnuncioDerivado | null): ConversacionDerivada {
  return { ...conversacionNueva({ ...conv816, id }, hash), anuncio: a };
}

/** Lo que escriben los registros de Nest mientras dura la prueba. */
const registros: string[] = [];
const capturador: LoggerService = {
  log: (m: unknown, ...r: unknown[]) => void registros.push([m, ...r].map(String).join(' ')),
  warn: (m: unknown, ...r: unknown[]) => void registros.push([m, ...r].map(String).join(' ')),
  error: (m: unknown, ...r: unknown[]) => void registros.push([m, ...r].map(String).join(' ')),
  debug: (m: unknown, ...r: unknown[]) => void registros.push([m, ...r].map(String).join(' ')),
  verbose: (m: unknown, ...r: unknown[]) => void registros.push([m, ...r].map(String).join(' ')),
};

describe('CRM-ANUNCIO · el servicio que escucha al sincronizador', () => {
  const previo = process.env[INTERRUPTOR_ATRIBUCION_ANUNCIOS];
  beforeEach(() => {
    // Apagado por defecto (A-1): las pruebas del servicio lo encienden; la del interruptor mira cada valor.
    process.env[INTERRUPTOR_ATRIBUCION_ANUNCIOS] = 'encendido';
    registros.length = 0;
    Logger.overrideLogger(capturador);
  });
  afterEach(() => {
    if (previo === undefined) delete process.env[INTERRUPTOR_ATRIBUCION_ANUNCIOS];
    else process.env[INTERRUPTOR_ATRIBUCION_ANUNCIOS] = previo;
    Logger.overrideLogger(false);
  });

  it('entre dos conversaciones de la misma persona gana la del anuncio más antiguo, aunque lleguen al revés', async () => {
    const tel = `+5700000${n++}`;
    const id = await lead(tel);
    const viejo = anuncio({ id: '111111111', titular: 'El primero [EJEMPLO]', en: (EN_S - 86_400) * 1000 });
    const nuevo = anuncio({ id: '222222222', titular: 'El segundo [EJEMPLO]', en: EN_S * 1000 });
    const sinc = sincronizadorFalso([derivada(31, `h-${tel}`, nuevo), derivada(30, `h-${tel}`, viejo)]);
    assert.deepEqual(enOrdenDePrimerToque(sinc.conversaciones as never).map((c: ConversacionDerivada) => c.id), [30, 31]);
    const servicio = new AtribucionAnuncios(db as never, { modoProceso: 'api' } as never, sinc as never);
    servicio.onModuleInit();
    assert.equal(sinc.oyentes.length, 1, 'se suscribe');
    sinc.oyentes[0]!(new Set([`h-${tel}`]));
    await servicio.atribuirPendientes(); // espera la vuelta que puso el aviso
    assert.equal((await filaLead(id))['anuncio_id'], '111111111');
    assert.equal((await auditorias(id)).length, 1);
  });

  it('sin lead todavía: se vuelve a mirar cuando la conversación cambia (y entonces escribe); con tope de intentos', async () => {
    const tel = `+5700000${n++}`;
    const sinc = sincronizadorFalso([derivada(40, `h-${tel}`, anuncio())]);
    const servicio = new AtribucionAnuncios(db as never, { modoProceso: 'api' } as never, sinc as never);
    servicio.onModuleInit();
    assert.deepEqual(await servicio.avisar(new Set([`h-${tel}`])), { atribuidos: 0, yaTenian: 0, sinLead: 1, fallos: 0 });
    const id = await lead(tel); // el agente abre el lead al contestar
    assert.equal((await servicio.avisar(new Set([`h-${tel}`]))).atribuidos, 1);
    assert.equal((await filaLead(id))['anuncio_id'], ID_ANUNCIO);
    // Ya resuelta: no vuelve a la base.
    let consultas = 0;
    const contada = { ...db, query: (...a: Parameters<typeof db.query>) => ((consultas += 1), db.query(...a)), transaccion: db.transaccion };
    const otro = new AtribucionAnuncios(contada as never, { modoProceso: 'api' } as never, sincronizadorFalso([derivada(41, 'h-+570000008888', anuncio())]) as never);
    for (let i = 0; i < INTENTOS_MAXIMOS + 5; i++) await otro.avisar(new Set(['h-+570000008888']));
    // Una consulta de la cuenta (con caché) + 1 SELECT por intento (el UPDATE va por la transacción).
    assert.ok(consultas <= INTENTOS_MAXIMOS + 1, `nunca para siempre: ${consultas} consultas`);
    assert.ok(registros.some(r => r.includes('se deja')), 'lo dice una vez');
  });

  it('A-1: con el freno del servidor («apagado» o un valor raro) no se suscribe (solo el raro avisa); en el worker tampoco; vacía o «encendido» escuchan y cada aviso mira el interruptor', () => {
    const oyentesCon = (valor: string | undefined, modoProceso = 'api') => {
      if (valor === undefined) delete process.env[INTERRUPTOR_ATRIBUCION_ANUNCIOS];
      else process.env[INTERRUPTOR_ATRIBUCION_ANUNCIOS] = valor;
      const sinc = sincronizadorFalso([]);
      new AtribucionAnuncios(db as never, { modoProceso } as never, sinc as never).onModuleInit();
      return sinc.oyentes.length;
    };
    assert.equal(oyentesCon(undefined), 1, 'sin la variable: manda el CRM (escucha; apagado no atribuye)');
    assert.equal(oyentesCon(''), 1, 'vacía: igual');
    assert.equal(oyentesCon('apagado'), 0, 'apagado: freno');
    assert.deepEqual(registros, [], 'sin aviso si no hay un valor raro');
    assert.equal(oyentesCon('quizas'), 0, 'un valor raro: apagado');
    assert.equal(registros.filter(r => r.includes('solo admite')).length, 1, 'el valor raro deja un aviso');
    assert.equal(oyentesCon('encendido', 'worker'), 0, 'el worker no escucha');
    assert.equal(oyentesCon('encendido'), 1, 'solo «encendido» escucha');
    assert.equal(oyentesCon(' Encendido '), 1, 'sin mayúsculas ni espacios de más');
  });

  it('A-2: si la conversación antigua (anuncio A) agotó sus intentos, otra más nueva del mismo teléfono (anuncio B) no la pisa; tras reiniciar, el lead queda con A', async () => {
    const tel = `+5700000${n++}`;
    const a = anuncio({ id: '101010101', titular: 'A, el primero [EJEMPLO]', en: (EN_S - 2 * 86_400) * 1000 });
    const b = anuncio({ id: '202020202', titular: 'B, el segundo [EJEMPLO]', en: EN_S * 1000 });
    const sinc = sincronizadorFalso([derivada(60, `h-${tel}`, a)]);
    const servicio = new AtribucionAnuncios(db as never, { modoProceso: 'api' } as never, sinc as never);
    for (let i = 0; i < INTENTOS_MAXIMOS; i++) assert.equal((await servicio.avisar(new Set([`h-${tel}`]))).sinLead, 1);
    // Ya agotó: A no se vuelve a mirar. Llega la conversación B, y el agente abre el lead.
    sinc.conversaciones.push(derivada(61, `h-${tel}`, b));
    const id = await lead(tel);
    assert.deepEqual(await servicio.avisar(new Set([`h-${tel}`])), { atribuidos: 0, yaTenian: 0, sinLead: 0, fallos: 0 });
    assert.equal((await filaLead(id))['anuncio_id'], null, 'B nunca se escribe: pisaría el primer toque');
    // Al reiniciar (memoria nueva), la primera vuelta vuelve a probar la antigua.
    const reiniciado = new AtribucionAnuncios(db as never, { modoProceso: 'api' } as never, sinc as never);
    assert.equal((await reiniciado.avisar(new Set([`h-${tel}`]))).atribuidos, 1);
    assert.equal((await filaLead(id))['anuncio_id'], '101010101');
    assert.equal((await reiniciado.avisar(new Set([`h-${tel}`]))).atribuidos, 0, 'y no vuelve a escribir');
  });

  it('relleno: la primera vuelta del sincronizador de verdad deja el anuncio en el lead que ya existía; ni el clic ni el teléfono salen en los registros', async () => {
    const tel = '+573000000816';
    const id = await lead(tel);
    const lector = {
      configurado: () => true,
      bandejas: async () => [{ id: 4, name: 'WhatsApp [EJEMPLO]' }],
      todasLasConversaciones: async () => [conv816],
      conversacionesActualizadas: async () => [conv816],
      mensajesDespuesDe: async (_c: number, despues: number) => ({
        mensajes: [mensaje(7134, { forma: 'todo_texto' }), mensaje(7135, { tipo: 1, ref: null, en: EN_S + 13 })].filter(m => m.id > despues),
        completo: true,
      }),
      idDelToken: async () => null,
      cuenta: () => '1',
    };
    const sinc = new SincronizadorChatwoot(lector as never, { modoProceso: 'api' } as never, { hash: (t: string) => `h-${t}` } as never);
    const servicio = new AtribucionAnuncios(db as never, { modoProceso: 'api' } as never, sinc);
    servicio.onModuleInit();
    await sinc.sincronizar();
    await servicio.atribuirPendientes();
    assert.deepEqual(sinc.conversacion(816)?.anuncio, ESPERADO);
    const f = await filaLead(id);
    assert.equal(f['anuncio_id'], ID_ANUNCIO);
    assert.equal(f['anuncio_titular'], TITULAR);
    // Otra vuelta (incremental) y otro arranque: sin efecto.
    await sinc.sincronizar(Date.now() + 20_000);
    await servicio.atribuirPendientes();
    assert.equal((await auditorias(id)).length, 1);
    assert.ok(registros.some(r => r.includes('1 leads con su anuncio')), 'deja la cuenta en el registro');
    const todo = registros.join('\n');
    for (const prohibido of [CLID, tel, '3000000816', 'Hola, quiero']) assert.ok(!todo.includes(prohibido), prohibido);
  });
});

// ─────────────────────────────── la ficha ───────────────────────────────

describe('CRM-ANUNCIO · el origen en la ficha (puro)', () => {
  const delLead = { anuncio_id: ID_ANUNCIO, anuncio_titular: TITULAR, anuncio_url: URL_ANUNCIO, anuncio_tipo_medio: 'video', anuncio_en: new Date(EN_S * 1000) };
  it('primero el del lead; si no, el de la conversación; si no, el de los atributos del agente (sin enlace)', () => {
    const deConversacion = anuncio({ id: '333333333', titular: 'De la conversación [EJEMPLO]' });
    assert.deepEqual(origenDe({ lead: delLead, conversacion: deConversacion, atributos: { anuncio_id: '444' } }), {
      tipo: 'anuncio',
      anuncioId: ID_ANUNCIO,
      titular: TITULAR,
      url: URL_ANUNCIO,
      tipoMedio: 'video',
      fecha: new Date(EN_S * 1000).toISOString(),
      fuente: 'lead',
    });
    const sinAnuncio = { anuncio_id: null, anuncio_titular: null, anuncio_url: null, anuncio_tipo_medio: null, anuncio_en: null };
    assert.equal(origenDe({ lead: sinAnuncio, conversacion: deConversacion, atributos: {} })?.fuente, 'conversacion');
    assert.equal(origenDe({ lead: null, conversacion: deConversacion, atributos: {} })?.anuncioId, '333333333');
    assert.deepEqual(origenDe({ lead: null, conversacion: null, atributos: { anuncio: ` ${TITULAR} `, anuncio_id: 100000000000021 } }), {
      tipo: 'anuncio',
      anuncioId: '100000000000021',
      titular: TITULAR,
      url: null,
      tipoMedio: null,
      fecha: null,
      fuente: 'atributos',
    });
    assert.equal(origenDe({ lead: null, conversacion: null, atributos: { anuncio: 'Sin id [EJEMPLO]' } }), null);
    assert.equal(origenDe({ lead: null, conversacion: null, atributos: { anuncio_id: '<script>' } }), null);
    assert.equal(origenDe({ lead: null, conversacion: null, atributos: null }), null);
    assert.equal(origenDe({ lead: { ...delLead, anuncio_url: 'javascript:alert(1)' }, conversacion: null, atributos: {} })?.url, null, 'el enlace se vuelve a comprobar');
  });
});

describe('CRM-ANUNCIO · el origen en la ficha (GET /api/chatwoot-botones/ficha)', () => {
  let chatwoot: ChatwootFalso;
  let app: INestApplication;
  let base = '';
  let fichaPg: PGlite;
  let cuenta = '';
  /** El anuncio que el sincronizador tiene en memoria para cada conversación. */
  const enMemoria = new Map<number, AnuncioDerivado>();

  /** Con el sellador de la ficha (`h:<tel>`). */
  async function leadFicha(tel: string, conAnuncio: boolean): Promise<string> {
    const id = randomUUID();
    await fichaPg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen, anuncio_id, anuncio_titular, anuncio_url, anuncio_tipo_medio, anuncio_en)
       VALUES ($1,$2,'Lead [EJEMPLO]',$3,$4,'whatsapp','nuevo','whatsapp',$5,$6,$7,$8,$9)`,
      [id, cuenta, tel, sellador.hash(tel), ...(conAnuncio ? [ID_ANUNCIO, TITULAR, URL_ANUNCIO, 'video', new Date(EN_S * 1000).toISOString()] : [null, null, null, null, null])],
    );
    return id;
  }

  before(async () => {
    fichaPg = await baseNueva();
    await aplicar(fichaPg, await migracionesDelMigrador());
    cuenta = await crearCuenta(fichaPg, 300_000);
    await leadFicha('+570000000801', true);
    await leadFicha('+570000000802', false);
    await fichaPg.query(
      `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash) VALUES ($1,$2,'Ana','Ejemplo',$3,$4)`,
      [randomUUID(), cuenta, '+570000000803', sellador.hash('+570000000803')],
    );
    chatwoot = await chatwootFalso();
    // Los mensajes de la conversación traen el referral CON el clic: la ficha los lee (resumen de traspaso) y no debe soltarlo.
    const mensajes = [mensaje(1, { forma: 'objeto' }), mensaje(2, { tipo: 1, ref: null })];
    chatwoot.convs.push(
      { id: 801, inbox_id: 4, status: 'open', telefono: '+570000000801', mensajes },
      { id: 802, inbox_id: 4, status: 'open', telefono: '+570000000802', mensajes, atributos: { anuncio: TITULAR, anuncio_id: ID_ANUNCIO } },
      { id: 803, inbox_id: 4, status: 'open', telefono: '+570000000803', mensajes },
      { id: 804, inbox_id: 4, status: 'open', telefono: '+570000000804' },
    );
    enMemoria.set(803, anuncio({ id: '777777777', titular: 'De la conversación [EJEMPLO]' }));
    enMemoria.set(801, anuncio({ id: '888888888', titular: 'Otro de la conversación [EJEMPLO]' }));
    ({ app, base } = await levantarPanel(fichaPg, chatwoot, null, {}, {
      proveedores: [{ provide: SincronizadorChatwoot, useValue: { conversacion: (id: number) => (enMemoria.has(id) ? { anuncio: enMemoria.get(id) } : undefined) } }],
    }));
  });
  after(async () => {
    await app.close();
    await chatwoot.cerrar();
    await fichaPg.close();
  });
  beforeEach(() => olvidarSesionesChatwoot());

  const ficha = async (conv: number) => {
    const r = await fetch(`${base}/api/chatwoot-botones/ficha?conversacion=${conv}`, { headers: SESION_AGENTE });
    assert.equal(r.status, 200);
    const texto = await r.text();
    return { f: JSON.parse(texto) as any, texto };
  };

  it('lead con anuncio: el del lead (primer toque), aunque la conversación tenga otro; sin el clic en la respuesta', async () => {
    const { f, texto } = await ficha(801);
    assert.deepEqual(f.origen, { tipo: 'anuncio', anuncioId: ID_ANUNCIO, titular: TITULAR, url: URL_ANUNCIO, tipoMedio: 'video', fecha: new Date(EN_S * 1000).toISOString(), fuente: 'lead' });
    assert.ok(!texto.includes(CLID) && !texto.includes('ctwa'), 'el ctwa_clid no sale en la ficha');
  });

  it('lead sin anuncio todavía: el de los atributos del agente; un cliente sin lead: el de su conversación; sin nada: null', async () => {
    assert.equal((await ficha(802)).f.origen.fuente, 'atributos');
    assert.equal((await ficha(802)).f.origen.url, null);
    const { f, texto } = await ficha(803);
    assert.equal(f.persona.tipo, 'cliente');
    assert.equal(f.origen.fuente, 'conversacion');
    assert.equal(f.origen.anuncioId, '777777777');
    assert.ok(!texto.includes(CLID));
    assert.equal((await ficha(804)).f.origen, null);
  });
});
