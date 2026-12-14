import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { PLAZO_MODELO_MS } from '../src/llm/agente-llm';
import { ModeloLiteLlm, type Herramienta, type MensajeModelo } from '../src/llm/cliente';
import type { Configuracion } from '../src/nucleo/configuracion';

/**
 * El cliente del gateway (ModeloLiteLlm) contra un `fetch` falso: qué se
 * envía de verdad. Y la configuración del gateway que lo acompaña.
 */

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

const configuracion = { llm: { url: 'http://llm-gateway:4000', clave: 'sk-maestra', modelo: 'agente' } } as unknown as Configuracion;
const MENSAJES: MensajeModelo[] = [
  { role: 'system', content: 'Reglas.' },
  { role: 'user', content: '¿Qué es el plan premium?' },
];
const HERRAMIENTAS: Herramienta[] = [{ type: 'function', function: { name: 'buscar_conocimiento', description: 'x', parameters: { type: 'object' } } }];

interface Pedido {
  url: string;
  init: RequestInit;
}

function fetchFalso(respuesta: Response): Pedido[] {
  const pedidos: Pedido[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    pedidos.push({ url: String(url), init: init ?? {} });
    return respuesta;
  }) as typeof fetch;
  return pedidos;
}

const ok = () =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Hola.' } }], usage: { prompt_tokens: 120, completion_tokens: 8 } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

describe('cliente del gateway LiteLLM', () => {
  it('apaga el modo pensamiento en cada petición y no envía reasoning_effort (que anularía el del gateway)', async () => {
    const pedidos = fetchFalso(ok());
    await new ModeloLiteLlm(configuracion).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal);
    const cuerpo = JSON.parse(String(pedidos[0]?.init.body)) as Record<string, unknown>;
    assert.deepEqual(cuerpo['thinking'], { type: 'disabled' });
    assert.equal('reasoning_effort' in cuerpo, false);
  });

  it('envía el modelo, los mensajes, las herramientas y los límites; con la clave del gateway', async () => {
    const pedidos = fetchFalso(ok());
    await new ModeloLiteLlm(configuracion).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal);
    assert.equal(pedidos[0]?.url, 'http://llm-gateway:4000/v1/chat/completions');
    assert.equal(pedidos[0]?.init.method, 'POST');
    assert.equal((pedidos[0]?.init.headers as Record<string, string>)['Authorization'], 'Bearer sk-maestra');
    const cuerpo = JSON.parse(String(pedidos[0]?.init.body)) as Record<string, unknown>;
    assert.equal(cuerpo['model'], 'agente');
    assert.deepEqual(cuerpo['messages'], MENSAJES);
    assert.deepEqual(cuerpo['tools'], HERRAMIENTAS);
    assert.equal(cuerpo['tool_choice'], 'auto');
    assert.equal(cuerpo['max_tokens'], 400);
    assert.equal(cuerpo['temperature'], 0.3);
  });

  it('usa la señal del plazo del ciclo, no un tope propio por llamada', async () => {
    const pedidos = fetchFalso(ok());
    const plazo = new AbortController().signal;
    await new ModeloLiteLlm(configuracion).completar(MENSAJES, HERRAMIENTAS, plazo);
    assert.equal(pedidos[0]?.init.signal, plazo);
  });

  it('devuelve el mensaje y los tokens; un error del gateway se lanza con el estado', async () => {
    fetchFalso(ok());
    const r = await new ModeloLiteLlm(configuracion).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal);
    assert.equal(r.mensaje.content, 'Hola.');
    assert.equal(r.tokensEntrada, 120);
    assert.equal(r.tokensSalida, 8);
    fetchFalso(new Response('The reasoning_content in the thinking mode must be passed back', { status: 400 }));
    await assert.rejects(new ModeloLiteLlm(configuracion).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal), /respondió 400/);
  });

  it('sin URL o clave no llama', async () => {
    const pedidos = fetchFalso(ok());
    const sin = { llm: { url: null, clave: null, modelo: 'agente' } } as unknown as Configuracion;
    await assert.rejects(new ModeloLiteLlm(sin).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal), /no está configurado/);
    assert.equal(pedidos.length, 0);
  });
});

describe('configuración del gateway (ops/litellm/config.yaml)', () => {
  const yaml = readFileSync(join(__dirname, '..', '..', 'ops', 'litellm', 'config.yaml'), 'utf8');
  // El bloque del modelo «agente», hasta la siguiente sección de primer nivel.
  const agente = /- model_name: agente\n([\s\S]*?)\n\S/.exec(yaml)?.[1] ?? '';

  it('el modelo «agente» tiene el modo pensamiento apagado para cualquier cliente', () => {
    assert.match(agente, /\n {6}thinking:\n {8}type: disabled\n/);
  });
});
