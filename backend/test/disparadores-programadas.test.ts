import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  corridaVencida,
  fraseAccion,
  fraseCondicionExtra,
  fraseDisparador,
  fraseProgramacion,
  instanteDeFecha,
  proximaCorrida,
  validarEntradaDisparador,
  type PipelineVista,
  type ProgramacionRegla,
} from '../../contratos/src/index';
import { CasosAsesoraLead } from '../src/modulos/crm/asesora-del-lead';
import { CasosTareasContacto } from '../src/modulos/crm/casos-tareas-contacto';
import { CasosAutomatizaciones } from '../src/modulos/pipeline-asesoras/casos-automatizaciones';
import { CasosDisparadores } from '../src/modulos/pipeline-asesoras/casos-disparadores';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { DatosPorRegla } from '../src/modulos/pipeline-asesoras/datos-por-regla';
import { ordenCorrida } from '../src/modulos/pipeline-asesoras/disparadores';
import { MotorDisparadores } from '../src/modulos/pipeline-asesoras/motor-disparadores';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Reglas del pipeline: «en una fecha y hora», «cada día, semana o mes» y las acciones «asignar a una persona», «crear una
 * tarea» y «cambiar un dato» (migración 194), contra PostgreSQL real (PGlite) y sin red. Todo dato es inventado
 * ([EJEMPLO]).
 *
 * Lo que se fija:
 * - cuándo llega cada corrida (hora de Colombia), la frase y la validación (al menos una condición de «a quién», sin «si
 *   no se cumple», tope, lista blanca de datos, una persona o un equipo);
 * - la corrida: encola a quien cumple, como mucho el tope y una sola vez por persona y corrida; no actúa antes de activar
 *   la regla; una corrida muy atrasada no se hace; la siguiente empieza por quien no tocó; la vista previa cuenta igual;
 * - las acciones: la tarea una sola vez (aunque se reintente), el dato con su auditoría (y lo que la persona pidió no se
 *   toca), la asignación a una persona y el reparto a quien menos leads tiene.
 */

const p = (o: Partial<ProgramacionRegla>): ProgramacionRegla => ({ fecha: null, hora: '08:00', frecuencia: 'semana', diaSemana: 1, diaMes: null, tope: 50, ...o });
const ms = (iso: string) => new Date(iso).getTime();
const ETAPA = '11111111-1111-4111-8111-111111111111';
const USUARIO = '22222222-2222-4222-8222-222222222222';

describe('Reglas de fecha u hora · cuándo llega la hora (Colombia, UTC−5)', () => {
  it('cada semana, cada día, cada mes (el 31 en un mes corto es su último día) y una fecha', () => {
    const lunes8 = p({});
    // Sábado a las 10:00 de Colombia: la última fue el lunes 23 y la próxima el lunes 30.
    assert.equal(corridaVencida(lunes8, ms('2026-11-28T15:00:00Z')), ms('2026-11-23T13:00:00Z'));
    assert.equal(proximaCorrida(lunes8, ms('2026-11-28T15:00:00Z')), ms('2026-11-30T13:00:00Z'));
    // Justo a la hora: es la de hoy; la próxima, en una semana.
    assert.equal(corridaVencida(lunes8, ms('2026-11-30T13:00:00Z')), ms('2026-11-30T13:00:00Z'));
    assert.equal(proximaCorrida(lunes8, ms('2026-11-30T13:00:00Z')), ms('2026-12-07T13:00:00Z'));

    // A las 22:00 del 28 en Colombia ya es 29 en UTC: cuenta el día de Colombia.
    const noche = p({ frecuencia: 'dia', diaSemana: null, hora: '23:00' });
    assert.equal(corridaVencida(noche, ms('2026-11-29T03:00:00Z')), ms('2026-11-28T04:00:00Z'));
    assert.equal(proximaCorrida(noche, ms('2026-11-29T03:00:00Z')), ms('2026-11-29T04:00:00Z'));

    const el31 = p({ frecuencia: 'mes', diaSemana: null, diaMes: 31, hora: '09:00' });
    assert.equal(corridaVencida(el31, ms('2027-02-20T15:00:00Z')), ms('2027-01-31T14:00:00Z'));
    assert.equal(proximaCorrida(el31, ms('2027-02-20T15:00:00Z')), ms('2027-02-28T14:00:00Z'), 'febrero no tiene 31: su último día');

    const unaVez = p({ fecha: '2026-12-01', hora: '09:00', frecuencia: null, diaSemana: null });
    assert.equal(instanteDeFecha('2026-12-01', '09:00'), ms('2026-12-01T14:00:00Z'));
    assert.equal(corridaVencida(unaVez, ms('2026-12-01T13:59:00Z')), null, 'todavía no llega');
    assert.equal(proximaCorrida(unaVez, ms('2026-12-01T14:01:00Z')), null, 'ya pasó: no vuelve');
  });

  it('en palabras: «Cada lunes a las 8:00, a quien está en … (como mucho 50 personas cada vez), entonces …»', () => {
    assert.equal(fraseProgramacion(p({})), 'Cada lunes a las 8:00');
    assert.equal(fraseProgramacion(p({ fecha: '2026-12-01', hora: '09:00', frecuencia: null, diaSemana: null })), 'El martes 1 de diciembre de 2026 a las 9:00');
    assert.match(fraseProgramacion(p({ frecuencia: 'mes', diaSemana: null, diaMes: 31, hora: '13:30' })), /^El día 31 de cada mes a las 13:30 \(o el último día/);
    assert.equal(fraseProgramacion(p({ frecuencia: 'dia', diaSemana: null, hora: '01:00' })), 'Cada día a la 1:00');
    const frase = fraseDisparador({
      cuando: fraseProgramacion(p({})),
      condiciones: [fraseCondicionExtra({ tipo: 'etapa', etiqueta: null, temperatura: null }, 'Seguimiento', true), fraseCondicionExtra({ tipo: 'temperatura', etiqueta: null, temperatura: 'caliente' }, null, true)],
      combinar: 'y',
      acciones: [fraseAccion({ tipo: 'tarea', titulo: 'Llamar', dias: 0, responsable: 'asesora' })],
      siNo: ['no debería salir'],
      aQuien: true,
      tope: 50,
    });
    assert.equal(frase, 'Cada lunes a las 8:00, a quien está en «Seguimiento» y es un lead caliente (como mucho 50 personas cada vez), entonces crea la tarea «Llamar» para hoy, de su asesora.');
    assert.equal(fraseAccion({ tipo: 'asignar', equipoCrmNombre: 'Contact center' }), 'se la asigna a quien menos leads tenga del equipo «Contact center»');
    assert.equal(fraseAccion({ tipo: 'cambiar_dato', campo: 'estado_lead', valor: 'perdido' }), 'cambia el estado del lead a «Perdido»');
    assert.equal(fraseAccion({ tipo: 'cambiar_dato', campo: 'quitar_etiqueta', valor: 'vip' }), 'le quita la etiqueta «vip»');
  });

  it('validación: «a quién» obligatorio, sin «si no», sin líneas, tope de 1 a 500; acciones nuevas con su lista blanca', () => {
    const base = {
      nombre: 'Lunes [EJEMPLO]',
      condicion: 'recurrente',
      programada: { frecuencia: 'semana', diaSemana: 1, hora: '08:00' },
      condiciones: [{ tipo: 'etapa', etapaId: ETAPA }],
      acciones: [{ tipo: 'tarea', titulo: 'Llamar', dias: 2 }],
    };
    const ok = validarEntradaDisparador(base);
    assert.deepEqual(ok.valor?.programada, { fecha: null, hora: '08:00', frecuencia: 'semana', diaSemana: 1, diaMes: null, tope: 50 }, 'tope por defecto 50');
    assert.equal(ok.valor?.acciones[0]?.responsable, 'asesora', 'la tarea es de su asesora si no se dice');
    const mensaje = (o: Record<string, unknown>) => validarEntradaDisparador({ ...base, ...o }).detalles.map(d => d.mensaje).join(' ');
    assert.match(mensaje({ condiciones: [] }), /Di a quién/);
    assert.match(mensaje({ accionesSiNo: [{ tipo: 'nota', nota: 'x' }] }), /no lleva «si no se cumple»/);
    assert.match(mensaje({ lineas: [4] }), /Las líneas no aplica/);
    assert.match(mensaje({ programada: { frecuencia: 'semana', diaSemana: 1, hora: '08:00', tope: 501 } }), /De 1 a 500 personas/);
    assert.match(mensaje({ programada: { frecuencia: 'mes', hora: '08:00' } }), /día del mes/);
    assert.match(mensaje({ programada: { frecuencia: 'semana', diaSemana: 1, hora: '8:00' } }), /hora/);
    assert.match(mensaje({ condicion: 'fecha_hora', programada: { fecha: '2026-02-30', hora: '08:00' } }), /Elige el día/);
    assert.match(mensaje({ condicion: 'temperatura', temperatura: 'caliente', programada: { hora: '08:00' } }), /no aplica/, 'otras condiciones no llevan hora');

    const accion = (a: Record<string, unknown>) => validarEntradaDisparador({ ...base, acciones: [a] });
    assert.ok(accion({ tipo: 'asignar', usuarioId: USUARIO }).valor);
    assert.match(accion({ tipo: 'asignar' }).detalles[0]!.mensaje, /una persona o un equipo/);
    assert.match(accion({ tipo: 'asignar', usuarioId: USUARIO, equipoCrmId: ETAPA }).detalles[0]!.mensaje, /una persona o un equipo/);
    assert.match(accion({ tipo: 'tarea', titulo: 'Llamar', responsable: 'persona' }).detalles[0]!.mensaje, /de quién es la tarea/);
    assert.match(accion({ tipo: 'tarea', titulo: '', dias: 400 }).detalles.map(d => d.mensaje).join(' '), /qué hay que hacer.*De 0/);
    assert.ok(accion({ tipo: 'cambiar_dato', campo: 'temperatura', valor: 'Caliente' }).valor);
    assert.match(accion({ tipo: 'cambiar_dato', campo: 'estado_lead', valor: 'convertido' }).detalles[0]!.mensaje, /Nuevo, En atención, Perdido/, 'dar por convertido no lo hace una regla');
    assert.match(accion({ tipo: 'cambiar_dato', campo: 'trato', valor: 'no_escribir' }).detalles[0]!.mensaje, /Formal, Cálido/);
    assert.match(accion({ tipo: 'cambiar_dato', campo: 'documento', valor: 'x' }).detalles[0]!.mensaje, /qué dato/);
    assert.match(accion({ tipo: 'cambiar_dato', campo: 'quitar_etiqueta', valor: 'ia-apagada' }).detalles[0]!.mensaje, /no se quita con una regla/);
    assert.match(accion({ tipo: 'nota', nota: 'x', titulo: 'y' }).detalles[0]!.mensaje, /La tarea no aplica/);
  });

  it('orden de la corrida: primero quien nunca tocó, después quien tocó hace más; a igualdad, quien lleva más en su etapa', () => {
    const orden = ordenCorrida([
      { id: 'a', movidoEn: 5, ultimaVez: 100 },
      { id: 'b', movidoEn: 9, ultimaVez: null },
      { id: 'c', movidoEn: 1, ultimaVez: null },
      { id: 'd', movidoEn: 1, ultimaVez: 50 },
    ]);
    assert.deepEqual(orden.map(x => x.id), ['c', 'b', 'd', 'a']);
  });
});

//****  Con base de datos  ****//

let pg: PGlite;
let cuentaId: string;
let admin: Contexto;
let adminId: string;
const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const casosPipeline = () => new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, auditor(), { resolver: async () => assert.fail('no se consulta Chatwoot') } as never);
const lecturaVacia = { estado: () => ({ disponible: true, bandejas: [] }), todas: () => [], conversacion: () => undefined, alMensajesEntrantes: () => undefined };
const casos = () => new CasosDisparadores(db() as never, auditor(), lecturaVacia as never, null);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  adminId = await crearUsuario(pg, cuentaId, 'Administración [EJEMPLO]', ['ADMIN']);
  admin = contextoDe(cuentaId, adminId);
});

after(async () => {
  await pg?.close();
});

afterEach(async () => {
  await pg.query(`DELETE FROM disparador_ejecuciones`);
  await pg.query(`DELETE FROM disparadores`);
  await pg.query(`DELETE FROM pipeline_posiciones`);
  await pg.query(`DELETE FROM tareas_contacto`);
});

async function pipelineCon(etapas: string[], tipoPersona: 'lead' | 'cliente' = 'lead'): Promise<PipelineVista> {
  let pl = await casosPipeline().crearPipeline(admin, { nombre: `Prog ${randomUUID().slice(0, 6)} [EJEMPLO]`, equipo: tipoPersona === 'lead' ? 'contact_center' : 'recepcion', tipoPersona });
  for (const e of etapas) pl = await casosPipeline().crearEtapa(admin, pl.id, { nombre: e });
  return pl;
}

async function ponerEn(pl: PipelineVista, persona: { tipo: 'lead' | 'cliente'; id: string }, etapaId: string, desde = new Date(Date.now() - 86_400_000)): Promise<void> {
  await pg.query(
    `INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, lead_id, cliente_id, etapa_id, movido_en) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [randomUUID(), pl.id, cuentaId, persona.tipo, persona.tipo === 'lead' ? persona.id : null, persona.tipo === 'cliente' ? persona.id : null, etapaId, desde.toISOString()],
  );
}

/** El motor con dobles de Chatwoot y las acciones nuevas de verdad (contra la base). */
function motor() {
  const lectura = { ...lecturaVacia };
  const chatwoot = { configurada: () => true, cambiarEtiquetas: async () => undefined, equipos: async () => [], asignarEquipo: async () => undefined };
  const notas = { notaPrivada: async () => 1 };
  const personas = { resolver: async () => assert.fail('una regla de fecha u hora no resuelve la persona por la conversación') };
  const asesoras = new CasosAsesoraLead(db() as never, auditor(), { todas: () => [] }, null);
  const tareas = new CasosTareasContacto(db() as never, cifradorTransparente as never, auditor());
  const datos = new DatosPorRegla(db() as never, auditor());
  const m = new MotorDisparadores(
    db() as never,
    { modoProceso: 'api' } as never,
    lectura as never,
    chatwoot as never,
    notas as never,
    personas as never,
    casosPipeline() as never,
    null,
    null,
    null,
    asesoras,
    tareas,
    datos,
  );
  m.entorno = { CRM_DISPARADORES: 'encendido' };
  return m;
}

/** Una regla «cada día a las 08:00, a quien está en la etapa», activa desde hace 3 días. */
async function cadaDia(etapaId: string, o: Record<string, unknown> = {}) {
  const d = await casos().crear(admin, {
    nombre: 'Cada día [EJEMPLO]',
    condicion: 'recurrente',
    programada: { frecuencia: 'dia', hora: '08:00', tope: 2 },
    condiciones: [{ tipo: 'etapa', etapaId }],
    acciones: [{ tipo: 'tarea', titulo: 'Llamar [EJEMPLO]', dias: 1, responsable: 'asesora' }],
    ...o,
  });
  await pg.query(`UPDATE disparadores SET activo_desde = now() - interval '3 days' WHERE id = $1`, [d.id]);
  return d;
}

/** Las 08:00 de Colombia de hoy o, si aún no llegan, las de ayer, más unos minutos. */
function trasLaCorrida(minutos = 5): Date {
  const vencida = corridaVencida(p({ frecuencia: 'dia', diaSemana: null }), Date.now())!;
  return new Date(vencida + minutos * 60_000);
}

describe('Reglas de fecha u hora · guardar', () => {
  it('una fecha que ya pasó no se guarda; la vista trae cuándo es la próxima vez; la base exige la forma', async () => {
    const pl = await pipelineCon(['Seguimiento']);
    const etapa = pl.etapas[0]!.id;
    await assert.rejects(
      casos().crear(admin, { nombre: 'x', condicion: 'fecha_hora', programada: { fecha: '2020-01-01', hora: '08:00' }, condiciones: [{ tipo: 'etapa', etapaId: etapa }], acciones: [{ tipo: 'nota', nota: 'n' }] }),
      (e: Error) => e instanceof ErrorValidacion && /ya pasaron/.test(e.message),
    );
    const d = await cadaDia(etapa);
    assert.deepEqual(d.programada, { fecha: null, hora: '08:00', frecuencia: 'dia', diaSemana: null, diaMes: null, tope: 2 });
    assert.ok(d.proximaCorrida && new Date(d.proximaCorrida).getTime() > Date.now());
    assert.equal(d.ultimaCorrida, null);
    await assert.rejects(pg.query(`UPDATE disparadores SET tope_corrida = 0 WHERE id = $1`, [d.id]), /disparadores_forma_programada/);
    await assert.rejects(pg.query(`UPDATE disparadores SET condiciones = '[]'::jsonb WHERE id = $1`, [d.id]), /disparadores_forma_condicion/, 'sin «a quién» no hay regla de fecha u hora');
    const otro = await crearUsuario(pg, cuentaId, 'Laura [EJEMPLO]', ['ASESOR']);
    await assert.rejects(
      casos().crear(admin, { nombre: 'x', condicion: 'temperatura', temperatura: 'caliente', acciones: [{ tipo: 'asignar', equipoCrmId: randomUUID() }] }),
      /Ese equipo no existe/,
    );
    const conPersona = await casos().crear(admin, { nombre: 'Asignar [EJEMPLO]', condicion: 'temperatura', temperatura: 'caliente', acciones: [{ tipo: 'asignar', usuarioId: otro }] });
    assert.equal(conPersona.acciones[0]!.usuarioNombre, 'Laura [EJEMPLO]', 'la persona se guarda con su nombre');
    const auditada = (await auditoriaDe(pg, 'disparador_creado')).at(-1)!;
    assert.equal(auditada.despues.acciones[0].usuarioId, otro);
  });
});

describe('Reglas de fecha u hora · la corrida', () => {
  it('encola a quien cumple, como mucho el tope, una vez por persona y corrida; la vista previa cuenta igual', async () => {
    const pl = await pipelineCon(['Seguimiento', 'Otra']);
    const [seg, otra] = pl.etapas;
    const leads = [await crearLead(pg, cuentaId), await crearLead(pg, cuentaId), await crearLead(pg, cuentaId)];
    for (const [i, l] of leads.entries()) await ponerEn(pl, { tipo: 'lead', id: l }, seg!.id, new Date(Date.now() - (5 - i) * 86_400_000));
    await ponerEn(pl, { tipo: 'lead', id: await crearLead(pg, cuentaId) }, otra!.id);
    const demo = await crearLead(pg, cuentaId);
    await pg.query(`UPDATE leads SET es_demo = true WHERE id = $1`, [demo]);
    await ponerEn(pl, { tipo: 'lead', id: demo }, seg!.id);
    const d = await cadaDia(seg!.id);

    const automatizaciones = new CasosAutomatizaciones(db() as never, auditor(), cifradorTransparente as never, lecturaVacia as never);
    const alcance = await automatizaciones.alcance(admin, { regla: { nombre: 'x', condicion: 'recurrente', programada: { frecuencia: 'dia', hora: '08:00', tope: 2 }, condiciones: [{ tipo: 'etapa', etapaId: seg!.id }], acciones: [{ tipo: 'nota', nota: 'n' }] } });
    assert.deepEqual({ cumplen: alcance.cumplen, tocaria: alcance.tocaria, tope: alcance.tope }, { cumplen: 3, tocaria: 2, tope: 2 }, 'sin la de otra etapa ni la de demostración');
    assert.ok(alcance.proximaTexto);

    const m = motor();
    const cuando = trasLaCorrida();
    assert.equal(await m.evaluarProgramadas(cuando), 2, 'el tope');
    assert.equal(await m.evaluarProgramadas(new Date(cuando.getTime() + 60_000)), 0, 'la misma corrida no se repite');
    const filas = (await pg.query<{ lead_id: string; clave: string; detalle: string }>(`SELECT lead_id, clave, detalle FROM disparador_ejecuciones ORDER BY lead_id`)).rows;
    assert.deepEqual(filas.map(f => f.lead_id).sort(), [leads[0], leads[1]].sort(), 'primero quien lleva más tiempo en la etapa');
    assert.match(filas[0]!.detalle, /^Corrida del /);
    const vista = (await casos().listar(admin)).find(x => x.id === d.id)!;
    assert.deepEqual({ cumplian: vista.ultimaCorrida?.cumplian, tocadas: vista.ultimaCorrida?.tocadas }, { cumplian: 3, tocadas: 2 });

    // La corrida siguiente empieza por quien quedó por fuera.
    const manana = new Date(cuando.getTime() + 86_400_000);
    assert.equal(await m.evaluarProgramadas(manana), 2);
    const segunda = (await pg.query<{ lead_id: string }>(`SELECT lead_id FROM disparador_ejecuciones WHERE corrida_en = (SELECT max(corrida_en) FROM disparador_ejecuciones)`)).rows.map(f => f.lead_id);
    assert.ok(segunda.includes(leads[2]!), 'la que no tocó la primera vez');
  });

  it('no actúa sobre una hora anterior a activarla; una corrida atrasada más de 6 horas no se hace', async () => {
    const pl = await pipelineCon(['Seguimiento']);
    await ponerEn(pl, { tipo: 'lead', id: await crearLead(pg, cuentaId) }, pl.etapas[0]!.id);
    const d = await cadaDia(pl.etapas[0]!.id);
    const cuando = trasLaCorrida();
    await pg.query(`UPDATE disparadores SET activo_desde = $2 WHERE id = $1`, [d.id, new Date(cuando.getTime() - 60_000).toISOString()]);
    assert.equal(await motor().evaluarProgramadas(cuando), 0, 'se activó después de las 8');
    await pg.query(`UPDATE disparadores SET activo_desde = now() - interval '3 days' WHERE id = $1`, [d.id]);
    assert.equal(await motor().evaluarProgramadas(new Date(cuando.getTime() + 7 * 3_600_000)), 0, 'más de 6 horas tarde');
    const r = await pg.query<{ ultima_corrida_tocadas: number }>(`SELECT ultima_corrida_tocadas FROM disparadores WHERE id = $1`, [d.id]);
    assert.equal(r.rows[0]!.ultima_corrida_tocadas, 0, 'queda marcada: no la hace al volver');
  });
});

describe('Reglas · acciones nuevas', () => {
  it('crear una tarea: de su asesora, para mañana, una sola vez aunque se reintente; queda «Regla «…»» como autora', async () => {
    const pl = await pipelineCon(['Seguimiento']);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]');
    const lead = await crearLead(pg, cuentaId);
    await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [lead, asesora]);
    await ponerEn(pl, { tipo: 'lead', id: lead }, pl.etapas[0]!.id);
    await cadaDia(pl.etapas[0]!.id);
    const m = motor();
    const cuando = trasLaCorrida();
    const r = await m.ejecutar(cuando);
    assert.equal(r.hechas, 1);
    const tareas = (await pg.query<{ responsable_id: string; origen: string; fecha: string; regla_nombre: string; regla_ejecucion_id: string }>(
      `SELECT responsable_id, origen, to_char(fecha, 'YYYY-MM-DD') AS fecha, regla_nombre, regla_ejecucion_id FROM tareas_contacto`,
    )).rows;
    assert.equal(tareas.length, 1);
    assert.equal(tareas[0]!.responsable_id, asesora);
    assert.equal(tareas[0]!.origen, 'regla');
    const vista = await new CasosTareasContacto(db() as never, cifradorTransparente as never, auditor()).seguimientoDe(cuentaId, 'lead', lead);
    assert.equal(vista.tareas[0]!.creadaPorNombre, 'Regla «Cada día [EJEMPLO]»');
    // Un reintento (la ejecución se cayó tras crear la tarea) no la duplica.
    const otra = await new CasosTareasContacto(db() as never, cifradorTransparente as never, auditor()).crearPorRegla(
      cuentaId, 'lead', lead, { titulo: 'x', dias: 1, responsableId: null, reglaNombre: 'x', ejecucionId: tareas[0]!.regla_ejecucion_id, paso: 1 }, cuando,
    );
    assert.equal(otra.nueva, false);
    assert.equal((await pg.query(`SELECT 1 FROM tareas_contacto`)).rows.length, 1);
  });

  it('cambiar un dato: estado y temperatura con auditoría; el trato de quien pidió que no se le escriba no se toca', async () => {
    const pl = await pipelineCon(['Seguimiento']);
    const plPac = await pipelineCon(['Control'], 'cliente');
    const lead = await crearLead(pg, cuentaId);
    await ponerEn(pl, { tipo: 'lead', id: lead }, pl.etapas[0]!.id);
    const cliente = await crearCliente(pg, cuentaId, { telefono: '+573000000001' });
    await pg.query(`UPDATE clientes SET modo_comunicacion = 'no_escribir' WHERE id = $1`, [cliente]);
    await ponerEn(plPac, { tipo: 'cliente', id: cliente }, plPac.etapas[0]!.id);
    await cadaDia(pl.etapas[0]!.id, {
      acciones: [
        { tipo: 'cambiar_dato', campo: 'estado_lead', valor: 'perdido' },
        { tipo: 'cambiar_dato', campo: 'temperatura', valor: 'frio' },
      ],
    });
    await cadaDia(plPac.etapas[0]!.id, { nombre: 'Trato [EJEMPLO]', acciones: [{ tipo: 'cambiar_dato', campo: 'trato', valor: 'formal' }] });
    const r = await motor().ejecutar(trasLaCorrida());
    assert.equal(r.hechas, 1);
    assert.equal(r.omitidas, 1);
    const l = (await pg.query<{ estado: string; nivel: string; nivel_fijado: string; fijado_por_nombre: string }>(
      `SELECT l.estado, s.nivel, s.nivel_fijado, s.fijado_por_nombre FROM leads l JOIN lead_scores s ON s.lead_id = l.id WHERE l.id = $1`,
      [lead],
    )).rows[0]!;
    assert.deepEqual(l, { estado: 'perdido', nivel: 'frio', nivel_fijado: 'frio', fijado_por_nombre: 'Regla «Cada día [EJEMPLO]»' });
    const auditados = await auditoriaDe(pg, 'dato_cambiado_por_regla');
    assert.deepEqual(auditados.filter(a => a.recurso_id === lead).map(a => a.despues.dato).sort(), ['estado', 'temperatura']);
    assert.equal(auditados[0]!.actor_id, null, 'lo hizo la regla');
    const pac = (await pg.query<{ modo_comunicacion: string }>(`SELECT modo_comunicacion FROM clientes WHERE id = $1`, [cliente])).rows[0]!;
    assert.equal(pac.modo_comunicacion, 'no_escribir');
    const omitida = (await pg.query<{ ultimo_error: string }>(`SELECT ultimo_error FROM disparador_ejecuciones WHERE estado = 'omitida'`)).rows[0]!;
    assert.match(omitida.ultimo_error, /Pidió que no se le escriba/);
  });

  it('asignar: a una persona; el reparto de un equipo va a quien menos leads tiene y no cambia a quien ya tiene asesora', async () => {
    const pl = await pipelineCon(['Nuevo']);
    const ana = await crearUsuario(pg, cuentaId, 'Ana [EJEMPLO]', ['ASESOR']);
    const bea = await crearUsuario(pg, cuentaId, 'Bea [EJEMPLO]', ['ASESOR']);
    const equipo = randomUUID();
    await pg.query(`INSERT INTO equipos (id, cuenta_id, nombre, area) VALUES ($1, $2, 'Contact center [EJEMPLO]', 'contact_center')`, [equipo, cuentaId]);
    for (const u of [ana, bea]) await pg.query(`INSERT INTO equipo_miembros (equipo_id, usuario_id, cuenta_id) VALUES ($1, $2, $3)`, [equipo, u, cuentaId]);
    // Ana ya tiene un lead abierto: el reparto va a Bea.
    const deAna = await crearLead(pg, cuentaId);
    await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [deAna, ana]);
    const sinAsesora = await crearLead(pg, cuentaId);
    await ponerEn(pl, { tipo: 'lead', id: deAna }, pl.etapas[0]!.id);
    await ponerEn(pl, { tipo: 'lead', id: sinAsesora }, pl.etapas[0]!.id);
    await cadaDia(pl.etapas[0]!.id, { programada: { frecuencia: 'dia', hora: '08:00', tope: 10 }, acciones: [{ tipo: 'asignar', equipoCrmId: equipo }] });
    const r = await motor().ejecutar(trasLaCorrida());
    assert.deepEqual({ hechas: r.hechas, omitidas: r.omitidas }, { hechas: 1, omitidas: 1 });
    const asignados = (await pg.query<{ id: string; asignado_a: string }>(`SELECT id, asignado_a FROM leads WHERE id = ANY($1::uuid[])`, [[deAna, sinAsesora]])).rows;
    assert.equal(asignados.find(x => x.id === sinAsesora)!.asignado_a, bea);
    assert.equal(asignados.find(x => x.id === deAna)!.asignado_a, ana, 'el reparto no le quita el lead a nadie');
    const auditada = (await auditoriaDe(pg, 'lead_asignado_por_regla'))[0]!;
    assert.equal(auditada.recurso_id, sinAsesora);
    assert.equal(auditada.actor_id, null);

    // A una persona concreta: sí cambia la asesora (sin conversación en Chatwoot que le pertenezca a otra).
    await pg.query(`DELETE FROM disparador_ejecuciones`);
    await pg.query(`DELETE FROM disparadores`);
    await cadaDia(pl.etapas[0]!.id, { programada: { frecuencia: 'dia', hora: '08:00', tope: 10 }, acciones: [{ tipo: 'asignar', usuarioId: bea }] });
    const r2 = await motor().ejecutar(trasLaCorrida());
    assert.equal(r2.hechas, 1, 'el de Ana pasa a Bea; el que ya era de Bea se omite');
    assert.equal((await pg.query<{ asignado_a: string }>(`SELECT asignado_a FROM leads WHERE id = $1`, [deAna])).rows[0]!.asignado_a, bea);
  });
});
