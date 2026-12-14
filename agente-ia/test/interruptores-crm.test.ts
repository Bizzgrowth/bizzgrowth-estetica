import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { ConfiguracionIaEnCaliente, interruptoresDeVoz, leerConfiguracionIa, type FuenteConfiguracionIa } from '../src/nucleo/config-ia';
import { configuracionQueSigaLaIa, configuracionSeguimiento, configuracionVoz, transcripcionDeVoz } from '../src/nucleo/configuracion';
import { aplicarDecisionesDelCrm, decisionesDelCrm, modoEfectivo, modoServidor } from '../src/nucleo/interruptores-crm';
import { configuracionVision } from '../src/vision/lector-imagenes';

/**
 * 195: lo que el negocio decide en el CRM para el agente (seguimiento, seguimiento de la agenda, «que siga la IA») y el
 * modo «panel» de la voz y las fotos. La variable del servidor del agente frena; sin decisión, todo como antes.
 */

afterEach(() => aplicarDecisionesDelCrm(null));

describe('Interruptores del CRM en el agente', () => {
  it('matriz: vacía o «panel» manda el CRM; «encendido», el CRM (sin decisión, encendido); «apagado» y «sombra», el servidor', () => {
    assert.equal(modoServidor({}, 'AGENTE_SEGUIMIENTO', true), 'panel');
    assert.equal(modoServidor({ AGENTE_SEGUIMIENTO: ' Sombra ' }, 'AGENTE_SEGUIMIENTO', true), 'sombra');
    assert.throws(() => modoServidor({ AGENTE_QUE_SIGA_LA_IA: 'sombra' }, 'AGENTE_QUE_SIGA_LA_IA', false));
    assert.throws(() => modoServidor({ AGENTE_SEGUIMIENTO: 'si' }, 'AGENTE_SEGUIMIENTO', true), 'un valor raro hace fallar el arranque');
    assert.equal(modoEfectivo('panel', null), 'apagado');
    assert.equal(modoEfectivo('panel', true), 'encendido');
    assert.equal(modoEfectivo('encendido', null), 'encendido');
    assert.equal(modoEfectivo('encendido', false), 'apagado');
    assert.equal(modoEfectivo('apagado', true), 'apagado');
    assert.equal(modoEfectivo('sombra', true), 'sombra');
    // Sin decisión, las funciones de siempre dicen lo de siempre.
    assert.equal(configuracionQueSigaLaIa({}), false);
    assert.equal(configuracionQueSigaLaIa({ AGENTE_QUE_SIGA_LA_IA: 'encendido' }), true);
    assert.equal(configuracionSeguimiento({}), 'apagado');
    assert.equal(configuracionSeguimiento({ AGENTE_SEGUIMIENTO: 'sombra' }), 'sombra');
  });

  it('la configuración publicada trae las decisiones y, al aplicarse, el agente las usa', async () => {
    const cuerpo = { version: 3, estado: 'publicada', interruptores: { seguimiento: true, seguimientoAgenda: null, queSigaLaIa: 'si' } };
    const leida = leerConfiguracionIa(cuerpo);
    assert.deepEqual(leida.interruptores, { seguimiento: true, seguimientoAgenda: null, queSigaLaIa: null });
    const fuente: FuenteConfiguracionIa = {
      configuracionIa: async () => ({ estado: 200, cuerpo, etag: '"e1"' }),
    } as unknown as FuenteConfiguracionIa;
    const caliente = new ConfiguracionIaEnCaliente(fuente);
    await caliente.alDia();
    assert.deepEqual(decisionesDelCrm(), { seguimiento: true, seguimientoAgenda: null, queSigaLaIa: null });
    assert.equal(modoEfectivo('panel', decisionesDelCrm().seguimiento), 'encendido');
  });

  it('voz y fotos en «panel»: el conmutador publicado enciende; sin valor publicado, apagado; con «produccion», como antes', () => {
    assert.equal(configuracionVision({ AGENTE_VISION: 'panel' }).encendida, true);
    assert.equal(configuracionVision({ AGENTE_VISION: 'panel' }).soloPanel, true);
    assert.throws(() => configuracionVision({ AGENTE_VISION: 'si' }));
    const voz = configuracionVoz({ AGENTE_VOZ: 'panel', ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'v', AGENTE_VOZ_TRANSCRIPCION: 'panel' });
    assert.deepEqual([voz.modo, voz.soloPanel, voz.transcripcion, voz.transcripcionSoloPanel], ['produccion', true, true, true]);
    assert.equal(configuracionVoz({ AGENTE_VOZ: 'panel' }).modo, 'apagado', 'sin clave, apagada igual');
    assert.equal(transcripcionDeVoz(''), false);
    const sinPublicar = leerConfiguracionIa({ version: 1, estado: 'publicada' });
    assert.deepEqual(interruptoresDeVoz(sinPublicar), { leerFotos: true, transcribir: true, responderConVoz: true }, 'lo de siempre: el panel solo apaga');
    assert.deepEqual(interruptoresDeVoz(sinPublicar, { fotos: true, transcribir: true, voz: true }), { leerFotos: false, transcribir: false, responderConVoz: false });
    const publicado = leerConfiguracionIa({ version: 2, estado: 'publicada', voz: { leerFotos: true, transcripcion: false, responderConVoz: true } });
    assert.deepEqual(interruptoresDeVoz(publicado, { fotos: true, transcribir: true, voz: true }), { leerFotos: true, transcribir: false, responderConVoz: true });
  });
});
