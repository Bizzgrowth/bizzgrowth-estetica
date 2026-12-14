import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { PERMISOS, RolAdmin, RolUsuario } from '../../contratos/src/index';
import { CasosCuentas } from '../src/modulos/cuentas/casos-cuentas';
import { estadoDocumento, semaforoVencimiento, terminosDeConsulta, tipoArchivoReal } from '../src/modulos/documental/reglas-documental';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, contextoDe, crearCliente, crearUsuario } from './apoyo-casos';
import { casosDocumentales, enDias, escenarioDocumental, pdf, txt } from './apoyo-documental';
import { aplicar, baseNueva, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';

/**
 * K-20 (frente E-P7): la 043 y el modelo documento ↔ persona ↔ categoría ↔
 * vencimiento, con las categorías negocios solo como referencia y
 * nunca indexadas.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('E-P7 · la 043', () => {


  it('los dos módulos (Documentos y su configuración) están en el catálogo del código y de la base, y la plataforma admin los tiene; user no', async () => {
    for (const codigo of ['documento:leer', 'documento:administrar'] as const) {
      assert.ok((PERMISOS as readonly string[]).includes(codigo), `${codigo} en contratos`);
      const fila = await pg.query(`SELECT 1 FROM permisos WHERE codigo = $1`, [codigo]);
      assert.equal(fila.rows.length, 1, `${codigo} en la tabla permisos`);
      assert.ok(new RolAdmin().puede(codigo), `plataforma admin: ${codigo}`);
      assert.equal(new RolUsuario().puede(codigo), false, `plataforma user no trae ${codigo}`);
    }
  });

  it('matriz (080 y 091): ADMIN Documentos y su configuración; los demás roles de personas, Documentos (ASESOR y AUDITORÍA desde la 091 fila 10)', async () => {
    const filas = await pg.query<{ codigo: string; permisos: string[] }>(
      `SELECT r.codigo, coalesce(array_agg(rp.permiso_codigo ORDER BY rp.permiso_codigo) FILTER (WHERE rp.permiso_codigo LIKE 'documento:%'), '{}') AS permisos
         FROM roles r LEFT JOIN rol_permisos rp ON rp.rol_id = r.id GROUP BY r.codigo`,
    );
    const de = (codigo: string) => filas.rows.find(f => f.codigo === codigo)?.permisos ?? [];
    assert.deepEqual(de('ADMIN'), ['documento:administrar', 'documento:leer']);
    for (const rol of ['SUPERVISOR', 'AUXILIAR', 'RECEPCION', 'PROFESIONAL', 'ASESOR', 'AUDITORIA']) assert.deepEqual(de(rol), ['documento:leer'], rol);
  });

  it('las categorías negocios son ficha del cliente y consentimiento firmado, y son sensibles; la plantilla en blanco no es negocio', async () => {
    const filas = await pg.query<{ codigo: string; negocio: boolean; sensible: boolean }>(`SELECT codigo, negocio, sensible FROM documental_categorias`);
    const negocios = filas.rows.filter(f => f.negocio).map(f => f.codigo).sort();
    assert.deepEqual(negocios, ['consentimiento_firmado', 'historia_negocio']);
    assert.ok(filas.rows.filter(f => f.negocio).every(f => f.sensible));
    assert.equal(filas.rows.find(f => f.codigo === 'consentimiento_plantilla')?.negocio, false);
  });
});

describe('E-P7 · la base rechaza contenido sensible', () => {
  async function documentoDirecto(cuentaId: string, categoria: string, extra: { texto?: string | null; referencia?: string | null } = {}) {
    const id = randomUUID();
    await pg.query(
      `INSERT INTO documental_documentos (id, cuenta_id, categoria, titulo, referencia_externa, texto) VALUES ($1,$2,$3,'Documento de prueba',$4,$5)`,
      [id, cuentaId, categoria, extra.referencia ?? null, extra.texto ?? null],
    );
    return id;
  }

  it('una categoría negocio con texto se rechaza; sin referencia también; con referencia entra sin vector de búsqueda', async () => {
    const { cuentaId } = await escenarioDocumental(pg);
    await assert.rejects(documentoDirecto(cuentaId, 'historia_negocio', { referencia: 'MK-1', texto: 'diagnóstico' }), /categoria_negocio_sin_contenido/);
    await assert.rejects(documentoDirecto(cuentaId, 'consentimiento_firmado'), /categoria_negocio_exige_referencia/);
    const id = await documentoDirecto(cuentaId, 'consentimiento_firmado', { referencia: 'Documenti /consentimientos/123' });
    const fila = await pg.query<{ busqueda: string | null }>(`SELECT busqueda::text FROM documental_documentos WHERE id = $1`, [id]);
    assert.equal(fila.rows[0]?.busqueda, null, 'nunca indexada');
  });

  it('un documento de salud no acepta archivo, ni un documento con archivo puede pasar a categoría negocio', async () => {
    const { cuentaId } = await escenarioDocumental(pg);
    const deSalud = await documentoDirecto(cuentaId, 'historia_negocio', { referencia: 'MK-2' });
    const insertarArchivo = (documentoId: string) =>
      pg.query(
        `INSERT INTO documental_archivos (documento_id, cuenta_id, nombre_archivo, tipo_mime, tamano_bytes, sha256, contenido)
         VALUES ($1,$2,'a.pdf','application/pdf',3,$3,$4)`,
        [documentoId, cuentaId, randomUUID().replace(/-/g, '').padEnd(64, '0'), Buffer.alloc(3 + 28, 0x41)],
      );
    await assert.rejects(insertarArchivo(deSalud), /categoria_negocio_sin_contenido/);
    const normal = await documentoDirecto(cuentaId, 'contrato');
    await insertarArchivo(normal);
    await assert.rejects(
      pg.query(`UPDATE documental_documentos SET categoria = 'historia_negocio', referencia_externa = 'MK-3' WHERE id = $1`, [normal]),
      /categoria_negocio_sin_contenido/,
    );
  });

  it('una categoría negocio no deja de serlo (sin aprobación de indexación excepcional)', async () => {
    await assert.rejects(pg.query(`UPDATE documental_categorias SET negocio = false WHERE codigo = 'historia_negocio'`), /categoria_negocio_no_se_indexa|documental_negocio_es_sensible/);
    await assert.rejects(pg.query(`UPDATE documental_categorias SET negocio = false, sensible = true WHERE codigo = 'historia_negocio'`), /categoria_negocio_no_se_indexa/);
  });

  it('el caso de uso rechaza un archivo en categoría negocio antes de llegar a la base', async () => {
    const { ctx } = await escenarioDocumental(pg);
    const { documentos } = casosDocumentales(pg);
    await assert.rejects(
      documentos.cargar(ctx.admin, { categoria: 'consentimiento_firmado', titulo: 'Consentimiento firmado', referenciaExterna: 'MK-9' }, pdf()),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'archivo'),
    );
  });
});

describe('E-P7 · reglas puras', () => {
  it('vigencia: incompleto, vencido, por vencer (≤ 30 días, el mismo día incluido) y vigente', () => {
    const hoy = '2026-10-27';
    assert.equal(estadoDocumento({ fechaVencimiento: null, exigeVencimiento: true }, hoy), 'incompleto');
    assert.equal(estadoDocumento({ fechaVencimiento: null, exigeVencimiento: false }, hoy), 'vigente');
    assert.equal(estadoDocumento({ fechaVencimiento: '2026-10-26', exigeVencimiento: true }, hoy), 'vencido');
    assert.equal(estadoDocumento({ fechaVencimiento: '2026-10-27', exigeVencimiento: true }, hoy), 'por_vencer');
    assert.equal(estadoDocumento({ fechaVencimiento: '2026-11-26', exigeVencimiento: true }, hoy), 'por_vencer');
    assert.equal(estadoDocumento({ fechaVencimiento: '2026-11-27', exigeVencimiento: true }, hoy), 'vigente');
  });

  it('semáforo: verde > 30, amarillo ≤ 30, rojo ≤ 15 o sin atender, vencido, resuelto', () => {
    assert.equal(semaforoVencimiento({ diasRestantes: 31, estado: 'pendiente', sinAtender: false }), 'verde');
    assert.equal(semaforoVencimiento({ diasRestantes: 30, estado: 'pendiente', sinAtender: false }), 'amarillo');
    assert.equal(semaforoVencimiento({ diasRestantes: 16, estado: 'en_tramite', sinAtender: false }), 'amarillo');
    assert.equal(semaforoVencimiento({ diasRestantes: 15, estado: 'pendiente', sinAtender: false }), 'rojo');
    assert.equal(semaforoVencimiento({ diasRestantes: 45, estado: 'pendiente', sinAtender: true }), 'rojo');
    assert.equal(semaforoVencimiento({ diasRestantes: -1, estado: 'en_tramite', sinAtender: false }), 'vencido');
    assert.equal(semaforoVencimiento({ diasRestantes: -1, estado: 'resuelto', sinAtender: false }), 'resuelto');
  });

  it('tipo real por los primeros bytes: PDF, PNG, JPEG, texto; un binario no pasa', () => {
    assert.equal(tipoArchivoReal(Buffer.from('%PDF-1.7')), 'application/pdf');
    assert.equal(tipoArchivoReal(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
    assert.equal(tipoArchivoReal(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(tipoArchivoReal(Buffer.from('Cámara de comercio\r\n')), 'text/plain');
    assert.equal(tipoArchivoReal(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03])), null, 'un ejecutable MZ');
  });

  it('la consulta quita el relleno y las tildes', () => {
    assert.equal(terminosDeConsulta('¡Búsqueme la cámara de comercio, por favor!'), 'camara comercio');
    assert.equal(terminosDeConsulta('regáleme el documento'), '');
  });
});

describe('E-P7 · carga y modelo documento ↔ persona', () => {
  it('carga un PDF con persona empleada y cliente; la ficha del cliente lo lista con su estado; el nombre del cliente no se copia', async () => {
    const { cuentaId, ctx } = await escenarioDocumental(pg);
    const { documentos } = casosDocumentales(pg);
    const clienteId = await crearCliente(pg, cuentaId);
    const vista = await documentos.cargar(
      ctx.admin,
      {
        categoria: 'capacitacion',
        titulo: 'Certificado de soporte vital básico',
        fechaExpedicion: enDias(-300),
        fechaVencimiento: enDias(20),
        personas: JSON.stringify([{ tipo: 'empleado', nombre: 'Laura Gómez' }, { tipo: 'cliente', clienteId }]),
      },
      pdf('svb.pdf'),
    );
    assert.equal(vista.estado, 'por_vencer');
    assert.equal(vista.archivo?.tipoMime, 'application/pdf');
    assert.equal(vista.personas.length, 2);
    const cliente = vista.personas.find(p => p.tipo === 'cliente');
    assert.equal(cliente?.nombre, null, 'sin nombre del cliente');
    assert.equal(cliente?.clienteId, clienteId);

    const ficha = await documentos.listar(ctx.admin, { clienteId });
    assert.deepEqual(ficha.items.map(i => i.id), [vista.id]);
    const porVencer = await documentos.listar(ctx.admin, { estado: 'por_vencer' });
    assert.ok(porVencer.items.some(i => i.id === vista.id));

    // La misma persona empleada se reutiliza (sin tildes ni mayúsculas).
    const otro = await documentos.cargar(
      ctx.admin,
      { categoria: 'capacitacion', titulo: 'Curso de bioseguridad', personas: [{ tipo: 'empleado', nombre: 'laura gomez' }] },
      pdf(),
    );
    assert.equal(otro.personas[0]?.id, vista.personas.find(p => p.tipo === 'empleado')?.id);
  });

  it('una categoría que exige vencimiento sin fecha queda «incompleto» y aparece en el filtro de pendientes', async () => {
    const { ctx } = await escenarioDocumental(pg);
    const { documentos } = casosDocumentales(pg);
    const vista = await documentos.cargar(ctx.admin, { categoria: 'permiso', titulo: 'Permiso sin fecha' }, pdf());
    assert.equal(vista.estado, 'incompleto');
    const pendientes = await documentos.listar(ctx.admin, { estado: 'incompleto' });
    assert.ok(pendientes.items.some(i => i.id === vista.id));
  });

  it('rechaza un archivo que dice ser PDF y no lo es, y uno repetido en la cuenta (deduplicación por sha256)', async () => {
    const { ctx } = await escenarioDocumental(pg);
    const { documentos } = casosDocumentales(pg);
    const falso = { originalname: 'virus.pdf', mimetype: 'application/pdf', size: 5, buffer: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]) };
    await assert.rejects(documentos.cargar(ctx.admin, { categoria: 'pago', titulo: 'Factura' }, falso), ErrorValidacion);
    const disfrazado = txt('hola');
    disfrazado.mimetype = 'application/pdf';
    await assert.rejects(documentos.cargar(ctx.admin, { categoria: 'pago', titulo: 'Factura' }, disfrazado), ErrorValidacion);
    const archivo = pdf();
    await documentos.cargar(ctx.admin, { categoria: 'pago', titulo: 'Factura octubre' }, archivo);
    await assert.rejects(documentos.cargar(ctx.admin, { categoria: 'pago', titulo: 'Factura otra vez' }, { ...archivo }), ErrorConflicto);
  });

  it('el cliente se asocia por su ficha, nunca por nombre; una ficha de otra cuenta no existe', async () => {
    const { ctx } = await escenarioDocumental(pg);
    const otra = await escenarioDocumental(pg);
    const ajeno = await crearCliente(pg, otra.cuentaId);
    const { documentos } = casosDocumentales(pg);
    await assert.rejects(
      documentos.cargar(ctx.admin, { categoria: 'pago', titulo: 'Recibo', personas: [{ tipo: 'cliente', nombre: 'Ana' }] }, pdf()),
      ErrorValidacion,
    );
    await assert.rejects(
      documentos.cargar(ctx.admin, { categoria: 'pago', titulo: 'Recibo', personas: [{ tipo: 'cliente', clienteId: ajeno }] }, pdf()),
      ErrorNoEncontrado,
    );
  });

  it('una referencia negocio entra sin archivo y con origen Documenti; la persona sin categoría asignada no la carga', async () => {
    const { ctx } = await escenarioDocumental(pg);
    const { documentos } = casosDocumentales(pg);
    const ref = await documentos.cargar(ctx.admin, { categoria: 'historia_negocio', titulo: 'Ficha del cliente (referencia)', referenciaExterna: 'MK-HC-77' });
    assert.equal(ref.archivo, null);
    assert.equal(ref.origen, 'documenti');
    assert.equal(ref.negocio, true);
    await assert.rejects(documentos.cargar(ctx.auxiliar, { categoria: 'contrato', titulo: 'Contrato' }, pdf()), ErrorProhibido);
  });

  it('el archivo se guarda cifrado: en la base no está en claro, la descarga lo devuelve igual y no se puede pasar a otro documento', async () => {
    const { cuentaId, ctx } = await escenarioDocumental(pg);
    const { documentos } = casosDocumentales(pg);
    const archivo = pdf('licencia.pdf');
    const a = await documentos.cargar(ctx.admin, { categoria: 'licencia', titulo: 'Licencia A' }, archivo);
    const b = await documentos.cargar(ctx.admin, { categoria: 'licencia', titulo: 'Licencia B' }, pdf());
    const guardado = await pg.query<{ contenido: Uint8Array; tamano_bytes: number }>(`SELECT contenido, tamano_bytes FROM documental_archivos WHERE documento_id = $1`, [a.id]);
    const bytes = Buffer.from(guardado.rows[0]!.contenido);
    assert.equal(bytes.includes(Buffer.from('%PDF-')), false, 'sin la firma en claro');
    assert.equal(guardado.rows[0]!.tamano_bytes, archivo.buffer.length);
    assert.ok((await documentos.archivo(ctx.admin, a.id)).contenido.equals(archivo.buffer));
    // Un archivo cifrado para A, copiado a B, no se abre (el id va como dato asociado).
    await pg.query(`UPDATE documental_archivos SET contenido = $1 WHERE documento_id = $2 AND cuenta_id = $3`, [bytes, b.id, cuentaId]);
    await assert.rejects(documentos.archivo(ctx.admin, b.id));
  });

  it('un .txt de categoría sensible no deja su texto en el índice; solo los metadatos', async () => {
    const { ctx } = await escenarioDocumental(pg);
    const { documentos } = casosDocumentales(pg);
    const vista = await documentos.cargar(ctx.admin, { categoria: 'nomina', titulo: 'Planilla de octubre' }, txt('salario confidencial'));
    const fila = await pg.query<{ texto: string | null }>(`SELECT texto FROM documental_documentos WHERE id = $1`, [vista.id]);
    assert.equal(fila.rows[0]?.texto, null);
  });

  it('el texto de un .txt no de salud entra al índice', async () => {
    const { ctx } = await escenarioDocumental(pg);
    const { documentos } = casosDocumentales(pg);
    const vista = await documentos.cargar(ctx.admin, { categoria: 'otro', titulo: 'Acta interna' }, txt('Reunión sobre el extintor del segundo piso'));
    const fila = await pg.query<{ si: boolean }>(
      `SELECT busqueda @@ plainto_tsquery('spanish', 'extintor') AS si FROM documental_documentos WHERE id = $1`,
      [vista.id],
    );
    assert.equal(fila.rows[0]?.si, true);
  });
});

describe('E-P7 · eliminar la cuenta', () => {
  it('borra documentos, archivos, personas, vencimientos, avisos, confirmaciones y el log aunque sean inmutables (cascada)', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const clienteId = await crearCliente(pg, e.cuentaId);
    const doc = await c.documentos.cargar(
      e.ctx.admin,
      {
        categoria: 'licencia',
        titulo: 'Licencia por borrar',
        fechaVencimiento: enDias(10),
        personas: [{ tipo: 'cliente', clienteId }, { tipo: 'proveedor', nombre: 'Proveedor [EJEMPLO]' }],
        vencimiento: { responsables: [e.ids.auxiliar, e.ids.supervisor] },
      },
      pdf(),
    );
    await c.documentos.detalle(e.ctx.admin, doc.id);
    await c.alarmas.evaluar(e.cuentaId);
    const v = (await c.vencimientos.listar(e.ctx.admin)).items[0]!;
    await c.vencimientos.confirmar(e.ctx.auxiliar, v.id, { estado: 'en_tramite' });
    await c.documentos.fijarMatriz(e.ctx.admin, { asignaciones: [{ rol: 'AUXILIAR', categoria: 'licencia' }] });

    const ownerId = await crearUsuario(pg, e.cuentaId, 'Dueña');
    const db = baseConTransaccion(pg);
    await new CasosCuentas(db as never, new Auditor(db as never)).eliminar(contextoDe(e.cuentaId, ownerId, 'owner'), e.cuentaId);
    for (const tabla of [
      'documental_documentos', 'documental_archivos', 'documental_personas', 'documental_vencimientos', 'documental_avisos',
      'documental_confirmaciones', 'documental_accesos', 'documental_rol_categorias',
    ]) {
      const filas = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla} WHERE cuenta_id = $1`, [e.cuentaId]);
      assert.equal(filas.rows[0]?.n, 0, tabla);
    }
  });
});
