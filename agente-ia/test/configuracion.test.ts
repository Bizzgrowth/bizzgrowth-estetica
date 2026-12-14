import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { Conocimiento } from '../src/conocimiento/conocimiento';
import { AgenteLlm } from '../src/llm/agente-llm';
import type { PuertoModelo } from '../src/llm/cliente';
import type { Historial } from '../src/llm/historial';
import type { BaseDatos } from '../src/nucleo/base-datos';
import { Configuracion } from '../src/nucleo/configuracion';

/**
 * El interruptor del modelo con la `Configuracion` real (la que lee el
 * entorno), no con una falsa: lo que pasa si nadie escribe AGENTE_LLM.
 */

const MINIMO: Record<string, string> = {
  DATABASE_URL: 'postgres://agente@localhost/agente',
  REDIS_URL: 'redis://localhost:6379',
  CHATWOOT_URL: 'http://chatwoot:3000',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_BOT_TOKEN: 'token',
  CHATWOOT_BOT_SECRETO: 'secreto',
  AGENTE_TOKEN_SERVICIO: 'x'.repeat(32),
  CRM_URL: 'http://crm-api:4000/api/interno/agente',
  // IA28: un solo modo; el modelo es obligatorio.
  LLM_URL: 'http://llm-gateway:4000',
  LLM_CLAVE: 'sk-prueba',
};
const DEL_MODELO = ['AGENTE_LLM', 'LLM_URL', 'LLM_CLAVE', 'LLM_INBOXES_PRUEBA', 'LLM_MODELO', 'LLM_TOKENS_DIA', 'LLM_TURNOS_CONVERSACION', 'CHATWOOT_USUARIOS_TECNICOS', 'CHATWOOT_TOKEN_LECTURA'];
const antes = { ...process.env };

function entorno(extra: Record<string, string> = {}): void {
  for (const k of [...Object.keys(MINIMO), ...DEL_MODELO]) delete process.env[k];
  Object.assign(process.env, MINIMO, extra);
}

afterEach(() => {
  for (const k of [...Object.keys(MINIMO), ...DEL_MODELO]) delete process.env[k];
  Object.assign(process.env, antes);
});

describe('el modelo con la configuración real (IA28: un solo modo)', () => {
  it('sin LLM_URL o sin LLM_CLAVE no arranca; la URL se guarda sin la barra final', () => {
    entorno();
    delete process.env['LLM_URL'];
    assert.throws(() => new Configuracion(), /LLM_URL o LLM_CLAVE/);
    entorno();
    delete process.env['LLM_CLAVE'];
    assert.throws(() => new Configuracion(), /LLM_URL o LLM_CLAVE/);
    entorno({ LLM_URL: 'http://llm-gateway:4000/' });
    assert.equal(new Configuracion().llm.url, 'http://llm-gateway:4000');
  });

  it('las variables del modo viejo ya no cambian nada (se ignoran)', () => {
    entorno({ AGENTE_LLM: 'apagado', AGENTE_MODO: 'reglas', AGENTE_MODO_BANDEJAS: '5', LLM_INBOXES_PRUEBA: '9' });
    const c = new Configuracion();
    assert.equal(c.llm.url, 'http://llm-gateway:4000');
    assert.equal('modo' in c.llm, false);
  });
});

describe('usuarios técnicos y token de lectura de Chatwoot con la configuración real', () => {
  it('sin las variables: ningún usuario técnico y sin lectura (el agente se comporta como antes)', () => {
    entorno();
    const c = new Configuracion();
    assert.deepEqual(c.chatwoot.usuariosTecnicos, []);
    assert.equal(c.chatwoot.tokenLectura, null);
  });

  it('las lee del entorno (las escribe configurar-chatwoot.sh)', () => {
    entorno({ CHATWOOT_USUARIOS_TECNICOS: '40,41', CHATWOOT_TOKEN_LECTURA: ' tok-lectura ' });
    const c = new Configuracion();
    assert.deepEqual(c.chatwoot.usuariosTecnicos, ['40', '41']);
    assert.equal(c.chatwoot.tokenLectura, 'tok-lectura');
  });

  it('un id mal escrito no arranca', () => {
    entorno({ CHATWOOT_USUARIOS_TECNICOS: '40;41' });
    assert.throws(() => new Configuracion(), /CHATWOOT_USUARIOS_TECNICOS/);
  });
});
