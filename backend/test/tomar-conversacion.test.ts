import 'reflect-metadata';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  ControladorTomarConversacion,
  FilaPorConversacion,
  decidirToma,
  fueTomada,
  marcarTomada,
  olvidarTomadas,
} from '../src/modulos/chatwoot-botones/tomar-conversacion';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { RepartoLineas, puedeMoverAsesora } from '../src/modulos/crm/reparto-lineas';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';

/**
 * «Tomar el control» y el reparto: una conversación que ya tiene asesora no se le quita a nadie sin que una persona lo
 * decida. Si dos la toman a la vez, gana la primera y la segunda sabe quién la tiene. Datos [EJEMPLO].
 */

const asesora = (id: number, nombre = `Asesora ${id} [EJEMPLO]`) => ({ meta: { assignee: { id, available_name: nombre }, assignee_type: 'User' } });

describe('la regla de tomar', () => {
  it('nunca le quita la conversación a otra persona; el administrador que toma queda asignado; el que solo abre, no', () => {
    const libreAbierta = { status: 'open', meta: {} };
    const conLaIa = { status: 'pending', meta: { assignee: { id: 1, available_name: 'Agente IA' }, assignee_type: 'AgentBot' } };
    const deOtra = { status: 'open', ...asesora(3, 'Laura [EJEMPLO]') };
    const agente = { id: 7, rol: 'agent' };
    const admin = { id: 8, rol: 'administrator' };
    const casos: [string, ReturnType<typeof decidirToma>, ReturnType<typeof decidirToma>][] = [
      ['tomar una de la IA', decidirToma(conLaIa, agente, 'tomar'), { resultado: { estado: 'tomada' }, abrir: true, asignar: true }],
      ['tomar una de otra', decidirToma(deOtra, agente, 'tomar'), { resultado: { estado: 'ocupada', quien: 'Laura [EJEMPLO]' }, abrir: false, asignar: false }],
      ['un administrador toma', decidirToma(conLaIa, admin, 'tomar'), { resultado: { estado: 'tomada' }, abrir: true, asignar: true }],
      ['un administrador abre', decidirToma(libreAbierta, admin, 'abrir'), { resultado: { estado: 'no_aplica' }, abrir: false, asignar: false }],
      ['una asesora abre una libre', decidirToma(libreAbierta, agente, 'abrir'), { resultado: { estado: 'tomada' }, abrir: false, asignar: true }],
      ['una asesora abre una de la IA', decidirToma(conLaIa, agente, 'abrir'), { resultado: { estado: 'no_aplica' }, abrir: false, asignar: false }],
      ['ya era suya y está con la IA', decidirToma({ status: 'pending', ...asesora(7) }, agente, 'tomar'), { resultado: { estado: 'tuya' }, abrir: true, asignar: false }],
    ];
    for (const [caso, real, esperado] of casos) assert.deepEqual(real, esperado, caso);
  });

  it('la fila: los trabajos de una conversación van uno detrás de otro; un fallo no la atasca', async () => {
    const fila = new FilaPorConversacion();
    const orden: string[] = [];
    const lento = (n: string, ms: number) => async () => {
      orden.push(`empieza ${n}`);
      await new Promise((r) => setTimeout(r, ms));
      orden.push(`termina ${n}`);
      return n;
    };
    const falla = fila.con(1, async () => {
      throw new Error('Chatwoot caído');
    });
    const [a, b] = await Promise.all([fila.con(1, lento('a', 20)), fila.con(1, lento('b', 1)), falla.catch(() => 'falló')]);
    assert.deepEqual([a, b], ['a', 'b']);
    assert.deepEqual(orden, ['empieza a', 'termina a', 'empieza b', 'termina b']);
  });
});

describe('dos personas pulsan «Tomar el control» a la vez', () => {
  const fetchOriginal = globalThis.fetch;
  let asignadaA: number | null;
  let estado: string;
  const escrituras: string[] = [];
  const PERSONAS: Record<string, { id: number; nombre: string }> = { 'tok-ana': { id: 21, nombre: 'Ana [EJEMPLO]' }, 'tok-bea': { id: 22, nombre: 'Bea [EJEMPLO]' } };

  beforeEach(() => {
    asignadaA = null;
    estado = 'pending';
    escrituras.length = 0;
    olvidarSesionesChatwoot();
    olvidarTomadas();
    globalThis.fetch = (async (entrada: string | URL, init: RequestInit = {}) => {
      const url = String(entrada);
      const h = (init.headers ?? {}) as Record<string, string>;
      const json = (d: unknown) => new Response(JSON.stringify(d), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (url.endsWith('/api/v1/profile')) {
        const p = PERSONAS[h['access-token']!]!;
        return json({ id: p.id, available_name: p.nombre, accounts: [{ id: 1, role: 'agent' }] });
      }
      if (url.endsWith('/api/v1/accounts/1/conversations/42')) {
        const quien = Object.values(PERSONAS).find((p) => p.id === asignadaA);
        return json({ id: 42, status: estado, meta: quien ? { assignee: { id: quien.id, available_name: quien.nombre }, assignee_type: 'User' } : {} });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = fetchOriginal;
  });

  it('gana la primera; la segunda recibe «ocupada» con el nombre de quien la tiene, y nadie reasigna', async () => {
    const controlador = new ControladorTomarConversacion({ cuenta: { baseUrl: 'https://chatwoot.ejemplo.invalid', accountId: '1', token: 'tok-crm' } });
    controlador.escritura = {
      abrir: async () => {
        await new Promise((r) => setTimeout(r, 15)); // Chatwoot tarda: la segunda ya está esperando su turno
        estado = 'open';
        escrituras.push('abrir');
      },
      asignar: async (_c, _n, usuario) => {
        asignadaA = usuario;
        escrituras.push(`asignar ${usuario}`);
      },
    };
    const pedir = (token: string) => controlador.tomar({ headers: { 'x-cw-access-token': token, 'x-cw-client': 'cli', 'x-cw-uid': `${token}@ejemplo.invalid` } }, { conversacion: 42, modo: 'tomar' });
    const [ana, bea] = await Promise.all([pedir('tok-ana'), pedir('tok-bea')]);
    assert.deepEqual(ana, { estado: 'tomada' });
    assert.deepEqual(bea, { estado: 'ocupada', quien: 'Ana [EJEMPLO]' });
    assert.deepEqual(escrituras, ['abrir', 'asignar 21']);
    assert.equal(asignadaA, 21);
    assert.equal(fueTomada(42), true, 'el reparto automático ya no la mueve');
  });
});

describe('el reparto automático del CRM no le quita la conversación a nadie', () => {
  const base = (extra: Partial<ConversacionDerivada>) => ({ id: 77, asignadaA: 21, asesoras: {}, primeraAsesora: null, ...extra }) as ConversacionDerivada;

  afterEach(() => olvidarTomadas());

  it('solo mueve la que dio la rueda y nadie tomó ni escribió', () => {
    assert.equal(puedeMoverAsesora(base({ asignadaA: null })), true, 'sin asesora');
    assert.equal(puedeMoverAsesora(base({})), true, 'la dio la rueda y nadie la tocó');
    assert.equal(puedeMoverAsesora(base({ primeraAsesora: 1_700_000_000_000, asesoras: { '21': { mensajes: 1, primera: 1_700_000_000_000 } } })), false, 'ya le escribió');
    marcarTomada(77);
    assert.equal(puedeMoverAsesora(base({})), false, 'la tomó con el botón o al abrirla');
  });

  it('«aSuAsesora» lee en Chatwoot quién la tiene ahora: si otra persona la tomó después de la foto, no la toca', async () => {
    const llamadas: string[] = [];
    let ahora: { id: number; nombre: string } | null = { id: 23, nombre: 'Carla [EJEMPLO]' };
    const chatwoot = {
      asignarConversacion: async (c: number, u: number | null) => void llamadas.push(`asignar ${c} ${u}`),
      asesoraActual: async () => ahora,
    };
    const db = { query: async () => ({ rows: [{ id: 'lead-1', telefono_hash: 'h1', chatwoot_user_id: 22 }] }) };
    const reparto = new RepartoLineas(db as never, {} as never, chatwoot as never, { registrar: async () => undefined } as never);
    const c = base({ identidadHash: 'h1', ficha: null } as Partial<ConversacionDerivada>);
    assert.equal(await reparto.aSuAsesora('cuenta-1', c), false);
    assert.deepEqual(llamadas, []);
    ahora = { id: 21, nombre: 'La de la rueda [EJEMPLO]' };
    assert.equal(await reparto.aSuAsesora('cuenta-1', c), true, 'sigue la de la rueda y nadie la tocó: va a la que ya tenía la persona');
    assert.deepEqual(llamadas, ['asignar 77 22']);
  });
});
