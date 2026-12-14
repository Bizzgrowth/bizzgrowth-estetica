import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { CasosPanelEjecutivo } from '../src/modulos/supervision/casos-panel-ejecutivo';
import {
  RUTA_SALUD_CRM,
  sondaCrm,
  TIEMPO_SONDA_MS,
  URL_API_CRM_POR_DEFECTO,
  type DependenciasSondas,
  type ItemIntegracion,
} from '../src/modulos/supervision/sondas-integraciones';

/** Desde cuántos ms una sonda que respondió bien se ve «amarilla» (la mitad del tiempo máximo de la sonda). */
const UMBRAL_AMARILLO_MS = 2_000;

/** Verde, amarillo o rojo a partir de lo que dijo la sonda; null si no se midió. */
function colorDe(item: Pick<ItemIntegracion, 'estado' | 'ms'>): 'verde' | 'amarillo' | 'rojo' | null {
  if (item.estado === 'ok') return item.ms !== null && item.ms > UMBRAL_AMARILLO_MS ? 'amarillo' : 'verde';
  if (item.estado === 'error') return 'rojo';
  return null;
}

/**
 * El semáforo sondea también la propia API del CRM, no solo su base.
 * `GET /api/salud`, con el mismo tope (`TIEMPO_SONDA_MS`) y los mismos colores
 * (`colorDe`) que las demás sondas.
 *
 * Sin red: la API del CRM es un servidor HTTP falso en 127.0.0.1. Un servicio
 * «colgado» acepta la conexión y no contesta nunca.
 */

type Manejador = (peticion: IncomingMessage, respuesta: ServerResponse) => void;

function json(respuesta: ServerResponse, status: number, cuerpo: unknown): void {
  respuesta.writeHead(status, { 'content-type': 'application/json' });
  respuesta.end(JSON.stringify(cuerpo));
}

const sana: Manejador = (peticion, respuesta) =>
  peticion.url === RUTA_SALUD_CRM ? json(respuesta, 200, { estado: 'ok', servicio: 'crm' }) : json(respuesta, 404, {});
const colgada: Manejador = () => undefined;

let manejar: Manejador = sana;
const rutas: string[] = [];
let servidor: Server;
let url: string;
let cerrado: string;

before(async () => {
  servidor = createServer((peticion, respuesta) => {
    rutas.push(peticion.url ?? '');
    manejar(peticion, respuesta);
  });
  await new Promise<void>(r => servidor.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  const efimero = createServer(colgada);
  await new Promise<void>(r => efimero.listen(0, '127.0.0.1', r));
  cerrado = `http://127.0.0.1:${(efimero.address() as AddressInfo).port}`;
  await new Promise<void>(r => efimero.close(() => r()));
});

after(async () => {
  servidor.closeAllConnections();
  await new Promise<void>(r => servidor.close(() => r()));
});

function reiniciar(nuevo: Manejador = sana): void {
  manejar = nuevo;
  rutas.length = 0;
}

/** El semáforo real con todo lo demás apagado o sin configurar: solo llama a la API del CRM (y a la base, que es un doble). */
function panel(entorno: Record<string, string | undefined>, tiempoMs?: number): CasosPanelEjecutivo {
  const c = new CasosPanelEjecutivo(
    { query: async () => ({ rows: [{ uno: 1 }], rowCount: 1 }) } as never,
    { chatwoot: null, agenteTokenServicio: null } as never,
  );
  c.entorno = { ...entorno };
  c.cacheMs = 0;
  if (tiempoMs !== undefined) c.tiempoSondaMs = tiempoMs;
  return c;
}

async function itemCrm(entorno: Record<string, string | undefined>, tiempoMs?: number): Promise<ItemIntegracion> {
  const semaforo = await panel(entorno, tiempoMs).semaforo({ fresca: true });
  const item = semaforo.items.find(i => i.codigo === 'crm-api');
  assert.ok(item, 'el semáforo trae la API del CRM');
  return item;
}

describe('sonda de la propia API del CRM', () => {
  it('verde: responde su salud ({estado: ok, servicio: crm}) → «ok», verde, primera de la lista y con el tope de las demás', async () => {
    reiniciar();
    const semaforo = await panel({ CRM_SONDA_API_URL: url }).semaforo({ fresca: true });
    assert.equal(semaforo.items[0]?.codigo, 'crm-api');
    const item = semaforo.items[0]!;
    assert.equal(item.nombre, 'API del CRM');
    assert.equal(item.estado, 'ok');
    assert.ok(item.ms !== null && item.ms < UMBRAL_AMARILLO_MS);
    assert.equal(colorDe(item), 'verde');
    assert.equal(semaforo.tiempoMaximoMs, TIEMPO_SONDA_MS);
    assert.deepEqual(rutas, [RUTA_SALUD_CRM]);
    // Sin URL ni token en lo que se muestra o se guarda.
    assert.ok(!/http|127\.0\.0\.1/.test(item.detalle));
  });

  it('lenta: responde pasado el umbral del amarillo y antes del tope → «ok», amarillo', async () => {
    reiniciar((peticion, respuesta) => {
      setTimeout(() => sana(peticion, respuesta), UMBRAL_AMARILLO_MS + 200);
    });
    const item = await itemCrm({ CRM_SONDA_API_URL: url });
    assert.equal(item.estado, 'ok');
    assert.ok(item.ms !== null && item.ms > UMBRAL_AMARILLO_MS && item.ms < TIEMPO_SONDA_MS, `tardó ${item.ms} ms`);
    assert.equal(colorDe(item), 'amarillo');
  });

  it('caída: puerto cerrado → «error» sin esperar al tope; 503 → «error» con el código; ambas en rojo', async () => {
    reiniciar();
    const inicio = Date.now();
    const caida = await itemCrm({ CRM_SONDA_API_URL: cerrado });
    assert.ok(Date.now() - inicio < 2_000);
    assert.equal(caida.estado, 'error');
    assert.match(caida.detalle, /La API del CRM no se pudo conectar/);
    assert.equal(colorDe(caida), 'rojo');

    reiniciar((_p, r) => json(r, 503, { estado: 'ok', servicio: 'crm' }));
    const degradada = await itemCrm({ CRM_SONDA_API_URL: url });
    assert.equal(degradada.estado, 'error');
    assert.match(degradada.detalle, /respondió 503/);
    assert.equal(colorDe(degradada), 'rojo');
  });

  it('fuera de tiempo: acepta y no contesta → «error» al tope de fábrica (≤ 5 s), rojo', async () => {
    reiniciar(colgada);
    const inicio = Date.now();
    const item = await itemCrm({ CRM_SONDA_API_URL: url });
    const transcurrido = Date.now() - inicio;
    assert.ok(transcurrido >= TIEMPO_SONDA_MS - 50, `no esperó al tope (${transcurrido} ms)`);
    assert.ok(transcurrido < 5_000, `tardó ${transcurrido} ms`);
    assert.equal(item.estado, 'error');
    assert.match(item.detalle, /no respondió en 4 s/);
    assert.equal(colorDe(item), 'rojo');
    servidor.closeAllConnections();
  });

  it('otro servicio que también dice «ok» no cuenta como el CRM; una URL con ruta o fuera de la red interna no se llama', async () => {
    reiniciar((_p, r) => json(r, 200, { estado: 'ok', servicio: 'otro-servicio', base: 'ok' }));
    const otro = await itemCrm({ CRM_SONDA_API_URL: url });
    assert.equal(otro.estado, 'error');
    assert.match(otro.detalle, /no es la salud del CRM/);

    reiniciar();
    for (const mala of [`${url}/api`, 'https://crm.ejemplo.invalid', 'http://usuario:clave@api:4000', 'no-es-url']) {
      const item = await itemCrm({ CRM_SONDA_API_URL: mala });
      assert.equal(item.estado, 'error', mala);
      assert.match(item.detalle, /revisar la API del CRM está mal configurada/);
    }
    assert.deepEqual(rutas, [], 'no llamó a nada');
  });

  it('por defecto va a http://api:4000/api/salud, la dirección del nginx del panel y del worker', async () => {
    const pedidas: string[] = [];
    const dep: DependenciasSondas = {
      entorno: {},
      configuracion: { chatwoot: null, agenteTokenServicio: null } as never,
      consultarBase: async () => 1,
      fetch: async destino => {
        pedidas.push(destino);
        return new Response(JSON.stringify({ estado: 'ok', servicio: 'crm' }), { status: 200 });
      },
      tiempoMs: TIEMPO_SONDA_MS,
    };
    assert.equal((await sondaCrm(dep)).estado, 'ok');
    assert.deepEqual(pedidas, [`${URL_API_CRM_POR_DEFECTO}${RUTA_SALUD_CRM}`]);
    assert.equal(URL_API_CRM_POR_DEFECTO, 'http://api:4000');
    // Vacía o con espacios es la de fábrica.
    pedidas.length = 0;
    await sondaCrm({ ...dep, entorno: { CRM_SONDA_API_URL: '   ' } });
    assert.deepEqual(pedidas, ['http://api:4000/api/salud']);
  });
});
