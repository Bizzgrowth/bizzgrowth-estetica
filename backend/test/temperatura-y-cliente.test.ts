import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { PipelineVista } from '../../contratos/src/index';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { EtiquetasTemperatura } from '../src/modulos/crm/etiquetas-temperatura';
import { TemperaturaDesdeEtiquetas } from '../src/modulos/crm/temperatura-desde-etiquetas';
import { ReceptorWebhookChatwoot } from '../src/modulos/chatwoot-webhook/receptor-chatwoot';
import { CasosFichaIa } from '../src/modulos/modulo-ia/casos-ficha-ia';
import { RegistroReceptorEtiquetas } from '../src/modulos/pipeline-asesoras/acciones-etiqueta';
import { CasosAccionesPipeline } from '../src/modulos/pipeline-asesoras/casos-acciones-pipeline';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { EjecutorAccionesPipeline } from '../src/modulos/pipeline-asesoras/ejecutor-acciones-pipeline';
import { decidir, objetivoDe, SIN_SENALES_CRM, type SenalesConversacion } from '../src/modulos/pipeline-asesoras/reglas-pipeline-automatico';
import { CasosScoring } from '../src/modulos/scoring/casos-scoring';
import { sembrarScoring } from '../src/modulos/scoring/criterios-iniciales';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import type { Contexto } from '../src/nucleo/contexto';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * contra PostgreSQL real (PGlite) con las migraciones del migrador (también la 120):
 *
 *  A. La temperatura a mano: la etiqueta `frio`/`tibio`/`caliente` que pone una asesora en Chatwoot la fija en el CRM
 *     (y no la que acaba de poner el propio CRM); quitarla la devuelve a automática; reclasificar en el CRM también queda
 *     a mano; el recálculo no la pisa; una persona que mueve la tarjeta de etapa la suelta y el motor automático no; la
 *     vuelta de etiquetas escribe lo puesto a mano sin esperar; el servicio de interés que dejó la asesora cuenta
 *     para el puntaje.
 *  B. La ficha que lee el agente trae el servicio de interés del lead (el que puso la asesora).
 *  C. A «Clientes» con una sola lógica: la etiqueta `cita-agendada` lleva a «Asesoría» (también con la conversación
 *     resuelta); el pipeline automático encola en esa etapa solo «Marcar como cliente»; sin datos, queda pendiente con su
 *     motivo y el CRM la pasa sola en cuanto estén.
 * Datos inventados ([EJEMPLO]); celulares 300 000 xx xx.
 */

const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const sellador = { hash: (t: string) => `h:${t}` };

let pg: PGlite;
let cuentaId = '';
let admin: Contexto;
let asesora: Contexto;
let n = 500;
let servicioCaro = '';

const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const crm = () => new CasosCrm(db() as never, cifrador as never, sellador as never, auditor() as never);
const routingFalso = { reenrutarCuenta: async () => ({ enrutados: 0, sinRouting: 0 }) };
const scoring = () => new CasosScoring(db() as never, cifrador as never, auditor(), { todas: () => [], alCambiar: () => {} } as never, routingFalso as never);
const casos = () => new CasosPipelineAsesoras(db() as never, cifrador as never, auditor(), { resolver: async () => assert.fail('sin Chatwoot') } as never);
const acciones = () => new CasosAccionesPipeline(db() as never, auditor());
const ejecutor = () =>
  new EjecutorAccionesPipeline(
    db() as never,
    { modoProceso: 'api' } as never,
    { estado: () => ({ disponible: true }), todas: () => [] } as never,
    { configurada: () => true, cambiarEtiquetas: async () => undefined } as never,
    { enviar: async () => ({ estado: 200 }) },
    undefined,
    undefined,
    crm(),
  );

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  await pg.query(`UPDATE cuentas SET estado = 'archivada'`);
  cuentaId = await crearCuenta(pg);
  admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gestión [EJEMPLO]', ['ADMIN']));
  asesora = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]', ['ASESOR']));
  // Los criterios con los que arranca una cuenta: sin ellos, todo lead puntúa 50.
  await sembrarScoring(db() as never, cuentaId);
  servicioCaro = await crearServicio(pg, cuentaId, 'Lipoescultura [EJEMPLO]');
  await pg.query(`UPDATE servicios SET precio_referencia_cop = 9000000 WHERE id = $1`, [servicioCaro]);
});

after(async () => {
  await pg.close();
});

afterEach(() => {
  delete process.env.CRM_PIPELINE_ACCIONES;
  delete process.env.CRM_ETIQUETAS_TEMPERATURA;
});

const celular = () => `+57300000${String(n++).padStart(4, '0')}`;

async function lead(d: { primerApellido?: string | null; servicioId?: string | null } = {}): Promise<{ id: string; tel: string; hash: string }> {
  const id = randomUUID();
  const tel = celular();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, nombres_cifrado, primer_apellido_cifrado, servicio_interes_id)
     VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo',$6,$7,$8)`,
    [id, cuentaId, cifrador.cifrar('Perfil [EJEMPLO]'), cifrador.cifrar(tel), sellador.hash(tel), cifrador.sellar('Ana María'),
      cifrador.sellar(d.primerApellido === undefined ? 'Ejemplo' : d.primerApellido), d.servicioId ?? null],
  );
  return { id, tel, hash: sellador.hash(tel) };
}

const puntaje = async (leadId: string) =>
  (await pg.query<{ nivel: string; score: number; nivel_fijado: string | null; fijado_vista: string | null; fijado_por_nombre: string | null; detalle: any }>(
    `SELECT nivel, score, nivel_fijado, fijado_vista, fijado_por_nombre, detalle FROM lead_scores WHERE lead_id = $1`,
    [leadId],
  )).rows[0] ?? null;
const filaLead = async (id: string) =>
  (await pg.query<{ estado: string; cliente_id: string | null; motivo: string | null; desde: Date | null }>(
    `SELECT estado, cliente_id, paso_cliente_pendiente_motivo AS motivo, paso_cliente_pendiente_desde AS desde FROM leads WHERE id = $1`,
    [id],
  )).rows[0]!;

/** Una conversación de la foto del sincronizador con lo mínimo que miran las etiquetas. */
function conversacion(id: number, l: { id: string; hash: string }, etiquetas: string[] = []) {
  return { id, bandejaId: 4, estado: 'open', creadaEn: Date.now(), ultimaActividad: Date.now(), etiquetas, identidadHash: l.hash, ficha: { tipo: 'lead', id: l.id.toLowerCase() }, mensajesCompletos: true };
}

/** Un pipeline de leads con General, Potencial y Asesoría (con sus reglas automáticas, 057). */
async function pipeline(): Promise<{ p: PipelineVista; etapa: (nombre: string) => string }> {
  let p: PipelineVista = await casos().crearPipeline(admin, { nombre: `P ${randomUUID().slice(0, 6)}`, equipo: 'contact_center', tipoPersona: 'lead' });
  for (const nombre of ['General', 'Potencial', 'Asesoría']) p = await casos().crearEtapa(admin, p.id, { nombre });
  const etapa = (nombre: string) => p.etapas.find(e => e.nombre === nombre)!.id;
  for (const [nombre, regla] of [['General', 'general'], ['Potencial', 'potencial'], ['Asesoría', 'asesoria']]) {
    await pg.query(`INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1,$2,$3)`, [etapa(nombre!), p.id, regla]);
  }
  return { p, etapa };
}

//*****************************************************************//
//****  A. Temperatura a mano                                    ****//
//*****************************************************************//

describe(' A · la etiqueta de Chatwoot es una temperatura a mano', () => {
  function desdeEtiquetas(convs: ReturnType<typeof conversacion>[], propio: (c: number, nivel: string) => boolean = () => false) {
    const pedidas: string[] = [];
    const t = new TemperaturaDesdeEtiquetas(db() as never, { todas: () => convs } as never, scoring(), {
      esPropio: (c: number, nivel: string) => propio(c, nivel),
      reconciliarLead: async (id: string) => {
        pedidas.push(id);
        return {} as never;
      },
    });
    return { t, pedidas };
  }

  it('una asesora pone «caliente» en una conversación con «tibio»: queda a mano (etiqueta), el recálculo no la pisa y se quita «tibio» ya', async () => {
    const l = await lead();
    await scoring().recalcular(admin);
    const antes = await puntaje(l.id);
    assert.notEqual(antes?.nivel, 'caliente', 'el lead de prueba no es caliente por sí solo');
    const { t, pedidas } = desdeEtiquetas([conversacion(7001, l, ['caliente', 'tibio'])]);
    assert.equal(await t.aplicar(cuentaId, 7001, { anadidas: ['caliente'], quitadas: [], actuales: ['caliente', 'tibio'] }), 'fijada');
    const s = await puntaje(l.id);
    assert.deepEqual([s?.nivel, s?.nivel_fijado, s?.fijado_vista], ['caliente', 'caliente', 'etiqueta_chatwoot']);
    assert.deepEqual(pedidas, [l.id], 'la vuelta de un lead quita la otra temperatura al instante');
    await scoring().recalcular(admin);
    assert.equal((await puntaje(l.id))?.nivel, 'caliente', 'el recálculo no la pisa');
    // El tablero del CRM la enseña a mano, con dónde.
    const k = await scoring().kanban(admin);
    const tarjeta = [...k.caliente, ...k.tibio, ...k.frio].find(x => x.leadId === l.id);
    assert.equal(tarjeta?.temperaturaFijada?.vista, 'etiqueta_chatwoot');
    const fijadas = (await auditoriaDe(pg, 'lead_temperatura_fijada')).filter(a => a.recurso_id === l.id);
    assert.equal(fijadas.length, 1);
    assert.equal(fijadas[0]!.despues.vista, 'etiqueta_chatwoot');
  });

  it('no toma por decisión de una persona la etiqueta que acaba de poner el CRM, ni la que coincide con la automática', async () => {
    const l = await lead();
    await scoring().recalcular(admin);
    const auto = (await puntaje(l.id))!.nivel;
    const otro = auto === 'caliente' ? 'frio' : 'caliente';
    const propia = desdeEtiquetas([conversacion(7002, l)], (_c, nivel) => nivel === otro);
    assert.equal(await propia.t.aplicar(cuentaId, 7002, { anadidas: [otro], quitadas: [], actuales: [otro] }), 'propia');
    const igual = desdeEtiquetas([conversacion(7002, l)]);
    assert.equal(await igual.t.aplicar(cuentaId, 7002, { anadidas: [auto], quitadas: [], actuales: [auto] }), 'propia');
    assert.equal(await igual.t.aplicar(cuentaId, 7002, { anadidas: ['frio', 'tibio'], quitadas: [], actuales: ['frio', 'tibio'] }), 'ambigua');
    assert.equal((await puntaje(l.id))?.nivel_fijado, null);
  });

  it('el webhook de Chatwoot la aplica aunque las reglas de etiqueta y Meta estén apagadas (firma, cuenta y bandeja, sí)', async () => {
    const SECRETO = 'secretoChatwootFalsoD309abcd1234';
    const entorno = { CRM_ACCIONES_ETIQUETA: 'encendido', CRM_CHATWOOT_WEBHOOK_SECRETO: SECRETO, CHATWOOT_CUENTA_ID: '1', CRM_ACCIONES_ETIQUETA_BANDEJAS: '4' } as NodeJS.ProcessEnv;
    const vistos: unknown[] = [];
    const receptor = new ReceptorWebhookChatwoot(db() as never, new RegistroReceptorEtiquetas(), {
      aplicar: async (_cuenta: string, conversacionId: number, cambio: unknown) => {
        vistos.push({ conversacionId, cambio });
        return 'fijada' as const;
      },
    });
    const ahora = new Date();
    const cuerpo = JSON.stringify({
      event: 'conversation_updated', id: 7020, inbox_id: 4, account: { id: 1 }, updated_at: 1, labels: ['frio'],
      changed_attributes: [{ label_list: { previous_value: ['tibio'], current_value: ['frio'] } }],
    });
    const marca = String(Math.floor(ahora.getTime() / 1000));
    const firma = `sha256=${createHmac('sha256', SECRETO).update(`${marca}.${cuerpo}`).digest('hex')}`;
    const r = await receptor.recibir({ cuerpoCrudo: cuerpo, firma, marca, entrega: randomUUID() }, ahora, entorno);
    assert.deepEqual([r.procesado, r.temperatura], [true, 'fijada']);
    assert.deepEqual(vistos, [{ conversacionId: 7020, cambio: { anadidas: ['frio'], quitadas: ['tibio'], actuales: ['frio'] } }]);
    // Otra bandeja: no se mira.
    const otra = cuerpo.replace('"inbox_id":4', '"inbox_id":9');
    const firmaOtra = `sha256=${createHmac('sha256', SECRETO).update(`${marca}.${otra}`).digest('hex')}`;
    assert.equal((await receptor.recibir({ cuerpoCrudo: otra, firma: firmaOtra, marca, entrega: randomUUID() }, ahora, entorno)).temperatura, undefined);
    assert.equal(vistos.length, 1);
  });

  it('quitar la etiqueta puesta a mano sin poner otra la devuelve a automática', async () => {
    const l = await lead();
    await scoring().recalcular(admin);
    const { t } = desdeEtiquetas([conversacion(7003, l)]);
    await t.aplicar(cuentaId, 7003, { anadidas: ['caliente'], quitadas: [], actuales: ['caliente'] });
    assert.equal((await puntaje(l.id))?.nivel_fijado, 'caliente');
    assert.equal(await t.aplicar(cuentaId, 7003, { anadidas: [], quitadas: ['caliente'], actuales: [] }), 'soltada');
    assert.equal((await puntaje(l.id))?.nivel_fijado, null);
  });

  it('cuánto dura: una persona que mueve la tarjeta de etapa la suelta; el pipeline automático no', async () => {
    const { p, etapa } = await pipeline();
    const a = await lead();
    const b = await lead();
    await scoring().recalcular(admin);
    for (const l of [a, b]) await scoring().reclasificar(admin, l.id, { nivel: 'caliente', justificacion: 'Viene recomendada [EJEMPLO]' });
    // El motor mueve a «b»: sigue a mano.
    await casos().moverAutomatico({ cuentaId, pipelineId: p.id, etapaId: etapa('Potencial'), leadId: b.id, conversacionId: null, regla: 'potencial.prueba', desdeEtapaId: null, soloSiAutomatica: true });
    assert.equal((await puntaje(b.id))?.nivel_fijado, 'caliente');
    // Una asesora mueve a «a»: vuelve a automática (con la del puntaje guardado).
    await casos().mover(asesora, p.id, { persona: { tipo: 'lead', id: a.id }, etapaId: etapa('Potencial') });
    const s = await puntaje(a.id);
    assert.equal(s?.nivel_fijado, null);
    const soltadas = (await auditoriaDe(pg, 'lead_temperatura_automatica')).filter(x => x.recurso_id === a.id);
    assert.equal(soltadas.at(-1)?.despues.vista, 'cambio_de_etapa');
  });

  it('la vuelta de etiquetas escribe lo puesto a mano sin esperar los 15 minutos; lo automático, sí espera', async () => {
    process.env.CRM_ETIQUETAS_TEMPERATURA = 'encendido';
    const manual = await lead();
    const auto = await lead();
    await scoring().recalcular(admin);
    await scoring().reclasificar(admin, manual.id, { nivel: 'caliente', justificacion: 'Lo pidió [EJEMPLO]' });
    const escritas: number[] = [];
    const etiquetas = new EtiquetasTemperatura(
      db() as never,
      { modoProceso: 'api' } as never,
      { estado: () => ({ disponible: true }), todas: () => [conversacion(7010, manual), conversacion(7011, auto)] } as never,
      { configurada: () => true, cambiarEtiquetas: async (c: number) => void escritas.push(c) } as never,
    );
    const r = await etiquetas.reconciliar(Date.now());
    assert.deepEqual(escritas, [7010]);
    assert.equal(r.esperando, 1);
    assert.equal(etiquetas.esPropio(7010, 'caliente'), true, 'el receptor del webhook sabrá que esta la puso el CRM');
  });

  it('lo que la asesora dejó en la ficha cuenta para el puntaje: el servicio de interés del lead', async () => {
    const con = await lead({ servicioId: servicioCaro });
    const sin = await lead();
    await scoring().recalcular(admin);
    const aporte = (d: any) => (Array.isArray(d) ? d : []).filter((x: any) => x.codigo === 'servicio' || x.codigo === 'ticket').reduce((t: number, x: any) => t + Number(x.aporte ?? 0), 0);
    assert.ok(aporte((await puntaje(con.id))?.detalle) > 0, 'con servicio de interés, aporta');
    assert.equal(aporte((await puntaje(sin.id))?.detalle), 0);
    assert.ok((await puntaje(con.id))!.score > (await puntaje(sin.id))!.score);
  });
});

//*****************************************************************//
//****  B. La ficha del agente                                   ****//
//*****************************************************************//

describe(' B · la ficha que lee el agente trae lo que dejó la asesora', () => {
  it('el servicio de interés del lead llega como campo de la ficha (fuente crm) y no figura como faltante', async () => {
    const l = await lead({ servicioId: servicioCaro });
    const fichas = new CasosFichaIa(db() as never, cifrador, auditor());
    const f = await fichas.leerParaAgente(cuentaId, { tipo: 'lead', id: l.id });
    assert.deepEqual([f.campos['servicioInteres']?.valor, f.campos['servicioInteres']?.fuente], ['Lipoescultura [EJEMPLO]', 'crm']);
    assert.deepEqual([f.campos['nombres']?.valor, f.campos['apellidos']?.valor], ['Ana María', 'Ejemplo']);
    assert.equal(f.faltan.apartar.some(x => x.campo === 'servicioInteres' || x.campo === 'nombres' || x.campo === 'apellidos'), false);
    const sin = await fichas.leerParaAgente(cuentaId, { tipo: 'lead', id: (await lead()).id });
    assert.equal(sin.campos['servicioInteres'], undefined);
  });
});

//*****************************************************************//
//****  C. A Clientes con una sola lógica                       ****//
//*****************************************************************//

describe(' C · quien queda con cita pasa a Clientes por «Marcar como cliente» de su etapa', () => {
  const conv = (cambios: Partial<SenalesConversacion> = {}): SenalesConversacion => ({
    estado: 'open', etiquetas: [], intenciones: [], pasoAgenda: null, creadaEn: 0, ultimoEntrante: null, ultimoNegocio: null, ...cambios,
  });

  it('la etiqueta `cita-agendada` lleva a Asesoría, también con la conversación resuelta y la tarjeta movida a mano', () => {
    assert.deepEqual(objetivoDe(conv({ etiquetas: ['cita-agendada'] }), SIN_SENALES_CRM), { regla: 'asesoria', motivo: 'etiqueta_cita_agendada' });
    const destinos = new Map([['general', 'e-gen'], ['asesoria', 'e-val']] as const);
    const actual = { etapaId: 'e-gen', regla: 'general' as const, fijada: true, movidoEn: 0 };
    const d = decidir(actual, conv({ estado: 'resolved', etiquetas: ['cita-agendada'] }), SIN_SENALES_CRM, destinos as never);
    assert.deepEqual(d, { mover: true, etapaId: 'e-val', regla: 'asesoria', motivo: 'etiqueta_cita_agendada', tipo: 'avance_claro' });
    // La reserva de la IA confirmada (la agende la IA o la confirme una asesora), igual con la conversación resuelta.
    const r = decidir({ ...actual, fijada: false }, conv({ estado: 'resolved' }), { ...SIN_SENALES_CRM, reservaIa: 'confirmada' }, destinos as never);
    assert.equal(r.mover && r.etapaId, 'e-val');
    // Resuelta y sin cita: la tarjeta sigue congelada.
    assert.deepEqual(decidir(actual, conv({ estado: 'resolved', pasoAgenda: 'interes' }), SIN_SENALES_CRM, destinos as never), { mover: false, razon: 'resuelta' });
  });

  it('el pipeline automático encola en Asesoría solo «Marcar como cliente» (no las demás acciones) y el ejecutor la pasa a Clientes', async () => {
    process.env.CRM_PIPELINE_ACCIONES = 'encendido';
    const { p, etapa } = await pipeline();
    await acciones().crear(admin, etapa('Asesoría'), { tipo: 'marcar_cliente', nombre: 'Marcar como cliente' });
    await acciones().crear(admin, etapa('Asesoría'), { tipo: 'etiqueta_chatwoot', nombre: 'Etiqueta', etiqueta: 'asesoria' });
    const l = await lead();
    await casos().moverAutomatico({ cuentaId, pipelineId: p.id, etapaId: etapa('Asesoría'), leadId: l.id, conversacionId: null, regla: 'asesoria.reserva_confirmada', desdeEtapaId: null, soloSiAutomatica: true });
    const encoladas = (await pg.query<{ tipo: string; origen: string }>(`SELECT tipo, origen FROM pipeline_acciones_pendientes WHERE lead_id = $1`, [l.id])).rows;
    assert.deepEqual(encoladas, [{ tipo: 'marcar_cliente', origen: 'automatico' }]);
    const r = await ejecutor().ejecutar(new Date(Date.now() + 1_000), { CRM_PIPELINE_ACCIONES: 'encendido' } as NodeJS.ProcessEnv);
    assert.equal(r.hechas, 1);
    const fila = await filaLead(l.id);
    assert.equal(fila.estado, 'convertido');
    assert.ok(fila.cliente_id);
    assert.equal((await pg.query(`SELECT 1 FROM pipeline_posiciones WHERE lead_id = $1`, [l.id])).rows.length, 0, 'sale del tablero de leads');
  });

  it('sin datos: queda pendiente con el motivo (en la tarjeta del CRM), y el CRM la pasa sola en cuanto la asesora o la IA los completan', async () => {
    process.env.CRM_PIPELINE_ACCIONES = 'encendido';
    const { p, etapa } = await pipeline();
    await acciones().crear(admin, etapa('Asesoría'), { tipo: 'marcar_cliente', nombre: 'Marcar como cliente' });
    const l = await lead({ primerApellido: null });
    await casos().mover(asesora, p.id, { persona: { tipo: 'lead', id: l.id }, etapaId: etapa('Asesoría') });
    const r = await ejecutor().ejecutar(new Date(Date.now() + 1_000), { CRM_PIPELINE_ACCIONES: 'encendido' } as NodeJS.ProcessEnv);
    assert.equal(r.omitidas, 1);
    const pendiente = await filaLead(l.id);
    assert.equal(pendiente.estado, 'nuevo');
    assert.match(pendiente.motivo ?? '', /primer apellido/i);
    const omitida = (await pg.query<{ ultimo_error: string }>(`SELECT ultimo_error FROM pipeline_acciones_pendientes WHERE lead_id = $1`, [l.id])).rows[0]!;
    assert.match(omitida.ultimo_error, /Queda pendiente/);
    await scoring().recalcular(admin);
    const k = await scoring().kanban(admin);
    const tarjeta = [...k.caliente, ...k.tibio, ...k.frio].find(x => x.leadId === l.id);
    assert.match(tarjeta?.pasoClientePendiente?.motivo ?? '', /primer apellido/i);
    assert.equal(tarjeta?.pasoClientePendiente?.etapa, 'Asesoría');
    // Sigue faltando: no pasa, sigue pendiente.
    assert.deepEqual(await ejecutor().reintentarPasosPendientes(), { pasados: 0, siguen: 1, soltados: 0 });
    // La asesora (o la IA) completa el apellido: el CRM la pasa sola, sin que nadie vuelva a mover la tarjeta.
    await pg.query(`UPDATE leads SET primer_apellido_cifrado = $2 WHERE id = $1`, [l.id, cifrador.sellar('Ejemplo')]);
    assert.deepEqual(await ejecutor().reintentarPasosPendientes(), { pasados: 1, siguen: 0, soltados: 0 });
    const hecha = await filaLead(l.id);
    assert.equal(hecha.estado, 'convertido');
    assert.equal(hecha.motivo, null);
  });

  it('si ya no está en esa etapa, deja de estar pendiente', async () => {
    process.env.CRM_PIPELINE_ACCIONES = 'encendido';
    const { p, etapa } = await pipeline();
    await acciones().crear(admin, etapa('Asesoría'), { tipo: 'marcar_cliente', nombre: 'Marcar como cliente' });
    const l = await lead({ primerApellido: null });
    await casos().mover(asesora, p.id, { persona: { tipo: 'lead', id: l.id }, etapaId: etapa('Asesoría') });
    await ejecutor().ejecutar(new Date(Date.now() + 1_000), { CRM_PIPELINE_ACCIONES: 'encendido' } as NodeJS.ProcessEnv);
    assert.ok((await filaLead(l.id)).motivo);
    await casos().mover(asesora, p.id, { persona: { tipo: 'lead', id: l.id }, etapaId: etapa('Potencial') });
    const r = await ejecutor().reintentarPasosPendientes();
    assert.equal(r.soltados >= 1, true);
    assert.equal((await filaLead(l.id)).motivo, null);
  });
});
