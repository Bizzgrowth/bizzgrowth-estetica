/**
 * (el agente atiende 24/7): `LLM_TOKENS_DIA` «sin_tope» por defecto, un
 * número sigue cortando como antes, y la alerta de saldo del proveedor. Sin red real ni el modelo real.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ModeloConTopeDiario, TopeDiarioAlcanzado } from '../src/cerebro/consumo-modelo';
import { CuentaDiaria, reservarTokens } from '../src/llm/consumo';
import type { PuertoModelo, RespuestaModelo } from '../src/llm/cliente';
import { configuracionConsumo, MonitorSaldo, saldoDeDeepseek, SIN_TOPE, TOPE_TOKENS_DIA_POR_DEFECTO, topeTokensDia, topeVisible } from '../src/llm/saldo';

/** La tabla `consumo_llm` de un día, en memoria, con las mismas reglas de las sentencias de consumo.ts. */
function baseConsumo() {
  const fila = { entrada: 0, salida: 0, reservados: 0, llamadas: 0 };
  return {
    fila,
    async query<T>(sql: string, p: unknown[] = []): Promise<{ rows: T[] }> {
      if (sql.includes('INSERT INTO consumo_llm')) {
        const tokens = Number(p[0]);
        if (sql.includes('<= $2') && fila.entrada + fila.salida + fila.reservados + tokens > Number(p[1])) return { rows: [] };
        fila.reservados += tokens;
        return { rows: [{ dia: '2026-11-15' } as T] };
      }
      if (sql.startsWith('UPDATE consumo_llm')) {
        fila.reservados = Math.max(0, fila.reservados - Number(p[1]));
        fila.llamadas += Number(p[2]);
        fila.entrada += Number(p[3]);
        fila.salida += Number(p[4]);
        return { rows: [] };
      }
      throw new Error(`sentencia inesperada: ${sql.slice(0, 40)}`);
    },
  };
}

const modelo = (): PuertoModelo & { veces: number } => {
  const m = {
    veces: 0,
    async completar(): Promise<RespuestaModelo> {
      m.veces += 1;
      return { mensaje: { role: 'assistant', content: 'ok' }, tokensEntrada: 4_000, tokensSalida: 200 };
    },
  };
  return m;
};

describe('LLM_TOKENS_DIA «sin_tope»', () => {
  it('vacío es el tope por defecto de 20 millones; «sin_tope» es sin tope; un número es un tope; otra cosa no arranca', () => {
    assert.equal(topeTokensDia(undefined), TOPE_TOKENS_DIA_POR_DEFECTO);
    assert.equal(topeTokensDia(''), 20_000_000);
    assert.equal(topeTokensDia('sin_tope'), SIN_TOPE);
    assert.equal(topeTokensDia('6000000'), 6_000_000);
    assert.throws(() => topeTokensDia('mucho'));
    assert.equal(topeVisible(SIN_TOPE), 'sin_tope');
    assert.equal(configuracionConsumo({}).tokensDia, TOPE_TOKENS_DIA_POR_DEFECTO);
    assert.equal(configuracionConsumo({ LLM_TOKENS_DIA: 'sin_tope' }).tokensDia, SIN_TOPE);
  });

  it('con «sin_tope», mil turnos no cortan el modelo (y el consumo se sigue anotando)', async () => {
    const db = baseConsumo();
    const m = modelo();
    const conTope = new ModeloConTopeDiario(m, db as never, SIN_TOPE);
    for (let i = 0; i < 1_000; i++) await conTope.completar([], [], new AbortController().signal);
    assert.equal(m.veces, 1_000);
    assert.equal(db.fila.llamadas, 1_000);
    assert.equal(db.fila.entrada, 4_000_000);
    assert.equal(db.fila.reservados, 0);
    // La cuenta en memoria del validador y de la extracción, tampoco.
    const cuenta = new CuentaDiaria(SIN_TOPE * 0.25);
    for (let i = 0; i < 1_000; i++) assert.equal(cuenta.reservar(12_000), true);
  });

  it('con un número, corta como antes', async () => {
    const db = baseConsumo();
    const m = modelo();
    const conTope = new ModeloConTopeDiario(m, db as never, 10_000, { reserva: 5_000 });
    await conTope.completar([], [], new AbortController().signal);
    await conTope.completar([], [], new AbortController().signal);
    await assert.rejects(conTope.completar([], [], new AbortController().signal), TopeDiarioAlcanzado);
    assert.equal(m.veces, 2);
    assert.equal(await reservarTokens(db as never, 1, 10), null);
  });
});

describe('alerta de saldo del proveedor', () => {
  const respuesta = (usd: string) => new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: usd, granted_balance: '0', topped_up_balance: usd }] }), { status: 200 });

  it('lee el saldo en USD de DeepSeek', () => {
    assert.equal(saldoDeDeepseek({ balance_infos: [{ currency: 'CNY', total_balance: '9' }, { currency: 'USD', total_balance: '12.50' }] }), 12.5);
    assert.equal(saldoDeDeepseek({}), null);
  });

  it('por debajo del umbral avisa (nota en Chatwoot, log y estado), una vez cada 24 h; por encima, no', async () => {
    const notas: [string, string][] = [];
    const avisos: string[] = [];
    let saldo = '20.00';
    const pedidos: string[] = [];
    const m = new MonitorSaldo({ cadaMin: 60, umbralUsd: 5, avisoConversacion: '321' }, { url: 'http://llm-gateway:4000', clave: 'sk-gateway', proveedor: 'deepseek' }, { nota: async (c, t) => void notas.push([c, t]) }, { warn: (x) => avisos.push(x), log: () => undefined });
    m.pedir = (async (url: string) => {
      pedidos.push(url);
      return respuesta(saldo);
    }) as unknown as typeof fetch;
    let t = Date.parse('2026-11-15T12:00:00Z');
    m.ahora = () => t;
    assert.equal((await m.consultar()).bajo, false);
    assert.equal(notas.length, 0);
    saldo = '3.10';
    const e = await m.consultar();
    assert.equal(e.bajo, true);
    assert.equal(e.saldoUsd, 3.1);
    // nunca una nota en Chatwoot (el negocio no ve el saldo); el aviso va
    // al log y a /salud, y de ahí al monitoreo por correo.
    assert.equal(notas.length, 0);
    const delSaldo = () => avisos.filter(a => /USD 3\.10/.test(a));
    assert.equal(delSaldo().length, 1);
    assert.ok(!delSaldo()[0]!.includes('sk-gateway'), 'la clave nunca sale en el aviso');
    t += 3_600_000;
    await m.consultar();
    assert.equal(delSaldo().length, 1, 'no repite el aviso antes de 24 h');
    t += 24 * 3_600_000;
    await m.consultar();
    assert.equal(delSaldo().length, 2);
    assert.equal(notas.length, 0);
    assert.equal(pedidos[0], 'http://llm-gateway:4000/deepseek/user/balance');
  });

  it('LLM_SALDO_AVISO_CONVERSACION se ignora con un aviso (el saldo no va a Chatwoot)', () => {
    const dichos: string[] = [];
    assert.equal(configuracionConsumo({ LLM_SALDO_AVISO_CONVERSACION: '321' }, (t) => dichos.push(t)).saldo.avisoConversacion, null);
    assert.match(dichos.join(' '), /se ignora/);
  });

  it('sin saldo (otro proveedor, error o sin red) el agente sigue: solo queda el motivo', async () => {
    const otro = new MonitorSaldo({ cadaMin: 60, umbralUsd: 5, avisoConversacion: null }, { url: 'http://g', clave: 'k', proveedor: 'anthropic' }, null);
    assert.match((await otro.consultar()).motivo ?? '', /sin API/);
    const caido = new MonitorSaldo({ cadaMin: 60, umbralUsd: 5, avisoConversacion: null }, { url: 'http://g', clave: 'k', proveedor: 'deepseek' }, null, { warn: () => undefined, log: () => undefined });
    caido.pedir = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const e = await caido.consultar();
    assert.equal(e.saldoUsd, null);
    assert.equal(e.bajo, false);
    assert.match(e.motivo ?? '', /sin respuesta/);
  });
});
