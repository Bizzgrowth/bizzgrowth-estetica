import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { LectorChatwoot, type MensajeChatwootLeido } from '../src/integraciones/lector-chatwoot';
import { minutosMemoriaBusqueda } from '../src/modulos/crm/memoria-busqueda';
import { CasosConversaciones, rangoDeDias } from '../src/modulos/crm/casos-conversaciones';
import {
  acumular,
  autorDe,
  conversacionNueva,
  etapaDe,
  fichaDe,
  percentil,
  tratamientoDe,
} from '../src/modulos/crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { SelladorBusqueda } from '../src/nucleo/cifrador';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearProfesional, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Frente A de la demo: el CRM lee las conversaciones reales
 * de WhatsApp de Chatwoot y las cruza con sus leads y clientes.
 *
 * Chatwoot es un doble HTTP con la forma de v4.17.1 leída del código del
 * contenedor de producción (ConversationFinder, MessageFinder, jbuilders): 25
 * conversaciones por página, `updated_within` sin paginar, `after=` con 100
 * mensajes en orden. Los datos son inventados.
 */

Logger.overrideLogger(false);

const URL_CW = 'http://chatwoot:3000';
const T0 = Date.parse('2026-10-14T15:00:00Z') / 1000;
const AHORA = Date.parse('2026-10-15T15:00:00Z');
const TECNICO = 99;

interface ConvDoble {
  id: number;
  inbox_id: number;
  status: string;
  created_at: number;
  updated_at: number;
  last_activity_at: number;
  labels: string[];
  custom_attributes: Record<string, unknown>;
  meta: { sender: { id: number; phone_number: string | null } };
  mensajes: MensajeChatwootLeido[];
}

let chatwoot: { conversaciones: ConvDoble[]; caido: boolean; llamadas: string[]; ahora: number };
const original = globalThis.fetch;

function msg(id: number, segundos: number, tipo: number, sender: MensajeChatwootLeido['sender'], content: string, privado = false): MensajeChatwootLeido {
  return { id, content, message_type: tipo, private: privado, created_at: T0 + segundos, sender };
}
const CLIENTE = { type: 'contact' };
const BOT = { id: 1, name: 'Agente IA CRM Negocio', type: 'agent_bot' };
const PAOLA = { id: 7, name: 'Paola', available_name: 'Paola', type: 'user' };
const TECNICO_CRM = { id: TECNICO, name: 'CRM (automático)', type: 'user' };

function instalarChatwoot(): void {
  globalThis.fetch = (async (url: string) => {
    const u = new URL(String(url));
    chatwoot.llamadas.push(u.pathname + u.search);
    if (chatwoot.caido) throw new TypeError('fetch failed');
    const json = (cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.pathname === '/api/v1/profile') return json({ id: TECNICO });
    const base = '/api/v1/accounts/1';
    if (u.pathname === `${base}/inboxes`) return json({ payload: [{ id: 1, name: 'WhatsApp CRM' }, { id: 4, name: 'WhatsApp Negocio Ejemplo' }] });
    if (u.pathname === `${base}/conversations`) {
      const dentro = u.searchParams.get('updated_within');
      const ordenadas = [...chatwoot.conversaciones].sort((a, b) => a.created_at - b.created_at);
      const vista = (c: ConvDoble) => ({ ...c, mensajes: undefined });
      if (dentro) {
        const limite = chatwoot.ahora / 1000 - Number(dentro);
        return json({ data: { meta: {}, payload: ordenadas.filter(c => c.updated_at > limite).map(vista) } });
      }
      const pagina = Number(u.searchParams.get('page') ?? '1');
      return json({ data: { meta: {}, payload: ordenadas.slice((pagina - 1) * 25, pagina * 25).map(vista) } });
    }
    const m = /^\/api\/v1\/accounts\/1\/conversations\/(\d+)\/messages$/.exec(u.pathname);
    if (m) {
      const conv = chatwoot.conversaciones.find(c => c.id === Number(m[1]));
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
let leadA: string;
let leadB: string;
let leadSin: string;
let clienteP: string;
const TEL_A = '+573001110001';
const TEL_B = '+573001110002';
const TEL_P = '+573001110004';

async function lead(nombre: string, telefono: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen)
     VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo','whatsapp')`,
    [id, cuentaId, nombre, telefono, sellador.hash(telefono)],
  );
  return id;
}

function escenarioChatwoot(): ConvDoble[] {
  return [
    {
      id: 10, inbox_id: 4, status: 'pending', created_at: T0, updated_at: T0 + 300, last_activity_at: T0 + 300,
      labels: ['agendar-asesoria'],
      custom_attributes: { ficha_crm: `https://crm.ejemplo/panel/leads?ficha=${leadA}`, tipo_contacto: 'Lead' },
      meta: { sender: { id: 501, phone_number: '+573009999999' } },
      mensajes: [
        msg(1001, 0, 0, CLIENTE, 'Hola, quiero info del servicio de ejemplo'),
        msg(1002, 20, 1, BOT, '¡Hola! Bienvenida al negocio…'),
        msg(1003, 25, 1, BOT, 'Agente de IA (sigue atendiendo…): pidió agendar', true),
        msg(1004, 60, 0, CLIENTE, 'quiero agendar una asesoría el sábado'),
        msg(1005, 300, 1, PAOLA, 'Te confirmo la cita por aquí'),
        msg(1006, 301, 2, null, 'Paola se asignó la conversación'),
      ],
    },
    {
      id: 11, inbox_id: 4, status: 'open', created_at: T0 + 3600, updated_at: T0 + 3700, last_activity_at: T0 + 3700,
      labels: [], custom_attributes: {},
      meta: { sender: { id: 502, phone_number: TEL_B } },
      mensajes: [
        msg(1101, 3600, 0, CLIENTE, '¿cuánto cuesta la asesoría?'),
        msg(1102, 3700, 1, TECNICO_CRM, 'Recordatorio de tu cita'),
      ],
    },
    {
      id: 12, inbox_id: 1, status: 'open', created_at: T0 + 100, updated_at: T0 + 200, last_activity_at: T0 + 200,
      labels: [], custom_attributes: {},
      meta: { sender: { id: 503, phone_number: '+573001110003' } },
      mensajes: [msg(1201, 100, 0, CLIENTE, 'hola'), msg(1202, 120, 1, BOT, 'Hola')],
    },
    {
      id: 13, inbox_id: 4, status: 'resolved', created_at: T0 + 7200, updated_at: T0 + 7300, last_activity_at: T0 + 7300,
      labels: [], custom_attributes: {},
      meta: { sender: { id: 504, phone_number: TEL_P } },
      mensajes: [msg(1301, 7200, 0, CLIENTE, 'buenas tardes')],
    },
  ];
}

function armar(config: object = configuracion): { sinc: SincronizadorChatwoot; casos: CasosConversaciones } {
  const db = baseConTransaccion(pg);
  const lector = new LectorChatwoot(config as never);
  const sinc = new SincronizadorChatwoot(lector, config as never, sellador);
  const casos = new CasosConversaciones(db as never, cifradorTransparente as never, new Auditor(db as never), sinc);
  return { sinc, casos };
}

const ctx = () => contextoDe(cuentaId, usuarioId, 'admin', 'Responsable del CRM');

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  usuarioId = await crearUsuario(pg, cuentaId, 'Responsable del CRM');
  leadA = await lead('Ana Lead', TEL_A);
  leadB = await lead('Beatriz Lead', TEL_B);
  leadSin = await lead('Carla Sin Chat', '+573001119999');
  // Más de 20 leads: la lista vieja se quedaba en 20 sin paginar.
  for (let i = 0; i < 22; i++) await lead(`Relleno ${i}`, `+5730022200${String(i).padStart(2, '0')}`);
  clienteP = randomUUID();
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash)
     VALUES ($1,$2,'Paula','Cliente',$3,$4)`,
    [clienteP, cuentaId, TEL_P, sellador.hash(TEL_P)],
  );
  const profesional = await crearProfesional(pg, cuentaId);
  await pg.query(
    `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
     VALUES ($1,$2,$3,$4,'asesoria','Asesoría', now() + interval '2 days', now() + interval '2 days 30 minutes', 'propuesta')`,
    [randomUUID(), cuentaId, clienteP, profesional],
  );
});

after(async () => {
  await pg.close();
});

beforeEach(() => {
  chatwoot = { conversaciones: escenarioChatwoot(), caido: false, llamadas: [], ahora: AHORA };
  process.env.CHATWOOT_BANDEJAS_CRM = '4';
  process.env.CHATWOOT_TOKEN_ENVIO = 'token-envio';
  instalarChatwoot();
});

afterEach(() => {
  globalThis.fetch = original;
  delete process.env.CHATWOOT_BANDEJAS_CRM;
  delete process.env.CHATWOOT_TOKEN_ENVIO;
});

describe('conversaciones · lo que se deriva de un mensaje', () => {
  it('el usuario técnico del CRM no cuenta como asesora; el bot es el agente', () => {
    const tecnicos = new Set([TECNICO]);
    assert.equal(autorDe(msg(1, 0, 1, TECNICO_CRM, 'x'), tecnicos), 'sistema');
    assert.equal(autorDe(msg(2, 0, 1, PAOLA, 'x'), tecnicos), 'asesora');
    assert.equal(autorDe(msg(3, 0, 1, BOT, 'x'), tecnicos), 'agente');
    assert.equal(autorDe(msg(4, 0, 0, CLIENTE, 'x'), tecnicos), 'cliente');
    assert.equal(autorDe(msg(5, 0, 3, null, 'x'), tecnicos), 'sistema');
  });

  it('sumar los mismos mensajes dos veces no cuenta nada dos veces', () => {
    const conv = escenarioChatwoot()[0]!;
    const base = conversacionNueva(conv as never, null);
    const una = acumular(base, conv.mensajes, new Set());
    const dos = acumular(una, conv.mensajes, new Set());
    assert.equal(una.mensajesCliente, 2);
    assert.deepEqual(dos, una);
  });

  it('etapa: la más avanzada entre etiquetas, intenciones y lo que sabe el CRM', () => {
    const vacia = { etiquetas: [], intenciones: [], tratamientos: {} };
    assert.equal(etapaDe(vacia), 'saludo');
    assert.equal(etapaDe({ ...vacia, intenciones: ['saludo', 'acuse'] }), 'saludo');
    assert.equal(etapaDe({ ...vacia, intenciones: ['precio_asesoria'] }), 'informacion');
    assert.equal(etapaDe({ ...vacia, etiquetas: ['agendar-asesoria'] }), 'agendar');
    // la IA agendando y la agenda que sigue una asesora también son «agendar».
    assert.equal(etapaDe({ ...vacia, etiquetas: ['ia-agendando'] }), 'agendar');
    assert.equal(etapaDe({ ...vacia, etiquetas: ['agenda-asesora'] }), 'agendar');
    assert.equal(etapaDe({ ...vacia, intenciones: ['envia_comprobante', 'precio_asesoria'] }), 'pago');
    assert.equal(etapaDe({ ...vacia, intenciones: ['confirma_asistencia'] }), 'cita');
    assert.equal(etapaDe(vacia, 'cita'), 'cita');
    // Nunca retrocede: una señal menor no baja una etapa mayor.
    assert.equal(etapaDe({ ...vacia, intenciones: ['confirma_asistencia'] }, 'pago'), 'cita');
  });

  it('tratamiento: el más nombrado; a igualdad, el último', () => {
    assert.equal(tratamientoDe({}), null);
    assert.equal(tratamientoDe({ paquete: { veces: 1, ultima: 5 }, 'servicio-de-ejemplo': { veces: 2, ultima: 1 } }), 'servicio-de-ejemplo');
    assert.equal(tratamientoDe({ paquete: { veces: 1, ultima: 5 }, 'servicio-de-ejemplo': { veces: 1, ultima: 9 } }), 'servicio-de-ejemplo');
  });

  it('ficha_crm: solo un enlace del panel con un uuid', () => {
    const id = randomUUID();
    assert.deepEqual(fichaDe({ ficha_crm: `https://crm.x/panel/clientes?ficha=${id}` }), { tipo: 'cliente', id });
    assert.equal(fichaDe({ ficha_crm: 'https://crm.x/panel/leads?ficha=no-es-uuid' }), null);
    assert.equal(fichaDe({}), null);
  });

  it('percentil del rango más cercano y días del negocio', () => {
    assert.equal(percentil([], 50), null);
    assert.equal(percentil([30, 10, 20], 50), 20);
    assert.equal(percentil([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
    // 03:00 UTC es todavía el 14 en la zona del negocio.
    assert.deepEqual(rangoDeDias(Date.parse('2026-10-15T03:00:00Z'), 2), ['2026-10-13', '2026-10-14']);
  });
});

describe('conversaciones · leads y clientes con su WhatsApp', () => {
  it('lista TODOS los leads (no 20) y cruza por ficha_crm y por hash del teléfono', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const lista = await casos.leads(ctx());
    assert.equal(lista.items.length, 25);
    assert.equal(lista.sincronizacion.disponible, true);
    assert.deepEqual(lista.sincronizacion.bandejas, [{ id: 4, nombre: 'WhatsApp Negocio Ejemplo' }]);

    const a = lista.items.find(l => l.id === leadA)!.conversacion!;
    assert.equal(a.conversaciones, 1);
    assert.equal(a.etapa, 'agendar');
    assert.equal(a.tratamiento, 'servicio-de-ejemplo');
    assert.equal(a.responde, 'ambos');
    assert.deepEqual(a.asesoras, ['Paola']);
    assert.deepEqual(a.etiquetas, ['agendar-asesoria']);

    // Por hash del teléfono, sin ficha. El recordatorio del usuario técnico no es una respuesta.
    const b = lista.items.find(l => l.id === leadB)!.conversacion!;
    assert.equal(b.responde, 'nadie');
    assert.equal(b.etapa, 'informacion');
    assert.equal(lista.items.find(l => l.id === leadSin)!.conversacion, null);
  });

  it('solo lee las bandejas de CHATWOOT_BANDEJAS_CRM', async () => {
    const { sinc } = armar();
    await sinc.sincronizar(AHORA);
    assert.deepEqual(sinc.todas().map(c => c.id).sort(), [10, 11, 13]);
    process.env.CHATWOOT_BANDEJAS_CRM = '';
    const todas = armar();
    await todas.sinc.sincronizar(AHORA);
    assert.deepEqual(todas.sinc.todas().map(c => c.id).sort(), [10, 11, 12, 13]);
  });

  it('la ficha trae quién respondió, tiempos, notas del agente y queda en la auditoría', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const ficha = await casos.dePersona(ctx(), 'lead', leadA);
    assert.equal(ficha.conversaciones.length, 1);
    const c = ficha.conversaciones[0]!;
    assert.equal(c.id, 10);
    assert.equal(c.bandeja, 'WhatsApp Negocio Ejemplo');
    assert.deepEqual(c.respondieron, [
      { quien: 'agente', nombre: 'Agente de IA', mensajes: 1 },
      { quien: 'asesora', nombre: 'Paola', mensajes: 1 },
    ]);
    assert.equal(c.primeraRespuestaAgenteSeg, 20);
    assert.equal(c.primeraRespuestaAsesoraSeg, 300);
    assert.equal(c.notas.length, 1);
    assert.equal(c.notas[0]!.tipo, 'agente');
    assert.match(c.notas[0]!.texto, /pidió agendar/);
    assert.equal(c.mensajesCliente, 2);
    const auditoria = (await auditoriaDe(pg, 'conversaciones_leidas')).filter(r => r.recurso_id === leadA);
    assert.ok(auditoria.length >= 1);
  });

  it('la cita del CRM pone al cliente en la etapa «cita»', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const resumenes = await casos.resumenesClientes(ctx());
    const p = resumenes.items.find(i => i.id === clienteP);
    assert.equal(p?.conversacion.etapa, 'cita');
    const ficha = await casos.dePersona(ctx(), 'cliente', clienteP);
    assert.equal(ficha.conversaciones[0]!.etapa, 'cita');
  });

  it('otra cuenta del CRM no ve las conversaciones de la cuenta de Chatwoot', async () => {
    const otra = await crearCuenta(pg);
    const otroUsuario = await crearUsuario(pg, otra, 'Otro negocio');
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const tablero = await casos.tablero(contextoDe(otra, otroUsuario, 'admin'), '30', undefined, AHORA);
    assert.equal(tablero.total, 0);
  });

  // producción tenía 2.844 leads y los contadores decían «Todos 1000» y «Nuevos 1000»: salían del
  // largo de la lista, que llega con tope. Los totales se cuentan en la base, sin el tope.
  it('con la lista cortada por el tope, los totales por estado son los de la base', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    await pg.query(`UPDATE leads SET estado = 'perdido' WHERE id = $1`, [leadSin]);
    try {
      const lista = await casos.leads(ctx(), 10);
      assert.equal(lista.items.length, 10);
      assert.deepEqual(lista.totales, { todos: 25, porEstado: { nuevo: 24, en_atencion: 0, convertido: 0, perdido: 1 } });
      // Sin tope (el de producción), la lista y los totales cuadran.
      const entera = await casos.leads(ctx());
      assert.equal(entera.items.length, 25);
      assert.equal(entera.totales?.todos, 25);
      // Otra cuenta no suma.
      const otra = await crearCuenta(pg);
      const otroUsuario = await crearUsuario(pg, otra, 'Otro negocio ');
      assert.equal((await casos.leads(contextoDe(otra, otroUsuario, 'admin'))).totales?.todos, 0);
    } finally {
      await pg.query(`UPDATE leads SET estado = 'nuevo' WHERE id = $1`, [leadSin]);
    }
  });

  it('sin Chatwoot configurado las listas salen igual, sin conversaciones', async () => {
    const { sinc, casos } = armar({ ...configuracion, chatwoot: null });
    await sinc.sincronizar(AHORA);
    const lista = await casos.leads(ctx());
    assert.equal(lista.items.length, 25);
    assert.ok(lista.items.every(l => l.conversacion === null));
    assert.equal(lista.sincronizacion.configurado, false);
    assert.equal(chatwoot.llamadas.length, 0);
  });
});

describe('conversaciones · casi en tiempo real y fallos', () => {
  it('la segunda pasada pide solo lo actualizado y solo los mensajes nuevos', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const version = sinc.estado().version;
    // El agente responde en la conversación 11.
    const c11 = chatwoot.conversaciones.find(c => c.id === 11)!;
    c11.mensajes.push(msg(1103, 3800, 1, BOT, 'La asesoría tiene un valor de…'));
    c11.updated_at = AHORA / 1000 + 10;
    c11.last_activity_at = AHORA / 1000 + 10;
    chatwoot.ahora = AHORA + 15_000;
    chatwoot.llamadas = [];
    await sinc.sincronizar(AHORA + 15_000);

    assert.ok(chatwoot.llamadas.some(l => l.includes('updated_within=')), 'usa updated_within');
    assert.ok(!chatwoot.llamadas.some(l => l.includes('page=')), 'no relee la lista entera');
    assert.deepEqual(chatwoot.llamadas.filter(l => l.includes('/messages')), ['/api/v1/accounts/1/conversations/11/messages?after=1102']);
    assert.equal(sinc.estado().version, version + 1);
    const b = (await casos.leads(ctx())).items.find(l => l.id === leadB)!.conversacion!;
    assert.equal(b.responde, 'agente');
  });

  it('con Chatwoot caído conserva la última foto, anota el error y no sube la versión', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const version = sinc.estado().version;
    chatwoot.caido = true;
    await sinc.sincronizar(AHORA + 15_000);
    const estado = sinc.estado();
    assert.equal(estado.disponible, false);
    assert.match(estado.error ?? '', /fetch failed/);
    assert.equal(estado.version, version);
    const a = (await casos.leads(ctx())).items.find(l => l.id === leadA)!.conversacion;
    assert.equal(a?.etapa, 'agendar');
    // Y se recupera sola en la siguiente pasada.
    chatwoot.caido = false;
    await sinc.sincronizar(AHORA + 30_000);
    assert.equal(sinc.estado().disponible, true);
  });

  it('la pasada completa olvida lo que ya no está en Chatwoot', async () => {
    const { sinc } = armar();
    await sinc.sincronizar(AHORA);
    chatwoot.conversaciones = chatwoot.conversaciones.filter(c => c.id !== 13);
    await sinc.sincronizar(AHORA + 11 * 60_000);
    assert.deepEqual(sinc.todas().map(c => c.id).sort(), [10, 11]);
  });
});

describe('conversaciones · tablero', () => {
  it('cuenta por día, quién responde, tratamiento, etapa, asesora y primera respuesta', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const t = await casos.tablero(ctx(), '7', undefined, AHORA);
    assert.equal(t.total, 3);
    assert.equal(t.porDia.length, 7);
    assert.deepEqual(t.porDia.find(d => d.dia === '2026-10-14'), { dia: '2026-10-14', total: 3, agente: 0, asesora: 0, ambos: 1, nadie: 2 });
    assert.deepEqual(Object.fromEntries(t.porResponde.map(r => [r.responde, r.total])), { agente: 0, asesora: 0, ambos: 1, nadie: 2 });
    assert.deepEqual(t.porTratamiento, [{ tratamiento: null, total: 2 }, { tratamiento: 'servicio-de-ejemplo', total: 1 }]);
    assert.deepEqual(
      t.porEtapa.map(e => [e.etapa, e.total, e.alcanzaron]),
      [['saludo', 0, 3], ['informacion', 1, 3], ['agendar', 1, 2], ['pago', 0, 1], ['cita', 1, 1]],
    );
    assert.deepEqual(t.porAsesora, [{ nombre: 'Paola', conversaciones: 1, mensajes: 1, primeraRespuestaMedianaSeg: 300 }]);
    assert.deepEqual(t.primeraRespuesta.agente, { conversaciones: 1, medianaSeg: 20, p90Seg: 20 });
    const cifra = (codigo: string) => t.cifras.find(c => c.codigo === codigo)?.valor;
    assert.equal(cifra('conversaciones'), 3);
    assert.equal(cifra('respondidas_agente'), 33.3);
    assert.equal(cifra('llegaron_a_agendar'), 66.7);
    assert.ok(t.cifras.every(c => c.formula.length > 20), 'cada cifra lleva su fórmula');
  });

  it('filtra por bandeja y valida los días', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    assert.equal((await casos.tablero(ctx(), '7', '1', AHORA)).total, 0);
    await assert.rejects(casos.tablero(ctx(), '0', undefined, AHORA), /Días inválidos/);
    await assert.rejects(casos.tablero(ctx(), '7', 'x', AHORA), /Línea inválida/);
  });
});

/**
 * T4 del plan «leads y pipeline»: la «Etapa» de la lista de Leads es la del pipeline
 * (`pipeline_posiciones`), en la misma respuesta de `GET /conversaciones/leads`. La visibilidad por equipo se
 * prueba en `pipeline-equipos.test.ts`. Usa leads que ya existen: la lista sigue teniendo 25.
 */
describe('conversaciones · etapa del pipeline en la lista de Leads (T4)', () => {
  it('ADMIN de negocio ve pipeline y etapa con su color; sin posición sale null; quien ve Leads sin pipeline:leer también ve la etapa (un permiso por módulo)', async () => {
    const pipelineId = randomUUID();
    const etapaId = randomUUID();
    await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1, $2, 'Contact center T4', 'contact_center', 'lead')`, [
      pipelineId,
      cuentaId,
    ]);
    await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden, color) VALUES ($1, $2, 'Potencial', 0, '#16a34a')`, [etapaId, pipelineId]);
    await pg.query(`INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, lead_id, etapa_id) VALUES ($1, $2, $3, 'lead', $4, $5)`, [
      randomUUID(),
      pipelineId,
      cuentaId,
      leadSin,
      etapaId,
    ]);
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);

    const admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']));
    const lista = await casos.leads(admin);
    assert.equal(lista.items.length, 25, 'el JOIN no repite ni quita leads');
    assert.deepEqual(lista.items.find(l => l.id === leadSin)!.pipeline, {
      pipelineId,
      pipelineNombre: 'Contact center T4',
      etapaId,
      etapaNombre: 'Potencial',
      color: '#16a34a',
    });
    assert.equal(lista.items.find(l => l.id === leadB)!.pipeline, null, 'sin posición, null');
    // El embudo de Chatwoot sigue viajando aparte: lo usan otras pantallas.
    assert.equal(lista.items.find(l => l.id === leadA)!.conversacion!.etapa, 'agendar');

    // El admin de plataforma (`ctx()`) también lo administra (`RolAdmin` incluye los `pipeline:*`).
    assert.equal((await casos.leads(ctx())).items.find(l => l.id === leadSin)!.pipeline?.etapaNombre, 'Potencial');

    // Quien ve Leads (`lead:leer`) sin `pipeline:leer` ve igual la etapa: es un dato del módulo Leads.
    const sinPipeline = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Persona sin pipeline'));
    const sinPermiso = await casos.leads(sinPipeline);
    assert.equal(sinPermiso.items.length, 25);
    assert.equal(sinPermiso.items.find(l => l.id === leadSin)!.pipeline?.etapaNombre, 'Potencial');
    assert.equal(sinPermiso.items.find(l => l.id === leadB)!.pipeline, null, 'sin posición, null');
  });
});

//*****************************************************************//
//**** la lista de Leads paginada en el servidor ****//
//*****************************************************************//

// con 20.000 leads la lista entera pesaba 3,8 MB y los que quedaban fuera de los 5.000 más
// recientes no se podían buscar (el nombre va cifrado). Ahora el servidor busca, filtra, cuenta y pagina con las reglas
// del panel (`filtrarLeads` de los contratos) y manda 12. Aquí: 25 leads, dos con conversación (B y A).
describe('conversaciones · : lista de Leads paginada en el servidor', () => {
  it('página de 12 con el total, los conteos y los totales de la base; primero lo que se movió en WhatsApp', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const primera = await casos.paginaLeads(ctx(), { pagina: '1' });
    assert.equal(primera.items.length, 12);
    assert.deepEqual([primera.pagina, primera.porPagina, primera.total], [1, 12, 25]);
    assert.deepEqual(primera.conteos, { todos: 25, porEstado: { nuevo: 25, en_atencion: 0, convertido: 0, perdido: 0 } });
    assert.deepEqual(primera.totales, primera.conteos);
    // B escribió después que A; los dos antes que los que no tienen conversación.
    assert.deepEqual(primera.items.slice(0, 2).map(l => l.id), [leadB, leadA]);
    assert.equal(primera.items[0]!.nombre, 'Beatriz Lead', 'la página va descifrada');
    assert.equal(primera.items[0]!.conversacion?.conversaciones, 1);
    const tercera = await casos.paginaLeads(ctx(), { pagina: '3' });
    assert.equal(tercera.items.length, 1);
    // Fuera de rango: la última que existe.
    assert.equal((await casos.paginaLeads(ctx(), { pagina: '99' })).pagina, 3);
    // Sin repetir ni perder a nadie entre páginas.
    const ids = new Set([...primera.items, ...(await casos.paginaLeads(ctx(), { pagina: '2' })).items, ...tercera.items].map(l => l.id));
    assert.equal(ids.size, 25);
    assert.deepEqual(primera.opciones.canales, ['whatsapp']);
    assert.equal(primera.opciones.hayConversaciones, true);
  });

  it('busca en el servidor por nombre sin tildes, por notas y por cifras del celular; un nombre cambiado se busca por el nuevo', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const buscar = async (q: string) => (await casos.paginaLeads(ctx(), { pagina: '1', q })).items.map(l => l.id);
    assert.deepEqual(await buscar('BEATRÍZ'), [leadB]);
    assert.deepEqual(await buscar('1119999'), [leadSin], 'por las cifras del celular');
    assert.deepEqual(await buscar('99'), [], 'menos de 3 cifras no buscan en el celular');
    await pg.query(`UPDATE leads SET notas = 'pregunta por la servicio e' WHERE id = $1`, [leadA]);
    await pg.query(`UPDATE leads SET nombre_cifrado = 'Carla Renombrada' WHERE id = $1`, [leadSin]);
    try {
      assert.deepEqual(await buscar('servicio e'), [leadA], 'lo que escribió el lead');
      // `actualizado_en` cambió: la caché de lo descifrado lo vuelve a leer.
      assert.deepEqual(await buscar('renombrada'), [leadSin]);
      assert.deepEqual(await buscar('carla sin chat'), []);
    } finally {
      await pg.query(`UPDATE leads SET notas = NULL WHERE id = $1`, [leadA]);
      await pg.query(`UPDATE leads SET nombre_cifrado = 'Carla Sin Chat' WHERE id = $1`, [leadSin]);
    }
  });

  it('los conteos de las pestañas llevan los demás filtros; el estado filtra la página; `id` trae a uno solo', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    await pg.query(`UPDATE leads SET estado = 'perdido' WHERE id = $1`, [leadSin]);
    try {
      const perdidos = await casos.paginaLeads(ctx(), { pagina: '1', estado: 'perdido' });
      assert.deepEqual(perdidos.items.map(l => l.id), [leadSin]);
      assert.equal(perdidos.total, 1);
      assert.deepEqual(perdidos.conteos, { todos: 25, porEstado: { nuevo: 24, en_atencion: 0, convertido: 0, perdido: 1 } });
      const otroCanal = await casos.paginaLeads(ctx(), { pagina: '1', canal: 'instagram' });
      assert.deepEqual([otroCanal.total, otroCanal.conteos.todos, otroCanal.totales.todos], [0, 0, 25]);
      const conBusqueda = await casos.paginaLeads(ctx(), { pagina: '1', q: 'lead' });
      assert.deepEqual([conBusqueda.total, conBusqueda.conteos.todos], [2, 2], 'Ana Lead y Beatriz Lead');
      const uno = await casos.paginaLeads(ctx(), { pagina: '1', id: leadA, estado: 'perdido' });
      assert.deepEqual(uno.items.map(l => l.id), [leadA], '`id` no mira los demás filtros');
    } finally {
      await pg.query(`UPDATE leads SET estado = 'nuevo' WHERE id = $1`, [leadSin]);
    }
  });

  it('cupo apartado por la IA sin confirmar: por la conversación o por el lead; uno confirmado o liberado no cuenta', async () => {
    const { sinc, casos } = armar();
    await sinc.sincronizar(AHORA);
    const reservas = [randomUUID(), randomUUID(), randomUUID()];
    const inicio = new Date(AHORA + 3 * 86_400_000);
    const fin = new Date(inicio.getTime() + 1_800_000);
    // B: apartada por su conversación (11), sin lead; A: confirmada; Carla: liberada.
    for (const [i, estado, conversacion, leadId] of [
      [0, 'apartada', '11', null],
      [1, 'confirmada', '10', leadA],
      [2, 'liberada', '999', leadSin],
    ] as const) {
      await pg.query(
        `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, lead_id, idempotencia)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [reservas[i], cuentaId, new Date(inicio.getTime() + i * 3_600_000), new Date(fin.getTime() + i * 3_600_000), estado, conversacion, leadId, `cupo-${reservas[i]}`],
      );
    }
    try {
      const pagina = await casos.paginaLeads(ctx(), { pagina: '1' });
      const cupo = (id: string) => pagina.items.find(l => l.id === id)?.cupoApartado;
      assert.equal(cupo(leadB), true, 'apartada por su conversación');
      assert.equal(cupo(leadA), false, 'confirmada: ya no es un cupo por confirmar');
      assert.equal((await casos.paginaLeads(ctx(), { pagina: '1', id: leadSin })).items[0]?.cupoApartado, false, 'liberada');
      // Por el lead, sin conversación que lo una.
      await pg.query(`UPDATE agenda_ia_reservas SET estado = 'apartada', chatwoot_conversacion_id = '998' WHERE id = $1`, [reservas[2]]);
      assert.equal((await casos.paginaLeads(ctx(), { pagina: '1', id: leadSin })).items[0]?.cupoApartado, true, 'apartada por el lead');
    } finally {
      await pg.query(`DELETE FROM agenda_ia_reservas WHERE id = ANY($1::uuid[])`, [reservas]);
    }
  });

  it('un filtro mal formado es 422; otra cuenta no ve nada', async () => {
    const { casos } = armar();
    await assert.rejects(casos.paginaLeads(ctx(), { pagina: '1', estado: 'archivado' }), ErrorValidacion);
    await assert.rejects(casos.paginaLeads(ctx(), { pagina: '0' }), ErrorValidacion);
    await assert.rejects(casos.paginaLeads(ctx(), { pagina: '1', porPagina: '500' }), ErrorValidacion);
    await assert.rejects(casos.paginaLeads(ctx(), { pagina: '1', q: 'x'.repeat(101) }), ErrorValidacion);
    const otra = await crearCuenta(pg);
    const vacia = await casos.paginaLeads(contextoDe(otra, await crearUsuario(pg, otra, 'Otro negocio '), 'admin'), { pagina: '1' });
    assert.deepEqual([vacia.items.length, vacia.total, vacia.totales.todos], [0, 0, 0]);
  });

  it('sin búsqueda descifra solo la página; con búsqueda, cada lead una sola vez mientras no cambie', async () => {
    let descifrados = 0;
    const cuenta = { ...cifradorTransparente, descifrar: (t: string) => { descifrados += 1; return t; } };
    const db = baseConTransaccion(pg);
    const lector = new LectorChatwoot({ ...configuracion, chatwoot: null } as never);
    const sinc = new SincronizadorChatwoot(lector, { ...configuracion, chatwoot: null } as never, sellador);
    const casos = new CasosConversaciones(db as never, cuenta as never, new Auditor(db as never), sinc);
    await casos.paginaLeads(ctx(), { pagina: '1' });
    assert.equal(descifrados, 24, '12 nombres y 12 teléfonos');
    descifrados = 0;
    await casos.paginaLeads(ctx(), { pagina: '1', q: 'ana' });
    assert.equal(descifrados, 26, 'los 13 que faltaban, nombre y teléfono');
    descifrados = 0;
    await casos.paginaLeads(ctx(), { pagina: '2', q: 'relleno' });
    await casos.paginaLeads(ctx(), { pagina: '1' });
    assert.equal(descifrados, 0, 'todo sale de la caché');

    // La huella de la base: un cambio del lead (o un lead nuevo) se ve en la petición siguiente, con la misma caché.
    await pg.query(`UPDATE leads SET estado = 'perdido' WHERE id = $1`, [leadA]);
    const nuevo = await lead('Daniela Recién Llegada', '+573001118888');
    try {
      assert.deepEqual((await casos.paginaLeads(ctx(), { pagina: '1', estado: 'perdido' })).items.map(l => l.id), [leadA]);
      const conNuevo = await casos.paginaLeads(ctx(), { pagina: '1', q: 'recien' });
      assert.deepEqual([conNuevo.items.map(l => l.id), conNuevo.totales.todos], [[nuevo], 26]);
    } finally {
      await pg.query(`UPDATE leads SET estado = 'nuevo' WHERE id = $1`, [leadA]);
      await pg.query(`DELETE FROM leads WHERE id = $1`, [nuevo]);
    }
  });

  it('un lead borrado sale de lo descifrado en memoria en la primera lectura de la lista, sin esperar los 15 min', async () => {
    const { casos } = armar({ ...configuracion, chatwoot: null });
    const borrable = await lead('Elena Para Borrar', '+573001117777');
    const enMemoria = () => (casos as unknown as { listas: Map<string, { textos: Map<string, { nombre: string }> }> }).listas.get(cuentaId)?.textos;
    try {
      assert.deepEqual((await casos.paginaLeads(ctx(), { pagina: '1', q: 'elena para' })).items.map(l => l.id), [borrable]);
      assert.equal(enMemoria()?.get(borrable)?.nombre, 'Elena Para Borrar', 'la búsqueda la dejó descifrada');
    } finally {
      await pg.query(`DELETE FROM leads WHERE id = $1`, [borrable]);
    }
    await casos.paginaLeads(ctx(), { pagina: '1' });
    assert.equal(enMemoria()?.has(borrable), false, 'sin búsqueda de por medio, ya no está');
    assert.ok((enMemoria()?.size ?? 0) > 0, 'lo de los demás leads se conserva');
  });

  it('con CRM_BUSQUEDA_MEMORIA_MIN=0 la búsqueda funciona igual y no deja nada descifrado; un valor mal escrito deja 15', async () => {
    assert.equal(minutosMemoriaBusqueda({}), 15);
    assert.equal(minutosMemoriaBusqueda({ CRM_BUSQUEDA_MEMORIA_MIN: '30' }), 30);
    assert.equal(minutosMemoriaBusqueda({ CRM_BUSQUEDA_MEMORIA_MIN: '0' }), 0);
    for (const malo of ['-1', '61', '2.5', 'quince']) assert.equal(minutosMemoriaBusqueda({ CRM_BUSQUEDA_MEMORIA_MIN: malo }), 15, malo);
    const { casos } = armar({ ...configuracion, chatwoot: null });
    const enMemoria = () => (casos as unknown as { listas: Map<string, { textos: Map<string, unknown> }> }).listas.get(cuentaId)?.textos;
    const antes = process.env.CRM_BUSQUEDA_MEMORIA_MIN;
    process.env.CRM_BUSQUEDA_MEMORIA_MIN = '0';
    try {
      assert.deepEqual((await casos.paginaLeads(ctx(), { pagina: '1', q: 'BEATRÍZ' })).items.map(l => l.id), [leadB]);
      assert.equal(enMemoria()?.size, 0);
      assert.equal((await casos.paginaLeads(ctx(), { pagina: '1' })).items[0]!.nombre !== '', true, 'la página sigue descifrada');
      assert.equal(enMemoria()?.size, 0);
    } finally {
      if (antes === undefined) delete process.env.CRM_BUSQUEDA_MEMORIA_MIN;
      else process.env.CRM_BUSQUEDA_MEMORIA_MIN = antes;
    }
  });

  it('una etapa nueva del lead cambia la huella: la lista la enseña sin esperar a otra cosa', async () => {
    const { casos } = armar({ ...configuracion, chatwoot: null });
    const antes = await casos.paginaLeads(ctx(), { pagina: '1', id: leadB });
    assert.equal(antes.items[0]!.pipeline, null);
    const pipelineId = randomUUID();
    const etapaId = randomUUID();
    await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1, $2, 'Contact center ', 'contact_center', 'lead')`, [pipelineId, cuentaId]);
    await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden, color) VALUES ($1, $2, 'Interesada', 0, '#2563eb')`, [etapaId, pipelineId]);
    await pg.query(`INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, lead_id, etapa_id) VALUES ($1, $2, $3, 'lead', $4, $5)`, [
      randomUUID(), pipelineId, cuentaId, leadB, etapaId,
    ]);
    try {
      const despues = await casos.paginaLeads(ctx(), { pagina: '1', id: leadB });
      assert.equal(despues.items[0]!.pipeline?.etapaNombre, 'Interesada');
      assert.equal((await casos.paginaLeads(ctx(), { pagina: '1', etapa: etapaId })).total, 1);
    } finally {
      await pg.query(`DELETE FROM pipeline_posiciones WHERE lead_id = $1`, [leadB]);
      await pg.query(`DELETE FROM pipeline_etapas WHERE id = $1`, [etapaId]);
      await pg.query(`DELETE FROM pipelines WHERE id = $1`, [pipelineId]);
    }
  });
});
