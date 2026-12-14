import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { PipelineVista } from '../../contratos/src/index';
import { CasosAutomatizaciones } from '../src/modulos/pipeline-asesoras/casos-automatizaciones';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { fijarDecisionCrm } from '../src/modulos/pipeline-asesoras/interruptores-automatizacion';
import { EntradaPipelineEstandar, pipelineEstandar } from '../src/modulos/pipeline-asesoras/pipeline-estandar';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorConflicto, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Colocación automática» encendida sin pipeline que reciba a los leads nuevos: la pantalla lo dice y se arregla desde
 * el CRM eligiendo el pipeline y la etapa («Dónde entran los leads nuevos»), que se guarda como la regla `general` de
 * `pipeline_etapa_auto` con auditoría. Contra PostgreSQL real (PGlite), sin red. Datos inventados ([EJEMPLO]).
 */

let pg: PGlite;
let cuentaId: string;
let admin: Contexto;
const db = () => baseConTransaccion(pg);
const casosPipeline = () =>
  new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), { resolver: async () => assert.fail('no se consulta Chatwoot') } as never);
function automatizaciones(entorno: NodeJS.ProcessEnv = {}) {
  const c = new CasosAutomatizaciones(db() as never, new Auditor(db() as never), cifradorTransparente as never, null);
  c.entorno = entorno;
  return c;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gerencia [EJEMPLO]', ['ADMIN']));
});
after(async () => {
  await pg?.close();
});
afterEach(async () => {
  fijarDecisionCrm('pipeline_auto', null);
  await pg.query(`DELETE FROM pipeline_etapa_auto`);
});

async function pipelineCon(etapas: string[], tipoPersona: 'lead' | 'cliente' = 'lead'): Promise<PipelineVista> {
  let p = await casosPipeline().crearPipeline(admin, { nombre: `Contact ${randomUUID().slice(0, 6)} [EJEMPLO]`, equipo: tipoPersona === 'lead' ? 'contact_center' : 'recepcion', tipoPersona });
  for (const e of etapas) p = await casosPipeline().crearEtapa(admin, p.id, { nombre: e });
  return p;
}
const etapa = (p: PipelineVista, nombre: string) => p.etapas.find(e => e.nombre === nombre)!.id;
const avisoColocacion = async (entorno: NodeJS.ProcessEnv = {}) =>
  (await automatizaciones(entorno).interruptores(admin)).find(i => i.clave === 'pipeline_auto')!.aviso ?? null;

describe('Dónde entran los leads nuevos', () => {
  it('encendida sin pipeline estándar: lo dice en llano y cómo arreglarlo; el lead nuevo no entra a ninguna parte', async () => {
    await pipelineCon(['General', 'Asesoría']);
    assert.equal(await avisoColocacion(), null, 'apagada no avisa');
    fijarDecisionCrm('pipeline_auto', true);
    const aviso = await avisoColocacion();
    assert.match(aviso ?? '', /^Está encendida, pero no coloca a nadie: ningún pipeline recibe a los leads nuevos\. Elige abajo, en «Dónde entran los leads nuevos»/);
    const vista = await automatizaciones().entradaLeads(admin);
    assert.equal(vista.actual, null);
    assert.equal(vista.problema, 'Ningún pipeline recibe a los leads nuevos.');
    assert.ok(vista.opciones.length >= 1 && vista.opciones.every(o => o.etapas.length > 0 || o.nombre));

    const lead = await crearLead(pg, cuentaId);
    const entrada = new EntradaPipelineEstandar(db() as never, casosPipeline(), null, null);
    assert.equal(await entrada.colocarLeadManual(cuentaId, lead), 'sin_pipeline', 'así pasaba en pruebas: nadie lo notaba');
  });

  it('elegir pipeline y etapa: queda como pipeline estándar, se audita, el aviso desaparece y el lead nuevo entra ahí', async () => {
    fijarDecisionCrm('pipeline_auto', true);
    const p = await pipelineCon(['Nuevos', 'Asesoría']);
    const vista = await automatizaciones().fijarEntradaLeads(admin, { pipelineId: p.id, etapaId: etapa(p, 'Nuevos') });
    assert.deepEqual(vista.actual, { pipelineId: p.id, pipelineNombre: p.nombre, etapaId: etapa(p, 'Nuevos'), etapaNombre: 'Nuevos' });
    assert.equal(vista.problema, null);
    assert.equal(vista.opciones.find(o => o.id === p.id)?.automatico, true);

    // Lo mismo que leen el alta de leads y el motor.
    const estandar = await pipelineEstandar(db() as never, cuentaId);
    assert.deepEqual([estandar?.pipelineId, estandar?.primeraEtapaId], [p.id, etapa(p, 'Nuevos')]);
    assert.equal(await avisoColocacion(), null);

    const [a] = (await auditoriaDe(pg, 'pipeline_entrada_leads_cambiada')).slice(-1);
    assert.deepEqual([a!.recurso_id, a!.despues.etapaNombre, a!.antes.etapaId, a!.actor_id], [p.id, 'Nuevos', null, admin.actor.id]);

    const lead = await crearLead(pg, cuentaId);
    const entrada = new EntradaPipelineEstandar(db() as never, casosPipeline(), null, null);
    assert.equal(await entrada.colocarLeadManual(cuentaId, lead), 'colocado');
    const pos = await pg.query<{ etapa_id: string }>(`SELECT etapa_id FROM pipeline_posiciones WHERE lead_id = $1`, [lead]);
    assert.equal(pos.rows[0]?.etapa_id, etapa(p, 'Nuevos'));

    // Cambiar de etapa en el mismo pipeline mueve la entrada; nadie cambia de etapa por eso.
    await automatizaciones().fijarEntradaLeads(admin, { pipelineId: p.id, etapaId: etapa(p, 'Asesoría') });
    assert.equal((await pipelineEstandar(db() as never, cuentaId))?.primeraEtapaId, etapa(p, 'Asesoría'));
    const general = await pg.query(`SELECT 1 FROM pipeline_etapa_auto WHERE pipeline_id = $1 AND regla = 'general'`, [p.id]);
    assert.equal(general.rowCount, 1, 'una sola etapa de entrada');
    assert.equal((await pg.query<{ etapa_id: string }>(`SELECT etapa_id FROM pipeline_posiciones WHERE lead_id = $1`, [lead])).rows[0]?.etapa_id, etapa(p, 'Nuevos'));
  });

  it('elegir otro pipeline le quita la colocación automática al anterior (queda en la auditoría para rehacerla)', async () => {
    const viejo = await pipelineCon(['General', 'Potencial', 'Seguimiento llamada']);
    await pg.query(
      `INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1,$4,'general'), ($2,$4,'potencial'), ($3,$4,'manual')`,
      [etapa(viejo, 'General'), etapa(viejo, 'Potencial'), etapa(viejo, 'Seguimiento llamada'), viejo.id],
    );
    assert.equal((await pipelineEstandar(db() as never, cuentaId))?.pipelineId, viejo.id);
    const nuevo = await pipelineCon(['Entrada']);
    await automatizaciones().fijarEntradaLeads(admin, { pipelineId: nuevo.id, etapaId: etapa(nuevo, 'Entrada') });
    assert.equal((await pipelineEstandar(db() as never, cuentaId))?.pipelineId, nuevo.id, 'uno solo con reglas: el nuevo');
    const quedan = await pg.query(`SELECT 1 FROM pipeline_etapa_auto WHERE pipeline_id = $1`, [viejo.id]);
    assert.equal(quedan.rowCount, 0);
    const [a] = (await auditoriaDe(pg, 'pipeline_entrada_leads_cambiada')).slice(-1);
    assert.equal(a!.antes.pipelineId, viejo.id);
    assert.deepEqual(
      (a!.antes.reglasQuitadas as { regla: string }[]).map(r => r.regla).sort(),
      ['general', 'manual', 'potencial'],
    );
  });

  it('dice por qué no hay entrada: varios pipelines con reglas, o uno sin etapa de entrada', async () => {
    fijarDecisionCrm('pipeline_auto', true);
    const a = await pipelineCon(['Potencial']);
    await pg.query(`INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1,$2,'potencial')`, [etapa(a, 'Potencial'), a.id]);
    assert.equal((await automatizaciones().entradaLeads(admin)).problema, `El pipeline «${a.nombre}» no tiene una etapa de entrada para los leads nuevos.`);
    assert.match((await avisoColocacion()) ?? '', /no coloca a nadie: el pipeline «/);
    const b = await pipelineCon(['General']);
    await pg.query(`INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1,$2,'general')`, [etapa(b, 'General'), b.id]);
    assert.equal((await automatizaciones().entradaLeads(admin)).problema, 'Hay 2 pipelines con colocación automática y el CRM no adivina cuál usar.');
    assert.equal(await pipelineEstandar(db() as never, cuentaId), null, 'lo mismo que decide el alta de leads');
  });

  it('no deja elegir una etapa que la colocación automática usa para otra cosa, ni una de otro pipeline, ni un pipeline de clientes', async () => {
    const p = await pipelineCon(['General', 'Potencial']);
    await pg.query(`INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1,$2,'potencial')`, [etapa(p, 'Potencial'), p.id]);
    await assert.rejects(
      automatizaciones().fijarEntradaLeads(admin, { pipelineId: p.id, etapaId: etapa(p, 'Potencial') }),
      (e: Error) => e instanceof ErrorConflicto && /ya usa «Potencial» para otra cosa/.test(e.message),
    );
    const otro = await pipelineCon(['X']);
    await assert.rejects(automatizaciones().fijarEntradaLeads(admin, { pipelineId: p.id, etapaId: etapa(otro, 'X') }), ErrorValidacion);
    const clientes = await pipelineCon(['Agendada'], 'cliente');
    await assert.rejects(automatizaciones().fijarEntradaLeads(admin, { pipelineId: clientes.id, etapaId: etapa(clientes, 'Agendada') }), ErrorValidacion);
    await assert.rejects(automatizaciones().fijarEntradaLeads(admin, { pipelineId: 'x', etapaId: 'y' }), ErrorValidacion);
    const reglas = await pg.query<{ regla: string }>(`SELECT regla FROM pipeline_etapa_auto WHERE pipeline_id = $1`, [p.id]);
    assert.deepEqual(reglas.rows.map(r => r.regla), ['potencial'], 'nada cambió');
  });

  it('solo quien administra el pipeline', async () => {
    const p = await pipelineCon(['General']);
    const auditora = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Auditoría [EJEMPLO]', ['AUDITORIA']));
    await assert.rejects(automatizaciones().entradaLeads(auditora), ErrorProhibido);
    await assert.rejects(automatizaciones().fijarEntradaLeads(auditora, { pipelineId: p.id, etapaId: etapa(p, 'General') }), ErrorProhibido);
  });
});
