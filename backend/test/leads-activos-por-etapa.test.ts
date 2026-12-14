import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Rol, type CodigoPermiso, type NombreRol, type PipelineVista } from '../../contratos/src/index';
import { AsignacionDesdeChatwoot } from '../src/modulos/crm/asignacion-desde-chatwoot';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { sqlLeadActivo, sqlLeadSinCerrar } from '../src/modulos/crm/lead-activo';
import { CasosMetricasDashboard } from '../src/modulos/metricas-dashboard/casos-metricas-dashboard';
import { CasosAsesorasChatwoot } from '../src/modulos/pipeline-asesoras/asesoras-chatwoot';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { validarCrearEtapa, validarEditarEtapa } from '../src/modulos/pipeline-asesoras/validar-pipeline';
import { CasosPanelLeads } from '../src/modulos/scoring/casos-panel-leads';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * leads, pipeline y Dashboard con sentido.
 *
 * 1. La etapa dice si cierra el lead (`pipeline_etapas.resultado`, 094): un lead en una etapa ganada o perdida deja de
 *    ser activo (Dashboard, tablero por temperatura, lo más urgente, carga); el embudo cuenta la ganada como venta. El
 *    pipeline automático sigue viéndolo (`sqlLeadSinCerrar`). La migración marca las etapas finales de «Contact center»
 *    por su nombre de hoy, sin pisar lo que ya tenga marca.
 * 2. Asesoras en Chatwoot: el vínculo usuario del CRM ↔ usuario de Chatwoot y la copia de la asesora asignada en
 *    Chatwoot a `leads.asignado_a`.
 *
 * PostgreSQL de verdad (PGlite con el migrador real); nombres y teléfonos sintéticos.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

const db = () => baseConTransaccion(pg);
const sinChatwoot = { resolver: async () => assert.fail('no consulta Chatwoot') };
const pipelines = () => new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), sinChatwoot as never);

class RolSolo extends Rol {
  readonly nombre: NombreRol = 'user';
  constructor(private readonly permisos: CodigoPermiso[]) {
    super();
  }
  codigos(): CodigoPermiso[] {
    return this.permisos;
  }
}

async function admin(cuentaId: string): Promise<Contexto> {
  const id = await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']);
  return contextoDe(cuentaId, id);
}

async function lead(cuentaId: string, datos: { estado?: string; creadoEn?: string; hash?: string; asignadoA?: string | null } = {}): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, creado_en, asignado_a)
     VALUES ($1, $2, 'Lead sintético [EJEMPLO]', '+573000000000', $3, 'whatsapp', $4, coalesce($5::timestamptz, now()), $6)`,
    [id, cuentaId, datos.hash ?? `hash-${id}`, datos.estado ?? 'nuevo', datos.creadoEn ?? null, datos.asignadoA ?? null],
  );
  return id;
}

async function poner(cuentaId: string, pipelineId: string, etapaId: string, leadId: string): Promise<void> {
  await pg.query(
    `INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, lead_id, etapa_id) VALUES ($1, $2, $3, 'lead', $4, $5)`,
    [randomUUID(), pipelineId, cuentaId, leadId, etapaId],
  );
}

/** Un pipeline de leads con estas etapas; `resultado` se pone por la API de casos, como en el panel. */
async function pipelineCon(ctx: Contexto, etapas: { nombre: string; resultado?: 'ganado' | 'perdido' | null }[]): Promise<PipelineVista> {
  return pipelines().crearPipeline(ctx, {
    nombre: `P ${randomUUID().slice(0, 8)}`,
    equipo: 'contact_center',
    tipoPersona: 'lead',
    etapas: etapas.map(e => ({ nombre: e.nombre, ...(e.resultado !== undefined ? { resultado: e.resultado } : {}) })),
  });
}

const etapa = (vista: PipelineVista, nombre: string): string => vista.etapas.find(e => e.nombre === nombre)!.id;

async function activos(cuentaId: string, incluirPerdidos?: boolean): Promise<string[]> {
  const r =
    incluirPerdidos === undefined
      ? await pg.query<{ id: string }>(`SELECT l.id FROM leads l WHERE l.cuenta_id = $1 AND ${sqlLeadActivo('l')}`, [cuentaId])
      : await pg.query<{ id: string }>(`SELECT l.id FROM leads l WHERE l.cuenta_id = $1 AND ${sqlLeadActivo('l', '$2::boolean')}`, [cuentaId, incluirPerdidos]);
  return r.rows.map(f => f.id).sort();
}

describe('la etapa dice si cierra el lead', () => {
  it('validación: resultado null, ganado o perdido; cualquier otra cosa es 422', () => {
    assert.equal(validarCrearEtapa({ nombre: 'Logrado' }).resultado, null);
    assert.equal(validarCrearEtapa({ nombre: 'Logrado', resultado: 'ganado' }).resultado, 'ganado');
    assert.deepEqual(validarEditarEtapa({ resultado: null }), { resultado: null });
    assert.deepEqual(validarEditarEtapa({ resultado: 'perdido' }), { resultado: 'perdido' });
    assert.throws(() => validarEditarEtapa({ resultado: 'cerrado' }), ErrorValidacion);
    assert.throws(() => validarCrearEtapa({ nombre: 'X', resultado: true }), ErrorValidacion);
  });

  it('se crea, se lee y se edita desde la API de casos, con su auditoría', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const vista = await pipelineCon(ctx, [{ nombre: 'General' }, { nombre: 'Logrado', resultado: 'ganado' }]);
    assert.deepEqual(vista.etapas.map(e => e.resultado), [null, 'ganado']);

    const conNueva = await pipelines().crearEtapa(ctx, vista.id, { nombre: 'Perdida', resultado: 'perdido' });
    assert.equal(conNueva.etapas.find(e => e.nombre === 'Perdida')!.resultado, 'perdido');

    const editada = await pipelines().editarEtapa(ctx, etapa(vista, 'Logrado'), { resultado: null });
    assert.equal(editada.etapas.find(e => e.nombre === 'Logrado')!.resultado, null);
    const traza = (await auditoriaDe(pg, 'pipeline_etapa_editada')).find(f => f.recurso_id === etapa(vista, 'Logrado'));
    assert.equal(traza?.antes.resultado, 'ganado');
    assert.equal(traza?.despues.resultado, null);
  });

  it('un lead en una etapa ganada o perdida deja de ser activo; «Mostrar perdidos» deja ver los perdidos, nunca los ganados', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const vista = await pipelineCon(ctx, [{ nombre: 'General' }, { nombre: 'Logrado', resultado: 'ganado' }, { nombre: 'Ventas perdidas', resultado: 'perdido' }]);
    const enCurso = await lead(cuentaId);
    const sinPosicion = await lead(cuentaId);
    const ganado = await lead(cuentaId);
    const perdidoEtapa = await lead(cuentaId);
    const perdidoEstado = await lead(cuentaId, { estado: 'perdido' });
    await poner(cuentaId, vista.id, etapa(vista, 'General'), enCurso);
    await poner(cuentaId, vista.id, etapa(vista, 'Logrado'), ganado);
    await poner(cuentaId, vista.id, etapa(vista, 'Ventas perdidas'), perdidoEtapa);

    assert.deepEqual(await activos(cuentaId), [enCurso, sinPosicion].sort());
    assert.deepEqual(await activos(cuentaId, false), [enCurso, sinPosicion].sort());
    assert.deepEqual(await activos(cuentaId, true), [enCurso, sinPosicion, perdidoEtapa, perdidoEstado].sort());

    // El pipeline automático los sigue viendo (los saca él mismo de «Enviar a asesoría perdida» si vuelven a agendar).
    const motor = await pg.query<{ id: string }>(`SELECT l.id FROM leads l WHERE l.cuenta_id = $1 AND ${sqlLeadSinCerrar('l')}`, [cuentaId]);
    assert.deepEqual(motor.rows.map(f => f.id).sort(), [enCurso, sinPosicion, ganado, perdidoEtapa].sort());

    // Marcar la etapa como «sigue en curso» la vuelve a contar: la fuente es la etapa, no el nombre ni `leads.estado`.
    await pipelines().editarEtapa(ctx, etapa(vista, 'Logrado'), { resultado: null });
    assert.deepEqual(await activos(cuentaId), [enCurso, sinPosicion, ganado].sort());
  });

  it('Dashboard: leads activos por canal sin los cerrados por etapa, y el embudo cuenta la etapa ganada como venta', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const vista = await pipelineCon(ctx, [{ nombre: 'General' }, { nombre: 'Logrado', resultado: 'ganado' }, { nombre: 'Perdida', resultado: 'perdido' }]);
    const ayer = new Date(Date.now() - 86_400_000).toISOString();
    const a = await lead(cuentaId, { creadoEn: ayer });
    const g = await lead(cuentaId, { creadoEn: ayer });
    const p = await lead(cuentaId, { creadoEn: ayer });
    await poner(cuentaId, vista.id, etapa(vista, 'General'), a);
    await poner(cuentaId, vista.id, etapa(vista, 'Logrado'), g);
    await poner(cuentaId, vista.id, etapa(vista, 'Perdida'), p);

    const usuario = await crearUsuario(pg, cuentaId, 'Jefatura');
    const contexto: Contexto = { ...contextoDe(cuentaId, usuario), rol: new RolSolo(['lead:leer']) };
    const scoring = new CasosScoring(db() as never, cifradorTransparente as never, new Auditor(db() as never), { todas: () => [], alCambiar: () => undefined } as never, {
      reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }),
    } as never);
    const metricas = await new CasosMetricasDashboard(comoBaseDatos(pg) as never, scoring).metricas(contexto, '7');
    const whatsapp = metricas.porCanal!.find(c => c.canal === 'whatsapp')!;
    assert.equal(whatsapp.cantidad, 1, 'solo el que sigue en curso es activo');
    const embudo = Object.fromEntries(metricas.embudo!.map(e => [e.etapa, e.cantidad]));
    assert.equal(embudo['nuevos'], 3);
    assert.equal(embudo['clientes'], 1, 'la etapa ganada cuenta como venta');
    assert.equal(embudo['asesoria_agendada'], 1, 'el embudo nunca sube: la venta cuenta en las etapas anteriores');

    // El panel de leads (lo más urgente y la carga) tampoco los ve.
    const panel = await new CasosPanelLeads(comoBaseDatos(pg) as never, cifradorTransparente as never, scoring).panel(contextoDe(cuentaId, usuario, 'admin'));
    assert.deepEqual(panel.items.map(f => f.leadId), [a]);
  });


});

//*************************************************//
//****  2. Asesoras en Chatwoot y la asignación  ****//
//*************************************************//

const AGENTES = [
  { id: 11, nombre: 'Ana [EJEMPLO]', rol: 'agent', disponibilidad: null, autoOffline: null, tecnico: false },
  { id: 12, nombre: 'Bea [EJEMPLO]', rol: 'agent', disponibilidad: null, autoOffline: null, tecnico: false },
  { id: 90, nombre: 'CRM (automático)', rol: 'administrator', disponibilidad: null, autoOffline: null, tecnico: true },
];
const chatwoot = { configurada: () => true, agentes: async () => AGENTES };
const asesoras = () => new CasosAsesorasChatwoot(db() as never, new Auditor(db() as never), chatwoot as never);

function conversacion(id: number, identidadHash: string, asignadaA: number | null, ultimaActividad: number): ConversacionDerivada {
  return { id, bandejaId: 4, estado: 'open', identidadHash, ficha: null, asignadaA, ultimaActividad } as unknown as ConversacionDerivada;
}

describe('Asesoras en Chatwoot', () => {
  it('lista personas y usuarios de Chatwoot (sin cuentas técnicas), vincula, no repite y desvincula, con auditoría', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const ana = await crearUsuario(pg, cuentaId, 'Ana del CRM', ['ASESOR']);
    const bea = await crearUsuario(pg, cuentaId, 'Bea del CRM', ['ASESOR']);

    let vista = await asesoras().vista(ctx);
    assert.deepEqual(vista.agentes.map(a => a.id), [11, 12]);
    assert.ok(vista.usuarios.some(u => u.usuarioId === ana && u.chatwootUserId === null));

    assert.deepEqual(await asesoras().vincular(ctx, ana, { chatwootUserId: 11 }), { usuarioId: ana, chatwootUserId: 11 });
    await assert.rejects(asesoras().vincular(ctx, bea, { chatwootUserId: 11 }), ErrorConflicto);
    await assert.rejects(asesoras().vincular(ctx, bea, { chatwootUserId: 90 }), ErrorValidacion);
    await assert.rejects(asesoras().vincular(ctx, bea, { chatwootUserId: 77 }), ErrorNoEncontrado);
    await assert.rejects(asesoras().vincular(ctx, bea, { chatwootUserId: 'Ana' }), ErrorValidacion);
    await assert.rejects(asesoras().vincular(ctx, randomUUID(), { chatwootUserId: 12 }), ErrorNoEncontrado);
    vista = await asesoras().vista(ctx);
    assert.equal(vista.usuarios.find(u => u.usuarioId === ana)!.chatwootUserId, 11);

    await asesoras().vincular(ctx, ana, { chatwootUserId: null });
    vista = await asesoras().vista(ctx);
    assert.equal(vista.usuarios.find(u => u.usuarioId === ana)!.chatwootUserId, null);
    const trazas = (await auditoriaDe(pg, 'asesora_chatwoot_vinculada')).filter(f => f.recurso_id === ana);
    assert.equal(trazas.length, 1);
    assert.equal((await auditoriaDe(pg, 'asesora_chatwoot_desvinculada')).filter(f => f.recurso_id === ana).length, 1);
  });

  it('sin «Configuración del pipeline» no se ve ni se cambia', async () => {
    const cuentaId = await crearCuenta(pg);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
    const ctx = contextoDe(cuentaId, asesora);
    await assert.rejects(asesoras().vista(ctx), ErrorProhibido);
    await assert.rejects(asesoras().vincular(ctx, asesora, { chatwootUserId: 11 }), ErrorProhibido);
  });

  it('la asesora asignada en Chatwoot pasa a leads.asignado_a (Chatwoot manda); sin vínculos no toca nada', async () => {
    const pgAparte = await baseNueva();
    try {
      await aplicar(pgAparte, await migracionesDelMigrador());
      const cuentaId = await crearCuenta(pgAparte);
      const ana = await crearUsuario(pgAparte, cuentaId, 'Ana del CRM', ['ASESOR']);
      const otraDelCrm = await crearUsuario(pgAparte, cuentaId, 'Otra del CRM', ['ASESOR']);
      const insertar = async (hash: string, asignadoA: string | null = null): Promise<string> => {
        const id = randomUUID();
        await pgAparte.query(
          `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, asignado_a)
           VALUES ($1, $2, 'Lead [EJEMPLO]', '+573000000000', $3, 'whatsapp', 'nuevo', $4)`,
          [id, cuentaId, hash, asignadoA],
        );
        return id;
      };
      const conAna = await insertar('h-ana');
      const sinAsignar = await insertar('h-nadie', otraDelCrm);
      const conOtra = await insertar('h-otra');
      const sinConversacion = await insertar('h-sin', otraDelCrm);
      const foto = [
        conversacion(1, 'h-ana', 12, 1000), // vieja: asignada a Bea
        conversacion(2, 'h-ana', 11, 2000), // la más reciente: Ana
        conversacion(3, 'h-nadie', null, 1000),
        conversacion(4, 'h-otra', 12, 1000), // Bea, sin vincular
      ];
      const sincronizador = { estado: () => ({ disponible: true }), todas: () => foto };
      const asignacion = new AsignacionDesdeChatwoot(comoBaseDatos(pgAparte) as never, { modoProceso: 'api' } as never, sincronizador as never);

      assert.equal((await asignacion.reconciliar()).estado, 'sin_vinculos');
      const antes = await pgAparte.query<{ asignado_a: string | null }>(`SELECT asignado_a FROM leads WHERE id = $1`, [sinAsignar]);
      assert.equal(antes.rows[0]!.asignado_a, otraDelCrm, 'sin vínculos no se toca nada');

      await pgAparte.query(`INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id) VALUES ($1, $2, 11)`, [cuentaId, ana]);
      const r = await asignacion.reconciliar();
      assert.equal(r.estado, 'hecha');
      assert.equal(r.actualizados, 2);
      const asignado = async (id: string) =>
        (await pgAparte.query<{ asignado_a: string | null }>(`SELECT asignado_a FROM leads WHERE id = $1`, [id])).rows[0]!.asignado_a;
      assert.equal(await asignado(conAna), ana);
      assert.equal(await asignado(sinAsignar), null, 'sin asignar en Chatwoot: sin asesora');
      assert.equal(await asignado(conOtra), null, 'asignada a alguien sin vincular: sin asesora');
      assert.equal(await asignado(sinConversacion), otraDelCrm, 'sin conversación en la foto no se toca');

      // Idempotente: la segunda vuelta no cambia nada.
      assert.equal((await asignacion.reconciliar()).actualizados, 0);
    } finally {
      await pgAparte.close();
    }
  });
});
