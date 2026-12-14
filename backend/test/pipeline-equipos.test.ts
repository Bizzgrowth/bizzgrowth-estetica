import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import type { ConversacionChatwootLeida } from '../src/integraciones/lector-chatwoot';
import type { PipelineVista } from '../../contratos/src/index';
import { CasosConversaciones } from '../src/modulos/crm/casos-conversaciones';
import { normalizarTelefono } from '../src/modulos/crm/telefono-normalizado';
import { CasosEquiposPipeline } from '../src/modulos/pipeline-asesoras/casos-equipos-pipeline';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { ControladorEquiposAccionesPipeline } from '../src/modulos/pipeline-asesoras/controlador-equipos-acciones';
import { PersonaDeConversacion } from '../src/modulos/pipeline-asesoras/persona-de-conversacion';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * pipelines por equipo y visibilidad por equipo (CIERRE, 032),
 * contra PostgreSQL real (PGlite) y la guardia real.
 *
 * Lo que se fija: la asesora del equipo A no ve ni mueve en el pipeline del
 * equipo B, ni en el panel (lista y tablero), ni por la API (por id), ni en la
 * Dashboard App de Chatwoot (la persona que mira la dice la sesión del CRM);
 * administración ve todo; un pipeline sin equipos lo ve todo el que tiene
 * `pipeline:leer`; desactivar un equipo no abre su pipeline a todos;
 * (contact center, leads; recepción y aplicaciones, clientes) en el caso y en
 * la base; y la 032 solo añade.
 */

const ARCHIVO_032 = join(process.cwd(), 'sql', '032_equipos_y_acciones_pipeline.sql');
const sellador = { hash: (texto: string) => `h:${texto}` };

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

/** Chatwoot de mentira: cada conversación con el teléfono de su contacto. Nunca sale a la red. */
function chatwootFalso(conversaciones: Record<number, string>) {
  return {
    async conversacion(id: number): Promise<ConversacionChatwootLeida> {
      if (!(id in conversaciones)) throw new ErrorNoEncontrado('Esa conversación no existe en Chatwoot.');
      return { id, inbox_id: 1, status: 'open', created_at: 1_760_000_000, meta: { sender: { id: 900 + id, phone_number: conversaciones[id] ?? null } } };
    },
  };
}

function montar(conversaciones: Record<number, string> = {}) {
  const db = baseConTransaccion(pg);
  const auditor = new Auditor(db as never);
  const personas = new PersonaDeConversacion(db as never, sellador as never, chatwootFalso(conversaciones) as never);
  return {
    casos: new CasosPipelineAsesoras(db as never, cifradorTransparente as never, auditor, personas),
    equipos: new CasosEquiposPipeline(db as never, auditor),
  };
}

let secuencia = 9600;
function telefono(): string {
  secuencia += 1;
  return `+57390000${secuencia}`;
}

/** Lead con el teléfono de una conversación de Chatwoot (hash transparente, como la prueba de la Ficha CRM). */
async function leadDeConversacion(cuentaId: string, tel: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado)
     VALUES ($1, $2, 'Persona Ejemplo', $3, $4, 'whatsapp', 'nuevo')`,
    [id, cuentaId, tel, sellador.hash(normalizarTelefono(tel) ?? tel)],
  );
  return id;
}

async function pipelineCon(casos: CasosPipelineAsesoras, ctx: Contexto, tipo: 'lead' | 'cliente', etapas: string[], nombre = `P ${randomUUID().slice(0, 8)}`): Promise<PipelineVista> {
  let vista = await casos.crearPipeline(ctx, { nombre, equipo: tipo === 'lead' ? 'contact_center' : 'recepcion', tipoPersona: tipo });
  for (const etapa of etapas) vista = await casos.crearEtapa(ctx, vista.id, { nombre: etapa });
  return vista;
}

function etapa(vista: PipelineVista, nombre: string): string {
  const e = vista.etapas.find(x => x.nombre === nombre);
  assert.ok(e, nombre);
  return e.id;
}

async function posicionDe(leadId: string) {
  const r = await pg.query<{ pipeline_id: string; etapa_id: string }>(`SELECT pipeline_id, etapa_id FROM pipeline_posiciones WHERE lead_id = $1`, [leadId]);
  return r.rows;
}

/**
 * Una cuenta con dos equipos de contact center (A y B), una asesora en cada
 * uno, una asesora sin equipo y una administradora sin equipo; tres pipelines
 * de leads: el de A, el de B y uno sin equipos.
 */
async function escenario(conversaciones: Record<number, string> = {}) {
  const cuentaId = await crearCuenta(pg);
  const m = montar(conversaciones);
  const admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']));
  const asesoraA = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora A', ['ASESOR']));
  const asesoraB = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora B', ['ASESOR']));
  const sinEquipo = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora sin equipo', ['ASESOR']));
  const equipoA = await m.equipos.crearEquipo(admin, { nombre: 'Contact center A', area: 'contact_center' });
  const equipoB = await m.equipos.crearEquipo(admin, { nombre: 'Contact center B', area: 'contact_center' });
  await m.equipos.fijarMiembros(admin, equipoA.id, { usuarios: [asesoraA.actor.id] });
  await m.equipos.fijarMiembros(admin, equipoB.id, { usuarios: [asesoraB.actor.id] });
  const pa = await pipelineCon(m.casos, admin, 'lead', ['A1', 'A2'], 'Pipeline A');
  const pb = await pipelineCon(m.casos, admin, 'lead', ['B1', 'B2'], 'Pipeline B');
  const libre = await pipelineCon(m.casos, admin, 'lead', ['L1'], 'Sin equipos');
  await m.equipos.fijarAcceso(admin, pa.id, { equipos: [equipoA.id] });
  await m.equipos.fijarAcceso(admin, pb.id, { equipos: [equipoB.id] });
  return { cuentaId, ...m, admin, asesoraA, asesoraB, sinEquipo, equipoA, equipoB, pa, pb, libre };
}

const nombres = (lista: PipelineVista[]) => lista.map(p => p.nombre).sort();

//*****************************************************************//
//****  Migración 032                                           ****//
//*****************************************************************//

describe('migración 032', () => {




  it('sobre el esquema real: lo de antes sigue igual después, y aplicarla dos veces no falla ni cambia nada', async () => {
    const otra = await baseNueva();
    try {
      const todas = await migracionesDelMigrador();
      await aplicar(otra, todas.filter(m => m.version < '032'));
      const antes = await esquema(otra);
      const la032 = todas.filter(m => m.version === '032');
      await aplicar(otra, la032);
      const despues = await esquema(otra);
      assert.deepEqual(diferencias(antes, despues).filter(l => l.includes('solo en la primera')), [], 'la 032 no quita ni cambia nada');
      await aplicar(otra, la032);
      assert.deepEqual(diferencias(despues, await esquema(otra)), [], 'idempotente');
    } finally {
      await otra.close();
    }
  });



  it('ningún permiso nuevo: los pipeline:* son los de la 029 sin pipeline:mover (la 080 lo unió en pipeline:leer)', async () => {
    const r = await pg.query<{ codigo: string }>(`SELECT codigo FROM permisos WHERE codigo LIKE 'pipeline:%' ORDER BY 1`);
    assert.deepEqual(r.rows.map(f => f.codigo), ['pipeline:administrar', 'pipeline:leer']);
  });
});

//*****************************************************************//
//****  Rutas nuevas: solo pipeline:administrar                  ****//
//*****************************************************************//

type Manejador = Exclude<keyof ControladorEquiposAccionesPipeline, 'equipos' | 'acciones'>;
const MANEJADORES: Manejador[] = [
  'listarEquipos',
  'candidatos',
  'crearEquipo',
  'editarEquipo',
  'fijarMiembros',
  'listarAcceso',
  'fijarAcceso',
  'estadoAcciones',
  'registroAcciones',
  'listarAcciones',
  'crearAccion',
  'editarAccion',
  'borrarAccion',
];

async function pasa(usuarioId: string, manejador: Manejador): Promise<boolean> {
  const tokens = { leerAcceso: () => ({ sub: usuarioId, rol: 'user' }) };
  const guardia = new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
  const peticion = { method: 'GET', header: (n: string) => (n === 'authorization' ? 'Bearer token' : undefined) };
  try {
    return await guardia.canActivate({
      getHandler: () => ControladorEquiposAccionesPipeline.prototype[manejador],
      getClass: () => ControladorEquiposAccionesPipeline,
      switchToHttp: () => ({ getRequest: () => peticion }),
    } as never);
  } catch (error) {
    if (error instanceof ErrorProhibido) return false;
    throw error;
  }
}

describe('rutas de equipos, acceso y acciones', () => {
  it('cada ruta exige pipeline:administrar y ninguna es pública', () => {
    for (const manejador of MANEJADORES) {
      assert.equal(Reflect.getMetadata(PERMISO, ControladorEquiposAccionesPipeline.prototype[manejador]), 'pipeline:administrar', manejador);
      assert.equal(Reflect.getMetadata(PUBLICO, ControladorEquiposAccionesPipeline.prototype[manejador]), undefined, manejador);
    }
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorEquiposAccionesPipeline), undefined);
  });

  it('con la guardia real: la asesora recibe 403; ADMIN y SUPERVISOR pasan', async () => {
    const cuentaId = await crearCuenta(pg);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    for (const manejador of MANEJADORES) assert.equal(await pasa(asesora, manejador), false, `ASESOR ${manejador}`);
    for (const rol of ['ADMIN', 'SUPERVISOR']) {
      const persona = await crearUsuario(pg, cuentaId, rol, [rol]);
      for (const manejador of MANEJADORES) assert.equal(await pasa(persona, manejador), true, `${rol} ${manejador}`);
    }
  });

  it('el caso también lo comprueba: una asesora no crea equipos ni cambia el acceso', async () => {
    const e = await escenario();
    await assert.rejects(e.equipos.crearEquipo(e.asesoraA, { nombre: 'Mío', area: 'contact_center' }), ErrorProhibido);
    await assert.rejects(e.equipos.fijarAcceso(e.asesoraA, e.pb.id, { equipos: [e.equipoA.id] }), ErrorProhibido);
    await assert.rejects(e.equipos.fijarMiembros(e.asesoraA, e.equipoB.id, { usuarios: [e.asesoraA.actor.id] }), ErrorProhibido);
    await assert.rejects(e.equipos.listarEquipos(e.asesoraA), ErrorProhibido);
  });
});

//*****************************************************************//
//****  Visibilidad: panel, API y Chatwoot                      ****//
//*****************************************************************//

describe('la asesora del equipo A no ve ni mueve en el pipeline del equipo B', () => {
  it('panel: la lista enseña los de su equipo y los sin equipos; el tablero de B da 404', async () => {
    const e = await escenario();
    assert.deepEqual(nombres(await e.casos.listar(e.asesoraA)), ['Pipeline A', 'Sin equipos']);
    assert.deepEqual(nombres(await e.casos.listar(e.asesoraB)), ['Pipeline B', 'Sin equipos']);
    assert.deepEqual(nombres(await e.casos.listar(e.sinEquipo)), ['Sin equipos'], 'un pipeline sin equipos lo ve todo el que tiene pipeline:leer');
    await assert.rejects(e.casos.tablero(e.asesoraA, e.pb.id, undefined), ErrorNoEncontrado);
    await assert.rejects(e.casos.tablero(e.sinEquipo, e.pa.id, undefined), ErrorNoEncontrado);
    assert.equal((await e.casos.tablero(e.asesoraA, e.pa.id, undefined)).pipeline.id, e.pa.id);
    assert.equal((await e.casos.tablero(e.sinEquipo, e.libre.id, undefined)).pipeline.id, e.libre.id);
  });

  it('administración ve todos, aunque no esté en ningún equipo', async () => {
    const e = await escenario();
    assert.deepEqual(nombres(await e.casos.listar(e.admin)), ['Pipeline A', 'Pipeline B', 'Sin equipos']);
    assert.equal((await e.casos.tablero(e.admin, e.pb.id, undefined)).pipeline.id, e.pb.id);
  });

  it('API: mover por id a una etapa de B da 404 y no mueve; sacar a alguien de B hacia A da 403 y se queda en B', async () => {
    const e = await escenario();
    const leadId = await crearLead(pg, e.cuentaId);
    await assert.rejects(e.casos.mover(e.asesoraA, e.pb.id, { persona: { tipo: 'lead', id: leadId }, etapaId: etapa(e.pb, 'B1') }), ErrorNoEncontrado);
    assert.deepEqual(await posicionDe(leadId), []);

    await e.casos.mover(e.asesoraB, e.pb.id, { persona: { tipo: 'lead', id: leadId }, etapaId: etapa(e.pb, 'B1') });
    await assert.rejects(
      e.casos.mover(e.asesoraA, e.pa.id, { persona: { tipo: 'lead', id: leadId }, etapaId: etapa(e.pa, 'A1') }),
      (error: unknown) => error instanceof ErrorProhibido && /otro equipo/.test(error.message),
    );
    assert.deepEqual(await posicionDe(leadId), [{ pipeline_id: e.pb.id, etapa_id: etapa(e.pb, 'B1') }], 'sigue en B');

    // Administración sí la traslada.
    await e.casos.mover(e.admin, e.pa.id, { persona: { tipo: 'lead', id: leadId }, etapaId: etapa(e.pa, 'A2') });
    assert.deepEqual(await posicionDe(leadId), [{ pipeline_id: e.pa.id, etapa_id: etapa(e.pa, 'A2') }]);
  });

  it('Chatwoot: quien mira lo dice la sesión del CRM; no ve B como destino, no ve dónde está si está en B, y no la mueve', async () => {
    const tel = telefono();
    const e = await escenario({ 61: tel });
    const leadId = await leadDeConversacion(e.cuentaId, tel);

    const libre = await e.casos.chatwoot(e.asesoraA, '61');
    assert.deepEqual(libre.pipelines.map(p => p.nombre).sort(), ['Pipeline A', 'Sin equipos'], 'destinos: solo los que ve');
    assert.equal(libre.actual, null);
    assert.equal(libre.pipelineDeOtroEquipo, undefined);
    assert.equal(libre.puedeMover, true);

    await assert.rejects(
      e.casos.moverDesdeChatwoot(e.asesoraA, { conversacion: 61, pipelineId: e.pb.id, etapaId: etapa(e.pb, 'B1') }),
      ErrorNoEncontrado,
    );
    assert.deepEqual(await posicionDe(leadId), []);

    await e.casos.moverDesdeChatwoot(e.asesoraB, { conversacion: 61, pipelineId: e.pb.id, etapaId: etapa(e.pb, 'B2') });
    const vistaA = await e.casos.chatwoot(e.asesoraA, '61');
    assert.equal(vistaA.actual, null, 'no se dice en qué pipeline de otro equipo está');
    assert.equal(vistaA.pipelineDeOtroEquipo, true);
    assert.equal(vistaA.puedeMover, false);
    await assert.rejects(
      e.casos.moverDesdeChatwoot(e.asesoraA, { conversacion: 61, pipelineId: e.pa.id, etapaId: etapa(e.pa, 'A1'), desdeEtapaId: null }),
      ErrorProhibido,
    );
    assert.deepEqual(await posicionDe(leadId), [{ pipeline_id: e.pb.id, etapa_id: etapa(e.pb, 'B2') }]);

    const vistaB = await e.casos.chatwoot(e.asesoraB, '61');
    assert.deepEqual([vistaB.actual?.pipeline.id, vistaB.actual?.etapaId, vistaB.pipelineDeOtroEquipo], [e.pb.id, etapa(e.pb, 'B2'), undefined]);
    const vistaAdmin = await e.casos.chatwoot(e.admin, '61');
    assert.equal(vistaAdmin.actual?.pipeline.id, e.pb.id, 'administración ve dónde está');
    assert.deepEqual(vistaAdmin.pipelines.map(p => p.nombre).sort(), ['Pipeline A', 'Pipeline B', 'Sin equipos']);
  });

  it('desactivar el equipo B no abre su pipeline a todos: nadie salvo administración lo ve', async () => {
    const e = await escenario();
    await e.equipos.editarEquipo(e.admin, e.equipoB.id, { activo: false });
    assert.deepEqual(nombres(await e.casos.listar(e.asesoraB)), ['Sin equipos']);
    assert.deepEqual(nombres(await e.casos.listar(e.sinEquipo)), ['Sin equipos']);
    assert.ok(nombres(await e.casos.listar(e.admin)).includes('Pipeline B'));
  });

  it('quitar todos los equipos de un pipeline lo devuelve a todos; una persona en dos equipos ve los dos', async () => {
    const e = await escenario();
    await e.equipos.fijarMiembros(e.admin, e.equipoB.id, { usuarios: [e.asesoraB.actor.id, e.asesoraA.actor.id] });
    assert.deepEqual(nombres(await e.casos.listar(e.asesoraA)), ['Pipeline A', 'Pipeline B', 'Sin equipos']);
    await e.equipos.fijarAcceso(e.admin, e.pa.id, { equipos: [] });
    assert.deepEqual(nombres(await e.casos.listar(e.sinEquipo)), ['Pipeline A', 'Sin equipos']);
    const traza = (await auditoriaDe(pg, 'pipeline_acceso_fijado')).filter(f => f.recurso_id === e.pa.id);
    assert.deepEqual(traza.at(-1)?.despues, { equipos: [] });
  });
});

//*****************************************************************//
//**** Equipos, miembros ****//
//*****************************************************************//

describe('equipos, miembros', () => {
  it('crear y editar equipos: área de la lista, nombre único, el área no se cambia', async () => {
    const e = await escenario();
    await assert.rejects(e.equipos.crearEquipo(e.admin, { nombre: 'X', area: 'ventas' }), ErrorValidacion);
    await assert.rejects(e.equipos.crearEquipo(e.admin, { nombre: 'contact center a', area: 'marketing' }), ErrorConflicto);
    await assert.rejects(e.equipos.editarEquipo(e.admin, e.equipoA.id, { area: 'recepcion' }), ErrorValidacion);
    const renombrado = await e.equipos.editarEquipo(e.admin, e.equipoA.id, { nombre: 'Contact center mañana' });
    assert.deepEqual([renombrado.nombre, renombrado.area, renombrado.miembros.map(m => m.usuarioId)], ['Contact center mañana', 'contact_center', [e.asesoraA.actor.id]]);
    const lista = await e.equipos.listarEquipos(e.admin);
    assert.deepEqual(lista.map(q => q.nombre), ['Contact center B', 'Contact center mañana']);
    assert.equal((await auditoriaDe(pg, 'equipo_creado')).some(f => f.recurso_id === e.equipoA.id), true);
  });

  it('miembros: la lista completa (las que no están, salen); una persona de otra cuenta no entra (ni por la base)', async () => {
    const e = await escenario();
    const otra = await crearCuenta(pg);
    const ajena = await crearUsuario(pg, otra, 'Ajena', ['ASESOR']);
    await assert.rejects(e.equipos.fijarMiembros(e.admin, e.equipoA.id, { usuarios: [ajena] }), ErrorValidacion);
    await assert.rejects(e.equipos.fijarMiembros(e.admin, e.equipoA.id, { usuarios: [e.asesoraA.actor.id, e.asesoraA.actor.id] }), ErrorValidacion);
    const cambiado = await e.equipos.fijarMiembros(e.admin, e.equipoA.id, { usuarios: [e.sinEquipo.actor.id] });
    assert.deepEqual(cambiado.miembros.map(m => m.usuarioId), [e.sinEquipo.actor.id]);
    await assert.rejects(
      pg.query(`INSERT INTO equipo_miembros (equipo_id, usuario_id, cuenta_id) VALUES ($1, $2, $3)`, [e.equipoA.id, ajena, e.cuentaId]),
      /foreign key|llave foránea/i,
    );
    const candidatos = await e.equipos.candidatos(e.admin);
    assert.ok(candidatos.some(c => c.usuarioId === e.asesoraA.actor.id));
    assert.equal(candidatos.some(c => c.usuarioId === ajena), false);
  });

  it('acceso : contact center no entra en un pipeline de clientes ni recepción en uno de leads; marketing en los dos; la base también lo impide', async () => {
    const e = await escenario();
    const recepcion = await e.equipos.crearEquipo(e.admin, { nombre: 'Recepción', area: 'recepcion' });
    const aplicaciones = await e.equipos.crearEquipo(e.admin, { nombre: 'Aplicaciones', area: 'aplicaciones' });
    const marketing = await e.equipos.crearEquipo(e.admin, { nombre: 'Marketing', area: 'marketing' });
    const deClientes = await pipelineCon(e.casos, e.admin, 'cliente', ['Recibido']);

    await assert.rejects(e.equipos.fijarAcceso(e.admin, deClientes.id, { equipos: [e.equipoA.id] }), ErrorValidacion);
    await assert.rejects(e.equipos.fijarAcceso(e.admin, e.pa.id, { equipos: [recepcion.id] }), ErrorValidacion);
    await assert.rejects(e.equipos.fijarAcceso(e.admin, e.pa.id, { equipos: [aplicaciones.id] }), ErrorValidacion);
    assert.deepEqual((await e.equipos.fijarAcceso(e.admin, deClientes.id, { equipos: [recepcion.id, aplicaciones.id, marketing.id] })).equipos,
      [recepcion.id, aplicaciones.id, marketing.id].sort());
    assert.deepEqual((await e.equipos.fijarAcceso(e.admin, e.pa.id, { equipos: [e.equipoA.id, marketing.id] })).equipos, [e.equipoA.id, marketing.id].sort());

    await assert.rejects(
      pg.query(
        `INSERT INTO pipeline_acceso_equipos (pipeline_id, equipo_id, cuenta_id, tipo_persona, area) VALUES ($1, $2, $3, 'cliente', 'contact_center')`,
        [deClientes.id, e.equipoA.id, e.cuentaId],
      ),
      /pipeline_acceso_equipos_rn303/,
    );
    await assert.rejects(
      pg.query(
        `INSERT INTO pipeline_acceso_equipos (pipeline_id, equipo_id, cuenta_id, tipo_persona, area) VALUES ($1, $2, $3, 'lead', 'contact_center')`,
        [deClientes.id, e.equipoA.id, e.cuentaId],
      ),
      /foreign key|llave foránea/i,
      'el tipo copiado tiene que ser el del pipeline',
    );
    const acceso = await e.equipos.listarAcceso(e.admin);
    assert.deepEqual(acceso.find(a => a.pipelineId === e.libre.id)?.equipos, []);
  });

  it(' en el pipeline: contact center de clientes o recepción de leads da 422, al crear y al editar; la base también', async () => {
    const e = await escenario();
    await assert.rejects(e.casos.crearPipeline(e.admin, { nombre: 'Mal 1', equipo: 'contact_center', tipoPersona: 'cliente' }), ErrorValidacion);
    await assert.rejects(e.casos.crearPipeline(e.admin, { nombre: 'Mal 2', equipo: 'aplicaciones', tipoPersona: 'lead' }), ErrorValidacion);
    await assert.rejects(e.casos.editarPipeline(e.admin, e.pa.id, { equipo: 'recepcion' }), ErrorValidacion);
    assert.equal((await e.casos.editarPipeline(e.admin, e.pa.id, { equipo: 'marketing' })).equipo, 'marketing');
    await assert.rejects(
      pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1, $2, 'Mal 3', 'recepcion', 'lead')`, [randomUUID(), e.cuentaId]),
      /pipelines_equipo_tipo_rn303/,
    );
  });

  it('un equipo de otra cuenta no se usa, y un cliente sigue sin entrar en un pipeline de leads', async () => {
    const e = await escenario();
    const otra = await crearCuenta(pg);
    const adminOtra = contextoDe(otra, await crearUsuario(pg, otra, 'Admin otra', ['ADMIN']));
    const ajeno = await e.equipos.crearEquipo(adminOtra, { nombre: 'Ajeno', area: 'contact_center' });
    await assert.rejects(e.equipos.fijarAcceso(e.admin, e.pa.id, { equipos: [ajeno.id] }), ErrorValidacion);
    await assert.rejects(e.equipos.editarEquipo(e.admin, ajeno.id, { nombre: 'Mío' }), ErrorNoEncontrado);
    const clienteId = await crearCliente(pg, e.cuentaId, { telefono: '+573900009601', documento: null });
    // Un cliente suya (la creó ella), para que el 422 sea por y no un 404 por ser ajena.
    await pg.query(`UPDATE clientes SET creado_por = $1 WHERE id = $2`, [e.asesoraA.actor.id, clienteId]);
    await assert.rejects(e.casos.mover(e.asesoraA, e.pa.id, { persona: { tipo: 'cliente', id: clienteId }, etapaId: etapa(e.pa, 'A1') }), ErrorValidacion);
  });
});

//*****************************************************************//
//**** Lista de Leads: la etapa del pipeline ****//
//*****************************************************************//

describe('T4 · la etapa del pipeline en GET /conversaciones/leads respeta la visibilidad por equipo', () => {
  /** Sin Chatwoot: aquí solo importa la etapa del pipeline, que sale de la base. */
  const sinChatwoot = { todas: () => [], estado: () => ({}), nombreBandeja: () => '' };
  const listaLeads = () => {
    const db = baseConTransaccion(pg);
    return new CasosConversaciones(db as never, cifradorTransparente as never, new Auditor(db as never), sinChatwoot as never);
  };
  const etapaEnLista = async (ctx: Contexto, leadId: string) => (await listaLeads().leads(ctx)).items.find(l => l.id === leadId)?.pipeline;

  it('un lead en el pipeline de B sale null para la asesora de A y para quien no tiene equipo; B y administración ven la etapa', async () => {
    const e = await escenario();
    const enB = await crearLead(pg, e.cuentaId);
    const enLibre = await crearLead(pg, e.cuentaId);
    const sinPosicion = await crearLead(pg, e.cuentaId);
    await e.casos.mover(e.admin, e.pb.id, { persona: { tipo: 'lead', id: enB }, etapaId: etapa(e.pb, 'B2') });
    await e.casos.mover(e.admin, e.libre.id, { persona: { tipo: 'lead', id: enLibre }, etapaId: etapa(e.libre, 'L1') });

    assert.equal(await etapaEnLista(e.asesoraA, enB), null, 'no se dice en qué pipeline de otro equipo está');
    assert.equal(await etapaEnLista(e.sinEquipo, enB), null);
    const deB = e.pb.etapas.find(x => x.nombre === 'B2')!;
    const esperada = { pipelineId: e.pb.id, pipelineNombre: 'Pipeline B', etapaId: deB.id, etapaNombre: 'B2', color: deB.color };
    assert.deepEqual(await etapaEnLista(e.asesoraB, enB), esperada);
    assert.deepEqual(await etapaEnLista(e.admin, enB), esperada, 'administración ve todos, aunque no esté en ningún equipo');

    // Un pipeline sin equipos lo ve todo el que tiene pipeline:leer.
    assert.equal((await etapaEnLista(e.asesoraA, enLibre))?.etapaNombre, 'L1');
    assert.equal((await etapaEnLista(e.sinEquipo, enLibre))?.etapaNombre, 'L1');
    // Sin posición, null para todos.
    assert.equal(await etapaEnLista(e.admin, sinPosicion), null);
  });

  it('desactivar el equipo B o el pipeline no abre la etapa a quien no administra (como la lista de pipelines)', async () => {
    const e = await escenario();
    const enB = await crearLead(pg, e.cuentaId);
    const enLibre = await crearLead(pg, e.cuentaId);
    await e.casos.mover(e.admin, e.pb.id, { persona: { tipo: 'lead', id: enB }, etapaId: etapa(e.pb, 'B1') });
    await e.casos.mover(e.admin, e.libre.id, { persona: { tipo: 'lead', id: enLibre }, etapaId: etapa(e.libre, 'L1') });

    await e.equipos.editarEquipo(e.admin, e.equipoB.id, { activo: false });
    assert.equal(await etapaEnLista(e.asesoraB, enB), null, 'falla cerrado');
    assert.equal(await etapaEnLista(e.sinEquipo, enB), null);
    assert.equal((await etapaEnLista(e.admin, enB))?.etapaNombre, 'B1');

    // Directo en la base: aquí no se prueba quién puede desactivar (eso es de `editarPipeline`), sino qué ve la lista.
    await pg.query(`UPDATE pipelines SET activo = false WHERE id = $1`, [e.libre.id]);
    assert.equal(await etapaEnLista(e.asesoraA, enLibre), null, 'pipeline desactivado: oculto para el equipo');
    // Leads muestra solo los pipelines activos, también a la administración: los ocultos se ven en su configuración (080).
    assert.equal(await etapaEnLista(e.admin, enLibre), null);
  });
});
