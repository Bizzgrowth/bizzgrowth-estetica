/**
 * «La IA confirma las citas» (Agenda › Lo que agenda la IA › Reglas, migración 182 del CRM): el agente lo lee de la
 * configuración del CRM en cada turno; la variable `AGENTE_AGENDA_IA_CONFIRMA` solo cuenta si el CRM nunca lo mandó; sin
 * el token de lectura de Chatwoot, lo del CRM no basta para confirmar.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { leerConfiguracionIa } from '../src/nucleo/config-ia';
import { CasosTurno } from '../src/turnos/casos-turno';

const BASE = {
  version: 3,
  estado: 'publicada',
  actualizadoEn: null,
  comportamiento: { tono: 'calido', identidad: null, asesorar: null, agendar: null, nuncaHacer: null },
  horarios: { zonaHoraria: 'America/Bogota', laboral: [], festivos: [], festivosConocidosHasta: null, rafagaEsperaS: null, atencionAgente: null },
  asesoria: { precioCop: null, condiciones: null, mediosPago: null, estado: 'vigente' },
  voz: { transcripcion: null, proveedorTranscripcion: null, proveedorVoz: null },
  datosPersonales: { plazoRespuestaDiasHabiles: null },
  datosParaAgendar: { campos: [], sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true },
  herramientas: { servicios: [], reglasActivas: 0, conocimientoVigente: 0, catalogoActivos: 0, profesionales: 0 },
};

/** `agendaIaConfirma` del turno con lo que haya leído del CRM, la variable de respaldo y el token de lectura. */
function confirma(agenda: unknown, respaldo: 'encendido' | 'apagado', tokenLectura: string | null): boolean {
  const actual = leerConfiguracionIa(agenda === undefined ? BASE : { ...BASE, agenda });
  const esto = { configIa: { actual }, modoConfirma: respaldo, configuracion: { chatwoot: tokenLectura ? { tokenLectura } : {} } };
  return (CasosTurno.prototype as unknown as { agendaIaConfirma(this: unknown): boolean }).agendaIaConfirma.call(esto);
}

describe('«La IA confirma las citas» desde el CRM', () => {
  it('lee `agenda.iaConfirma` solo si es sí o no', () => {
    assert.equal(leerConfiguracionIa({ ...BASE, agenda: { margenMin: 60, caducidadHoras: 12, iaConfirma: true } }).agenda?.iaConfirma, true);
    assert.equal(leerConfiguracionIa({ ...BASE, agenda: { margenMin: 60, caducidadHoras: 12, iaConfirma: 'si' } }).agenda?.iaConfirma, null);
    assert.equal(leerConfiguracionIa({ ...BASE, agenda: { margenMin: 60, caducidadHoras: 12 } }).agenda?.iaConfirma, null);
  });

  it('manda el CRM: apagado allí no confirma aunque la variable esté encendida, y encendido confirma aunque esté apagada', () => {
    assert.equal(confirma({ margenMin: 60, caducidadHoras: 12, iaConfirma: false }, 'encendido', 'token'), false);
    assert.equal(confirma({ margenMin: 60, caducidadHoras: 12, iaConfirma: true }, 'apagado', 'token'), true);
  });

  it('sin el dato del CRM, la variable de respaldo', () => {
    assert.equal(confirma(undefined, 'encendido', 'token'), true);
    assert.equal(confirma(undefined, 'apagado', 'token'), false);
    assert.equal(confirma({ margenMin: 60, caducidadHoras: 12 }, 'encendido', 'token'), true);
  });

  it('encendido en el CRM pero sin el token de lectura de Chatwoot: no confirma', () => {
    assert.equal(confirma({ margenMin: 60, caducidadHoras: 12, iaConfirma: true }, 'encendido', null), false);
  });
});
