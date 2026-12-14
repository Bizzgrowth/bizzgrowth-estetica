import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { ExecutionContext } from '@nestjs/common';
import { Configuracion } from '../src/nucleo/configuracion';
import { GuardiaServicio, coincide } from '../src/nucleo/guardia-servicio';
import { validarConsentimiento, validarContexto, validarPrimeraRespuesta } from '../src/modulos/interno/casos-agente-interno';

/**
 * API interna del CRM para el agente (ADR-018).
 *
 * Lo que se fija: sin token configurado no entra nadie; con token, solo quien
 * trae exactamente ese; y las peticiones mal formadas se rechazan antes de
 * tocar la base, porque esta API escribe leads y auditoría.
 */

const MINIMAS: Record<string, string> = {
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/d',
  JWT_SECRETO: 'secreto-de-prueba-largo',
  CIFRADO_CLAVE: 'a'.repeat(64),
  HMAC_CLAVE: 'b'.repeat(64),
};
const TOKEN = 't'.repeat(48);

let previo: NodeJS.ProcessEnv;
beforeEach(() => {
  previo = { ...process.env };
  delete process.env.AGENTE_TOKEN_SERVICIO;
  Object.assign(process.env, MINIMAS);
});
afterEach(() => {
  process.env = previo;
});

function peticionCon(authorization?: string): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers: authorization === undefined ? {} : { authorization } }) }),
  } as unknown as ExecutionContext;
}

describe('guardia de la API interna', () => {
  it('sin token configurado rechaza incluso a quien trae uno', () => {
    const guardia = new GuardiaServicio(new Configuracion());
    assert.throws(() => guardia.canActivate(peticionCon(`Bearer ${TOKEN}`)), /no está habilitada/);
  });

  it('un token corto en la configuración detiene el arranque', () => {
    process.env.AGENTE_TOKEN_SERVICIO = 'corto';
    assert.throws(() => new Configuracion(), /AGENTE_TOKEN_SERVICIO/);
  });

  it('acepta solo el token exacto', () => {
    process.env.AGENTE_TOKEN_SERVICIO = TOKEN;
    const guardia = new GuardiaServicio(new Configuracion());
    assert.equal(guardia.canActivate(peticionCon(`Bearer ${TOKEN}`)), true);
    assert.throws(() => guardia.canActivate(peticionCon()), /inválido/);
    assert.throws(() => guardia.canActivate(peticionCon(`Bearer ${TOKEN}x`)), /inválido/);
    assert.throws(() => guardia.canActivate(peticionCon(`Bearer ${'u'.repeat(48)}`)), /inválido/);
  });

  it('la comparación no se rompe con longitudes distintas', () => {
    assert.equal(coincide('a', 'ab'), false);
    assert.equal(coincide('', TOKEN), false);
  });
});

describe('validación de las peticiones del agente', () => {
  it('el contexto exige la conversación y normaliza vacíos a null', () => {
    assert.throws(() => validarContexto({ telefono: '+573001112233' }), /chatwootConversacionId/);
    assert.deepEqual(validarContexto({ telefono: ' +573001112233 ', chatwootContactoId: 7, nombre: '', chatwootConversacionId: 12 }), {
      telefono: '+573001112233',
      chatwootContactoId: '7',
      nombre: null,
      chatwootConversacionId: '12',
    });
  });

  it('el consentimiento solo admite aceptado o rechazado y una persona con uuid', () => {
    const base = {
      persona: { tipo: 'lead', id: '6f1c2b1e-1d1a-4c3b-9a7e-0e2f4b6a8c10' },
      estado: 'aceptado',
      chatwootConversacionId: '12',
      chatwootMensajeId: '345',
    };
    assert.equal(validarConsentimiento(base).estado, 'aceptado');
    assert.throws(() => validarConsentimiento({ ...base, estado: 'quizas' }), /Estado/);
    assert.throws(() => validarConsentimiento({ ...base, persona: { tipo: 'lead', id: '1; DROP' } }), /Persona/);
    assert.throws(() => validarConsentimiento({ ...base, persona: { tipo: 'usuario', id: base.persona.id } }), /Persona/);
  });
});

describe('primera respuesta humana', () => {
  const base = { respondidoEn: '2026-10-09T15:00:00.000Z', chatwootConversacionId: '12', chatwootMensajeId: '99' };
  const ahora = new Date('2026-10-09T15:05:00.000Z');

  it('acepta la hora del mensaje de Chatwoot y la normaliza a ISO', () => {
    assert.equal(validarPrimeraRespuesta({ ...base, respondidoEn: '2026-10-09T10:00:00-05:00' }, ahora).respondidoEn, '2026-10-09T15:00:00.000Z');
  });

  it('una hora futura no puede adelantar el SLA', () => {
    assert.throws(() => validarPrimeraRespuesta({ ...base, respondidoEn: '2026-10-09T15:30:00.000Z' }, ahora), /futuro/);
  });

  it('exige fecha válida y los ids de Chatwoot', () => {
    assert.throws(() => validarPrimeraRespuesta({ ...base, respondidoEn: 'ayer' }, ahora), /ISO/);
    assert.throws(() => validarPrimeraRespuesta({ ...base, chatwootMensajeId: '' }, ahora), /Faltan los datos de la conversación de Chatwoot/);
    assert.throws(() => validarPrimeraRespuesta({ ...base, chatwootConversacionId: '' }, ahora), /Faltan los datos de la conversación de Chatwoot/);
  });
});
