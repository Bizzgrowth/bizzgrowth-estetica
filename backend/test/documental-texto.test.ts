import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { TIPO_ARCHIVO_DOCX } from '../src/comun/contratos';
import { ControladorDocumental } from '../src/modulos/documental/controlador-documental';
import { extraerTexto } from '../src/modulos/documental/extraer-texto';
import { limpiarTextoLeido, sinTextoLegible, tipoArchivoReal } from '../src/modulos/documental/reglas-documental';
import { INTENTOS_MAXIMOS } from '../src/modulos/documental/trabajo-texto';
import { PERMISO } from '../src/nucleo/decoradores';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { CasosLecturaAsistente } from '../src/modulos/documental/lectura-asistente';
import { Auditor } from '../src/nucleo/auditor';
import { auditoriaDe, contextoDe, crearUsuario } from './apoyo-casos';
import { casosDocumentales, docx, escenarioDocumental, pdf, pdfConTexto, pdfEscaneado, txt } from './apoyo-documental';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Documentos: el texto de los PDF y de los Word (.docx) entra a la búsqueda de texto completo (y, con ella, al
 * asistente de documentos). Archivos inventados armados en la prueba; la lectura real corre con pdf.js y mammoth en
 * su hilo, sin red.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

async function fila(id: string) {
  return (await pg.query<{ texto: string | null; texto_estado: string | null; texto_paginas: number | null; texto_detalle: string | null; texto_intentos: number }>(
    `SELECT texto, texto_estado, texto_paginas, texto_detalle, texto_intentos FROM documental_documentos WHERE id = $1`,
    [id],
  )).rows[0]!;
}

describe('Documentos · reglas de la lectura de texto', () => {
  it('reconoce un Word .docx por su contenido y rechaza uno con macros aunque se llame .docx', () => {
    assert.equal(tipoArchivoReal(docx(['Hola']).buffer), TIPO_ARCHIVO_DOCX);
    assert.equal(tipoArchivoReal(docx(['Hola'], 'trampa.docx', true).buffer), null);
    assert.equal(tipoArchivoReal(pdfConTexto([['Hola']]).buffer), 'application/pdf');
  });

  it('limpia el texto leído (nulos, guiones invisibles, espacios y líneas en blanco) y lo recorta', () => {
    assert.equal(limpiarTextoLeido('Este\u0000ri­lizar   el\t equipo\r\n\n\n\n  Fin '), 'Este rilizar el equipo\n\nFin');
    assert.equal(limpiarTextoLeido('a'.repeat(250_000)).length, 200_000);
  });

  it('da por «sin texto legible» un PDF con menos de 20 letras por página', () => {
    assert.equal(sinTextoLegible('Página 1   Página 2', 2), true);
    assert.equal(sinTextoLegible('Protocolo de esterilización de equipos de la sala', 1), false);
  });
});

describe('Documentos · lectura real de PDF y Word (pdf.js y mammoth en su hilo)', () => {
  it('lee un PDF con tildes, cuenta sus páginas y respeta el tope de páginas', async () => {
    const r = await extraerTexto('application/pdf', pdfConTexto([['Protocolo de esterilización', 'Autoclave a 134 grados (ciclo largo)'], ['Limpieza diaria del consultorio']]).buffer);
    assert.equal(r.estado, 'leido');
    assert.ok(r.estado === 'leido' && r.texto.includes('Protocolo de esterilización') && r.texto.includes('Limpieza diaria'));
    assert.equal(r.estado === 'leido' && r.paginas, 2);
    const tope = await extraerTexto('application/pdf', pdfConTexto([['Primera página con bastante texto legible'], ['Segunda página con bastante texto legible'], ['Tercera fuera del tope']]).buffer, { paginasMaximas: 2 });
    assert.equal(tope.estado, 'leido');
    assert.ok(tope.estado === 'leido' && !tope.texto.includes('Tercera'));
    assert.equal(tope.estado === 'leido' && tope.detalle, 'Se leyeron las primeras 2 de 3 páginas.');
  });

  it('un PDF escaneado queda «sin texto legible»; uno dañado o que tarda demasiado, en error; un Word se lee', async () => {
    const escaneo = await extraerTexto('application/pdf', pdfEscaneado(3).buffer);
    assert.equal(escaneo.estado, 'sin_texto');
    assert.equal(escaneo.estado === 'sin_texto' && escaneo.paginas, 3);
    assert.deepEqual(await extraerTexto('application/pdf', Buffer.from('%PDF-1.4 sin estructura')), { estado: 'error', detalle: 'El archivo está dañado o no es un PDF válido.' });
    assert.deepEqual(await extraerTexto('application/pdf', pdfConTexto([['Lento']]).buffer, { tiempoMaximoMs: 1 }), { estado: 'error', detalle: 'El archivo tardó demasiado en leerse.' });
    const word = await extraerTexto(TIPO_ARCHIVO_DOCX, docx(['Manual de bioseguridad', 'Lavado de manos & guantes']).buffer);
    assert.deepEqual(word, { estado: 'leido', texto: 'Manual de bioseguridad\n\nLavado de manos & guantes', paginas: null, detalle: null });
  });
});

describe('Documentos · cola de lectura, búsqueda y estados en la pantalla', () => {
  it('al subir, el PDF queda en la cola; el worker lo lee y la búsqueda lo encuentra por su contenido', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const subido = await c.documentos.cargar(e.ctx.admin, { categoria: 'otro', titulo: 'Protocolo PR-07' }, pdfConTexto([['Protocolo de esterilización por autoclave', 'Registro de indicadores biológicos']]));
    assert.equal(subido.lecturaTexto, 'pendiente');
    assert.equal((await c.busqueda.buscar(e.ctx.admin, { q: 'indicadores biológicos' })).items.length, 0);

    assert.ok((await c.texto.vuelta()) >= 1);
    const leido = await fila(subido.id);
    assert.equal(leido.texto_estado, 'leido');
    assert.equal(leido.texto_paginas, 1);
    assert.match(leido.texto ?? '', /indicadores biológicos/);
    const r = await c.busqueda.buscar(e.ctx.admin, { q: 'indicadores biologicos' });
    assert.deepEqual(r.items.map(i => i.id), [subido.id]);
    assert.equal(r.items[0]!.lecturaTexto, 'leido');
    const auditoria = (await auditoriaDe(pg, 'documental_texto_leido')).filter(a => a.recurso_id === subido.id);
    assert.equal(auditoria.length, 1);
    assert.equal(auditoria[0]!.despues.estado, 'leido');
    assert.equal(JSON.stringify(auditoria[0]!.despues).includes('esterilización'), false, 'la auditoría no lleva el contenido');
  });

  it('Word se lee y se busca; escaneado queda «sin texto legible»; contratos (sensible) quedan reservados sin texto', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const word = await c.documentos.cargar(e.ctx.admin, { categoria: 'capacitacion', titulo: 'Manual de inducción' }, docx(['Inducción al manejo de residuos hospitalarios']));
    const escaneo = await c.documentos.cargar(e.ctx.admin, { categoria: 'permiso', titulo: 'Resolución escaneada' }, pdfEscaneado(2));
    const contrato = await c.documentos.cargar(e.ctx.admin, { categoria: 'contrato', titulo: 'Contrato de arrendamiento' }, pdfConTexto([['Canon mensual de arrendamiento del local']]));
    assert.equal(word.archivo?.tipoMime, TIPO_ARCHIVO_DOCX);
    assert.equal(contrato.lecturaTexto, 'reservado');
    while ((await c.texto.vuelta()) > 0);

    assert.equal((await fila(word.id)).texto_estado, 'leido');
    assert.deepEqual((await c.busqueda.buscar(e.ctx.admin, { q: 'residuos hospitalarios' })).items.map(i => i.id), [word.id]);
    const sinTexto = await c.documentos.detalle(e.ctx.admin, escaneo.id);
    assert.equal(sinTexto.lecturaTexto, 'sin_texto');
    assert.match(sinTexto.lecturaTextoDetalle ?? '', /Sin texto legible/);
    assert.equal((await fila(escaneo.id)).texto, null);
    assert.equal((await fila(contrato.id)).texto, null);
    assert.equal((await c.busqueda.buscar(e.ctx.admin, { q: 'canon mensual' })).items.length, 0);
    await assert.rejects(
      c.documentos.cargar(e.ctx.admin, { categoria: 'otro', titulo: 'Word con macros' }, docx(['x'], 'macros.docx', true)),
      (error: unknown) => error instanceof ErrorValidacion,
    );
  });

  it('«Leer el texto de los documentos ya subidos»: solo administración, con progreso y auditoría', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const viejo = await c.documentos.cargar(e.ctx.admin, { categoria: 'permiso', titulo: 'Permiso anterior' }, pdfConTexto([['Distintivo de permiso vigente del prestador']]));
    const danado = await c.documentos.cargar(e.ctx.admin, { categoria: 'licencia', titulo: 'Licencia dañada' }, pdf());
    const nota = await c.documentos.cargar(e.ctx.admin, { categoria: 'otro', titulo: 'Nota de texto' }, txt('Turnos de la sala de servicios'));
    // Como si se hubieran subido antes de que el CRM leyera los PDF.
    await pg.query(`UPDATE documental_documentos SET texto_estado = NULL WHERE id = ANY($1::uuid[])`, [[viejo.id, danado.id]]);
    assert.equal(nota.lecturaTexto, 'leido');

    await assert.rejects(c.texto.pedir(e.ctx.asesor), ErrorProhibido);
    await assert.rejects(c.texto.progreso(e.ctx.asesor), ErrorProhibido);
    assert.deepEqual(await c.texto.progreso(e.ctx.admin), { total: 2, sinLeer: 2, enCola: 0, leidos: 0, sinTexto: 0, errores: 0, reservados: 0 });

    const pedido = await c.texto.pedir(e.ctx.admin);
    assert.equal(pedido.pedidos, 2);
    assert.equal(pedido.progreso.enCola, 2);
    const registro = (await auditoriaDe(pg, 'documental_lectura_texto_pedida')).at(-1)!;
    assert.equal(registro.actor_id, e.ids.admin);
    assert.equal(registro.despues.pedidos, 2);

    while ((await c.texto.vuelta()) > 0);
    const progreso = await c.texto.progreso(e.ctx.admin);
    assert.deepEqual(progreso, { total: 2, sinLeer: 0, enCola: 0, leidos: 1, sinTexto: 0, errores: 1, reservados: 0 });
    assert.equal((await fila(danado.id)).texto_detalle, 'El archivo está dañado o no es un PDF válido.');
    assert.equal((await c.busqueda.buscar(e.ctx.admin, { q: 'distintivo del prestador' })).items[0]?.id, viejo.id);

    // Pedirlo otra vez solo vuelve a poner en la cola lo que falló.
    assert.equal((await c.texto.pedir(e.ctx.admin)).pedidos, 1);
    while ((await c.texto.vuelta()) > 0);
  });

  it('lo que quedó «leyendo» se retoma; al pasar los intentos queda en error sin volver a leerlo', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    let lecturas = 0;
    c.texto.lector = async () => {
      lecturas += 1;
      return { estado: 'leido', texto: 'Texto retomado de prueba', paginas: 1, detalle: null };
    };
    const retomado = await c.documentos.cargar(e.ctx.admin, { categoria: 'otro', titulo: 'Retomado' }, pdfConTexto([['x']]));
    const agotado = await c.documentos.cargar(e.ctx.admin, { categoria: 'otro', titulo: 'Agotado' }, pdfConTexto([['y']]));
    await pg.query(`UPDATE documental_documentos SET texto_estado = 'leyendo', texto_tomado_en = now() - interval '11 minutes', texto_intentos = 1 WHERE id = $1`, [retomado.id]);
    await pg.query(`UPDATE documental_documentos SET texto_estado = 'leyendo', texto_tomado_en = now() - interval '11 minutes', texto_intentos = $2 WHERE id = $1`, [agotado.id, INTENTOS_MAXIMOS]);
    while ((await c.texto.vuelta()) > 0);
    assert.equal(lecturas, 1);
    assert.deepEqual({ ...(await fila(retomado.id)), texto_intentos: undefined }, { texto: 'Texto retomado de prueba', texto_estado: 'leido', texto_paginas: 1, texto_detalle: null, texto_intentos: undefined });
    assert.equal((await fila(agotado.id)).texto_estado, 'error');
  });

  it('182 · «Lo que lee el asistente»: Dirección enciende contratos y su texto se lee y se busca; al apagar se borra', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const lectura = new CasosLecturaAsistente(c.db as never, new Auditor(c.db as never));
    const direccionId = await crearUsuario(pg, e.cuentaId, 'Dirección');
    await pg.query(`UPDATE usuarios SET rol = 'owner', cuenta_id = NULL WHERE id = $1`, [direccionId]);
    const direccion = contextoDe(e.cuentaId, direccionId, 'owner', 'Dirección');
    const contrato = await c.documentos.cargar(e.ctx.admin, { categoria: 'contrato', titulo: 'Contrato de suministro' }, pdfConTexto([['Cláusula de penalidad por entrega tardía']]));
    const nota = await c.documentos.cargar(e.ctx.admin, { categoria: 'contrato', titulo: 'Nota del contrato' }, txt('Renovación automática cada doce meses'));
    assert.deepEqual([contrato.lecturaTexto, nota.lecturaTexto], ['reservado', 'reservado']);

    const vista = await lectura.vista(e.ctx.admin);
    assert.equal(vista.puedeCambiar, false);
    const de = (codigo: string) => vista.categorias.find(x => x.codigo === codigo)!;
    assert.deepEqual([de('contrato').fija, de('contrato').lee, de('nomina').lee], [null, false, false]);
    assert.deepEqual([de('permiso').fija, de('historia_negocio').fija], ['si', 'no']);
    await assert.rejects(lectura.cambiar(e.ctx.admin, 'contrato', { lee: true }), ErrorProhibido);
    await assert.rejects(lectura.cambiar(e.ctx.asesor, 'contrato', { lee: true }), ErrorProhibido);
    // Una categoría que no existe es 404 con un texto claro, también para Gestión (no «solo Dirección»).
    for (const quien of [e.ctx.admin, direccion]) {
      await assert.rejects(lectura.cambiar(quien, 'no-existe', { lee: true }), (x: Error) => x instanceof ErrorNoEncontrado && /No existe esa categoría/.test(x.message));
    }
    await assert.rejects(lectura.cambiar(direccion, 'historia_negocio', { lee: true }), ErrorValidacion);
    await assert.rejects(lectura.cambiar(direccion, 'permiso', { lee: false }), ErrorValidacion);

    const encendida = await lectura.cambiar(direccion, 'contrato', { lee: true });
    assert.equal(encendida.categorias.find(x => x.codigo === 'contrato')!.lee, true);
    assert.equal(encendida.categorias.find(x => x.codigo === 'contrato')!.cambiadoPor, 'Dirección');
    while ((await c.texto.vuelta()) > 0);
    assert.equal((await fila(contrato.id)).texto_estado, 'leido');
    assert.equal((await fila(nota.id)).texto, 'Renovación automática cada doce meses');
    assert.deepEqual((await c.busqueda.buscar(e.ctx.admin, { q: 'penalidad entrega tardia' })).items.map(i => i.id), [contrato.id]);
    const nueva = await c.documentos.cargar(e.ctx.admin, { categoria: 'contrato', titulo: 'Otro contrato' }, txt('Pago a treinta días'));
    assert.equal(nueva.lecturaTexto, 'leido');

    await lectura.cambiar(direccion, 'contrato', { lee: false });
    assert.deepEqual([(await fila(contrato.id)).texto, (await fila(contrato.id)).texto_estado], [null, 'reservado']);
    assert.equal((await fila(nueva.id)).texto, null);
    assert.equal((await c.busqueda.buscar(e.ctx.admin, { q: 'penalidad entrega tardia' })).items.length, 0);
    const registros = (await auditoriaDe(pg, 'documental_lectura_asistente_cambiada')).filter(a => a.actor_id === direccionId);
    // La categoría es de toda la plataforma: cuenta también los contratos de las pruebas de arriba.
    assert.deepEqual(registros.map(a => a.despues.lee), [true, false]);
    assert.ok(registros[0]!.despues.documentos >= 2 && registros[1]!.despues.documentos >= 3);
  });

  it('las rutas del progreso y de «Leer el texto…» piden administrar Documentos y van antes de /documentos/:id', () => {
    const reflector = new Reflector();
    const metodos = Object.getOwnPropertyNames(ControladorDocumental.prototype);
    const de = (m: string) => reflector.get(PERMISO, (ControladorDocumental.prototype as unknown as Record<string, () => unknown>)[m]!);
    assert.equal(de('textoProgreso'), 'documento:administrar');
    assert.equal(de('textoLeer'), 'documento:administrar');
    assert.ok(metodos.indexOf('textoProgreso') < metodos.indexOf('detalle'));
    assert.equal(de('lecturaAsistente'), 'documento:administrar');
    assert.equal(de('cambiarLecturaAsistente'), 'documento:administrar');
    assert.ok(metodos.indexOf('lecturaAsistente') < metodos.indexOf('detalle'));
  });

  it('una referencia negocio no puede tener estado de lectura (CHECK de la base)', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const negocio = await c.documentos.cargar(e.ctx.admin, { categoria: 'historia_negocio', titulo: 'Historia en Documenti', referenciaExterna: 'MK-9' });
    assert.equal(negocio.lecturaTexto, null);
    await assert.rejects(pg.query(`UPDATE documental_documentos SET texto_estado = 'pendiente' WHERE id = $1`, [negocio.id]));
  });
});
