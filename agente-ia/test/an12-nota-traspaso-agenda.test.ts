/**
 * AN-12: la nota interna del paso a una persona para agendar dice si el horario se verificó en la Agenda de la IA o solo
 * se pidió, y qué datos faltan para agendar (también los que el CRM exige en «Datos para agendar»), sin sus valores.
 * Modelo falso y datos sintéticos.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { estadoInicial } from '../src/cerebro/estado';
import { horarioEnLaNota, loQueSeSabe } from '../src/cerebro/herramientas';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { DatosValidados } from '../src/motor/validar-datos';
import { AHORA, conversacion, herramienta, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SOLO_NOMBRE: DatosValidados = {
  nombres: 'Ana',
  apellidos: 'Prueba',
  tipoDocumento: null,
  numeroDocumento: null,
  edad: null,
  fechaNacimiento: null,
  datosDe: 'ella',
  eleccion: null,
  servicio: null,
  correccion: false,
  ambiguo: false,
  partes: ['nombre'],
  rechazados: [],
};
const COMPLETOS: DatosValidados = { ...SOLO_NOMBRE, tipoDocumento: 'CC', numeroDocumento: '1000000001', edad: 30, partes: ['nombre', 'documento'] };
const INICIO = '2026-10-20T15:00:00.000Z';

describe('AN-12 · el horario en la nota', () => {
  it('con un cupo apartado: verificado en la Agenda de la IA, y si ya quedó confirmado', () => {
    const apartado = horarioEnLaNota({ ...estadoInicial(), reserva: { id: 'r-1', inicio: INICIO } }, AHORA);
    assert.match(apartado, /^horario verificado en la Agenda de la IA: cupo apartado para .+, sin confirmar$/);
    assert.match(horarioEnLaNota({ ...estadoInicial(), reserva: { id: 'r-1', inicio: INICIO }, confirmada: true }, AHORA), /, cita confirmada$/);
  });

  it('se le ofrecieron horarios y no eligió: sin apartar', () => {
    assert.match(horarioEnLaNota({ ...estadoInicial(), ofrecidas: [{ opcion: 1, inicio: INICIO }] }, AHORA), /^horario sin apartar: se le ofrecieron horarios libres/);
    assert.match(horarioEnLaNota({ ...estadoInicial(), yaOfrecidas: [INICIO] }, AHORA), /^horario sin apartar/);
  });

  it('sin consultar la agenda: sin verificar, lo pedido se confirma sobre la agenda real', () => {
    assert.match(horarioEnLaNota(estadoInicial(), AHORA), /^horario sin verificar: la IA no consultó la agenda/);
  });
});

describe('AN-12 · lo que falta para agendar', () => {
  it('para una cita: el horario y lo que falta con nombres que entiende la asesora, aunque no haya dado ningún dato', () => {
    const sabe = loQueSeSabe({ datos: null, estado: estadoInicial(), ahora: AHORA }, { cita: true });
    assert.match(sabe, /horario sin verificar/);
    assert.match(sabe, /sin datos registrados/);
    assert.match(sabe, /faltan para agendar: nombre, apellidos, tipo de documento, número de documento, edad/);
  });

  it('dio unos datos: cuáles dio y cuáles faltan, nunca sus valores', () => {
    const sabe = loQueSeSabe({ datos: SOLO_NOMBRE, estado: estadoInicial(), ahora: AHORA }, { cita: true });
    assert.match(sabe, /datos dados: nombre, apellidos; faltan para agendar: tipo de documento, número de documento, edad/);
    assert.ok(!sabe.includes('Ana') && !sabe.includes('Prueba'), sabe);
  });

  it('con todo: «datos para agendar: completos»; un dato propio del CRM que falta también se nombra (el día y la hora no)', () => {
    const completos = loQueSeSabe({ datos: COMPLETOS, estado: { ...estadoInicial(), reserva: { id: 'r-1', inicio: INICIO } }, ahora: AHORA }, { cita: true });
    assert.match(completos, /horario verificado en la Agenda de la IA/);
    assert.match(completos, /datos para agendar: completos/);
    assert.ok(!completos.includes('1000000001'), completos);
    const conCorreo = loQueSeSabe(
      {
        datos: COMPLETOS,
        estado: estadoInicial(),
        ahora: AHORA,
        fichaFaltan: { apartar: [], traspaso: [{ campo: 'correo', motivo: 'falta', mensaje: null }, { campo: 'diaPreferido', motivo: 'falta', mensaje: null }] },
      },
      { cita: true },
    );
    assert.match(conCorreo, /faltan para agendar: correo/);
    assert.ok(!conCorreo.includes('diaPreferido'), conCorreo);
  });

  it('sin cita (una queja, pedir una persona): ni el horario ni «faltan» si no dio datos, como antes', () => {
    const sabe = loQueSeSabe({ datos: null, estado: estadoInicial(), ahora: AHORA });
    assert.equal(sabe, 'sin datos registrados');
  });
});

describe('AN-12 · el paso a una persona para agendar, de punta a punta', () => {
  it('pasar_a_asesora con motivo agenda y sin consultar la agenda: la nota dice que el horario no se verificó y qué falta', async () => {
    const c = conversacion();
    const t = await c.turno('quiero agendar plan premium el martes en la tarde', [
      herramienta(['buscar_servicio', { consulta: 'plan premium' }]),
      herramienta(['pasar_a_asesora', { motivo: 'agenda', resumen: 'Quiere agendar el martes en la tarde.', servicio: 'Plan premium (tercio superior)', eligioElla: true }]),
      texto('Con gusto 🌸 Ya quedó tu pedido.'),
    ]);
    assert.ok(t.r);
    assert.equal(t.r.escalar, true);
    const nota = t.r.nota ?? '';
    assert.match(nota, /horario sin verificar/);
    assert.match(nota, /faltan para agendar: nombre, apellidos, tipo de documento, número de documento, edad/);
  });
});
