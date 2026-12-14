import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import { FabricaRol, PERMISOS } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import {
  atribuir,
  AVISO_ART_55,
  type EnvioMedido,
  type EventoPersona,
  FORMULA_ENTREGA,
  FORMULA_REACTIVACION,
  OPCIONES_METRICAS_CAMPANAS,
  type OpcionesMetricasCampanas,
  opcionesMetricasDesdeEntorno,
  porcentaje,
  RESPUESTAS_APAGADAS,
  SIN_ENVIOS,
  VENTANA_PROPUESTA_DIAS,
  ventanaMs,
} from '../src/modulos/supervision/campanas-metricas';
import { CasosMetricasCampanas } from '../src/modulos/supervision/casos-campanas-metricas';
import { ControladorMetricasCampanas } from '../src/modulos/supervision/controlador-campanas-metricas';
import { ESTADO_ENVIO_CAMPANAS, estadoEnvioDesdeEntorno } from '../src/modulos/supervision/envio-campanas';
import { RegistroRespuestasCampanas } from '../src/modulos/supervision/respuestas-campanas';
import { BaseDatos } from '../src/nucleo/base-datos';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorNoEncontrado } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { interruptorDelPanelEncendido, olvidarDecisionesNegocio } from '../src/modulos/interruptores/estado';
import { baseConTransaccion, contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * E-P5M ·: medición por campaña (tasa de reactivación,
 * citas reagendadas y ROI), con la fórmula escrita, la regla de atribución
 * (ventana y último contacto) y «sin dato» donde falta un dato.
 *
 * Una prueba por escenario Gherkin (atribución, reporte por campaña, sin
 * promesa comercial), más: dentro y fuera de la ventana, dos campañas que
 * tocan a la misma persona, ROI sin costo, sin ingresos y con pagos reales,
 * el registro de respuestas (apagado e idempotente), que todo es solo lectura,
 * la migración 049 y los permisos (401/403). PostgreSQL de verdad (PGlite con
 * el migrador real). Personas, teléfonos e importes sintéticos.
 */

const DIA = 86_400_000;
const BASE = Date.parse('2026-11-02T15:00:00.000Z');
const dia = (n: number) => new Date(BASE + n * DIA);
/** Las ventanas de todas las campañas de prueba ya cerraron. */
const AHORA = dia(90);

/** Tarifa sintética: 1.000 COP por mensaje (no es la de Meta: solo para la cuenta). */
const CON_TARIFA = estadoEnvioDesdeEntorno({ CRM_ENVIO_CAMPANAS_COSTO_MENSAJE: '1000', CRM_ENVIO_CAMPANAS_MONEDA: 'COP' } as NodeJS.ProcessEnv);

function opciones(parcial: Partial<OpcionesMetricasCampanas> = {}): OpcionesMetricasCampanas {
  return { ventanaDias: 30, ventanaPropuesta: true, respuestas: true, avisos: [], reloj: () => AHORA, ...parcial };
}

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

function casos(o: OpcionesMetricasCampanas = opciones()) {
  return new CasosMetricasCampanas(comoBaseDatos(pg) as never, o);
}

function registro(o: OpcionesMetricasCampanas = opciones()) {
  return new RegistroRespuestasCampanas(comoBaseDatos(pg) as never, null, o);
}

interface Escenario {
  cuentaId: string;
  admin: string;
  supervisora: string;
  asesora: string;
  auditora: string;
  profesional: string;
}

async function escenario(): Promise<Escenario> {
  const cuentaId = await crearCuenta(pg);
  return {
    cuentaId,
    admin: await crearUsuario(pg, cuentaId, 'Administradora', ['ADMIN']),
    supervisora: await crearUsuario(pg, cuentaId, 'Supervisora', ['SUPERVISOR']),
    asesora: await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']),
    auditora: await crearUsuario(pg, cuentaId, 'Auditoría', ['AUDITORIA']),
    profesional: await crearProfesional(pg, cuentaId),
  };
}

/** Una persona: cliente (y lead convertido, si se pide) con el mismo hash de teléfono. */
async function persona(cuentaId: string, conLead = false): Promise<{ clienteId: string; leadId: string | null; hash: string }> {
  const hash = randomUUID().replace(/-/g, '');
  const clienteId = await crearCliente(pg, cuentaId);
  await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE id = $1`, [clienteId, hash]);
  let leadId: string | null = null;
  if (conLead) {
    leadId = await crearLead(pg, cuentaId, clienteId);
    await pg.query(`UPDATE leads SET telefono_hash = $2 WHERE id = $1`, [leadId, hash]);
  }
  return { clienteId, leadId, hash };
}

/** Campaña ya enviada (quien escribe no aprueba). Con `segmento`, de segmento guardado. */
async function campana(e: Escenario, nombre: string, datos: { segmento?: string; estado?: string; demo?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  let segmentoId: string | null = null;
  if (datos.segmento) {
    segmentoId = randomUUID();
    await pg.query(`INSERT INTO segmentos_campana (id, cuenta_id, nombre, modo) VALUES ($1, $2, $3, 'manual')`, [segmentoId, e.cuentaId, datos.segmento]);
  }
  const estado = datos.estado ?? 'enviada';
  const aprobada = estado !== 'borrador' && estado !== 'en_revision';
  await pg.query(
    `INSERT INTO campanas (id, cuenta_id, nombre, segmento, mensaje, estado, creada_por, aprobada_por, aprobada_en, enviada_en,
                           segmento_guardado_id, preparada_en, es_demo)
     VALUES ($1, $2, $3, 'no_asistio', 'Hola {{1}}, ¿agendamos tu asesoría?', $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      e.cuentaId,
      nombre,
      estado,
      e.asesora,
      aprobada ? e.supervisora : null,
      aprobada ? dia(-1) : null,
      estado === 'enviada' ? dia(0) : null,
      segmentoId,
      segmentoId ? dia(-1) : null,
      datos.demo ?? false,
    ],
  );
  return id;
}

/** Un mensaje de campaña. `estado` 'enviado' (por defecto), o 'fallido' tomado (cuenta para el costo, no para la tasa). */
async function envio(
  cuentaId: string,
  campanaId: string,
  quien: { clienteId?: string | null; leadId?: string | null },
  en: Date,
  datos: { estado?: 'enviado' | 'fallido' | 'excluido'; demo?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  const estado = datos.estado ?? 'enviado';
  const tomado = estado !== 'excluido';
  await pg.query(
    `INSERT INTO envios_campana (id, campana_id, cuenta_id, cliente_id, lead_id, estado, enviado_en, reservado_en, token_envio, es_demo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      id,
      campanaId,
      cuentaId,
      quien.clienteId ?? null,
      quien.leadId ?? null,
      estado,
      estado === 'enviado' ? en : null,
      tomado ? en : null,
      tomado ? randomUUID() : null,
      datos.demo ?? false,
    ],
  );
  return id;
}

async function citaNueva(e: Escenario, clienteId: string, creadaEn: Date, tipo = 'asesoria'): Promise<string> {
  return crearCitaDirecta(pg, {
    cuentaId: e.cuentaId,
    clienteId,
    profesionalId: e.profesional,
    tipo,
    inicio: new Date(creadaEn.getTime() + 7 * DIA).toISOString(),
    creadoEn: creadaEn.toISOString(),
  });
}

/** Reagenda de verdad (el disparador de la 045 deja el aviso) y fecha el aviso cuando se quiera. */
async function reagendar(citaId: string, en: Date): Promise<void> {
  await pg.query(`UPDATE citas SET inicio = inicio + interval '1 day', fin = fin + interval '1 day' WHERE id = $1`, [citaId]);
  await pg.query(`UPDATE avisos_agenda SET creado_en = $2 WHERE cita_id = $1 AND evento = 'cita_reagendada'`, [citaId, en]);
}

async function pago(
  e: Escenario,
  clienteId: string,
  montoCop: number,
  en: Date,
  datos: { estado?: string; citaId?: string | null; demo?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  const estado = datos.estado ?? 'validado_humano';
  await pg.query(
    `INSERT INTO pagos (id, cuenta_id, cliente_id, cita_id, concepto, monto_cop, estado, validado_por, validado_en, motivo_rechazo, creado_en, es_demo)
     VALUES ($1, $2, $3, $4, 'Asesoría', $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      e.cuentaId,
      clienteId,
      datos.citaId ?? null,
      montoCop,
      estado,
      estado === 'validado_humano' ? e.admin : null,
      estado === 'validado_humano' ? new Date(en.getTime() + 3_600_000) : null,
      estado === 'rechazado' ? 'Comprobante ilegible' : null,
      en,
      datos.demo ?? false,
    ],
  );
  return id;
}

/** La lectura que daría el sincronizador de Chatwoot (mensajes de la persona, con texto). */
function lectura(hash: string, mensajes: { id: number; en: Date }[], porTelefono = true) {
  return {
    conversacionId: 321,
    bandejaId: 4,
    identidadHash: hash,
    porTelefono,
    mensajes: mensajes.map(m => ({ id: m.id, en: m.en.getTime(), texto: 'Hola, sí me interesa' })),
  };
}

const contexto = (e: Escenario, usuario = e.supervisora) => contextoDe(e.cuentaId, usuario);

//*************************************************//
//****  Reglas puras                           ****//
//*************************************************//

describe('E-P5M · reglas (puras)', () => {
  const env = (id: string, campanaId: string, persona: string, n: number): EnvioMedido => ({ id, campanaId, persona, enviadoEn: dia(n).getTime() });
  const ev = (tipo: EventoPersona['tipo'], persona: string, n: number, ref: string): EventoPersona => ({ tipo, persona, en: dia(n).getTime(), ref });

  it('ventana: dentro cuenta, fuera no, y antes del mensaje tampoco', () => {
    const envios = [env('e1', 'A', 'p:1', 0)];
    const atribuidos = atribuir(
      envios,
      [ev('cita_nueva', 'p:1', 30, 'dentro'), ev('cita_nueva', 'p:1', 30.0001, 'fuera'), ev('cita_nueva', 'p:1', -0.5, 'antes'), ev('cita_nueva', 'p:1', 0, 'mismo-instante')],
      ventanaMs(30),
    );
    assert.deepEqual(atribuidos.map(a => a.ref), ['dentro']);
  });

  it('último contacto: el evento va a la campaña del último mensaje anterior, y una sola vez', () => {
    const envios = [env('a', 'A', 'p:1', 0), env('b', 'B', 'p:1', 10), env('c', 'C', 'p:2', 0)];
    const atribuidos = atribuir(
      envios,
      [ev('respuesta', 'p:1', 2, 'r1'), ev('respuesta', 'p:1', 11, 'r2'), ev('respuesta', 'p:1', 11, 'r2'), ev('pago', 'p:2', 3, 'x')],
      ventanaMs(30),
    );
    assert.deepEqual(
      atribuidos.map(a => [a.ref, a.campanaId]),
      [
        ['r1', 'A'],
        ['x', 'C'],
        ['r2', 'B'],
      ],
    );
  });

  it('el último contacto fuera de ventana no devuelve el evento a una campaña anterior', () => {
    const atribuidos = atribuir([env('a', 'A', 'p:1', 0), env('b', 'B', 'p:1', 5)], [ev('cita_nueva', 'p:1', 40, 'tarde')], ventanaMs(30));
    assert.deepEqual(atribuidos, []);
  });

  it('porcentaje con un decimal, redondeado; sin total, «sin dato»', () => {
    assert.equal(porcentaje(1, 3), 33.3);
    assert.equal(porcentaje(2, 3), 66.7);
    assert.equal(porcentaje(0, 5), 0);
    assert.equal(porcentaje(1, 0), null);
  });

  it('la ventana y el interruptor salen del entorno; vacío es la propuesta de 30 días y apagado', () => {
    const vacio = opcionesMetricasDesdeEntorno({} as NodeJS.ProcessEnv);
    assert.equal(vacio.ventanaDias, VENTANA_PROPUESTA_DIAS);
    assert.equal(VENTANA_PROPUESTA_DIAS, 30);
    assert.equal(vacio.ventanaPropuesta, true);
    assert.equal(vacio.respuestas, false);
    assert.deepEqual(vacio.avisos, []);
    const catorce = opcionesMetricasDesdeEntorno({ CRM_METRICAS_CAMPANAS_VENTANA_DIAS: '14', CRM_METRICAS_CAMPANAS_RESPUESTAS: 'encendido' } as NodeJS.ProcessEnv);
    assert.deepEqual([catorce.ventanaDias, catorce.ventanaPropuesta, catorce.respuestas], [14, false, true]);
    for (const raro of ['0', '181', 'treinta', '7.5']) {
      const o = opcionesMetricasDesdeEntorno({ CRM_METRICAS_CAMPANAS_VENTANA_DIAS: raro } as NodeJS.ProcessEnv);
      assert.equal(o.ventanaDias, 30, raro);
      assert.equal(o.ventanaPropuesta, true, raro);
      assert.equal(o.avisos.length, 1, raro);
    }
    const si = opcionesMetricasDesdeEntorno({ CRM_METRICAS_CAMPANAS_RESPUESTAS: 'si' } as NodeJS.ProcessEnv);
    assert.equal(si.respuestas, false, 'solo «encendido» registra');
    assert.match(si.avisos.join(' '), /respuestas a campañas tiene un valor que no entendemos: queda apagado/);
  });
});

//*************************************************//
//****  Escenarios Gherkin                     ****//
//*************************************************//

describe('E-P5M · escenarios de ', () => {
  it('atribución: responde y agenda en la ventana → cuenta para la campaña y el segmento; la asesoría pagada y el servicio conservan el origen', async () => {
    const e = await escenario();
    const ana = await persona(e.cuentaId);
    const c = await campana(e, 'Asesoría noviembre', { segmento: 'No asistieron (oct)' });
    const envioId = await envio(e.cuentaId, c, { clienteId: ana.clienteId }, dia(0));
    assert.equal(await registro().registrar(lectura(ana.hash, [{ id: 501, en: dia(1) }]), e.cuentaId), 1);
    const asesoria = await citaNueva(e, ana.clienteId, dia(2));
    const pagoId = await pago(e, ana.clienteId, 80_000, dia(3), { citaId: asesoria });
    await citaNueva(e, ana.clienteId, dia(20), 'servicio');

    const detalle = await casos().detalle(contexto(e), c);
    assert.equal(detalle.publico, 'Segmento guardado: No asistieron (oct)');
    assert.deepEqual(
      detalle.eventos.map(x => [x.tipo, x.citaTipo, x.envioId]),
      [
        ['respuesta', null, envioId],
        ['cita_nueva', 'asesoria', envioId],
        ['pago', 'asesoria', envioId],
        ['cita_nueva', 'servicio', envioId],
      ],
    );
    assert.equal(detalle.eventos.find(x => x.tipo === 'pago')?.pagoId, pagoId);
    assert.equal(detalle.eventos.find(x => x.tipo === 'pago')?.montoCop, 80_000);
    assert.equal(detalle.respuestas.valor, 1);
    assert.equal(detalle.agendaron, 1);
    assert.equal(detalle.reactivacion.valor, 100);
    assert.equal(detalle.ingreso.valorCop, 80_000);
  });

  it('reporte por campaña: enviados, entregados, respuestas, reactivación, reagendadas e ingreso, sin costo ni ROI', async () => {
    const e = await escenario();
    const [ana, bea, caro, dora] = [await persona(e.cuentaId), await persona(e.cuentaId), await persona(e.cuentaId), await persona(e.cuentaId)];
    // Una cita de antes de la campaña, que se reagenda después.
    const deAntes = await citaNueva(e, bea.clienteId, dia(-20));
    const madre = await campana(e, 'Día de la madre');
    await envio(e.cuentaId, madre, { clienteId: ana.clienteId }, dia(0));
    await envio(e.cuentaId, madre, { clienteId: bea.clienteId }, dia(0));
    await envio(e.cuentaId, madre, { clienteId: caro.clienteId }, dia(0));
    await envio(e.cuentaId, madre, { clienteId: dora.clienteId }, dia(0), { estado: 'fallido' });
    await registro().registrar(lectura(ana.hash, [{ id: 10, en: dia(1) }]), e.cuentaId);
    await reagendar(deAntes, dia(4));
    await pago(e, bea.clienteId, 10_000, dia(5));
    const maraton = await campana(e, 'Maratón asesoría');
    await envio(e.cuentaId, maraton, { clienteId: caro.clienteId }, dia(40));

    const reporte = await casos().reporte(contexto(e));
    const fila = reporte.items.find(x => x.campanaId === madre)!;
    assert.equal(fila.enviados, 3, 'el fallido no cuenta como enviado');
    // nadie preguntó aún a Chatwoot: los tres salieron y están «sin confirmar» (no «entregados»).
    assert.deepEqual(
      [fila.entregados.valor, fila.entregados.leidos, fila.entregados.noEntregados, fila.entregados.sinConfirmar, fila.entregados.motivo, fila.entregados.formula],
      [0, 0, 0, 3, null, FORMULA_ENTREGA],
    );
    assert.equal(fila.alcanzados, 3);
    assert.deepEqual(fila.respuestas, { valor: 1, motivo: null });
    assert.equal(fila.agendaron, 1);
    assert.equal(fila.reactivacion.reactivados, 2);
    assert.equal(fila.reactivacion.valor, 66.7);
    assert.equal(fila.reactivacion.formula, FORMULA_REACTIVACION);
    assert.equal(fila.citasReagendadas.valor, 1);
    assert.deepEqual([fila.ingreso.valorCop, fila.ingreso.pagos], [10_000, 1]);
    // ni costo, ni tarifa, ni rentabilidad, aunque el CRM tenga tarifa configurada.
    assert.equal('costo' in fila, false);
    assert.equal('roi' in fila, false);
    assert.doesNotMatch(JSON.stringify(reporte), /costo|tarifa|rentabilidad|\broi\b|millon[eé]simas|moneda/i);
    assert.equal(fila.ventana.abierta, false);
    assert.equal(fila.ventana.hasta, dia(30).toISOString());
    const otra = reporte.items.find(x => x.campanaId === maraton)!;
    assert.deepEqual([otra.enviados, otra.respuestas.valor, otra.ingreso.valorCop], [1, 0, 0]);
    assert.equal(reporte.ventanaDias, 30);
    assert.equal(reporte.ventanaPropuesta, true);
    assert.match(reporte.regla, /plazo propuesto/);
    assert.doesNotMatch(reporte.regla, /\[|migración|validado_humano/);
  });

  it('sin promesa comercial: el reporte y el detalle dicen que son mediciones, no garantías', async () => {
    const e = await escenario();
    const c = await campana(e, 'Control vencido');
    const reporte = await casos().reporte(contexto(e));
    const detalle = await casos().detalle(contexto(e), c);
    for (const aviso of [reporte.aviso, detalle.aviso]) {
      assert.equal(aviso, AVISO_ART_55);
      assert.match(aviso, /no garantías de resultados/);
    }
    // dice lo mismo que la regla en palabras del negocio, sin citar el contrato en la pantalla.
    assert.match(AVISO_ART_55, /no prueban que la campaña lo causara/);
    assert.doesNotMatch(AVISO_ART_55, /Art\.|Contrato|PROVEEDOR/);
  });
});

//*************************************************//
//****  Atribución sobre la base               ****//
//*************************************************//

describe('E-P5M · atribución por ventana y último contacto', () => {
  it('dentro y fuera de la ventana: una cita a los 29 días cuenta y una a los 31 no', async () => {
    const e = await escenario();
    const [dentro, fuera] = [await persona(e.cuentaId), await persona(e.cuentaId)];
    const c = await campana(e, 'Reactivación');
    await envio(e.cuentaId, c, { clienteId: dentro.clienteId }, dia(0));
    await envio(e.cuentaId, c, { clienteId: fuera.clienteId }, dia(0));
    await citaNueva(e, dentro.clienteId, dia(29));
    await citaNueva(e, fuera.clienteId, dia(31));
    await pago(e, fuera.clienteId, 50_000, dia(31));
    const m = (await casos().reporte(contexto(e))).items.find(x => x.campanaId === c)!;
    assert.deepEqual([m.agendaron, m.ingreso.valorCop], [1, 0]);
    // Con 14 días, tampoco la de los 29.
    const corta = (await casos(opciones({ ventanaDias: 14, ventanaPropuesta: false })).reporte(contexto(e))).items.find(x => x.campanaId === c)!;
    assert.equal(corta.agendaron, 0);
  });

  it('dos campañas a la misma persona: cada evento va a la del último mensaje anterior, y ninguno se cuenta dos veces', async () => {
    const e = await escenario();
    const ana = await persona(e.cuentaId);
    const a = await campana(e, 'Campaña A');
    const b = await campana(e, 'Campaña B');
    await envio(e.cuentaId, a, { clienteId: ana.clienteId }, dia(0));
    await envio(e.cuentaId, b, { clienteId: ana.clienteId }, dia(10));
    await registro().registrar(lectura(ana.hash, [{ id: 1, en: dia(2) }, { id: 2, en: dia(11) }]), e.cuentaId);
    await citaNueva(e, ana.clienteId, dia(5));
    await pago(e, ana.clienteId, 120_000, dia(12));
    const reporte = await casos().reporte(contexto(e));
    const ma = reporte.items.find(x => x.campanaId === a)!;
    const mb = reporte.items.find(x => x.campanaId === b)!;
    assert.deepEqual([ma.respuestas.valor, ma.agendaron, ma.ingreso.valorCop], [1, 1, 0]);
    assert.deepEqual([mb.respuestas.valor, mb.agendaron, mb.ingreso.valorCop], [1, 0, 120_000]);
    const da = await casos().detalle(contexto(e), a);
    const db = await casos().detalle(contexto(e), b);
    assert.equal(da.eventos.length + db.eventos.length, 4, 'dos respuestas, una cita y un pago: cuatro eventos, ninguno repetido');
  });

  it('la persona se reconoce por el cliente del envío, por el lead convertido y por el teléfono del lead', async () => {
    const e = await escenario();
    const convertida = await persona(e.cuentaId, true);
    const porTelefono = await persona(e.cuentaId);
    const leadSuelto = await crearLead(pg, e.cuentaId, null);
    await pg.query(`UPDATE leads SET telefono_hash = $2 WHERE id = $1`, [leadSuelto, porTelefono.hash]);
    const c = await campana(e, 'Leads');
    await envio(e.cuentaId, c, { leadId: convertida.leadId }, dia(0));
    await envio(e.cuentaId, c, { leadId: leadSuelto }, dia(0));
    await citaNueva(e, convertida.clienteId, dia(3));
    await citaNueva(e, porTelefono.clienteId, dia(4));
    const m = (await casos().reporte(contexto(e))).items.find(x => x.campanaId === c)!;
    assert.equal(m.agendaron, 2);
  });
});

//*************************************************//
//****  Ingreso y «sin dato»                   ****//
//*************************************************//

describe('E-P5M · ingreso y «sin dato»: nunca se inventan ingresos', () => {
  it('el ingreso de pagos validados sí se mide (es del cliente, no gasto)', async () => {
    const e = await escenario();
    const ana = await persona(e.cuentaId);
    const c = await campana(e, 'Ingreso medido');
    await envio(e.cuentaId, c, { clienteId: ana.clienteId }, dia(0));
    await pago(e, ana.clienteId, 90_000, dia(2));
    const m = (await casos().reporte(contexto(e))).items[0]!;
    assert.equal(m.ingreso.valorCop, 90_000, 'el ingreso sí se mide');
  });

  it('sin ingresos: los pagos pendientes, rechazados o de demostración no cuentan', async () => {
    const e = await escenario();
    const ana = await persona(e.cuentaId);
    const c = await campana(e, 'Sin ingresos');
    await envio(e.cuentaId, c, { clienteId: ana.clienteId }, dia(0));
    await pago(e, ana.clienteId, 500_000, dia(2), { estado: 'pago_pendiente_validacion' });
    await pago(e, ana.clienteId, 400_000, dia(2), { estado: 'iniciado' });
    await pago(e, ana.clienteId, 300_000, dia(3), { estado: 'rechazado' });
    await pago(e, ana.clienteId, 200_000, dia(4), { estado: 'reintegrado' });
    await pago(e, ana.clienteId, 100_000, dia(4), { demo: true });
    const m = (await casos().reporte(contexto(e))).items[0]!;
    assert.deepEqual([m.ingreso.valorCop, m.ingreso.pagos], [0, 0]);
  });

  it('con ingresos de pagos reales: suma los validados por una persona dentro de la ventana', async () => {
    const e = await escenario();
    const [ana, bea] = [await persona(e.cuentaId), await persona(e.cuentaId)];
    const c = await campana(e, 'Con ingresos');
    await envio(e.cuentaId, c, { clienteId: ana.clienteId }, dia(0));
    await envio(e.cuentaId, c, { clienteId: bea.clienteId }, dia(0));
    await pago(e, ana.clienteId, 6_000, dia(1));
    await pago(e, bea.clienteId, 4_000, dia(29));
    await pago(e, bea.clienteId, 7_000, dia(-1), {});
    const m = (await casos().reporte(contexto(e))).items[0]!;
    assert.deepEqual([m.ingreso.valorCop, m.ingreso.pagos], [10_000, 2], 'el pago de antes del mensaje no cuenta');
  });

  it('una campaña sin envíos (el envío está apagado) dice «sin dato» en las tasas y cero en lo contado', async () => {
    const e = await escenario();
    const c = await campana(e, 'Aprobada sin enviar', { estado: 'aprobada' });
    const m = await casos().detalle(contexto(e), c);
    assert.equal(m.enviados, 0);
    assert.deepEqual([m.reactivacion.valor, m.reactivacion.motivo], [null, SIN_ENVIOS]);
    assert.deepEqual([m.respuestas.valor, m.respuestas.motivo], [null, SIN_ENVIOS]);
    assert.deepEqual([m.citasReagendadas.valor, m.ingreso.valorCop, m.agendaron], [0, 0, 0]);
    assert.equal(m.ventana.hasta, null);
    assert.deepEqual(m.eventos, []);
  });

  it('las campañas de demostración no se miden; un borrador no sale en el reporte; otra cuenta no ve la campaña', async () => {
    const e = await escenario();
    const ana = await persona(e.cuentaId);
    const demo = await campana(e, 'Demo', { demo: true });
    await envio(e.cuentaId, demo, { clienteId: ana.clienteId }, dia(0), { demo: true });
    const borrador = await campana(e, 'Borrador', { estado: 'borrador' });
    const reporte = await casos().reporte(contexto(e));
    assert.deepEqual(reporte.items.map(x => x.campanaId), []);
    assert.equal((await casos().detalle(contexto(e), borrador)).enviados, 0);
    const otra = await escenario();
    await assert.rejects(casos().detalle(contexto(otra), borrador), ErrorNoEncontrado);
    await assert.rejects(casos().detalle(contexto(e), 'no-es-uuid'), ErrorNoEncontrado);
  });

  it('solo lectura: medir no escribe nada en la base', async () => {
    const e = await escenario();
    const ana = await persona(e.cuentaId);
    const c = await campana(e, 'Lectura');
    await envio(e.cuentaId, c, { clienteId: ana.clienteId }, dia(0));
    const sentencias: string[] = [];
    const base = comoBaseDatos(pg);
    const espia = { query: (texto: string, params?: unknown[]) => (sentencias.push(texto), base.query(texto, params)) };
    const espiados = new CasosMetricasCampanas(espia as never, opciones());
    await espiados.reporte(contexto(e));
    await espiados.detalle(contexto(e), c);
    assert.ok(sentencias.length >= 5);
    for (const sql of sentencias) assert.match(sql.trim(), /^SELECT\b/i, sql.slice(0, 80));
  });
});

//*************************************************//
//****  Registro de respuestas (049)           ****//
//*************************************************//

describe('E-P5M · registro de respuestas por WhatsApp', () => {
  it('apagado: escucha (el negocio lo enciende sin reiniciar) pero no escribe, y la tasa dice «sin dato» con la cota de quien agendó', async () => {
    const e = await escenario();
    const [ana, bea] = [await persona(e.cuentaId), await persona(e.cuentaId)];
    const c = await campana(e, 'Apagado');
    await envio(e.cuentaId, c, { clienteId: ana.clienteId }, dia(0));
    await envio(e.cuentaId, c, { clienteId: bea.clienteId }, dia(0));
    await citaNueva(e, bea.clienteId, dia(2));
    const apagado = opciones({ respuestas: false });
    const oyentes: unknown[] = [];
    new RegistroRespuestasCampanas(comoBaseDatos(pg) as never, { alMensajesEntrantes: (o: unknown) => oyentes.push(o) } as never, apagado).onModuleInit();
    assert.equal(oyentes.length, 1, 'escucha siempre: registrar mira el interruptor en cada lectura');
    assert.equal(await registro(apagado).registrar(lectura(ana.hash, [{ id: 1, en: dia(1) }]), e.cuentaId), 0);
    assert.equal((await pg.query(`SELECT 1 FROM respuestas_envio_campana WHERE cuenta_id = $1`, [e.cuentaId])).rows.length, 0);
    const m = (await casos(apagado).reporte(contexto(e))).items[0]!;
    assert.deepEqual([m.respuestas.valor, m.respuestas.motivo], [null, RESPUESTAS_APAGADAS]);
    assert.deepEqual([m.reactivacion.valor, m.reactivacion.motivo, m.reactivacion.cotaInferior], [null, RESPUESTAS_APAGADAS, 50]);
    const encendido = opciones();
    new RegistroRespuestasCampanas(comoBaseDatos(pg) as never, { alMensajesEntrantes: (o: unknown) => oyentes.push(o) } as never, encendido).onModuleInit();
    assert.equal(oyentes.length, 2, 'encendido escucha al sincronizador');
  });

  it('encendido: anota la primera respuesta posterior al envío y dentro de la ventana; idempotente; sin texto ni teléfono', async () => {
    const e = await escenario();
    const [ana, bea] = [await persona(e.cuentaId, true), await persona(e.cuentaId)];
    const c = await campana(e, 'Encendido');
    const envioAna = await envio(e.cuentaId, c, { leadId: ana.leadId }, dia(0));
    const envioBea = await envio(e.cuentaId, c, { clienteId: bea.clienteId }, dia(0));
    const r = registro();
    // Antes del envío no cuenta; la del día 3 sí.
    assert.equal(await r.registrar(lectura(ana.hash, [{ id: 7, en: dia(-1) }, { id: 9, en: dia(3) }]), e.cuentaId), 1);
    assert.equal(await r.registrar(lectura(ana.hash, [{ id: 9, en: dia(3) }]), e.cuentaId), 0, 'releer no cambia nada');
    // Aparece una anterior (otra pasada): se queda la primera.
    assert.equal(await r.registrar(lectura(ana.hash, [{ id: 8, en: dia(1) }]), e.cuentaId), 1);
    // Fuera de la ventana, o de una conversación que no es de un teléfono, no.
    assert.equal(await r.registrar(lectura(bea.hash, [{ id: 20, en: dia(31) }]), e.cuentaId), 0);
    assert.equal(await r.registrar(lectura(bea.hash, [{ id: 21, en: dia(2) }], false), e.cuentaId), 0);
    const filas = await pg.query<{ envio_id: string; respondida_en: Date; mensaje_externo: string; conversacion_externa: string }>(
      `SELECT envio_id, respondida_en, mensaje_externo, conversacion_externa FROM respuestas_envio_campana WHERE cuenta_id = $1`,
      [e.cuentaId],
    );
    assert.deepEqual(
      filas.rows.map(f => [f.envio_id, new Date(f.respondida_en).toISOString(), f.mensaje_externo, f.conversacion_externa]),
      [[envioAna, dia(1).toISOString(), '8', '321']],
    );
    assert.ok(!filas.rows.some(f => f.envio_id === envioBea));
    const columnas = await pg.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'respuestas_envio_campana' ORDER BY column_name`,
    );
    assert.deepEqual(
      columnas.rows.map(x => x.column_name),
      ['conversacion_externa', 'cuenta_id', 'envio_id', 'mensaje_externo', 'registrada_en', 'respondida_en'],
      'ni texto ni teléfono',
    );
    // Borrar la campaña borra sus envíos y sus respuestas.
    await pg.query(`DELETE FROM campanas WHERE id = $1`, [c]);
    assert.equal((await pg.query(`SELECT 1 FROM respuestas_envio_campana WHERE cuenta_id = $1`, [e.cuentaId])).rows.length, 0);
  });
});

//*************************************************//
//****  Migración 049                          ****//
//*************************************************//

describe('E-P5M · migración 049', () => {

});

//*************************************************//
//****  Registro, permisos y HTTP              ****//
//*************************************************//

describe('E-P5M · registro y permisos', () => {
  it('AppModule monta el controlador y los proveedores; las dos rutas son de Campañas (campana:leer), que no trae el rol user', () => {
    const controladores = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[];
    const proveedores = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[];
    assert.ok(controladores.includes(ControladorMetricasCampanas));
    assert.ok(proveedores.includes(CasosMetricasCampanas));
    assert.ok(proveedores.includes(RegistroRespuestasCampanas));
    assert.ok(proveedores.some(p => typeof p === 'object' && p !== null && (p as { provide?: unknown }).provide === OPCIONES_METRICAS_CAMPANAS));
    const permisos = Object.fromEntries(
      Object.getOwnPropertyNames(ControladorMetricasCampanas.prototype)
        .filter(n => n !== 'constructor')
        .map(n => [n, Reflect.getMetadata(PERMISO, (ControladorMetricasCampanas.prototype as any)[n])]),
    );
    assert.deepEqual(permisos, { reporte: 'campana:leer', detalle: 'campana:leer' });
    assert.ok((PERMISOS as readonly string[]).includes('campana:leer'));
    assert.ok(!FabricaRol.desde('user').puede('campana:leer'), 'el rol de plataforma user no trae campana:leer');
  });

  it('.env.example deja el interruptor en manos del negocio (sin decisión, apagado) y la ventana vacía', () => {
    const texto = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match(texto, /^CRM_METRICAS_CAMPANAS_RESPUESTAS=panel$/m);
    olvidarDecisionesNegocio();
    const valor = /^CRM_METRICAS_CAMPANAS_RESPUESTAS=(.*)$/m.exec(texto)![1];
    assert.equal(interruptorDelPanelEncendido('respuestas_campanas', { CRM_METRICAS_CAMPANAS_RESPUESTAS: valor }), false);
    assert.match(texto, /^CRM_METRICAS_CAMPANAS_VENTANA_DIAS=$/m);
  });
});

describe('E-P5M · por HTTP con la guardia de permisos', () => {
  let app: INestApplication;
  let base: string;
  let e: Escenario;
  let campanaId: string;
  let ana: { clienteId: string; leadId: string | null; hash: string };
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

  before(async () => {
    e = await escenario();
    ana = await persona(e.cuentaId);
    campanaId = await campana(e, 'HTTP');
    await envio(e.cuentaId, campanaId, { clienteId: ana.clienteId }, dia(0));
    const db = baseConTransaccion(pg);
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: [ControladorMetricasCampanas],
      providers: [
        CasosMetricasCampanas,
        RegistroRespuestasCampanas,
        { provide: BaseDatos, useValue: db },
        { provide: OPCIONES_METRICAS_CAMPANAS, useValue: opciones() },
        { provide: ESTADO_ENVIO_CAMPANAS, useValue: CON_TARIFA },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
  });

  async function pedir(ruta: string, usuario: string | null) {
    const cabeceras: Record<string, string> = {};
    if (usuario) cabeceras['Authorization'] = `Bearer ${usuario}`;
    const r = await fetch(`${base}/api/metricas-campanas${ruta}`, { headers: cabeceras });
    const texto = await r.text();
    return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
  }

  it('sin sesión 401; la asesora y auditoría ven', async () => {
    assert.equal((await pedir('', null)).estado, 401);
    assert.equal((await pedir(`/${campanaId}`, null)).estado, 401);
    assert.equal((await pedir('', e.asesora)).estado, 200);
    assert.equal((await pedir(`/${campanaId}`, e.asesora)).estado, 200);
    assert.equal((await pedir('', e.auditora)).estado, 200);
  });

  it('supervisión y administración (Campañas) ven el reporte y el detalle; una campaña que no existe es 404', async () => {
    for (const usuario of [e.supervisora, e.admin]) {
      const reporte = await pedir('', usuario);
      assert.equal(reporte.estado, 200);
      assert.equal(reporte.json.items.length, 1);
      assert.equal(reporte.json.aviso, AVISO_ART_55);
      const detalle = await pedir(`/${campanaId}`, usuario);
      assert.equal(detalle.estado, 200);
      assert.equal(detalle.json.enviados, 1);
      assert.equal ('roi' in detalle.json || 'costo' in detalle.json, false, '');
    }
    assert.equal((await pedir(`/${randomUUID()}`, e.supervisora)).estado, 404);
  });

  it('Nest arma el registro de respuestas con su base (sin sincronizador, no escucha nada)', async () => {
    const registrado = app.get(RegistroRespuestasCampanas);
    assert.equal(await registrado.registrar(lectura(ana.hash, [{ id: 77, en: dia(2) }]), e.cuentaId), 1);
    assert.equal((await pedir(`/${campanaId}`, e.supervisora)).json.respuestas.valor, 1);
  });
});
