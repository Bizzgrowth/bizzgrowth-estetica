import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { CasosAjustes } from '../src/modulos/ajustes/casos-ajustes';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorConflicto, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, crearCliente } from './apoyo-casos';
import { casosDocumentales, escenarioDocumental, pdf, txt } from './apoyo-documental';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Documentos: editar sus datos, borrarlos (o anularlos si su categoría se conserva por ley) y que cargar, editar,
 * borrar y descargar queden en Auditoría con quién lo hizo, su correo y sobre qué, en palabras. Datos inventados.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg?.close();
});

function ajustes(): CasosAjustes {
  const db = baseConTransaccion(pg);
  return new CasosAjustes(db as never, new Auditor(db as never), null, null, cifradorTransparente);
}

describe('Documentos · editar, borrar y anular', () => {
  it('editar cambia título y fechas, deja en Auditoría qué campos cambiaron y el documento se sigue encontrando', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'otro', titulo: 'Acta del comité [EJEMPLO]' }, txt('Revisión del extintor'));
    const editado = await c.documentos.editar(e.ctx.admin, doc.id, {
      titulo: 'Acta del comité de calidad [EJEMPLO]',
      descripcion: null,
      fechaExpedicion: '2026-11-01',
      fechaVencimiento: null,
      referenciaExterna: null,
    });
    assert.equal(editado.titulo, 'Acta del comité de calidad [EJEMPLO]');
    assert.equal(editado.fechaExpedicion, '2026-11-01');
    const evento = (await pg.query<{ actor_id: string; antes: { campos: string[] } }>(
      `SELECT actor_id, antes FROM auditoria WHERE accion = 'documental_documento_editado' AND recurso_id = $1`,
      [doc.id],
    )).rows[0]!;
    assert.equal(evento.actor_id, e.ids.admin);
    assert.deepEqual(evento.antes.campos.sort(), ['fechaExpedicion', 'titulo']);
    await assert.rejects(
      c.documentos.editar(e.ctx.admin, doc.id, { titulo: 'x', descripcion: null, fechaExpedicion: null, fechaVencimiento: null, referenciaExterna: null }),
      ErrorValidacion,
    );
  });

  it('borrar es de quien configura Documentos: borra datos y archivo y deja el título en su evento', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'otro', titulo: 'Circular vieja [EJEMPLO]' }, pdf());
    await assert.rejects(c.documentos.borrar(e.ctx.supervisor, doc.id), ErrorProhibido);
    const resultado = await c.documentos.borrar(e.ctx.admin, doc.id);
    assert.deepEqual(resultado, { resultado: 'borrado', motivo: null });
    assert.equal((await pg.query(`SELECT 1 FROM documental_documentos WHERE id = $1`, [doc.id])).rows.length, 0);
    assert.equal((await pg.query(`SELECT 1 FROM documental_archivos WHERE documento_id = $1`, [doc.id])).rows.length, 0);
    const evento = (await pg.query<{ antes: { titulo: string } }>(
      `SELECT antes FROM auditoria WHERE accion = 'documental_documento_borrado' AND recurso_id = $1`,
      [doc.id],
    )).rows[0]!;
    assert.equal(evento.antes.titulo, 'Circular vieja [EJEMPLO]');
  });

  it('un comprobante de pago se conserva: «Borrar» lo anula, sale de la búsqueda y ya no se edita', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'pago', titulo: 'Comprobante transferencia zafiro [EJEMPLO]' }, txt('Pago de prueba zafiro'));
    const antes = await c.busqueda.buscar(e.ctx.admin, { q: 'zafiro' });
    assert.ok(antes.items.some(i => i.id === doc.id), 'antes se encuentra');
    const resultado = await c.documentos.borrar(e.ctx.admin, doc.id);
    assert.equal(resultado.resultado, 'anulado');
    assert.match(resultado.motivo ?? '', /diez años/);
    const vista = await c.documentos.detalle(e.ctx.admin, doc.id);
    assert.ok(vista.anulado, 'queda marcado como anulado');
    assert.equal(vista.anulado?.por, 'Gerencia Admin');
    const despues = await c.busqueda.buscar(e.ctx.admin, { q: 'zafiro' });
    assert.ok(!despues.items.some(i => i.id === doc.id), 'ya no sale en la búsqueda');
    await assert.rejects(
      c.documentos.editar(e.ctx.admin, doc.id, { titulo: 'Otro título', descripcion: null, fechaExpedicion: null, fechaVencimiento: null, referenciaExterna: null }),
      ErrorConflicto,
    );
    await assert.rejects(c.documentos.borrar(e.ctx.admin, doc.id), ErrorConflicto);
  });
});

describe('Auditoría · quién y sobre qué, en palabras', () => {
  it('cargar, editar, descargar y borrar salen con el nombre y el correo de quien lo hizo y el título del documento', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'otro', titulo: 'Manual de bioseguridad [EJEMPLO]' }, pdf());
    await c.documentos.archivo(e.ctx.admin, doc.id);
    await c.documentos.borrar(e.ctx.admin, doc.id);
    const { items } = await ajustes().auditoria(e.ctx.admin, e.cuentaId);
    const delDocumento = items.filter(i => i['recursoId'] === doc.id);
    assert.deepEqual(
      delDocumento.map(i => i['accion']).sort(),
      ['documental_documento_borrado', 'documental_documento_cargado', 'documental_documento_descargado'],
    );
    for (const item of delDocumento) {
      assert.equal(item['actorNombre'], 'Gerencia Admin');
      assert.equal(item['actorCorreo'], `${e.ids.admin}@prueba.co`);
      assert.equal(item['actorOrigen'], 'crm');
      // Ya borrado, todos sus eventos lo siguen nombrando por el título que guardó el borrado.
      assert.equal(item['sobre'], 'Manual de bioseguridad [EJEMPLO]');
    }
  });

  it('un cliente se nombra con su nombre descifrado, no con su id ni con un valor cifrado', async () => {
    const e = await escenarioDocumental(pg);
    const clienteId = await crearCliente(pg, e.cuentaId, { nombres: 'Lucía', primerApellido: 'Inventada' });
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id) VALUES (gen_random_uuid(), $1, $2, 'cliente_leido', 'cliente', $3)`,
      [e.cuentaId, e.ids.supervisor, clienteId],
    );
    const conClientes = (await ajustes().auditoria(e.ctx.auditoria, e.cuentaId)).items.find(i => i['recursoId'] === clienteId)!;
    assert.equal(conClientes['sobre'], 'Lucía Inventada');
    assert.equal(conClientes['actorNombre'], 'Supervisión');
  });
});
