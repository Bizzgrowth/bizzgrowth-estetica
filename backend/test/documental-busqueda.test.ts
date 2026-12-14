import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { ControladorDocumental, disposicion } from '../src/modulos/documental/controlador-documental';
import { origenDe } from '../src/modulos/documental/acceso-documental';
import { celdaCsv } from '../src/modulos/documental/reglas-documental';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { esDeSoloLectura } from '../src/nucleo/guardia';
import { casosDocumentales, escenarioDocumental, pdf, txt } from './apoyo-documental';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * K-22 (frente E-P7): carga al repositorio propio, búsqueda en lenguaje natural
 * con texto completo de PostgreSQL y pg_trgm, permisos rol ↔
 * categoría con denegación registrada y log de accesos append-only
 * y exportable.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

/** Una cuenta con un corpus de prueba: la cámara de comercio entre distractores, un contrato sensible y una referencia negocio. */
async function corpus() {
  const e = await escenarioDocumental(pg);
  const c = casosDocumentales(pg);
  const cargar = (categoria: string, titulo: string, extra: Record<string, unknown> = {}, archivo = pdf()) =>
    c.documentos.cargar(e.ctx.admin, { categoria, titulo, ...extra }, archivo);
  const camara = await cargar('camara_comercio', 'Certificado de existencia y representación legal 2026', { descripcion: 'Expedido por la CCB' });
  await cargar('permiso', 'Permiso 2026');
  await cargar('licencia', 'Licencia de rayos X sala 2');
  await cargar('capacitacion', 'Curso de comercio electrónico para asesoras');
  await cargar('pago', 'Factura de la cámara frigorífica');
  await cargar('consentimiento_plantilla', 'Consentimiento informado de servicio de ejemplo');
  const contrato = await cargar('contrato', 'Contrato laboral de la auxiliar');
  const negocio = await c.documentos.cargar(e.ctx.admin, { categoria: 'historia_negocio', titulo: 'Cámara de comercio (no debería salir)', referenciaExterna: 'MK-1' });
  return { ...e, ...c, camara, contrato, negocio };
}

async function accesosDe(cuentaId: string, accion?: string) {
  return (await pg.query<{ accion: string; usuario_nombre: string; documento_id: string | null; categoria: string | null; sensible: boolean; consulta: string | null; origen: string | null }>(
    `SELECT accion, usuario_nombre, documento_id, categoria, sensible, consulta, origen FROM documental_accesos
      WHERE cuenta_id = $1 AND ($2::text IS NULL OR accion = $2) ORDER BY ocurrido_en`,
    [cuentaId, accion ?? null],
  )).rows;
}

describe('E-P7 · búsqueda en lenguaje natural', () => {
  it('«búsqueme la cámara de comercio» devuelve el certificado primero, en el top-5, sin la referencia negocio', async () => {
    const k = await corpus();
    const r = await k.busqueda.buscar(k.ctx.admin, { q: 'Búsqueme la cámara de comercio' });
    assert.equal(r.terminos, 'camara comercio');
    assert.ok(r.items.length >= 1 && r.items.length <= 5, `top-5: ${r.items.length}`);
    assert.equal(r.items[0]?.id, k.camara.id, `primero: ${r.items.map(i => i.titulo).join(' | ')}`);
    assert.ok(!r.items.some(i => i.id === k.negocio.id), 'la categoría negocio nunca sale');
    assert.ok(!r.items.some(i => i.negocio));
  });

  it('sin tildes, con una errata y por sinónimo también la encuentra', async () => {
    const k = await corpus();
    for (const q of ['camara de comercio', 'camara de comersio', 'certificado de existencia']) {
      const r = await k.busqueda.buscar(k.ctx.admin, { q });
      assert.ok(r.items.slice(0, 5).some(i => i.id === k.camara.id), `«${q}»: ${r.items.map(i => i.titulo).join(' | ')}`);
    }
  });

  it('busca en el texto de un .txt; sin coincidencias, informa y sugiere categorías; solo relleno es un error de validación', async () => {
    const k = await corpus();
    const acta = await k.documentos.cargar(k.ctx.admin, { categoria: 'otro', titulo: 'Acta del comité' }, txt('Se revisó el extintor del segundo piso'));
    assert.equal((await k.busqueda.buscar(k.ctx.admin, { q: 'extintor' })).items[0]?.id, acta.id);
    const nada = await k.busqueda.buscar(k.ctx.admin, { q: 'xilófono cuántico' });
    assert.equal(nada.items.length, 0);
    const sugerida = await k.busqueda.buscar(k.ctx.admin, { q: 'autorisacion zzz' });
    assert.ok(sugerida.items.length > 0 || sugerida.sugerencias.includes('Permiso'));
    await assert.rejects(k.busqueda.buscar(k.ctx.admin, { q: 'búsqueme el documento' }), ErrorValidacion);
  });

  it('filtros: categoría y modo exacto por nombre', async () => {
    const k = await corpus();
    const soloPagos = await k.busqueda.buscar(k.ctx.admin, { q: 'cámara', categoria: 'pago' });
    assert.ok(soloPagos.items.length >= 1 && soloPagos.items.every(i => i.categoria === 'pago'));
    const exacta = await k.busqueda.buscar(k.ctx.admin, { q: 'rayos x', modo: 'exacta' });
    assert.deepEqual(exacta.items.map(i => i.titulo), ['Licencia de rayos X sala 2']);
  });

  it('responde en menos de 3 s con 300 documentos (PGlite; ESTIMACIÓN para producción)', async () => {
    const k = await corpus();
    for (let i = 0; i < 300; i++) {
      await pg.query(
        `INSERT INTO documental_documentos (id, cuenta_id, categoria, titulo, descripcion) VALUES (gen_random_uuid(), $1, 'otro', $2, $3)`,
        [k.cuentaId, `Documento de relleno ${i} sobre facturas y proveedores`, `Descripción ${i}`],
      );
    }
    const t0 = performance.now();
    const r = await k.busqueda.buscar(k.ctx.admin, { q: 'búsqueme la cámara de comercio' });
    const ms = performance.now() - t0;
    assert.equal(r.items[0]?.id, k.camara.id);
    assert.ok(ms < 3000, `${Math.round(ms)} ms`);
  });
});

describe('E-P7 · permisos rol ↔ categoría', () => {
  it('sin asignación, la auxiliar no ve nada; con «cámara de comercio» asignada, la encuentra y no ve el contrato', async () => {
    const k = await corpus();
    assert.equal((await k.busqueda.buscar(k.ctx.auxiliar, { q: 'cámara de comercio' })).items.length, 0);
    assert.equal((await k.documentos.listar(k.ctx.auxiliar)).items.length, 0);
    await k.documentos.fijarMatriz(k.ctx.admin, { asignaciones: [{ rol: 'AUXILIAR', categoria: 'camara_comercio' }] });
    const r = await k.busqueda.buscar(k.ctx.auxiliar, { q: 'búsqueme la cámara de comercio' });
    assert.equal(r.items[0]?.id, k.camara.id);
    assert.ok(r.items.every(i => i.categoria === 'camara_comercio'));
    const contratos = await k.busqueda.buscar(k.ctx.auxiliar, { q: 'contrato laboral' });
    assert.ok(!contratos.items.some(i => i.id === k.contrato.id));
  });

  it('abrir o descargar un documento de una categoría no asignada: 404 (no se confirma que existe) y «denegado» en el log', async () => {
    const k = await corpus();
    await assert.rejects(k.documentos.detalle(k.ctx.auxiliar, k.contrato.id, '10.0.0.7'), ErrorNoEncontrado);
    await assert.rejects(k.documentos.archivo(k.ctx.auxiliar, k.contrato.id, '10.0.0.7'), ErrorNoEncontrado);
    await assert.rejects(k.busqueda.buscar(k.ctx.auxiliar, { q: 'contrato', categoria: 'contrato' }), ErrorProhibido);
    const denegados = await accesosDe(k.cuentaId, 'denegado');
    assert.equal(denegados.length, 3);
    assert.equal(denegados[0]?.usuario_nombre, 'Secretaría Auxiliar');
    assert.equal(denegados[0]?.documento_id, k.contrato.id);
    assert.equal(denegados[0]?.sensible, true);
    assert.equal(denegados[0]?.origen, '10.0.0.7');
  });

  it('AUDITORÍA ve todas las categorías y no carga: es de solo lectura y la guardia le niega todo POST', async () => {
    const k = await corpus();
    const r = await k.busqueda.buscar(k.ctx.auditoria, { q: 'contrato laboral' });
    assert.equal(r.items[0]?.id, k.contrato.id);
    // Desde la 091 tiene Documentos: quien le niega cargar es la guardia, para todos sus módulos.
    assert.equal(await esDeSoloLectura(comoBaseDatos(pg) as never, k.ctx.auditoria.actor.id), true);
    assert.equal(await esDeSoloLectura(comoBaseDatos(pg) as never, k.ctx.admin.actor.id), false);
  });

  it('la matriz solo acepta roles configurables y categorías del catálogo; el cambio queda en auditoría', async () => {
    const k = await corpus();
    await assert.rejects(k.documentos.fijarMatriz(k.ctx.admin, { asignaciones: [{ rol: 'ADMIN', categoria: 'pago' }] }), ErrorValidacion);
    await assert.rejects(k.documentos.fijarMatriz(k.ctx.admin, { asignaciones: [{ rol: 'AUXILIAR', categoria: 'inventada' }] }), ErrorValidacion);
    const m = await k.documentos.fijarMatriz(k.ctx.admin, { asignaciones: [{ rol: 'RECEPCION', categoria: 'consentimiento_plantilla' }] });
    assert.deepEqual(m.asignaciones, [{ rol: 'RECEPCION', categoria: 'consentimiento_plantilla' }]);
    const auditoria = await pg.query(`SELECT 1 FROM auditoria WHERE accion = 'documental_matriz_cambiada' AND cuenta_id = $1`, [k.cuentaId]);
    assert.equal(auditoria.rows.length, 1);
  });
});

describe('E-P7 · log de accesos', () => {
  it('ver y descargar quedan en el log; una búsqueda con resultados sensibles también; una sin sensibles, no', async () => {
    const k = await corpus();
    await k.documentos.detalle(k.ctx.admin, k.contrato.id, '203.0.113.1');
    const archivo = await k.documentos.archivo(k.ctx.admin, k.contrato.id, '203.0.113.1');
    assert.ok(archivo.contenido.subarray(0, 5).equals(Buffer.from('%PDF-')));
    await k.busqueda.buscar(k.ctx.admin, { q: 'contrato laboral' });
    await k.busqueda.buscar(k.ctx.admin, { q: 'permiso' });
    const log = await accesosDe(k.cuentaId);
    assert.deepEqual(log.map(l => l.accion), ['ver', 'descargar', 'buscar']);
    assert.equal(log[2]?.consulta, 'contrato laboral');
    assert.ok(log.every(l => l.sensible));
  });

  it('es append-only: UPDATE y DELETE se rechazan', async () => {
    const k = await corpus();
    await k.documentos.detalle(k.ctx.admin, k.contrato.id);
    await assert.rejects(pg.query(`UPDATE documental_accesos SET usuario_nombre = 'otra' WHERE cuenta_id = $1`, [k.cuentaId]), /documental_registro_inmutable/);
    await assert.rejects(pg.query(`DELETE FROM documental_accesos WHERE cuenta_id = $1`, [k.cuentaId]), /documental_registro_inmutable/);
  });

  it('exporta CSV (con BOM y celdas seguras) y JSON por rango de fechas; un rango invertido es error', async () => {
    const k = await corpus();
    await k.documentos.detalle(k.ctx.admin, k.contrato.id, '=1+1');
    const csv = await k.documentos.exportarAccesos(k.ctx.admin, { formato: 'csv' });
    assert.ok(csv.contenido.startsWith('﻿ocurrido_en,usuario,accion'));
    assert.match(csv.contenido, /"'=1\+1"/, 'la fórmula queda neutralizada');
    const json = await k.documentos.exportarAccesos(k.ctx.admin, { formato: 'json' });
    assert.equal(JSON.parse(json.contenido)[0].accion, 'ver');
    const vacio = await k.documentos.exportarAccesos(k.ctx.admin, { formato: 'json', desde: '2020-01-01', hasta: '2020-01-31' });
    assert.deepEqual(JSON.parse(vacio.contenido), []);
    await assert.rejects(k.documentos.accesos(k.ctx.admin, { desde: '2026-12-01', hasta: '2026-11-01' }), ErrorValidacion);
    assert.equal(celdaCsv('@SUM(A1)'), `"'@SUM(A1)"`);
  });
});

describe('E-P7 · rutas', () => {
  it('cada ruta de /documentos exige un permiso de documento o de auditoría; ninguna es pública', () => {
    const reflector = new Reflector();
    const permitidos = new Set(['documento:leer', 'documento:administrar', 'auditoria:leer']);
    const metodos = Object.getOwnPropertyNames(ControladorDocumental.prototype).filter(m => m !== 'constructor');
    assert.ok(metodos.length >= 14);
    for (const metodo of metodos) {
      const manejador = (ControladorDocumental.prototype as unknown as Record<string, () => unknown>)[metodo]!;
      assert.notEqual(reflector.get(PUBLICO, manejador), true, `${metodo} no es pública`);
      assert.ok(permitidos.has(reflector.get(PERMISO, manejador)), `${metodo}: ${reflector.get(PERMISO, manejador)}`);
    }
    const de = (m: string) => reflector.get(PERMISO, (ControladorDocumental.prototype as unknown as Record<string, () => unknown>)[m]!);
    assert.equal(de('cargar'), 'documento:leer');
    assert.equal(de('fijarMatriz'), 'documento:administrar');
    assert.equal(de('alarmasEjecutar'), 'documento:administrar');
    assert.equal(de('exportarAccesos'), 'auditoria:leer');
  });

  it('el nombre de descarga no rompe la cabecera y el origen guarda la cadena de X-Forwarded-For', () => {
    assert.equal(disposicion('../../etc/pass"wd.pdf'), `attachment; filename="passwd.pdf"; filename*=UTF-8''passwd.pdf`);
    assert.match(disposicion('Cámara de comercio.pdf'), /filename="Camara de comercio.pdf"; filename\*=UTF-8''C%C3%A1mara%20de%20comercio.pdf/);
    assert.equal(origenDe({ ip: '172.18.0.5', headers: { 'x-forwarded-for': '203.0.113.4,172.18.0.9' } }), '203.0.113.4, 172.18.0.9');
    assert.equal(origenDe({ ip: '172.18.0.5', headers: {} }), '172.18.0.5');
  });
});
