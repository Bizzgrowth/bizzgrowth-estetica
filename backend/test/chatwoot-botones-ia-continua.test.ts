import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { ControladorIaContinua } from '../src/modulos/chatwoot-botones/ia-continua';
import { LINEA_SIN_IA } from '../src/modulos/chatwoot-botones/ia-continua';
import { INTERRUPTOR_IA_CONTINUA, opcionesPanelChatwoot } from '../src/modulos/chatwoot-botones/panel-comun';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { PUBLICO } from '../src/nucleo/decoradores';
import { auditoriaDe, crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { agenteFalso, chatwootFalso, levantarPanel, SESION_ADMIN, SESION_AGENTE, SESION_OTRA_CUENTA, TOKEN_AGENTE, type AgenteFalso, type ChatwootFalso } from './apoyo-panel-chatwoot';

/**
 * «La IA continúa»: `GET/POST /api/chatwoot-botones/ia-continua`, el botón de la caja de respuesta de
 * Chatwoot (`frontend-crm/public/chatwoot/botones-ia.js`) que pide al agente que retome la conversación.
 *
 * Lo que se fija (cada regla, una prueba que falla si se quita):
 * - apagado por defecto (`CRM_IA_CONTINUA`): el botón no aparece y el POST da 404 sin tocar nada;
 * - la sesión es la de Chatwoot (sin ella, 401) y el permiso también: una asesora solo sobre las conversaciones que
 *   Chatwoot le deja ver (si no, 403), y el agente no se entera;
 * - con la IA apagada en la línea (bandeja sin Agent Bot), 409: la conversación no se deja en `pending` sin nadie;
 * en una línea sin IA (fuera de `CRM_BANDEJAS_IA`), 409 aunque la bandeja tenga el bot;
 * - quién pulsó lo dice Chatwoot, nunca el navegador; el agente recibe el token de servicio;
 * - la traza en el CRM: auditoría `ia_continua_desde_chatwoot` con el usuario de Chatwoot, la conversación y el resultado;
 * - un fallo del agente es un 502 con su motivo.
 */

let pg: PGlite;
let chatwoot: ChatwootFalso;
let agente: AgenteFalso;
let app: INestApplication;
let base = '';
let cuentaId = '';

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  chatwoot = await chatwootFalso();
  agente = await agenteFalso();
  ({ app, base } = await levantarPanel(pg, chatwoot, agente));
});

after(async () => {
  await app.close();
  await chatwoot.cerrar();
  await agente.cerrar();
  await pg.close();
});

beforeEach(() => {
  olvidarSesionesChatwoot();
  chatwoot.peticiones.length = 0;
  chatwoot.convs = [
    { id: 42, inbox_id: 4, status: 'open', telefono: '+570000000042' },
    { id: 77, inbox_id: 5, status: 'open', telefono: '+570000000077' },
  ];
  chatwoot.bots = new Set([4, 5]);
  agente.pedidos.length = 0;
  agente.respuesta = { codigo: 200, cuerpo: { conversacion: '42', resultado: 'respondera', mensaje: 'La IA atiende ya el último mensaje del cliente.' } };
});

const pedir = (metodo: string, cabeceras: Record<string, string> = {}, cuerpo?: unknown, url = base) =>
  fetch(`${url}/api/chatwoot-botones/ia-continua`, {
    method: metodo,
    headers: { 'Content-Type': 'application/json', ...cabeceras },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });

describe('«La IA continúa» · CRM', () => {
  it('las rutas son públicas para la guardia del CRM (la sesión es la de Chatwoot) y están registradas en AppModule', () => {
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorIaContinua.prototype.estado), true);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorIaContinua.prototype.continuar), true);
    const controladores = Reflect.getMetadata('controllers', AppModule) as unknown[];
    assert.ok(controladores.includes(ControladorIaContinua));
  });

  it('CRM_IA_CONTINUA: solo «encendido» enciende; por defecto, apagado', () => {
    assert.equal(opcionesPanelChatwoot(null, {}).iaContinua, false);
    assert.equal(opcionesPanelChatwoot(null, { [INTERRUPTOR_IA_CONTINUA]: 'si' }).iaContinua, false);
    assert.equal(opcionesPanelChatwoot(null, { [INTERRUPTOR_IA_CONTINUA]: ' Encendido ' }).iaContinua, true);
  });

  it('apagado: el GET dice {activo:false} y el POST da 404 sin preguntar nada a Chatwoot ni al agente', async () => {
    const apagado = await levantarPanel(pg, chatwoot, agente, { iaContinua: false });
    try {
      assert.deepEqual(await (await pedir('GET', {}, undefined, apagado.base)).json(), { activo: false });
      const r = await pedir('POST', SESION_AGENTE, { conversacion: 42 }, apagado.base);
      assert.equal(r.status, 404);
      assert.deepEqual(chatwoot.peticiones, []);
      assert.equal(agente.pedidos.length, 0);
    } finally {
      await apagado.app.close();
    }
  });

  it('encendido: el GET dice {activo:true}', async () => {
    assert.deepEqual(await (await pedir('GET')).json(), { activo: true });
  });

  it('sin sesión, con una que Chatwoot rechaza o de otra cuenta: 401 y el agente no se entera', async () => {
    for (const cab of [{}, { 'X-Cw-Access-Token': 'tok-falso', 'X-Cw-Client': 'c', 'X-Cw-Uid': 'u@ejemplo.invalid' }, SESION_OTRA_CUENTA]) {
      const r = await pedir('POST', cab, { conversacion: 42 });
      assert.equal(r.status, 401, JSON.stringify(cab));
    }
    assert.equal(agente.pedidos.length, 0);
  });

  it('una conversación que Chatwoot no le deja ver (otra bandeja): 403 y el agente no se entera', async () => {
    const r = await pedir('POST', SESION_AGENTE, { conversacion: 77 });
    assert.equal(r.status, 403);
    assert.equal(agente.pedidos.length, 0);
    // El administrador sí la ve.
    assert.equal((await pedir('POST', SESION_ADMIN, { conversacion: 77 })).status, 200);
  });

  it('una conversación que no es un número: 422, sin ir a Chatwoot por ella', async () => {
    const r = await pedir('POST', SESION_AGENTE, { conversacion: '42/../1' });
    assert.equal(r.status, 422);
    assert.ok(!chatwoot.peticiones.some((p) => p.includes('/conversations/')));
  });

  it('con la IA apagada en la línea (bandeja sin Agent Bot): 409 y no se le pide nada al agente', async () => {
    chatwoot.bots = new Set([5]);
    const r = await pedir('POST', SESION_AGENTE, { conversacion: 42 });
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as { mensaje: string }).mensaje, /apagada en toda esta línea/);
    assert.equal(agente.pedidos.length, 0);
  });

  it('CRM_BANDEJAS_IA: sin ella no se restringe; «5,6» deja fuera la 4; mal escrita, ninguna', () => {
    assert.equal(opcionesPanelChatwoot(null, {}).bandejasIa, undefined);
    assert.deepEqual([...opcionesPanelChatwoot(null, { CRM_BANDEJAS_IA: '6, 5' }).bandejasIa!], [5, 6]);
    assert.deepEqual([...opcionesPanelChatwoot(null, { CRM_BANDEJAS_IA: 'cuatro' }).bandejasIa!], []);
  });

  it('una línea sin IA (la línea A fuera de CRM_BANDEJAS_IA): 409 «solo asesoras», aunque tenga el bot, sin preguntar al agente', async () => {
    const solo = await levantarPanel(pg, chatwoot, agente, { bandejasIa: new Set([5, 6]) });
    try {
      const r = await pedir('POST', SESION_ADMIN, { conversacion: 42 }, solo.base);
      assert.equal(r.status, 409);
      assert.equal(((await r.json()) as { mensaje: string }).mensaje, LINEA_SIN_IA);
      assert.equal(agente.pedidos.length, 0);
      assert.ok(!chatwoot.peticiones.some((p) => p.includes('/agent_bot')), 'ni se pregunta por el bot');
      // La 5 (pruebas) sí tiene IA.
      assert.equal((await pedir('POST', SESION_ADMIN, { conversacion: 77 }, solo.base)).status, 200);
      assert.equal(agente.pedidos.length, 1);
    } finally {
      await solo.app.close();
    }
  });

  it('ok: el agente recibe el token de servicio y quién pulsó SEGÚN CHATWOOT (lo que mande el navegador se ignora)', async () => {
    const r = await pedir('POST', SESION_AGENTE, { conversacion: 42, quien: { chatwootUsuarioId: 1, nombre: 'Suplantada' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { conversacion: '42', resultado: 'respondera', mensaje: 'La IA atiende ya el último mensaje del cliente.' });
    assert.equal(agente.pedidos.length, 1);
    assert.equal(agente.pedidos[0]!.autorizacion, `Bearer ${TOKEN_AGENTE}`);
    assert.deepEqual(agente.pedidos[0]!.cuerpo, { conversacion: '42', quien: { chatwootUsuarioId: 9, nombre: 'Asesora [EJEMPLO]' } });
  });

  it('deja la traza en la auditoría del CRM: usuario de Chatwoot, conversación y resultado (sin nombres)', async () => {
    agente.respuesta = { codigo: 200, cuerpo: { conversacion: '42', resultado: 'sin_pendientes', mensaje: 'No hay mensajes sin responder.' } };
    await pedir('POST', SESION_AGENTE, { conversacion: 42 });
    const filas = await auditoriaDe(pg, 'ia_continua_desde_chatwoot');
    const ultima = filas.at(-1)!;
    assert.deepEqual(ultima.despues, { chatwootConversacionId: 42, chatwootUsuarioId: 9, resultado: 'sin_pendientes' });
    assert.equal(ultima.actor_id, null);
    const cuenta = await pg.query<{ cuenta_id: string }>(`SELECT cuenta_id FROM auditoria WHERE accion = 'ia_continua_desde_chatwoot' LIMIT 1`);
    assert.equal(cuenta.rows[0]!.cuenta_id, cuentaId);
  });

  it('si el agente falla (502) o rechaza el token (401): 502 con el motivo, sin auditoría de un resultado', async () => {
    const antes = (await auditoriaDe(pg, 'ia_continua_desde_chatwoot')).length;
    agente.respuesta = { codigo: 502, cuerpo: { message: 'No se pudo: Chatwoot dejó la conversación en «open»' } };
    let r = await pedir('POST', SESION_AGENTE, { conversacion: 42 });
    assert.equal(r.status, 502);
    assert.match(((await r.json()) as { mensaje: string }).mensaje, /Chatwoot dejó la conversación/);
    agente.respuesta = { codigo: 200, cuerpo: { resultado: 'inventado', mensaje: 'x' } };
    r = await pedir('POST', SESION_AGENTE, { conversacion: 42 });
    assert.equal(r.status, 502, 'una respuesta que no es del contrato no se da por buena');
    assert.equal((await auditoriaDe(pg, 'ia_continua_desde_chatwoot')).length, antes);
  });
});
