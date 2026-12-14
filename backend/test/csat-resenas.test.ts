import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol } from '../../contratos/src/index';
import { CasosProtocolos } from '../src/modulos/protocolos/casos-protocolos';
import { sembrarProtocolos } from '../src/modulos/protocolos/sembrar-protocolos';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorNoEncontrado } from '../src/nucleo/errores-http';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * `registrarCsat` mide el gating operativo de en la base y no mira
 * la nota para la reseña (opción por defecto). Con PostgreSQL real
 * (PGlite) y el código real de `casos-protocolos.ts`.
 */

let pg: PGlite;
const cifradorTransparente = { descifrar: (texto: string) => texto, cifrar: (texto: string) => texto };

function casos(): CasosProtocolos {
  const db = comoBaseDatos(pg);
  return new CasosProtocolos(db as never, cifradorTransparente as never, new Auditor(db as never));
}

function contexto(cuentaId: string, usuarioId: string): Contexto {
  return {
    solicitudId: randomUUID(),
    cuentaId,
    actor: { id: usuarioId, rol: 'user', cuentaId, email: `${usuarioId}@x.co`, nombreCompleto: 'Auxiliar', estado: 'activo' },
    rol: FabricaRol.desde('user'),
  } as Contexto;
}

/** Alguien más del mismo negocio con estos roles de negocio. */
async function otraPersona(cuentaId: string, roles: string[]): Promise<Contexto> {
  const id = randomUUID();
  await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, 'Otra', $2, 'x', 'user', $3)`, [
    id,
    `${id}@prueba.co`,
    cuentaId,
  ]);
  for (const codigo of roles) await pg.query(`INSERT INTO usuario_roles (usuario_id, rol_id) SELECT $1, id FROM roles WHERE codigo = $2`, [id, codigo]);
  return contexto(cuentaId, id);
}

interface OpcionesCliente {
  items: number;
  ejecutados: number;
  controlAsistido: boolean;
  /** Una cita que no es «control asistido» (otro tipo, o control sin llegada). */
  citaQueNoCuenta?: { tipo: 'control' | 'asesoria' | 'servicio'; estado: 'asistio' | 'no_asistio' | 'confirmada_local' };
  /** Otra orden, anulada o en borrador, con sus ítems sin ejecutar: no cuenta para el avance. */
  ordenQueNoCuenta?: { estado: 'anulada' | 'borrador'; items: number };
}

/** Cliente con `ejecutados` de `items` ítems hechos y, si se pide, un control con llegada marcada. */
async function clienteCon(opciones: OpcionesCliente) {
  const cuentaId = randomUUID();
  const usuarioId = randomUUID();
  const profesionalId = randomUUID();
  const clienteId = randomUUID();
  const servicioId = randomUUID();
  const ordenId = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio')`, [cuentaId]);
  await pg.query(
    `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, 'Aux', $2, 'x', 'user', $3)`,
    [usuarioId, `${usuarioId}@prueba.co`, cuentaId],
  );
  await pg.query(`INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible) VALUES ($1, $2, $3, 'Prof.')`, [
    profesionalId,
    cuentaId,
    usuarioId,
  ]);
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash)
     VALUES ($1, $2, 'Ana', 'Prueba', '+573000000000', $3)`,
    [clienteId, cuentaId, randomUUID().replace(/-/g, '')],
  );
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica)
     VALUES ($1, $2, 'PLN', 'Plan', 'general', 'Plan')`,
    [servicioId, cuentaId],
  );
  await pg.query(
    `INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado, emitida_en)
     VALUES ($1, $2, $3, $4, 'emitida', now() - interval '30 days')`,
    [ordenId, cuentaId, clienteId, profesionalId],
  );
  for (let i = 0; i < opciones.items; i += 1) {
    await pg.query(
      `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, precio_unitario_cop, ejecutado)
       VALUES ($1, $2, $3, 'Sesión', 100, $4)`,
      [randomUUID(), ordenId, servicioId, i < opciones.ejecutados],
    );
  }
  if (opciones.controlAsistido) {
    await pg.query(
      `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
       VALUES ($1, $2, $3, $4, 'control', 'Control', now() - interval '1 hour', now() - interval '30 minutes', 'asistio')`,
      [randomUUID(), cuentaId, clienteId, profesionalId],
    );
  }
  if (opciones.citaQueNoCuenta) {
    await pg.query(
      `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
       VALUES ($1, $2, $3, $4, $5, 'Cita', now() - interval '1 hour', now() - interval '30 minutes', $6)`,
      [randomUUID(), cuentaId, clienteId, profesionalId, opciones.citaQueNoCuenta.tipo, opciones.citaQueNoCuenta.estado],
    );
  }
  if (opciones.ordenQueNoCuenta) {
    const otraOrden = randomUUID();
    const borrador = opciones.ordenQueNoCuenta.estado === 'borrador';
    // La anulada se emite primero (exige fecha de emisión) y luego se anula.
    await pg.query(
      `INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, profesional_id, estado, emitida_en)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [otraOrden, cuentaId, clienteId, profesionalId, borrador ? 'borrador' : 'emitida', borrador ? null : new Date()],
    );
    for (let i = 0; i < opciones.ordenQueNoCuenta.items; i += 1) {
      await pg.query(
        `INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, precio_unitario_cop, ejecutado)
         VALUES ($1, $2, $3, 'Sesión', 100, false)`,
        [randomUUID(), otraOrden, servicioId],
      );
    }
    if (!borrador) await pg.query(`UPDATE ordenes_servicio SET estado = 'anulada' WHERE id = $1`, [otraOrden]);
  }
  return { ctx: contexto(cuentaId, usuarioId), clienteId };
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('CSAT · la reseña depende del gating operativo, no de la nota', () => {
  it('un 2 con control asistido y 80 % del plan queda candidato a reseña y con contacto humano en 24 h', async () => {
    const { ctx, clienteId } = await clienteCon({ items: 5, ejecutados: 4, controlAsistido: true });

    const resultado = await casos().registrarCsat(ctx, { clienteId, puntaje: 2, comentario: 'Esperé mucho' });

    assert.equal(resultado.candidataResena, true);
    assert.equal(resultado.requiereRecuperacion, true);
    const guardada = await pg.query<{ candidata_resena: boolean; respondida_en: Date }>(
      `SELECT candidata_resena, respondida_en FROM encuestas_csat WHERE id = $1`,
      [resultado.id],
    );
    assert.equal(guardada.rows[0]?.candidata_resena, true);
    const limite = new Date(resultado.contactoHumanoAntesDe ?? '').getTime();
    assert.equal(limite - new Date(guardada.rows[0]!.respondida_en).getTime(), 24 * 3_600_000);

    const pendientes = await casos().csatPendientes(ctx);
    assert.equal(pendientes.items.length, 1);
    assert.equal(pendientes.items[0]?.contactoHumanoAntesDe, resultado.contactoHumanoAntesDe);
    // Lleva a quién abrir («Ver ficha y teléfono»).
    assert.equal(pendientes.items[0]?.clienteId, clienteId);

    // «Ya la llamé»: sale de «Esperan una llamada», con quién y cuándo, y queda en la auditoría. Dos veces no cambia nada.
    assert.deepEqual(await casos().marcarCsatAtendida(ctx, resultado.id, { nota: 'Le pedimos disculpas por la espera.' }), { atendida: true });
    assert.equal((await casos().csatPendientes(ctx)).items.length, 0);
    const atendida = await pg.query<{ atendida_por: string | null; atendida_en: Date | null }>(`SELECT atendida_por, atendida_en FROM encuestas_csat WHERE id = $1`, [resultado.id]);
    assert.equal(atendida.rows[0]?.atendida_por, ctx.actor.id);
    assert.ok(atendida.rows[0]?.atendida_en);
    assert.deepEqual(await casos().marcarCsatAtendida(ctx, resultado.id, {}), { atendida: true });
    const registro = await pg.query<{ despues: Record<string, unknown> }>(`SELECT despues FROM auditoria WHERE accion = 'csat_atendida' AND recurso_id = $1`, [resultado.id]);
    assert.equal(registro.rows.length, 1);
    assert.equal(registro.rows[0]?.despues['nota'], 'Le pedimos disculpas por la espera.');
    await assert.rejects(casos().marcarCsatAtendida(ctx, 'no-es-un-id', {}));
  });

  it('un 5 sin el 70 % del plan no queda candidato', async () => {
    const { ctx, clienteId } = await clienteCon({ items: 5, ejecutados: 1, controlAsistido: true });

    const resultado = await casos().registrarCsat(ctx, { clienteId, puntaje: 5 });

    assert.equal(resultado.candidataResena, false);
    assert.equal(resultado.requiereRecuperacion, false);
    assert.equal(resultado.contactoHumanoAntesDe, null);
  });

  it('un 5 sin control asistido no queda candidato', async () => {
    const { ctx, clienteId } = await clienteCon({ items: 2, ejecutados: 2, controlAsistido: false });

    const resultado = await casos().registrarCsat(ctx, { clienteId, puntaje: 5 });

    assert.equal(resultado.candidataResena, false);
  });

  it('Seguimiento con el ámbito de Clientes: Asesor y Profesional, solo sus clientes; la Auxiliar y Recepción, todas', async () => {
    const { ctx, clienteId } = await clienteCon({ items: 2, ejecutados: 2, controlAsistido: true });
    const resultado = await casos().registrarCsat(ctx, { clienteId, puntaje: 1, comentario: 'No me gustó' });
    const cuentaId = ctx.cuentaId!;
    const asesora = await otraPersona(cuentaId, ['ASESOR']);
    const profesional = await otraPersona(cuentaId, ['PROFESIONAL']);
    const recepcion = await otraPersona(cuentaId, ['RECEPCION']);
    const auxiliar = await otraPersona(cuentaId, ['AUXILIAR']);
    await sembrarProtocolos(comoBaseDatos(pg) as never, cuentaId);
    const protocoloId = (await pg.query<{ id: string }>(`SELECT id FROM protocolos WHERE cuenta_id = $1 AND activo ORDER BY codigo LIMIT 1`, [cuentaId])).rows[0]!.id;

    for (const ajena of [asesora, profesional]) {
      assert.deepEqual((await casos().csatPendientes(ajena)).items, [], 'no ve la encuesta de un cliente ajena');
      assert.deepEqual((await casos().agenda(ajena)).items, []);
      await assert.rejects(casos().marcarCsatAtendida(ajena, resultado.id, {}), ErrorNoEncontrado);
      await assert.rejects(casos().registrarCsat(ajena, { clienteId, puntaje: 5 }), ErrorNoEncontrado);
      await assert.rejects(casos().completar(ajena, randomUUID(), {}), ErrorNoEncontrado);
      await assert.rejects(casos().instanciar(ajena, { protocoloId, clienteId }), ErrorNoEncontrado, 'no le inicia un seguimiento a una ajena');
    }
    assert.equal((await casos().csatPendientes(recepcion)).items.length, 1, 'Recepción ve todas');

    // La Auxiliar ve a todas en Clientes (tiene Agenda y Órdenes de todas): en Seguimiento, igual.
    assert.deepEqual((await casos().csatPendientes(auxiliar)).items.map(i => i.id), [resultado.id], 'la Auxiliar ve la encuesta');
    const iniciado = await casos().instanciar(auxiliar, { protocoloId, clienteId });
    assert.ok(iniciado.tareas > 0, 'la Auxiliar le inicia el seguimiento');
    const lejos = new Date(Date.now() + 700 * 86_400_000).toISOString();
    assert.ok((await casos().agenda(auxiliar, lejos)).items.length >= iniciado.tareas, 'y ve sus tareas');
    assert.deepEqual((await casos().agenda(asesora, lejos)).items, [], 'la asesora sigue sin verlas');

    // El cliente pasa a ser de la asesora (la agendó ella): ahora la ve y la marca.
    await pg.query(`UPDATE citas SET creada_por = $2 WHERE cliente_id = $1`, [clienteId, asesora.actor.id]);
    assert.deepEqual((await casos().csatPendientes(asesora)).items.map(i => i.id), [resultado.id]);
    assert.deepEqual(await casos().marcarCsatAtendida(asesora, resultado.id, {}), { atendida: true });
  });
});

describe('CSAT · bordes del gating operativo', () => {
  for (const estado of ['anulada', 'borrador'] as const) {
    it(`una orden ${estado} no cuenta para el avance del plan`, async () => {
      // 4 de 5 en la emitida (80 %); con los 10 ítems de la ${estado}, serían 4 de 15.
      const { ctx, clienteId } = await clienteCon({
        items: 5,
        ejecutados: 4,
        controlAsistido: true,
        ordenQueNoCuenta: { estado, items: 10 },
      });

      const resultado = await casos().registrarCsat(ctx, { clienteId, puntaje: 4 });

      assert.equal(resultado.candidataResena, true);
    });
  }

  it('una cita con llegada que no es de control no cuenta como control asistido', async () => {
    const { ctx, clienteId } = await clienteCon({
      items: 2,
      ejecutados: 2,
      controlAsistido: false,
      citaQueNoCuenta: { tipo: 'asesoria', estado: 'asistio' },
    });

    const resultado = await casos().registrarCsat(ctx, { clienteId, puntaje: 5 });

    assert.equal(resultado.candidataResena, false);
  });

  it('un control al que no llegó no cuenta como control asistido', async () => {
    const { ctx, clienteId } = await clienteCon({
      items: 2,
      ejecutados: 2,
      controlAsistido: false,
      citaQueNoCuenta: { tipo: 'control', estado: 'no_asistio' },
    });

    const resultado = await casos().registrarCsat(ctx, { clienteId, puntaje: 5 });

    assert.equal(resultado.candidataResena, false);
  });

  it('sin ítems en sus órdenes no hay avance que medir: no queda candidato', async () => {
    const { ctx, clienteId } = await clienteCon({ items: 0, ejecutados: 0, controlAsistido: true });

    const resultado = await casos().registrarCsat(ctx, { clienteId, puntaje: 5 });

    assert.equal(resultado.candidataResena, false);
  });
});
