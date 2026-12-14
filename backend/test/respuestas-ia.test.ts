import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol, PERMISOS, PERMISO_IA_GESTIONAR, type NombreRol } from '../../contratos/src/index';
import type { MensajeChatwootLeido } from '../src/integraciones/lector-chatwoot';
import { CasosRespuestasIa } from '../src/modulos/agente/casos-respuestas-ia';
import { ControladorRespuestasIa } from '../src/modulos/agente/controlador-respuestas-ia';
import {
  CONVERSACIONES_POR_PAGINA,
  conPersona,
  leerFiltros,
  leerMarca,
  type MensajeConAdjuntos,
  respuestasDelAgente,
} from '../src/modulos/agente/respuestas-ia';
import { conversacionNueva, type ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { GuardiaAcceso, permisosEfectivos } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Respuestas de la IA» y correcciones, contra
 * PostgreSQL real (PGlite) con la migración 034 aplicada, la guardia real y
 * dobles de Chatwoot (ninguna prueba sale a la red).
 *
 * Lo que se fija: qué es una respuesta del agente (y qué no: notas privadas,
 * mensajes de asesoras, plantillas, usuario técnico) y a qué mensaje de la
 * cliente responde; los filtros por día del negocio; marcar, sustituir la marca
 * y atender, con auditoría; 403 sin permiso; y que ningún texto de la
 * conversación queda en la base.
 */

const ARCHIVO_034 = join(process.cwd(), 'sql', '034_correcciones_agente.sql');

//*****************************************************************//
//****  Mensajes de Chatwoot de prueba                          ****//
//*****************************************************************//

let ultimoId = 1000;
const seg = (iso: string) => Math.floor(Date.parse(iso) / 1000);

function cliente(texto: string, iso: string, extra: Partial<MensajeConAdjuntos> = {}): MensajeConAdjuntos {
  return { id: ++ultimoId, content: texto, message_type: 0, private: false, created_at: seg(iso), sender: { id: 77, type: 'contact' }, ...extra };
}
function agente(texto: string, iso: string, extra: Partial<MensajeConAdjuntos> = {}): MensajeConAdjuntos {
  return { id: ++ultimoId, content: texto, message_type: 1, private: false, created_at: seg(iso), sender: { id: 3, type: 'agent_bot', name: 'Agente' }, ...extra };
}
function notaAgente(texto: string, iso: string): MensajeConAdjuntos {
  return agente(texto, iso, { private: true });
}
function asesora(texto: string, iso: string, extra: Partial<MensajeConAdjuntos> = {}): MensajeConAdjuntos {
  return { id: ++ultimoId, content: texto, message_type: 1, private: false, created_at: seg(iso), sender: { id: 12, type: 'user', name: 'Asesora Ejemplo' }, ...extra };
}
function plantilla(texto: string, iso: string): MensajeConAdjuntos {
  return { id: ++ultimoId, content: texto, message_type: 3, private: false, created_at: seg(iso), sender: null };
}
function actividad(texto: string, iso: string): MensajeConAdjuntos {
  return { id: ++ultimoId, content: texto, message_type: 2, private: false, created_at: seg(iso), sender: null };
}

//*****************************************************************//
//****  Reglas puras                                            ****//
//*****************************************************************//

describe('respuestas de la IA · qué es una respuesta del agente', () => {
  it('una tanda de mensajes públicos del agent bot es una respuesta, y responde a la ráfaga del cliente', () => {
    const p1 = cliente('Hola', '2026-10-20T15:00:00Z');
    const p2 = cliente('¿Qué es el toxic glow?', '2026-10-20T15:00:10Z');
    const a1 = agente('No tengo información de ese evento.', '2026-10-20T15:00:20Z');
    const a2 = agente('¿Te ayudo con otra cosa?', '2026-10-20T15:00:21Z');
    const r = respuestasDelAgente([p1, p2, a1, a2]);
    assert.equal(r.length, 1);
    assert.equal(r[0]!.mensajeId, a1.id, 'la clave es el primer mensaje de la respuesta');
    assert.deepEqual(r[0]!.mensajeIds, [a1.id, a2.id]);
    assert.equal(r[0]!.pregunta, 'Hola\n¿Qué es el toxic glow?');
    assert.equal(r[0]!.respuesta, 'No tengo información de ese evento.\n¿Te ayudo con otra cosa?');
    assert.equal(r[0]!.respondidaEn, Date.parse('2026-10-20T15:00:20Z'));
  });

  it('una nota privada del agente NO es una respuesta: queda como «por qué» de la respuesta de su tramo', () => {
    const p = cliente('¿Cuánto cuesta?', '2026-10-20T15:00:00Z');
    const n1 = notaAgente('Marca: precio', '2026-10-20T15:00:05Z');
    const a = agente('Te paso con una asesora para el valor.', '2026-10-20T15:00:06Z');
    const n2 = notaAgente('Resumen para el equipo', '2026-10-20T15:00:07Z');
    const r = respuestasDelAgente([p, n1, a, n2]);
    assert.equal(r.length, 1, 'las notas no abren respuestas');
    assert.deepEqual(r[0]!.mensajeIds, [a.id], 'ni se suman a una');
    assert.deepEqual(r[0]!.notas, ['Marca: precio', 'Resumen para el equipo']);
    assert.equal(respuestasDelAgente([p, n1]).length, 0, 'solo una nota privada: ninguna respuesta');
  });

  it('el mensaje de una asesora, una plantilla y una nota privada de una persona NO son respuestas del agente', () => {
    const r = respuestasDelAgente([
      cliente('Buenas', '2026-10-20T15:00:00Z'),
      asesora('Hola, soy la asesora', '2026-10-20T15:01:00Z'),
      asesora('Nota interna', '2026-10-20T15:01:30Z', { private: true }),
      plantilla('Recordatorio de cita', '2026-10-20T15:02:00Z'),
      // Saliente sin remitente (automatización de Chatwoot): tampoco es del agente.
      { id: ++ultimoId, content: 'Mensaje automático', message_type: 1, private: false, created_at: seg('2026-10-20T15:03:00Z'), sender: null },
    ]);
    assert.deepEqual(r, []);
  });

  it('una persona del equipo o una plantilla cortan la respuesta; una actividad de Chatwoot no', () => {
    const p = cliente('Hola', '2026-10-20T15:00:00Z');
    const a1 = agente('Hola, ¿en qué te ayudo?', '2026-10-20T15:00:05Z');
    const act = actividad('Conversación asignada', '2026-10-20T15:00:06Z');
    const a2 = agente('Tenemos varios tratamientos.', '2026-10-20T15:00:07Z');
    const h = asesora('Te escribo yo', '2026-10-20T15:01:00Z');
    const a3 = agente('Sigo por aquí', '2026-10-20T15:02:00Z');
    const t = plantilla('Plantilla', '2026-10-20T15:03:00Z');
    const a4 = agente('Y aquí', '2026-10-20T15:04:00Z');
    const r = respuestasDelAgente([p, a1, act, a2, h, a3, t, a4]);
    assert.deepEqual(r.map(x => x.mensajeIds), [[a1.id, a2.id], [a3.id], [a4.id]]);
    assert.equal(r[0]!.pregunta, 'Hola');
    assert.equal(r[1]!.pregunta, '', 'tras la asesora, el cliente no ha vuelto a escribir: el agente habla sin pregunta');
  });

  it('cada respuesta empareja con la ráfaga del cliente desde la última vez que alguien le contestó', () => {
    const p1 = cliente('Primera', '2026-10-20T15:00:00Z');
    const a1 = agente('R1', '2026-10-20T15:00:05Z');
    const p2 = cliente('Segunda', '2026-10-20T15:01:00Z');
    const p3 = cliente('Tercera', '2026-10-20T15:01:10Z');
    const a2 = agente('R2', '2026-10-20T15:01:20Z');
    const h = asesora('Persona', '2026-10-20T15:02:00Z');
    const p4 = cliente('Cuarta', '2026-10-20T15:03:00Z');
    const a3 = agente('R3', '2026-10-20T15:03:05Z');
    // Desordenados a propósito: se ordena por id.
    const r = respuestasDelAgente([a3, p4, h, a2, p3, p2, a1, p1]);
    assert.deepEqual(
      r.map(x => [x.pregunta, x.respuesta]),
      [
        ['Primera', 'R1'],
        ['Segunda\nTercera', 'R2'],
        ['Cuarta', 'R3'],
      ],
    );
  });

  it('adjuntos: la nota de voz del agente cuenta, y un adjunto sin texto del cliente se ve como «[adjunto]»', () => {
    const p = cliente('', '2026-10-20T15:00:00Z', { attachments: [{}] });
    const a = agente('', '2026-10-20T15:00:05Z', { attachments: [{}, {}] });
    const r = respuestasDelAgente([p, a]);
    assert.equal(r[0]!.pregunta, '[adjunto]');
    assert.equal(r[0]!.adjuntos, 2);
    assert.equal(r[0]!.respuesta, '');
  });

  it('conPersona: abierta o pospuesta en Chatwoot, o una persona del equipo escribió; si no, solo la IA', () => {
    assert.equal(conPersona({ estado: 'pending', asesoras: {} }), false);
    assert.equal(conPersona({ estado: 'resolved', asesoras: {} }), false);
    assert.equal(conPersona({ estado: 'open', asesoras: {} }), true);
    assert.equal(conPersona({ estado: 'snoozed', asesoras: {} }), true);
    assert.equal(conPersona({ estado: 'resolved', asesoras: { Ana: { mensajes: 2, primera: 1 } } }), true);
    assert.equal(conPersona({ estado: 'pending', asesoras: { Ana: { mensajes: 0, primera: null } } }), false);
  });
});

describe('respuestas de la IA · filtros (días del negocio)', () => {
  it('por defecto, los últimos 7 días del negocio contando hoy (no los de UTC)', () => {
    // 03:00 UTC = 22:00 en la zona del negocio: «hoy» es el 21.
    const f = leerFiltros({}, Date.parse('2026-10-22T03:00:00Z'));
    assert.equal(f.hasta, '2026-10-21');
    assert.equal(f.desde, '2026-10-15');
    assert.equal(f.inicio, Date.parse('2026-10-15T05:00:00Z'));
    assert.equal(f.fin, Date.parse('2026-10-22T04:59:59.999Z'));
    assert.deepEqual([f.persona, f.marca, f.bandeja, f.conversacion, f.cursor], ['todas', 'todas', null, null, null]);
  });

  it('valida todo lo que llega del navegador', () => {
    const ahora = Date.parse('2026-10-22T15:00:00Z');
    const mal = [
      { desde: '2026-02-30' },
      { hasta: '22/10/2026' },
      { desde: '2026-10-21', hasta: '2026-10-20' },
      { desde: '2026-01-01', hasta: '2026-10-20' },
      { persona: 'algunas' },
      { marca: 'si' },
      { bandeja: '0' },
      { conversacion: '12a' },
      { cursor: 'x' },
    ];
    for (const consulta of mal) assert.throws(() => leerFiltros(consulta, ahora), ErrorValidacion, JSON.stringify(consulta));
    const bien = leerFiltros({ desde: '2026-10-20', hasta: '2026-10-20', bandeja: '4', conversacion: '101', persona: 'solo_ia', marca: 'pendientes' }, ahora);
    assert.deepEqual([bien.bandeja, bien.conversacion, bien.persona, bien.marca], [4, 101, 'solo_ia', 'pendientes']);
  });

  it('la marca exige conversación, una categoría de la lista y qué debía decir', () => {
    assert.throws(() => leerMarca({ conversacion: 1, categoria: 'feo', comentario: 'Debía decir otra cosa' }), ErrorValidacion);
    assert.throws(() => leerMarca({ conversacion: 1, categoria: 'tono', comentario: ' a ' }), ErrorValidacion);
    assert.throws(() => leerMarca({ conversacion: 'x', categoria: 'tono', comentario: 'Debía decir otra cosa' }), ErrorValidacion);
    assert.throws(() => leerMarca([]), ErrorValidacion);
    assert.deepEqual(leerMarca({ conversacion: '7', categoria: 'falta_informacion', comentario: '  Que el evento existe  ' }), {
      conversacion: 7,
      categoria: 'falta_informacion',
      comentario: 'Que el evento existe',
    });
  });
});

//*****************************************************************//
//****  Casos de uso contra PGlite con dobles de Chatwoot      ****//
//*****************************************************************//

/** Textos únicos de la conversación: la prueba de minimización los busca en toda la base. */
const PREGUNTA_101 = 'TXTCLIENTE-ZQX ¿tienen el evento toxic glow?';
const RESPUESTA_101 = 'TXTAGENTE-WVY no tengo información de ese evento';
const NOTA_101 = 'TXTNOTA-KJH marca para el equipo';
const PREGUNTA_102 = 'TXTCLIENTE-PLM quiero agendar';
const RESPUESTA_102 = 'TXTAGENTE-RTN te paso con una asesora';
const RESPUESTA_103 = 'TXTAGENTE-BGF hola, soy la asistente';
const TEXTOS_CONVERSACION = [PREGUNTA_101, RESPUESTA_101, NOTA_101, PREGUNTA_102, RESPUESTA_102, RESPUESTA_103, 'TXTCLIENTE', 'TXTAGENTE', 'TXTNOTA'];

let pg: PGlite;
let cuentaChatwoot: string;
let otraCuenta: string;
const mensajes = new Map<number, MensajeConAdjuntos[]>();
let conversaciones: ConversacionDerivada[] = [];
const fallan = new Set<number>();
let lecturas = 0;

/** Ids de la conversación 101: pregunta, respuesta (2 mensajes) y nota. */
const c101 = {
  p: cliente(PREGUNTA_101, '2026-10-20T15:00:00Z'),
  a1: agente(RESPUESTA_101, '2026-10-20T15:01:00Z'),
  nota: notaAgente(NOTA_101, '2026-10-20T15:01:01Z'),
  a2: agente('¿Te ayudo con otra cosa?', '2026-10-20T15:01:02Z'),
};
/** 102: la respuesta es a las 23:31 en la zona del negocio, que en UTC ya es. Después escribe una asesora. */
const c102 = {
  p: cliente(PREGUNTA_102, '2026-10-21T04:30:00Z'),
  a: agente(RESPUESTA_102, '2026-10-21T04:31:00Z'),
  h: asesora('Hola, te atiendo yo', '2026-10-21T13:00:00Z'),
};
/** 103: otra bandeja en la zona del negocio, el agente habla primero. */
const c103 = { a: agente(RESPUESTA_103, '2026-10-21T15:00:00Z') };

function derivada(id: number, bandejaId: number, estado: string, creada: string, ultima: string, extra: Partial<ConversacionDerivada> = {}): ConversacionDerivada {
  const base = conversacionNueva({ id, inbox_id: bandejaId, status: estado, created_at: seg(creada), last_activity_at: seg(ultima) }, null);
  return { ...base, mensajesAgente: 1, ...extra };
}

function conversacionesBase(): ConversacionDerivada[] {
  return [
    derivada(101, 4, 'pending', '2026-10-20T15:00:00Z', '2026-10-20T15:01:02Z'),
    derivada(102, 4, 'open', '2026-10-21T04:30:00Z', '2026-10-21T13:00:00Z', { asesoras: { 'Asesora Ejemplo': { mensajes: 1, primera: 1 } } }),
    derivada(103, 7, 'pending', '2026-10-21T15:00:00Z', '2026-10-21T15:00:00Z'),
    // Sin respuestas del agente: no es candidata aunque esté en el rango.
    derivada(104, 4, 'open', '2026-10-20T16:00:00Z', '2026-10-20T16:05:00Z', { mensajesAgente: 0 }),
  ];
}

const sincronizador = {
  estado: () => ({
    configurado: true,
    disponible: true,
    ultimaSincronizacion: '2026-10-22T15:00:00.000Z',
    version: 1,
    conversaciones: conversaciones.length,
    bandejas: [
      { id: 4, nombre: 'WhatsApp [EJEMPLO]' },
      { id: 7, nombre: 'Web [EJEMPLO]' },
    ],
    error: null,
    cuentaChatwoot: '1',
  }),
  todas: () => conversaciones,
  nombreBandeja: (id: number) => (id === 4 ? 'WhatsApp [EJEMPLO]' : id === 7 ? 'Web [EJEMPLO]' : `Bandeja ${id}`),
};

const lector = {
  configurado: () => true,
  mensajesDespuesDe: async (conversacion: number, despuesDe: number): Promise<{ mensajes: MensajeChatwootLeido[]; completo: boolean }> => {
    lecturas += 1;
    if (fallan.has(conversacion)) throw new Error('Chatwoot respondió 500');
    return { mensajes: (mensajes.get(conversacion) ?? []).filter(m => m.id > despuesDe), completo: true };
  },
};

const db = () => baseConTransaccion(pg);
/** 31B: la búsqueda por cliente tiene su prueba (`respuestas-ia-informe-busqueda.test.ts`); aquí no se busca. */
const sinBuscador = {
  buscar: () => {
    throw new Error('Esta prueba no busca por cliente.');
  },
};
const casos = () => new CasosRespuestasIa(db() as never, new Auditor(db() as never), sincronizador as never, lector as never, sinBuscador as never);

async function persona(cuentaId: string, rol: string | null) {
  const id = await crearUsuario(pg, cuentaId, rol ? `${rol} [EJEMPLO]` : 'Sin rol [EJEMPLO]', rol ? [rol] : []);
  return contextoDe(cuentaId, id);
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  // La cuenta de Chatwoot es la primera activa (misma regla que CasosConversaciones).
  cuentaChatwoot = await crearCuenta(pg);
  otraCuenta = await crearCuenta(pg);
  mensajes.set(101, [c101.p, c101.a1, c101.nota, c101.a2]);
  mensajes.set(102, [c102.p, c102.a, c102.h]);
  mensajes.set(103, [c103.a]);
  mensajes.set(104, [asesora('Solo personas', '2026-10-20T16:05:00Z')]);
  conversaciones = conversacionesBase();
});

after(async () => {
  await pg.close();
});

async function contar(sql: string, params: unknown[] = []): Promise<number> {
  return Number((await pg.query<{ n: number }>(sql, params)).rows[0]?.n ?? 0);
}

describe('respuestas de la IA · lista', () => {
  it('el día se cuenta en la zona del negocio: la respuesta de las 23:31 (04:31 UTC del 21) cae el 20', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    const dia20 = await casos().listar(ctx, { desde: '2026-10-20', hasta: '2026-10-20' });
    assert.deepEqual(dia20.items.map(i => [i.conversacion, i.mensajeId]).sort(), [[101, c101.a1.id], [102, c102.a.id]].sort());
    const dia21 = await casos().listar(ctx, { desde: '2026-10-21', hasta: '2026-10-21' });
    assert.deepEqual(dia21.items.map(i => i.mensajeId), [c103.a.id], 'la de 102 no se cuela en el 21 (sería el caso si se filtrara en UTC)');
  });

  it('de una conversación de varios días solo salen las respuestas del rango, ni las de antes ni las de después', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    const p19 = cliente('Pregunta del 19', '2026-10-19T15:00:00Z');
    const d19 = agente('Respuesta del 19', '2026-10-19T15:00:10Z');
    const p20 = cliente('Pregunta del 20', '2026-10-20T15:00:00Z');
    const d20 = agente('Respuesta del 20', '2026-10-20T15:00:10Z');
    const p22 = cliente('Pregunta del 22', '2026-10-22T15:00:00Z');
    const d22 = agente('Respuesta del 22', '2026-10-22T15:00:10Z');
    mensajes.set(600, [p19, d19, p20, d20, p22, d22]);
    conversaciones = [...conversacionesBase(), derivada(600, 4, 'pending', '2026-10-19T15:00:00Z', '2026-10-22T15:00:10Z')];
    try {
      const pagina = await casos().listar(ctx, { desde: '2026-10-20', hasta: '2026-10-20', conversacion: '600' });
      assert.deepEqual(pagina.items.map(i => i.mensajeId), [d20.id]);
    } finally {
      conversaciones = conversacionesBase();
      mensajes.delete(600);
    }
  });

  it('cada respuesta trae su pregunta, sus notas, la bandeja y si la conversación ya la tiene una persona', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    const { items, conversacionesEnRango, conversacionesLeidas, siguiente } = await casos().listar(ctx, { desde: '2026-10-20', hasta: '2026-10-21' });
    assert.equal(conversacionesEnRango, 3, 'la 104 no tiene respuestas del agente');
    assert.equal(conversacionesLeidas, 3);
    assert.equal(siguiente, null);
    const r101 = items.find(i => i.conversacion === 101)!;
    assert.equal(r101.pregunta, PREGUNTA_101);
    assert.equal(r101.respuesta, `${RESPUESTA_101}\n¿Te ayudo con otra cosa?`);
    assert.deepEqual(r101.notas, [NOTA_101]);
    assert.equal(r101.bandeja, 'WhatsApp [EJEMPLO]');
    assert.equal(r101.conPersona, false);
    assert.equal(r101.marca, null);
    assert.equal(items.find(i => i.conversacion === 102)!.conPersona, true);
    assert.equal(items.find(i => i.conversacion === 103)!.pregunta, '');
  });

  it('filtra por bandeja, conversación y si la IA ya la pasó a una persona', async () => {
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    const rango = { desde: '2026-10-20', hasta: '2026-10-21' };
    const ids = async (extra: Record<string, string>) => (await casos().listar(ctx, { ...rango, ...extra })).items.map(i => i.conversacion).sort();
    assert.deepEqual(await ids({ bandeja: '7' }), [103]);
    assert.deepEqual(await ids({ conversacion: '101' }), [101]);
    assert.deepEqual(await ids({ persona: 'con_persona' }), [102]);
    assert.deepEqual(await ids({ persona: 'solo_ia' }), [101, 103]);
  });

  it('la consulta queda en la auditoría (quién y qué filtros), sin texto', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    await casos().listar(ctx, { desde: '2026-10-20', hasta: '2026-10-20', bandeja: '4' });
    const traza = (await pg.query<{ actor_id: string; despues: Record<string, unknown> }>(
      `SELECT actor_id, despues FROM auditoria WHERE accion = 'respuestas_ia_leidas' AND actor_id = $1`,
      [ctx.actor.id],
    )).rows;
    assert.equal(traza.length, 1);
    assert.equal(traza[0]!.despues['bandeja'], 4);
    assert.deepEqual(traza[0]!.despues['conversaciones'], [102, 101]);
  });

  it('pagina por conversaciones: sin repetir ni saltarse ninguna', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    const total = CONVERSACIONES_POR_PAGINA + 2;
    const extra: ConversacionDerivada[] = [];
    for (let i = 0; i < total; i++) {
      const id = 500 + i;
      const minuto = String(i).padStart(2, '0');
      extra.push(derivada(id, 4, 'pending', `2026-10-15T15:${minuto}:00Z`, `2026-10-15T15:${minuto}:30Z`));
      mensajes.set(id, [cliente(`p${id}`, `2026-10-15T15:${minuto}:00Z`), agente(`r${id}`, `2026-10-15T15:${minuto}:10Z`)]);
    }
    conversaciones = [...conversacionesBase(), ...extra];
    try {
      const primera = await casos().listar(ctx, { desde: '2026-10-15', hasta: '2026-10-15' });
      assert.equal(primera.conversacionesEnRango, total);
      assert.equal(primera.items.length, CONVERSACIONES_POR_PAGINA);
      assert.ok(primera.siguiente);
      assert.equal(primera.items[0]!.conversacion, 500 + total - 1, 'la de actividad más reciente primero');
      const segunda = await casos().listar(ctx, { desde: '2026-10-15', hasta: '2026-10-15', cursor: primera.siguiente });
      assert.equal(segunda.siguiente, null);
      const vistas = [...primera.items, ...segunda.items].map(i => i.conversacion);
      assert.equal(new Set(vistas).size, total);
    } finally {
      conversaciones = conversacionesBase();
    }
  });

  it('si Chatwoot falla con una conversación, se cuenta y las demás se ven', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    fallan.add(101);
    try {
      const pagina = await casos().listar(ctx, { desde: '2026-10-20', hasta: '2026-10-20' });
      assert.equal(pagina.conversacionesConError, 1);
      assert.deepEqual(pagina.items.map(i => i.conversacion), [102]);
    } finally {
      fallan.delete(101);
    }
  });

  it('otra cuenta del CRM no ve conversaciones de Chatwoot ni puede marcarlas', async () => {
    const ctx = await persona(otraCuenta, 'ADMIN');
    const antes = lecturas;
    const pagina = await casos().listar(ctx, { desde: '2026-10-20', hasta: '2026-10-21' });
    assert.deepEqual(pagina.items, []);
    assert.equal(lecturas, antes, 'ni siquiera se lee Chatwoot');
    await assert.rejects(
      casos().marcar(ctx, String(c101.a1.id), { conversacion: 101, categoria: 'tono', comentario: 'Más cercano' }),
      ErrorNoEncontrado,
    );
  });
});

describe('respuestas de la IA · marcar, sustituir y atender', () => {
  it('marcar guarda una marca con categoría y comentario, y la auditoría', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    const marca = await casos().marcar(ctx, String(c101.a1.id), {
      conversacion: 101,
      categoria: 'falta_informacion',
      comentario: 'Debía decir que el evento existe y que se pregunta en recepción',
    });
    assert.equal(marca.categoria, 'falta_informacion');
    assert.equal(marca.marcadaPor, 'IA [EJEMPLO]');
    assert.equal(marca.atendidaEn, null);
    const fila = (await pg.query<{ chatwoot_conversacion_id: number; chatwoot_bandeja_id: number; respondida_en: Date }>(
      `SELECT chatwoot_conversacion_id, chatwoot_bandeja_id, respondida_en FROM correcciones_agente WHERE chatwoot_mensaje_id = $1`,
      [c101.a1.id],
    )).rows;
    assert.equal(fila.length, 1);
    assert.equal(Number(fila[0]!.chatwoot_conversacion_id), 101);
    assert.equal(Number(fila[0]!.chatwoot_bandeja_id), 4);
    assert.equal(new Date(fila[0]!.respondida_en).toISOString(), '2026-10-20T15:01:00.000Z', 'la hora sale de Chatwoot, no del navegador');
    const traza = (await auditoriaDe(pg, 'respuesta_ia_marcada')).filter(t => t.recurso_id === marca.id);
    assert.equal(traza.length, 1);
    assert.equal(traza[0]!.actor_id, ctx.actor.id);
    assert.equal(traza[0]!.despues.categoria, 'falta_informacion');
    assert.equal(traza[0]!.antes, null);

    const lista = await casos().listar(ctx, { desde: '2026-10-20', hasta: '2026-10-20', marca: 'marcadas' });
    assert.deepEqual(lista.items.map(i => i.mensajeId), [c101.a1.id]);
    assert.equal(lista.items[0]!.marca?.id, marca.id);
    const sinMarcar = await casos().listar(ctx, { desde: '2026-10-20', hasta: '2026-10-20', marca: 'sin_marcar' });
    assert.deepEqual(sinMarcar.items.map(i => i.mensajeId), [c102.a.id]);
  });

  it('volver a marcar la misma respuesta la sustituye (una sola marca) y la auditoría guarda la anterior', async () => {
    const asesoraCtx = await persona(cuentaChatwoot, 'IA');
    const supervisora = await persona(cuentaChatwoot, 'SUPERVISOR');
    const primera = await casos().marcar(asesoraCtx, String(c102.a.id), { conversacion: 102, categoria: 'tono', comentario: 'Más cercano, sin tecnicismos' });
    // Atendida antes de volver a marcar: la nueva marca la deja otra vez pendiente.
    await casos().atender(supervisora, primera.id);
    const segunda = await casos().marcar(supervisora, String(c102.a.id), { conversacion: 102, categoria: 'otro', comentario: 'Debía ofrecer la asesoría' });
    assert.equal(segunda.id, primera.id, 'es la misma marca');
    assert.equal(segunda.categoria, 'otro');
    assert.equal(segunda.marcadaPor, 'SUPERVISOR [EJEMPLO]');
    assert.equal(segunda.atendidaEn, null, 'una marca nueva vuelve a la cola');
    assert.equal(await contar(`SELECT count(*)::int AS n FROM correcciones_agente WHERE chatwoot_mensaje_id = $1`, [c102.a.id]), 1);
    const traza = (await auditoriaDe(pg, 'respuesta_ia_remarcada')).filter(t => t.recurso_id === primera.id);
    assert.equal(traza.length, 1);
    assert.equal(traza[0]!.antes.categoria, 'tono');
    assert.equal(traza[0]!.antes.comentario, 'Más cercano, sin tecnicismos');
    assert.ok(traza[0]!.antes.atendidaEn, 'la anterior estaba atendida');
    assert.equal(traza[0]!.despues.categoria, 'otro');
    assert.equal(traza[0]!.despues.atendidaEn, null);
  });

  it('dos marcas a la vez sobre la misma respuesta no duplican: queda una', async () => {
    const a = await persona(cuentaChatwoot, 'IA');
    const b = await persona(cuentaChatwoot, 'IA');
    await Promise.all([
      casos().marcar(a, String(c103.a.id), { conversacion: 103, categoria: 'tono', comentario: 'Saludo más cálido' }),
      casos().marcar(b, String(c103.a.id), { conversacion: 103, categoria: 'otro', comentario: 'Presentarse como asistente' }),
    ]);
    assert.equal(await contar(`SELECT count(*)::int AS n FROM correcciones_agente WHERE chatwoot_mensaje_id = $1`, [c103.a.id]), 1);
  });

  it('solo se marca el primer mensaje de una respuesta del agente de esa conversación', async () => {
    const ctx = await persona(cuentaChatwoot, 'IA');
    const cuerpo = { conversacion: 101, categoria: 'tono', comentario: 'Otra cosa' };
    for (const id of [c101.p.id, c101.nota.id, c101.a2.id, c102.a.id]) {
      await assert.rejects(casos().marcar(ctx, String(id), cuerpo), ErrorNoEncontrado, `mensaje ${id}`);
    }
    await assert.rejects(casos().marcar(ctx, String(c101.a1.id), { ...cuerpo, conversacion: 999 }), ErrorNoEncontrado, 'conversación que el CRM no lee');
    await assert.rejects(casos().marcar(ctx, 'abc', cuerpo), ErrorValidacion);
  });

  it('atender deja quién y cuándo, con auditoría; repetirlo no cambia nada; la cola la quita de pendientes', async () => {
    const asesoraCtx = await persona(cuentaChatwoot, 'IA');
    const supervisora = await persona(cuentaChatwoot, 'SUPERVISOR');
    const pendientesAntes = await casos().correcciones(asesoraCtx, 'pendientes');
    const marca = pendientesAntes.items.find(c => c.mensajeId === c101.a1.id);
    assert.ok(marca, 'la marca de 101 está en la cola');
    assert.equal(marca.conversacion, 101);
    assert.equal(marca.bandeja, 'WhatsApp [EJEMPLO]');
    assert.equal(pendientesAntes.pendientes, pendientesAntes.items.length);

    await assert.rejects(casos().atender(await persona(cuentaChatwoot, 'ASESOR'), marca.id), ErrorProhibido, 'sin ia:gestionar no se atiende');
    const atendida = await casos().atender(supervisora, marca.id);
    assert.equal(atendida.atendidaPor, 'SUPERVISOR [EJEMPLO]');
    assert.ok(atendida.atendidaEn);
    const otra = await casos().atender(supervisora, marca.id);
    assert.equal(otra.atendidaEn, atendida.atendidaEn, 'idempotente');
    const traza = (await auditoriaDe(pg, 'correccion_ia_atendida')).filter(t => t.recurso_id === marca.id);
    assert.equal(traza.length, 1, 'la segunda vez no audita nada nuevo');
    assert.equal(traza[0]!.actor_id, supervisora.actor.id);
    assert.equal(traza[0]!.antes.atendidaEn, null);

    assert.equal((await casos().correcciones(supervisora, 'pendientes')).items.some(c => c.id === marca.id), false);
    assert.equal((await casos().correcciones(supervisora, 'atendidas')).items.some(c => c.id === marca.id), true);
    await assert.rejects(casos().atender(supervisora, randomUUID()), ErrorNoEncontrado);
    await assert.rejects(casos().correcciones(supervisora, 'raras'), ErrorValidacion);
  });

  it('la cola y las marcas son de la cuenta: otra cuenta no las ve ni las atiende', async () => {
    const ctx = await persona(otraCuenta, 'ADMIN');
    assert.deepEqual((await casos().correcciones(ctx, 'todas')).items, []);
    const propia = (await casos().correcciones(await persona(cuentaChatwoot, 'ADMIN'), 'todas')).items[0];
    assert.ok(propia);
    await assert.rejects(casos().atender(ctx, propia.id), ErrorNoEncontrado);
  });

  it('las respuestas de una conversación traen su marca (lo que abre la cola), con la consulta auditada', async () => {
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    const detalle = await casos().conversacion(ctx, '101');
    assert.deepEqual(detalle.items.map(i => i.mensajeId), [c101.a1.id]);
    assert.equal(detalle.items[0]!.marca?.categoria, 'falta_informacion');
    assert.equal(detalle.cuentaChatwoot, '1');
    const traza = (await pg.query<{ despues: Record<string, unknown> }>(
      `SELECT despues FROM auditoria WHERE accion = 'respuestas_ia_leidas' AND recurso = 'conversacion_chatwoot' AND actor_id = $1`,
      [ctx.actor.id],
    )).rows;
    assert.deepEqual(traza.map(t => t.despues['conversacion']), [101]);
    await assert.rejects(casos().conversacion(ctx, '999'), ErrorNoEncontrado);
  });

  it('ningún texto de la conversación queda en la base (ni en las marcas ni en la auditoría)', async () => {
    const tablas = (await pg.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows;
    assert.ok(tablas.some(t => t.tablename === 'correcciones_agente'));
    assert.ok(await contar(`SELECT count(*)::int AS n FROM correcciones_agente`) >= 3, 'hay marcas que revisar');
    assert.ok(await contar(`SELECT count(*)::int AS n FROM auditoria WHERE accion LIKE 'respuesta%' OR accion LIKE 'correccion%'`) >= 5);
    let volcado = '';
    for (const { tablename } of tablas) {
      const filas = await pg.query<{ fila: string }>(`SELECT row_to_json(t)::text AS fila FROM "${tablename}" t`);
      volcado += filas.rows.map(f => f.fila).join('\n');
    }
    for (const texto of TEXTOS_CONVERSACION) assert.equal(volcado.includes(texto), false, `«${texto}» está en la base`);
  });
});

//*****************************************************************//
//****  Permisos: guardia real y matriz de la 034               ****//
//*****************************************************************//

type Manejador = Exclude<keyof ControladorRespuestasIa, 'casos'>;
const LEER: Manejador[] = ['listar', 'conversacion', 'correcciones', 'buscar', 'informe', 'informeCsv'];
const MARCAR: Manejador[] = ['marcar'];
const ATENDER: Manejador[] = ['atender'];
const TODOS: Manejador[] = [...LEER, ...MARCAR, ...ATENDER];

function guardia(usuarioId: string, rol: NombreRol = 'user'): GuardiaAcceso {
  const tokens = { leerAcceso: () => ({ sub: usuarioId, rol }) };
  return new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
}

function peticionA(manejador: Manejador, cuentaId?: string) {
  const peticion = {
    method: 'POST',
    header: (nombre: string) => (nombre === 'authorization' ? 'Bearer token' : nombre === 'x-cuenta-id' ? cuentaId : undefined),
  };
  return {
    getHandler: () => ControladorRespuestasIa.prototype[manejador],
    getClass: () => ControladorRespuestasIa,
    switchToHttp: () => ({ getRequest: () => peticion }),
  } as never;
}

async function pasa(usuarioId: string, manejador: Manejador, rol: NombreRol = 'user', cuentaId?: string): Promise<boolean> {
  try {
    return await guardia(usuarioId, rol).canActivate(peticionA(manejador, cuentaId));
  } catch (error) {
    if (error instanceof ErrorProhibido) return false;
    throw error;
  }
}

describe('respuestas de la IA · permisos (un solo permiso del módulo IA, migración 074)', () => {
  it('cada ruta del panel lleva `ia:gestionar` y ninguna es pública', () => {
    for (const manejador of TODOS) {
      assert.equal(Reflect.getMetadata(PERMISO, ControladorRespuestasIa.prototype[manejador]), PERMISO_IA_GESTIONAR, manejador);
      assert.equal(Reflect.getMetadata(PUBLICO, ControladorRespuestasIa.prototype[manejador]), undefined, manejador);
    }
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorRespuestasIa), undefined);
    assert.ok((PERMISOS as readonly string[]).includes(PERMISO_IA_GESTIONAR));
  });

  it('ADMIN, SUPERVISOR e IA de negocio pasan todo (ver, marcar y atender)', async () => {
    for (const rol of ['ADMIN', 'SUPERVISOR', 'IA']) {
      const id = (await persona(cuentaChatwoot, rol)).actor.id;
      for (const m of TODOS) assert.equal(await pasa(id, m), true, `${rol} ${m}`);
    }
  });

  it('ASESOR y AUDITORÍA (que antes veían), PROFESIONAL, RECEPCIÓN y quien no tiene rol de negocio: 403 en todo', async () => {
    for (const rol of ['ASESOR', 'AUDITORIA', 'PROFESIONAL', 'RECEPCION', null]) {
      const id = (await persona(cuentaChatwoot, rol)).actor.id;
      for (const m of TODOS) assert.equal(await pasa(id, m), false, `${rol ?? 'sin rol'} ${m}`);
    }
  });

  it('el caso de uso también lo comprueba: sin permiso, 403 antes de leer Chatwoot o la base', async () => {
    const antes = lecturas;
    const marca = (await casos().correcciones(await persona(cuentaChatwoot, 'IA'), 'todas')).items[0];
    assert.ok(marca);
    for (const rol of [null, 'ASESOR', 'AUDITORIA']) {
      const ctx = await persona(cuentaChatwoot, rol);
      await assert.rejects(casos().listar(ctx, {}), ErrorProhibido, String(rol));
      await assert.rejects(casos().conversacion(ctx, '101'), ErrorProhibido, String(rol));
      await assert.rejects(casos().correcciones(ctx, 'pendientes'), ErrorProhibido, String(rol));
      await assert.rejects(casos().marcar(ctx, String(c101.a1.id), { conversacion: 101, categoria: 'tono', comentario: 'Otra cosa' }), ErrorProhibido, String(rol));
      await assert.rejects(casos().atender(ctx, marca.id), ErrorProhibido, String(rol));
    }
    assert.equal(lecturas, antes, 'no se leyó Chatwoot');
  });

  it('/sesion/yo y la guardia dicen lo mismo, y la plataforma admin/owner tiene ia:gestionar', async () => {
    for (const rolNegocio of ['ADMIN', 'SUPERVISOR', 'IA', 'ASESOR', 'AUDITORIA']) {
      const id = (await persona(cuentaChatwoot, rolNegocio)).actor.id;
      const yo = new Set<string>(await permisosEfectivos(comoBaseDatos(pg) as never, id, FabricaRol.desde('user')));
      for (const m of TODOS) {
        const permiso = Reflect.getMetadata(PERMISO, ControladorRespuestasIa.prototype[m]) as string;
        assert.equal(await pasa(id, m), yo.has(permiso), `${rolNegocio} ${m} (${permiso})`);
      }
    }
    for (const rol of ['admin', 'owner'] as const) {
      const id = randomUUID();
      await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', $4, NULL)`, [
        id,
        rol,
        `${id}@prueba.co`,
        rol,
      ]);
      assert.ok(FabricaRol.desde(rol).puede(PERMISO_IA_GESTIONAR), rol);
      for (const m of TODOS) assert.equal(await pasa(id, m, rol, cuentaChatwoot), true, `${rol} ${m}`);
    }
    assert.equal(FabricaRol.desde('user').puede(PERMISO_IA_GESTIONAR), false, 'user no trae ia:gestionar');
  });
});

//*****************************************************************//
//****  Migración 034                                           ****//
//*****************************************************************//

describe('respuestas de la IA · migración 034', () => {




  it('la base no admite dos marcas para la misma respuesta ni una categoría fuera de la lista', async () => {
    const fila = (await pg.query<{ chatwoot_mensaje_id: number; cuenta_id: string }>(`SELECT chatwoot_mensaje_id, cuenta_id FROM correcciones_agente LIMIT 1`)).rows[0]!;
    await assert.rejects(
      pg.query(
        `INSERT INTO correcciones_agente (id, cuenta_id, chatwoot_conversacion_id, chatwoot_mensaje_id, respondida_en, categoria, comentario)
         VALUES ($1, $2, 1, $3, now(), 'tono', 'Duplicada')`,
        [randomUUID(), fila.cuenta_id, fila.chatwoot_mensaje_id],
      ),
      /correccion_por_respuesta|duplicate|unique/i,
    );
    await assert.rejects(
      pg.query(
        `INSERT INTO correcciones_agente (id, cuenta_id, chatwoot_conversacion_id, chatwoot_mensaje_id, respondida_en, categoria, comentario)
         VALUES ($1, $2, 1, 999999, now(), 'grosera', 'Categoría inventada')`,
        [randomUUID(), fila.cuenta_id],
      ),
      /check/i,
    );
  });
});
