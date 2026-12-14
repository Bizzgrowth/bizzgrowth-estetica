import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ChatwootBot } from '../src/integraciones/chatwoot';
import { CandadoEtiquetasRedis, SCRIPT_SOLTAR_CANDADO, claveCandadoEtiquetas, type RedisParaCandado } from '../src/comun/contratos';
import { ColaPorClave, sumarConRelectura } from '../src/integraciones/etiquetas';
import type { Configuracion } from '../src/nucleo/configuracion';

/**
 * H7: la API de etiquetas de Chatwoot REEMPLAZA el conjunto
 * (label_concern.rb:2-5 → labelable.rb:8-10). Aquí un Chatwoot falso que hace
 * exactamente eso, con respuestas que tardan (para que dos escrituras puedan
 * cruzarse) y un segundo escritor (el CRM) que puede pisar lo escrito.
 */

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('ColaPorClave', () => {
  it('los trabajos de la misma clave van de uno en uno y en orden; los de otra clave no esperan', async () => {
    const cola = new ColaPorClave();
    const traza: string[] = [];
    const trabajo = (nombre: string, ms: number) => async () => {
      traza.push(`+${nombre}`);
      await espera(ms);
      traza.push(`-${nombre}`);
      return nombre;
    };
    const r = await Promise.all([cola.en('12', trabajo('a', 15)), cola.en('12', trabajo('b', 1)), cola.en('13', trabajo('c', 1))]);
    assert.deepEqual(r, ['a', 'b', 'c']);
    assert.ok(traza.indexOf('-a') < traza.indexOf('+b'), traza.join(' '));
    assert.ok(traza.indexOf('-c') < traza.indexOf('-a'), 'la otra conversación no esperó');
    assert.equal(cola.pendientes, 0, 'sin trabajos, el mapa queda vacío');
  });

  it('un trabajo que falla no bloquea al siguiente de la misma clave', async () => {
    const cola = new ColaPorClave();
    await assert.rejects(cola.en('12', async () => Promise.reject(new Error('502'))));
    assert.equal(await cola.en('12', async () => 'sigue'), 'sigue');
  });
});

describe('sumarConRelectura', () => {
  it('si la lectura falla, no escribe', async () => {
    let escrituras = 0;
    await assert.rejects(sumarConRelectura(async () => Promise.reject(new Error('502')), async () => void escrituras++, ['riesgo-vital']), /502/);
    assert.equal(escrituras, 0);
  });

  it('no escribe si ya están todas; suma sin quitar las que hay', async () => {
    let conjunto = ['precio'];
    const escritas: string[][] = [];
    const leer = async () => [...conjunto];
    const escribir = async (l: string[]) => {
      escritas.push(l);
      conjunto = l;
    };
    await sumarConRelectura(leer, escribir, ['precio']);
    assert.deepEqual(escritas, []);
    await sumarConRelectura(leer, escribir, ['riesgo-vital', 'riesgo-vital']);
    assert.deepEqual(escritas, [['precio', 'riesgo-vital']]);
  });

  it('si otro escritor la borra justo después, la relectura lo ve y reintenta una vez', async () => {
    let conjunto: string[] = [];
    let pisar = 1;
    await sumarConRelectura(
      async () => [...conjunto],
      async (l) => {
        conjunto = l;
        // El CRM escribe con una lectura vieja: su conjunto no tiene la nuestra.
        if (pisar-- > 0) conjunto = ['recordatorio-cita'];
      },
      ['riesgo-vital'],
    );
    assert.deepEqual(conjunto, ['recordatorio-cita', 'riesgo-vital']);
  });

  it('si sigue faltando tras el reintento, lanza (con riesgo vital el turno se reintenta)', async () => {
    let escrituras = 0;
    await assert.rejects(
      sumarConRelectura(async () => [], async () => void escrituras++, ['riesgo-vital']),
      /no conservó las etiquetas pedidas \(riesgo-vital\)/,
    );
    assert.equal(escrituras, 2, 'un intento y un solo reintento');
  });
});

describe('ChatwootBot.sumarEtiquetas contra un Chatwoot que reemplaza el conjunto', () => {
  const CONFIG = { chatwoot: { url: 'http://chatwoot:3000', cuentaId: '1', tokenBot: 'token-del-bot', tokenLectura: null, usuariosTecnicos: [] } } as unknown as Configuracion;
  const original = globalThis.fetch;
  let etiquetas = new Map<string, string[]>();
  let pedidos: string[] = [];
  let leerFalla = false;

  beforeEach(() => {
    etiquetas = new Map();
    pedidos = [];
    leerFalla = false;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const ruta = String(url).replace('http://chatwoot:3000/api/v1/accounts/1', '');
      const conv = /\/conversations\/(\d+)\/labels/.exec(ruta)?.[1] ?? '?';
      const metodo = init?.method ?? 'GET';
      pedidos.push(`${metodo} ${conv}`);
      await espera(3);
      if (metodo === 'GET') {
        if (leerFalla) return new Response('{}', { status: 502 });
        return new Response(JSON.stringify({ payload: etiquetas.get(conv) ?? [] }), { status: 200 });
      }
      const lista = (JSON.parse(String(init?.body)) as { labels: string[] }).labels;
      etiquetas.set(conv, lista);
      return new Response(JSON.stringify({ payload: lista }), { status: 200 });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = original;
  });

  it('dos pasos a personas a la vez en la misma conversación: ninguna etiqueta se pierde y no se cruzan', async () => {
    const bot = new ChatwootBot(CONFIG);
    await Promise.all([bot.sumarEtiquetas('12', ['precio']), bot.sumarEtiquetas('12', ['riesgo-vital'])]);
    assert.deepEqual(etiquetas.get('12'), ['precio', 'riesgo-vital']);
    assert.deepEqual(pedidos, ['GET 12', 'POST 12', 'GET 12', 'GET 12', 'POST 12', 'GET 12'], 'leer-escribir-releer de uno en uno');
  });

  it('si la lectura falla, no escribe nada (no borra lo que puso otro)', async () => {
    const bot = new ChatwootBot(CONFIG);
    etiquetas.set('12', ['recordatorio-cita']);
    leerFalla = true;
    await assert.rejects(bot.sumarEtiquetas('12', ['riesgo-vital']));
    assert.ok(!pedidos.some((p) => p.startsWith('POST')));
    assert.deepEqual(etiquetas.get('12'), ['recordatorio-cita']);
  });

  it('dos procesos (dos instancias) con el candado del Redis compartido: no se cruzan y la clave es la del CRM', async () => {
    const claves: string[] = [];
    const datos = new Map<string, string>();
    // Redis en memoria: SET NX PX y el script que suelta solo si la ficha es la suya.
    const redis: RedisParaCandado = {
      async set(clave, valor) {
        claves.push(clave);
        if (datos.has(clave)) return null;
        datos.set(clave, valor);
        return 'OK';
      },
      async eval(script, _n, clave, ficha) {
        assert.equal(script, SCRIPT_SOLTAR_CANDADO);
        if (datos.get(clave!) === ficha) datos.delete(clave!);
        return 1;
      },
    };
    const uno = new ChatwootBot(CONFIG);
    const otro = new ChatwootBot(CONFIG);
    uno.candadoEtiquetas = new CandadoEtiquetasRedis(redis, '1', { pausaMs: 1 });
    otro.candadoEtiquetas = new CandadoEtiquetasRedis(redis, '1', { pausaMs: 1 });
    etiquetas.set('12', ['cita-agendada']);
    await Promise.all([uno.sumarEtiquetas('12', ['precio']), otro.quitarEtiqueta('12', 'cita-agendada'), otro.sumarEtiquetas('12', ['riesgo-vital'])]);
    assert.deepEqual([...etiquetas.get('12')!].sort(), ['precio', 'riesgo-vital']);
    assert.ok(claves.length > 0 && claves.every((c) => c === claveCandadoEtiquetas('1', '12')), claves.join(' '));
    assert.equal(datos.size, 0, 'soltaron el candado');
    // Cada escritura va entre su lectura y su relectura, sin otra en medio.
    const escrituras = pedidos.map((p, i) => (p.startsWith('POST') ? i : -1)).filter((i) => i >= 0);
    for (const i of escrituras) assert.deepEqual([pedidos[i - 1], pedidos[i + 1]], ['GET 12', 'GET 12'], pedidos.join(' | '));
  });
});
