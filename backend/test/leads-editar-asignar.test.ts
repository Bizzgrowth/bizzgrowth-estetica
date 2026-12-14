import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { conversacionDelLead, CasosAsesoraLead } from '../src/modulos/crm/asesora-del-lead';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { EntradaPipelineEstandar } from '../src/modulos/pipeline-asesoras/pipeline-estandar';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador, SelladorBusqueda } from '../src/nucleo/cifrador';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * puntos 5 a 7 (pedido, validación en producción): editar un lead desde el panel, que el lead
 * creado a mano entre en la primera etapa del pipeline (y ponerlo o moverlo desde su ficha), y asignar la asesora con
 * una sola fuente (Chatwoot para el lead con conversación; el CRM para el que no tiene). PostgreSQL de verdad (PGlite
 * con el migrador real); nombres, teléfonos y correos inventados.
 */

let pg: PGlite;
const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const sellador = new SelladorBusqueda({ hmacClave: randomBytes(32) } as never);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

const PIPELINE_AUTO = process.env.CRM_PIPELINE_AUTO;
afterEach(() => {
  if (PIPELINE_AUTO === undefined) delete process.env.CRM_PIPELINE_AUTO;
  else process.env.CRM_PIPELINE_AUTO = PIPELINE_AUTO;
});

const db = () => baseConTransaccion(pg);
const sinChatwoot = { resolver: async () => assert.fail('no consulta Chatwoot') };
const pipelines = () => new CasosPipelineAsesoras(db() as never, cifrador as never, new Auditor(db() as never), sinChatwoot as never);
/** El alta a mano con la entrada real al pipeline estandarizado (sin sincronizador: no hace falta para el alta a mano). */
const crm = () => new CasosCrm(db() as never, cifrador, sellador, new Auditor(db() as never), new EntradaPipelineEstandar(db() as never, pipelines()));

async function admin(cuentaId: string): Promise<Contexto> {
  return contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']));
}

/** «Contact center» con «General» (regla `general`) y «Asesoría»: el pipeline estandarizado. */
async function estandar(cuentaId: string): Promise<{ pipelineId: string; general: string; asesoria: string }> {
  const ctx = await admin(cuentaId);
  const vista = await pipelines().crearPipeline(ctx, {
    nombre: `Contact center ${randomUUID().slice(0, 6)}`,
    equipo: 'contact_center',
    tipoPersona: 'lead',
    etapas: [{ nombre: 'General' }, { nombre: 'Asesoría' }],
  });
  const general = vista.etapas[0]!.id;
  await pg.query(`INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1, $2, 'general')`, [general, vista.id]);
  return { pipelineId: vista.id, general, asesoria: vista.etapas[1]!.id };
}

describe('5. editar un lead', () => {
  it('cambia nombre, teléfono, correo, servicio y notas; la auditoría dice qué campos, nunca los valores', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const lead = await crm().crearLead(ctx, { nombre: 'Lead [EJEMPLO]', telefono: '3001110001', canal: 'local' });
    const servicio = await crearServicio(pg, cuentaId, 'Plan [EJEMPLO]');
    const editado = await crm().editarLead(ctx, lead.id, {
      nombre: 'Lead Editado [EJEMPLO]',
      telefono: '300 111 0002',
      correo: 'lead@ejemplo.invalid',
      servicioInteresId: servicio,
      notas: 'Quiere asesoría en diciembre.',
    });
    assert.equal(editado.nombre, 'Lead Editado [EJEMPLO]');
    assert.equal(editado.telefono, '+573001110002');
    assert.equal(editado.servicioInteresId, servicio);
    assert.equal(editado.notas, 'Quiere asesoría en diciembre.');
    assert.equal(editado.canal, 'local', 'el canal no cambia');
    assert.equal((await crm().datosEdicionLead(ctx, lead.id)).correo, 'lead@ejemplo.invalid');
    const lectura = (await auditoriaDe(pg, 'lead_datos_edicion_leidos')).find(f => f.recurso_id === lead.id);
    assert.ok(lectura && !JSON.stringify(lectura).includes('ejemplo.invalid'), 'leer el correo queda auditado, sin el valor');
    const hash = await pg.query<{ telefono_hash: string }>(`SELECT telefono_hash FROM leads WHERE id = $1`, [lead.id]);
    assert.equal(hash.rows[0]!.telefono_hash, sellador.hash('+573001110002'), 'el hash sigue al teléfono nuevo');

    const traza = (await auditoriaDe(pg, 'lead_editado')).find(f => f.recurso_id === lead.id);
    assert.deepEqual(traza?.despues, { campos: ['correo', 'nombre', 'notas', 'servicioInteresId', 'telefono'] });
    assert.ok(!JSON.stringify(traza).includes('ejemplo.invalid'), 'sin datos de la persona en la auditoría');

    // Vaciar el correo y el servicio.
    const vaciado = await crm().editarLead(ctx, lead.id, { correo: null, servicioInteresId: null });
    assert.equal(vaciado.servicioInteresId, null);
    assert.equal((await crm().datosEdicionLead(ctx, lead.id)).correo, null);
  });

  it('rechaza lo que no se puede: canal u origen, teléfono de otro lead o de un cliente, servicio ajeno, lead convertido o inexistente, cuerpo vacío', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const lead = await crm().crearLead(ctx, { nombre: 'Uno [EJEMPLO]', telefono: '3002220001', canal: 'local' });
    await crm().crearLead(ctx, { nombre: 'Dos [EJEMPLO]', telefono: '3002220002', canal: 'local' });
    const cliente = await crearCliente(pg, cuentaId, { documento: null });
    await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE id = $1`, [cliente, sellador.hash('+573002220003')]);
    const otraCuenta = await crearCuenta(pg);
    const ajeno = await crearServicio(pg, otraCuenta, 'Ajeno [EJEMPLO]');

    await assert.rejects(crm().editarLead(ctx, lead.id, { canal: 'whatsapp' }), ErrorValidacion);
    await assert.rejects(crm().editarLead(ctx, lead.id, { utmOrigen: 'meta_ads' }), ErrorValidacion);
    await assert.rejects(crm().editarLead(ctx, lead.id, {}), ErrorValidacion);
    await assert.rejects(crm().editarLead(ctx, lead.id, { telefono: '123' }), ErrorValidacion);
    await assert.rejects(crm().editarLead(ctx, lead.id, { correo: 'no-es-correo' }), ErrorValidacion);
    await assert.rejects(crm().editarLead(ctx, lead.id, { telefono: '3002220002' }), ErrorConflicto);
    await assert.rejects(crm().editarLead(ctx, lead.id, { telefono: '3002220003' }), /cliente/);
    await assert.rejects(crm().editarLead(ctx, lead.id, { servicioInteresId: ajeno }), ErrorValidacion);
    await assert.rejects(crm().editarLead(ctx, randomUUID(), { nombre: 'Nadie' }), ErrorNoEncontrado);
    // El mismo teléfono que ya tiene no choca consigo mismo.
    assert.equal((await crm().editarLead(ctx, lead.id, { telefono: '3002220001' })).telefono, '+573002220001');

    await pg.query(`UPDATE leads SET estado = 'convertido' WHERE id = $1`, [lead.id]);
    await assert.rejects(crm().editarLead(ctx, lead.id, { nombre: 'Ya cliente' }), ErrorConflicto);
  });
});

describe('6. el lead creado a mano entra en el pipeline; desde su ficha se pone o se mueve', () => {
  it('con CRM_PIPELINE_AUTO=encendido entra en la primera etapa (regla general.alta_manual); apagado, no', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const { pipelineId, general } = await estandar(cuentaId);

    process.env.CRM_PIPELINE_AUTO = 'encendido';
    const puesto = await crm().crearLead(ctx, { nombre: 'A mano [EJEMPLO]', telefono: '3003330001', canal: 'local' });
    const pos = await pg.query<{ pipeline_id: string; etapa_id: string; fijada_a_mano: boolean }>(
      `SELECT pipeline_id, etapa_id, fijada_a_mano FROM pipeline_posiciones WHERE lead_id = $1`,
      [puesto.id],
    );
    assert.deepEqual(pos.rows[0], { pipeline_id: pipelineId, etapa_id: general, fijada_a_mano: false });
    const mov = await pg.query<{ regla_auto: string }>(`SELECT regla_auto FROM pipeline_movimientos WHERE lead_id = $1`, [puesto.id]);
    assert.equal(mov.rows[0]!.regla_auto, 'general.alta_manual');

    process.env.CRM_PIPELINE_AUTO = 'apagado';
    const sinPoner = await crm().crearLead(ctx, { nombre: 'Apagado [EJEMPLO]', telefono: '3003330002', canal: 'local' });
    assert.equal((await pg.query(`SELECT 1 FROM pipeline_posiciones WHERE lead_id = $1`, [sinPoner.id])).rows.length, 0);

    // Desde su ficha: dónde está (ninguno) y a dónde se le puede llevar; ponerlo con la ruta de siempre.
    const ubicacion = await pipelines().persona(ctx, 'lead', sinPoner.id);
    assert.equal(ubicacion.actual, null);
    assert.ok(ubicacion.pipelines.some(p => p.id === pipelineId));
    await pipelines().mover(ctx, pipelineId, { persona: { tipo: 'lead', id: sinPoner.id }, etapaId: general, desdeEtapaId: null });
    const despues = await pipelines().persona(ctx, 'lead', sinPoner.id);
    assert.equal(despues.actual?.etapaId, general);
    assert.equal(despues.actual?.pipeline.id, pipelineId);
  });

  it('la ubicación exige el módulo Pipeline y que la persona exista', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    await assert.rejects(pipelines().persona(ctx, 'lead', randomUUID()), ErrorNoEncontrado);
    await assert.rejects(pipelines().persona(ctx, 'otro', randomUUID()), ErrorValidacion);
    const sinModulo = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Sin módulos'));
    await assert.rejects(pipelines().persona(sinModulo, 'lead', randomUUID()), ErrorProhibido);
  });
});

describe('7. asignar la asesora de un lead, con una sola fuente', () => {
  function conversacion(id: number, identidadHash: string | null, ultimaActividad: number, ficha: { tipo: 'lead'; id: string } | null = null): ConversacionDerivada {
    return { id, identidadHash, ultimaActividad, ficha } as unknown as ConversacionDerivada;
  }

  it('conversacionDelLead: con teléfono decide el teléfono; sin identidad, la ficha; la más reciente', () => {
    const leadId = randomUUID();
    const foto = [conversacion(1, 'h', 10), conversacion(2, 'h', 20), conversacion(3, 'otro', 30), conversacion(4, null, 40, { tipo: 'lead', id: leadId })];
    assert.equal(conversacionDelLead(foto, leadId, 'h')?.id, 4);
    assert.equal(conversacionDelLead(foto.slice(0, 3), leadId, 'h')?.id, 2);
    assert.equal(conversacionDelLead(foto.slice(0, 3), leadId, 'nadie'), null);
  });

  it('sin conversación vive en el CRM; con conversación se asigna en Chatwoot y exige el vínculo; con auditoría', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const ana = await crearUsuario(pg, cuentaId, 'Ana del CRM', ['ASESOR']);
    const bea = await crearUsuario(pg, cuentaId, 'Bea del CRM', ['ASESOR']);
    await pg.query(`INSERT INTO usuarios_chatwoot (cuenta_id, usuario_id, chatwoot_user_id) VALUES ($1, $2, 11)`, [cuentaId, ana]);
    const aMano = await crm().crearLead(ctx, { nombre: 'A mano [EJEMPLO]', telefono: '3004440001', canal: 'local' });
    const deWhatsapp = await crm().crearLead(ctx, { nombre: 'WhatsApp [EJEMPLO]', telefono: '3004440002', canal: 'whatsapp' });
    const foto = [conversacion(77, sellador.hash('+573004440002'), 100)];
    const llamadas: [number, number | null][] = [];
    const chatwoot = { configurada: () => true, asignarConversacion: async (c: number, u: number | null) => void llamadas.push([c, u]) };
    const casos = new CasosAsesoraLead(db() as never, new Auditor(db() as never), { todas: () => foto } as never, chatwoot as never);

    const lista = await casos.asesoras(ctx);
    assert.deepEqual(
      lista.filter(a => a.usuarioId === ana || a.usuarioId === bea).map(a => [a.nombre, a.enChatwoot]),
      [['Ana del CRM', true], ['Bea del CRM', false]],
    );

    // Sin conversación: solo el CRM, a cualquiera.
    const r1 = await casos.asignar(ctx, aMano.id, { usuarioId: bea });
    assert.deepEqual(r1, { leadId: aMano.id, asignadoA: { id: bea, nombre: 'Bea del CRM' }, enChatwoot: false });
    assert.equal(llamadas.length, 0);

    // Con conversación: a Bea (sin vínculo) no; a Ana sí, en Chatwoot y en el CRM a la vez.
    await assert.rejects(casos.asignar(ctx, deWhatsapp.id, { usuarioId: bea }), ErrorConflicto);
    const r2 = await casos.asignar(ctx, deWhatsapp.id, { usuarioId: ana });
    assert.equal(r2.enChatwoot, true);
    assert.deepEqual(llamadas, [[77, 11]]);
    const fila = await pg.query<{ asignado_a: string | null }>(`SELECT asignado_a FROM leads WHERE id = $1`, [deWhatsapp.id]);
    assert.equal(fila.rows[0]!.asignado_a, ana);
    // Sin asignar: también en Chatwoot.
    await casos.asignar(ctx, deWhatsapp.id, { usuarioId: null });
    assert.deepEqual(llamadas[1], [77, null]);

    const traza = (await auditoriaDe(pg, 'lead_asignado')).find(f => f.recurso_id === deWhatsapp.id && f.despues.asignadoA === ana);
    assert.deepEqual(traza?.despues, { asignadoA: ana, enChatwoot: true, chatwootConversacionId: 77 });

    await assert.rejects(casos.asignar(ctx, aMano.id, { usuarioId: 'Ana' }), ErrorValidacion);
    await assert.rejects(casos.asignar(ctx, aMano.id, { usuarioId: randomUUID() }), ErrorNoEncontrado);
    await assert.rejects(casos.asignar(ctx, randomUUID(), { usuarioId: ana }), ErrorNoEncontrado);
  });

  it('con ámbito «propios» solo se toma un lead sin asesora o se suelta uno propio', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const ana = await crearUsuario(pg, cuentaId, 'Ana del CRM', ['ASESOR']);
    const bea = await crearUsuario(pg, cuentaId, 'Bea del CRM', ['ASESOR']);
    const lead = await crm().crearLead(ctx, { nombre: 'Libre [EJEMPLO]', telefono: '3005550001', canal: 'local' });
    const casos = new CasosAsesoraLead(db() as never, new Auditor(db() as never), { todas: () => [] } as never, null);
    const comoAna = contextoDe(cuentaId, ana);
    const comoBea = contextoDe(cuentaId, bea);
    const ambito = await pg.query<{ ambito: string }>(
      `SELECT rp.ambito FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE r.codigo = 'ASESOR' AND rp.permiso_codigo = 'lead:leer'`,
    );
    if (ambito.rows[0]?.ambito !== 'propios') {
      // La matriz da a ASESOR Leads con ámbito «todos»: entonces reasigna como la jefatura (lo cubre la prueba anterior).
      assert.equal((await casos.asignar(comoAna, lead.id, { usuarioId: bea })).asignadoA?.id, bea);
      return;
    }
    await assert.rejects(casos.asignar(comoAna, lead.id, { usuarioId: bea }), ErrorProhibido);
    assert.equal((await casos.asignar(comoAna, lead.id, { usuarioId: ana })).asignadoA?.id, ana);
    // Ya es de Ana: para Bea no existe (ámbito «propios», 404 sin confirmar que existe).
    await assert.rejects(casos.asignar(comoBea, lead.id, { usuarioId: bea }), ErrorNoEncontrado);
    await assert.rejects(casos.asignar(comoBea, lead.id, { usuarioId: null }), ErrorNoEncontrado);
    assert.equal((await casos.asignar(comoAna, lead.id, { usuarioId: null })).asignadoA, null);
  });

  it('la asesora (ámbito «propios») queda a cargo del lead que crea; la jefatura lo deja sin asignar', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const ana = await crearUsuario(pg, cuentaId, 'Ana del CRM', ['ASESOR']);
    const ambito = await pg.query<{ ambito: string }>(
      `SELECT rp.ambito FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id WHERE r.codigo = 'ASESOR' AND rp.permiso_codigo = 'lead:leer'`,
    );
    const suyo = await crm().crearLead(contextoDe(cuentaId, ana), { nombre: 'De Ana [EJEMPLO]', telefono: '3006660001', canal: 'whatsapp' });
    const deJefatura = await crm().crearLead(ctx, { nombre: 'De jefatura [EJEMPLO]', telefono: '3006660002', canal: 'local' });
    const asignado = async (id: string) => (await pg.query<{ asignado_a: string | null }>(`SELECT asignado_a FROM leads WHERE id = $1`, [id])).rows[0]!.asignado_a;
    assert.equal(await asignado(suyo.id), ambito.rows[0]?.ambito === 'propios' ? ana : null);
    assert.equal(await asignado(deJefatura.id), null);
  });

  it('la lista de asesoras y la asignación solo ofrecen a quien tiene el módulo Leads', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = await admin(cuentaId);
    const ana = await crearUsuario(pg, cuentaId, 'Ana del CRM', ['ASESOR']);
    const doctora = await crearUsuario(pg, cuentaId, 'Profesional [EJEMPLO]', ['PROFESIONAL']);
    const casos = new CasosAsesoraLead(db() as never, new Auditor(db() as never), { todas: () => [] } as never, null);
    const ids = (await casos.asesoras(ctx)).map(a => a.usuarioId);
    assert.ok(ids.includes(ana));
    assert.ok(!ids.includes(doctora), 'el profesional no trabaja leads');
    const lead = await crm().crearLead(ctx, { nombre: 'Libre [EJEMPLO]', telefono: '3006660003', canal: 'local' });
    await assert.rejects(casos.asignar(ctx, lead.id, { usuarioId: doctora }), ErrorNoEncontrado);
  });

  it('sin el módulo Leads no se ve ni se asigna', async () => {
    const cuentaId = await crearCuenta(pg);
    const nadie = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Sin módulos'));
    const casos = new CasosAsesoraLead(db() as never, new Auditor(db() as never), null, null);
    await assert.rejects(casos.asesoras(nadie), ErrorProhibido);
    await assert.rejects(casos.asignar(nadie, randomUUID(), { usuarioId: null }), ErrorProhibido);
  });
});
