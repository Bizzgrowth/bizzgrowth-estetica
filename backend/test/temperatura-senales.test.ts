import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { senalesWhatsappDeLead } from '../src/modulos/crm/senales-whatsapp-scoring';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { puntajeEnSuTramo, REGLAS_TEMPERATURA_POR_DEFECTO, temperaturaPorSenales, type SenalesTemperatura } from '../src/modulos/scoring/temperatura-senales';

/** la temperatura sale de señales concretas y se enfría si el cliente deja de responder. Datos inventados. */
const DIA = 86_400_000;
const AHORA = Date.parse('2026-11-24T12:00:00Z');
const R = REGLAS_TEMPERATURA_POR_DEFECTO;

function whatsapp(parcial: Partial<NonNullable<SenalesTemperatura['whatsapp']>> = {}): NonNullable<SenalesTemperatura['whatsapp']> {
  return {
    mensajesCliente: 1, pidioCita: false, pagoOAbono: false, datosParciales: false, intencionTibia: false,
    ultimoMensajeCliente: AHORA - 1000, ultimaRespuestaNegocio: AHORA, ...parcial,
  };
}
const nivel = (s: Partial<SenalesTemperatura>) =>
  temperaturaPorSenales({ servicioConcreto: false, intencionEnTexto: false, whatsapp: whatsapp(), ...s }, AHORA, R).nivel;

function conversacion(parcial: Partial<ConversacionDerivada>): ConversacionDerivada {
  return {
    id: 1, bandejaId: 1, estado: 'open', creadaEn: 0, ultimaActividad: 0, marca: '', etiquetas: [], contactoId: null, identidadHash: null,
    ficha: null, ultimoMensajeId: 0, mensajesCompletos: true, mensajesCliente: 1, primerEntrante: 0, primeraAgente: null, primeraAsesora: null,
    mensajesAgente: 0, asesoras: {}, intenciones: [], tratamientos: {}, notas: [], casos: [], interesAgente: [], primerTratamiento: null,
    asignadaA: null, pasoAgenda: null, ultimoEntrante: null, ultimoNegocio: null, ...parcial,
  };
}

describe('temperatura por señales', () => {
  it('frío: solo saluda, no responde, o pregunta el precio una vez', () => {
    assert.equal(nivel({ whatsapp: whatsapp({ mensajesCliente: 1 }) }), 'frio'); // saludo, sin servicio
    assert.equal(nivel({ whatsapp: whatsapp({ mensajesCliente: 0 }), servicioConcreto: true }), 'frio'); // nunca respondió
    assert.equal(nivel({ whatsapp: whatsapp({ mensajesCliente: 1 }), servicioConcreto: true }), 'frio'); // precio una vez
  });

  it('tibio: servicio concreto con intención, datos parciales o conversación que sigue; sin servicio, nunca', () => {
    assert.equal(nivel({ servicioConcreto: true, whatsapp: whatsapp({ intencionTibia: true }) }), 'tibio');
    assert.equal(nivel({ servicioConcreto: true, whatsapp: whatsapp({ datosParciales: true }) }), 'tibio');
    assert.equal(nivel({ servicioConcreto: true, whatsapp: whatsapp({ mensajesCliente: R.minMensajesTibio }) }), 'tibio');
    assert.equal(nivel({ servicioConcreto: false, whatsapp: whatsapp({ mensajesCliente: 9, intencionTibia: true }) }), 'frio');
  });

  it('caliente: pide cita o cupo, o pregunta por pago o abono, aunque tenga pocos mensajes', () => {
    assert.equal(nivel({ whatsapp: whatsapp({ pidioCita: true }) }), 'caliente');
    assert.equal(nivel({ whatsapp: whatsapp({ pagoOAbono: true }) }), 'caliente');
  });

  it('decaimiento: el negocio respondió y ella no volvió; si el negocio no ha respondido, no se enfría', () => {
    const hace = (dias: number, extra: Partial<NonNullable<SenalesTemperatura['whatsapp']>> = {}) =>
      whatsapp({ ultimoMensajeCliente: AHORA - dias * DIA, ultimaRespuestaNegocio: AHORA - dias * DIA + 1000, ...extra });
    assert.equal(nivel({ whatsapp: hace(2, { pidioCita: true }) }), 'caliente');
    assert.equal(nivel({ whatsapp: hace(R.diasEnfriarCaliente + 1, { pidioCita: true }) }), 'tibio');
    assert.equal(nivel({ whatsapp: hace(R.diasEnfriarTibio + 1, { pidioCita: true }) }), 'frio');
    assert.equal(nivel({ servicioConcreto: true, whatsapp: hace(R.diasEnfriarTibio + 1, { intencionTibia: true }) }), 'frio');
    // Ella escribió hace 20 días y el negocio nunca contestó: no es silencio de ella.
    assert.equal(nivel({ whatsapp: hace(20, { pidioCita: true, ultimaRespuestaNegocio: null }) }), 'caliente');
  });

  it('el puntaje queda dentro del tramo de su temperatura (idempotente) y las señales salen de la conversación', () => {
    const u = { umbralTibio: 40, umbralCaliente: 70 };
    assert.equal(puntajeEnSuTramo(95, 'frio', u), 39);
    assert.equal(puntajeEnSuTramo(10, 'tibio', u), 40);
    assert.equal(puntajeEnSuTramo(99, 'tibio', u), 69);
    assert.equal(puntajeEnSuTramo(20, 'caliente', u), 70);
    assert.equal(puntajeEnSuTramo(puntajeEnSuTramo(95, 'frio', u), 'frio', u), 39);

    const w = senalesWhatsappDeLead([
      conversacion({ intenciones: ['quiere_agendar'], ultimoEntrante: 5, ultimoNegocio: 9 }),
      conversacion({ intenciones: ['como_pagar', 'da_nombre', 'objecion_tiempo_viaje'], ultimoEntrante: 7 }),
    ])!;
    assert.deepEqual(
      [w.pidioCita, w.pagoOAbono, w.datosParciales, w.intencionTibia, w.ultimoMensajeCliente, w.ultimaRespuestaNegocio],
      [true, true, true, true, 7, 9],
    );
  });
});
