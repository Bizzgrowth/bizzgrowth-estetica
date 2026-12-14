import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosAjustes, ErrorRangoAuditoria } from '../src/modulos/ajustes/casos-ajustes';
import { ControladorAuditoria } from '../src/modulos/http/controladores';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO, SOLO_LEE } from '../src/nucleo/decoradores';
import { baseConTransaccion, contextoDe, crearCuenta, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Auditoría con rango de fechas (rediseño de la pantalla).
 *
 * `GET /auditoria?desde=&hasta=` acepta días del negocio (AAAA-MM-DD) y los dos
 * extremos incluyen el día entero: `desde` desde las 00:00 del negocio, `hasta`
 * hasta las 23:59:59.999. zona del negocio es UTC−5 todo el año, así que el día 10 va de
 * las 05:00 UTC del 10 a las 04:59:59.999 UTC del 11. El tope de 200 se aplica
 * sobre el rango. Fechas mal escritas, inexistentes o al revés → 400.
 */

let pg: PGlite;

function casos(): CasosAjustes {
  const db = baseConTransaccion(pg);
  return new CasosAjustes(db as never, new Auditor(db as never));
}

async function evento(cuentaId: string, ocurridoEn: string, accion = 'login'): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, ocurrido_en) VALUES ($1, $2, NULL, $3, 'sesion', NULL, $4::timestamptz)`,
    [id, cuentaId, accion, ocurridoEn],
  );
  return id;
}

/** Cuatro eventos alrededor de los bordes en la zona del negocio. */
async function escenarioBordes() {
  const cuentaId = await crearCuenta(pg);
  const usuario = await crearUsuario(pg, cuentaId, 'Auditora Prueba');
  const ids = {
    // 23:59:59.999 zona del negocio: todavía es el día 9.
    finDel9: await evento(cuentaId, '2026-11-10T04:59:59.999Z'),
    // 00:00:00.000 zona del negocio: primer instante del 10.
    inicioDel10: await evento(cuentaId, '2026-11-10T05:00:00.000Z'),
    // 23:59:59.999 zona del negocio: último instante del 10.
    finDel10: await evento(cuentaId, '2026-11-11T04:59:59.999Z'),
    // 00:00:00.000 zona del negocio: ya es el 11.
    inicioDel11: await evento(cuentaId, '2026-11-11T05:00:00.000Z'),
  };
  return { cuentaId, ids, ctx: contextoDe(cuentaId, usuario) };
}

const idsDe = (respuesta: { items: Array<Record<string, unknown>> }) => respuesta.items.map(item => item['id']);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('Auditoría · rango de días del negocio', () => {
  it('sin rango devuelve todo, del más reciente al más antiguo', async () => {
    const { ids, ctx, cuentaId } = await escenarioBordes();
    const respuesta = await casos().auditoria(ctx, cuentaId);
    assert.deepEqual(idsDe(respuesta), [ids.inicioDel11, ids.finDel10, ids.inicioDel10, ids.finDel9]);
  });

  it('desde = hasta = un día incluye de las 00:00 a las 23:59:59.999 del negocio, y nada más', async () => {
    const { ids, ctx, cuentaId } = await escenarioBordes();
    const respuesta = await casos().auditoria(ctx, cuentaId, { desde: '2026-11-10', hasta: '2026-11-10' });
    assert.deepEqual(idsDe(respuesta), [ids.finDel10, ids.inicioDel10]);
  });

  it('solo «desde» deja fuera lo anterior a las 00:00 del negocio de ese día', async () => {
    const { ids, ctx, cuentaId } = await escenarioBordes();
    const respuesta = await casos().auditoria(ctx, cuentaId, { desde: '2026-11-10' });
    assert.deepEqual(idsDe(respuesta), [ids.inicioDel11, ids.finDel10, ids.inicioDel10]);
  });

  it('solo «hasta» incluye todo ese día y deja fuera el siguiente', async () => {
    const { ids, ctx, cuentaId } = await escenarioBordes();
    const respuesta = await casos().auditoria(ctx, cuentaId, { hasta: '2026-11-10' });
    assert.deepEqual(idsDe(respuesta), [ids.finDel10, ids.inicioDel10, ids.finDel9]);
  });

  it('cadenas vacías equivalen a no pedir rango', async () => {
    const { ctx, cuentaId } = await escenarioBordes();
    const respuesta = await casos().auditoria(ctx, cuentaId, { desde: '', hasta: '' });
    assert.equal(respuesta.items.length, 4);
  });

  it('un usuario de cuenta no ve eventos de otra cuenta aunque caigan en el rango', async () => {
    const { ids, ctx, cuentaId } = await escenarioBordes();
    const otra = await crearCuenta(pg);
    await evento(otra, '2026-11-10T15:00:00.000Z');
    const respuesta = await casos().auditoria(ctx, cuentaId, { desde: '2026-11-10', hasta: '2026-11-10' });
    assert.deepEqual(idsDe(respuesta), [ids.finDel10, ids.inicioDel10]);
  });

  it('el tope de 200 se aplica sobre el rango: lo más nuevo fuera del rango no le quita sitio', async () => {
    const cuentaId = await crearCuenta(pg);
    const usuario = await crearUsuario(pg, cuentaId, 'Auditora Volumen');
    // 205 eventos (zona del negocio), uno por minuto desde las 08:00.
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, accion, recurso, ocurrido_en)
       SELECT gen_random_uuid(), $1::uuid, 'cliente_leido', 'cliente', '2026-11-03T13:00:00Z'::timestamptz + make_interval(mins => n)
       FROM generate_series(0, 204) AS n`,
      [cuentaId],
    );
    // Cinco más recientes: sin rango ocuparían los primeros puestos.
    for (let i = 0; i < 5; i++) await evento(cuentaId, `2026-11-04T15:0${i}:00.000Z`);

    const ctx = contextoDe(cuentaId, usuario);
    const enRango = await casos().auditoria(ctx, cuentaId, { desde: '2026-11-03', hasta: '2026-11-03' });
    assert.equal(enRango.items.length, 200);
    for (const item of enRango.items) {
      const instante = Date.parse(String(item['ocurridoEn']));
      assert.ok(instante >= Date.parse('2026-11-03T05:00:00.000Z') && instante < Date.parse('2026-11-04T05:00:00.000Z'));
    }
    // Los 200 más recientes del día: el último es el de las 08:05 (n = 5).
    assert.equal(enRango.items[199]!['ocurridoEn'], '2026-11-03T13:05:00.000Z');

    const sinRango = await casos().auditoria(ctx, cuentaId);
    assert.equal(sinRango.items.length, 200);
    assert.equal(sinRango.items[0]!['ocurridoEn'], '2026-11-04T15:04:00.000Z');
  });
});

describe('Auditoría · rango mal pedido (400)', () => {
  async function rechaza(rango: { desde?: unknown; hasta?: unknown }, campo: 'desde' | 'hasta'): Promise<void> {
    const { ctx, cuentaId } = await escenarioBordes();
    await assert.rejects(casos().auditoria(ctx, cuentaId, rango), (error: unknown) => {
      assert.ok(error instanceof ErrorRangoAuditoria);
      assert.equal(error.estadoHttp, 400);
      assert.equal(error.codigo, 'validacion');
      assert.equal(error.message, 'Revisa el rango de fechas.');
      assert.equal(error.detalles[0]?.campo, campo);
      assert.ok((error.detalles[0]?.mensaje ?? '').length > 0);
      return true;
    });
  }

  it('formato distinto de AAAA-MM-DD', async () => {
    await rechaza({ desde: '10-11-2026' }, 'desde');
    await rechaza({ hasta: '2026/11/10' }, 'hasta');
    await rechaza({ desde: '2026-11-10T00:00:00Z' }, 'desde');
    await rechaza({ hasta: 'ayer' }, 'hasta');
  });

  it('días que no existen', async () => {
    await rechaza({ desde: '2026-02-30' }, 'desde');
    await rechaza({ hasta: '2026-13-01' }, 'hasta');
    await rechaza({ hasta: '2026-11-31' }, 'hasta');
  });

  it('parámetro repetido en la URL (llega como lista)', async () => {
    await rechaza({ desde: ['2026-11-10', '2026-11-11'] }, 'desde');
  });

  it('«desde» posterior a «hasta», con el mensaje en el campo «desde»', async () => {
    await rechaza({ desde: '2026-11-11', hasta: '2026-11-10' }, 'desde');
  });
});

describe('Auditoría · controlador', () => {
  it('pasa «desde» y «hasta» de la consulta al caso de uso', async () => {
    const { ids, ctx } = await escenarioBordes();
    const controlador = new ControladorAuditoria(casos());
    const respuesta = await controlador.listar({ contexto: ctx } as never, undefined, '2026-11-10', '2026-11-10');
    assert.deepEqual(idsDe(respuesta), [ids.finDel10, ids.inicioDel10]);
  });

  it('un rango al revés sale del controlador como 400', async () => {
    const { ctx } = await escenarioBordes();
    const controlador = new ControladorAuditoria(casos());
    await assert.rejects(
      controlador.listar({ contexto: ctx } as never, undefined, '2026-11-12', '2026-11-10'),
      (error: unknown) => error instanceof ErrorRangoAuditoria && error.estadoHttp === 400,
    );
  });
});

describe('Auditoría · «Cambios» y «Consultas»: las lecturas no tapan los cambios', () => {
  it('«cambios» deja fuera abrir, leer, consultar y descargar; «consultas» trae solo eso; sin tipo, todo', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Auditora [EJEMPLO]'));
    const cambio = await evento(cuentaId, '2026-11-20T15:00:00Z', 'cita_creada');
    const lectura = await evento(cuentaId, '2026-11-20T15:01:00Z', 'agenda_calendario_leido');
    const consulta = await evento(cuentaId, '2026-11-20T15:02:00Z', 'ejecutados_consultados');
    const exporto = await evento(cuentaId, '2026-11-20T15:03:00Z', 'auditoria_descargada');
    assert.deepEqual(idsDe(await casos().auditoria(ctx, cuentaId, { tipo: 'cambios' })), [exporto, cambio]);
    assert.deepEqual(idsDe(await casos().auditoria(ctx, cuentaId, { tipo: 'consultas' })), [consulta, lectura]);
    assert.equal((await casos().auditoria(ctx, cuentaId, {})).items.length, 4);
    // Un valor desconocido es «todo», no un error.
    assert.equal((await casos().auditoria(ctx, cuentaId, { tipo: 'otro' })).items.length, 4);
  });

  it('el controlador pasa «tipo» al caso de uso', async () => {
    const cuentaId = await crearCuenta(pg);
    const ctx = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Auditora [EJEMPLO]'));
    await evento(cuentaId, '2026-11-20T15:00:00Z', 'cita_creada');
    const lectura = await evento(cuentaId, '2026-11-20T15:01:00Z', 'cliente_leido');
    const respuesta = await new ControladorAuditoria(casos()).listar({ contexto: ctx } as never, undefined, undefined, undefined, 'consultas');
    assert.deepEqual(idsDe(respuesta), [lectura]);
  });
});

describe('Auditoría · «Sobre qué» con nombre, no solo el tipo', () => {
  it('la orden por su número, la persona eliminada por su nombre y el aviso de saldo por su servicio', async () => {
    const cuentaId = await crearCuenta(pg);
    const gestion = await crearUsuario(pg, cuentaId, 'Gestión [EJEMPLO]', ['ADMIN']);
    const cliente = await crearCliente(pg, cuentaId);
    const ordenId = randomUUID();
    await pg.query(`INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, estado) VALUES ($1, $2, $3, 'borrador')`, [ordenId, cuentaId, cliente]);
    const numero = (await pg.query<{ numero: number }>(`SELECT numero FROM ordenes_servicio WHERE id = $1`, [ordenId])).rows[0]!.numero;
    const enOrden = randomUUID();
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, ocurrido_en) VALUES ($1, $2, $3, 'orden_creada', 'orden', $4, '2026-11-20T15:00:00Z')`,
      [enOrden, cuentaId, gestion, ordenId],
    );
    const eliminado = randomUUID();
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, antes, ocurrido_en)
       VALUES ($1, $2, $3, 'usuario_eliminado', 'usuario', $4, '{"rol":"user","estado":"activo","rolNegocio":"ADMIN","persona":"Gerente [EJEMPLO]"}', '2026-11-20T15:01:00Z')`,
      [eliminado, cuentaId, gestion, randomUUID()],
    );
    const saldo = randomUUID();
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, antes, despues, ocurrido_en)
       VALUES ($1, $2, $3, 'saldo_umbral_cambiado', 'saldos_umbrales', '{"proveedor":"elevenlabs","valor":null}', '{"proveedor":"elevenlabs","valor":5000}', '2026-11-20T15:02:00Z')`,
      [saldo, cuentaId, gestion],
    );
    const r = await casos().auditoria(contextoDe(cuentaId, gestion), cuentaId);
    const sobre = (id: string) => r.items.find(i => i['id'] === id)?.['sobre'];
    assert.equal(sobre(enOrden), `N.º ${numero}`);
    assert.equal(sobre(eliminado), 'Gerente [EJEMPLO] · Gestión del negocio');
    assert.equal(sobre(saldo), 'ElevenLabs');
  });
});

describe('Auditoría · quién hizo cada cosa y la descarga del CSV', () => {
  it('la persona del CRM por su nombre; desde Chatwoot, su nombre allí; la IA y el sistema sin nombre', async () => {
    const cuentaId = await crearCuenta(pg);
    const usuario = await crearUsuario(pg, cuentaId, 'Laura Recepción [EJEMPLO]');
    const conActor = randomUUID();
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, ocurrido_en) VALUES ($1, $2, $3, 'cita_creada', 'cita', '2026-11-20T15:00:00Z')`,
      [conActor, cuentaId, usuario],
    );
    const desdeChatwoot = await evento(cuentaId, '2026-11-20T15:01:00Z', 'ia_linea_apagada');
    await pg.query(`INSERT INTO auditoria_contexto (auditoria_id, origen, chatwoot_nombre) VALUES ($1, 'chatwoot', 'Ana Chatwoot [EJEMPLO]')`, [desdeChatwoot]);
    const reservaIa = randomUUID();
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, accion, recurso, despues, ocurrido_en) VALUES ($1, $2, 'agenda_ia_reserva_confirmada', 'agenda_ia_reserva', '{"origen":"agente"}', '2026-11-20T15:02:00Z')`,
      [reservaIa, cuentaId],
    );
    const sistema = await evento(cuentaId, '2026-11-20T15:03:00Z', 'cita_liberada_por_timeout');

    const r = await casos().auditoria(contextoDe(cuentaId, usuario), cuentaId);
    const quien = (id: string) => {
      const e = r.items.find(i => i['id'] === id)!;
      return [e['actorTipo'], e['actorNombre']];
    };
    assert.deepEqual(quien(conActor), ['persona', 'Laura Recepción [EJEMPLO]']);
    assert.deepEqual(quien(desdeChatwoot), ['persona', 'Ana Chatwoot [EJEMPLO]']);
    assert.deepEqual(quien(reservaIa), ['ia', null]);
    assert.deepEqual(quien(sistema), ['sistema', null]);
  });

  it('«Descargar CSV» queda en la auditoría con las filas y los filtros, sin el texto buscado', async () => {
    const { ctx, cuentaId } = await escenarioBordes();
    const controlador = new ControladorAuditoria(casos());
    const ok = await controlador.registrarDescarga({ contexto: ctx } as never, {
      filas: 2, desde: '2026-11-10', hasta: '2026-11-10', recurso: 'sesion', conBusqueda: true, busqueda: 'texto privado',
    });
    assert.deepEqual(ok, { registrada: true });
    const filas = (
      await pg.query<{ actor_id: string; despues: Record<string, unknown> }>(
        `SELECT actor_id, despues FROM auditoria WHERE cuenta_id = $1 AND accion = 'auditoria_descargada'`,
        [cuentaId],
      )
    ).rows;
    assert.equal(filas.length, 1);
    assert.equal(filas[0]!.actor_id, ctx.actor.id);
    assert.deepEqual(filas[0]!.despues, { filas: 2, desde: '2026-11-10', hasta: '2026-11-10', recurso: 'sesion', conBusqueda: true });
    await assert.rejects(
      controlador.registrarDescarga({ contexto: ctx } as never, { filas: 'muchas' }),
      (e: unknown) => (e as { estadoHttp?: number }).estadoHttp === 422,
    );
    const listado = await casos().auditoria(ctx, cuentaId);
    assert.ok(listado.items.some(i => i['accion'] === 'auditoria_descargada' && i['actorTipo'] === 'persona'));
  });

  it('la ruta de la descarga pide auditoria:leer y la puede usar un rol de solo consulta', () => {
    const metodo = ControladorAuditoria.prototype.registrarDescarga;
    assert.equal(Reflect.getMetadata(PERMISO, metodo), 'auditoria:leer');
    assert.equal(Reflect.getMetadata(SOLO_LEE, metodo), true);
  });
});
