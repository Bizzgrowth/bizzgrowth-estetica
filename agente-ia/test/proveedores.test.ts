import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { PLAZO_MODELO_MS } from '../src/llm/agente-llm';
import { ModeloLiteLlm, parametrosDelProveedor, SIN_PENSAMIENTO, type Herramienta, type MensajeModelo } from '../src/llm/cliente';
import { aliasDelProveedor, configuracionProveedores, PROVEEDORES, type Proveedor } from '../src/llm/proveedores';
import { Configuracion } from '../src/nucleo/configuracion';

/**
 * T3: proveedores del modelo intercambiables por configuración. DeepSeek es el principal y, sin
 * variables nuevas, todo es exactamente como antes; Anthropic, OpenAI y Gemini se eligen con `LLM_PROVEEDOR`, y el
 * respaldo automático (`LLM_RESPALDO`) está apagado por defecto.
 */

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

const MENSAJES: MensajeModelo[] = [
  { role: 'system', content: 'Reglas.' },
  { role: 'user', content: '¿Qué es el plan premium?' },
];
const HERRAMIENTAS: Herramienta[] = [{ type: 'function', function: { name: 'buscar_conocimiento', description: 'x', parameters: { type: 'object' } } }];

type Cuerpo = Record<string, unknown>;

/** `fetch` falso: cada llamada recibe el cuerpo y devuelve lo que diga `responder` (o lanza). */
function fetchFalso(responder: (cuerpo: Cuerpo, n: number) => Response | Error): { cuerpos: Cuerpo[]; senales: (AbortSignal | null | undefined)[] } {
  const cuerpos: Cuerpo[] = [];
  const senales: (AbortSignal | null | undefined)[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const cuerpo = JSON.parse(String(init?.body)) as Cuerpo;
    cuerpos.push(cuerpo);
    senales.push(init?.signal);
    const r = responder(cuerpo, cuerpos.length);
    if (r instanceof Error) throw r;
    return r;
  }) as typeof fetch;
  return { cuerpos, senales };
}

const ok = (texto = 'Hola.') =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: texto }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
const falla = (estado: number) => new Response('{"error":{"message":"falló el proveedor"}}', { status: estado });

function configuracion(entorno: Record<string, string> = {}, extra: Record<string, unknown> = {}): Configuracion {
  const p = configuracionProveedores(entorno);
  return { llm: { url: 'http://llm-gateway:4000', clave: 'sk-maestra', temperatura: 0.3, ...p, ...extra } } as unknown as Configuracion;
}

/** Calla el Logger de Nest durante `fn` y devuelve lo que se habría registrado. */
async function conRegistro<T>(fn: () => Promise<T>): Promise<{ valor: T | Error; lineas: string[] }> {
  const lineas: string[] = [];
  const guardar = (m: unknown) => void lineas.push(String(m));
  Logger.overrideLogger({ log: guardar, warn: guardar, error: guardar, debug: guardar, verbose: guardar });
  try {
    return { valor: await fn().catch((e: Error) => e), lineas };
  } finally {
    Logger.overrideLogger(false);
  }
}

describe('T3 · selección del proveedor (LLM_PROVEEDOR, LLM_RESPALDO, LLM_MODELO)', () => {
  it('sin variables: DeepSeek, alias «agente» y sin respaldo (como antes)', () => {
    assert.deepEqual(configuracionProveedores({}), { proveedor: 'deepseek', respaldo: [], aliasDeepseek: 'agente', modelo: 'agente' });
    assert.deepEqual(configuracionProveedores({ LLM_PROVEEDOR: '  ', LLM_RESPALDO: '' }), { proveedor: 'deepseek', respaldo: [], aliasDeepseek: 'agente', modelo: 'agente' });
  });

  it('LLM_MODELO sigue siendo el alias de DeepSeek', () => {
    assert.equal(configuracionProveedores({ LLM_MODELO: 'otro-alias' }).modelo, 'otro-alias');
    const c = configuracionProveedores({ LLM_MODELO: 'otro-alias', LLM_PROVEEDOR: 'gemini' });
    assert.equal(c.modelo, 'agente-gemini');
    assert.equal(c.aliasDeepseek, 'otro-alias');
  });

  it('cada proveedor tiene su alias en el gateway; mayúsculas y espacios no importan', () => {
    for (const p of PROVEEDORES) assert.equal(configuracionProveedores({ LLM_PROVEEDOR: ` ${p.toUpperCase()} ` }).proveedor, p);
    assert.deepEqual(
      PROVEEDORES.map((p) => aliasDelProveedor(p)),
      ['agente', 'agente-anthropic', 'agente-openai', 'agente-gemini'],
    );
  });

  it('el respaldo es una lista ordenada; vacíos entre comas se ignoran', () => {
    assert.deepEqual(configuracionProveedores({ LLM_RESPALDO: ' anthropic , ,OpenAI,gemini ' }).respaldo, ['anthropic', 'openai', 'gemini']);
    assert.deepEqual(configuracionProveedores({ LLM_PROVEEDOR: 'openai', LLM_RESPALDO: 'deepseek' }).respaldo, ['deepseek']);
  });

  it('un valor que no vale hace fallar el arranque (nunca otro proveedor en silencio)', () => {
    assert.throws(() => configuracionProveedores({ LLM_PROVEEDOR: 'claude' }), /LLM_PROVEEDOR debe ser uno de deepseek, anthropic, openai, gemini/);
    assert.throws(() => configuracionProveedores({ LLM_RESPALDO: 'anthropic,mistral' }), /LLM_RESPALDO debe ser uno de/);
    assert.throws(() => configuracionProveedores({ LLM_RESPALDO: 'deepseek' }), /no puede incluir el proveedor principal/);
    assert.throws(() => configuracionProveedores({ LLM_RESPALDO: 'openai,openai' }), /repite openai/);
  });
});

describe('T3 · la Configuracion real lee LLM_PROVEEDOR y LLM_RESPALDO', () => {
  const MINIMO: Record<string, string> = {
    DATABASE_URL: 'postgres://agente@localhost/agente',
    REDIS_URL: 'redis://localhost:6379',
    CHATWOOT_URL: 'http://chatwoot:3000',
    CHATWOOT_CUENTA_ID: '1',
    CHATWOOT_BOT_TOKEN: 'token',
    CHATWOOT_BOT_SECRETO: 'secreto',
    AGENTE_TOKEN_SERVICIO: 'x'.repeat(32),
    CRM_URL: 'http://crm-api:4000/api/interno/agente',
    LLM_URL: 'http://llm-gateway:4000',
    LLM_CLAVE: 'sk-prueba',
  };
  const PROPIAS = ['LLM_PROVEEDOR', 'LLM_RESPALDO', 'LLM_MODELO'];
  const antes = { ...process.env };
  function entorno(extra: Record<string, string> = {}): void {
    for (const k of [...Object.keys(MINIMO), ...PROPIAS]) delete process.env[k];
    Object.assign(process.env, MINIMO, extra);
  }
  afterEach(() => {
    for (const k of [...Object.keys(MINIMO), ...PROPIAS]) delete process.env[k];
    Object.assign(process.env, antes);
  });

  it('por defecto, DeepSeek con el alias de siempre', () => {
    entorno();
    const { llm } = new Configuracion();
    assert.equal(llm.proveedor, 'deepseek');
    assert.deepEqual(llm.respaldo, []);
    assert.equal(llm.modelo, 'agente');
  });

  it('con LLM_PROVEEDOR y LLM_RESPALDO', () => {
    entorno({ LLM_PROVEEDOR: 'anthropic', LLM_RESPALDO: 'deepseek,gemini' });
    const { llm } = new Configuracion();
    assert.equal(llm.proveedor, 'anthropic');
    assert.deepEqual(llm.respaldo, ['deepseek', 'gemini']);
    assert.equal(llm.modelo, 'agente-anthropic');
    assert.equal(llm.aliasDeepseek, 'agente');
  });

  it('un valor raro no arranca', () => {
    entorno({ LLM_PROVEEDOR: 'gpt' });
    assert.throws(() => new Configuracion(), /LLM_PROVEEDOR/);
  });
});

describe('T3 · parámetros por proveedor', () => {
  it('DeepSeek recibe los suyos de siempre: temperatura y sin pensamiento', () => {
    assert.deepEqual(parametrosDelProveedor('deepseek', 0.3), { temperature: 0.3, thinking: SIN_PENSAMIENTO });
    assert.deepEqual(SIN_PENSAMIENTO, { type: 'disabled' });
  });

  it('Anthropic, OpenAI y Gemini no reciben ninguno (lo suyo lo pone el gateway)', () => {
    for (const p of ['anthropic', 'openai', 'gemini'] as const) assert.deepEqual(parametrosDelProveedor(p, 0.3), {}, p);
  });

  it('la petición de cada proveedor: alias propio, lo neutro igual, lo de DeepSeek solo a DeepSeek', async () => {
    for (const proveedor of PROVEEDORES) {
      const { cuerpos } = fetchFalso(() => ok());
      await new ModeloLiteLlm(configuracion({ LLM_PROVEEDOR: proveedor })).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal);
      const c = cuerpos[0]!;
      assert.equal(c['model'], aliasDelProveedor(proveedor), proveedor);
      assert.deepEqual(c['messages'], MENSAJES);
      assert.deepEqual(c['tools'], HERRAMIENTAS);
      assert.equal(c['tool_choice'], 'auto');
      assert.equal(c['max_tokens'], 400);
      assert.equal('reasoning_effort' in c, false, `${proveedor}: reasoning_effort anularía el del gateway`);
      if (proveedor === 'deepseek') {
        assert.deepEqual(c['thinking'], { type: 'disabled' });
        assert.equal(c['temperature'], 0.3);
      } else {
        assert.equal('thinking' in c, false, proveedor);
        assert.equal('temperature' in c, false, proveedor);
      }
    }
  });

  it('JSON, cierre y tope de tokens van igual a todos; la temperatura 0 solo a DeepSeek', async () => {
    for (const proveedor of PROVEEDORES) {
      const { cuerpos } = fetchFalso(() => ok('{}'));
      const modelo = new ModeloLiteLlm(configuracion({ LLM_PROVEEDOR: proveedor }));
      await modelo.completar(MENSAJES, [], new AbortController().signal, { formatoJson: true, maxTokens: 120, temperatura: 0 });
      await modelo.completar(MENSAJES, HERRAMIENTAS, new AbortController().signal, { cerrar: true });
      assert.deepEqual(cuerpos[0]!['response_format'], { type: 'json_object' });
      assert.equal(cuerpos[0]!['max_tokens'], 120);
      assert.equal('tools' in cuerpos[0]!, false);
      assert.equal(cuerpos[1]!['tool_choice'], 'none');
      assert.equal(cuerpos[0]!['temperature'], proveedor === 'deepseek' ? 0 : undefined, proveedor);
    }
  });
});

describe('T3 · respaldo automático (LLM_RESPALDO)', () => {
  it('apagado por defecto: si DeepSeek falla, una sola petición y el error de siempre', async () => {
    const { cuerpos } = fetchFalso(() => falla(503));
    await assert.rejects(new ModeloLiteLlm(configuracion()).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal), /respondió 503/);
    assert.equal(cuerpos.length, 1);
  });

  it('si el principal falla, el siguiente autorizado responde con SUS parámetros; registra sin el detalle del error', async () => {
    const { cuerpos, senales } = fetchFalso((c) => (c['model'] === 'agente' ? falla(500) : ok('Desde Claude.')));
    const control = new AbortController();
    const plazo = control.signal;
    const { valor, lineas } = await conRegistro(() =>
      new ModeloLiteLlm(configuracion({ LLM_RESPALDO: 'anthropic,openai' })).completar(MENSAJES, HERRAMIENTAS, plazo),
    );
    assert.ok(!(valor instanceof Error));
    assert.equal(valor.mensaje.content, 'Desde Claude.');
    assert.deepEqual(cuerpos.map((c) => c['model']), ['agente', 'agente-anthropic']);
    assert.deepEqual(cuerpos[0]!['thinking'], { type: 'disabled' });
    assert.equal('thinking' in cuerpos[1]!, false);
    assert.equal('temperature' in cuerpos[1]!, false);
    // El mismo plazo para toda la cadena: cada petición lleva el plazo del turno (con un proveedor que tiene a quién pasar,
    // junto a su tiempo máximo de espera, `esperaSeg`); cortar el plazo corta todas.
    assert.equal(senales.length, 2);
    assert.ok(senales.every((s) => s != null && !s.aborted));
    control.abort();
    assert.ok(senales.every((s) => s!.aborted), 'el mismo plazo para toda la cadena');
    assert.deepEqual(lineas, ['El proveedor deepseek falló (HTTP 500); respaldo con anthropic.']);
    assert.ok(!lineas.join().includes('falló el proveedor'), 'el cuerpo del error no va al registro');
  });

  it('sin respuesta (error de red) o sin mensaje también pasan al siguiente; si todos fallan, el error del último', async () => {
    const { cuerpos } = fetchFalso((c) =>
      c['model'] === 'agente' ? new TypeError('fetch failed') : c['model'] === 'agente-gemini' ? new Response('{"choices":[]}', { status: 200 }) : falla(429),
    );
    const { valor, lineas } = await conRegistro(() =>
      new ModeloLiteLlm(configuracion({ LLM_RESPALDO: 'gemini,openai' })).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal),
    );
    assert.ok(valor instanceof Error);
    assert.match(valor.message, /respondió 429/);
    assert.deepEqual(cuerpos.map((c) => c['model']), ['agente', 'agente-gemini', 'agente-openai']);
    assert.deepEqual(lineas, ['El proveedor deepseek falló (sin respuesta); respaldo con gemini.', 'El proveedor gemini falló (sin mensaje); respaldo con openai.']);
  });

  it('con el plazo vencido no se intenta ningún otro (el turno sigue con el motor)', async () => {
    const control = new AbortController();
    const { cuerpos } = fetchFalso(() => {
      control.abort();
      return new DOMException('This operation was aborted', 'AbortError');
    });
    await assert.rejects(
      new ModeloLiteLlm(configuracion({ LLM_RESPALDO: 'anthropic,openai' })).completar(MENSAJES, HERRAMIENTAS, control.signal),
      /modelo sin respuesta/,
    );
    assert.equal(cuerpos.length, 1);
  });

  it('un principal distinto de DeepSeek cae a DeepSeek con su alias (LLM_MODELO) y sus parámetros', async () => {
    const { cuerpos } = fetchFalso((c) => (c['model'] === 'agente-openai' ? falla(401) : ok()));
    const { valor } = await conRegistro(() =>
      new ModeloLiteLlm(configuracion({ LLM_PROVEEDOR: 'openai', LLM_RESPALDO: 'deepseek', LLM_MODELO: 'agente-ds' })).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal),
    );
    assert.ok(!(valor instanceof Error));
    assert.deepEqual(cuerpos.map((c) => c['model']), ['agente-openai', 'agente-ds']);
    assert.equal('thinking' in cuerpos[0]!, false);
    assert.deepEqual(cuerpos[1]!['thinking'], { type: 'disabled' });
    assert.equal(cuerpos[1]!['temperature'], 0.3);
  });

  it('una configuración sin proveedor (los dobles de otras pruebas) es DeepSeek sin respaldo', async () => {
    const { cuerpos } = fetchFalso(() => falla(500));
    const vieja = { llm: { url: 'http://llm-gateway:4000', clave: 'sk', modelo: 'agente' } } as unknown as Configuracion;
    await assert.rejects(new ModeloLiteLlm(vieja).completar(MENSAJES, HERRAMIENTAS, new AbortController().signal), /respondió 500/);
    assert.equal(cuerpos.length, 1);
    assert.deepEqual(cuerpos[0]!['thinking'], { type: 'disabled' });
  });
});

describe('T3 · el gateway (ops/litellm/config.yaml y el servicio llm de docker-compose.yml)', () => {
  const raiz = join(__dirname, '..', '..');
  const yaml = readFileSync(join(raiz, 'ops', 'litellm', 'config.yaml'), 'utf8');
  const compose = readFileSync(join(raiz, 'docker-compose.yml'), 'utf8');
  /** El bloque de un alias, hasta el siguiente alias o la siguiente sección. */
  const bloque = (alias: string) => new RegExp(`- model_name: ${alias}\\n([\\s\\S]*?)(?=\\n {2}- model_name:|\\n\\S)`).exec(yaml)?.[1] ?? '';
  const CLAVES: Record<Proveedor, string> = { deepseek: 'DEEPSEEK_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };

  it('el pensamiento apagado fijo es solo de DeepSeek; los demás llevan el suyo por variable', () => {
    assert.match(bloque('agente'), /\n {6}thinking:\n {8}type: disabled\n/);
    assert.match(bloque('agente-anthropic'), /\n {6}thinking:\n {8}type: os\.environ\/LLM_PENSAMIENTO_ANTHROPIC\n/);
    assert.match(bloque('agente-openai'), /\n {6}reasoning_effort: os\.environ\/LLM_RAZONAMIENTO_OPENAI\n/);
    assert.match(bloque('agente-gemini'), /\n {6}reasoning_effort: os\.environ\/LLM_RAZONAMIENTO_GEMINI\n/);
    const sinComentarios = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    for (const a of ['agente-anthropic', 'agente-openai', 'agente-gemini']) assert.doesNotMatch(sinComentarios(bloque(a)), /type: disabled|temperature/, a);
  });

  it('se mantienen las garantías: sin registro de mensajes, sin reintentos y sin respaldo dentro del gateway', () => {
    assert.match(yaml, /\n {2}turn_off_message_logging: true\n/);
    assert.match(yaml, /\n {2}num_retries: 0\n/);
    assert.match(yaml, /\n {2}disable_spend_logs: true\n/);
    assert.match(yaml, /\n {2}store_prompts_in_spend_logs: false\n/);
    assert.doesNotMatch(yaml, /^\s*(fallbacks|context_window_fallbacks|router_settings|callbacks|success_callback):/m);
  });

  it('toda variable del config que no es una clave tiene su valor por defecto en docker-compose.yml', () => {
    const variables = [...new Set([...yaml.matchAll(/os\.environ\/([A-Z0-9_]+)/g)].map((m) => m[1]!))];
    // DEEPSEEK_AUTORIZACION («Bearer » + la clave de DeepSeek) es una clave: la ruta de paso del saldo.
    const secretas = new Set([...Object.values(CLAVES), 'LITELLM_MASTER_KEY', 'DEEPSEEK_AUTORIZACION']);
    const conDefecto = variables.filter((v) => !secretas.has(v));
    assert.equal(conDefecto.length, 7);
    for (const v of conDefecto) {
      const defecto = new RegExp(`\\n {6}${v}: \\$\\{${v}:-([^}]+)\\}\\n`).exec(compose)?.[1];
      assert.ok(defecto, `docker-compose.yml: ${v} sin valor por defecto`);
    }
    // Ninguna clave escrita en el repositorio: solo referencias por entorno.
    assert.doesNotMatch(yaml + compose, /sk-[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{20,}/);
  });

  it('DeepSeek sigue siendo el modelo de siempre por defecto', () => {
    assert.match(compose, /\n {6}LLM_MODELO_DEEPSEEK: \$\{LLM_MODELO_DEEPSEEK:-deepseek\/deepseek-flash\}\n/);
  });
});
