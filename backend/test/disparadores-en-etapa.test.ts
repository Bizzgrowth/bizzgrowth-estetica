import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  fraseEnEtapa,
  horasDePlazo,
  plazoEnPalabras,
  plazoEnUnidad,
  validarEntradaDisparador,
  type PipelineVista,
} from '../../contratos/src/index';
import { CasosDisparadores } from '../src/modulos/pipeline-asesoras/casos-disparadores';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import {
  claveEstancia,
  cumpleCondicion,
  estanciaQueVence,
  motivoParaNoEjecutar,
  type DisparadorMotor,
} from '../src/modulos/pipeline-asesoras/disparadores';
import { MotorDisparadores } from '../src/modulos/pipeline-asesoras/motor-disparadores';
import { conversacionMasReciente } from '../src/modulos/pipeline-asesoras/persona-de-conversacion';
import {
  CRON_VENCIMIENTOS_DISPARADORES,
  TRABAJO_VENCIMIENTOS_DISPARADORES,
  TrabajoVencimientosDisparadores,
} from '../src/modulos/pipeline-asesoras/vencimientos-disparadores';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Disparadores «lleva un tiempo en una etapa» (migración 167), contra PostgreSQL real (PGlite) y con dobles de
 * Chatwoot (ninguna prueba sale a la red). Todo dato es inventado ([EJEMPLO]).
 *
 * Lo que se fija:
 * - reglas puras: el plazo en palabras y en horas, la frase, la estancia (otra etapa, antes de activarlo, vencimiento),
 *   el motivo para no ejecutar (salió, volvió a entrar, etiqueta de excepción) y la validación;
 * - el trabajo periódico de la cola: apagado no hace nada; programa cada estancia una sola vez, pendiente hasta que
 *   vence; quien ya estaba antes de activarlo no cuenta; cancela lo de quien salió de la etapa o de un disparador apagado;
 * - la ejecución: antes de vencer no pasa nada; al vencer, vuelve a mirar y actúa una vez; si salió (aunque el trabajo
 *   no lo haya cancelado) o tiene la etiqueta de excepción, «omitida»; mover no necesita conversación.
 */

const HORA = 3_600_000;
const DIA = 24 * HORA;
const ETAPA = '11111111-1111-4111-8111-111111111111';

function disparador(o: Partial<DisparadorMotor> = {}): DisparadorMotor {
  return {
    id: randomUUID(),
    cuentaId: 'c',
    nombre: 'Seguimiento [EJEMPLO]',
    condicion: 'en_etapa',
    palabras: [],
    modoPalabras: 'alguna',
    lineas: [],
    horas: 48,
    temperatura: null,
    origen: null,
    etapaCondicionId: ETAPA,
    salvoEtiqueta: null,
    unaVez: true,
    accion: 'nota',
    activoDesde: 1_000,
    ...o,
  };
}

describe('En una etapa · reglas puras', () => {
  it('el plazo: en palabras, en días solo si es exacto, y del formulario a horas', () => {
    assert.equal(plazoEnPalabras(1), '1 hora');
    assert.equal(plazoEnPalabras(5), '5 horas');
    assert.equal(plazoEnPalabras(24), '1 día');
    assert.equal(plazoEnPalabras(48), '2 días');
    assert.equal(plazoEnPalabras(36), '36 horas');
    assert.deepEqual(plazoEnUnidad(72), { cantidad: 3, unidad: 'dias' });
    assert.deepEqual(plazoEnUnidad(30), { cantidad: 30, unidad: 'horas' });
    assert.equal(horasDePlazo(2, 'dias'), 48);
    assert.equal(horasDePlazo(6, 'horas'), 6);
    assert.equal(horasDePlazo(0, 'dias'), null);
    assert.equal(horasDePlazo(1.5, 'horas'), null);
    assert.equal(fraseEnEtapa(48, 'Pendiente seguimiento diario'), 'Si lleva 2 días en Pendiente seguimiento diario');
    assert.equal(fraseEnEtapa(48, 'Pendiente datos', 'datos-minimos'), 'Si lleva 2 días en Pendiente datos (salvo si tiene la etiqueta «datos-minimos»)');
  });

  it('la estancia: solo en la etapa que mira, desde que está activo, y vence a la entrada más el plazo', () => {
    const d = disparador({ activoDesde: 10 * DIA });
    const p = { tipo: 'lead' as const, personaId: 'AAAA', etapaId: ETAPA, movidoEn: 11 * DIA };
    assert.deepEqual(estanciaQueVence(d, p, 'Pendiente seguimiento diario'), {
      clave: `e:l:aaaa:${11 * DIA}`,
      detalle: '2 días en Pendiente seguimiento diario',
      venceEn: 13 * DIA,
    });
    assert.equal(estanciaQueVence(d, { ...p, etapaId: randomUUID() }), null, 'otra etapa');
    assert.equal(estanciaQueVence(d, { ...p, movidoEn: 9 * DIA }), null, 'ya estaba antes de activarlo');
    assert.equal(estanciaQueVence({ ...d, condicion: 'sin_respuesta' }, p), null, 'otra condición');
    assert.notEqual(claveEstancia(p), claveEstancia({ ...p, movidoEn: p.movidoEn + 1 }), 'volver a entrar es otra estancia');
    assert.equal(claveEstancia({ ...p, tipo: 'cliente' }).startsWith('e:p:'), true);
    // Las condiciones por conversación nunca la toman.
    assert.equal(
      cumpleCondicion(d, { id: 1, bandejaId: 1, estado: 'open', creadaEn: 0, ultimaActividad: 0, ultimoEntrante: null, ultimoNegocio: 0, anuncio: false, lead: null }, 20 * DIA),
      null,
    );
  });

  it('motivo para no ejecutar: salió, volvió a entrar o tiene la etiqueta de excepción', () => {
    const esperado = { etapaId: ETAPA, etapaDesde: 5 * DIA, salvoEtiqueta: 'datos-minimos' };
    assert.equal(motivoParaNoEjecutar(esperado, { etapaId: ETAPA, movidoEn: 5 * DIA }, ['otra']), null);
    assert.equal(motivoParaNoEjecutar(esperado, { etapaId: ETAPA, movidoEn: 5 * DIA }, null), null, 'sin etiquetas conocidas, no se decide por ellas');
    assert.match(motivoParaNoEjecutar(esperado, null, null)!, /Salió de la etapa/);
    assert.match(motivoParaNoEjecutar(esperado, { etapaId: randomUUID(), movidoEn: 5 * DIA }, null)!, /Salió de la etapa/);
    assert.match(motivoParaNoEjecutar(esperado, { etapaId: ETAPA, movidoEn: 6 * DIA }, null)!, /Salió de la etapa/, 'salió y volvió a entrar');
    assert.match(motivoParaNoEjecutar(esperado, { etapaId: ETAPA, movidoEn: 5 * DIA }, ['datos-minimos'])!, /etiqueta «datos-minimos»/);
  });

  it('validación: etapa y plazo de hasta 30 días; sin líneas; no mover a la misma etapa; la excepción puede ser una etiqueta reservada', () => {
    const base = { nombre: 'Seguimiento [EJEMPLO]', condicion: 'en_etapa', etapaCondicionId: ETAPA, horas: 48, accion: 'nota', nota: 'Revisar.' };
    const ok = validarEntradaDisparador({ ...base, salvoEtiqueta: 'Datos-Minimos', unaVez: false });
    assert.equal(ok.valor?.etapaCondicionId, ETAPA);
    assert.equal(ok.valor?.salvoEtiqueta, 'datos-minimos');
    assert.equal(ok.valor?.unaVez, true, 'una vez por estancia');
    assert.ok(validarEntradaDisparador({ ...base, horas: 720 }).valor);
    assert.equal(validarEntradaDisparador({ ...base, horas: 721 }).valor, null);
    assert.equal(validarEntradaDisparador({ ...base, etapaCondicionId: undefined }).valor, null);
    assert.equal(validarEntradaDisparador({ ...base, lineas: [4] }).valor, null, 'mira personas, no líneas');
    assert.equal(validarEntradaDisparador({ ...base, salvoEtiqueta: 'con espacio' }).valor, null);
    const misma = validarEntradaDisparador({ ...base, accion: 'mover_etapa', nota: undefined, etapaId: ETAPA });
    assert.match(misma.detalles[0]!.mensaje, /misma en la que ya está/);
    assert.equal(validarEntradaDisparador({ nombre: 'x', condicion: 'sin_respuesta', horas: 48, etapaCondicionId: ETAPA, accion: 'nota', nota: 'n' }).valor, null, 'la etapa no aplica a otra condición');
    assert.equal(validarEntradaDisparador({ nombre: 'x', condicion: 'sin_respuesta', horas: 200, accion: 'nota', nota: 'n' }).valor, null, 'sin respuesta sigue hasta una semana');
  });

  it('la conversación más reciente de la persona: por su ficha o por su teléfono', () => {
    const c = (id: number, ultimaActividad: number, o: Record<string, unknown> = {}) => ({ id, ultimaActividad, ficha: null, identidadHash: null, ...o }) as never;
    const todas = [c(1, 10, { ficha: { tipo: 'lead', id: 'aaaa' } }), c(2, 30, { identidadHash: 'h1' }), c(3, 50)];
    assert.equal(conversacionMasReciente(todas, { tipo: 'lead', id: 'AAAA' }, 'h1')?.id, 2);
    assert.equal(conversacionMasReciente(todas, { tipo: 'lead', id: 'aaaa' }, null)?.id, 1);
    assert.equal(conversacionMasReciente(todas, { tipo: 'cliente', id: 'aaaa' }, null), null);
  });
});

//****  Con base de datos  ****//

let pg: PGlite;
let cuentaId: string;
let admin: Contexto;
const db = () => baseConTransaccion(pg);
const casosPipeline = () => new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), { resolver: async () => assert.fail('no se consulta Chatwoot') } as never);
const casos = () => new CasosDisparadores(db() as never, new Auditor(db() as never), { estado: () => ({ disponible: true, bandejas: [] }) } as never, null);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración [EJEMPLO]', ['ADMIN']));
});

after(async () => {
  await pg?.close();
});

afterEach(async () => {
  await pg.query(`DELETE FROM disparador_ejecuciones`);
  await pg.query(`DELETE FROM disparadores`);
  await pg.query(`DELETE FROM pipeline_posiciones`);
});

async function pipelineCon(etapas: string[]): Promise<PipelineVista> {
  let p = await casosPipeline().crearPipeline(admin, { nombre: `En etapa ${randomUUID().slice(0, 6)} [EJEMPLO]`, equipo: 'contact_center', tipoPersona: 'lead' });
  for (const e of etapas) p = await casosPipeline().crearEtapa(admin, p.id, { nombre: e });
  return p;
}

/** Pone a la persona en la etapa desde `desde` (como lo deja un movimiento). */
async function ponerEn(p: PipelineVista, leadId: string, etapaId: string, desde: Date): Promise<void> {
  await pg.query(
    `INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, lead_id, etapa_id, movido_en)
     VALUES ($1, $2, $3, 'lead', $4, $5, $6)
     ON CONFLICT (pipeline_id, lead_id) DO UPDATE SET etapa_id = EXCLUDED.etapa_id, movido_en = EXCLUDED.movido_en`,
    [randomUUID(), p.id, cuentaId, leadId, etapaId, desde.toISOString()],
  );
}

function trabajo(entorno: NodeJS.ProcessEnv = { CRM_DISPARADORES: 'encendido' }) {
  const t = new TrabajoVencimientosDisparadores(db() as never, null);
  t.entorno = entorno;
  return t;
}

/** El motor de la API, con dobles de Chatwoot: la conversación de la persona y lo que se hizo en ella. */
function motor(conversaciones: unknown[] = []) {
  const notas: { conversacion: number; texto: string }[] = [];
  const lectura = {
    estado: () => ({ disponible: true }),
    todas: () => conversaciones,
    conversacion: () => undefined,
    alMensajesEntrantes: () => undefined,
  };
  const chatwoot = { configurada: () => true, cambiarEtiquetas: async () => undefined, equipos: async () => [], asignarEquipo: async () => undefined };
  const notasDoble = {
    async notaPrivada(conversacion: number, texto: string) {
      notas.push({ conversacion, texto });
      return 1;
    },
  };
  const personas = { resolver: async () => assert.fail('en una etapa no se resuelve la persona por la conversación') };
  const m = new MotorDisparadores(db() as never, { modoProceso: 'api' } as never, lectura as never, chatwoot as never, notasDoble as never, personas as never, casosPipeline() as never);
  m.entorno = { CRM_DISPARADORES: 'encendido' };
  return { motor: m, notas };
}

const conversacionDe = (leadId: string, etiquetas: string[] = []) => ({
  id: 77,
  bandejaId: 4,
  estado: 'open',
  ultimaActividad: Date.now(),
  etiquetas,
  ficha: { tipo: 'lead', id: leadId.toLowerCase() },
  identidadHash: null,
});

async function filas() {
  return (
    await pg.query<{ estado: string; detalle: string; ultimo_error: string | null; proximo_intento_en: Date; chatwoot_conversacion_id: number | null }>(
      `SELECT estado, detalle, ultimo_error, proximo_intento_en, chatwoot_conversacion_id FROM disparador_ejecuciones ORDER BY creado_en, id`,
    )
  ).rows;
}

/** Un disparador «2 días en Pendiente seguimiento diario», activo desde hace 3 días. */
async function seguimiento(p: PipelineVista, o: Record<string, unknown> = {}) {
  const etapa = p.etapas.find(e => e.nombre === 'Pendiente seguimiento diario')!;
  const d = await casos().crear(admin, { nombre: 'Seguimiento [EJEMPLO]', condicion: 'en_etapa', etapaCondicionId: etapa.id, horas: 48, accion: 'nota', nota: 'Lleva dos días aquí.', ...o });
  await pg.query(`UPDATE disparadores SET activo_desde = now() - interval '3 days' WHERE id = $1`, [d.id]);
  return { d, etapa };
}

describe('En una etapa · casos', () => {
  it('crea con una etapa de un pipeline activo y la lista la nombra; la base no admite líneas', async () => {
    const p = await pipelineCon(['Pendiente seguimiento diario']);
    const { d } = await seguimiento(p, { salvoEtiqueta: 'datos-minimos' });
    assert.equal(d.etapaCondicionNombre, 'Pendiente seguimiento diario');
    assert.equal(d.pipelineCondicionNombre, p.nombre);
    assert.equal(d.salvoEtiqueta, 'datos-minimos');
    await assert.rejects(casos().crear(admin, { nombre: 'x', condicion: 'en_etapa', etapaCondicionId: randomUUID(), horas: 2, accion: 'nota', nota: 'n' }), /No encontramos esa etapa/);
    await casosPipeline().editarPipeline(admin, p.id, { activo: false });
    await assert.rejects(
      casos().crear(admin, { nombre: 'x', condicion: 'en_etapa', etapaCondicionId: p.etapas[0]!.id, horas: 2, accion: 'nota', nota: 'n' }),
      (e: Error) => e instanceof ErrorValidacion && /desactivado/.test(e.message),
    );
    await casosPipeline().editarPipeline(admin, p.id, { activo: true });
    await assert.rejects(pg.query(`UPDATE disparadores SET lineas = '{4}' WHERE id = $1`, [d.id]), /disparadores_forma_condicion/);
  });
});

describe('En una etapa · trabajo periódico de la cola', () => {
  it('se registra en la cola `scheduled` cada minuto; apagado no programa nada', async () => {
    const registrados: string[] = [];
    const programados: [string, string, string][] = [];
    const t = new TrabajoVencimientosDisparadores(db() as never, {
      registrar: (tipo: string) => registrados.push(tipo),
      programar: async (cola: string, tipo: string, cron: string) => {
        programados.push([cola, tipo, cron]);
      },
    } as never);
    assert.equal(t.onModuleInit(), true);
    assert.deepEqual(registrados, [TRABAJO_VENCIMIENTOS_DISPARADORES]);
    assert.deepEqual(programados, [['scheduled', TRABAJO_VENCIMIENTOS_DISPARADORES, CRON_VENCIMIENTOS_DISPARADORES]]);
    assert.equal(CRON_VENCIMIENTOS_DISPARADORES, '* * * * *');

    const p = await pipelineCon(['Pendiente seguimiento diario']);
    const { etapa } = await seguimiento(p);
    await ponerEn(p, await crearLead(pg, cuentaId), etapa.id, new Date(Date.now() - DIA));
    assert.deepEqual(await trabajo({}).vuelta(), { estado: 'apagado', programadas: 0, canceladas: 0 });
    assert.equal((await filas()).length, 0);
  });

  it('programa cada estancia una sola vez, pendiente hasta que vence; quien ya estaba antes de activarlo no cuenta', async () => {
    const p = await pipelineCon(['Nuevo', 'Pendiente seguimiento diario']);
    const { etapa } = await seguimiento(p);
    const entro = new Date(Date.now() - DIA);
    const lead = await crearLead(pg, cuentaId);
    await ponerEn(p, lead, etapa.id, entro);
    await ponerEn(p, await crearLead(pg, cuentaId), etapa.id, new Date(Date.now() - 4 * DIA));
    await ponerEn(p, await crearLead(pg, cuentaId), p.etapas.find(e => e.nombre === 'Nuevo')!.id, entro);
    const demo = await crearLead(pg, cuentaId);
    await ponerEn(p, demo, etapa.id, entro);
    await pg.query(`UPDATE leads SET es_demo = true WHERE id = $1`, [demo]);

    assert.deepEqual(await trabajo().vuelta(), { estado: 'hecha', programadas: 1, canceladas: 0 });
    assert.deepEqual(await trabajo().vuelta(), { estado: 'hecha', programadas: 0, canceladas: 0 }, 'la segunda vuelta no duplica');
    const [f] = await filas();
    assert.equal(f!.estado, 'pendiente');
    assert.equal(f!.detalle, '2 días en Pendiente seguimiento diario');
    assert.equal(new Date(f!.proximo_intento_en).getTime(), entro.getTime() + 2 * DIA);
    const registro = await casos().registro(admin, undefined, undefined);
    assert.equal(registro[0]!.programadaPara, new Date(entro.getTime() + 2 * DIA).toISOString());
    assert.equal(registro[0]!.conversacionId, null);
  });

  it('cancela lo pendiente de quien salió de la etapa (y programa la nueva estancia si vuelve) o de un disparador apagado', async () => {
    const p = await pipelineCon(['Nuevo', 'Pendiente seguimiento diario']);
    const { d, etapa } = await seguimiento(p);
    const nuevo = p.etapas.find(e => e.nombre === 'Nuevo')!.id;
    const lead = await crearLead(pg, cuentaId);
    await ponerEn(p, lead, etapa.id, new Date(Date.now() - DIA));
    await trabajo().vuelta();
    await ponerEn(p, lead, nuevo, new Date(Date.now() - HORA));
    assert.deepEqual(await trabajo().vuelta(), { estado: 'hecha', programadas: 0, canceladas: 1 });
    assert.match((await filas())[0]!.ultimo_error!, /Salió de la etapa antes de cumplir el plazo/);

    await ponerEn(p, lead, etapa.id, new Date(Date.now() - 60_000));
    assert.equal((await trabajo().vuelta()).programadas, 1, 'volver a entrar es otra estancia');
    await casos().editar(admin, d.id, { activo: false });
    assert.equal((await trabajo().vuelta()).canceladas, 1);
    assert.match((await filas())[1]!.ultimo_error!, /se apagó o se borró/);
  });
});

describe('En una etapa · ejecución al vencer (reevaluada justo antes)', () => {
  it('antes de vencer no hace nada; al vencer deja la nota PRIVADA una vez en su conversación más reciente', async () => {
    const p = await pipelineCon(['Pendiente seguimiento diario']);
    const { etapa } = await seguimiento(p);
    const lead = await crearLead(pg, cuentaId);
    const entro = new Date(Date.now() - DIA);
    await ponerEn(p, lead, etapa.id, entro);
    await trabajo().vuelta();
    const { motor: m, notas } = motor([conversacionDe(lead)]);
    assert.equal((await m.ejecutar(new Date(entro.getTime() + 2 * DIA - 60_000))).hechas, 0, 'falta un minuto');
    assert.equal((await m.ejecutar(new Date(entro.getTime() + 2 * DIA + 60_000))).hechas, 1);
    assert.equal((await m.ejecutar(new Date(entro.getTime() + 3 * DIA))).hechas, 0, 'una sola vez');
    assert.deepEqual(notas, [{ conversacion: 77, texto: 'Disparador «Seguimiento [EJEMPLO]»: Lleva dos días aquí.' }]);
    const [f] = await filas();
    assert.equal(f!.estado, 'hecha');
    assert.equal(Number(f!.chatwoot_conversacion_id), 77, 'el registro dice en qué conversación');
  });

  it('si salió de la etapa y el trabajo no alcanzó a cancelarlo, al vencer se omite igual; con la etiqueta de excepción, también', async () => {
    const p = await pipelineCon(['Nuevo', 'Pendiente seguimiento diario']);
    const { etapa } = await seguimiento(p, { salvoEtiqueta: 'datos-minimos' });
    const salio = await crearLead(pg, cuentaId);
    const conDatos = await crearLead(pg, cuentaId);
    const entro = new Date(Date.now() - DIA);
    await ponerEn(p, salio, etapa.id, entro);
    await ponerEn(p, conDatos, etapa.id, entro);
    await trabajo().vuelta();
    await ponerEn(p, salio, p.etapas.find(e => e.nombre === 'Nuevo')!.id, new Date());
    const { motor: m, notas } = motor([{ ...conversacionDe(salio), id: 78 }, conversacionDe(conDatos, ['datos-minimos'])]);
    const r = await m.ejecutar(new Date(entro.getTime() + 2 * DIA + 60_000));
    assert.equal(r.omitidas, 2);
    assert.deepEqual(notas, [], 'nada salió');
    const motivos = (await filas()).map(f => f.ultimo_error).sort();
    assert.match(motivos[0]!, /Salió de la etapa/);
    assert.match(motivos[1]!, /etiqueta «datos-minimos»/);
  });

  it('mover a otra etapa: no necesita conversación y deja a la persona en el destino', async () => {
    const p = await pipelineCon(['Pendiente seguimiento diario', 'Seguimiento llamada']);
    const destino = p.etapas.find(e => e.nombre === 'Seguimiento llamada')!.id;
    const { etapa } = await seguimiento(p, { accion: 'mover_etapa', nota: undefined, etapaId: destino });
    const lead = await crearLead(pg, cuentaId);
    const entro = new Date(Date.now() - 3 * DIA + HORA);
    await ponerEn(p, lead, etapa.id, entro);
    await trabajo().vuelta();
    const { motor: m } = motor([]);
    assert.equal((await m.ejecutar()).hechas, 1);
    const pos = await pg.query<{ etapa_id: string }>(`SELECT etapa_id FROM pipeline_posiciones WHERE lead_id = $1`, [lead]);
    assert.equal(pos.rows[0]?.etapa_id, destino);
    assert.equal((await filas())[0]!.chatwoot_conversacion_id, null);
  });
});
