import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  CandadoEtiquetasRedis,
  ColaEtiquetasEnProceso,
  ErrorCandadoEtiquetas,
  ErrorEtiquetasSinAplicar,
  SCRIPT_SOLTAR_CANDADO,
  cambiarEtiquetasConRelectura,
  claveCandadoEtiquetas,
  type RedisParaCandado,
} from '../src/comun/contratos';
import { AdministracionChatwoot } from '../src/integraciones/chatwoot';
import type { Configuracion } from '../src/nucleo/configuracion';

/**
 * Una etiqueta puesta por una regla no se pierde cuando otro proceso etiqueta la misma conversación a la vez.
 *
 * El doble de Chatwoot hace lo que hace v4.17.1: `POST /bulk_actions` responde 200 y un trabajo lo aplica un poco
 * después; el trabajo CARGA la lista, tarda, y escribe `lista - remove` y luego `lista + add` (`bulk_actions_job.rb`,
 * `labelable.rb#add_labels`). Dos trabajos de la misma conversación a la vez se pisan: así se perdió `revisar-pago`.
 * Cada «proceso» (la API, el worker) es una instancia propia de `AdministracionChatwoot`; lo único que comparten es el
 * Redis del candado (aquí, uno en memoria con `SET NX PX` y el script de soltar). Datos inventados.
 */

const espera = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Redis en memoria: lo justo para el candado (SET NX PX y el script que suelta solo si la ficha es la suya). */
class RedisEnMemoria implements RedisParaCandado {
  readonly datos = new Map<string, { valor: string; vence: number }>();
  caido = false;
  ahora = () => Date.now();

  async set(clave: string, valor: string, _modo: 'PX', ms: number, _condicion: 'NX'): Promise<string | null> {
    if (this.caido) throw new Error('connect ECONNREFUSED');
    const hay = this.datos.get(clave);
    if (hay && hay.vence > this.ahora()) return null;
    this.datos.set(clave, { valor, vence: this.ahora() + ms });
    return 'OK';
  }

  async eval(script: string, _n: number, clave: string, ficha: string): Promise<unknown> {
    assert.equal(script, SCRIPT_SOLTAR_CANDADO);
    const hay = this.datos.get(clave);
    if (hay && hay.valor === ficha) {
      this.datos.delete(clave);
      return 1;
    }
    return 0;
  }
}

/** Chatwoot falso con estado y el trabajo de `bulk_actions` asíncrono y no atómico, como el de verdad. */
function chatwootDoble() {
  const etiquetas = new Map<number, string[]>();
  const pedidos: { metodo: string; conv: number; labels?: { add?: string[]; remove?: string[] } }[] = [];
  /** Un escritor que no pasa por el candado (la macro «Apagar IA», una persona) y actúa justo tras una lectura del CRM. */
  const control: { alLeer?: (conv: number) => void; nuncaAplica?: boolean } = {};
  const falso = (async (url: string, init?: RequestInit) => {
    const ruta = String(url).replace('http://chatwoot.prueba/api/v1/accounts/1', '');
    const metodo = init?.method ?? 'GET';
    const cuerpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    await espera(1);
    if (metodo === 'POST' && ruta === '/bulk_actions') {
      const ids = cuerpo.ids as number[];
      const add: string[] = cuerpo.labels?.add ?? [];
      const remove: string[] | undefined = cuerpo.labels?.remove;
      for (const conv of ids) pedidos.push({ metodo: 'BULK', conv, labels: cuerpo.labels });
      if (!control.nuncaAplica) {
        // BulkActionsJob: carga la lista, tarda, y escribe con lo que cargó.
        setTimeout(() => {
          for (const conv of ids) {
            const cargada = [...(etiquetas.get(conv) ?? [])];
            setTimeout(() => {
              const sinQuitar = remove ? cargada.filter(e => !remove.includes(e)) : cargada;
              etiquetas.set(conv, [...new Set([...sinQuitar, ...add])]);
            }, 6);
          }
        }, 3);
      }
      return new Response(null, { status: 200 });
    }
    const m = /^\/conversations\/(\d+)\/labels$/.exec(ruta);
    if (!m || metodo !== 'GET') return new Response(JSON.stringify({ error: `no esperado ${metodo} ${ruta}` }), { status: 404 });
    const conv = Number(m[1]);
    pedidos.push({ metodo: 'GET', conv });
    const respuesta = Response.json({ payload: [...(etiquetas.get(conv) ?? [])] });
    if (control.alLeer) {
      const actuar = control.alLeer;
      control.alLeer = undefined;
      actuar(conv);
    }
    return respuesta;
  }) as typeof fetch;
  return { etiquetas, pedidos, control, falso };
}

const CONFIG = { chatwoot: { url: 'http://chatwoot.prueba', token: 'token-administracion-de-prueba', cuentaId: '1' } } as unknown as Configuracion;
const RAPIDO = { pausaMs: 2, esperaMaxMs: 2_000 };

/** Un proceso del CRM (la API o el worker) con su propia instancia; `redis` es el que comparten. */
function proceso(redis: RedisParaCandado | null): AdministracionChatwoot {
  const admin = new AdministracionChatwoot(CONFIG);
  // Sin Redis compartido: cada proceso solo se ordena a sí mismo (como antes del arreglo).
  admin.candadoEtiquetas = redis ? new CandadoEtiquetasRedis(redis, '1', { pausaMs: 2 }) : new ColaEtiquetasEnProceso();
  admin.esperaEtiquetas = RAPIDO;
  return admin;
}

describe('Etiquetas de Chatwoot con dos procesos a la vez', () => {
  const original = globalThis.fetch;
  let doble: ReturnType<typeof chatwootDoble>;

  beforeEach(() => {
    doble = chatwootDoble();
    globalThis.fetch = doble.falso;
  });
  afterEach(() => {
    globalThis.fetch = original;
  });

  it('así se perdía: sin candado compartido, los dos trabajos de Chatwoot se cruzan y una etiqueta desaparece', async () => {
    doble.etiquetas.set(76, ['agendar-asesoria']);
    const sinCandado = { pausaMs: 2, esperaMaxMs: 60 };
    const api = proceso(null);
    const worker = proceso(null);
    api.esperaEtiquetas = sinCandado;
    worker.esperaEtiquetas = sinCandado;
    const r = await Promise.allSettled([api.cambiarEtiquetas(76, [], ['revisar-pago']), worker.cambiarEtiquetas(76, [], ['cita-agendada'])]);
    await espera(30);
    const final = doble.etiquetas.get(76)!;
    assert.ok(!(final.includes('revisar-pago') && final.includes('cita-agendada')), `se esperaba la pérdida: ${final.join(', ')}`);
    assert.ok(r.some(x => x.status === 'rejected'), 'y ahora quien la perdió lo nota: no queda como hecha');
  });

  it('una regla (API) y una acción de etapa (worker) etiquetan la misma conversación: quedan las dos', async () => {
    const redis = new RedisEnMemoria();
    doble.etiquetas.set(77, ['agendar-asesoria']);

    await Promise.all([proceso(redis).cambiarEtiquetas(77, [], ['revisar-pago']), proceso(redis).cambiarEtiquetas(77, [], ['cita-agendada'])]);
    await espera(30);

    assert.deepEqual([...doble.etiquetas.get(77)!].sort(), ['agendar-asesoria', 'cita-agendada', 'revisar-pago']);
    const bulks = doble.pedidos.filter(p => p.metodo === 'BULK');
    assert.deepEqual(bulks.map(b => b.labels), [{ add: ['revisar-pago'] }, { add: ['cita-agendada'] }], 'solo lo que falta y sin «remove» vacío');
    // El segundo pide su cambio solo cuando el del primero ya se ve hecho.
    const segundo = doble.pedidos.indexOf(bulks[1]!);
    assert.ok(doble.pedidos.slice(0, segundo).some(p => p.metodo === 'GET'));
    assert.equal(redis.datos.size, 0, 'los dos soltaron el candado');
  });

  it('tres escritores (regla, acción de etapa y temperatura, que quita una y pone otra): nada se pierde ni sobra', async () => {
    const redis = new RedisEnMemoria();
    doble.etiquetas.set(78, ['frio', 'ia-apagada']);
    await Promise.all([
      proceso(redis).cambiarEtiquetas(78, [], ['revisar-pago']),
      proceso(redis).cambiarEtiquetas(78, [], ['cita-agendada']),
      proceso(redis).cambiarEtiquetas(78, ['frio', 'tibio'], ['caliente']),
    ]);
    await espera(30);
    assert.deepEqual([...doble.etiquetas.get(78)!].sort(), ['caliente', 'cita-agendada', 'ia-apagada', 'revisar-pago']);
    const temperatura = doble.pedidos.find(p => p.metodo === 'BULK' && p.labels?.add?.includes('caliente'));
    assert.deepEqual(temperatura?.labels, { add: ['caliente'], remove: ['frio'] }, 'quita solo la que está');
  });

  it('lo que pone a la vez quien no pasa por el candado (la macro «Apagar IA») también sobrevive', async () => {
    doble.etiquetas.set(79, ['frio']);
    doble.control.alLeer = conv => doble.etiquetas.set(conv, [...doble.etiquetas.get(conv)!, 'ia-apagada']);
    await proceso(new RedisEnMemoria()).cambiarEtiquetas(79, ['frio'], ['caliente']);
    await espera(30);
    assert.deepEqual([...doble.etiquetas.get(79)!].sort(), ['caliente', 'ia-apagada']);
  });

  it('si ya está como se pide, solo lee: no pide nada a Chatwoot', async () => {
    doble.etiquetas.set(80, ['revisar-pago', 'caliente']);
    await proceso(new RedisEnMemoria()).cambiarEtiquetas(80, ['frio'], ['revisar-pago']);
    assert.deepEqual(doble.pedidos, [{ metodo: 'GET', conv: 80 }]);
  });

  it('si Chatwoot no lo aplica a tiempo, falla para reintentarlo (no queda como hecho) y suelta el candado', async () => {
    const redis = new RedisEnMemoria();
    doble.control.nuncaAplica = true;
    const admin = proceso(redis);
    admin.esperaEtiquetas = { pausaMs: 2, esperaMaxMs: 20 };
    await assert.rejects(admin.cambiarEtiquetas(81, [], ['revisar-pago']), (e: unknown) => e instanceof ErrorEtiquetasSinAplicar && e.reintentable);
    assert.equal(redis.datos.size, 0);
  });

  it('si otro proceso tiene el candado más del tiempo de espera, no pide nada y falla para reintentarlo', async () => {
    const redis = new RedisEnMemoria();
    await redis.set(claveCandadoEtiquetas('1', 82), 'de-otro', 'PX', 60_000, 'NX');
    const admin = proceso(redis);
    admin.candadoEtiquetas = new CandadoEtiquetasRedis(redis, '1', { pausaMs: 2, esperaMaxMs: 30 });
    await assert.rejects(admin.cambiarEtiquetas(82, [], ['revisar-pago']), ErrorCandadoEtiquetas);
    assert.deepEqual(doble.pedidos, [], 'ni leyó ni pidió');
    assert.equal(redis.datos.get(claveCandadoEtiquetas('1', 82))?.valor, 'de-otro', 'no le quitó el candado al otro');
  });

  it('con Redis caído no pide nada sin candado: error reintentable', async () => {
    const redis = new RedisEnMemoria();
    redis.caido = true;
    await assert.rejects(proceso(redis).cambiarEtiquetas(83, [], ['revisar-pago']), (e: unknown) => e instanceof ErrorCandadoEtiquetas && e.reintentable);
    assert.deepEqual(doble.pedidos, []);
  });

  it('un candado que quedó de un proceso caído vence solo', async () => {
    const redis = new RedisEnMemoria();
    let reloj = 1_000;
    redis.ahora = () => reloj;
    await redis.set(claveCandadoEtiquetas('1', 84), 'de-un-caido', 'PX', 60_000, 'NX');
    reloj += 60_001;
    await proceso(redis).cambiarEtiquetas(84, [], ['revisar-pago']);
    assert.deepEqual(doble.etiquetas.get(84), ['revisar-pago']);
  });

  it('conversaciones distintas no se esperan entre sí', async () => {
    const redis = new RedisEnMemoria();
    await Promise.all([proceso(redis).cambiarEtiquetas(1, [], ['a']), proceso(redis).cambiarEtiquetas(2, [], ['b'])]);
    assert.deepEqual(doble.pedidos.slice(0, 2).map(p => `${p.metodo} ${p.conv}`).sort(), ['GET 1', 'GET 2'], 'empezaron a la vez');
  });
});

describe('cambiarEtiquetasConRelectura (el agente y los avisos, que escriben la lista entera)', () => {
  it('si la lectura falla, no escribe', async () => {
    let escrituras = 0;
    await assert.rejects(cambiarEtiquetasConRelectura(async () => Promise.reject(new Error('502')), async () => void escrituras++, [], ['a']), /502/);
    assert.equal(escrituras, 0);
  });

  it('quita y pone sin tocar las demás; si una está en las dos listas, gana poner', async () => {
    let conjunto = ['frio', 'vip', 'caliente'];
    await cambiarEtiquetasConRelectura(async () => [...conjunto], async l => void (conjunto = l), ['frio', 'caliente'], ['caliente', 'tibio']);
    assert.deepEqual(conjunto, ['vip', 'caliente', 'tibio']);
  });

  it('si sigue sin quedar tras el reintento, lanza (quien llama lo reintenta)', async () => {
    let escrituras = 0;
    await assert.rejects(cambiarEtiquetasConRelectura(async () => [], async () => void escrituras++, [], ['revisar-pago']), /no conservó el cambio de etiquetas/);
    assert.equal(escrituras, 2, 'un intento y un solo reintento');
  });

  it('la clave del candado es la misma para el CRM y el agente', () => {
    assert.equal(claveCandadoEtiquetas('1', 77), 'candado:chatwoot-etiquetas:1:77');
    assert.equal(claveCandadoEtiquetas(1, '77'), claveCandadoEtiquetas('1', 77));
  });
});
