import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosIdentidad } from '../src/modulos/identidad/casos-identidad';
import { CasosCampanas } from '../src/modulos/supervision/casos-campanas';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorConflicto, ErrorReglaNegocio } from '../src/nucleo/errores-http';
import { baseConTransaccion, contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (migración 151): eliminar un usuario conserva lo que hizo (la campaña queda, sin autor) y las campañas tienen
 * CRUD real: editar el borrador, duplicar, archivar y borrar (la enviada, solo confirmando). Datos inventados; casos de
 * uso y PostgreSQL (PGlite) reales.
 */

let pg: PGlite;
const db = () => baseConTransaccion(pg);
const auditor = () => new Auditor(db() as never);
const identidad = () => new CasosIdentidad(db() as never, { hash: async (t: string) => t } as never, {} as never, auditor(), {} as never);
const cifradorTransparente = { descifrar: (t: string) => t, cifrar: (t: string) => t };
const campanas = () => new CasosCampanas(db() as never, auditor(), cifradorTransparente as never, { nombre: 'falsa', disponible: async () => true, enviar: async () => ({ idExterno: 'x', estado: 'enviado' }) } as never);

let cuentaId: string;
let autora: string;
let supervisora: string;
let owner: string;

const ctx = (usuario: string): Contexto => contextoDe(cuentaId, usuario, 'user');
const crear = (c: CasosCampanas, nombre = 'Prueba de campaña', usuario = autora) =>
  c.crear(ctx(usuario), { nombre, segmento: 'no_asistio', mensaje: 'Hola, ¿te ayudamos a reagendar tu asesoría?' });

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  autora = await crearUsuario(pg, cuentaId, 'Autora', ['SUPERVISOR']);
  supervisora = await crearUsuario(pg, cuentaId, 'Supervisión', ['SUPERVISOR']);
  owner = randomUUID();
  await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, 'Dueña', $2, 'x', 'owner', NULL)`, [owner, `${owner}@prueba.co`]);
});

after(async () => {
  await pg?.close();
});

describe('Eliminar a un profesional con citas por venir', () => {
  it('no se deja: sus clientes perderían la cita; sin citas por venir sí, y la auditoría guarda quién era', async () => {
    const profesional = await crearProfesional(pg, cuentaId, 'Profesional [EJEMPLO] Se va');
    const usuario = (await pg.query<{ usuario_id: string }>(`SELECT usuario_id FROM profesionales WHERE id = $1`, [profesional])).rows[0]!.usuario_id;
    const cliente = await crearCliente(pg, cuentaId, { telefono: '+573009990001', documento: '1098765432' });
    const cita = await crearCitaDirecta(pg, { cuentaId, clienteId: cliente, profesionalId: profesional, inicio: new Date(Date.now() + 3 * 86_400_000).toISOString() });
    const contextoOwner = { ...contextoDe(cuentaId, owner, 'owner'), actor: { ...contextoDe(cuentaId, owner, 'owner').actor, cuentaId: null } } as Contexto;
    await assert.rejects(identidad().eliminar(contextoOwner, usuario), (e: unknown) => e instanceof ErrorConflicto && /1 cita por venir/.test(e.message));
    await pg.query(`UPDATE citas SET estado = 'cancelada' WHERE id = $1`, [cita]);
    assert.deepEqual(await identidad().eliminar(contextoOwner, usuario), { eliminado: true });
    // Quién era (dato del equipo, no de clientes) y su rol: Auditoría dice a quién se eliminó.
    const traza = await pg.query<{ antes: Record<string, unknown> }>(`SELECT antes FROM auditoria WHERE accion = 'usuario_eliminado' AND recurso_id = $1`, [usuario]);
    assert.equal(traza.rows[0]?.antes['persona'], 'Profesional [EJEMPLO] Se va');
    assert.ok('rolNegocio' in traza.rows[0]!.antes);
  });
});

describe('eliminar un usuario conserva el rastro', () => {
  it('quien escribió y aprobó una campaña se elimina: la campaña sigue, sin autor, y la auditoría queda', async () => {
    const c = campanas();
    const creada = await crear(c, 'Escrita por quien se va');
    await c.preparar(ctx(autora), creada.id);
    await c.aprobar(ctx(supervisora), creada.id, { aprobar: true });
    await pg.query(
      `INSERT INTO cortes_agente (id, cuenta_id, alcance, activado_por, motivo) SELECT $1, $2, 'cuenta', $3, 'prueba'
         WHERE EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'cortes_agente')`,
      [randomUUID(), cuentaId, supervisora],
    ).catch(() => undefined);

    const contextoOwner = { ...contextoDe(cuentaId, owner, 'owner'), actor: { ...contextoDe(cuentaId, owner, 'owner').actor, cuentaId: null } } as Contexto;
    assert.deepEqual(await identidad().eliminar(contextoOwner, supervisora), { eliminado: true });
    assert.deepEqual(await identidad().eliminar(contextoOwner, autora), { eliminado: true });

    const fila = (await pg.query<{ creada_por: string | null; aprobada_por: string | null }>(`SELECT creada_por, aprobada_por FROM campanas WHERE id = $1`, [creada.id])).rows[0];
    assert.deepEqual(fila, { creada_por: null, aprobada_por: null });
    const lista = await campanas().listar(ctx(owner));
    assert.equal(lista.items.find(i => i.id === creada.id)?.creadaPor, 'Usuario eliminado');
    const auditado = await pg.query(`SELECT 1 FROM auditoria WHERE accion = 'usuario_eliminado' AND recurso_id = ANY($1::uuid[])`, [[autora, supervisora]]);
    assert.equal(auditado.rows.length, 2);
  });
});

describe('campañas: editar, duplicar, archivar y borrar', () => {
  let actor: string;
  before(async () => {
    actor = await crearUsuario(pg, cuentaId, 'Gestora', ['ADMIN']);
  });

  it('el borrador se edita y se borra; duplicar da otro borrador a nombre de quien duplica', async () => {
    const c = campanas();
    const creada = await c.crear(ctx(actor), { nombre: 'Primera versión', segmento: 'no_asistio', mensaje: 'Hola, ¿te ayudamos a reagendar tu asesoría?' });
    const editada = await c.editar(ctx(actor), creada.id, { nombre: 'Segunda versión', segmento: 'no_asistio', mensaje: 'Hola, ¿reagendamos tu asesoría esta semana?' });
    assert.equal(editada.nombre, 'Segunda versión');
    const copia = await c.duplicar(ctx(actor), creada.id);
    assert.equal(copia.estado, 'borrador');
    assert.equal(copia.nombre, 'Copia de Segunda versión');
    await assert.rejects(c.archivar(ctx(actor), creada.id, true), ErrorReglaNegocio);
    assert.deepEqual(await c.eliminar(ctx(actor), creada.id, false), { eliminado: true });
    assert.equal((await c.listar(ctx(actor))).items.some(i => i.id === creada.id), false);
  });

  it('la enviada no se edita; se archiva (sale de la lista) y solo se borra confirmando, con auditoría', async () => {
    const c = campanas();
    const creada = await crear(c, 'Prueba autorización', actor);
    await c.preparar(ctx(actor), creada.id);
    await pg.query(`UPDATE campanas SET estado = 'enviada', enviada_en = now(), aprobada_por = $2, aprobada_en = now() WHERE id = $1`, [creada.id, supervisoraAprobadora()]);
    await assert.rejects(c.editar(ctx(actor), creada.id, { nombre: 'Otra', segmento: 'no_asistio', mensaje: 'Hola, ¿reagendamos tu asesoría?' }), ErrorReglaNegocio);

    assert.equal((await c.archivar(ctx(actor), creada.id, true)).archivada, true);
    assert.equal((await c.listar(ctx(actor))).items.some(i => i.id === creada.id), false);
    assert.equal((await c.listar(ctx(actor), undefined, true)).items.some(i => i.id === creada.id), true);
    await c.archivar(ctx(actor), creada.id, false);

    await assert.rejects(c.eliminar(ctx(actor), creada.id, false), ErrorReglaNegocio);
    assert.deepEqual(await c.eliminar(ctx(actor), creada.id, true), { eliminado: true });
    const auditado = await pg.query<{ antes: { estado: string } }>(`SELECT antes FROM auditoria WHERE accion = 'campana_eliminada' AND recurso_id = $1`, [creada.id]);
    assert.equal(auditado.rows[0]?.antes.estado, 'enviada');
  });

  it('una campaña que está saliendo no se archiva ni se borra hasta detenerla', async () => {
    const c = campanas();
    const creada = await crear(c, 'Saliendo ahora', actor);
    await pg.query(`UPDATE campanas SET estado = 'aprobada', aprobada_por = $2, aprobada_en = now(), envio_automatico_desde = now(), envio_automatico_por = $3 WHERE id = $1`, [
      creada.id,
      supervisoraAprobadora(),
      actor,
    ]);
    await assert.rejects(c.eliminar(ctx(actor), creada.id, true), ErrorReglaNegocio);
    await assert.rejects(c.archivar(ctx(actor), creada.id, true), ErrorReglaNegocio);
  });
});

/** Otra persona (no la autora) para la columna `aprobada_por`: la restricción exige que apruebe alguien distinto. */
function supervisoraAprobadora(): string {
  return owner;
}
