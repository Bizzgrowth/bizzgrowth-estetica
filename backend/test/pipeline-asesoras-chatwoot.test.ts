import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { PipelineVista } from '../../contratos/src/index';
import type { ConversacionChatwootLeida } from '../src/integraciones/lector-chatwoot';
import { personaPorHash } from '../src/modulos/chatwoot-app/persona-de-conversacion';
import { identidadDe } from '../src/modulos/crm/conversaciones-derivadas';
import { normalizarTelefono } from '../src/modulos/crm/telefono-normalizado';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { PersonaDeConversacion } from '../src/modulos/pipeline-asesoras/persona-de-conversacion';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Pipeline de las asesoras dentro de Chatwoot (Dashboard
 * App como la Ficha CRM de).
 *
 * Lo que se fija: del navegador solo cuenta el número de la conversación; la
 * persona la resuelve el servidor preguntando a Chatwoot y buscando en la base
 * con la MISMA regla que la Ficha CRM; un id de persona en el cuerpo se ignora;
 * se ven solo los pipelines del tipo de la persona; otra cuenta no ve nada.
 * Desde (v-07) la persona está en UN solo pipeline: la vista
 * enseña ese, o «sin pipeline», y llevarla a otro la traslada.
 */

/** Hash de búsqueda transparente: la prueba mira la regla, no el HMAC. */
const sellador = { hash: (texto: string) => `h:${texto}` };

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  const lista = await migracionesDelMigrador();
  if (!lista.some(m => m.version === '029')) {
    lista.push({ version: '029', sql: readFileSync(join(process.cwd(), 'sql', '029_pipeline_asesoras.sql'), 'utf8') });
  }
  await aplicar(pg, lista);
});

after(async () => {
  await pg.close();
});

/** Chatwoot de mentira: cada conversación con el teléfono de su contacto. */
function chatwootFalso(conversaciones: Record<number, string | null>) {
  const pedidas: number[] = [];
  return {
    pedidas,
    async conversacion(id: number): Promise<ConversacionChatwootLeida> {
      pedidas.push(id);
      if (!(id in conversaciones)) throw new ErrorNoEncontrado('Esa conversación no existe en Chatwoot.');
      return { id, inbox_id: 1, status: 'open', created_at: 1_760_000_000, meta: { sender: { id: 900 + id, phone_number: conversaciones[id] ?? null } } };
    },
  };
}

function montar(chatwoot: ReturnType<typeof chatwootFalso>) {
  const db = baseConTransaccion(pg);
  const auditor = new Auditor(db as never);
  const personas = new PersonaDeConversacion(db as never, sellador as never, chatwoot as never);
  return {
    personas,
    casos: new CasosPipelineAsesoras(db as never, cifradorTransparente as never, auditor, personas),
    // Lo que hace el panel «Contacto» de Chatwoot (`chatwoot-botones/ficha-contacto.ts`): identidad → hash → persona.
    async delPanel(cuentaId: string, conversacion: number) {
      const identidad = identidadDe(await chatwoot.conversacion(conversacion));
      return identidad ? personaPorHash(db as never, cuentaId, sellador.hash(identidad)) : null;
    },
  };
}

let secuencia = 9200;
/** Teléfonos del NDC 390, que ningún operador tiene (como la semilla, `nucleo/semilla.ts`). */
function telefono(): string {
  secuencia += 1;
  return `+57390000${secuencia}`;
}

function hash(tel: string): string {
  return sellador.hash(normalizarTelefono(tel) ?? tel);
}

async function lead(cuentaId: string, tel: string, nombre: string, clienteId: string | null = null): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, cliente_id)
     VALUES ($1, $2, $3, $4, $5, 'whatsapp', $6, $7)`,
    [id, cuentaId, nombre, tel, hash(tel), clienteId ? 'convertido' : 'nuevo', clienteId],
  );
  return id;
}

async function cliente(cuentaId: string, tel: string): Promise<string> {
  const id = await crearCliente(pg, cuentaId, { nombres: 'Cliente', primerApellido: 'Ejemplo', telefono: tel, documento: null });
  await pg.query(`UPDATE clientes SET telefono_hash = $1 WHERE id = $2`, [hash(tel), id]);
  return id;
}

async function pipeline(casos: CasosPipelineAsesoras, ctx: Contexto, tipoPersona: 'lead' | 'cliente', etapas: string[]): Promise<PipelineVista> {
  let vista = await casos.crearPipeline(ctx, { nombre: `P ${randomUUID().slice(0, 8)}`, equipo: tipoPersona === 'lead' ? 'contact_center' : 'aplicaciones', tipoPersona });
  for (const nombre of etapas) vista = await casos.crearEtapa(ctx, vista.id, { nombre });
  return vista;
}

function etapa(vista: PipelineVista, nombre: string): string {
  const e = vista.etapas.find(x => x.nombre === nombre);
  assert.ok(e, nombre);
  return e.id;
}

async function escenario() {
  const cuentaId = await crearCuenta(pg);
  const adminCtx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración', ['ADMIN']));
  const ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora', ['ASESOR']));
  return { cuentaId, adminCtx, ctx };
}

async function etapaDe(pipelineId: string, columna: 'lead_id' | 'cliente_id', id: string): Promise<string | null> {
  const r = await pg.query<{ etapa_id: string }>(`SELECT etapa_id FROM pipeline_posiciones WHERE pipeline_id = $1 AND ${columna} = $2`, [pipelineId, id]);
  return r.rows[0]?.etapa_id ?? null;
}








