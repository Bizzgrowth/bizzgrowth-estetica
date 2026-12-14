import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, Module, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol, PERMISO_IA_GESTIONAR, PERMISO_RESPUESTAS_IA_CHATWOOT, type NombreRol } from '../../contratos/src/index';
import type { ConversacionChatwootLeida, MensajeChatwootLeido } from '../src/integraciones/lector-chatwoot';
import { CONTROLADORES_RESPUESTAS_IA, PROVEEDORES_RESPUESTAS_IA } from '../src/modulos/agente';
import { CasosRespuestasIa } from '../src/modulos/agente/casos-respuestas-ia';
import { CasosRespuestasIaChatwoot } from '../src/modulos/agente/casos-respuestas-ia-chatwoot';
import { ControladorRespuestasIa } from '../src/modulos/agente/controlador-respuestas-ia';
import { ControladorRespuestasIaChatwoot } from '../src/modulos/agente/controlador-respuestas-ia-chatwoot';
import type { MensajeConAdjuntos } from '../src/modulos/agente/respuestas-ia';
import { ErrorChatwootNoDisponible } from '../src/modulos/chatwoot-app/consulta-chatwoot';
import { conversacionNueva, type ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Respuestas de la IA» dentro de Chatwoot (; como Dashboard
 * App), contra PostgreSQL real (PGlite) con las migraciones del
 * migrador, la guardia real y dobles de Chatwoot (ninguna prueba sale a la red).
 *
 * Lo que se fija:
 * - la vista de una conversación solo trae respuestas de ESA conversación y
 *   de la cuenta;
 * - el número que manda el iframe no se cree: un id que Chatwoot no tiene, de
 *   otra bandeja, que el CRM no ha leído o con otra bandeja, o pedido desde
 *   otra cuenta del CRM, da 404 sin leer nada de ninguna conversación;
 * - marcar desde la Dashboard App deja la MISMA marca y la MISMA auditoría
 *   que el panel (es el mismo caso de uso);
 * - ver y marcar desde Chatwoot es atención: va con `conversacion:leer`
 *   (`PERMISO_RESPUESTAS_IA_CHATWOOT`), no con el permiso del módulo IA; sin
 *   él, 403 antes de preguntar a Chatwoot. El panel (`/api/respuestas-ia`)
 *   sigue con `ia:gestionar` (migración 074).
 *
 * Datos inventados.
 */

//*****************************************************************//
//****  Chatwoot de prueba                                      ****//
//*****************************************************************//

let ultimoId = 7000;
const seg = (iso: string) => Math.floor(Date.parse(iso) / 1000);

function cliente(texto: string, iso: string): MensajeConAdjuntos {
  return { id: ++ultimoId, content: texto, message_type: 0, private: false, created_at: seg(iso), sender: { id: 77, type: 'contact' } };
}
function agente(texto: string, iso: string): MensajeConAdjuntos {
  return { id: ++ultimoId, content: texto, message_type: 1, private: false, created_at: seg(iso), sender: { id: 3, type: 'agent_bot', name: 'Agente' } };
}

/** 301: dos respuestas del agente. 302: otra conversación de la misma bandeja, con las suyas. */
const c301 = {
  p1: cliente('TXT301 ¿tienen el evento toxic glow?', '2026-10-22T15:00:00Z'),
  a1: agente('TXT301 no tengo información de ese evento', '2026-10-22T15:00:10Z'),
  p2: cliente('TXT301 ¿y para agendar?', '2026-10-22T15:05:00Z'),
  a2: agente('TXT301 te paso con una asesora', '2026-10-22T15:05:10Z'),
};
const c302 = {
  p: cliente('TXT302 hola', '2026-10-22T16:00:00Z'),
  a: agente('TXT302 hola, soy la asistente', '2026-10-22T16:00:05Z'),
};
const c303 = { a: agente('TXT303 de otra bandeja', '2026-10-22T17:00:00Z') };
const c304 = { a: agente('TXT304 borrada en Chatwoot', '2026-10-22T17:10:00Z') };
const c305 = { a: agente('TXT305 recién abierta', '2026-10-22T17:20:00Z') };
const c306 = { a: agente('TXT306 bandeja distinta', '2026-10-22T17:30:00Z') };

const mensajes = new Map<number, MensajeConAdjuntos[]>([
  [301, [c301.p1, c301.a1, c301.p2, c301.a2]],
  [302, [c302.p, c302.a]],
  [303, [c303.a]],
  [304, [c304.a]],
  [305, [c305.a]],
  [306, [c306.a]],
]);

/** Lo que Chatwoot tiene AHORA en la cuenta del CRM: número → bandeja. 304 ya no está; 999 nunca estuvo. */
const enChatwoot = new Map<number, number>([
  [301, 4],
  [302, 4],
  [303, 9],
  [305, 4],
  [306, 7],
]);

function derivada(id: number, bandejaId: number): ConversacionDerivada {
  const base = conversacionNueva({ id, inbox_id: bandejaId, status: 'pending', created_at: seg('2026-10-22T15:00:00Z'), last_activity_at: seg('2026-10-22T18:00:00Z') }, null);
  return { ...base, mensajesAgente: 1 };
}

/** Lo que el CRM ya leyó de Chatwoot: 305 todavía no; 306 con la bandeja 4 (Chatwoot dice 7). */
const leidasPorElCrm = (): ConversacionDerivada[] => [derivada(301, 4), derivada(302, 4), derivada(303, 9), derivada(304, 4), derivada(306, 4)];

let filtroBandejas: Set<number> | null = null;
let lecturas: number[] = [];
let pedidasAChatwoot: number[] = [];
let chatwootCaido = false;

const sincronizador = {
  estado: () => ({
    configurado: true,
    disponible: true,
    ultimaSincronizacion: '2026-10-22T18:00:00.000Z',
    version: 1,
    conversaciones: leidasPorElCrm().length,
    bandejas: [{ id: 4, nombre: 'WhatsApp [EJEMPLO]' }],
    error: null,
    cuentaChatwoot: '1',
  }),
  todas: () => leidasPorElCrm().filter(c => !filtroBandejas || filtroBandejas.has(c.bandejaId)),
  nombreBandeja: (id: number) => (id === 4 ? 'WhatsApp [EJEMPLO]' : `Bandeja ${id}`),
  filtroBandejas: () => filtroBandejas,
};

const lector = {
  configurado: () => true,
  mensajesDespuesDe: async (conversacion: number, despuesDe: number): Promise<{ mensajes: MensajeChatwootLeido[]; completo: boolean }> => {
    lecturas.push(conversacion);
    return { mensajes: (mensajes.get(conversacion) ?? []).filter(m => m.id > despuesDe), completo: true };
  },
};

/** `ConsultaChatwoot` de mentira: `GET /accounts/<CHATWOOT_CUENTA_ID>/conversations/:id`. */
const consulta = {
  async conversacion(id: number): Promise<ConversacionChatwootLeida> {
    pedidasAChatwoot.push(id);
    if (chatwootCaido) throw new ErrorChatwootNoDisponible();
    const bandeja = enChatwoot.get(id);
    if (bandeja === undefined) throw new ErrorNoEncontrado('Esa conversación no existe en Chatwoot.');
    return { id, inbox_id: bandeja, status: 'pending', created_at: seg('2026-10-22T15:00:00Z') };
  },
};

//*****************************************************************//
//****  Base y casos                                            ****//
//*****************************************************************//

let pg: PGlite;
let cuentaChatwoot: string;
let otraCuenta: string;

const db = () => baseConTransaccion(pg);
// 31B: la Dashboard App no busca por cliente; el buscador no se usa aquí.
const panel = () => new CasosRespuestasIa(db() as never, new Auditor(db() as never), sincronizador as never, lector as never, {} as never);
const dashboard = () => new CasosRespuestasIaChatwoot(db() as never, panel(), consulta as never, sincronizador as never);

async function persona(cuentaId: string, rol: string | null) {
  const id = await crearUsuario(pg, cuentaId, rol ? `${rol} [EJEMPLO]` : 'Sin rol [EJEMPLO]', rol ? [rol] : []);
  return contextoDe(cuentaId, id);
}

async function contar(sql: string, params: unknown[] = []): Promise<number> {
  return Number((await pg.query<{ n: number }>(sql, params)).rows[0]?.n ?? 0);
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  // La cuenta de Chatwoot es la primera activa (misma regla que el panel).
  cuentaChatwoot = await crearCuenta(pg);
  otraCuenta = await crearCuenta(pg);
});

after(async () => {
  await pg.close();
});

beforeEach(() => {
  filtroBandejas = null;
  lecturas = [];
  pedidasAChatwoot = [];
  chatwootCaido = false;
});

const MARCA = { categoria: 'falta_informacion', comentario: 'Debía decir que el evento existe [EJEMPLO]' };

describe('respuestas de la IA en Chatwoot · la vista de UNA conversación', () => {
  it('solo trae las respuestas de esa conversación, con su pregunta, y lo comprueba con Chatwoot', async () => {
    const ctx = await persona(cuentaChatwoot, 'ASESOR');
    const vista = await dashboard().vista(ctx, '301');
    assert.equal(vista.conversacion, 301);
    assert.deepEqual(vista.items.map(i => i.mensajeId), [c301.a1.id, c301.a2.id]);
    assert.ok(vista.items.every(i => i.conversacion === 301), 'nada de otra conversación');
    assert.deepEqual(vista.items.map(i => i.pregunta), [c301.p1.content, c301.p2.content]);
    assert.ok(!JSON.stringify(vista).includes('TXT302'), 'ni un texto de la 302');
    assert.equal(vista.cuentaChatwoot, '1');
    assert.equal(vista.puedeMarcar, true);
    assert.deepEqual(pedidasAChatwoot, [301], 'se pregunta a Chatwoot por esa conversación');
    assert.deepEqual(lecturas, [301], 'y solo se leen sus mensajes');
    const traza = (await pg.query<{ despues: Record<string, unknown> }>(
      `SELECT despues FROM auditoria WHERE accion = 'respuestas_ia_leidas' AND recurso = 'conversacion_chatwoot' AND actor_id = $1`,
      [ctx.actor.id],
    )).rows;
    assert.deepEqual(traza.map(t => t.despues['conversacion']), [301], 'la consulta queda auditada como en el panel');
  });

  it('es la misma vista que el panel para esa conversación (más `puedeMarcar`)', async () => {
    const ctx = await persona(cuentaChatwoot, 'SUPERVISOR');
    const { puedeMarcar, ...vista } = await dashboard().vista(ctx, 302);
    assert.equal(puedeMarcar, true);
    assert.deepEqual(vista, await panel().conversacion(ctx, '302'));
  });

  it('un id que Chatwoot no tiene, de una bandeja que el CRM no lee, que el CRM no ha leído o con otra bandeja: 404 sin leer nada', async () => {
    const ctx = await persona(cuentaChatwoot, 'ADMIN');
    const casos = dashboard();
    // 999: no existe en la cuenta de Chatwoot del CRM. 304: el CRM la tenía, pero en Chatwoot ya no está.
    for (const id of ['999', '304']) await assert.rejects(casos.vista(ctx, id), ErrorNoEncontrado, `conversación ${id}`);
    // 305: está en Chatwoot pero el CRM todavía no la ha leído. 306: el CRM la tiene en otra bandeja.
    for (const id of ['305', '306']) await assert.rejects(casos.vista(ctx, id), /todavía no ha leído/, `conversación ${id}`);
    // 303: bandeja 9, y el CRM solo lee la 4.
    filtroBandejas = new Set([4]);
    await assert.rejects(casos.vista(ctx, '303'), /línea que el CRM no lee/);
    assert.deepEqual(pedidasAChatwoot, [999, 304, 305, 306, 303]);
    assert.deepEqual(lecturas, [], 'no se leyó ningún mensaje');
    const leidas = await contar(`SELECT count(*)::int AS n FROM auditoria WHERE accion = 'respuestas_ia_leidas' AND actor_id = $1`, [ctx.actor.id]);
    assert.equal(leidas, 0, 'ni una lectura que auditar');
  });

  it('desde otra cuenta del CRM: 404 sin preguntar siquiera a Chatwoot', async () => {
    const ctx = await persona(otraCuenta, 'ADMIN');
    await assert.rejects(dashboard().vista(ctx, '301'), ErrorNoEncontrado);
    await assert.rejects(dashboard().marcar(ctx, String(c301.a1.id), { conversacion: 301, ...MARCA }), ErrorNoEncontrado);
    assert.deepEqual(pedidasAChatwoot, []);
    assert.deepEqual(lecturas, []);
    assert.equal(await contar(`SELECT count(*)::int AS n FROM correcciones_agente WHERE cuenta_id = $1`, [otraCuenta]), 0);
  });

  it('valida el número antes de preguntar a nadie; si Chatwoot no responde es 502, no un 404 ni datos viejos', async () => {
    const ctx = await persona(cuentaChatwoot, 'ASESOR');
    for (const malo of [undefined, '', 'abc', '0', '-3', '12a', '1.5', ' 301; DROP', '1234567890123']) {
      await assert.rejects(dashboard().vista(ctx, malo), ErrorValidacion, JSON.stringify(malo));
    }
    assert.deepEqual(pedidasAChatwoot, []);
    chatwootCaido = true;
    await assert.rejects(dashboard().vista(ctx, '301'), ErrorChatwootNoDisponible);
    assert.deepEqual(lecturas, [], 'sin Chatwoot no se enseña lo que el CRM tenía en memoria');
  });
});

describe('respuestas de la IA en Chatwoot · marcar', () => {
  it('deja la misma marca y la misma auditoría que el panel', async () => {
    // SUPERVISOR puede marcar en los dos sitios (conversacion:leer e ia:gestionar): la misma persona, para comparar filas.
    const asesora = await persona(cuentaChatwoot, 'SUPERVISOR');
    const desdeChatwoot = await dashboard().marcar(asesora, String(c301.a1.id), { conversacion: 301, ...MARCA });
    const desdePanel = await panel().marcar(asesora, String(c302.a.id), { conversacion: 302, ...MARCA });

    // La fila: mismas columnas con los mismos valores salvo los ids de la respuesta.
    const filas = (await pg.query<Record<string, unknown>>(
      `SELECT * FROM correcciones_agente WHERE id = ANY($1::uuid[]) ORDER BY chatwoot_conversacion_id`,
      [[desdeChatwoot.id, desdePanel.id]],
    )).rows;
    assert.equal(filas.length, 2);
    const sinIds = (f: Record<string, unknown>) => {
      const { id, chatwoot_conversacion_id, chatwoot_mensaje_id, respondida_en, marcada_en, ...resto } = f;
      return resto;
    };
    assert.deepEqual(sinIds(filas[0]!), sinIds(filas[1]!));
    assert.equal(Number(filas[0]!['chatwoot_conversacion_id']), 301);
    assert.equal(Number(filas[0]!['chatwoot_mensaje_id']), c301.a1.id);
    assert.equal(new Date(filas[0]!['respondida_en'] as string).toISOString(), '2026-10-22T15:00:10.000Z', 'la hora sale de Chatwoot');

    // La auditoría: misma acción, mismo recurso y mismos campos.
    const trazas = (await auditoriaDe(pg, 'respuesta_ia_marcada')).filter(t => t.recurso_id === desdeChatwoot.id || t.recurso_id === desdePanel.id);
    assert.equal(trazas.length, 2);
    const [deChatwoot, delPanel] = [desdeChatwoot.id, desdePanel.id].map(id => trazas.find(t => t.recurso_id === id)!);
    assert.equal(deChatwoot!.actor_id, asesora.actor.id);
    assert.equal(deChatwoot!.antes, null);
    assert.deepEqual(Object.keys(deChatwoot!.despues).sort(), Object.keys(delPanel!.despues).sort());
    assert.deepEqual({ ...deChatwoot!.despues, conversacion: 0, mensaje: 0, marcadaEn: '' }, { ...delPanel!.despues, conversacion: 0, mensaje: 0, marcadaEn: '' });
    const recursos = (await pg.query<{ recurso: string }>(`SELECT DISTINCT recurso FROM auditoria WHERE recurso_id = ANY($1::uuid[])`, [[desdeChatwoot.id, desdePanel.id]])).rows;
    assert.deepEqual(recursos.map(r => r.recurso), ['correccion_agente']);

    // El panel la ve y la cola la tiene: es la misma tabla.
    const enPanel = await panel().conversacion(asesora, '301');
    assert.equal(enPanel.items.find(i => i.mensajeId === c301.a1.id)?.marca?.id, desdeChatwoot.id);
    const cola = await panel().correcciones(await persona(cuentaChatwoot, 'SUPERVISOR'), 'pendientes');
    assert.ok(cola.items.some(c => c.id === desdeChatwoot.id));
  });

  it('volver a marcar desde Chatwoot la sustituye (una sola marca) con «remarcada», como en el panel', async () => {
    const supervisora = await persona(cuentaChatwoot, 'SUPERVISOR');
    const primera = await panel().marcar(supervisora, String(c301.a2.id), { conversacion: 301, categoria: 'tono', comentario: 'Más cercano [EJEMPLO]' });
    const segunda = await dashboard().marcar(supervisora, String(c301.a2.id), { conversacion: 301, categoria: 'otro', comentario: 'Ofrecer la asesoría [EJEMPLO]' });
    assert.equal(segunda.id, primera.id);
    assert.equal(segunda.categoria, 'otro');
    assert.equal(await contar(`SELECT count(*)::int AS n FROM correcciones_agente WHERE chatwoot_mensaje_id = $1`, [c301.a2.id]), 1);
    const traza = (await auditoriaDe(pg, 'respuesta_ia_remarcada')).filter(t => t.recurso_id === primera.id);
    assert.equal(traza.length, 1);
    assert.equal(traza[0]!.antes.categoria, 'tono');
    assert.equal(traza[0]!.despues.categoria, 'otro');
  });

  it('el id del iframe no se cree: otra conversación, una que el CRM no lee o el mensaje de otra conversación, 404 sin marca', async () => {
    const ctx = await persona(cuentaChatwoot, 'ASESOR');
    const antes = await contar(`SELECT count(*)::int AS n FROM correcciones_agente`);
    // 999 y 304 no están en Chatwoot: ni se leen sus mensajes.
    await assert.rejects(dashboard().marcar(ctx, String(c304.a.id), { conversacion: 999, ...MARCA }), ErrorNoEncontrado);
    await assert.rejects(dashboard().marcar(ctx, String(c304.a.id), { conversacion: 304, ...MARCA }), ErrorNoEncontrado);
    await assert.rejects(dashboard().marcar(ctx, String(c305.a.id), { conversacion: 305, ...MARCA }), ErrorNoEncontrado);
    assert.deepEqual(lecturas, []);
    // La respuesta es de la 302 pero se manda con la 301: el caso del panel no la encuentra en la 301.
    await assert.rejects(dashboard().marcar(ctx, String(c302.a.id), { conversacion: 301, ...MARCA }), ErrorNoEncontrado);
    assert.equal(await contar(`SELECT count(*)::int AS n FROM correcciones_agente`), antes);
  });

  it('valida el mensaje y el cuerpo antes de preguntar a Chatwoot', async () => {
    const ctx = await persona(cuentaChatwoot, 'ASESOR');
    await assert.rejects(dashboard().marcar(ctx, 'abc', { conversacion: 301, ...MARCA }), ErrorValidacion);
    await assert.rejects(dashboard().marcar(ctx, String(c301.a1.id), { conversacion: 'x', ...MARCA }), ErrorValidacion);
    await assert.rejects(dashboard().marcar(ctx, String(c301.a1.id), { conversacion: 301, categoria: 'inventada', comentario: 'Otra cosa' }), ErrorValidacion);
    await assert.rejects(dashboard().marcar(ctx, String(c301.a1.id), []), ErrorValidacion);
    assert.deepEqual(pedidasAChatwoot, []);
  });
});

/** Un rol de plataforma de prueba al que se le quita un permiso: ningún rol real carece de `conversacion:leer`. */
function rolSin(rol: NombreRol, quitado: string) {
  const base = FabricaRol.desde(rol);
  return { nombre: base.nombre, codigos: () => base.codigos().filter(c => c !== quitado), puede: (p: string) => p !== quitado && base.puede(p as never) };
}

describe('respuestas de la IA en Chatwoot · permisos (atender conversaciones, no el módulo IA)', () => {
  it('ver y marcar desde Chatwoot van con `conversacion:leer`, no con `ia:gestionar`', () => {
    assert.equal(PERMISO_RESPUESTAS_IA_CHATWOOT, 'conversacion:leer');
    assert.notEqual(PERMISO_RESPUESTAS_IA_CHATWOOT, PERMISO_IA_GESTIONAR);
  });

  it('sin `conversacion:leer`: 403 antes de preguntar a Chatwoot o leer mensajes', async () => {
    // Cuenta nueva (079), sin roles ni el acceso anterior: solo cuenta el rol de plataforma de prueba.
    const id = await crearUsuario(pg, cuentaChatwoot, 'Sin rol [EJEMPLO]', []);
    const ctx = { ...contextoDe(cuentaChatwoot, id), rol: rolSin('user', PERMISO_RESPUESTAS_IA_CHATWOOT) as never };
    await assert.rejects(dashboard().vista(ctx, '301'), ErrorProhibido, 'vista');
    await assert.rejects(dashboard().marcar(ctx, String(c301.a1.id), { conversacion: 301, ...MARCA }), ErrorProhibido, 'marcar');
    assert.deepEqual(pedidasAChatwoot, []);
    assert.deepEqual(lecturas, []);
  });

  it('ASESOR, sin el permiso del módulo IA, ve y marca desde Chatwoot; en el panel recibe 403', async () => {
    const ctx = await persona(cuentaChatwoot, 'ASESOR');
    const vista = await dashboard().vista(ctx, '301');
    assert.equal(vista.puedeMarcar, true);
    assert.equal(vista.items.length, 2);
    const marca = await dashboard().marcar(ctx, String(c302.a.id), { conversacion: 302, ...MARCA });
    assert.equal(marca.categoria, MARCA.categoria);
    pedidasAChatwoot = [];
    await assert.rejects(panel().conversacion(ctx, '301'), ErrorProhibido);
    await assert.rejects(panel().marcar(ctx, String(c302.a.id), { conversacion: 302, ...MARCA }), ErrorProhibido);
    assert.deepEqual(pedidasAChatwoot, [], 'el 403 del panel llega antes de Chatwoot');
  });

  it('cada ruta lleva su permiso, ninguna es pública, y el módulo las registra', () => {
    for (const manejador of ['vista', 'marcar'] as const) {
      assert.equal(Reflect.getMetadata(PERMISO, ControladorRespuestasIaChatwoot.prototype[manejador]), PERMISO_RESPUESTAS_IA_CHATWOOT, manejador);
      assert.equal(Reflect.getMetadata(PUBLICO, ControladorRespuestasIaChatwoot.prototype[manejador]), undefined, manejador);
    }
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorRespuestasIaChatwoot), undefined);
    assert.ok((CONTROLADORES_RESPUESTAS_IA as unknown[]).includes(ControladorRespuestasIaChatwoot));
    assert.ok((PROVEEDORES_RESPUESTAS_IA as unknown[]).includes(CasosRespuestasIaChatwoot));
  });

  it('la guardia real: en Chatwoot pasa quien atiende conversaciones; en el panel, solo quien tiene ia:gestionar', async () => {
    const guardia = (usuarioId: string, rol: NombreRol = 'user') =>
      new GuardiaAcceso(new Reflector(), { leerAcceso: () => ({ sub: usuarioId, rol }) } as never, comoBaseDatos(pg) as never);
    // Con el método real de la ruta: la guardia niega lo que escribe a un rol de solo lectura.
    const metodo = (controlador: Function, manejador: string) =>
      RequestMethod[Reflect.getMetadata(METHOD_METADATA, (controlador.prototype as Record<string, object>)[manejador]!) as RequestMethod];
    const peticion = (controlador: Function, manejador: string) =>
      ({
        getHandler: () => (controlador.prototype as Record<string, unknown>)[manejador],
        getClass: () => controlador,
        switchToHttp: () => ({
          getRequest: () => ({ method: metodo(controlador, manejador), header: (n: string) => (n === 'authorization' ? 'Bearer token' : undefined) }),
        }),
      }) as never;
    const pasa = async (usuarioId: string, controlador: Function, manejador: string): Promise<boolean> => {
      try {
        return await guardia(usuarioId).canActivate(peticion(controlador, manejador));
      } catch (error) {
        if (error instanceof ErrorProhibido) return false;
        throw error;
      }
    };
    // En Chatwoot pasa quien tiene la Bandeja (`conversacion:leer`, por su rol de negocio desde la 079); en el panel,
    // quien tiene Inteligencia artificial. AUDITORÍA tiene la Bandeja desde la 092: ve,
    // pero no marca (solo lectura).
    const permisos: Record<string, { chatwoot: boolean; panel: boolean; marca?: boolean }> = {
      ADMIN: { chatwoot: true, panel: true },
      SUPERVISOR: { chatwoot: true, panel: true },
      IA: { chatwoot: false, panel: true },
      ASESOR: { chatwoot: true, panel: false },
      AUDITORIA: { chatwoot: true, panel: false, marca: false },
      PROFESIONAL: { chatwoot: true, panel: false },
      RECEPCION: { chatwoot: true, panel: false },
      sin_rol: { chatwoot: false, panel: false },
    };
    for (const [rol, { chatwoot, panel: panelSi, marca }] of Object.entries(permisos)) {
      const id = (await persona(cuentaChatwoot, rol === 'sin_rol' ? null : rol)).actor.id;
      assert.equal(await pasa(id, ControladorRespuestasIaChatwoot, 'vista'), chatwoot, `${rol} vista`);
      assert.equal(await pasa(id, ControladorRespuestasIaChatwoot, 'marcar'), marca ?? chatwoot, `${rol} marcar`);
      assert.equal(await pasa(id, ControladorRespuestasIa, 'conversacion'), panelSi, `${rol} panel conversacion`);
      assert.equal(await pasa(id, ControladorRespuestasIa, 'marcar'), panelSi, `${rol} panel marcar`);
    }
  });
});

/**
 * Por HTTP, con Nest, la guardia real como `APP_GUARD` y el filtro de errores
 * del CRM: lo que la página de la Dashboard App recibe de verdad (401, 403,
 * 404, 200) y que `PUT /respuestas-ia/chatwoot/:mensaje/marca` es esta ruta y
 * no la del panel (`PUT /respuestas-ia/:mensaje/marca`, que no pregunta a
 * Chatwoot).
 */
describe('respuestas de la IA en Chatwoot · por HTTP', () => {
  let app: INestApplication;
  let base: string;

  before(async () => {
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    const casosPanel = panel();
    @Module({
      controllers: CONTROLADORES_RESPUESTAS_IA,
      providers: [
        { provide: CasosRespuestasIa, useValue: casosPanel },
        { provide: CasosRespuestasIaChatwoot, useValue: new CasosRespuestasIaChatwoot(db() as never, casosPanel, consulta as never, sincronizador as never) },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  after(async () => {
    await app?.close();
  });

  async function pedir(metodo: 'GET' | 'PUT', ruta: string, usuarioId: string | null, cuerpo?: unknown) {
    const cabeceras: Record<string, string> = { 'Content-Type': 'application/json' };
    if (usuarioId) cabeceras['Authorization'] = `Bearer ${usuarioId}`;
    const r = await fetch(`${base}/api/${ruta}`, { method: metodo, headers: cabeceras, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    return { estado: r.status, json: (await r.json()) as Record<string, unknown> };
  }

  it('200 con las respuestas de esa conversación; 404 con un id ajeno; la del panel, 403 sin ia:gestionar; 401 sin sesión', async () => {
    const asesora = (await persona(cuentaChatwoot, 'ASESOR')).actor.id;
    const ok = await pedir('GET', 'respuestas-ia/chatwoot?conversacion=301', asesora);
    assert.equal(ok.estado, 200, JSON.stringify(ok.json));
    assert.deepEqual((ok.json['items'] as { mensajeId: number }[]).map(i => i.mensajeId), [c301.a1.id, c301.a2.id]);
    assert.equal(ok.json['puedeMarcar'], true);
    assert.equal((await pedir('GET', 'respuestas-ia/chatwoot?conversacion=999', asesora)).estado, 404);
    assert.equal((await pedir('GET', 'respuestas-ia/chatwoot?conversacion=abc', asesora)).estado, 422, 'validación del CRM');
    // La misma conversación por la ruta del panel es del módulo IA: la asesora recibe 403.
    const prohibido = await pedir('GET', 'respuestas-ia/conversaciones/301', asesora);
    assert.equal(prohibido.estado, 403);
    assert.equal(prohibido.json['codigo'], 'prohibido');
    assert.equal((await pedir('GET', 'respuestas-ia/chatwoot?conversacion=301', null)).estado, 401);
    const deOtraCuenta = (await persona(otraCuenta, 'ADMIN')).actor.id;
    assert.equal((await pedir('GET', 'respuestas-ia/chatwoot?conversacion=301', deOtraCuenta)).estado, 404);
  });

  it('marcar por HTTP: la del panel, 403 sin ia:gestionar; la ruta de Chatwoot pregunta a Chatwoot (la del panel no)', async () => {
    const asesora = (await persona(cuentaChatwoot, 'ASESOR')).actor.id;
    const sinPermiso = await pedir('PUT', `respuestas-ia/${c302.a.id}/marca`, asesora, { conversacion: 302, ...MARCA });
    assert.equal(sinPermiso.estado, 403);
    // 304 sigue en la memoria del CRM pero ya no está en Chatwoot: la ruta del panel la marcaría, la de Chatwoot no.
    pedidasAChatwoot = [];
    const borrada = await pedir('PUT', `respuestas-ia/chatwoot/${c304.a.id}/marca`, asesora, { conversacion: 304, ...MARCA });
    assert.equal(borrada.estado, 404, JSON.stringify(borrada.json));
    assert.deepEqual(pedidasAChatwoot, [304]);
    assert.equal(await contar(`SELECT count(*)::int AS n FROM correcciones_agente WHERE chatwoot_conversacion_id = 304`), 0);
    const bien = await pedir('PUT', `respuestas-ia/chatwoot/${c302.a.id}/marca`, asesora, { conversacion: 302, categoria: 'tono', comentario: 'Saludo más cálido [EJEMPLO]' });
    assert.equal(bien.estado, 200, JSON.stringify(bien.json));
    assert.equal(bien.json['categoria'], 'tono');
  });
});

describe('respuestas de la IA en Chatwoot · minimización', () => {
  it('ningún texto de la conversación queda en la base (ni en las marcas ni en la auditoría)', async () => {
    assert.ok(await contar(`SELECT count(*)::int AS n FROM correcciones_agente`) >= 2, 'hay marcas hechas desde Chatwoot');
    const tablas = (await pg.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows;
    let volcado = '';
    for (const { tablename } of tablas) {
      const filas = await pg.query<{ fila: string }>(`SELECT row_to_json(t)::text AS fila FROM "${tablename}" t`);
      volcado += filas.rows.map(f => f.fila).join('\n');
    }
    for (const texto of ['TXT301', 'TXT302', 'TXT303', 'TXT304', 'TXT305', 'TXT306']) assert.equal(volcado.includes(texto), false, `«${texto}» está en la base`);
  });
});
