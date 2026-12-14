import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import type { PipelineVista } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import type { ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { corsConBotonesIa, PREFIJO_BOTONES_IA } from '../src/modulos/chatwoot-botones/cors';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { CasosEquiposPipeline } from '../src/modulos/pipeline-asesoras/casos-equipos-pipeline';
import { CasosPipelineAsesoras, type MiradaChatwoot } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { PersonaDeConversacion } from '../src/modulos/pipeline-asesoras/persona-de-conversacion';
import { CONTROLADORES_PIPELINE_CHATWOOT, PROVEEDORES_PIPELINE_CHATWOOT } from '../src/modulos/pipeline-chatwoot';
import { ConversacionesDePersonas } from '../src/modulos/pipeline-chatwoot/conversaciones-de-personas';
import { ControladorPipelineChatwoot } from '../src/modulos/pipeline-chatwoot/controlador-pipeline-chatwoot';
import { EquiposDeChatwoot } from '../src/modulos/pipeline-chatwoot/equipos-chatwoot';
import {
  OPCIONES_PIPELINE_CHATWOOT,
  leerEquiposPorArea,
  opcionesPipelineChatwoot,
  pipelineChatwootEncendido,
  type OpcionesPipelineChatwoot,
} from '../src/modulos/pipeline-chatwoot/opciones';
import { AVISO_SIN_EQUIPOS, ServicioPipelineChatwoot } from '../src/modulos/pipeline-chatwoot/servicio-pipeline-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import type { Contexto } from '../src/nucleo/contexto';
import { PUBLICO } from '../src/nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { olvidarDecisionesNegocio } from '../src/modulos/interruptores/estado';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Pipeline» en el menú de Conversaciones de Chatwoot.
 *
 * Contra PostgreSQL real (PGlite, migrador real) y un Chatwoot HTTP falso en 127.0.0.1 (ninguna
 * prueba sale a la red). Lo que se fija:
 * - quién ve qué con la sesión de CHATWOOT: un administrador de Chatwoot ve todos los pipelines; un
 *   agente, los activos de las áreas que CRM_PIPELINE_CHATWOOT_EQUIPOS une a SUS equipos de Chatwoot
 *   (leídos en Chatwoot por el servidor) y nunca uno restringido a equipos del CRM;
 * - mover: las reglas del panel (pipeline visible, no sacar a nadie de uno que no se ve, choque 409,
 *   idempotente), con historial «chatwoot» y auditoría a nombre del usuario de Chatwoot (sin nombre);
 * - la lectura del tablero deja auditoría; cada tarjeta lleva su conversación de Chatwoot, decidida
 *   en el servidor con lo que el CRM ya leyó;
 * - sesión: sin ella, rechazada o de otra cuenta, 401; Chatwoot caído, 502; apagado, nada (ni
 *   siquiera se pregunta a Chatwoot);
 * - CORS solo para el origen de Chatwoot (el prefijo de ) y registro en AppModule.
 * Datos inventados ([EJEMPLO], .invalid).
 */

const TOKEN_CRM = 'token-admin-crm-de-prueba-0123456789';
const CHAT = 'https://chat.ejemplo.invalid';
const CRM = 'https://crm.ejemplo.invalid';
const SESION_ADMIN = { 'X-Cw-Access-Token': 'tok-admin', 'X-Cw-Client': 'cli-a', 'X-Cw-Uid': 'admin@ejemplo.invalid' };
const SESION_ASESORA = { 'X-Cw-Access-Token': 'tok-asesora', 'X-Cw-Client': 'cli-b', 'X-Cw-Uid': 'asesora@ejemplo.invalid' };
const SESION_SIN_EQUIPO = { 'X-Cw-Access-Token': 'tok-sin-equipo', 'X-Cw-Client': 'cli-c', 'X-Cw-Uid': 'otra@ejemplo.invalid' };
const SESION_OTRA_CUENTA = { 'X-Cw-Access-Token': 'tok-otra-cuenta', 'X-Cw-Client': 'cli-d', 'X-Cw-Uid': 'x@ejemplo.invalid' };

let pg: PGlite;
/** La cuenta del negocio: la activa más antigua (la primera que se crea). */
let cuentaNegocio = '';

let chatwoot: Server;
let urlChatwoot = '';
let peticiones: string[] = [];
let falla: { perfil?: number; equipos?: number } = {};
let miembros: Record<string, number[]> = {};

function responder(res: ServerResponse, datos: unknown, codigo = 200): void {
  res.writeHead(codigo, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(datos));
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaNegocio = await crearCuenta(pg);
  chatwoot = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    peticiones.push(`${req.method} ${url.pathname}`);
    if (url.pathname === '/api/v1/profile') {
      if (falla.perfil) return responder(res, { error: 'caído' }, falla.perfil);
      const t = req.headers['access-token'];
      if (!req.headers.client || !req.headers.uid) return responder(res, { errors: ['no'] }, 401);
      if (t === 'tok-admin') return responder(res, { id: 7, available_name: 'Admin [EJEMPLO]', accounts: [{ id: 1, role: 'administrator' }] });
      if (t === 'tok-asesora') return responder(res, { id: 13, available_name: 'Asesora [EJEMPLO]', accounts: [{ id: 1, role: 'agent' }] });
      if (t === 'tok-sin-equipo') return responder(res, { id: 14, available_name: 'Otra [EJEMPLO]', accounts: [{ id: 1, role: 'agent' }] });
      if (t === 'tok-otra-cuenta') return responder(res, { id: 30, accounts: [{ id: 2, role: 'administrator' }] });
      return responder(res, { errors: ['Invalid'] }, 401);
    }
    if (req.headers['api-access-token'] !== TOKEN_CRM) return responder(res, { error: 'Invalid Access Token' }, 401);
    const m = /^\/api\/v1\/accounts\/1\/teams\/(\d+)\/team_members$/.exec(url.pathname);
    if (m && req.method === 'GET') {
      if (falla.equipos) return responder(res, { error: 'caído' }, falla.equipos);
      const lista = miembros[m[1]!];
      if (!lista) return responder(res, { error: 'no existe' }, 404);
      return responder(res, lista.map((id) => ({ id, name: `Agente ${id} [EJEMPLO]`, role: 'agent' })));
    }
    return responder(res, { error: 'no existe' }, 404);
  });
  await new Promise<void>((listo) => chatwoot.listen(0, '127.0.0.1', () => listo()));
  urlChatwoot = `http://127.0.0.1:${(chatwoot.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((listo) => chatwoot.close(() => listo()));
  await pg.close();
});

beforeEach(() => {
  olvidarSesionesChatwoot();
  peticiones = [];
  falla = {};
  // Equipo 1 de Chatwoot = contact center (la asesora 13 está); el 5 existe y está vacío; el 9 no existe.
  miembros = { '1': [13, 15], '5': [] };
});

//****  Apoyo  ****//

function montarCasos() {
  const db = baseConTransaccion(pg);
  const auditor = new Auditor(db as never);
  const personas = new PersonaDeConversacion(db as never, { hash: (t: string) => `h:${t}` } as never, {} as never);
  return {
    db,
    casos: new CasosPipelineAsesoras(db as never, cifradorTransparente as never, auditor, personas),
    equipos: new CasosEquiposPipeline(db as never, auditor),
  };
}

async function pipelineCon(casos: CasosPipelineAsesoras, ctx: Contexto, datos: { nombre: string; equipo: string; tipo: 'lead' | 'cliente' }, etapas: string[]): Promise<PipelineVista> {
  let vista = await casos.crearPipeline(ctx, { nombre: datos.nombre, equipo: datos.equipo, tipoPersona: datos.tipo });
  for (const etapa of etapas) vista = await casos.crearEtapa(ctx, vista.id, { nombre: etapa });
  return vista;
}

const etapaDe = (v: PipelineVista, nombre: string) => v.etapas.find((e) => e.nombre === nombre)!.id;

const ADMIN_CW: MiradaChatwoot = { usuarioId: 7, administrador: true, areas: [] };
const ASESORA_CC: MiradaChatwoot = { usuarioId: 13, administrador: false, areas: ['contact_center'] };
const SIN_AREAS: MiradaChatwoot = { usuarioId: 14, administrador: false, areas: [] };

/**
 * Una cuenta con: contact center (leads, sin equipos del CRM), marketing (leads), contact center
 * restringido a un equipo del CRM, uno de clientes desactivado; y dos leads en contact center.
 */
async function escenario(cuentaId?: string) {
  const cuenta = cuentaId ?? (await crearCuenta(pg));
  const m = montarCasos();
  const admin = contextoDe(cuenta, await crearUsuario(pg, cuenta, 'Administración', ['ADMIN']));
  const sufijo = randomUUID().slice(0, 6);
  const cc = await pipelineCon(m.casos, admin, { nombre: `Contact center ${sufijo}`, equipo: 'contact_center', tipo: 'lead' }, ['Asesoría', 'Compra efectiva', 'Seguimiento']);
  const mk = await pipelineCon(m.casos, admin, { nombre: `Marketing ${sufijo} [EJEMPLO]`, equipo: 'marketing', tipo: 'lead' }, ['Nuevo']);
  const restringido = await pipelineCon(m.casos, admin, { nombre: `CC restringido ${sufijo} [EJEMPLO]`, equipo: 'contact_center', tipo: 'lead' }, ['R1']);
  const equipoCrm = await m.equipos.crearEquipo(admin, { nombre: `Equipo CRM ${sufijo} [EJEMPLO]`, area: 'contact_center' });
  await m.equipos.fijarAcceso(admin, restringido.id, { equipos: [equipoCrm.id] });
  const clientes = await pipelineCon(m.casos, admin, { nombre: `Recepción ${sufijo} [EJEMPLO]`, equipo: 'recepcion', tipo: 'cliente' }, ['Llegada']);
  await m.casos.editarPipeline(admin, clientes.id, { activo: false });
  const lead1 = await crearLead(pg, cuenta);
  const lead2 = await crearLead(pg, cuenta);
  await pg.query(`INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel) VALUES ($1, $2, 20, 'frio')`, [lead1, cuenta]);
  await m.casos.mover(admin, cc.id, { persona: { tipo: 'lead', id: lead1 }, etapaId: etapaDe(cc, 'Asesoría') });
  await m.casos.mover(admin, cc.id, { persona: { tipo: 'lead', id: lead2 }, etapaId: etapaDe(cc, 'Asesoría') });
  return { cuentaId: cuenta, ...m, admin, cc, mk, restringido, clientes, lead1, lead2 };
}

async function posicion(leadId: string) {
  const r = await pg.query<{ pipeline_id: string; etapa_id: string }>(`SELECT pipeline_id, etapa_id FROM pipeline_posiciones WHERE lead_id = $1`, [leadId]);
  return r.rows[0] ?? null;
}

async function auditoriaDeRecurso(accion: string, recursoId: string) {
  return (await auditoriaDe(pg, accion)).filter((a) => a.recurso_id === recursoId);
}

//*****************************************************************//
//****  Opciones                                                ****//
//*****************************************************************//

describe('opciones del entorno', () => {
  it('CRM_PIPELINE_CHATWOOT: solo «encendido» enciende (apagado por defecto)', () => {
    assert.equal(pipelineChatwootEncendido({}), false);
    assert.equal(pipelineChatwootEncendido({ CRM_PIPELINE_CHATWOOT: '' }), false);
    assert.equal(pipelineChatwootEncendido({ CRM_PIPELINE_CHATWOOT: 'apagado' }), false);
    assert.equal(pipelineChatwootEncendido({ CRM_PIPELINE_CHATWOOT: 'si' }), false);
    assert.equal(pipelineChatwootEncendido({ CRM_PIPELINE_CHATWOOT: ' Encendido ' }), true);
  });

  it('CRM_PIPELINE_CHATWOOT_EQUIPOS: «área=equipo» separadas por comas; un área con varios equipos; repetidas, una vez', () => {
    assert.deepEqual(leerEquiposPorArea(''), []);
    assert.deepEqual(leerEquiposPorArea(undefined), []);
    assert.deepEqual(leerEquiposPorArea(' contact_center = 1 , recepcion=5,contact_center=2,contact_center=1'), [
      { area: 'contact_center', equipo: 1 },
      { area: 'recepcion', equipo: 5 },
      { area: 'contact_center', equipo: 2 },
    ]);
    assert.throws(() => leerEquiposPorArea('ventas=1'), /CRM_PIPELINE_CHATWOOT_EQUIPOS: «ventas=1»/);
    assert.throws(() => leerEquiposPorArea('contact_center=0'), /no es «área=equipo»/);
    assert.throws(() => leerEquiposPorArea('contact_center:1'), /no es «área=equipo»/);
  });

  it('una variable mal escrita no tumba el CRM: queda sin equipos y lo avisa', () => {
    const avisos: string[] = [];
    const o = opcionesPipelineChatwoot({ url: urlChatwoot, token: TOKEN_CRM, cuentaId: '1' } as never, { CRM_PIPELINE_CHATWOOT: 'encendido', CRM_PIPELINE_CHATWOOT_EQUIPOS: 'contact_center=x' }, (m) => avisos.push(m));
    assert.equal(o.encendido, true);
    assert.deepEqual(o.equipos, []);
    assert.equal(avisos.length, 1);
    assert.match(avisos[0]!, /no ven ningún pipeline/);
    assert.equal(opcionesPipelineChatwoot(null, {}).cuenta, null);
  });

  it('.env.example trae las dos variables, en manos del negocio (sin decisión, apagado) y sin equipos', () => {
    const texto = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match(texto, /^CRM_PIPELINE_CHATWOOT=panel$/m);
    assert.match(texto, /^CRM_PIPELINE_CHATWOOT_EQUIPOS=$/m);
    olvidarDecisionesNegocio();
    assert.equal(pipelineChatwootEncendido({ CRM_PIPELINE_CHATWOOT: /^CRM_PIPELINE_CHATWOOT=(.*)$/m.exec(texto)![1] }), false);
  });
});

//*****************************************************************//
//****  Casos: quién ve qué y mover                             ****//
//*****************************************************************//

describe('casos (ver y mover desde Chatwoot)', () => {
  it('administración de Chatwoot ve todos (también el desactivado y el restringido); la asesora, los activos de su área sin equipos del CRM', async () => {
    const e = await escenario();
    const nombres = (l: PipelineVista[]) => l.map((p) => p.id).sort();
    assert.deepEqual(nombres(await e.casos.listarDesdeChatwoot(e.cuentaId, ADMIN_CW)), [e.cc.id, e.mk.id, e.restringido.id, e.clientes.id].sort());
    assert.deepEqual(nombres(await e.casos.listarDesdeChatwoot(e.cuentaId, ASESORA_CC)), [e.cc.id]);
    assert.deepEqual(await e.casos.listarDesdeChatwoot(e.cuentaId, SIN_AREAS), []);
    const conMarketing = await e.casos.listarDesdeChatwoot(e.cuentaId, { usuarioId: 13, administrador: false, areas: ['contact_center', 'marketing'] });
    assert.deepEqual(nombres(conMarketing), [e.cc.id, e.mk.id].sort());
    // Las etapas vienen con el pipeline, en su orden.
    assert.deepEqual((await e.casos.listarDesdeChatwoot(e.cuentaId, ASESORA_CC))[0]!.etapas.map((x) => x.nombre), ['Asesoría', 'Compra efectiva', 'Seguimiento']);
  });

  it('tablero: columnas con las tarjetas y la temperatura; un pipeline que no ve es 404; la lectura queda auditada', async () => {
    const e = await escenario();
    const t = await e.casos.tableroDesdeChatwoot(e.cuentaId, e.cc.id, ASESORA_CC);
    assert.deepEqual(t.columnas.map((c) => [c.etapa.nombre, c.total]), [['Asesoría', 2], ['Compra efectiva', 0], ['Seguimiento', 0]]);
    const tarjeta = t.columnas[0]!.personas.find((p) => p.id === e.lead1)!;
    assert.equal(tarjeta.temperatura, 'frio');
    assert.equal(tarjeta.nombre, 'Lead Prueba');
    assert.equal(tarjeta.rutaCrm, `/panel/leads?ficha=${e.lead1}`);
    await assert.rejects(e.casos.tableroDesdeChatwoot(e.cuentaId, e.mk.id, ASESORA_CC), ErrorNoEncontrado);
    await assert.rejects(e.casos.tableroDesdeChatwoot(e.cuentaId, e.restringido.id, ASESORA_CC), ErrorNoEncontrado);
    await assert.rejects(e.casos.tableroDesdeChatwoot(e.cuentaId, e.cc.id, SIN_AREAS), ErrorNoEncontrado);
    assert.equal((await e.casos.tableroDesdeChatwoot(e.cuentaId, e.restringido.id, ADMIN_CW)).pipeline.id, e.restringido.id);
    // De otra cuenta: 404 aunque sea administración.
    const otra = await escenario();
    await assert.rejects(e.casos.tableroDesdeChatwoot(e.cuentaId, otra.cc.id, ADMIN_CW), ErrorNoEncontrado);
    const lecturas = await auditoriaDeRecurso('pipeline_chatwoot_menu_leido', e.cc.id);
    assert.equal(lecturas.length, 1);
    assert.equal(lecturas[0]!.actor_id, null);
    assert.deepEqual(lecturas[0]!.despues, { chatwootUsuarioId: 13, chatwootAdministrador: false, personas: 2 });
  });

  it('mover: la asesora lleva una tarjeta a otra etapa; historial «chatwoot» sin usuario del CRM y auditoría con su id de Chatwoot', async () => {
    const e = await escenario();
    const conversaciones: unknown[] = [];
    const hecho = await e.casos.moverDesdeChatwootMenu(
      e.cuentaId,
      e.cc.id,
      { persona: { tipo: 'lead', id: e.lead1 }, etapaId: etapaDe(e.cc, 'Compra efectiva'), desdeEtapaId: etapaDe(e.cc, 'Asesoría') },
      ASESORA_CC,
      async (p) => {
        conversaciones.push(p);
        return 42;
      },
    );
    assert.equal(hecho.cambio, true);
    assert.deepEqual(await posicion(e.lead1), { pipeline_id: e.cc.id, etapa_id: etapaDe(e.cc, 'Compra efectiva') });
    assert.deepEqual(conversaciones, [{ tipo: 'lead', id: e.lead1 }], 'la conversación la decide el servidor para la persona movida');
    const mov = await pg.query<{ origen: string; movido_por: string | null; etapa_origen_nombre: string; etapa_destino_nombre: string }>(
      `SELECT origen, movido_por, etapa_origen_nombre, etapa_destino_nombre FROM pipeline_movimientos WHERE lead_id = $1 ORDER BY movido_en DESC LIMIT 1`,
      [e.lead1],
    );
    assert.deepEqual(mov.rows[0], { origen: 'chatwoot', movido_por: null, etapa_origen_nombre: 'Asesoría', etapa_destino_nombre: 'Compra efectiva' });
    const auditoria = await auditoriaDeRecurso('pipeline_persona_movida', e.lead1);
    const ultima = auditoria[auditoria.length - 1]!;
    assert.equal(ultima.actor_id, null);
    assert.deepEqual(ultima.antes, { pipelineId: e.cc.id, etapaId: etapaDe(e.cc, 'Asesoría') });
    assert.deepEqual(ultima.despues, {
      pipelineId: e.cc.id,
      etapaId: etapaDe(e.cc, 'Compra efectiva'),
      origen: 'chatwoot',
      vista: 'menu_chatwoot',
      chatwootUsuarioId: 13,
      chatwootAdministrador: false,
    });
    assert.ok(!JSON.stringify(ultima.despues).includes('Asesora'), 'sin el nombre de quien movió');
  });

  it('mover: misma etapa no deja historia; etapa de origen distinta (otra persona la movió) es 409', async () => {
    const e = await escenario();
    const asesoria = etapaDe(e.cc, 'Asesoría');
    const antes = (await auditoriaDeRecurso('pipeline_persona_movida', e.lead2)).length;
    const igual = await e.casos.moverDesdeChatwootMenu(e.cuentaId, e.cc.id, { persona: { tipo: 'lead', id: e.lead2 }, etapaId: asesoria }, ASESORA_CC);
    assert.equal(igual.cambio, false);
    assert.equal((await auditoriaDeRecurso('pipeline_persona_movida', e.lead2)).length, antes);
    await assert.rejects(
      e.casos.moverDesdeChatwootMenu(
        e.cuentaId,
        e.cc.id,
        { persona: { tipo: 'lead', id: e.lead2 }, etapaId: etapaDe(e.cc, 'Seguimiento'), desdeEtapaId: etapaDe(e.cc, 'Compra efectiva') },
        ASESORA_CC,
      ),
      ErrorConflicto,
    );
    assert.deepEqual(await posicion(e.lead2), { pipeline_id: e.cc.id, etapa_id: asesoria });
  });

  it('mover: a un pipeline que no ve, 404; sacar a alguien de uno que no ve, 403; administración sí puede', async () => {
    const e = await escenario();
    await assert.rejects(
      e.casos.moverDesdeChatwootMenu(e.cuentaId, e.mk.id, { persona: { tipo: 'lead', id: e.lead1 }, etapaId: etapaDe(e.mk, 'Nuevo') }, ASESORA_CC),
      ErrorNoEncontrado,
    );
    // Administración la lleva a marketing (traslado, v-07)…
    const traslado = await e.casos.moverDesdeChatwootMenu(e.cuentaId, e.mk.id, { persona: { tipo: 'lead', id: e.lead1 }, etapaId: etapaDe(e.mk, 'Nuevo') }, ADMIN_CW);
    assert.equal(traslado.pipelineAnteriorId, e.cc.id);
    // …y la asesora de contact center ya no la puede sacar de allí.
    await assert.rejects(
      e.casos.moverDesdeChatwootMenu(e.cuentaId, e.cc.id, { persona: { tipo: 'lead', id: e.lead1 }, etapaId: etapaDe(e.cc, 'Asesoría') }, ASESORA_CC),
      ErrorProhibido,
    );
    assert.deepEqual(await posicion(e.lead1), { pipeline_id: e.mk.id, etapa_id: etapaDe(e.mk, 'Nuevo') });
    // Tampoco del restringido a un equipo del CRM.
    await e.casos.moverDesdeChatwootMenu(e.cuentaId, e.restringido.id, { persona: { tipo: 'lead', id: e.lead2 }, etapaId: etapaDe(e.restringido, 'R1') }, ADMIN_CW);
    await assert.rejects(
      e.casos.moverDesdeChatwootMenu(e.cuentaId, e.cc.id, { persona: { tipo: 'lead', id: e.lead2 }, etapaId: etapaDe(e.cc, 'Asesoría') }, ASESORA_CC),
      ErrorProhibido,
    );
    const traslados = await auditoriaDeRecurso('pipeline_persona_movida', e.lead1);
    assert.equal(traslados[traslados.length - 1]!.despues.tipo, 'cambio_de_pipeline');
    assert.equal(traslados[traslados.length - 1]!.despues.chatwootAdministrador, true);
  });

  it('mover: las reglas del panel siguen (desactivado, tipo de persona distinto, persona de otra cuenta)', async () => {
    const e = await escenario();
    const cliente = await crearCliente(pg, e.cuentaId);
    await assert.rejects(
      e.casos.moverDesdeChatwootMenu(e.cuentaId, e.clientes.id, { persona: { tipo: 'cliente', id: cliente }, etapaId: etapaDe(e.clientes, 'Llegada') }, ADMIN_CW),
      /desactivado/,
    );
    await assert.rejects(
      e.casos.moverDesdeChatwootMenu(e.cuentaId, e.cc.id, { persona: { tipo: 'cliente', id: cliente }, etapaId: etapaDe(e.cc, 'Asesoría') }, ADMIN_CW),
      /un cliente no entra/,
    );
    const otra = await escenario();
    await assert.rejects(
      e.casos.moverDesdeChatwootMenu(e.cuentaId, e.cc.id, { persona: { tipo: 'lead', id: otra.lead1 }, etapaId: etapaDe(e.cc, 'Asesoría') }, ADMIN_CW),
      ErrorNoEncontrado,
    );
  });
});

//*****************************************************************//
//****  La conversación de cada tarjeta                         ****//
//*****************************************************************//

function conversacion(id: number, datos: Partial<ConversacionDerivada>): ConversacionDerivada {
  return { id, bandejaId: 4, ultimaActividad: 1_000, identidadHash: null, ficha: null, ...datos } as ConversacionDerivada;
}

describe('la conversación de Chatwoot de cada tarjeta', () => {
  it('por el teléfono (hash), por la ficha del agente, la más reciente; un cliente también por el lead que se convirtió', async () => {
    const cuenta = await crearCuenta(pg);
    const cliente = await crearCliente(pg, cuenta);
    const leadConvertido = await crearLead(pg, cuenta, cliente);
    const lead = await crearLead(pg, cuenta);
    const leadSinNada = await crearLead(pg, cuenta);
    const hash = async (tabla: string, id: string) => (await pg.query<{ h: string }>(`SELECT telefono_hash AS h FROM ${tabla} WHERE id = $1`, [id])).rows[0]!.h;
    const hashes = { lead: await hash('leads', lead), convertido: await hash('leads', leadConvertido) };
    const fuente = {
      todas: () => [
        conversacion(10, { identidadHash: hashes.lead, ultimaActividad: 100 }),
        conversacion(11, { identidadHash: hashes.lead, ultimaActividad: 300 }),
        conversacion(12, { ficha: { tipo: 'lead', id: lead }, ultimaActividad: 200 }),
        conversacion(20, { identidadHash: hashes.convertido, ultimaActividad: 50 }),
        conversacion(30, { identidadHash: 'otro-hash', ultimaActividad: 999 }),
      ],
    };
    const c = new ConversacionesDePersonas(baseConTransaccion(pg) as never, fuente);
    const r = await c.deTarjetas(cuenta, [
      { tipo: 'lead', id: lead },
      { tipo: 'cliente', id: cliente },
      { tipo: 'lead', id: leadSinNada },
    ]);
    assert.equal(r.get(`lead:${lead}`), 11);
    assert.equal(r.get(`cliente:${cliente}`), 20);
    assert.equal(r.has(`lead:${leadSinNada}`), false);
    // El teléfono se busca en la cuenta: desde otra, solo cuenta la ficha (que nombra el id) y no la 11, más reciente.
    const otra = await crearCuenta(pg);
    assert.equal((await c.deTarjetas(otra, [{ tipo: 'lead', id: lead }])).get(`lead:${lead}`), 12);
  });

  it('sin conversaciones leídas (CRM_LEER_CHATWOOT apagado) no consulta la base y no da ninguna', async () => {
    let consultas = 0;
    const c = new ConversacionesDePersonas({ query: async () => { consultas++; return { rows: [], rowCount: 0 }; } } as never, { todas: () => [] });
    assert.equal((await c.deTarjetas(cuentaNegocio, [{ tipo: 'lead', id: randomUUID() }])).size, 0);
    assert.equal(consultas, 0);
  });
});

//*****************************************************************//
//****  Equipos de Chatwoot                                     ****//
//*****************************************************************//

describe('equipos de Chatwoot', () => {
  it('lee los miembros con el token del CRM, un minuto en memoria; un equipo que no existe no abre nada; Chatwoot caído lanza', async () => {
    let ahora = 1_000;
    const e = new EquiposDeChatwoot({ baseUrl: urlChatwoot, accountId: '1', token: TOKEN_CRM }, () => ahora);
    assert.deepEqual([...(await e.deUsuario(13, [1, 5, 9, 1]))], [1]);
    assert.equal(peticiones.filter((p) => p.includes('/team_members')).length, 3);
    miembros['1'] = [15];
    assert.deepEqual([...(await e.deUsuario(13, [1]))], [1], 'dentro del minuto, lo leído');
    ahora += 61_000;
    assert.deepEqual([...(await e.deUsuario(13, [1]))], [], 'pasado el minuto, se vuelve a leer');
    falla.equipos = 500;
    ahora += 61_000;
    await assert.rejects(e.deUsuario(13, [1]), /respondió 500/);
  });
});

//*****************************************************************//
//****  HTTP: sesión de Chatwoot, CORS y rutas                  ****//
//*****************************************************************//

describe('rutas /api/chatwoot-botones/pipeline (servidor)', () => {
  let app: INestApplication;
  let base = '';
  let opciones: OpcionesPipelineChatwoot;
  let conversacionesLeidas: ConversacionDerivada[] = [];
  let e: Awaited<ReturnType<typeof escenario>>;

  before(async () => {
    e = await escenario(cuentaNegocio);
    opciones = {
      encendido: true,
      cuenta: { baseUrl: urlChatwoot, accountId: '1', token: TOKEN_CRM },
      equipos: leerEquiposPorArea('contact_center=1,marketing=5'),
    };
    @Module({
      controllers: CONTROLADORES_PIPELINE_CHATWOOT,
      providers: [
        { provide: OPCIONES_PIPELINE_CHATWOOT, useFactory: () => opciones },
        { provide: BaseDatos, useValue: e.db },
        { provide: CasosPipelineAsesoras, useValue: e.casos },
        { provide: SincronizadorChatwoot, useValue: { todas: () => conversacionesLeidas } },
        ServicioPipelineChatwoot,
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: false });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    app.enableCors(corsConBotonesIa({ origin: [CRM], allowedHeaders: ['Authorization', 'Content-Type', 'X-Cuenta-Id'], exposedHeaders: ['X-Solicitud-Id'] }, CHAT));
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app.close();
  });

  beforeEach(() => {
    opciones.encendido = true;
    conversacionesLeidas = [];
  });

  function pedir(metodo: string, ruta: string, cabeceras: Record<string, string> = {}, cuerpo?: unknown) {
    return fetch(`${base}/api/chatwoot-botones/pipeline${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', ...cabeceras },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
  }

  it('las rutas son públicas para la guardia del CRM (la sesión es la de Chatwoot), cuelgan del prefijo con CORS de Chatwoot y están en AppModule', () => {
    for (const m of ['estado', 'tablero', 'mover'] as const) assert.equal(Reflect.getMetadata(PUBLICO, ControladorPipelineChatwoot.prototype[m]), true, m);
    const ruta = `/api/${Reflect.getMetadata('path', ControladorPipelineChatwoot) as string}/`;
    assert.ok(ruta.startsWith(PREFIJO_BOTONES_IA), `${ruta} bajo ${PREFIJO_BOTONES_IA}`);
    const controladores = Reflect.getMetadata('controllers', AppModule) as unknown[];
    assert.ok(controladores.includes(ControladorPipelineChatwoot));
    const proveedores = Reflect.getMetadata('providers', AppModule) as unknown[];
    for (const p of PROVEEDORES_PIPELINE_CHATWOOT) assert.ok(proveedores.includes(p));
  });

  it('apagado: {activo:false} sin preguntar nada a Chatwoot; tablero y mover, 404', async () => {
    opciones.encendido = false;
    const r = await pedir('GET', '', SESION_ADMIN);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { activo: false });
    assert.equal((await pedir('GET', `/${e.cc.id}/tablero`, SESION_ADMIN)).status, 404);
    assert.equal((await pedir('POST', `/${e.cc.id}/mover`, SESION_ADMIN, {})).status, 404);
    assert.deepEqual(peticiones, []);
  });

  it('sin sesión, con una que Chatwoot rechaza o de otra cuenta: 401; Chatwoot caído: 502', async () => {
    assert.equal((await pedir('GET', '')).status, 401);
    assert.equal((await pedir('GET', '', { ...SESION_ADMIN, 'X-Cw-Access-Token': 'tok-falso' })).status, 401);
    assert.equal((await pedir('GET', '', SESION_OTRA_CUENTA)).status, 401);
    assert.equal((await pedir('GET', `/${e.cc.id}/tablero`, SESION_OTRA_CUENTA)).status, 401);
    assert.equal((await pedir('POST', `/${e.cc.id}/mover`, SESION_OTRA_CUENTA, {})).status, 401);
    falla.perfil = 500;
    olvidarSesionesChatwoot();
    const r = await pedir('GET', '', SESION_ADMIN);
    assert.equal(r.status, 502);
    assert.match((await r.json()).mensaje, /No pudimos comprobar la sesión en Chatwoot/);
  });

  it('administración: todos los pipelines, la cuenta de Chatwoot y no-store; sin pedir equipos', async () => {
    const r = await pedir('GET', '', SESION_ADMIN);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const j = await r.json();
    assert.equal(j.activo, true);
    assert.equal(j.administrador, true);
    assert.equal(j.cuentaChatwoot, 1);
    assert.equal(j.aviso, null);
    assert.deepEqual(j.pipelines.map((p: PipelineVista) => p.id).sort(), [e.cc.id, e.mk.id, e.restringido.id, e.clientes.id].sort());
    assert.equal(peticiones.filter((p) => p.includes('/team_members')).length, 0);
  });

  it('asesora del equipo 1 (contact center): solo ese pipeline; sin equipo: ninguno y el aviso; equipos caídos: 502', async () => {
    const j = await (await pedir('GET', '', SESION_ASESORA)).json();
    assert.equal(j.administrador, false);
    assert.deepEqual(j.pipelines.map((p: PipelineVista) => p.id), [e.cc.id]);
    assert.equal(j.aviso, null);
    const k = await (await pedir('GET', '', SESION_SIN_EQUIPO)).json();
    assert.deepEqual(k.pipelines, []);
    assert.equal(k.aviso, AVISO_SIN_EQUIPOS);
    // Otra instancia del servicio no tiene caché de equipos: el fallo se ve.
    falla.equipos = 500;
    const servicio = new ServicioPipelineChatwoot(opciones, e.db as never, e.casos, { todas: () => [] });
    await assert.rejects(servicio.estado({ 'x-cw-access-token': 'tok-asesora', 'x-cw-client': 'cli-b', 'x-cw-uid': 'asesora@ejemplo.invalid' }), /No pudimos leer tus equipos en Chatwoot/);
  });

  it('tablero: cada tarjeta con su conversación de Chatwoot (o null); un pipeline que la asesora no ve es 404', async () => {
    const hash = (await pg.query<{ h: string }>(`SELECT telefono_hash AS h FROM leads WHERE id = $1`, [e.lead1])).rows[0]!.h;
    conversacionesLeidas = [conversacion(42, { identidadHash: hash, ultimaActividad: 500 })];
    const r = await pedir('GET', `/${e.cc.id}/tablero`, SESION_ASESORA);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const t = await r.json();
    const tarjetas = t.columnas[0].personas as { id: string; conversacion: number | null; temperatura: string | null }[];
    assert.equal(tarjetas.find((p) => p.id === e.lead1)!.conversacion, 42);
    assert.equal(tarjetas.find((p) => p.id === e.lead1)!.temperatura, 'frio');
    assert.equal(tarjetas.find((p) => p.id === e.lead2)!.conversacion, null);
    assert.equal((await pedir('GET', `/${e.mk.id}/tablero`, SESION_SIN_EQUIPO)).status, 404);
    assert.equal((await pedir('GET', `/${e.restringido.id}/tablero`, SESION_ASESORA)).status, 404);
    assert.equal((await pedir('GET', `/no-es-un-id/tablero`, SESION_ADMIN)).status, 404);
  });

  it('mover: 200 con el resultado, queda en la base y en la auditoría a nombre del usuario de Chatwoot; 409 y 404 como el panel', async () => {
    const compra = etapaDe(e.cc, 'Compra efectiva');
    const asesoria = etapaDe(e.cc, 'Asesoría');
    const r = await pedir('POST', `/${e.cc.id}/mover`, SESION_ASESORA, { persona: { tipo: 'lead', id: e.lead2 }, etapaId: compra, desdeEtapaId: asesoria });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.cambio, true);
    assert.equal(j.etapaId, compra);
    assert.deepEqual(await posicion(e.lead2), { pipeline_id: e.cc.id, etapa_id: compra });
    const a = await auditoriaDeRecurso('pipeline_persona_movida', e.lead2);
    assert.equal(a[a.length - 1]!.despues.chatwootUsuarioId, 13);
    const otra = await pedir('POST', `/${e.cc.id}/mover`, SESION_ASESORA, { persona: { tipo: 'lead', id: e.lead2 }, etapaId: asesoria, desdeEtapaId: asesoria });
    assert.equal(otra.status, 409);
    assert.match((await otra.json()).mensaje, /Otra persona movió esta tarjeta/);
    assert.equal((await pedir('POST', `/${e.mk.id}/mover`, SESION_ASESORA, { persona: { tipo: 'lead', id: e.lead2 }, etapaId: etapaDe(e.mk, 'Nuevo') })).status, 404);
    assert.equal((await pedir('POST', `/${e.cc.id}/mover`, SESION_ASESORA, { etapaId: compra })).status, 422);
  });

  it('CORS: el origen de Chatwoot puede llamar con X-Cw-* (sin cookies); otro origen, no', async () => {
    const pre = await fetch(`${base}/api/chatwoot-botones/pipeline/${e.cc.id}/mover`, {
      method: 'OPTIONS',
      headers: { Origin: CHAT, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-cw-access-token,x-cw-client,x-cw-uid' },
    });
    assert.ok(pre.status === 204 || pre.status === 200);
    assert.equal(pre.headers.get('access-control-allow-origin'), CHAT);
    assert.match(pre.headers.get('access-control-allow-headers') ?? '', /X-Cw-Access-Token/);
    assert.equal(pre.headers.get('access-control-allow-credentials'), null);
    const ajeno = await fetch(`${base}/api/chatwoot-botones/pipeline`, { method: 'OPTIONS', headers: { Origin: 'https://otro.ejemplo.invalid', 'Access-Control-Request-Method': 'GET' } });
    assert.equal(ajeno.headers.get('access-control-allow-origin'), null);
  });
});
