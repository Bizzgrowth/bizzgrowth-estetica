import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { LectorChatwoot } from '../src/integraciones/lector-chatwoot';
import { CasosConversaciones } from '../src/modulos/crm/casos-conversaciones';
import { conversacionNueva, type ConversacionDerivada } from '../src/modulos/crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador, SelladorBusqueda } from '../src/nucleo/cifrador';
import { baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Rendimiento de la lista de Leads con una cuenta grande (como producción): 5.000 leads con nombre y teléfono cifrados
 * de verdad (AES-GCM), todos en una etapa de pipeline, y unas 4.000 conversaciones en la foto del sincronizador.
 *
 * Los topes son holgados (la prueba corre en cualquier máquina): vigilan que ni el tiempo ni el número de consultas
 * dependan de cuántos leads hay, que es lo que pasaba cuando una petición traía y descifraba todos.
 */

Logger.overrideLogger(false);

const N = 5000;
const configuracion = { hmacClave: 'clave-de-prueba-hmac', cifradoClave: randomBytes(32), modoProceso: 'api' };
const sellador = new SelladorBusqueda(configuracion as never);
const cifrador = new Cifrador(configuracion as never);

let pg: PGlite;
let cuentaId: string;
let usuarioId: string;
let consultas = 0;
let casos: CasosConversaciones;

const ctx = () => contextoDe(cuentaId, usuarioId, 'admin', 'Responsable del CRM');

async function medir<T>(trabajo: () => Promise<T>): Promise<{ ms: number; consultas: number; valor: T }> {
  consultas = 0;
  const t0 = performance.now();
  const valor = await trabajo();
  return { ms: performance.now() - t0, consultas, valor };
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  usuarioId = await crearUsuario(pg, cuentaId, 'Responsable del CRM');

  const ids: string[] = [];
  const nombres: string[] = [];
  const telefonos: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < N; i++) {
    const tel = `+5730${String(10_000_000 + i)}`;
    ids.push(randomUUID());
    nombres.push(cifrador.cifrar(`Lead ${i} Apellido`));
    telefonos.push(cifrador.cifrar(tel));
    hashes.push(sellador.hash(tel));
  }
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen, creado_en)
     SELECT t.id, $1, t.n, t.t, t.h, 'whatsapp', (ARRAY['nuevo','en_atencion','convertido','perdido'])[1 + (t.i % 4)::int], 'whatsapp',
            now() - (t.i || ' minutes')::interval
     FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[]) WITH ORDINALITY AS t(id, n, t, h, i)`,
    [cuentaId, ids, nombres, telefonos, hashes],
  );
  const pipelineId = randomUUID();
  const etapaId = randomUUID();
  await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1, $2, 'Contact center', 'contact_center', 'lead')`, [pipelineId, cuentaId]);
  await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden, color) VALUES ($1, $2, 'Interesada', 0, '#2563eb')`, [etapaId, pipelineId]);
  await pg.query(
    `INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, lead_id, etapa_id)
     SELECT gen_random_uuid(), $2, $1, 'lead', id, $3 FROM leads WHERE cuenta_id = $1`,
    [cuentaId, pipelineId, etapaId],
  );

  const db = baseConTransaccion(pg);
  const original = db.query.bind(db);
  (db as { query: unknown }).query = (...a: Parameters<typeof original>) => {
    consultas++;
    return original(...a);
  };
  const lector = new LectorChatwoot({ chatwoot: { url: 'http://chatwoot:3000', token: 't', cuentaId: '1', inboxId: '1', equipoRecepcionId: null } } as never);
  const sinc = new SincronizadorChatwoot(lector, configuracion as never, sellador);
  // La foto del sincronizador: una conversación por cada lead par y dos por cada múltiplo de 10.
  const foto = new Map<number, ConversacionDerivada>();
  let id = 1;
  for (let i = 0; i < N; i += 2) {
    for (let k = 0; k < (i % 10 === 0 ? 2 : 1); k++) {
      const c = conversacionNueva(
        { id, inbox_id: 4, status: 'open', created_at: 1_790_000_000 + id, last_activity_at: 1_790_000_000 + id, meta: { sender: { id, phone_number: null } }, custom_attributes: {} } as never,
        hashes[i]!,
      );
      c.mensajesCliente = 3;
      foto.set(id++, c);
    }
  }
  (sinc as unknown as { conversaciones: typeof foto }).conversaciones = foto;
  casos = new CasosConversaciones(db as never, cifrador as never, new Auditor(db as never), sinc);
});

after(async () => {
  await pg.close();
});

describe('Leads · rendimiento con 5.000 leads', () => {
  it('la página de 12 (fría, caliente y filtrada) no depende del número de leads', async () => {
    const fria = await medir(() => casos.paginaLeads(ctx(), { pagina: '1', porPagina: '12' }));
    const caliente = await medir(() => casos.paginaLeads(ctx(), { pagina: '1', porPagina: '12' }));
    const otra = await medir(() => casos.paginaLeads(ctx(), { pagina: '3', porPagina: '12', estado: 'nuevo' }));
    console.log(`paginaLeads fría ${fria.ms.toFixed(0)} ms (${fria.consultas} consultas); caliente ${caliente.ms.toFixed(0)} ms (${caliente.consultas}); filtrada ${otra.ms.toFixed(0)} ms (${otra.consultas})`);
    assert.equal(caliente.valor.items.length, 12);
    assert.equal(caliente.valor.total, N);
    assert.ok(fria.consultas <= 12, `consultas en frío: ${fria.consultas}`);
    assert.ok(caliente.consultas <= 12, `consultas en caliente: ${caliente.consultas}`);
    assert.ok(caliente.ms < 1000, `página caliente: ${caliente.ms} ms`);
    assert.ok(fria.ms < 3000, `página fría: ${fria.ms} ms`);
  });

  it('la lista con `limite` trae solo esos leads, con los totales de toda la cuenta, en menos de 1 s', async () => {
    const r = await medir(() => casos.leads(ctx(), 24));
    console.log(`leads(24) ${r.ms.toFixed(0)} ms (${r.consultas} consultas)`);
    assert.equal(r.valor.items.length, 24);
    assert.equal(r.valor.totales?.todos, N);
    assert.ok(r.consultas <= 12, `consultas: ${r.consultas}`);
    assert.ok(r.ms < 1000, `${r.ms} ms`);
  });

  it('la lista entera (para un panel anterior) lee los leads sin una consulta por cada uno', async () => {
    const r = await medir(() => casos.leads(ctx()));
    console.log(`leads() entera ${r.ms.toFixed(0)} ms (${r.consultas} consultas)`);
    assert.equal(r.valor.items.length, N);
    assert.ok(r.consultas <= 12, `consultas: ${r.consultas}`);
  });
});
