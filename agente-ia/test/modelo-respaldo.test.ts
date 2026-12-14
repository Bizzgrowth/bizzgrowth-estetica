/**
 * cambio de modelo en caliente desde el CRM, con respaldo automático y rotación.
 *
 * Comprueba el selector (src/llm/selector-proveedor.ts) y el cliente del modelo (src/llm/cliente.ts):
 *  · cada tipo de falla: red, tiempo, 5xx, límite (429), falta de saldo o crédito (402 y los textos de error) y clave;
 *  · «en orden» y «rotar» (por turno, no por llamada), el circuito (pausa, vuelta a probar, último recurso) y todos caídos;
 *  · que el respaldo no duplica respuestas: una sola respuesta buena por llamada y, dentro del turno, no se vuelve a
 *    llamar al que falló;
 *  · la lista del CRM: autorizados, modo, pausa y modelo de cada proveedor;
 *  · lo que ve /salud (bloque `modelo`) y los eventos guardados en la base del agente (sql/017);
 *  · de punta a punta por HTTP: una pasarela falsa delante de proveedores falsos que responden 402, 429, 500 o bien, y el
 *    paso automático de DeepSeek a otro.
 * Todo inventado: ninguna clave real ni dato de un cliente.
 */
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import { ModeloLiteLlm, type MensajeModelo } from '../src/llm/cliente';
import { configuracionProveedores, type Proveedor } from '../src/llm/proveedores';
import { AlmacenEventosModeloPg, clasificarFallo, elegirPorPeso, EstadoProveedores, ordenDeIntento, type Pausa } from '../src/llm/selector-proveedor';
import { validarPeticionProbar } from '../src/http/probar-modelo';
import type { Configuracion } from '../src/nucleo/configuracion';
import { baseOperacion, conOperacion, leerOperacionCrm, operacionEfectiva, type OperacionEfectiva } from '../src/nucleo/operacion';
import { basePGlite } from './apoyo';

Logger.overrideLogger(false);

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

const MENSAJES: MensajeModelo[] = [{ role: 'user', content: '¿Qué es el plan premium?' }];
const nuevaSenal = () => new AbortController().signal;

function configuracion(url = 'http://llm-gateway.invalid:4000', entorno: Record<string, string> = {}): Configuracion {
  return { llm: { url, clave: 'sk-INVENTADA-gateway', temperatura: 0.3, ...configuracionProveedores(entorno) } } as unknown as Configuracion;
}

/** La operación efectiva de un turno con la lista nueva del CRM (siempre trae `llmModo`). */
function turno(op: Record<string, unknown>): OperacionEfectiva {
  const crm = leerOperacionCrm({ operacion: { llmModo: 'orden', llmAutorizados: ['deepseek', 'anthropic', 'openai', 'gemini'], ...op } });
  return operacionEfectiva(crm, baseOperacion({}, { proveedor: 'deepseek', respaldo: [] }));
}

const ok = (contenido: string) =>
  new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: contenido }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }), { status: 200 });
const error = (estado: number, mensaje = 'falló') => new Response(JSON.stringify({ error: { message: mensaje } }), { status: estado });

/** El proveedor de un nombre de modelo pedido a la pasarela. */
function proveedorDe(modelo: string): Proveedor {
  if (modelo === 'agente') return 'deepseek';
  const m = /^(?:agente|modelo)-(deepseek|anthropic|openai|gemini)/.exec(modelo);
  return (m?.[1] ?? 'deepseek') as Proveedor;
}

/** `fetch` falso: responde según el proveedor del modelo pedido; guarda el orden de los pedidos. */
function pasarelaFalsa(respuestas: Partial<Record<Proveedor, () => Response | Error>>): string[] {
  const pedidos: string[] = [];
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const modelo = String((JSON.parse(String(init?.body)) as { model: string }).model);
    pedidos.push(modelo);
    const r = (respuestas[proveedorDe(modelo)] ?? (() => ok(`desde ${proveedorDe(modelo)}`)))();
    if (r instanceof Error) throw r;
    return r;
  }) as typeof fetch;
  return pedidos;
}

/** Un reloj manual para el circuito. */
function reloj(estado: EstadoProveedores, inicio = Date.parse('2026-11-21T10:00:00Z')): { avanzar(min: number): void } {
  let ahora = inicio;
  estado.ahora = () => ahora;
  return { avanzar: (min) => void (ahora += min * 60_000) };
}

//*****************************************************************//
//****  Qué cuenta como falla                                    ****//
//*****************************************************************//

describe('cada tipo de falla', () => {
  it('saldo: 402, o el texto del proveedor aunque el código sea otro (DeepSeek, OpenAI, Anthropic)', () => {
    assert.equal(clasificarFallo({ estado: 402, texto: 'Insufficient Balance' }), 'saldo');
    assert.equal(clasificarFallo({ estado: 400, texto: '{"error":{"type":"insufficient_balance"}}' }), 'saldo');
    assert.equal(clasificarFallo({ estado: 429, texto: '{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}' }), 'saldo', 'OpenAI sin crédito responde 429: es saldo, no límite');
    assert.equal(clasificarFallo({ estado: 400, texto: 'Your credit balance is too low to access the Anthropic API' }), 'saldo');
    assert.equal(clasificarFallo({ estado: 500, texto: 'APIError: DeepseekException - Insufficient Balance' }), 'saldo');
  });

  it('clave (401, 403), límite (429), tiempo (408, 504, corte por tiempo), 5xx, red y lo demás', () => {
    assert.equal(clasificarFallo({ estado: 401 }), 'clave');
    assert.equal(clasificarFallo({ estado: 403 }), 'clave');
    assert.equal(clasificarFallo({ estado: 429, texto: 'rate limit reached' }), 'limite');
    assert.equal(clasificarFallo({ estado: 408 }), 'tiempo');
    assert.equal(clasificarFallo({ estado: 504 }), 'tiempo');
    assert.equal(clasificarFallo({ error: Object.assign(new Error('x'), { name: 'TimeoutError' }) }), 'tiempo');
    assert.equal(clasificarFallo({ estado: 500 }), 'servidor');
    assert.equal(clasificarFallo({ estado: 503 }), 'servidor');
    assert.equal(clasificarFallo({ error: new TypeError('fetch failed') }), 'red');
    assert.equal(clasificarFallo({ estado: 400, texto: 'bad request' }), 'otro');
    assert.equal(clasificarFallo({ estado: 404 }), 'otro');
  });

  it('lo que escribe un cliente en castellano no se toma por falta de saldo', () => {
    assert.equal(clasificarFallo({ estado: 400, texto: 'quiero pagar a credito, no tengo saldo' }), 'otro');
  });
});

//*****************************************************************//
//****  El orden: en orden, rotar, circuito                      ****//
//*****************************************************************//

describe('el orden de cada intento', () => {
  const sin = new Map<Proveedor, Pausa>();
  const ahora = 1_000_000;

  it('en orden: siempre la lista tal cual, gire lo que gire', () => {
    for (const giro of [0, 1, 2, 7]) assert.deepEqual(ordenDeIntento({ cadena: ['deepseek', 'anthropic', 'openai'], modo: 'orden', giro, pausas: sin, ahora }), ['deepseek', 'anthropic', 'openai']);
  });

  it('rotar: cada giro empieza por el siguiente y deja a los demás de respaldo, en orden circular', () => {
    const cadena: Proveedor[] = ['deepseek', 'anthropic', 'openai'];
    assert.deepEqual(ordenDeIntento({ cadena, modo: 'rotar', giro: 0, pausas: sin, ahora }), ['deepseek', 'anthropic', 'openai']);
    assert.deepEqual(ordenDeIntento({ cadena, modo: 'rotar', giro: 1, pausas: sin, ahora }), ['anthropic', 'openai', 'deepseek']);
    assert.deepEqual(ordenDeIntento({ cadena, modo: 'rotar', giro: 2, pausas: sin, ahora }), ['openai', 'deepseek', 'anthropic']);
    assert.deepEqual(ordenDeIntento({ cadena, modo: 'rotar', giro: 3, pausas: sin, ahora }), ['deepseek', 'anthropic', 'openai']);
  });

  it('circuito: el pausado se salta; si todos están pausados, solo los de una falla pasajera, del que vence antes', () => {
    const pausas = new Map<Proveedor, Pausa>([
      ['deepseek', { hasta: ahora + 60_000, motivo: 'saldo' }],
      ['anthropic', { hasta: ahora + 120_000, motivo: 'servidor' }],
      ['openai', { hasta: ahora + 30_000, motivo: 'limite' }],
    ]);
    assert.deepEqual(ordenDeIntento({ cadena: ['deepseek', 'anthropic', 'gemini'], modo: 'orden', giro: 0, pausas, ahora }), ['gemini', 'anthropic'], 'gemini libre primero; anthropic como último recurso; deepseek (saldo) no');
    assert.deepEqual(ordenDeIntento({ cadena: ['deepseek', 'anthropic', 'openai'], modo: 'orden', giro: 0, pausas, ahora }), ['openai', 'anthropic']);
    assert.deepEqual(ordenDeIntento({ cadena: ['deepseek'], modo: 'orden', giro: 0, pausas, ahora }), [], 'solo uno, sin saldo: nadie');
    assert.deepEqual(ordenDeIntento({ cadena: ['deepseek'], modo: 'orden', giro: 0, pausas, ahora: ahora + 60_001 }), ['deepseek'], 'vencida la pausa, se vuelve a probar');
  });
});

//*****************************************************************//
//****  El cliente del modelo con la lista del CRM               ****//
//*****************************************************************//

describe('respaldo dentro del turno, sin duplicar', () => {
  it('DeepSeek sin saldo (402): el mismo turno responde con el siguiente; una sola respuesta y DeepSeek queda en pausa', async () => {
    const pedidos = pasarelaFalsa({ deepseek: () => error(402, 'Insufficient Balance') });
    const modelo = new ModeloLiteLlm(configuracion());
    const t = turno({ llmProveedor: 'deepseek', llmRespaldo: ['anthropic', 'openai'] });
    const r = await conOperacion(t, () => modelo.completar(MENSAJES, [], nuevaSenal()));
    assert.equal(r.mensaje.content, 'desde anthropic');
    assert.deepEqual(pedidos, ['agente', 'agente-anthropic'], 'openai no se llama: ya respondió anthropic');
    const vista = modelo.estado.vista({ lista: t.cadena, modo: t.modo });
    assert.deepEqual(vista.ultimas24h.saldoAgotado, ['deepseek']);
    assert.equal(vista.ultimas24h.respaldos, 1);
    assert.equal(vista.enUso, 'anthropic', 'DeepSeek en pausa: el que se llamaría ahora es Anthropic');
    assert.deepEqual(vista.ultimo?.proveedor, 'anthropic');
    assert.deepEqual(vista.enPausa.map((p) => [p.proveedor, p.motivo]), [['deepseek', 'saldo']]);
  });

  it('las llamadas siguientes del MISMO turno empiezan por el que respondió y no vuelven al que falló', async () => {
    const pedidos = pasarelaFalsa({ deepseek: () => error(500) });
    const modelo = new ModeloLiteLlm(configuracion());
    const t = turno({ llmProveedor: 'deepseek', llmRespaldo: ['gemini'], llmPausaMin: 1 });
    reloj(modelo.estado);
    await conOperacion(t, async () => {
      await modelo.completar(MENSAJES, [], nuevaSenal());
      await modelo.completar(MENSAJES, [], nuevaSenal());
      await modelo.completar(MENSAJES, [], nuevaSenal());
    });
    assert.deepEqual(pedidos, ['agente', 'agente-gemini', 'agente-gemini', 'agente-gemini']);
  });

  it('cada motivo pasa al siguiente: 429, 401, 403, 500, sin respuesta y tiempo agotado', async () => {
    for (const [nombre, respuesta] of [
      ['429', () => error(429, 'rate limit')],
      ['401', () => error(401)],
      ['403', () => error(403)],
      ['500', () => error(500)],
      ['red', () => new TypeError('fetch failed')],
      ['504', () => error(504)],
    ] as const) {
      const pedidos = pasarelaFalsa({ deepseek: respuesta });
      const modelo = new ModeloLiteLlm(configuracion());
      const r = await conOperacion(turno({ llmProveedor: 'deepseek', llmRespaldo: ['openai'] }), () => modelo.completar(MENSAJES, [], nuevaSenal()));
      assert.equal(r.mensaje.content, 'desde openai', nombre);
      assert.deepEqual(pedidos, ['agente', 'agente-openai'], nombre);
      assert.equal(modelo.estado.vista().enPausa[0]?.proveedor, 'deepseek', `${nombre}: DeepSeek queda en pausa`);
    }
  });

  it('todos caídos: el error del último (el turno sigue el camino de siempre: mensaje seguro y una persona)', async () => {
    const pedidos = pasarelaFalsa({ deepseek: () => error(402), anthropic: () => error(429), openai: () => error(500) });
    const modelo = new ModeloLiteLlm(configuracion());
    const t = turno({ llmProveedor: 'deepseek', llmRespaldo: ['anthropic', 'openai'] });
    await assert.rejects(conOperacion(t, () => modelo.completar(MENSAJES, [], nuevaSenal())), /respondió 500/);
    assert.deepEqual(pedidos, ['agente', 'agente-anthropic', 'agente-openai'], 'cada uno una sola vez');
    const v = modelo.estado.vista({ lista: t.cadena, modo: t.modo });
    assert.deepEqual(v.ultimas24h.fallos.saldo, 1);
    assert.deepEqual(v.ultimas24h.fallos.limite, 1);
    assert.deepEqual(v.ultimas24h.fallos.servidor, 1);
  });

  it('circuito: en pausa no se llama; al vencer se vuelve a probar; si responde, sale de la pausa', async () => {
    let deepseekSinSaldo = true;
    const pedidos = pasarelaFalsa({ deepseek: () => (deepseekSinSaldo ? error(402) : ok('desde deepseek')) });
    const modelo = new ModeloLiteLlm(configuracion());
    const r = reloj(modelo.estado);
    const lista = { llmProveedor: 'deepseek', llmRespaldo: ['anthropic'], llmPausaMin: 10 };
    await conOperacion(turno(lista), () => modelo.completar(MENSAJES, [], nuevaSenal()));
    r.avanzar(5);
    await conOperacion(turno(lista), () => modelo.completar(MENSAJES, [], nuevaSenal()));
    assert.deepEqual(pedidos, ['agente', 'agente-anthropic', 'agente-anthropic'], 'a los 5 min DeepSeek sigue en pausa (10 min del CRM)');
    deepseekSinSaldo = false;
    r.avanzar(6);
    const tercero = await conOperacion(turno(lista), () => modelo.completar(MENSAJES, [], nuevaSenal()));
    assert.equal(tercero.mensaje.content, 'desde deepseek', 'vencida la pausa, vuelve el primero de la lista');
    assert.deepEqual(modelo.estado.vista().enPausa, []);
  });

  it('un único proveedor con una falla pasajera no deja sin asistente: se vuelve a probar como último recurso', async () => {
    let falla = true;
    const pedidos = pasarelaFalsa({ deepseek: () => (falla ? new TypeError('fetch failed') : ok('desde deepseek')) });
    const modelo = new ModeloLiteLlm(configuracion());
    await assert.rejects(conOperacion(turno({ llmProveedor: 'deepseek' }), () => modelo.completar(MENSAJES, [], nuevaSenal())));
    falla = false;
    const r = await conOperacion(turno({ llmProveedor: 'deepseek' }), () => modelo.completar(MENSAJES, [], nuevaSenal()));
    assert.equal(r.mensaje.content, 'desde deepseek');
    assert.deepEqual(pedidos, ['agente', 'agente']);
  });

  it('un único proveedor sin saldo: mientras dure la pausa no se le llama (el turno pasa a una persona)', async () => {
    const pedidos = pasarelaFalsa({ deepseek: () => error(402) });
    const modelo = new ModeloLiteLlm(configuracion());
    await assert.rejects(conOperacion(turno({ llmProveedor: 'deepseek' }), () => modelo.completar(MENSAJES, [], nuevaSenal())));
    await assert.rejects(conOperacion(turno({ llmProveedor: 'deepseek' }), () => modelo.completar(MENSAJES, [], nuevaSenal())), /en pausa por saldo o clave/);
    assert.deepEqual(pedidos, ['agente']);
  });

  it('con el plazo del turno vencido no se pausa a nadie ni se prueba otro', async () => {
    const control = new AbortController();
    const pedidos = pasarelaFalsa({
      deepseek: () => {
        control.abort();
        return new DOMException('aborted', 'AbortError');
      },
    });
    const modelo = new ModeloLiteLlm(configuracion());
    await assert.rejects(conOperacion(turno({ llmProveedor: 'deepseek', llmRespaldo: ['openai'] }), () => modelo.completar(MENSAJES, [], control.signal)));
    assert.deepEqual(pedidos, ['agente']);
    assert.deepEqual(modelo.estado.vista().enPausa, []);
  });
});

describe('rotar entre los proveedores de la lista', () => {
  it('reparte los turnos (no las llamadas) y, si al de turno le falla, responde el siguiente', async () => {
    const pedidos = pasarelaFalsa({ openai: () => error(503) });
    const modelo = new ModeloLiteLlm(configuracion());
    const lista = { llmProveedor: 'deepseek', llmRespaldo: ['anthropic', 'openai'], llmModo: 'rotar' };
    const quien: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      await conOperacion(turno(lista), async () => {
        quien.push(String((await modelo.completar(MENSAJES, [], nuevaSenal())).mensaje.content));
        // Una segunda llamada del mismo turno va al mismo proveedor.
        quien.push(String((await modelo.completar(MENSAJES, [], nuevaSenal())).mensaje.content));
      });
    }
    assert.deepEqual(quien, ['desde deepseek', 'desde deepseek', 'desde anthropic', 'desde anthropic', 'desde deepseek', 'desde deepseek']);
    assert.deepEqual(pedidos, ['agente', 'agente', 'agente-anthropic', 'agente-anthropic', 'agente-openai', 'agente', 'agente']);
  });
});

describe('la lista del CRM: autorizados, sin DeepSeek añadido y modelo de cada proveedor', () => {
  it('un proveedor no autorizado nunca recibe la petición, venga del CRM o del entorno', async () => {
    const pedidos = pasarelaFalsa({});
    const modelo = new ModeloLiteLlm(configuracion());
    const t = turno({ llmProveedor: 'anthropic', llmRespaldo: ['openai'], llmAutorizados: ['openai'] });
    assert.deepEqual(t.cadena, ['openai']);
    await conOperacion(t, () => modelo.completar(MENSAJES, [], nuevaSenal()));
    assert.deepEqual(pedidos, ['agente-openai']);
    const nadie = turno({ llmProveedor: null, llmRespaldo: null, llmAutorizados: [] });
    await assert.rejects(conOperacion(nadie, () => modelo.completar(MENSAJES, [], nuevaSenal())), /ningún proveedor del modelo autorizado/);
    assert.deepEqual(pedidos, ['agente-openai'], 'sin autorizados no sale nada hacia ningún proveedor');
  });

  it('con la lista nueva no se añade DeepSeek al final: el orden es solo el del CRM', async () => {
    const pedidos = pasarelaFalsa({ gemini: () => error(401) });
    const modelo = new ModeloLiteLlm(configuracion());
    await assert.rejects(conOperacion(turno({ llmProveedor: 'gemini' }), () => modelo.completar(MENSAJES, [], nuevaSenal())), /respondió 401/);
    assert.deepEqual(pedidos, ['agente-gemini']);
  });

  it('el modelo elegido en el CRM va por la ruta comodín de la pasarela; sin él, el alias de siempre', async () => {
    const pedidos = pasarelaFalsa({});
    const modelo = new ModeloLiteLlm(configuracion());
    await conOperacion(turno({ llmProveedor: 'anthropic', llmModelos: { anthropic: 'claude-haiku-5-5' } }), () => modelo.completar(MENSAJES, [], nuevaSenal()));
    await conOperacion(turno({ llmProveedor: 'openai' }), () => modelo.completar(MENSAJES, [], nuevaSenal()));
    assert.deepEqual(pedidos, ['modelo-anthropic/claude-haiku-5-5', 'agente-openai']);
  });

  it('el bloque del CRM se valida: modo, pausa, modelos y autorizados raros se ignoran con aviso y sin el valor', () => {
    const avisos: string[] = [];
    const raro = 'sk-INVENTADA-no-es-clave';
    const op = leerOperacionCrm({ operacion: { llmModo: raro, llmPausaMin: 500, llmModelos: { anthropic: '../x', nadie: 'y', openai: 'gpt-6-luna' }, llmAutorizados: ['openai', raro] } }, (a) => avisos.push(a));
    assert.equal(op?.llmModo, null);
    assert.equal(op?.llmPausaMin, null);
    assert.deepEqual(op?.llmModelos, { openai: 'gpt-6-luna' });
    assert.deepEqual(op?.llmAutorizados, ['openai']);
    assert.equal(avisos.length, 4, avisos.join('\n'));
    assert.ok(!avisos.join().includes('INVENTADA'));
    const efectiva = operacionEfectiva(op, baseOperacion({}, {}));
    assert.equal(efectiva.modo, 'orden');
    assert.equal(efectiva.pausaMin, 5);
  });
});

//*****************************************************************//
//****  Lo que se guarda y se ve                                 ****//
//*****************************************************************//

describe('eventos de las últimas 24 h en la base del agente (sql/017)', () => {
  it('se guardan, sobreviven a un reinicio y lo de más de 24 h no cuenta', async () => {
    const { db } = await basePGlite();
    const almacen = new AlmacenEventosModeloPg(db as unknown as ConstructorParameters<typeof AlmacenEventosModeloPg>[0]);
    const antes = new EstadoProveedores(almacen);
    antes.fallo(null, 'deepseek', 'saldo', 5);
    antes.respondio(null, 'anthropic', true);
    await new Promise((r) => setTimeout(r, 50));
    const despues = new EstadoProveedores(almacen);
    await despues.cargar();
    const v = despues.vista({ lista: ['deepseek', 'anthropic'], modo: 'orden' });
    assert.deepEqual(v.ultimas24h.saldoAgotado, ['deepseek']);
    assert.equal(v.ultimas24h.respaldos, 1);
    assert.equal(v.ultimo?.proveedor, 'anthropic');
    const r = reloj(despues, Date.now());
    r.avanzar(25 * 60);
    const tarde = despues.vista({ lista: ['deepseek'], modo: 'orden' });
    assert.deepEqual(tarde.ultimas24h.saldoAgotado, []);
    assert.equal(tarde.ultimas24h.respaldos, 0);
    const columnas = await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'eventos_modelo' ORDER BY ordinal_position`, []);
    assert.deepEqual(columnas.rows.map((f) => (f as { column_name: string }).column_name), ['id', 'en', 'proveedor', 'tipo', 'motivo'], 'nada de la petición ni del cliente');
  });
});

//*****************************************************************//
//****  De punta a punta por HTTP                                ****//
//*****************************************************************//

/** Un servidor HTTP de verdad en un puerto libre de 127.0.0.1. */
async function servidor(manejar: (req: IncomingMessage, cuerpo: string, res: ServerResponse) => void | Promise<void>): Promise<{ url: string; cerrar(): Promise<void> }> {
  const s: Server = createServer((req, res) => {
    let cuerpo = '';
    req.on('data', (c) => (cuerpo += String(c)));
    req.on('end', () => void manejar(req, cuerpo, res));
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, cerrar: () => new Promise((r) => s.close(() => r())) };
}

describe('integración: pasarela falsa y proveedores falsos (402, 429, 500 o bien)', () => {
  it('DeepSeek sin saldo → OpenAI con límite → Anthropic responde; el siguiente turno va directo a Anthropic', async () => {
    const llamados: string[] = [];
    const proveedor = (estado: number, texto: string) =>
      servidor((_req, _c, res) => {
        res.writeHead(estado, { 'Content-Type': 'application/json' });
        res.end(estado === 200 ? JSON.stringify({ model: texto, choices: [{ message: { role: 'assistant', content: `respuesta de ${texto}` }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } }) : JSON.stringify({ error: { message: texto } }));
      });
    const deepseek = await proveedor(402, 'Insufficient Balance');
    const openai = await proveedor(429, 'Rate limit reached for requests');
    const anthropic = await proveedor(200, 'anthropic/claude-haiku-5-5');
    const gemini = await proveedor(500, 'Internal error');
    const destinos: Record<Proveedor, string> = { deepseek: deepseek.url, openai: openai.url, anthropic: anthropic.url, gemini: gemini.url };
    // La pasarela falsa: exige la clave maestra y reenvía según el alias, como LiteLLM con su `model_list`.
    const pasarela = await servidor(async (req, cuerpo, res) => {
      if (req.headers.authorization !== 'Bearer sk-INVENTADA-gateway') {
        res.writeHead(401).end();
        return;
      }
      const p = proveedorDe((JSON.parse(cuerpo) as { model: string }).model);
      llamados.push(p);
      const r = await fetchOriginal(`${destinos[p]}/v1/chat/completions`, { method: 'POST', body: cuerpo });
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(await r.text());
    });
    try {
      const modelo = new ModeloLiteLlm(configuracion(pasarela.url));
      const lista = { llmProveedor: 'deepseek', llmRespaldo: ['openai', 'anthropic', 'gemini'] };
      const r1 = await conOperacion(turno(lista), () => modelo.completar(MENSAJES, [], nuevaSenal()));
      assert.equal(r1.mensaje.content, 'respuesta de anthropic/claude-haiku-5-5');
      assert.deepEqual(llamados, ['deepseek', 'openai', 'anthropic'], 'gemini no se llama: no hace falta');
      const r2 = await conOperacion(turno(lista), () => modelo.completar(MENSAJES, [], nuevaSenal()));
      assert.equal(r2.mensaje.content, 'respuesta de anthropic/claude-haiku-5-5');
      assert.deepEqual(llamados, ['deepseek', 'openai', 'anthropic', 'anthropic'], 'DeepSeek (saldo) y OpenAI (límite) en pausa');
      const v = modelo.estado.vista({ lista: ['deepseek', 'openai', 'anthropic', 'gemini'], modo: 'orden' });
      assert.equal(v.enUso, 'anthropic');
      assert.deepEqual(v.ultimas24h.saldoAgotado, ['deepseek']);
      assert.equal(v.ultimas24h.fallos.limite, 1);
      assert.equal(v.ultimas24h.respaldos, 1);
    } finally {
      await Promise.all([pasarela, deepseek, openai, anthropic, gemini].map((s) => s.cerrar()));
    }
  });
});

describe('la pasarela tiene la ruta comodín de cada proveedor (ops/litellm/config.yaml)', () => {
  it('modelo-<proveedor>/* con la misma clave, los mismos parámetros y un tope por llamada; sin `fallbacks`', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const yaml = readFileSync(join(__dirname, '..', '..', 'ops', 'litellm', 'config.yaml'), 'utf8');
    const CLAVES: Record<Proveedor, string> = { deepseek: 'DEEPSEEK_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };
    const PROPIO: Record<Proveedor, RegExp> = {
      deepseek: /\n {6}thinking:\n {8}type: disabled\n/,
      anthropic: /\n {6}thinking:\n {8}type: os\.environ\/LLM_PENSAMIENTO_ANTHROPIC\n/,
      openai: /\n {6}reasoning_effort: os\.environ\/LLM_RAZONAMIENTO_OPENAI\n/,
      gemini: /\n {6}reasoning_effort: os\.environ\/LLM_RAZONAMIENTO_GEMINI\n/,
    };
    for (const p of Object.keys(CLAVES) as Proveedor[]) {
      const b = new RegExp(`- model_name: "modelo-${p}/\\*"\\n([\\s\\S]*?)(?=\\n {2}- model_name:|\\n\\S|\\n\\n)`).exec(yaml)?.[1] ?? '';
      assert.ok(b, `falta la ruta de ${p}`);
      assert.ok(b.includes(`\n      model: "${p}/*"`), p);
      assert.ok(b.includes(`\n      api_key: os.environ/${CLAVES[p]}`), p);
      assert.match(`${b}\n`, PROPIO[p], p);
      assert.match(b, /\n {6}timeout: 15/, p);
    }
    assert.doesNotMatch(yaml, /^\s*(fallbacks|router_settings):/m);
  });
});

//*****************************************************************//
//****  Desde el CRM: saldo agotado, vuelta, porcentaje, espera ****//
//*****************************************************************//

describe('Proveedores desde el CRM · respaldo automático por saldo agotado y vuelta al principal', () => {
  it('DeepSeek se queda sin saldo (402): la IA sigue con OpenAI, /salud dice «respaldo activo»; al recargar, vuelve sola a DeepSeek', async () => {
    let sinSaldo = true;
    const pedidos = pasarelaFalsa({ deepseek: () => (sinSaldo ? error(402, 'Insufficient Balance') : ok('desde deepseek')) });
    const modelo = new ModeloLiteLlm(configuracion());
    const r = reloj(modelo.estado);
    const lista = { llmProveedor: 'deepseek', llmRespaldo: ['openai'], llmPausaMin: 5 };
    const responde = async () => {
      const t = turno(lista);
      return String((await conOperacion(t, () => modelo.completar(MENSAJES, [], nuevaSenal()))).mensaje.content);
    };
    assert.equal(await responde(), 'desde openai', 'el turno no se pierde: responde el siguiente');
    const vigente = { lista: turno(lista).cadena, modo: 'orden' as const };
    assert.equal(modelo.estado.vista(vigente).respaldoActivo, true, 'el monitoreo avisa a «Avisos de la plataforma»');
    assert.equal(await responde(), 'desde openai', 'mientras dura la pausa, DeepSeek ni se llama');
    // El negocio recarga; pasada la pausa, DeepSeek vuelve a probarse y, como responde, la IA regresa a él.
    sinSaldo = false;
    r.avanzar(5);
    assert.equal(modelo.estado.vista(vigente).respaldoActivo, true, 'que venza la pausa no es «se recuperó»: falta que responda');
    assert.equal(await responde(), 'desde deepseek');
    assert.equal(modelo.estado.vista(vigente).respaldoActivo, false, 'el monitoreo manda «Se recuperó»');
    assert.deepEqual(pedidos, ['agente', 'agente-openai', 'agente-openai', 'agente']);
  });

  it('OpenAI sin crédito responde 429 «insufficient_quota»: cuenta como saldo, no como límite, y pasa al siguiente', async () => {
    pasarelaFalsa({ openai: () => error(429, 'You exceeded your current quota (insufficient_quota)') });
    const modelo = new ModeloLiteLlm(configuracion());
    const t = turno({ llmProveedor: 'openai', llmRespaldo: ['gemini'] });
    const r = await conOperacion(t, () => modelo.completar(MENSAJES, [], nuevaSenal()));
    assert.equal(r.mensaje.content, 'desde gemini');
    assert.deepEqual(modelo.estado.vista({ lista: t.cadena, modo: t.modo }).enPausa.map((p) => [p.proveedor, p.motivo]), [['openai', 'saldo']]);
  });
});

describe('Proveedores desde el CRM · balanceo por porcentaje', () => {
  it('elegirPorPeso: con 70/30, de cada 10 turnos 7 y 3, repartidos sin rachas; sin pesos, partes iguales; un 0 nunca empieza', () => {
    const acumulado = new Map<Proveedor, number>();
    const lista: Proveedor[] = ['deepseek', 'anthropic'];
    const elegidos = Array.from({ length: 10 }, () => lista[elegirPorPeso(lista, { deepseek: 70, anthropic: 30 }, acumulado)]);
    assert.equal(elegidos.filter((p) => p === 'deepseek').length, 7);
    assert.equal(elegidos.filter((p) => p === 'anthropic').length, 3);
    assert.ok(!elegidos.join(',').includes('anthropic,anthropic'), 'sin dos seguidos del de 30 %');
    const iguales = new Map<Proveedor, number>();
    const tres: Proveedor[] = ['deepseek', 'openai', 'gemini'];
    assert.deepEqual(Array.from({ length: 6 }, () => tres[elegirPorPeso(tres, null, iguales)]), ['deepseek', 'openai', 'gemini', 'deepseek', 'openai', 'gemini']);
    const cero = new Map<Proveedor, number>();
    assert.ok(Array.from({ length: 5 }, () => elegirPorPeso(tres, { deepseek: 100, openai: 0 }, cero)).every((i) => i === 0));
  });

  it('el CRM manda «porcentaje» con 75/25: de 8 turnos, 6 y 2; si al elegido le falla, responde el otro en el mismo turno', async () => {
    let fallaAnthropic = false;
    pasarelaFalsa({ anthropic: () => (fallaAnthropic ? error(503) : ok('desde anthropic')) });
    const modelo = new ModeloLiteLlm(configuracion());
    reloj(modelo.estado);
    const lista = { llmProveedor: 'deepseek', llmRespaldo: ['anthropic'], llmModo: 'porcentaje', llmPesos: { deepseek: 75, anthropic: 25 } };
    assert.deepEqual(turno(lista).pesos, { deepseek: 75, anthropic: 25 });
    const quien: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      await conOperacion(turno(lista), async () => void quien.push(String((await modelo.completar(MENSAJES, [], nuevaSenal())).mensaje.content)));
    }
    assert.equal(quien.filter((q) => q === 'desde deepseek').length, 6);
    assert.equal(quien.filter((q) => q === 'desde anthropic').length, 2);
    fallaAnthropic = true;
    const otra: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      await conOperacion(turno(lista), async () => void otra.push(String((await modelo.completar(MENSAJES, [], nuevaSenal())).mensaje.content)));
    }
    assert.deepEqual(otra, ['desde deepseek', 'desde deepseek', 'desde deepseek', 'desde deepseek'], 'el turno de Anthropic lo responde DeepSeek');
  });

  it('con «porcentaje», el principal para el aviso es el de mayor porcentaje, no el primero de la lista', async () => {
    pasarelaFalsa({ anthropic: () => error(402, 'credit balance is too low') });
    const modelo = new ModeloLiteLlm(configuracion());
    const lista = { llmProveedor: 'deepseek', llmRespaldo: ['anthropic'], llmModo: 'porcentaje', llmPesos: { deepseek: 0, anthropic: 100 } };
    const t = turno(lista);
    assert.equal((await conOperacion(t, () => modelo.completar(MENSAJES, [], nuevaSenal()))).mensaje.content, 'desde deepseek');
    assert.equal(modelo.estado.vista({ lista: t.cadena, modo: 'porcentaje', pesos: t.pesos }).respaldoActivo, true);
    assert.equal(modelo.estado.vista({ lista: t.cadena, modo: 'orden' }).respaldoActivo, false, 'en orden, el principal es DeepSeek, que está bien');
  });

  it('el bloque del CRM: porcentajes y espera fuera de rango se ignoran con aviso; sin ellos, 12 s y partes iguales', () => {
    const avisos: string[] = [];
    const op = leerOperacionCrm({ operacion: { llmModo: 'porcentaje', llmPesos: { deepseek: 150, openai: 40 }, llmEsperaSeg: 60 } }, (a) => avisos.push(a));
    assert.deepEqual(op?.llmPesos, { openai: 40 });
    assert.equal(op?.llmEsperaSeg, null);
    assert.equal(avisos.length, 2);
    const e = turno({ llmProveedor: 'deepseek' });
    assert.equal(e.esperaSeg, 12);
    assert.equal(e.pesos, null);
  });
});

describe('Proveedores desde el CRM · si el principal tarda, pasa al siguiente', () => {
  it('con espera de 5 s, un DeepSeek que no contesta deja paso a OpenAI en el mismo turno; a la segunda seguida queda en pausa', async () => {
    const pedidos: string[] = [];
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const nombre = String((JSON.parse(String(init?.body)) as { model: string }).model);
      pedidos.push(nombre);
      if (proveedorDe(nombre) !== 'deepseek') return ok(`desde ${proveedorDe(nombre)}`);
      // DeepSeek no responde nunca: solo termina cuando le cortan la espera.
      return new Promise<Response>((_, rechazar) => init?.signal?.addEventListener('abort', () => rechazar(init.signal!.reason)));
    }) as typeof fetch;
    const modelo = new ModeloLiteLlm(configuracion());
    const t = turno({ llmProveedor: 'deepseek', llmRespaldo: ['openai'], llmEsperaSeg: 5 });
    const inicio = Date.now();
    const r = await conOperacion(t, () => modelo.completar(MENSAJES, [], AbortSignal.timeout(20_000)));
    const ms = Date.now() - inicio;
    assert.equal(r.mensaje.content, 'desde openai');
    assert.ok(ms >= 4_900 && ms < 9_000, `esperó ${ms} ms`);
    assert.deepEqual(pedidos, ['agente', 'agente-openai']);
    assert.deepEqual(modelo.estado.vista({ lista: t.cadena, modo: t.modo }).enPausa, [], 'una respuesta lenta sola no lo pausa');
    const t2 = turno({ llmProveedor: 'deepseek', llmRespaldo: ['openai'], llmEsperaSeg: 5 });
    await conOperacion(t2, () => modelo.completar(MENSAJES, [], AbortSignal.timeout(20_000)));
    assert.deepEqual(modelo.estado.vista({ lista: t.cadena, modo: t.modo }).enPausa.map((p) => [p.proveedor, p.motivo]), [['deepseek', 'tiempo']]);
  });

  it('si el siguiente no puede relevar (en pausa), al lento no se le corta: tiene todo el plazo del turno', async () => {
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      const nombre = String((JSON.parse(String(init?.body)) as { model: string }).model);
      if (proveedorDe(nombre) === 'openai') return error(402, 'Insufficient Balance');
      // DeepSeek tarda 6 s y responde bien.
      return new Promise<Response>((resolver, rechazar) => {
        const reloj = setTimeout(() => resolver(ok('desde deepseek')), 6_000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(reloj);
          rechazar(init.signal!.reason);
        });
      });
    }) as typeof fetch;
    const modelo = new ModeloLiteLlm(configuracion());
    // OpenAI se queda sin saldo antes: queda en pausa.
    await conOperacion(turno({ llmProveedor: 'openai', llmRespaldo: ['deepseek'], llmEsperaSeg: 5 }), () => modelo.completar(MENSAJES, [], AbortSignal.timeout(20_000)));
    const t = turno({ llmProveedor: 'deepseek', llmRespaldo: ['openai'], llmEsperaSeg: 5 });
    const r = await conOperacion(t, () => modelo.completar(MENSAJES, [], AbortSignal.timeout(20_000)));
    assert.equal(r.mensaje.content, 'desde deepseek');
  });
});

describe('Proveedores desde el CRM · «Probar» la clave puesta', () => {
  it('responde ok o el motivo (saldo, clave) sin pausar al proveedor ni contar en el reparto', async () => {
    pasarelaFalsa({ deepseek: () => error(402, 'Insufficient Balance'), anthropic: () => error(401, 'invalid x-api-key') });
    const modelo = new ModeloLiteLlm(configuracion());
    assert.deepEqual({ ...(await modelo.probar('deepseek', null)), ms: 0 }, { ok: false, motivo: 'saldo', ms: 0 });
    assert.deepEqual({ ...(await modelo.probar('anthropic', null)), ms: 0 }, { ok: false, motivo: 'clave', ms: 0 });
    assert.equal((await modelo.probar('openai', 'gpt-6-luna')).ok, true);
    assert.deepEqual(modelo.estado.vista({ lista: ['deepseek'], modo: 'orden' }).enPausa, [], 'probar no pausa a nadie');
  });

  it('la ruta valida el cuerpo: proveedor conocido y un modelo con forma de modelo', () => {
    assert.deepEqual(validarPeticionProbar({ proveedor: 'gemini' }), { proveedor: 'gemini', modelo: null });
    assert.deepEqual(validarPeticionProbar({ proveedor: 'openai', modelo: 'gpt-6-luna' }), { proveedor: 'openai', modelo: 'gpt-6-luna' });
    assert.throws(() => validarPeticionProbar({ proveedor: 'mistral' }));
    assert.throws(() => validarPeticionProbar({ proveedor: 'openai', modelo: '../otro' }));
  });
});
