import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { ConversacionChatwootLeida } from '../src/integraciones/lector-chatwoot';
import { CasosTransparenciaIa } from '../src/modulos/modulo-ia/casos-transparencia-ia';
import { Auditor } from '../src/nucleo/auditor';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * MODULO-IA : `GET /api/ia/trazas` devuelve, además de lo del agente, la persona del CRM de esa conversación
 * (`personaTipo` y `personaId`) para que «Qué hizo el agente» pida su ficha. Se busca por la conversación (ficha, reserva
 * de la agenda de la IA, solicitud de datos) y, si no, por el contacto (hash de su identidad). Solo se devuelve a quien
 * tiene `lead:leer` (lead) o `cliente:leer` (cliente). PostgreSQL de verdad (PGlite); datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let conTodo: string;
let soloIa: string;
let soloClientes: string;
let auditor: Auditor;
let db: ReturnType<typeof baseConTransaccion>;
let conversacion = 5000;

const TRAZAS = { turnos: [], siguiente: null, retencionDias: 30 };
const agente = { pedir: async () => TRAZAS };
const sellador = { hash: (valor: string) => `hash:${valor}` };

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 300000);
  conTodo = await crearUsuario(pg, cuentaId, 'Administradora inventada', ['ADMIN']);
  // Cuentas nuevas (079): solo sus roles de negocio, sin el acceso anterior.
  soloIa = await crearUsuario(pg, cuentaId, 'Persona de IA inventada', ['IA']);
  // Clientes sin Leads: RECEPCIÓN (antes IA + PROFESIONAL; una cuenta, un rol).
  soloClientes = await crearUsuario(pg, cuentaId, 'Recepcionista inventada', ['RECEPCION']);
  db = baseConTransaccion(pg);
  auditor = new Auditor(db as never);
});

after(async () => {
  await pg?.close();
});

beforeEach(() => {
  conversacion += 1;
});

const ctx = (usuario: string) => contextoDe(cuentaId, usuario, 'user', 'Persona inventada');
/**
 * Hoy el rol de plataforma `user` trae `lead:leer` y `cliente:leer`: para probar quién NO los tiene, un rol de
 * plataforma sin permisos propios, y lo que decidan sus roles de negocio (IA: ninguno de los dos; PROFESIONAL:
 * `cliente:leer`).
 */
const ctxSoloNegocio = (usuario: string) => ({ ...ctx(usuario), rol: { nombre: 'user', puede: () => false, codigos: () => [] } }) as never;

function casos(opciones: { foto?: Record<number, string>; chatwoot?: (id: number) => Promise<ConversacionChatwootLeida> } = {}): CasosTransparenciaIa {
  const sincronizador = { conversacion: (id: number) => (opciones.foto?.[id] ? ({ identidadHash: opciones.foto[id] } as never) : undefined) };
  const chatwoot = opciones.chatwoot ? { conversacion: opciones.chatwoot } : null;
  return new CasosTransparenciaIa(agente as never, auditor, db as never, sellador, sincronizador, chatwoot);
}

async function campoDeFicha(tipo: 'lead' | 'cliente', id: string, conv: number, en: string): Promise<void> {
  await pg.query(
    `INSERT INTO ficha_ia_campos (cuenta_id, persona_tipo, persona_id, campo, valor_cifrado, fuente, chatwoot_conversacion_id, actualizado_en)
     VALUES ($1, $2, $3, 'edad', 'cifrado', 'cliente', $4, $5)`,
    [cuentaId, tipo, id, String(conv), en],
  );
}

async function leadConHash(hash: string): Promise<string> {
  const id = await crearLead(pg, cuentaId);
  await pg.query(`UPDATE leads SET telefono_hash = $2 WHERE id = $1`, [id, hash]);
  return id;
}

describe('MODULO-IA · trazas: la persona de la conversación', () => {
  it('por la ficha que escribió el agente en esa conversación: el lead, con lo del agente tal cual', async () => {
    const lead = await crearLead(pg, cuentaId);
    await campoDeFicha('lead', lead, conversacion, '2026-11-15T14:00:00Z');
    const r = await casos().trazas(ctx(conTodo), { chatwootConversacionId: String(conversacion) });
    assert.deepEqual(r, { ...TRAZAS, personaTipo: 'lead', personaId: lead });
  });

  it('por una reserva de la agenda de la IA: el cliente', async () => {
    const cliente = await crearCliente(pg, cuentaId);
    await pg.query(
      `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, cliente_id, idempotencia)
       VALUES ($1, $2, '2026-11-20T14:00:00Z', '2026-11-20T15:00:00Z', 'apartada', $3, $4, $5)`,
      [randomUUID(), cuentaId, String(conversacion), cliente, `prueba-${randomUUID()}`],
    );
    const r = await casos().trazas(ctx(conTodo), { chatwootConversacionId: String(conversacion) });
    assert.equal(r.personaTipo, 'cliente');
    assert.equal(r.personaId, cliente);
  });

  it('por una solicitud de datos; si hay varias ligadas, manda la más reciente', async () => {
    const lead = await crearLead(pg, cuentaId);
    const cliente = await crearCliente(pg, cuentaId);
    await campoDeFicha('lead', lead, conversacion, '2026-11-10T10:00:00Z');
    await pg.query(
      `INSERT INTO solicitudes_datos (id, cuenta_id, tipo, persona_tipo, persona_id, chatwoot_conversacion_id, origen, resumen, recibida_en)
       VALUES ($1, $2, 'no_publicidad', 'cliente', $3, $4, 'agente', 'Pide no recibir publicidad.', '2026-11-12T10:00:00Z')`,
      [randomUUID(), cuentaId, cliente, String(conversacion)],
    );
    const r = await casos().trazas(ctx(conTodo), { chatwootConversacionId: String(conversacion) });
    assert.deepEqual([r.personaTipo, r.personaId], ['cliente', cliente]);
  });

  it('sin nada ligado a la conversación: por el contacto, con el hash de la foto del sincronizador', async () => {
    const lead = await leadConHash(`hash-foto-${conversacion}`);
    const r = await casos({ foto: { [conversacion]: `hash-foto-${conversacion}` } }).trazas(ctx(conTodo), { chatwootConversacionId: String(conversacion) });
    assert.deepEqual([r.personaTipo, r.personaId], ['lead', lead]);
  });

  it('fuera de la foto (una resuelta): lee la conversación en Chatwoot y usa la identidad de su contacto', async () => {
    const lead = await leadConHash(`hash:chatwoot:${conversacion}77`);
    const pedidas: number[] = [];
    const chatwoot = async (id: number) => {
      pedidas.push(id);
      return { id, meta: { sender: { id: Number(`${conversacion}77`), phone_number: null } } } as unknown as ConversacionChatwootLeida;
    };
    const r = await casos({ chatwoot }).trazas(ctx(conTodo), { chatwootConversacionId: String(conversacion) });
    assert.deepEqual(pedidas, [conversacion]);
    assert.deepEqual([r.personaTipo, r.personaId], ['lead', lead]);
  });

  it('si Chatwoot falla, las trazas salen igual, sin persona', async () => {
    const chatwoot = async () => {
      throw new Error('Chatwoot no responde');
    };
    const r = await casos({ chatwoot }).trazas(ctx(conTodo), { chatwootConversacionId: String(conversacion) });
    assert.deepEqual(r, { ...TRAZAS, personaTipo: null, personaId: null });
  });

  it('un lead ya convertido, encontrado por el contacto: su cliente', async () => {
    const cliente = await crearCliente(pg, cuentaId);
    const lead = await crearLead(pg, cuentaId, cliente);
    await pg.query(`UPDATE leads SET telefono_hash = $2 WHERE id = $1`, [lead, `hash-convertido-${conversacion}`]);
    const r = await casos({ foto: { [conversacion]: `hash-convertido-${conversacion}` } }).trazas(ctx(conTodo), { chatwootConversacionId: String(conversacion) });
    assert.deepEqual([r.personaTipo, r.personaId], ['cliente', cliente]);
  });

  it('sin lead:leer ni cliente:leer (solo el rol IA): sin persona, y ni se busca en Chatwoot', async () => {
    const lead = await crearLead(pg, cuentaId);
    await campoDeFicha('lead', lead, conversacion, '2026-11-15T14:00:00Z');
    let leidas = 0;
    const chatwoot = async (id: number) => {
      leidas++;
      return { id } as unknown as ConversacionChatwootLeida;
    };
    const r = await casos({ chatwoot }).trazas(ctxSoloNegocio(soloIa), { chatwootConversacionId: String(conversacion) });
    assert.deepEqual([r.personaTipo, r.personaId], [null, null]);
    assert.equal(leidas, 0);
  });

  it('con cliente:leer y sin lead:leer: ve al cliente, pero no al lead', async () => {
    const lead = await crearLead(pg, cuentaId);
    await campoDeFicha('lead', lead, conversacion, '2026-11-15T14:00:00Z');
    const deLead = await casos().trazas(ctxSoloNegocio(soloClientes), { chatwootConversacionId: String(conversacion) });
    assert.deepEqual([deLead.personaTipo, deLead.personaId], [null, null]);

    conversacion += 1;
    const cliente = await crearCliente(pg, cuentaId);
    await campoDeFicha('cliente', cliente, conversacion, '2026-11-15T14:00:00Z');
    const deCliente = await casos().trazas(ctxSoloNegocio(soloClientes), { chatwootConversacionId: String(conversacion) });
    assert.deepEqual([deCliente.personaTipo, deCliente.personaId], ['cliente', cliente]);
  });

  it('la auditoría de la consulta lleva la persona (su id, nunca sus datos)', async () => {
    const lead = await crearLead(pg, cuentaId);
    await campoDeFicha('lead', lead, conversacion, '2026-11-15T14:00:00Z');
    await casos().trazas(ctx(conTodo), { chatwootConversacionId: String(conversacion) });
    const filas = await auditoriaDe(pg, 'ia_trazas_consultadas');
    const ultima = filas.find(f => JSON.stringify(f.despues).includes(`"${conversacion}"`));
    assert.ok(ultima, 'quedó en la auditoría');
    assert.deepEqual((ultima.despues as { campos: Record<string, unknown> }).campos, {
      chatwootConversacionId: String(conversacion),
      turnos: 0,
      personaTipo: 'lead',
      personaId: lead,
    });
  });
});
