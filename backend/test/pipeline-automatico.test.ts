import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { acumular, conMetadatos, conversacionNueva, pasoAgendaDe } from '../src/modulos/crm/conversaciones-derivadas';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import {
  CADA_MS,
  INTERRUPTOR_PIPELINE_AUTO,
  modoPipelineAuto,
  PipelineAutomatico,
  TOPE_POR_VUELTA,
} from '../src/modulos/pipeline-asesoras/pipeline-automatico';
import {
  corteSeguimiento,
  decidir,
  DIA_MS,
  entraEnSeguimiento,
  objetivoDe,
  SIN_SENALES_CRM,
  type PosicionVista,
  type ReglaDestino,
  type SenalesConversacion,
  type SenalesCrm,
} from '../src/modulos/pipeline-asesoras/reglas-pipeline-automatico';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorConflicto } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * PIPELINE-AUTO (decisiones del equipo): el CRM coloca
 * solo a las personas en el pipeline «Contact center».
 *
 * Lo que se fija:
 * - una prueba por regla (pura, `reglas-pipeline-automatico.ts`);
 * - lo manual se respeta y el avance claro sí mueve; de PROMO, més y Ventas
 *   Perdidos no sale nadie;
 * - tope por vuelta e idempotencia (dos vueltas: la segunda no mueve);
 * - seguimiento diario a las 07:00 del negocio; conversación resuelta congelada;
 * - una etapa renombrada sigue funcionando (por id);
 * - interruptor apagado o en ensayo: no mueve;
 * - la migración 057: el origen «automatico», `regla_auto`, `fijada_a_mano` y
 *   la regla de las 12 etapas del «Contact center» por nombre, idempotente;
 * - el historial y la auditoría solo llevan ids y códigos.
 *
 * Datos inventados.
 */

//*****************************************************************//
//****  1. Las reglas (puras)                                  ****//
//*****************************************************************//

const C = (o: Partial<SenalesConversacion> = {}): SenalesConversacion => ({
  estado: 'open',
  etiquetas: [],
  intenciones: [],
  pasoAgenda: null,
  creadaEn: 0,
  ultimoEntrante: null,
  ultimoNegocio: null,
  ...o,
});
const CRM = (o: Partial<SenalesCrm> = {}): SenalesCrm => ({ ...SIN_SENALES_CRM, ...o });
const DESTINOS = new Map<ReglaDestino, string>([
  ['general', 'e-general'],
  ['seguimiento_diario', 'e-seguimiento'],
  ['potencial', 'e-potencial'],
  ['pendiente_datos', 'e-datos'],
  ['pago_sin_confirmar', 'e-pago'],
  ['asesoria', 'e-asesoria'],
  ['asesoria_perdida', 'e-perdida'],
  ['logrado', 'e-logrado'],
  ['ventas_perdidos', 'e-ventas-perdidos'],
]);
const P = (o: Partial<PosicionVista> = {}): PosicionVista => ({ etapaId: 'e-general', regla: 'general', fijada: false, movidoEn: 1_000, ...o });
const regla = (c: SenalesConversacion, crm: SenalesCrm = CRM()) => {
  const o = objetivoDe(c, crm);
  return `${o.regla}.${o.motivo}`;
};

describe('pipeline automático · una regla por etapa (puras)', () => {
  it('General: sin ninguna señal', () => {
    assert.equal(regla(C()), 'general.sin_senal');
    assert.equal(regla(C({ intenciones: ['saludo', 'precio'], etiquetas: ['precio'] })), 'general.sin_senal');
  });

  it('potencial: paso_agenda=interes, la etiqueta agendar-asesoria o las intenciones quiere_agendar o disponibilidad', () => {
    assert.equal(regla(C({ pasoAgenda: 'interes' })), 'potencial.paso_interes');
    assert.equal(regla(C({ etiquetas: ['agendar-asesoria'] })), 'potencial.etiqueta_agendar');
    // ia-agendando y agenda-asesora, igual; la reserva confirmada por la IA lleva a Asesoría, como hoy.
    assert.equal(regla(C({ etiquetas: ['ia-agendando'] })), 'potencial.etiqueta_agendar');
    assert.equal(regla(C({ etiquetas: ['agenda-asesora'] })), 'potencial.etiqueta_agendar');
    assert.equal(regla(C({ etiquetas: ['agendar-asesoria'] }), CRM({ reservaIa: 'confirmada' })), 'asesoria.reserva_confirmada');
    assert.equal(regla(C({ intenciones: ['quiere_agendar'] })), 'potencial.intencion_agendar');
    assert.equal(regla(C({ intenciones: ['disponibilidad'] })), 'potencial.intencion_agendar');
  });

  it('pendiente datos: paso_agenda en dia_hora o datos (y cita sin confirmar en el CRM)', () => {
    assert.equal(regla(C({ pasoAgenda: 'dia_hora' })), 'pendiente_datos.paso_dia_hora');
    assert.equal(regla(C({ pasoAgenda: 'datos' })), 'pendiente_datos.paso_datos');
    assert.equal(regla(C({ pasoAgenda: 'cita' })), 'pendiente_datos.paso_cita');
  });

  it('pago sin confirmar: paso_agenda=pago, la intención envia_comprobante o un pago por validar', () => {
    assert.equal(regla(C({ pasoAgenda: 'pago' })), 'pago_sin_confirmar.paso_pago');
    assert.equal(regla(C({ intenciones: ['envia_comprobante'] })), 'pago_sin_confirmar.comprobante');
    assert.equal(regla(C(), CRM({ pagoPorValidar: true })), 'pago_sin_confirmar.pago_por_validar');
  });

  it('Asesoría: una cita o una reserva de la IA confirmada', () => {
    assert.equal(regla(C({ pasoAgenda: 'pago' }), CRM({ reservaIa: 'confirmada' })), 'asesoria.reserva_confirmada');
    assert.equal(regla(C(), CRM({ cita: 'confirmada_local' })), 'asesoria.cita_confirmada');
    assert.equal(regla(C({ pasoAgenda: 'cita' }), CRM({ reservaIa: 'apartada' })), 'pendiente_datos.paso_cita', 'apartada no es confirmada');
  });

  it('enviar a Asesoría perdida: la cita no asistida, cancelada o liberada, o la reserva de la IA liberada', () => {
    assert.equal(regla(C(), CRM({ cita: 'no_asistio' })), 'asesoria_perdida.cita_no_asistio');
    assert.equal(regla(C(), CRM({ cita: 'cancelada' })), 'asesoria_perdida.cita_cancelada');
    assert.equal(regla(C(), CRM({ reservaIa: 'liberada' })), 'asesoria_perdida.reserva_liberada');
    assert.equal(regla(C({ pasoAgenda: 'interes' }), CRM({ reservaIa: 'rechazada' })), 'potencial.paso_interes', 'rechazada: la decide la asesora');
  });

  it('Logrado con éxito: una cita asistida o un pago validado (por encima de todo lo demás salvo la baja)', () => {
    assert.equal(regla(C(), CRM({ citaAsistida: true, reservaIa: 'confirmada' })), 'logrado.cita_asistida');
    assert.equal(regla(C(), CRM({ pagoValidado: true, cita: 'no_asistio' })), 'logrado.pago_validado');
  });

  it('Ventas Perdidos: solo con una baja vigente, por encima de lo que dice la conversación y de una asesoría perdida', () => {
    assert.equal(regla(C({ pasoAgenda: 'pago' }), CRM({ bajaVigente: true })), 'ventas_perdidos.baja_vigente');
    assert.equal(regla(C(), CRM({ bajaVigente: true, reservaIa: 'liberada', pagoPorValidar: true })), 'ventas_perdidos.baja_vigente');
  });

  it('la baja va DESPUÉS de los avances claros (asistida, pago validado, cita o reserva confirmada)', () => {
    assert.equal(regla(C(), CRM({ bajaVigente: true, citaAsistida: true })), 'logrado.cita_asistida');
    assert.equal(regla(C(), CRM({ bajaVigente: true, pagoValidado: true })), 'logrado.pago_validado');
    assert.equal(regla(C(), CRM({ bajaVigente: true, cita: 'confirmada_local' })), 'asesoria.cita_confirmada');
    assert.equal(regla(C(), CRM({ bajaVigente: true, reservaIa: 'confirmada' })), 'asesoria.reserva_confirmada');
  });

  it('consulta-negocio no deja pasar de potencial lo que dice la conversación (los hechos del CRM, sí)', () => {
    assert.equal(regla(C({ pasoAgenda: 'datos', etiquetas: ['consulta-negocio'] })), 'potencial.tope_etiqueta');
    assert.equal(regla(C({ pasoAgenda: 'dia_hora', etiquetas: ['consulta-negocio'] })), 'potencial.tope_etiqueta');
    assert.equal(regla(C({ pasoAgenda: 'interes', etiquetas: ['consulta-negocio'] })), 'potencial.paso_interes');
    assert.equal(regla(C({ etiquetas: ['consulta-negocio'] })), 'general.sin_senal', 'el tope no sube a nadie');
    assert.equal(regla(C({ etiquetas: ['consulta-negocio'] }), CRM({ reservaIa: 'confirmada' })), 'asesoria.reserva_confirmada');
  });

  it('el tope de consulta-negocio no baja «pago sin confirmar»', () => {
    assert.equal(regla(C({ pasoAgenda: 'pago', etiquetas: ['consulta-negocio'] })), 'pago_sin_confirmar.paso_pago');
    assert.equal(regla(C({ intenciones: ['envia_comprobante'], etiquetas: ['consulta-negocio'] })), 'pago_sin_confirmar.comprobante');
  });

  it('una conversación resuelta congela la tarjeta (no se mueve); sin tarjeta, entra en General (decisión 1)', () => {
    // «Toda conversación entra a la primera etapa»: nadie queda sin pipeline.
    assert.deepEqual(decidir(null, C({ estado: 'resolved', pasoAgenda: 'pago' }), CRM(), DESTINOS), {
      mover: true,
      etapaId: 'e-general',
      regla: 'general',
      motivo: 'resuelta_sin_etapa',
      tipo: 'entrada',
    });
    const sinGeneral = new Map([...DESTINOS].filter(([r]) => r !== 'general'));
    assert.deepEqual(decidir(null, C({ estado: 'resolved' }), CRM(), sinGeneral), { mover: false, razon: 'sin_etapa' });
    assert.deepEqual(decidir(P(), C({ estado: 'resolved', pasoAgenda: 'pago' }), CRM(), DESTINOS), { mover: false, razon: 'resuelta' });
    // una cita es un avance claro aunque la conversación esté resuelta (así se dispara «Marcar como cliente»).
    assert.deepEqual(decidir(P(), C({ estado: 'resolved' }), CRM({ reservaIa: 'confirmada' }), DESTINOS), {
      mover: true,
      etapaId: 'e-asesoria',
      regla: 'asesoria',
      motivo: 'reserva_confirmada',
      tipo: 'avance_claro',
    });
    assert.equal(decidir(null, C({ estado: 'snoozed' }), CRM(), DESTINOS).mover, true, 'pospuesta no es resuelta');
  });

  it('entra quien no tiene posición; si ya está donde toca, nada; si no, sigue el embudo', () => {
    assert.deepEqual(decidir(null, C({ pasoAgenda: 'interes' }), CRM(), DESTINOS), { mover: true, etapaId: 'e-potencial', regla: 'potencial', motivo: 'paso_interes', tipo: 'entrada' });
    assert.deepEqual(decidir(P({ etapaId: 'e-potencial', regla: 'potencial' }), C({ pasoAgenda: 'interes' }), CRM(), DESTINOS), { mover: false, razon: 'igual' });
    assert.equal((decidir(P(), C({ pasoAgenda: 'datos' }), CRM(), DESTINOS) as { tipo: string }).tipo, 'embudo');
  });

  it('lo manual: no se toca, salvo el avance claro (cita o reserva confirmada → Asesoría; asistida o pago validado → Logrado)', () => {
    const manual = P({ etapaId: 'e-llamada', regla: 'manual', fijada: true });
    assert.deepEqual(decidir(manual, C({ pasoAgenda: 'pago' }), CRM(), DESTINOS), { mover: false, razon: 'fijada' });
    assert.deepEqual(decidir(manual, C(), CRM({ reservaIa: 'liberada' }), DESTINOS), { mover: false, razon: 'fijada' });
    assert.deepEqual(decidir(manual, C(), CRM({ bajaVigente: true }), DESTINOS), { mover: false, razon: 'fijada' }, 'la baja no es un avance');
    assert.equal((decidir(manual, C(), CRM({ reservaIa: 'confirmada' }), DESTINOS) as { tipo: string }).tipo, 'avance_claro');
    assert.equal((decidir(manual, C(), CRM({ cita: 'confirmada_local' }), DESTINOS) as { etapaId: string }).etapaId, 'e-asesoria');
    assert.equal((decidir(manual, C(), CRM({ citaAsistida: true }), DESTINOS) as { etapaId: string }).etapaId, 'e-logrado');
    assert.equal((decidir(manual, C(), CRM({ pagoValidado: true }), DESTINOS) as { etapaId: string }).etapaId, 'e-logrado');
    // Nunca hacia atrás: de Logrado (a mano) no se vuelve a Asesoría.
    const enLogrado = P({ etapaId: 'e-logrado', regla: 'logrado', fijada: true });
    assert.deepEqual(decidir(enLogrado, C(), CRM({ reservaIa: 'confirmada' }), DESTINOS), { mover: false, razon: 'fijada' });
  });

  it('de ASesoría PROMO, asesorías més (manual_sin_salida) y Ventas Perdidos nunca sale nadie, ni con un avance claro', () => {
    for (const actual of [
      P({ etapaId: 'e-promo', regla: 'manual_sin_salida', fijada: true }),
      P({ etapaId: 'e-mes', regla: 'manual_sin_salida', fijada: false }),
      P({ etapaId: 'e-ventas-perdidos', regla: 'ventas_perdidos', fijada: false }),
      P({ etapaId: 'e-ventas-perdidos', regla: 'ventas_perdidos', fijada: true }),
    ]) {
      assert.deepEqual(decidir(actual, C(), CRM({ citaAsistida: true }), DESTINOS), { mover: false, razon: 'sin_salida' });
    }
  });

  it('una regla sin etapa en el pipeline (la borraron) no mueve a nadie', () => {
    const sinPago = new Map(DESTINOS);
    sinPago.delete('pago_sin_confirmar');
    assert.deepEqual(decidir(null, C({ pasoAgenda: 'pago' }), CRM(), sinPago), { mover: false, razon: 'sin_etapa' });
  });

  it('seguimiento diario: el corte es a las 07:00 del negocio (12:00 UTC)', () => {
    assert.deepEqual(corteSeguimiento(Date.parse('2026-11-02T15:00:00Z')), { dia: '2026-11-02', corte: Date.parse('2026-11-02T12:00:00Z') });
    // A las 03:00 UTC aún es el día anterior en la zona del negocio.
    assert.equal(corteSeguimiento(Date.parse('2026-11-03T03:00:00Z')).dia, '2026-11-02');
  });

  it('seguimiento diario: entra con el último mensaje del negocio y 24 h o más sin escribir; no si es manual, resuelta, de después de la cita o sin respuesta del negocio', () => {
    const corte = Date.parse('2026-11-02T12:00:00Z');
    const callada = C({ ultimoEntrante: corte - DIA_MS - 1, ultimoNegocio: corte - DIA_MS + 5 });
    assert.equal(entraEnSeguimiento(P({ regla: 'potencial', etapaId: 'e-potencial' }), callada, corte), true);
    assert.equal(entraEnSeguimiento(P({ regla: 'potencial' }), C({ ...callada, ultimoEntrante: corte - DIA_MS + 1, ultimoNegocio: corte - 10 }), corte), false, 'menos de 24 h');
    assert.equal(entraEnSeguimiento(P({ regla: 'potencial' }), C({ ...callada, ultimoNegocio: corte - DIA_MS - 5 }), corte), false, 'lo último es de ella');
    assert.equal(entraEnSeguimiento(P({ regla: 'potencial' }), C({ ...callada, ultimoNegocio: null }), corte), false, 'nadie le respondió');
    assert.equal(entraEnSeguimiento(P({ regla: 'potencial', fijada: true }), callada, corte), false, 'manual');
    assert.equal(entraEnSeguimiento(P({ regla: 'potencial' }), C({ ...callada, estado: 'resolved' }), corte), false, 'resuelta');
    assert.equal(entraEnSeguimiento(P({ regla: 'asesoria' }), callada, corte), false, 'ya tiene la cita');
    assert.equal(entraEnSeguimiento(null, callada, corte), false, 'sin posición, primero el embudo');
    assert.equal(entraEnSeguimiento(P(), C({ creadaEn: corte - 2 * DIA_MS, ultimoNegocio: corte - 2 * DIA_MS + 5 }), corte), true, 'nunca escribió: cuenta desde que se creó');
  });

  it('seguimiento diario: sale cuando el cliente vuelve a escribir o con un hecho del CRM; si no, se queda', () => {
    const entro = 10 * DIA_MS;
    const enSeguimiento = P({ etapaId: 'e-seguimiento', regla: 'seguimiento_diario', movidoEn: entro });
    // Lo último suyo, de antes del margen de un día: se queda.
    assert.deepEqual(decidir(enSeguimiento, C({ pasoAgenda: 'interes', ultimoEntrante: entro - DIA_MS - 1 }), CRM(), DESTINOS), { mover: false, razon: 'en_seguimiento' });
    assert.deepEqual(decidir(enSeguimiento, C({ pasoAgenda: 'interes', ultimoEntrante: entro - DIA_MS }), CRM(), DESTINOS), { mover: false, razon: 'en_seguimiento' });
    assert.equal((decidir(enSeguimiento, C({ pasoAgenda: 'interes', ultimoEntrante: entro + 1 }), CRM(), DESTINOS) as { tipo: string }).tipo, 'sale_seguimiento');
    assert.equal((decidir(enSeguimiento, C({ ultimoEntrante: entro - DIA_MS - 1 }), CRM({ reservaIa: 'confirmada' }), DESTINOS) as { etapaId: string }).etapaId, 'e-asesoria');
  });

  it('sale también si escribió en el día anterior a moverla (el margen de un día)', () => {
    const entro = 10 * DIA_MS;
    const enSeguimiento = P({ etapaId: 'e-seguimiento', regla: 'seguimiento_diario', movidoEn: entro });
    assert.equal((decidir(enSeguimiento, C({ pasoAgenda: 'interes', ultimoEntrante: entro - DIA_MS + 1 }), CRM(), DESTINOS) as { tipo: string }).tipo, 'sale_seguimiento');
    assert.equal((decidir(enSeguimiento, C({ pasoAgenda: 'interes', ultimoEntrante: entro - 60_000 }), CRM(), DESTINOS) as { tipo: string }).tipo, 'sale_seguimiento');
  });

  it('el interruptor: apagado por defecto; solo «ensayo» o «encendido»', () => {
    assert.equal(modoPipelineAuto({}), 'apagado');
    assert.equal(modoPipelineAuto({ [INTERRUPTOR_PIPELINE_AUTO]: ' Encendido ' }), 'encendido');
    assert.equal(modoPipelineAuto({ [INTERRUPTOR_PIPELINE_AUTO]: 'ensayo' }), 'ensayo');
    assert.equal(modoPipelineAuto({ [INTERRUPTOR_PIPELINE_AUTO]: 'si' }), 'desconocido');
    assert.equal(CADA_MS, 60_000);
    assert.equal(TOPE_POR_VUELTA, 20);
  });
});

describe('pipeline automático · lo que se deriva de Chatwoot (sin texto)', () => {
  it('paso_agenda solo con un valor conocido; asignada solo a una persona; último mensaje público de ella y del negocio', () => {
    assert.equal(pasoAgendaDe({ paso_agenda: 'dia_hora' }), 'dia_hora');
    assert.equal(pasoAgendaDe({ paso_agenda: 'lo que sea' }), null);
    assert.equal(pasoAgendaDe(null), null);
    const leida = { id: 9, inbox_id: 4, status: 'open', created_at: 100, updated_at: 100, custom_attributes: { paso_agenda: 'pago' }, meta: { sender: { id: 3, phone_number: '+573000000001' }, assignee: { id: 14 }, assignee_type: 'User' } };
    const nueva = conMetadatos(conversacionNueva(leida, 'h'), leida, 'h');
    assert.equal(nueva.pasoAgenda, 'pago');
    assert.equal(nueva.asignadaA, 14);
    assert.equal(conMetadatos(nueva, { ...leida, meta: { ...leida.meta, assignee: { id: 2 }, assignee_type: 'AgentBot' } }, 'h').asignadaA, null, 'el bot no cuenta');
    const d = acumular(
      nueva,
      [
        { id: 1, content: 'hola, quiero agendar', message_type: 0, created_at: 200 },
        { id: 2, content: 'Con gusto', message_type: 1, created_at: 210, sender: { id: 1, type: 'agent_bot' } },
        { id: 3, content: 'nota interna', message_type: 1, private: true, created_at: 220, sender: { id: 14, type: 'user' } },
        { id: 4, content: null, message_type: 2, created_at: 230 },
      ],
      new Set(),
    );
    assert.equal(d.ultimoEntrante, 200_000);
    assert.equal(d.ultimoNegocio, 210_000, 'la nota privada y la actividad no cuentan');
    assert.ok(!JSON.stringify({ u: d.ultimoEntrante, c: d.ultimoNegocio, p: d.pasoAgenda }).includes('agendar'));
  });
});

//*****************************************************************//
//****  2. El motor contra PostgreSQL (PGlite)                  ****//
//*****************************************************************//

const ETAPAS: [string, string | null][] = [
  ['General', 'general'],
  ['Pendiente seguimiento diario', 'seguimiento_diario'],
  ['potencial', 'potencial'],
  ['pendiente datos', 'pendiente_datos'],
  ['Seguimiento llamada', 'manual'],
  ['pago sin confirmar', 'pago_sin_confirmar'],
  ['Asesoría', 'asesoria'],
  ['ASesoría PROMO', 'manual_sin_salida'],
  ['asesorías més', 'manual_sin_salida'],
  ['enviar a Asesoría perdida', 'asesoria_perdida'],
  ['Logrado con éxito', 'logrado'],
  ['Ventas Perdidos', 'ventas_perdidos'],
];

let pg: PGlite;
let previo: NodeJS.ProcessEnv;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});
after(async () => {
  await pg.close();
});
beforeEach(() => {
  previo = { ...process.env };
  process.env[INTERRUPTOR_PIPELINE_AUTO] = 'encendido';
});
afterEach(() => {
  process.env = previo;
});

const db = () => baseConTransaccion(pg);
const sinChatwoot = { resolver: async () => assert.fail('el motor no consulta Chatwoot') };
const casos = () => new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), sinChatwoot as never);

function conversacion(id: number, datos: Partial<ConversacionDerivada>): ConversacionDerivada {
  return {
    id,
    bandejaId: 4,
    estado: 'open',
    creadaEn: 0,
    ultimaActividad: id,
    marca: '',
    etiquetas: [],
    contactoId: id,
    identidadHash: null,
    ficha: null,
    ultimoMensajeId: 0,
    mensajesCompletos: true,
    mensajesCliente: 0,
    primerEntrante: null,
    primeraAgente: null,
    primeraAsesora: null,
    mensajesAgente: 0,
    asesoras: {},
    intenciones: [],
    tratamientos: {},
    notas: [],
    casos: [],
    interesAgente: [],
    primerTratamiento: null,
    asignadaA: null,
    pasoAgenda: null,
    ultimoEntrante: null,
    ultimoNegocio: null,
    ...datos,
  };
}

async function escenario(opciones: { sinReglas?: boolean } = {}) {
  // Una sola cuenta activa: la del negocio (la misma regla que el motor).
  await pg.query(`UPDATE cuentas SET estado = 'archivada'`);
  const cuentaId = await crearCuenta(pg);
  const ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']));
  let vista = await casos().crearPipeline(ctx, { nombre: 'Contact center', equipo: 'contact_center', tipoPersona: 'lead' });
  for (const [nombre] of ETAPAS) vista = await casos().crearEtapa(ctx, vista.id, { nombre });
  const etapa = (nombre: string) => vista.etapas.find(e => e.nombre === nombre)!.id;
  if (!opciones.sinReglas) {
    for (const [nombre, r] of ETAPAS) {
      if (r) await pg.query(`INSERT INTO pipeline_etapa_auto (etapa_id, pipeline_id, regla) VALUES ($1, $2, $3)`, [etapa(nombre), vista.id, r]);
    }
  }
  const lista: ConversacionDerivada[] = [];
  const sincronizador = { estado: () => ({ disponible: true }), todas: () => lista };
  const motor = new PipelineAutomatico(db() as never, { modoProceso: 'api' } as never, sincronizador as never, casos());
  let siguiente = 1_000;
  /** Un lead con su conversación (en la foto del sincronizador). */
  const conLead = async (datos: Partial<ConversacionDerivada> = {}, lead: { estado?: string; demo?: boolean } = {}) => {
    const id = randomUUID();
    const hash = randomUUID().replace(/-/g, '');
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, es_demo) VALUES ($1,$2,'Cliente Inventada','+573000000000',$3,'whatsapp',$4,$5)`,
      [id, cuentaId, hash, lead.estado ?? 'nuevo', lead.demo ?? false],
    );
    const c = conversacion((siguiente += 1), { identidadHash: hash, ...datos });
    lista.push(c);
    return { id, hash, c };
  };
  const posicion = async (leadId: string) =>
    (await pg.query<{ etapa_id: string; fijada_a_mano: boolean }>(`SELECT etapa_id, fijada_a_mano FROM pipeline_posiciones WHERE lead_id = $1`, [leadId])).rows[0] ?? null;
  const movimientos = async (leadId: string) =>
    (
      await pg.query<{ origen: string; regla_auto: string | null; movido_por: string | null; etapa_destino_nombre: string }>(
        `SELECT origen, regla_auto, movido_por, etapa_destino_nombre FROM pipeline_movimientos WHERE lead_id = $1 ORDER BY movido_en`,
        [leadId],
      )
    ).rows;
  const aMano = (leadId: string, nombre: string) => casos().mover(ctx, vista.id, { persona: { tipo: 'lead', id: leadId }, etapaId: etapa(nombre) });
  return { cuentaId, ctx, pipelineId: vista.id, etapa, lista, motor, conLead, posicion, movimientos, aMano };
}

describe('pipeline automático · el motor', () => {
  it('quién entra: toda conversación con un lead activo (también resuelta, en General: decisión 1); no un convertido, un perdido, uno de demo, el teléfono de un cliente ni una sin lead', async () => {
    const e = await escenario();
    const general = await e.conLead();
    const potencial = await e.conLead({ pasoAgenda: 'interes', estado: 'pending' });
    const convertido = await e.conLead({}, { estado: 'convertido' });
    const perdido = await e.conLead({}, { estado: 'perdido' });
    const demo = await e.conLead({}, { demo: true });
    const resuelta = await e.conLead({ estado: 'resolved' });
    const deUnCliente = await e.conLead();
    const clienteId = await crearCliente(pg, e.cuentaId);
    await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE id = $1`, [clienteId, deUnCliente.hash]);
    e.lista.push(conversacion(9_999, { identidadHash: 'hash-sin-lead' }));

    const r = await e.motor.reconciliar();
    assert.equal(r.movidos, 3, JSON.stringify(r));
    assert.equal((await e.posicion(general.id))?.etapa_id, e.etapa('General'));
    assert.equal((await e.posicion(potencial.id))?.etapa_id, e.etapa('potencial'));
    assert.equal((await e.posicion(resuelta.id))?.etapa_id, e.etapa('General'), 'resuelta sin tarjeta: a la primera etapa');
    assert.equal(r.porRegla['general.resuelta_sin_etapa'], 1);
    for (const fuera of [convertido, perdido, demo, deUnCliente]) assert.equal(await e.posicion(fuera.id), null);
    // Ya con tarjeta, resuelta se congela.
    const otra = await e.motor.reconciliar();
    assert.equal(otra.sinMover['resuelta'], 1, JSON.stringify(otra));
  });

  it('el historial: origen automatico, la regla y sin persona; la posición sin fijar; la auditoría solo con ids y el código; el tablero la marca automática', async () => {
    const e = await escenario();
    const l = await e.conLead({ pasoAgenda: 'interes' });
    await e.motor.reconciliar();
    assert.deepEqual(await e.movimientos(l.id), [{ origen: 'automatico', regla_auto: 'potencial.paso_interes', movido_por: null, etapa_destino_nombre: 'potencial' }]);
    assert.equal((await e.posicion(l.id))?.fijada_a_mano, false);
    const auditoria = await pg.query<{ actor_id: string | null; despues: Record<string, unknown> }>(
      `SELECT actor_id, despues FROM auditoria WHERE accion = 'pipeline_persona_movida' AND recurso_id = $1`,
      [l.id],
    );
    assert.equal(auditoria.rows.length, 1);
    assert.equal(auditoria.rows[0]!.actor_id, null);
    assert.deepEqual(auditoria.rows[0]!.despues, { pipelineId: e.pipelineId, etapaId: e.etapa('potencial'), origen: 'automatico', reglaAuto: 'potencial.paso_interes' });
    assert.doesNotMatch(JSON.stringify(auditoria.rows), /Inventada|\+57/);
    const tablero = await casos().tablero(e.ctx, e.pipelineId, undefined);
    const tarjeta = tablero.columnas.flatMap(c => c.personas).find(p => p.id === l.id)!;
    assert.equal(tarjeta.automatica, true);
    await e.aMano(l.id, 'Seguimiento llamada');
    const despues = (await casos().tablero(e.ctx, e.pipelineId, undefined)).columnas.flatMap(c => c.personas).find(p => p.id === l.id)!;
    assert.ok(!('automatica' in despues), 'movida a mano: sin la marca');
    assert.equal((await e.posicion(l.id))?.fijada_a_mano, true);
  });

  it('idempotente: dos vueltas seguidas, la segunda no mueve nada ni deja historial', async () => {
    const e = await escenario();
    const a = await e.conLead({ pasoAgenda: 'datos' });
    await e.conLead({ intenciones: ['envia_comprobante'] });
    assert.equal((await e.motor.reconciliar()).movidos, 2);
    const segunda = await e.motor.reconciliar();
    assert.equal(segunda.movidos, 0);
    assert.equal(segunda.sinMover['igual'], 2);
    assert.equal((await e.movimientos(a.id)).length, 1);
  });

  it('sigue el embudo: cuando cambia lo que dice la conversación, la tarjeta automática avanza', async () => {
    const e = await escenario();
    const l = await e.conLead({ pasoAgenda: 'interes' });
    await e.motor.reconciliar();
    l.c.pasoAgenda = 'dia_hora';
    await e.motor.reconciliar();
    assert.equal((await e.posicion(l.id))?.etapa_id, e.etapa('pendiente datos'));
    l.c.pasoAgenda = 'pago';
    await e.motor.reconciliar();
    assert.equal((await e.posicion(l.id))?.etapa_id, e.etapa('pago sin confirmar'));
    assert.deepEqual((await e.movimientos(l.id)).map(m => m.regla_auto), ['potencial.paso_interes', 'pendiente_datos.paso_dia_hora', 'pago_sin_confirmar.paso_pago']);
  });

  it(`tope: como mucho ${TOPE_POR_VUELTA} movimientos por vuelta; el resto en la siguiente`, async () => {
    const e = await escenario();
    for (let i = 0; i < TOPE_POR_VUELTA + 5; i++) await e.conLead();
    const primera = await e.motor.reconciliar();
    assert.deepEqual([primera.movidos, primera.previstos], [TOPE_POR_VUELTA, 5]);
    const segunda = await e.motor.reconciliar();
    assert.deepEqual([segunda.movidos, segunda.previstos], [5, 0]);
    assert.equal((await e.motor.reconciliar()).movidos, 0);
  });

  it('lo manual se respeta: lo que movió una persona no se toca aunque cambie la conversación', async () => {
    const e = await escenario();
    const l = await e.conLead({ pasoAgenda: 'interes' });
    await e.aMano(l.id, 'Seguimiento llamada');
    l.c.pasoAgenda = 'pago';
    const r = await e.motor.reconciliar();
    assert.equal(r.movidos, 0);
    assert.equal(r.sinMover['fijada'], 1);
    assert.equal((await e.posicion(l.id))?.etapa_id, e.etapa('Seguimiento llamada'));
  });

  it('el avance claro sí mueve lo manual: la reserva de la IA confirmada (por lead o por la conversación) → Asesoría', async () => {
    const e = await escenario();
    const porLead = await e.conLead({ pasoAgenda: 'pago' });
    const porConversacion = await e.conLead({ pasoAgenda: 'datos' });
    await e.aMano(porLead.id, 'Seguimiento llamada');
    await e.aMano(porConversacion.id, 'pago sin confirmar');
    const reserva = async (lead: string | null, conv: number, estado: string) =>
      pg.query(
        `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, lead_id, idempotencia)
         VALUES ($1, $2, now() + interval '1 day', now() + interval '1 day 30 minutes', $3, $4, $5, $6)`,
        [randomUUID(), e.cuentaId, estado, String(conv), lead, `prueba-${randomUUID()}`],
      );
    await reserva(porLead.id, porLead.c.id, 'confirmada');
    await reserva(null, porConversacion.c.id, 'confirmada');
    const r = await e.motor.reconciliar();
    assert.equal(r.movidos, 2, JSON.stringify(r));
    assert.equal((await e.posicion(porLead.id))?.etapa_id, e.etapa('Asesoría'));
    assert.equal((await e.posicion(porConversacion.id))?.etapa_id, e.etapa('Asesoría'));
    assert.equal((await e.movimientos(porLead.id)).at(-1)?.regla_auto, 'asesoria.reserva_confirmada');
  });

  it('de ASesoría PROMO, asesorías més y Ventas Perdidos no se saca a nadie, ni con una reserva confirmada', async () => {
    const e = await escenario();
    const promo = await e.conLead();
    const mes = await e.conLead();
    await e.aMano(promo.id, 'ASesoría PROMO');
    await e.aMano(mes.id, 'asesorías més');
    for (const l of [promo, mes]) {
      await pg.query(
        `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, lead_id, idempotencia)
         VALUES ($1, $2, now(), now() + interval '30 minutes', 'confirmada', $3, $4, $5)`,
        [randomUUID(), e.cuentaId, String(l.c.id), l.id, `prueba-${randomUUID()}`],
      );
    }
    const r = await e.motor.reconciliar();
    assert.equal(r.movidos, 0);
    assert.equal(r.sinMover['sin_salida'], 2);
    assert.equal((await e.posicion(promo.id))?.etapa_id, e.etapa('ASesoría PROMO'));
    assert.equal((await e.posicion(mes.id))?.etapa_id, e.etapa('asesorías més'));
  });

  it('Ventas Perdidos con una baja vigente; levantada la baja, de ahí no se saca a nadie', async () => {
    const e = await escenario();
    const l = await e.conLead({ pasoAgenda: 'interes' });
    const baja = randomUUID();
    await pg.query(
      `INSERT INTO bajas_campanas (id, cuenta_id, telefono_hash, regla, conversacion_externa, mensaje_externo, escrito_en) VALUES ($1, $2, $3, 'palabra:baja', $4, '1', now())`,
      [baja, e.cuentaId, l.hash, String(l.c.id)],
    );
    await e.motor.reconciliar();
    assert.equal((await e.posicion(l.id))?.etapa_id, e.etapa('Ventas Perdidos'));
    assert.equal((await e.movimientos(l.id)).at(-1)?.regla_auto, 'ventas_perdidos.baja_vigente');
    await pg.query(`UPDATE bajas_campanas SET levantada_en = now(), motivo_levantamiento = 'Lo pidió [EJEMPLO]' WHERE id = $1`, [baja]);
    assert.equal((await e.motor.reconciliar()).movidos, 0);
    assert.equal((await e.posicion(l.id))?.etapa_id, e.etapa('Ventas Perdidos'));
  });

  it('una conversación resuelta congela la tarjeta: aunque cambie lo que dice, no se mueve', async () => {
    const e = await escenario();
    const l = await e.conLead({ pasoAgenda: 'interes' });
    await e.motor.reconciliar();
    l.c.estado = 'resolved';
    l.c.pasoAgenda = 'pago';
    const r = await e.motor.reconciliar();
    assert.equal(r.movidos, 0);
    assert.equal((await e.posicion(l.id))?.etapa_id, e.etapa('potencial'));
  });

  it('una etapa renombrada sigue funcionando: las reglas van por id', async () => {
    const e = await escenario();
    await casos().editarEtapa(e.ctx, e.etapa('pago sin confirmar'), { nombre: 'Pago por confirmar (renombrada)' });
    const l = await e.conLead({ pasoAgenda: 'pago' });
    await e.motor.reconciliar();
    assert.equal((await e.posicion(l.id))?.etapa_id, e.etapa('pago sin confirmar'));
    assert.equal((await e.movimientos(l.id))[0]?.etapa_destino_nombre, 'Pago por confirmar (renombrada)');
  });

  it('un lead que está en otro pipeline no se toca (no se le traslada)', async () => {
    const e = await escenario();
    const l = await e.conLead({ pasoAgenda: 'pago' });
    let otro = await casos().crearPipeline(e.ctx, { nombre: 'Marketing [EJEMPLO]', equipo: 'marketing', tipoPersona: 'lead' });
    otro = await casos().crearEtapa(e.ctx, otro.id, { nombre: 'Campaña' });
    await casos().mover(e.ctx, otro.id, { persona: { tipo: 'lead', id: l.id }, etapaId: otro.etapas[0]!.id });
    const r = await e.motor.reconciliar();
    assert.equal(r.movidos, 0);
    assert.equal(r.sinMover['otro_pipeline'], 1);
  });

  it('seguimiento diario: a las 07:00 del negocio, una vez al día; sale cuando ella vuelve a escribir', async () => {
    const e = await escenario();
    // Un día ya pasado: `movido_en` lo pone la base con su reloj (now()), y el cliente escribió antes de eso.
    const corte = corteSeguimiento(Date.now()).corte - 2 * DIA_MS;
    const callada = await e.conLead({ pasoAgenda: 'interes', ultimoEntrante: corte - DIA_MS - 60_000, ultimoNegocio: corte - DIA_MS + 60_000 });
    const activa = await e.conLead({ pasoAgenda: 'interes', ultimoEntrante: corte - 3_600_000, ultimoNegocio: corte - 1_800_000 });
    // 06:59: el embudo sí; el seguimiento todavía no.
    const antes = await e.motor.reconciliar(corte - 60_000);
    assert.equal(antes.seguimiento.evaluado, false);
    assert.equal((await e.posicion(callada.id))?.etapa_id, e.etapa('potencial'));
    // 07:01: entra la callada; la otra no.
    const siete = await e.motor.reconciliar(corte + 60_000);
    assert.deepEqual([siete.seguimiento.evaluado, siete.seguimiento.movidos], [true, 1]);
    assert.equal((await e.posicion(callada.id))?.etapa_id, e.etapa('Pendiente seguimiento diario'));
    assert.equal((await e.posicion(activa.id))?.etapa_id, e.etapa('potencial'));
    assert.equal((await e.movimientos(callada.id)).at(-1)?.regla_auto, 'seguimiento_diario.sin_respuesta_24h');
    // Más tarde el mismo día: ni se vuelve a evaluar ni se la saca (sigue sin escribir).
    const tarde = await e.motor.reconciliar(corte + 3 * 3_600_000);
    assert.equal(tarde.seguimiento.evaluado, false);
    assert.equal(tarde.movidos, 0);
    assert.equal(tarde.sinMover['en_seguimiento'], 1);
    // Vuelve a escribir: sale al embudo en la vuelta siguiente.
    callada.c.ultimoEntrante = Date.now() + 60_000;
    callada.c.pasoAgenda = 'datos';
    await e.motor.reconciliar(corte + 4 * 3_600_000);
    assert.equal((await e.posicion(callada.id))?.etapa_id, e.etapa('pendiente datos'));
  });

  it('interruptor apagado (o valor desconocido): no mueve; en ensayo, calcula sin mover', async () => {
    const e = await escenario();
    const l = await e.conLead({ pasoAgenda: 'interes' });
    await e.conLead();
    process.env[INTERRUPTOR_PIPELINE_AUTO] = 'apagado';
    assert.equal((await e.motor.reconciliar()).estado, 'apagado');
    process.env[INTERRUPTOR_PIPELINE_AUTO] = 'si';
    assert.equal((await e.motor.reconciliar()).estado, 'apagado');
    process.env[INTERRUPTOR_PIPELINE_AUTO] = 'ensayo';
    const ensayo = await e.motor.reconciliar();
    assert.deepEqual([ensayo.modo, ensayo.movidos, ensayo.previstos], ['ensayo', 0, 2]);
    assert.deepEqual(ensayo.porEtapa, { potencial: 1, General: 1 });
    assert.equal(await e.posicion(l.id), null);
    assert.equal((await e.movimientos(l.id)).length, 0);
  });

  it('sin reglas en ningún pipeline, o sin lectura de Chatwoot, no se mueve a nadie', async () => {
    const e = await escenario({ sinReglas: true });
    await e.conLead({ pasoAgenda: 'interes' });
    assert.equal((await e.motor.reconciliar()).estado, 'sin_reglas');
    const sinLectura = new PipelineAutomatico(db() as never, { modoProceso: 'api' } as never, { estado: () => ({ disponible: false }), todas: () => e.lista } as never, casos());
    assert.equal((await sinLectura.reconciliar()).estado, 'sin_lectura');
  });

  it('una reserva liberada por caducidad no es una asesoría perdida; liberada por el panel, sí; una confirmada que aún no llega manda sobre una más nueva', async () => {
    const e = await escenario();
    const reserva = async (lead: { id: string; c: ConversacionDerivada }, estado: string, opciones: { motivo?: string; dentroDeDias?: number; creada?: string } = {}) =>
      pg.query(
        `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, lead_id, idempotencia, motivo_liberacion, creado_en)
         VALUES ($1, $2, now() + make_interval(days => $7::int), now() + make_interval(days => $7::int) + interval '30 minutes', $3, $4, $5, $6, $8, $9::timestamptz)`,
        [randomUUID(), e.cuentaId, estado, String(lead.c.id), lead.id, `prueba-${randomUUID()}`, opciones.dentroDeDias ?? 1, opciones.motivo ?? null, opciones.creada ?? new Date().toISOString()],
      );
    const caducada = await e.conLead({ pasoAgenda: 'cita' });
    await reserva(caducada, 'liberada', { motivo: 'caducada' });
    const porPanel = await e.conLead({ pasoAgenda: 'cita' });
    await reserva(porPanel, 'liberada', { motivo: 'panel' });
    // Liberada antes de la 048 (sin motivo): cuenta como perdida (con `= 'caducada'` a secas, NULL la sacaría).
    const sinMotivo = await e.conLead({ pasoAgenda: 'cita' });
    await reserva(sinMotivo, 'liberada');
    const confirmadaFutura = await e.conLead({ pasoAgenda: 'cita' });
    await reserva(confirmadaFutura, 'confirmada', { dentroDeDias: 3, creada: '2026-10-01T10:00:00Z' });
    await reserva(confirmadaFutura, 'liberada', { motivo: 'panel', creada: '2026-10-02T10:00:00Z' });
    await e.motor.reconciliar();
    assert.equal((await e.posicion(caducada.id))?.etapa_id, e.etapa('pendiente datos'), 'caducada: sigue lo que dice la conversación');
    assert.equal((await e.posicion(porPanel.id))?.etapa_id, e.etapa('enviar a Asesoría perdida'));
    assert.equal((await e.posicion(confirmadaFutura.id))?.etapa_id, e.etapa('Asesoría'));
    assert.equal((await e.posicion(sinMotivo.id))?.etapa_id, e.etapa('enviar a Asesoría perdida'));
  });

  it('con teléfono, solo el teléfono decide (un ficha_crm de otro lead no cuenta); sin teléfono, cuenta la ficha', async () => {
    const e = await escenario();
    const otro = await e.conLead();
    e.lista.splice(e.lista.indexOf(otro.c), 1);
    // Teléfono sin lead y una ficha (editable a mano) que apunta a otro lead: no entra.
    e.lista.push(conversacion(8_001, { identidadHash: 'telefono-sin-lead', ficha: { tipo: 'lead', id: otro.id }, pasoAgenda: 'pago' }));
    await e.motor.reconciliar();
    assert.equal(await e.posicion(otro.id), null);
    // Sin identidad: la ficha sí cuenta.
    e.lista.push(conversacion(8_002, { identidadHash: null, ficha: { tipo: 'lead', id: otro.id }, pasoAgenda: 'interes' }));
    await e.motor.reconciliar();
    assert.equal((await e.posicion(otro.id))?.etapa_id, e.etapa('potencial'));
  });

  it('con CRM_PIPELINE_ACCIONES encendido, un movimiento automático no encola acciones de etapa; uno a mano, sí', async () => {
    const e = await escenario();
    process.env['CRM_PIPELINE_ACCIONES'] = 'encendido';
    for (const nombre of ['potencial', 'Seguimiento llamada']) {
      await pg.query(
        `INSERT INTO pipeline_etapa_acciones (id, cuenta_id, pipeline_id, etapa_id, tipo, nombre, etiqueta) VALUES ($1, $2, $3, $4, 'etiqueta_chatwoot', 'Marca [EJEMPLO]', 'marca-ejemplo')`,
        [randomUUID(), e.cuentaId, e.pipelineId, e.etapa(nombre)],
      );
    }
    const l = await e.conLead({ pasoAgenda: 'interes' });
    assert.equal((await e.motor.reconciliar()).movidos, 1);
    const encoladas = async () => (await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM pipeline_acciones_pendientes WHERE lead_id = $1`, [l.id])).rows[0]?.n;
    assert.equal(await encoladas(), 0, 'el motor no dispara acciones');
    await e.aMano(l.id, 'Seguimiento llamada');
    assert.equal(await encoladas(), 1, 'una persona, sí');
  });

  it('choques: si una persona la movió entre la foto y la escritura, el motor no la pisa (409) y la vuelta sigue', async () => {
    const e = await escenario();
    const l = await e.conLead({ pasoAgenda: 'interes' });
    await e.motor.reconciliar();
    const desde = e.etapa('potencial');
    // Una persona la lleva a otra etapa y la devuelve: misma etapa, pero ya es suya.
    await e.aMano(l.id, 'Seguimiento llamada');
    await e.aMano(l.id, 'potencial');
    await assert.rejects(
      casos().moverAutomatico({ cuentaId: e.cuentaId, pipelineId: e.pipelineId, etapaId: e.etapa('pendiente datos'), leadId: l.id, conversacionId: l.c.id, regla: 'pendiente_datos.paso_datos', desdeEtapaId: desde, soloSiAutomatica: true }),
      ErrorConflicto,
    );
    // La foto era vieja (otra etapa): tampoco.
    await assert.rejects(
      casos().moverAutomatico({ cuentaId: e.cuentaId, pipelineId: e.pipelineId, etapaId: e.etapa('pendiente datos'), leadId: l.id, conversacionId: l.c.id, regla: 'pendiente_datos.paso_datos', desdeEtapaId: e.etapa('General'), soloSiAutomatica: false }),
      ErrorConflicto,
    );
    assert.equal((await e.posicion(l.id))?.etapa_id, desde);
  });
});

//*****************************************************************//
//****  3. La migración 057                                     ****//
//*****************************************************************//

describe('pipeline automático · migración 057', () => {



});
