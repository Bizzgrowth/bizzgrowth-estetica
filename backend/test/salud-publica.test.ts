import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import { ControladorSalud } from '../src/modulos/http/controladores';
import { CasosSaludPublica, resumirSaludPublica } from '../src/modulos/supervision/salud-publica';
import { PUBLICO } from '../src/nucleo/decoradores';

/**
 * (cláusula tercera): `GET /api/salud/publica`, la salud que mira el monitor
 * externo de disponibilidad. Sin red: una base, un Chatwoot y un agente falsos. Lo que se fija:
 * - 200 con todo arriba; 503 si la base, Chatwoot o el agente fallan;
 * - la respuesta no lleva detalles, URL, tokens, tiempos ni datos (solo estados);
 * - la comprobación se comparte 30 s: muchas peticiones no multiplican las preguntas a Chatwoot ni al agente;
 * - es pública (sin sesión ni código de seguridad).
 */

const CHATWOOT = { url: 'http://chatwoot-falso:3000', token: 'token-admin-de-prueba', cuentaId: '1', inboxId: null, equipoRecepcionId: null };
const TOKEN_AGENTE = 'token-servicio-de-prueba';

interface Escenario {
  base?: 'ok' | 'falla';
  chatwoot?: number | 'caido';
  agente?: number | 'caido';
}

function montar(escenario: Escenario = {}) {
  const llamadas: string[] = [];
  const db = {
    query: async () => {
      if (escenario.base === 'falla') throw new Error('base caída');
      return { rows: [{ '?column?': 1 }] };
    },
  };
  const casos = new CasosSaludPublica(db as never, { chatwoot: CHATWOOT, agenteTokenServicio: TOKEN_AGENTE } as never);
  casos.entorno = { AGENTE_IA_URL: 'http://agente-falso:4100' };
  casos.tiempoSondaMs = 500;
  casos.fetchSonda = async (url: string) => {
    llamadas.push(url);
    const destino = url.includes('chatwoot-falso') ? escenario.chatwoot ?? 200 : escenario.agente ?? 200;
    if (destino === 'caido') throw Object.assign(new Error('ECONNREFUSED'), { name: 'TypeError' });
    const cuerpo = url.includes('agente-falso') ? { estado: destino === 200 ? 'ok' : 'degradado' } : { id: 1 };
    return new Response(JSON.stringify(cuerpo), { status: destino, headers: { 'Content-Type': 'application/json' } });
  };
  return { casos, llamadas };
}

function respuestaFalsa() {
  const r = { codigo: 200, cabeceras: {} as Record<string, string> };
  return {
    r,
    res: {
      status: (codigo: number) => {
        r.codigo = codigo;
        return undefined;
      },
      setHeader: (nombre: string, valor: string) => {
        r.cabeceras[nombre] = valor;
        return undefined;
      },
    },
  };
}

describe('salud pública para el monitor externo', () => {
  it('todo arriba: 200, estado ok y solo estados (sin URL, token, tiempos ni detalles)', async () => {
    const { casos } = montar();
    const controlador = new ControladorSalud({} as never, {} as never, casos);
    const { r, res } = respuestaFalsa();
    const cuerpo = await controlador.publica(res);
    assert.equal(r.codigo, 200);
    assert.equal(r.cabeceras['Cache-Control'], 'no-store');
    assert.equal(cuerpo.estado, 'ok');
    assert.deepEqual(cuerpo.servicios, { api: 'ok', base: 'ok', chatwoot: 'ok', agente: 'ok' });
    const texto = JSON.stringify(cuerpo);
    for (const prohibido of ['chatwoot-falso', 'agente-falso', TOKEN_AGENTE, CHATWOOT.token, 'ms', 'detalle']) {
      assert.equal(texto.includes(prohibido), false, `no dice «${prohibido}»`);
    }
    assert.deepEqual(Object.keys(cuerpo).sort(), ['comprobadoEn', 'estado', 'servicios']);
  });

  for (const [nombre, escenario, servicio] of [
    ['la base no responde', { base: 'falla' }, 'base'],
    ['Chatwoot caído', { chatwoot: 'caido' }, 'chatwoot'],
    ['Chatwoot rechaza el token (401)', { chatwoot: 401 }, 'chatwoot'],
    ['el agente responde degradado (503)', { agente: 503 }, 'agente'],
    ['el agente no responde', { agente: 'caido' }, 'agente'],
  ] as const) {
    it(`${nombre}: 503 y ese servicio en error`, async () => {
      const { casos } = montar(escenario);
      const { r, res } = respuestaFalsa();
      const cuerpo = await new ControladorSalud({} as never, {} as never, casos).publica(res);
      assert.equal(r.codigo, 503);
      assert.equal(cuerpo.estado, 'caido');
      assert.equal(cuerpo.servicios[servicio], 'error');
    });
  }

  it('la comprobación se comparte 30 s: 50 peticiones seguidas preguntan una sola vez a Chatwoot y al agente', async () => {
    const { casos, llamadas } = montar();
    await Promise.all(Array.from({ length: 50 }, () => casos.comprobar()));
    const aChatwoot = llamadas.filter(u => u.includes('chatwoot-falso')).length;
    const alAgente = llamadas.filter(u => u.includes('agente-falso')).length;
    assert.equal(alAgente, 1);
    assert.ok(aChatwoot >= 1 && aChatwoot <= 3, `una comprobación de Chatwoot (perfil y, si aplica, bandejas): ${aChatwoot}`);
    // Vencida la caché, vuelve a preguntar.
    await casos.comprobar(Date.now() + 31_000);
    assert.equal(llamadas.filter(u => u.includes('agente-falso')).length, 2);
  });

  it('sin Chatwoot ni agente configurados (desarrollo) no está «caído»: sin_configurar', () => {
    const r = resumirSaludPublica('ok', 'sin_configurar', 'sin_configurar', new Date('2026-12-01T05:00:00Z'));
    assert.equal(r.estado, 'ok');
    assert.deepEqual(r.servicios, { api: 'ok', base: 'ok', chatwoot: 'sin_configurar', agente: 'sin_configurar' });
    assert.equal(resumirSaludPublica('ok', 'apagado', 'ok', new Date()).servicios.chatwoot, 'error', 'cualquier otro estado cuenta como error');
  });

  it('es pública: no pide sesión ni código de seguridad', () => {
    const reflector = new Reflector();
    assert.equal(reflector.get(PUBLICO, ControladorSalud.prototype.publica), true);
  });
});
