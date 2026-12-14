import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosAgenda } from '../src/modulos/agenda/casos-agenda';
import { CasosProfesionalesAgenda } from '../src/modulos/agenda/casos-profesionales-agenda';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { Auditor } from '../src/nucleo/auditor';
import { dependenciasEnPalabras } from '../src/nucleo/dependencias-borrado';
import { ErrorConflicto } from '../src/nucleo/errores-http';
import {
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  crearProfesional,
  crearCliente,
  crearServicio,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * borrar algo que tiene registros que se conservan (pagos, órdenes de servicio, citas, seguimientos) responde
 * 409 con lo que lo impide y qué hacer, nunca 500; y lo contable no se va en cascada. Datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let ctx: ReturnType<typeof contextoDe>;

const crm = () => {
  const db = baseConTransaccion(pg);
  return new CasosCrm(db as never, cifradorTransparente as never, { hash: (t: string) => t } as never, new Auditor(db as never));
};
const agenda = () => {
  const db = baseConTransaccion(pg);
  return new CasosAgenda(db as never, new Auditor(db as never), cifradorTransparente as never);
};
const profesionales = () => {
  const db = baseConTransaccion(pg);
  return new CasosProfesionalesAgenda(db as never, new Auditor(db as never));
};
const EN_DIAS = (dias: number) => new Date(Date.now() + dias * 86_400_000).toISOString();
let telefono = 3_100_000_000;
const nuevoCliente = () => crearCliente(pg, cuentaId, { telefono: `+57${telefono++}`, documento: String(telefono) });

async function pago(clienteId: string, citaId: string | null = null): Promise<string> {
  const id = randomUUID();
  await pg.query(`INSERT INTO pagos (id, cuenta_id, cliente_id, cita_id, concepto, monto_cop) VALUES ($1, $2, $3, $4, 'Anticipo inventado', 50000)`, [
    id,
    cuentaId,
    clienteId,
    citaId,
  ]);
  return id;
}

async function orden(clienteId: string, opciones: { servicioId?: string; profesionalId?: string } = {}): Promise<string> {
  const id = randomUUID();
  await pg.query(`INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado) VALUES ($1, $2, $3, $4, 'borrador')`, [
    id,
    cuentaId,
    clienteId,
    opciones.profesionalId ?? null,
  ]);
  if (opciones.servicioId) {
    await pg.query(`INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, cantidad) VALUES ($1, $2, $3, 'Inventado', 1)`, [
      randomUUID(),
      id,
      opciones.servicioId,
    ]);
  }
  return id;
}

const cuantos = async (tabla: string, columna: string, id: string) =>
  (await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla} WHERE ${columna} = $1`, [id])).rows[0]!.n;

const conflicto = (patron: RegExp) => (e: unknown) => {
  assert.ok(e instanceof ErrorConflicto, `se esperaba un 409, llegó ${String(e)}`);
  assert.equal(e.estadoHttp, 409);
  assert.match(e.message, patron);
  return true;
};

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gestión inventada', ['ADMIN']));
});

after(async () => {
  await pg?.close();
});

describe('� lo que impide borrar, en palabras', () => {
  it('nombra cada cosa con su cantidad, en singular o plural, y omite las que están en cero', () => {
    assert.equal(dependenciasEnPalabras([[0, 'pago', 'pagos']]), null);
    assert.equal(dependenciasEnPalabras([[1, 'pago', 'pagos']]), '1 pago');
    assert.equal(
      dependenciasEnPalabras([
        [2, 'pago', 'pagos'],
        [0, 'cita', 'citas'],
        [1, 'orden de servicio', 'órdenes de servicio'],
      ]),
      '2 pagos y 1 orden de servicio',
    );
    assert.equal(dependenciasEnPalabras([[3, 'cita', 'citas'], [1, 'orden', 'órdenes'], [2, 'seguimiento', 'seguimientos']]), '3 citas, 1 orden y 2 seguimientos');
  });
});

describe('� borrar un cliente', () => {
  it('con pagos u órdenes: 409 que dice qué tiene y qué hacer; ella, sus pagos y sus órdenes siguen ahí', async () => {
    const conPago = await nuevoCliente();
    const pagoId = await pago(conPago);
    await assert.rejects(crm().eliminarCliente(ctx, conPago), conflicto(/^No se puede borrar porque tiene 1 pago, que se conservan\. .*«Inactivo» o «No contactar»/));

    const conTodo = await nuevoCliente();
    const citaId = await crearCitaDirecta(pg, { cuentaId, clienteId: conTodo, profesionalId: await crearProfesional(pg, cuentaId), inicio: EN_DIAS(3) });
    await pago(conTodo, citaId);
    await pago(conTodo);
    const ordenId = await orden(conTodo);
    await assert.rejects(crm().eliminarCliente(ctx, conTodo), conflicto(/tiene 2 pagos y 1 orden de servicio/));

    assert.equal(await cuantos('clientes', 'id', conPago), 1);
    assert.equal(await cuantos('pagos', 'id', pagoId), 1);
    assert.equal(await cuantos('clientes', 'id', conTodo), 1);
    assert.equal(await cuantos('citas', 'id', citaId), 1, 'la cita tampoco se borra a medias');
    assert.equal(await cuantos('ordenes_servicio', 'id', ordenId), 1);
  });

  it('sin pagos ni órdenes se borra con sus citas, como antes', async () => {
    const libre = await nuevoCliente();
    const citaId = await crearCitaDirecta(pg, { cuentaId, clienteId: libre, profesionalId: await crearProfesional(pg, cuentaId), inicio: EN_DIAS(4) });
    assert.deepEqual(await crm().eliminarCliente(ctx, libre), { eliminado: true });
    assert.equal(await cuantos('clientes', 'id', libre), 0);
    assert.equal(await cuantos('citas', 'id', citaId), 0);
  });
});

describe('� borrar una cita, un servicio o un profesional', () => {
  it('una cita con pagos no se borra (409, que la cancele); sin pagos, sí', async () => {
    const clienteId = await nuevoCliente();
    const profesionalId = await crearProfesional(pg, cuentaId);
    const pagada = await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId, inicio: EN_DIAS(5) });
    await pago(clienteId, pagada);
    await assert.rejects(agenda().eliminarCita(ctx, pagada), conflicto(/tiene 1 pago, .*«Cancelada»/));
    assert.equal(await cuantos('citas', 'id', pagada), 1);
    const libre = await crearCitaDirecta(pg, { cuentaId, clienteId, profesionalId, inicio: EN_DIAS(6) });
    assert.deepEqual(await agenda().eliminarCita(ctx, libre), { eliminado: true });
  });

  it('un servicio en órdenes o de interés para un lead no se borra (409, que lo desactive); suelto, sí', async () => {
    const enOrden = await crearServicio(pg, cuentaId, 'Servicio en orden');
    await orden(await nuevoCliente(), { servicioId: enOrden });
    await assert.rejects(crm().eliminarServicio(ctx, enOrden), conflicto(/está en 1 orden de servicio\. .*«Activo en el catálogo»/));

    const deInteres = await crearServicio(pg, cuentaId, 'Servicio de interés');
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, servicio_interes_id)
       VALUES ($1, $2, 'Lead inventado', '+573209998877', '+573209998877', 'whatsapp', $3)`,
      [randomUUID(), cuentaId, deInteres],
    );
    await assert.rejects(crm().eliminarServicio(ctx, deInteres), conflicto(/1 lead que lo tiene como interés/));
    assert.equal(await cuantos('servicios', 'id', enOrden), 1);
    assert.equal(await cuantos('servicios', 'id', deInteres), 1);

    const suelto = await crearServicio(pg, cuentaId, 'Servicio suelto');
    assert.deepEqual(await crm().eliminarServicio(ctx, suelto), { eliminado: true });
  });

  it('un profesional con órdenes no se borra (409); con leads que lo preferían, se borra y ellos quedan sin el dato', async () => {
    const conOrden = (await profesionales().crear(ctx, { nombre: 'Profesional Con Orden' })).id;
    await orden(await nuevoCliente(), { profesionalId: conOrden });
    await assert.rejects(profesionales().borrar(ctx, conOrden), conflicto(/tiene 1 orden de servicio, .*desactívalo/));

    const preferido = (await profesionales().crear(ctx, { nombre: 'Profesional Preferida' })).id;
    const leadId = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, profesional_preferido_id)
       VALUES ($1, $2, 'Lead inventado dos', '+573209998866', '+573209998866', 'whatsapp', $3)`,
      [leadId, cuentaId, preferido],
    );
    assert.deepEqual(await profesionales().borrar(ctx, preferido), { borrado: true });
    const lead = (await pg.query<{ profesional_preferido_id: string | null }>(`SELECT profesional_preferido_id FROM leads WHERE id = $1`, [leadId])).rows[0];
    assert.equal(lead?.profesional_preferido_id, null);
  });
});

describe('� las llaves que impiden borrar están todas cubiertas', () => {
  it('las llaves sin borrado en cascada hacia clientes, citas, servicios, profesionales y leads son las que se revisan', async () => {
    // Si una migración agrega otra llave así, el borrado de esa tabla debe revisarla antes (y esta lista crece con ella).
    const filas = await pg.query<{ llave: string }>(
      `SELECT c.confrelid::regclass::text || ' <- ' || c.conrelid::regclass::text || '.' ||
              (SELECT string_agg(a.attname, ',') FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k) AS llave
         FROM pg_constraint c
        WHERE c.contype = 'f' AND c.confdeltype IN ('a', 'r')
          AND c.confrelid::regclass::text IN ('clientes', 'citas', 'servicios', 'profesionales', 'leads')
        ORDER BY 1`,
    );
    assert.deepEqual(
      filas.rows.map(f => f.llave).sort(),
      [
        'citas <- pagos.cita_id', // eliminarCita: 409
        'profesionales <- citas.profesional_id', // borrar profesional: 409
        'profesionales <- disponibilidad.profesional_id', // se borra con él
        'profesionales <- instancias_protocolo.profesional_id', // 409
        'profesionales <- leads.profesional_asignado_id', // queda en null
        'profesionales <- leads.profesional_preferido_id', // queda en null
        'profesionales <- ordenes_servicio.profesional_id', // 409
        'profesionales <- clientes.profesional_preferido_id', // queda en null
        'clientes <- citas.cliente_id', // se borran con ella
        'clientes <- leads.cliente_id', // queda en null
        'clientes <- ordenes_servicio.cliente_id', // eliminarCliente: 409
        'clientes <- pagos.cliente_id', // eliminarCliente: 409
        'servicios <- items_orden.servicio_id', // eliminarServicio: 409
        'servicios <- leads.servicio_interes_id', // eliminarServicio: 409
      ].sort(),
    );
  });
});
