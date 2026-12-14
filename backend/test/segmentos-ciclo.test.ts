import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { MensajeriaSimulada } from '../src/integraciones/mocks';
import { calcularExclusiones } from '../src/modulos/supervision/campanas-exclusiones';
import { CasosCampanas } from '../src/modulos/supervision/casos-campanas';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { autorizarComercial } from './apoyo-autorizacion';
import { baseConTransaccion, cifradorTransparente } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * paso 3: los públicos del ciclo del cliente en Campañas, «Control vencido» y «Apto para nueva
 * aplicación», salen de los calendarios del protocolo (solo en curso y nunca de demostración) y respetan y las
 * demás exclusiones. En el recordatorio del control vencido, la exclusión «control» solo cuenta los controles que todavía
 * no se pasaron (si no, nadie le recordaría venir); en toda otra campaña, cualquier control pendiente, como siempre.
 * Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let autor: string;
let protocoloId: string;
let hitoControl: string;
let hitoAviso: string;

const contexto = (usuarioId: string): Contexto =>
  ({
    solicitudId: randomUUID(),
    cuentaId,
    actor: { id: usuarioId, rol: 'user', cuentaId, email: `${usuarioId}@x.co`, nombreCompleto: usuarioId, estado: 'activo' },
    rol: {} as never,
  }) as Contexto;

/** Cliente con consentimiento y autorización comercial: lo único que podría dejarla fuera es lo que se prueba. */
async function cliente(nombre: string, demo = false): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash, modo_comunicacion, estado, es_demo)
     VALUES ($1, $2, $3, '[EJEMPLO]', $4, $5, 'calido', 'activo', $6)`,
    [id, cuentaId, nombre, `+57300${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`, randomUUID().replace(/-/g, ''), demo],
  );
  await autorizarComercial(pg, cuentaId, 'cliente', id);
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, despues, solicitud_id)
     VALUES ($1, $2, NULL, 'consentimiento_datos_aceptado', 'cliente', $3, '{"canal":"whatsapp"}'::jsonb, $4)`,
    [randomUUID(), cuentaId, id, randomUUID()],
  );
  return id;
}

/** Un calendario con una tarea, con la fecha y el estado que se pidan. */
async function tarea(clienteId: string, tipo: 'control' | 'reactivacion', diasObjetivo: number, opciones: { estado?: string; instancia?: string } = {}) {
  const instanciaId = randomUUID();
  await pg.query(
    `INSERT INTO instancias_protocolo (id, cuenta_id, protocolo_id, cliente_id, ejecutado_en, estado, es_demo)
     SELECT $1, $2, $3, $4, now() - interval '200 days', $5, p.es_demo FROM clientes p WHERE p.id = $4`,
    [instanciaId, cuentaId, protocoloId, clienteId, opciones.instancia ?? 'en_curso'],
  );
  await pg.query(
    `INSERT INTO tareas_protocolo (id, cuenta_id, instancia_id, hito_id, tipo, nombre, objetivo_en, ventana_hasta, estado)
     VALUES ($1, $2, $3, $4, $5, 'Paso', now() + make_interval(days => $6), now() + make_interval(days => $6 + 2), $7)`,
    [randomUUID(), cuentaId, instanciaId, tipo === 'control' ? hitoControl : hitoAviso, tipo, diasObjetivo, opciones.estado ?? 'pendiente'],
  );
}

const ids: Record<string, string> = {};

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = randomUUID();
  autor = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio [EJEMPLO]')`, [cuentaId]);
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, 'Autora', $2, 'x', 'user', $3)`,
    [autor, `${autor}@prueba.co`, cuentaId],
  );
  protocoloId = randomUUID();
  hitoControl = randomUUID();
  hitoAviso = randomUUID();
  await pg.query(`INSERT INTO protocolos (id, cuenta_id, codigo, nombre, descripcion) VALUES ($1, $2, 'plan', 'Servicio de ejemplo', 'Prueba')`, [
    protocoloId,
    cuentaId,
  ]);
  await pg.query(
    `INSERT INTO hitos_protocolo (id, protocolo_id, orden, nombre, tipo, dias_desde_servicio) VALUES ($1, $3, 1, 'Control', 'control', 21), ($2, $3, 2, 'Mes 4', 'reactivacion', 120)`,
    [hitoControl, hitoAviso, protocoloId],
  );

  // «Control vencido»: se le pasó el control hace 5 días.
  ids.vencido = await cliente('Vencida');
  await tarea(ids.vencido, 'control', -5);
  // Se le pasó uno y tiene otro por venir (otro servicio): la deja fuera también del recordatorio.
  ids.vencidoConOtro = await cliente('Vencida con otro');
  await tarea(ids.vencidoConOtro, 'control', -5);
  await tarea(ids.vencidoConOtro, 'control', 10);
  // De demostración, y con el calendario abandonado: no entran.
  ids.demo = await cliente('Demo (demo)', true);
  await tarea(ids.demo, 'control', -5);
  ids.abandonada = await cliente('Abandonada');
  await tarea(ids.abandonada, 'control', -5, { instancia: 'abandonada' });
  // Ya hizo el control: no entra.
  ids.hecho = await cliente('Hecho');
  await tarea(ids.hecho, 'control', -5, { estado: 'cumplida' });

  // «Apto para nueva aplicación»: le llegó el mes 4.
  ids.apta = await cliente('Apta');
  await tarea(ids.apta, 'reactivacion', -1);
  // Apta, pero con un control por venir: la saca.
  ids.aptaConControl = await cliente('Apta con control');
  await tarea(ids.aptaConControl, 'reactivacion', -1);
  await tarea(ids.aptaConControl, 'control', 7);
  // Todavía no le toca.
  ids.temprano = await cliente('Temprano');
  await tarea(ids.temprano, 'reactivacion', 30);
});

after(async () => {
  await pg?.close();
});

function casos(): CasosCampanas {
  const db = baseConTransaccion(pg);
  return new CasosCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, new MensajeriaSimulada() as never);
}

async function publico(segmento: string): Promise<Map<string, string | null>> {
  const c = casos();
  const creada = await c.crear(contexto(autor), { nombre: `Prueba ${segmento}`, segmento, mensaje: 'Hola, te escribimos del negocio para ayudarte a agendar.' });
  await c.preparar(contexto(autor), creada.id);
  const filas = await pg.query<{ cliente_id: string; motivo_exclusion: string | null }>(
    `SELECT cliente_id, motivo_exclusion FROM envios_campana WHERE campana_id = $1`,
    [creada.id],
  );
  return new Map(filas.rows.map(f => [f.cliente_id, f.motivo_exclusion]));
}

describe('«Control vencido»', () => {
  it('entran los calendarios en curso con el control pasado; demo, abandonados y hechos no', async () => {
    const envios = await publico('control_vencido');
    assert.deepEqual([...envios.keys()].sort(), [ids.vencido, ids.vencidoConOtro].sort());
  });

  it('el recordatorio le llega a quien se le pasó; quien tiene otro control por venir queda fuera por ', async () => {
    const envios = await publico('control_vencido');
    assert.equal(envios.get(ids.vencido!), null);
    assert.match(envios.get(ids.vencidoConOtro!) ?? '', /control pendiente/);
  });

  it('en cualquier otra campaña, el control vencido sigue dejándola fuera (como siempre)', async () => {
    const motivos = await calcularExclusiones(comoBaseDatos(pg) as never, cuentaId, [{ tipo: 'cliente', id: ids.vencido! }], []);
    assert.deepEqual(motivos.get(`cliente:${ids.vencido}`), ['control']);
  });
});

describe('«Apto para nueva aplicación»', () => {
  it('entran a quienes ya les llegó el aviso; quien tiene un control pendiente queda fuera por ', async () => {
    const envios = await publico('reactivacion_vida_util');
    assert.deepEqual([...envios.keys()].sort(), [ids.apta, ids.aptaConControl].sort());
    assert.equal(envios.get(ids.apta!), null);
    assert.match(envios.get(ids.aptaConControl!) ?? '', /control pendiente/);
  });
});

describe('en el panel de Campañas', () => {
  it('los dos públicos se eligen en «Segmento del ciclo» con nombres claros y su explicación', () => {
    const raiz = join(__dirname, '..', '..', 'frontend-crm');
    const formulario = readFileSync(join(raiz, 'src/app/paginas/panel/campanas/formulario-campana.component.ts'), 'utf8');
    assert.match(formulario, /'control_vencido',\s*'reactivacion_vida_util',/);
    const es = JSON.parse(readFileSync(join(raiz, 'public/assets/i18n/es.json'), 'utf8')) as { CAMPANAS: Record<string, string> };
    assert.equal(es.CAMPANAS.SEGMENTO_CONTROL_VENCIDO, 'Control vencido');
    assert.equal(es.CAMPANAS.SEGMENTO_REACTIVACION_VIDA_UTIL, 'Apto para nueva aplicación');
    assert.match(es.CAMPANAS.AYUDA_CONTROL_VENCIDO!, /solo para que agenden el control/);
  });
});
