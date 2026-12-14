import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosOrdenes } from '../src/modulos/ordenes/casos-ordenes';
import { CasosProtocolos, instanciarPorItemEjecutado } from '../src/modulos/protocolos/casos-protocolos';
import { calcularTareas, fechaBogota, type HitoCalculable } from '../src/modulos/protocolos/motor-protocolos';
import { PROTOCOLOS_SEMILLA } from '../src/modulos/protocolos/protocolos-semilla';
import { sembrarProtocolos } from '../src/modulos/protocolos/sembrar-protocolos';
import { INTERRUPTOR_P4_AUTOMATICO } from '../src/modulos/protocolos/trabajos-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import {
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCuenta,
  crearProfesional,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * E-P4: marcar ejecutado un ítem de la orden abre
 * el protocolo de su servicio una sola vez, con auditoría; desmarcarlo
 * no borra nada. Con PostgreSQL real (PGlite), el migrador real y la semilla
 * real de protocolos. Los nombres son [EJEMPLO].
 */

let pg: PGlite;
const antes = process.env[INTERRUPTOR_P4_AUTOMATICO];

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

beforeEach(() => {
  process.env[INTERRUPTOR_P4_AUTOMATICO] = 'encendido';
});

afterEach(() => {
  if (antes === undefined) delete process.env[INTERRUPTOR_P4_AUTOMATICO];
  else process.env[INTERRUPTOR_P4_AUTOMATICO] = antes;
});

function ordenes(db = baseConTransaccion(pg)): CasosOrdenes {
  return new CasosOrdenes(db as never, new Auditor(db as never), cifradorTransparente as never);
}

function protocolos(): CasosProtocolos {
  const db = baseConTransaccion(pg);
  return new CasosProtocolos(db as never, cifradorTransparente as never, new Auditor(db as never));
}

const MANTENIMIENTO = PROTOCOLOS_SEMILLA.find(p => p.codigo === 'mantenimiento')!;

/** Cuenta con la semilla de protocolos, un cliente y una orden emitida con `items` ítems del servicio. */
async function escenario(opciones: { servicio?: string; items?: number } = {}) {
  const cuentaId = await crearCuenta(pg);
  const usuarioId = await crearUsuario(pg, cuentaId, 'Auxiliar [EJEMPLO]');
  const profesionalId = await crearProfesional(pg, cuentaId);
  const clienteId = await crearCliente(pg, cuentaId);
  const servicioId = randomUUID();
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica, precio_referencia_cop)
     VALUES ($1, $2, $3, $4, 'general', 'Servicio', 100)`,
    [servicioId, cuentaId, `P-${servicioId.slice(0, 8)}`, opciones.servicio ?? MANTENIMIENTO.servicios[0]],
  );
  // La semilla engancha «mantenimiento» a «Servicio con mantenimiento» por nombre (sembrar-protocolos.ts).
  await sembrarProtocolos(baseConTransaccion(pg) as never, cuentaId);
  const ordenId = randomUUID();
  await pg.query(
    `INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado, emitida_en)
     VALUES ($1, $2, $3, $4, 'emitida', now())`,
    [ordenId, cuentaId, clienteId, profesionalId],
  );
  const items: string[] = [];
  for (let i = 0; i < (opciones.items ?? 1); i += 1) {
    const itemId = randomUUID();
    await pg.query(
      `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, precio_unitario_cop) VALUES ($1, $2, $3, 'Sesión', 100)`,
      [itemId, ordenId, servicioId],
    );
    items.push(itemId);
  }
  return { cuentaId, usuarioId, profesionalId, clienteId, servicioId, ordenId, items, contexto: contextoDe(cuentaId, usuarioId, 'admin') };
}

async function instancias(clienteId: string) {
  return (
    await pg.query<{ id: string; estado: string; item_orden_id: string | null; profesional_id: string | null; ejecutado_en: Date; protocolo_id: string }>(
      `SELECT id, estado, item_orden_id, profesional_id, ejecutado_en, protocolo_id FROM instancias_protocolo WHERE cliente_id = $1`,
      [clienteId],
    )
  ).rows;
}

async function tareas(instanciaId: string) {
  return (
    await pg.query<{ id: string; nombre: string; tipo: string; estado: string; objetivo_en: Date; ventana_hasta: Date; escalada_en: Date | null; hito_id: string }>(
      `SELECT t.id, t.nombre, t.tipo, t.estado, t.objetivo_en, t.ventana_hasta, t.escalada_en, t.hito_id
       FROM tareas_protocolo t JOIN hitos_protocolo h ON h.id = t.hito_id
       WHERE t.instancia_id = $1 ORDER BY h.orden`,
      [instanciaId],
    )
  ).rows;
}

async function auditorias(cuentaId: string, accion: string) {
  return (
    await pg.query<{ actor_id: string | null; recurso_id: string | null; despues: Record<string, unknown> }>(
      `SELECT actor_id, recurso_id, despues FROM auditoria WHERE cuenta_id = $1 AND accion = $2 ORDER BY ocurrido_en`,
      [cuentaId, accion],
    )
  ).rows;
}

async function hitosDe(protocoloId: string): Promise<HitoCalculable[]> {
  const filas = await pg.query<{ id: string; orden: number; nombre: string; tipo: HitoCalculable['tipo']; dias_desde_servicio: number; ventana_dias: number; pide_foto: boolean }>(
    `SELECT id, orden, nombre, tipo, dias_desde_servicio, ventana_dias, pide_foto FROM hitos_protocolo WHERE protocolo_id = $1 ORDER BY orden`,
    [protocoloId],
  );
  return filas.rows.map(f => ({
    hitoId: f.id,
    orden: f.orden,
    nombre: f.nombre,
    tipo: f.tipo,
    diasDesdeServicio: f.dias_desde_servicio,
    ventanaDias: f.ventana_dias,
    pideFoto: f.pide_foto,
  }));
}

describe('K-24 · el protocolo se abre al marcar ejecutado el ítem', () => {
  it('abre el protocolo del servicio con sus fechas calculadas, y lo deja en auditoría con quien marcó', async () => {
    const e = await escenario();
    await pg.query(`UPDATE ajustes_cuenta SET hora_seguimiento = 8 WHERE cuenta_id = $1`, [e.cuentaId]);

    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, true);

    const [instancia, ...otras] = await instancias(e.clienteId);
    assert.ok(instancia, 'hay instancia');
    assert.equal(otras.length, 0);
    assert.equal(instancia.estado, 'en_curso');
    assert.equal(instancia.item_orden_id, e.items[0]);
    assert.equal(instancia.profesional_id, e.profesionalId);
    const item = (await pg.query<{ ejecutado_en: Date }>(`SELECT ejecutado_en FROM items_orden WHERE id = $1`, [e.items[0]])).rows[0]!;
    assert.equal(new Date(instancia.ejecutado_en).getTime(), new Date(item.ejecutado_en).getTime(), 'el cero es la marca');

    // Las mismas tareas y fechas que da el motor puro con la hora de la cuenta (08:00).
    const creadas = await tareas(instancia.id);
    assert.equal(creadas.length, MANTENIMIENTO.hitos.length);
    const esperadas = calcularTareas(new Date(item.ejecutado_en), await hitosDe(instancia.protocolo_id), 8);
    assert.deepEqual(
      creadas.map(t => [t.hito_id, new Date(t.objetivo_en).toISOString(), t.estado]),
      esperadas.map(t => [t.hitoId, t.objetivoEn.toISOString(), 'pendiente']),
    );
    assert.equal(creadas.filter(t => t.tipo === 'seguimiento').length, 3);
    assert.ok(creadas.some(t => t.tipo === 'control'), 'el control a 21 días queda programado');

    const registro = await auditorias(e.cuentaId, 'protocolo_instanciado');
    assert.equal(registro.length, 1);
    assert.equal(registro[0]!.actor_id, e.usuarioId);
    assert.equal(registro[0]!.recurso_id, e.clienteId);
    assert.equal(registro[0]!.despues.origen, 'item_ejecutado');
    assert.equal(registro[0]!.despues.itemOrdenId, e.items[0]);
    assert.equal(registro[0]!.despues.tareas, MANTENIMIENTO.hitos.length);
  });

  it('marcar dos veces el mismo ítem, o reintentar el alta, crea una sola instancia', async () => {
    const e = await escenario();
    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, true);
    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, true);
    const db = baseConTransaccion(pg);
    const entrada = { cuentaId: e.cuentaId, itemId: e.items[0]!, actorId: null, solicitudId: randomUUID(), origen: 'recuperacion' as const };
    const [r1, r2] = await Promise.all([
      instanciarPorItemEjecutado(db as never, new Auditor(db as never), entrada),
      instanciarPorItemEjecutado(db as never, new Auditor(db as never), entrada),
    ]);
    assert.deepEqual([r1.protocolos[0]!.resultado, r2.protocolos[0]!.resultado], ['existente', 'existente']);

    const lista = await instancias(e.clienteId);
    assert.equal(lista.length, 1);
    assert.equal((await tareas(lista[0]!.id)).length, MANTENIMIENTO.hitos.length);
    assert.equal((await auditorias(e.cuentaId, 'protocolo_instanciado')).length, 1);
  });

  it('dos ítems del mismo servicio el mismo día no le duplican el seguimiento al cliente', async () => {
    const e = await escenario({ items: 2 });
    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, true);
    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[1]!, true);
    assert.equal((await instancias(e.clienteId)).length, 1, 'clave cliente/servicio/día');
    assert.equal((await auditorias(e.cuentaId, 'protocolo_instanciado')).length, 1);
  });

  it('desmarcar no borra tareas: cancela lo pendiente, deja lo hecho y lo escalado; volver a marcar lo reabre', async () => {
    const e = await escenario();
    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, true);
    const [instancia] = await instancias(e.clienteId);
    const [dia1, dia2] = await tareas(instancia!.id);
    await protocolos().completar(e.contexto, dia1!.id, {});
    await protocolos().escalar(e.contexto, dia2!.id, { motivo: 'Reporta inflamación [EJEMPLO]' });
    const sinAcoso = async () =>
      (await pg.query(`SELECT 1 FROM clientes_sin_acoso WHERE cliente_id = $1`, [e.clienteId])).rows.length;
    assert.equal(await sinAcoso(), 1, 'con control pendiente no recibe campañas');

    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, false);

    const [detenida] = await instancias(e.clienteId);
    assert.equal(detenida!.estado, 'abandonada');
    const despues = await tareas(instancia!.id);
    assert.equal(despues.length, MANTENIMIENTO.hitos.length, 'no se borró ninguna tarea');
    assert.equal(despues[0]!.estado, 'cumplida', 'lo hecho se queda');
    assert.equal(despues[1]!.estado, 'pendiente', 'lo escalado no se cancela');
    assert.ok(despues[1]!.escalada_en);
    assert.deepEqual(despues.slice(2).map(t => t.estado), Array(MANTENIMIENTO.hitos.length - 2).fill('cancelada'));
    assert.equal(await sinAcoso(), 0, 'sin control vivo ya no se le excluye');
    const detencion = await auditorias(e.cuentaId, 'protocolo_detenido');
    assert.equal(detencion.length, 1);
    assert.equal(detencion[0]!.despues.tareasCanceladas, MANTENIMIENTO.hitos.length - 2);

    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, true);

    const lista = await instancias(e.clienteId);
    assert.equal(lista.length, 1, 'se reabre la misma, no se crea otra');
    assert.equal(lista[0]!.estado, 'en_curso');
    const item = (await pg.query<{ ejecutado_en: Date }>(`SELECT ejecutado_en FROM items_orden WHERE id = $1`, [e.items[0]])).rows[0]!;
    assert.equal(new Date(lista[0]!.ejecutado_en).getTime(), new Date(item.ejecutado_en).getTime(), 'el cero es la marca nueva');
    const reabiertas = await tareas(instancia!.id);
    assert.equal(reabiertas[0]!.estado, 'cumplida');
    assert.ok(reabiertas.slice(1).every(t => t.estado === 'pendiente'));
    const esperadas = calcularTareas(new Date(item.ejecutado_en), await hitosDe(lista[0]!.protocolo_id), 10);
    assert.deepEqual(
      reabiertas.slice(2).map(t => new Date(t.objetivo_en).toISOString()),
      esperadas.slice(2).map(t => t.objetivoEn.toISOString()),
      'fechas recalculadas desde la marca nueva',
    );
    assert.equal((await auditorias(e.cuentaId, 'protocolo_reabierto')).length, 1);
    assert.equal(await sinAcoso(), 1);
  });

  it('un servicio sin protocolo abre el seguimiento general de los días 1-3 y queda en auditoría para crear la plantilla', async () => {
    // «servicio sin plantilla»: alerta a coordinación y el
    // cliente no se queda sin seguimiento.
    const e = await escenario({ servicio: 'Servicio H [EJEMPLO]', items: 2 });
    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, true);
    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[1]!, true);
    const lista = await instancias(e.clienteId);
    assert.equal(lista.length, 1, 'dos ítems sin protocolo el mismo día comparten un solo seguimiento general');
    const codigo = await pg.query<{ codigo: string }>(`SELECT codigo FROM protocolos WHERE id = $1`, [lista[0]!.protocolo_id]);
    assert.equal(codigo.rows[0]!.codigo, 'seguimiento_general');
    const calendario = await tareas(lista[0]!.id);
    assert.deepEqual(calendario.map(t => t.tipo), ['seguimiento', 'seguimiento', 'seguimiento']);
    const registro = await auditorias(e.cuentaId, 'protocolo_sin_plantilla');
    assert.equal(registro.length, 2, 'cada marca sin plantilla queda registrada para coordinación');
    assert.equal(registro[0]!.recurso_id, e.servicioId);
    assert.equal(registro[0]!.despues.itemOrdenId, e.items[0]);
    assert.equal(registro[0]!.despues.seguimientoGeneral, true);
  });

  it('sin el seguimiento general activo, el servicio sin protocolo solo queda en auditoría', async () => {
    const e = await escenario({ servicio: 'Servicio H [EJEMPLO]' });
    await pg.query(`UPDATE protocolos SET activo = false WHERE cuenta_id = $1 AND codigo = 'seguimiento_general'`, [e.cuentaId]);
    await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, true);
    assert.equal((await instancias(e.clienteId)).length, 0);
    const registro = await auditorias(e.cuentaId, 'protocolo_sin_plantilla');
    assert.equal(registro.length, 1);
    assert.equal(registro[0]!.despues.seguimientoGeneral, false);
  });

  it('con CRM_P4_AUTOMATICO apagado (por defecto) marcar no abre ni detiene nada', async () => {
    for (const valor of [undefined, 'apagado', 'si']) {
      if (valor === undefined) delete process.env[INTERRUPTOR_P4_AUTOMATICO];
      else process.env[INTERRUPTOR_P4_AUTOMATICO] = valor;
      const e = await escenario();
      await ordenes().marcarItem(e.contexto, e.ordenId, e.items[0]!, true);
      assert.equal((await instancias(e.clienteId)).length, 0, String(valor));
      assert.equal((await auditorias(e.cuentaId, 'protocolo_sin_plantilla')).length, 0);
    }
  });

  it('si abrir el protocolo falla, la marca se queda y el fallo queda en auditoría', async () => {
    const e = await escenario();
    const db = { ...baseConTransaccion(pg), transaccion: async () => Promise.reject(new Error('corte de la base [EJEMPLO]')) };
    const orden = await ordenes(db).marcarItem(e.contexto, e.ordenId, e.items[0]!, true);

    assert.equal(orden.items[0]!.ejecutado, true, 'la marca no se deshace');
    assert.equal((await instancias(e.clienteId)).length, 0);
    const fallo = await auditorias(e.cuentaId, 'protocolo_fallo_automatico');
    assert.equal(fallo.length, 1);
    assert.equal(fallo[0]!.recurso_id, e.ordenId);
    assert.match(String(fallo[0]!.despues.error), /corte de la base/);
  });
});
