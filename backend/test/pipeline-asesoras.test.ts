import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol, METODOS_QUE_ESCRIBEN, PERMISOS, PERMISOS_PIPELINE, esRolSoloLectura, type NombreRol, type PipelineVista } from '../../contratos/src/index';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { ControladorPipelineAsesoras } from '../src/modulos/pipeline-asesoras/controlador-pipeline-asesoras';
import { pipelineEstandar } from '../src/modulos/pipeline-asesoras/pipeline-estandar';
import { LIMITES } from '../src/modulos/pipeline-asesoras/validar-pipeline';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { GuardiaAcceso, permisosEfectivos } from '../src/nucleo/guardia';
import {
  auditoriaDe,
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCuenta,
  crearLead,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, migracionesDelMigrador, migradorSobre, type Migracion } from './apoyo-pglite';

/**
 * Pipeline de las asesoras, contra PostgreSQL real
 * (PGlite) con la migración 029 aplicada y la guardia real.
 *
 * Lo que se fija: la semilla de (provisional hasta); la matriz de
 * permisos (ASESOR mueve pero no administra); mover deja historial y
 * auditoría; borrar una etapa con personas exige destino y las mueve; nada de
 * otra cuenta se ve ni se mueve; un cliente no entra en un pipeline de leads.
 * Lo de Chatwoot está en `pipeline-asesoras-chatwoot.test.ts`.
 */

const ARCHIVO_029 = join(process.cwd(), 'sql', '029_pipeline_asesoras.sql');
const ARCHIVO_030 = join(process.cwd(), 'sql', '030_una_persona_un_pipeline.sql');

/**
 * Las migraciones del migrador y, si aún no figura en su lista, la 029 al
 * final. `migrador.ts` no es de este frente: añadir la línea es la
 * sustitución S-2 (ver la prueba «S-2» abajo, que se activa sola).
 */
async function migracionesCon029(): Promise<Migracion[]> {
  const lista = await migracionesDelMigrador();
  if (!lista.some(m => m.version === '029')) lista.push({ version: '029', sql: readFileSync(ARCHIVO_029, 'utf8') });
  return lista;
}

let pg: PGlite;
let cuentaSembrada: string;

before(async () => {
  pg = await baseNueva();
  const todas = await migracionesCon029();
  await aplicar(pg, todas.filter(m => m.version < '029'));
  // Una cuenta que ya existía antes de la 029, como la del negocio en producción.
  cuentaSembrada = await crearCuenta(pg);
  await aplicar(pg, todas.filter(m => m.version >= '029'));
});

after(async () => {
  await pg.close();
});

const db = () => baseConTransaccion(pg);
/** Chatwoot no se usa en este archivo: si algo lo llama, la prueba falla. */
const sinChatwoot = { resolver: async () => assert.fail('este archivo no consulta Chatwoot') };
const casos = () => new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), sinChatwoot as never);

async function admin(cuentaId: string) {
  const id = await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']);
  return contextoDe(cuentaId, id);
}
async function asesora(cuentaId: string) {
  const id = await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']);
  return contextoDe(cuentaId, id);
}
/** El cliente llegó por un lead de esta asesora: es suya con el ámbito «propios» de Clientes (`ambito-propios.ts`). */
async function deLaAsesora(ctx: { cuentaId: string | null; actor: { id: string } }, clienteId: string): Promise<void> {
  const leadId = await crearLead(pg, ctx.cuentaId!, clienteId);
  await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [leadId, ctx.actor.id]);
}

/** Pipeline nuevo con sus etapas, creado por la API de casos como lo haría un administrador. */
async function pipelineCon(cuentaId: string, tipoPersona: 'lead' | 'cliente', etapas: string[], nombre = `P ${randomUUID().slice(0, 8)}`): Promise<PipelineVista> {
  const ctx = await admin(cuentaId);
  let vista = await casos().crearPipeline(ctx, { nombre, equipo: tipoPersona === 'lead' ? 'contact_center' : 'recepcion', tipoPersona });
  for (const etapa of etapas) vista = await casos().crearEtapa(ctx, vista.id, { nombre: etapa });
  return vista;
}

function etapa(vista: PipelineVista, nombre: string): string {
  const encontrada = vista.etapas.find(e => e.nombre === nombre);
  assert.ok(encontrada, `existe la etapa ${nombre}`);
  return encontrada.id;
}

async function posicion(pipelineId: string, leadId: string) {
  const r = await pg.query<{ etapa_id: string; movido_en: Date }>(
    `SELECT etapa_id, movido_en FROM pipeline_posiciones WHERE pipeline_id = $1 AND lead_id = $2`,
    [pipelineId, leadId],
  );
  return r.rows[0] ?? null;
}

async function movimientos(pipelineId: string) {
  const r = await pg.query<{ lead_id: string | null; etapa_origen_id: string | null; etapa_origen_nombre: string | null; etapa_destino_id: string; etapa_destino_nombre: string; en_origen_desde: Date | null; origen: string; movido_por: string | null }>(
    `SELECT lead_id, etapa_origen_id, etapa_origen_nombre, etapa_destino_id, etapa_destino_nombre, en_origen_desde, origen, movido_por
     FROM pipeline_movimientos WHERE pipeline_id = $1 ORDER BY movido_en, etapa_destino_nombre`,
    [pipelineId],
  );
  return r.rows;
}

//*****************************************************************//
//****  Migración 029                                           ****//
//*****************************************************************//



//*****************************************************************//
//****  Permisos con la guardia real                            ****//
//*****************************************************************//

type Manejador = Exclude<keyof ControladorPipelineAsesoras, 'casos'>;

const LECTURA_Y_MOVER: Manejador[] = ['listar', 'tablero', 'chatwoot', 'mover', 'moverDesdeChatwoot'];
const ADMINISTRAR: Manejador[] = ['crearPipeline', 'editarPipeline', 'crearEtapa', 'ordenarEtapas', 'editarEtapa', 'borrarEtapa', 'eliminacionPipeline', 'eliminarPipeline'];

function guardia(usuarioId: string, rol: NombreRol = 'user'): GuardiaAcceso {
  const tokens = { leerAcceso: () => ({ sub: usuarioId, rol }) };
  return new GuardiaAcceso(new Reflector(), tokens as never, comoBaseDatos(pg) as never);
}

/** El método HTTP real de la ruta (de los metadatos de Nest): la guardia niega lo que escribe a un rol de solo lectura. */
function metodoDe(manejador: Manejador): string {
  return RequestMethod[Reflect.getMetadata(METHOD_METADATA, ControladorPipelineAsesoras.prototype[manejador]) as RequestMethod];
}

function peticionA(manejador: Manejador, cuentaId?: string) {
  const peticion = {
    method: metodoDe(manejador),
    header: (nombre: string) => (nombre === 'authorization' ? 'Bearer token' : nombre === 'x-cuenta-id' ? cuentaId : undefined),
  };
  return {
    getHandler: () => ControladorPipelineAsesoras.prototype[manejador],
    getClass: () => ControladorPipelineAsesoras,
    switchToHttp: () => ({ getRequest: () => peticion }),
  } as never;
}

async function pasa(usuarioId: string, manejador: Manejador, rol: NombreRol = 'user', cuentaId?: string): Promise<boolean> {
  try {
    return await guardia(usuarioId, rol).canActivate(peticionA(manejador, cuentaId));
  } catch (error) {
    if (error instanceof ErrorProhibido) return false;
    throw error;
  }
}



//*****************************************************************//
//****  Mover, con historial y auditoría                        ****//
//*****************************************************************//



//*****************************************************************//
//****  Tablero                                                 ****//
//*****************************************************************//



//*****************************************************************//
//****  Borrar una etapa                                        ****//
//*****************************************************************//



//*****************************************************************//
//****  Otra cuenta y tipo de persona                           ****//
//*****************************************************************//



//*****************************************************************//
//****  Editar pipelines y etapas                               ****//
//*****************************************************************//



//*****************************************************************//
//****  Crear un pipeline con sus etapas de una vez (modal)     ****//
//*****************************************************************//

/** Cuántos pipelines con ese nombre hay en la cuenta (para comprobar que no quedó nada). */
async function pipelinesLlamados(cuentaId: string, nombre: string): Promise<number> {
  const r = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM pipelines WHERE cuenta_id = $1 AND lower(nombre) = lower($2)`, [cuentaId, nombre]);
  return r.rows[0]?.n ?? 0;
}

/** Pipelines y etapas de la cuenta: se compara antes y después de un intento fallido. */
async function conteoDe(cuentaId: string): Promise<{ pipelines: number; etapas: number }> {
  const r = await pg.query<{ pipelines: number; etapas: number }>(
    `SELECT (SELECT count(*)::int FROM pipelines WHERE cuenta_id = $1) AS pipelines,
            (SELECT count(*)::int FROM pipeline_etapas e JOIN pipelines p ON p.id = e.pipeline_id WHERE p.cuenta_id = $1) AS etapas`,
    [cuentaId],
  );
  return r.rows[0]!;
}

/** Valida que el rechazo sea `ErrorValidacion` con ese texto y ese campo. */
function validacion(texto: RegExp, campo: string) {
  return (error: unknown) => {
    assert.ok(error instanceof ErrorValidacion, `ErrorValidacion, no ${String(error)}`);
    assert.match(error.message, texto);
    assert.ok(error.detalles.some(d => d.campo === campo), `detalle en «${campo}»: ${JSON.stringify(error.detalles)}`);
    return true;
  };
}



//*****************************************************************//
//****  Una persona, un solo pipeline (v-07, migración 030)     ****//
//*****************************************************************//

const DIA_MS = 86_400_000;

async function movimientosDe(pipelineId: string, leadId: string) {
  const r = await pg.query<{
    tipo: string;
    pipeline_origen_id: string | null;
    pipeline_origen_nombre: string | null;
    etapa_origen_id: string | null;
    etapa_origen_nombre: string | null;
    en_origen_desde: Date | null;
    etapa_destino_nombre: string;
    origen: string;
  }>(
    `SELECT tipo, pipeline_origen_id, pipeline_origen_nombre, etapa_origen_id, etapa_origen_nombre, en_origen_desde, etapa_destino_nombre, origen
     FROM pipeline_movimientos WHERE pipeline_id = $1 AND lead_id = $2 ORDER BY movido_en, etapa_destino_nombre`,
    [pipelineId, leadId],
  );
  return r.rows;
}

async function posicionesDe(columna: 'lead_id' | 'cliente_id', id: string) {
  const r = await pg.query<{ pipeline_id: string; etapa_id: string }>(
    `SELECT pipeline_id, etapa_id FROM pipeline_posiciones WHERE ${columna} = $1 ORDER BY pipeline_id`,
    [id],
  );
  return r.rows;
}



//*****************************************************************//
//**** Un lead convertido sale de su pipeline ****//
//*****************************************************************//

/** Sello transparente: la prueba mira la regla, no el HMAC. */
const sellador = { hash: (texto: string) => `h:${texto}` };
const crm = (base: unknown = db()) => new CasosCrm(base as never, cifradorTransparente as never, sellador as never, new Auditor(db() as never));

let secuenciaTelefono = 9400;
/** Lead con un teléfono propio del NDC 390 (sin operador): convertirlo crea su cliente, no reutiliza otro. */
async function leadConTelefono(cuentaId: string): Promise<string> {
  secuenciaTelefono += 1;
  const id = await crearLead(pg, cuentaId);
  await pg.query(`UPDATE leads SET telefono_cifrado = $2 WHERE id = $1`, [id, `+57390000${secuenciaTelefono}`]);
  return id;
}

async function estadoLead(leadId: string) {
  const r = await pg.query<{ estado: string; cliente_id: string | null }>(`SELECT estado, cliente_id FROM leads WHERE id = $1`, [leadId]);
  return r.rows[0];
}







//*****************************************************************//
//**** Lo que usa el pipeline automático (plan, T3) ****//
//*****************************************************************//



//*****************************************************************//
//**** Eliminar un pipeline ****//
//*****************************************************************//


