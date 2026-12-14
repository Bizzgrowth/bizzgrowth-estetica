import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { PeticionAgenteDocumental, RespuestaAgenteDocumental } from '../src/comun/contratos';
import {
  APAGADO_ASISTENTE_DOCUMENTAL,
  AsistenteDocumental,
  ClienteAgenteDocumental,
  ControladorAsistenteDocumental,
  DESPEDIDA_ASISTENTE,
  MESES,
  PARECIDOS_PARA_PREGUNTA,
  SALUDO_ASISTENTE,
  SIN_DOCUMENTOS_PARA_PREGUNTA,
  charlaDeLaPregunta,
  extractoDelTexto,
  leerRespuestaAgente,
  mesDeLaPregunta,
  nombrarDocumento,
  rangoDeVencimiento,
  terminosDePregunta,
  vencimientoDeLaPregunta,
  type ClienteAsistenteDocumental,
} from '../src/modulos/documental/asistente-documental';
import { CONTROLADORES_DOCUMENTAL } from '../src/modulos/documental';
import { ControladorDocumental } from '../src/modulos/documental/controlador-documental';
import { PERMISO, SOLO_LEE } from '../src/nucleo/decoradores';
import { ErrorProhibido, ErrorReglaNegocio } from '../src/nucleo/errores-http';
import { casosDocumentales, enDias, escenarioDocumental, pdf, txt } from './apoyo-documental';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Asistente de documentos (P7, «Preguntar a la IA»): el interruptor de «Inteligencia artificial» (apagado por defecto), la
 * recuperación con la búsqueda de siempre y los filtros de vencimiento y categoría, los permisos rol ↔ categoría, las
 * categorías negocios fuera del modelo, las sensibles solo con metadatos, los datos de personas seudonimizados y las
 * citas con su documento. El agente es falso: nada sale a la red. Datos inventados.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

/** El agente de mentira: guarda cada petición y responde lo que diga `responde`. */
function agenteFalso() {
  const peticiones: PeticionAgenteDocumental[] = [];
  let responde: (p: PeticionAgenteDocumental) => RespuestaAgenteDocumental = p => ({
    encontrado: true,
    respuesta: `Según el documento [${p.documentos[0]!.ref}].`,
    citas: [p.documentos[0]!.ref],
    llamadas: 1,
    tokens: 100,
  });
  const cliente: ClienteAsistenteDocumental = {
    async responder(p) {
      peticiones.push(structuredClone(p));
      return responde(p);
    },
  };
  return { cliente, peticiones, cambiar: (f: typeof responde) => (responde = f) };
}

async function encender(cuentaId: string, activo = true) {
  await pg.query(
    `INSERT INTO ia_configuracion (cuenta_id, estado, contenido, version, revision) VALUES ($1, 'publicada', $2::jsonb, 1, 1)
     ON CONFLICT (cuenta_id, estado) DO UPDATE SET contenido = ia_configuracion.contenido || EXCLUDED.contenido`,
    [cuentaId, JSON.stringify({ asistenteDocumentos: { activo } })],
  );
}

/** Una cuenta con el asistente encendido y un corpus: permiso, licencia, póliza que vence hoy, contrato sensible y una referencia negocio. */
async function corpus(o: { encendido?: boolean } = {}) {
  const e = await escenarioDocumental(pg);
  const c = casosDocumentales(pg);
  const agente = agenteFalso();
  const asistente = new AsistenteDocumental(c.db as never, c.busqueda, agente.cliente);
  if (o.encendido !== false) await encender(e.cuentaId);
  const cargar = (categoria: string, titulo: string, extra: Record<string, unknown> = {}, archivo = pdf()) => c.documentos.cargar(e.ctx.admin, { categoria, titulo, ...extra }, archivo);
  const permiso = await cargar(
    'permiso',
    'Permiso sede principal',
    { descripcion: 'Distintivo de permiso', fechaExpedicion: '2025-03-01', fechaVencimiento: enDias(400), personas: [{ tipo: 'empleado', nombre: 'Marta Ejemplo' }] },
    txt('El permiso tiene vigencia de dos años. Responsable: Marta Ejemplo, cédula 1000000001, celular 3001234567.'),
  );
  const licencia = await cargar('licencia', 'Licencia de rayos X sala 2', { fechaVencimiento: enDias(200) });
  const poliza = await cargar('otro', 'Póliza de responsabilidad civil', { fechaVencimiento: enDias(0) });
  const lejana = await cargar('otro', 'Póliza del local', { fechaVencimiento: enDias(70) });
  const contrato = await cargar('contrato', 'Contrato de arrendamiento del local', { descripcion: 'Canon mensual y cláusulas', fechaVencimiento: enDias(0) });
  const negocio = await c.documentos.cargar(e.ctx.admin, { categoria: 'historia_negocio', titulo: 'Ficha del cliente de referencia', referenciaExterna: 'MK-1' });
  return { ...e, ...c, agente, asistente, permiso, licencia, poliza, lejana, contrato, negocio };
}

describe('asistente de documentos · interruptor', () => {
  it('apagado por defecto: dice que está apagado y no llama al agente; encendido y publicado, responde', async () => {
    const k = await corpus({ encendido: false });
    assert.deepEqual(await k.asistente.estado(k.ctx.admin), { encendido: false, sugerencias: [] });
    await assert.rejects(k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Cuál es la vigencia del permiso?' }), (e: unknown) => e instanceof ErrorReglaNegocio && e.message === APAGADO_ASISTENTE_DOCUMENTAL);
    assert.equal(k.agente.peticiones.length, 0);
    await encender(k.cuentaId);
    assert.equal((await k.asistente.estado(k.ctx.admin)).encendido, true);
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Cuál es la vigencia del permiso?' });
    assert.equal(r.encontrado, true);
    await encender(k.cuentaId, false);
    await assert.rejects(k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Cuál es la vigencia del permiso?' }), ErrorReglaNegocio);
  });

  it('la ruta exige documento:leer, la pregunta vale para un rol de solo consulta, y va antes de GET /documentos/:id', () => {
    const proto = ControladorAsistenteDocumental.prototype;
    assert.equal(Reflect.getMetadata(PERMISO, proto.estado), 'documento:leer');
    assert.equal(Reflect.getMetadata(PERMISO, proto.preguntar), 'documento:leer');
    assert.equal(Reflect.getMetadata(SOLO_LEE, proto.preguntar), true);
    assert.ok(CONTROLADORES_DOCUMENTAL.indexOf(ControladorAsistenteDocumental as never) < CONTROLADORES_DOCUMENTAL.indexOf(ControladorDocumental as never));
  });
});

describe('asistente de documentos · recupera y cita', () => {
  it('«¿cuál es la vigencia del permiso?»: le llega el permiso como D1 y la cita sale con su documento', async () => {
    const k = await corpus();
    k.agente.cambiar(() => ({ encontrado: true, respuesta: 'Tiene vigencia de dos años [D1].', citas: ['D1'], llamadas: 1, tokens: 100 }));
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Cuál es la vigencia del permiso?' });
    const p = k.agente.peticiones[0]!;
    assert.equal(p.documentos[0]!.ref, 'D1');
    assert.equal(p.documentos[0]!.titulo, 'Permiso sede principal');
    assert.match(p.documentos[0]!.texto ?? '', /vigencia de dos años/);
    assert.equal(r.encontrado, true);
    assert.equal(r.respuesta, 'Tiene vigencia de dos años [1].');
    assert.deepEqual(r.citas.map(c => c.id), [k.permiso.id]);
    assert.equal(r.citas[0]!.titulo, 'Permiso sede principal');
    assert.equal(r.revisados, p.documentos.length);
  });

  it('«¿qué documentos vencen este mes?»: los que vencen este mes, por fecha; no los de dentro de 70 días', async () => {
    const k = await corpus();
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Qué documentos vencen este mes?' });
    const titulos = k.agente.peticiones[0]!.documentos.map(d => d.titulo);
    assert.ok(titulos.includes('Póliza de responsabilidad civil'));
    assert.ok(titulos.includes('Contrato de arrendamiento del local'));
    assert.ok(!titulos.includes('Póliza del local'));
    assert.ok(!titulos.includes('Permiso sede principal'));
    assert.equal(r.filtros.vencimiento, 'este_mes');
    assert.equal(r.filtros.desde, `${r.hoy.slice(0, 7)}-01`);
  });

  it('«¿cuándo vence la licencia de rayos X?»: el rango sale de la pregunta, pero responde con la licencia aunque no caiga en él', async () => {
    const k = await corpus();
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Cuándo vence la licencia de rayos X?' });
    assert.equal(k.agente.peticiones[0]!.documentos[0]!.titulo, 'Licencia de rayos X sala 2');
    assert.equal(r.filtros.vencimiento, null);
  });

  it('el filtro de vencimiento elegido manda: «vencidos» sin ninguno vencido no llama al agente', async () => {
    const k = await corpus();
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Qué pólizas tenemos?', vencimiento: 'vencidos' });
    assert.equal(r.encontrado, false);
    assert.equal(r.tipo, 'sin_resultados');
    assert.match(r.respuesta, /^Ningún documento de los que puedes ver está vencido\./);
    assert.equal(k.agente.peticiones.length, 0);
  });

  it('si el agente no se apoya en ningún documento, no hay citas y los que leyó quedan como parecidos', async () => {
    const k = await corpus();
    k.agente.cambiar(() => ({ encontrado: false, respuesta: 'No encontramos eso en los documentos que puedes ver.', citas: [], llamadas: 1, tokens: 80 }));
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Cuál es la vigencia del permiso?' });
    assert.equal(r.encontrado, false);
    assert.deepEqual(r.citas, []);
    assert.deepEqual(r.parecidos.map(d => d.id), [k.permiso.id]);
  });

  it('«¿qué vence este mes?», sin elegir nada: los de este mes van al modelo', async () => {
    const k = await corpus();
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿qué vence este mes?' });
    const titulos = k.agente.peticiones[0]!.documentos.map(d => d.titulo);
    assert.ok(titulos.includes('Póliza de responsabilidad civil'));
    assert.ok(!titulos.includes('Póliza del local'));
    assert.equal(r.tipo, 'respuesta');
    assert.equal(r.filtros.vencimiento, 'este_mes');
  });

  it('«¿qué está vencido?» sin ninguno vencido: lo dice en una línea y muestra los próximos que vencen, sin llamar al agente', async () => {
    const k = await corpus();
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿qué está vencido?' });
    assert.equal(k.agente.peticiones.length, 0);
    assert.equal(r.respuesta, 'Ningún documento de los que puedes ver está vencido. Estos son los próximos que vencen:');
    assert.ok(r.parecidos.length > 0 && r.parecidos.length <= 3);
    assert.ok(r.parecidos.some(d => d.id === k.poliza.id));
    assert.ok(r.parecidos.every(d => d.id !== k.negocio.id));
    // Entre los próximos sale el contrato (sensible): la consulta queda en el log.
    const log = await pg.query<{ sensible: boolean }>(`SELECT sensible FROM documental_accesos WHERE cuenta_id = $1 AND accion = 'buscar'`, [k.cuentaId]);
    assert.ok(log.rows.some(f => f.sensible));
  });

  it('«¿qué vence en <mes>?»: el mes nombrado, sin elegir el filtro', async () => {
    const k = await corpus();
    const fecha = (await pg.query<{ f: string }>(`SELECT to_char(fecha_vencimiento, 'YYYY-MM-DD') AS f FROM documental_documentos WHERE id = $1`, [k.lejana.id])).rows[0]!.f;
    const mes = MESES[Number(fecha.slice(5, 7)) - 1]!;
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: `¿Qué vence en ${mes}?` });
    const titulos = k.agente.peticiones[0]!.documentos.map(d => d.titulo);
    assert.ok(titulos.includes('Póliza del local'), JSON.stringify(titulos));
    assert.ok(!titulos.includes('Póliza de responsabilidad civil'));
    assert.equal(r.filtros.desde, `${fecha.slice(0, 7)}-01`);
  });

  it('una cita a una referencia que no se mandó no vale', () => {
    const r = leerRespuestaAgente({ encontrado: true, respuesta: 'x [D1] [D9]', citas: ['D9', 'D1', 'D1'], llamadas: 1, tokens: 3 }, ['D1', 'D2']);
    assert.deepEqual(r.citas, ['D1']);
    assert.throws(() => leerRespuestaAgente({ respuesta: 'sin forma' }, ['D1']));
  });
});

describe('asistente de documentos · saludo y sin resultados', () => {
  it('«hola»: responde amable, sin la IA, con tres preguntas hechas con los documentos que el rol ve', async () => {
    const k = await corpus();
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: 'hola' });
    assert.equal(k.agente.peticiones.length, 0);
    assert.equal(r.tipo, 'saludo');
    assert.equal(r.respuesta, SALUDO_ASISTENTE);
    assert.equal(r.sugerencias.length, 3);
    assert.equal(r.sugerencias[0], '¿Cuándo vence la póliza de responsabilidad civil?');
    assert.equal(r.sugerencias[1], '¿Qué documentos vencen este mes?');
    assert.equal(r.sugerencias[2], '¿Qué dice el permiso sede principal?');
    // Las del inicio son las mismas; nunca nombran una categoría sensible ni negocio.
    const estado = await k.asistente.estado(k.ctx.admin);
    assert.deepEqual(estado.sugerencias, r.sugerencias);
    assert.ok(r.sugerencias.every(t => !/contrato|historia/i.test(t)));
    for (const pregunta of ['¿Qué puedes hacer?', 'ayuda', 'Buenos días']) {
      assert.equal((await k.asistente.preguntar(k.ctx.admin, { pregunta })).tipo, 'saludo', pregunta);
    }
    const gracias = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¡Gracias!' });
    assert.equal(gracias.respuesta, DESPEDIDA_ASISTENTE);
    assert.equal(k.agente.peticiones.length, 0);
  });

  it('un rol sin documentos recibe las preguntas de siempre', async () => {
    const k = await corpus();
    await k.documentos.fijarMatriz(k.ctx.admin, { asignaciones: [{ rol: 'RECEPCION', categoria: 'capacitacion' }] });
    const r = await k.asistente.preguntar(k.ctx.recepcion, { pregunta: 'hola' });
    assert.deepEqual(r.sugerencias, ['¿Qué documentos vencen este mes?', '¿Qué documentos están vencidos?', '¿Qué vence el próximo mes?']);
  });

  it('sin resultados: no culpa ni pide filtros; ofrece hasta 3 de nombre parecido o lo dice en una línea', async () => {
    const k = await corpus();
    const nada = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Dónde está el certificado de bomberos?' });
    assert.equal(k.agente.peticiones.length, 0);
    assert.equal(nada.tipo, 'sin_resultados');
    assert.equal(nada.respuesta, SIN_DOCUMENTOS_PARA_PREGUNTA);
    assert.deepEqual(nada.parecidos, []);
    assert.ok(!/elige|prueba/i.test(nada.respuesta));
    const parecida = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Y la polisa sivil?' });
    assert.equal(k.agente.peticiones.length, 0);
    assert.equal(parecida.respuesta, `${SIN_DOCUMENTOS_PARA_PREGUNTA} ${PARECIDOS_PARA_PREGUNTA}`);
    assert.ok(parecida.parecidos.length >= 1 && parecida.parecidos.length <= 3);
    assert.ok(parecida.parecidos.some(d => d.id === k.poliza.id));
  });
});

describe('asistente de documentos · permisos y categorías', () => {
  it('un rol solo recupera las categorías de su matriz; sin nada que ver, no llama al agente', async () => {
    const k = await corpus();
    await k.documentos.fijarMatriz(k.ctx.admin, { asignaciones: [{ rol: 'RECEPCION', categoria: 'permiso' }] });
    const licencia = await k.asistente.preguntar(k.ctx.recepcion, { pregunta: '¿Cuándo vence la licencia de rayos X?' });
    for (const p of k.agente.peticiones) assert.ok(p.documentos.every(d => d.categoria === 'Permiso'), JSON.stringify(p.documentos.map(d => d.titulo)));
    assert.ok(licencia.citas.every(c => c.id !== k.licencia.id));
    k.agente.peticiones.length = 0;
    const r = await k.asistente.preguntar(k.ctx.recepcion, { pregunta: '¿Qué documentos vencen este mes?' });
    assert.equal(k.agente.peticiones.length, 0);
    assert.equal(r.encontrado, false);
  });

  it('una categoría que el rol no ve: 403 y «denegado» en el log', async () => {
    const k = await corpus();
    await assert.rejects(k.asistente.preguntar(k.ctx.recepcion, { pregunta: '¿Qué contratos tenemos?', categoria: 'contrato' }), ErrorProhibido);
    const log = await pg.query<{ accion: string; categoria: string }>(`SELECT accion, categoria FROM documental_accesos WHERE cuenta_id = $1`, [k.cuentaId]);
    assert.ok(log.rows.some(f => f.accion === 'denegado' && f.categoria === 'contrato'));
    assert.equal(k.agente.peticiones.length, 0);
  });

  it('las categorías negocios no van al modelo: salen como referencia', async () => {
    const k = await corpus();
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Qué historias tenemos?', categoria: 'historia_negocio' });
    assert.equal(k.agente.peticiones.length, 0);
    assert.deepEqual(r.referencias.map(c => c.id), [k.negocio.id]);
    assert.equal(r.encontrado, false);
    await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Qué documentos vencen este mes?' });
    await k.asistente.preguntar(k.ctx.admin, { pregunta: 'ficha del cliente de referencia' }).catch(() => null);
    for (const p of k.agente.peticiones) assert.ok(!JSON.stringify(p).includes('Ficha del cliente'), 'una referencia negocio llegó al modelo');
  });

  it('de una categoría sensible solo van los metadatos, y la consulta queda en el log como sensible', async () => {
    const k = await corpus();
    await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Qué documentos vencen este mes?' });
    const contrato = k.agente.peticiones[0]!.documentos.find(d => d.titulo === 'Contrato de arrendamiento del local')!;
    assert.equal(contrato.descripcion, null);
    assert.equal(contrato.texto, null);
    const log = await pg.query<{ accion: string; sensible: boolean }>(`SELECT accion, sensible FROM documental_accesos WHERE cuenta_id = $1 AND accion = 'buscar'`, [k.cuentaId]);
    assert.ok(log.rows.some(f => f.sensible));
  });
});

describe('asistente de documentos · datos de personas', () => {
  it('el nombre de la persona del documento, la cédula y el celular van tapados; la respuesta los repone', async () => {
    const k = await corpus();
    k.agente.cambiar(p => {
      const texto = p.documentos[0]!.texto ?? '';
      const nombre = /\[NOMBRE_\d+\]/.exec(texto)?.[0] ?? '';
      return { encontrado: true, respuesta: `La responsable es ${nombre} [D1].`, citas: ['D1'], llamadas: 1, tokens: 90 };
    });
    const r = await k.asistente.preguntar(k.ctx.admin, { pregunta: '¿Quién es la responsable del permiso?' });
    const enviado = JSON.stringify(k.agente.peticiones[0]);
    for (const dato of ['Marta', '1000000001', '3001234567']) assert.ok(!enviado.includes(dato), `${dato} llegó al modelo`);
    assert.match(r.respuesta, /La responsable es Marta( Ejemplo)? \[1\]\./);
  });
});

describe('asistente de documentos · reglas puras', () => {
  it('lee el vencimiento de la pregunta', () => {
    assert.equal(vencimientoDeLaPregunta('¿Qué documentos vencen este mes?'), 'este_mes');
    assert.equal(vencimientoDeLaPregunta('¿Qué vence el próximo mes?'), 'proximo_mes');
    assert.equal(vencimientoDeLaPregunta('¿Qué documentos están vencidos?'), 'vencidos');
    assert.equal(vencimientoDeLaPregunta('¿Qué está por vencer?'), 'proximos_30');
    assert.equal(vencimientoDeLaPregunta('¿Cuál es la vigencia del permiso?'), null);
    assert.equal(vencimientoDeLaPregunta('Resume el protocolo de bioseguridad'), null);
  });

  it('saludo, ayuda y despedida no son preguntas de documentos', () => {
    assert.equal(charlaDeLaPregunta('hola'), 'saludo');
    assert.equal(charlaDeLaPregunta('¿Qué puedes hacer?'), 'saludo');
    assert.equal(charlaDeLaPregunta('ayuda'), 'saludo');
    assert.equal(charlaDeLaPregunta('Hola, ¿cómo funciona esto?'), 'saludo');
    assert.equal(charlaDeLaPregunta('¡Muchas gracias!'), 'despedida');
    assert.equal(charlaDeLaPregunta('hola, ¿cuándo vence el permiso?'), null);
    assert.equal(charlaDeLaPregunta('¿Qué documentos vencen este mes?'), null);
    assert.equal(charlaDeLaPregunta('póliza'), null);
  });

  it('el mes nombrado: el próximo con ese mes, el pasado si pregunta en pasado, o el año dicho', () => {
    assert.deepEqual(mesDeLaPregunta('¿Qué vence en diciembre?', '2026-11-28'), { desde: '2026-12-01', hasta: '2026-12-31' });
    assert.deepEqual(mesDeLaPregunta('¿qué vence en noviembre?', '2026-11-28'), { desde: '2026-11-01', hasta: '2026-11-30' });
    assert.deepEqual(mesDeLaPregunta('¿Qué hay que renovar en marzo?', '2026-11-28'), { desde: '2027-03-01', hasta: '2027-03-31' });
    assert.deepEqual(mesDeLaPregunta('¿Qué venció en octubre?', '2026-11-28'), { desde: '2026-10-01', hasta: '2026-10-31' });
    assert.deepEqual(mesDeLaPregunta('vencimientos de febrero de 2028', '2026-11-28'), { desde: '2028-02-01', hasta: '2028-02-29' });
    assert.equal(mesDeLaPregunta('Acta de diciembre', '2026-11-28'), null);
    assert.equal(mesDeLaPregunta('¿Qué vence este mes?', '2026-11-28'), null);
  });

  it('el título como se diría en una pregunta', () => {
    assert.equal(nombrarDocumento('Póliza de responsabilidad civil'), 'la póliza de responsabilidad civil');
    assert.equal(nombrarDocumento('Contrato de arrendamiento'), 'el contrato de arrendamiento');
    assert.equal(nombrarDocumento('Permiso sede principal'), 'el permiso sede principal');
    assert.equal(nombrarDocumento('Estatutos de la sociedad'), 'los estatutos de la sociedad');
    assert.equal(nombrarDocumento('Acta de comité'), 'el acta de comité');
    assert.equal(nombrarDocumento('RUT del negocio'), '«RUT del negocio»');
  });

  it('rangos: el mes, el siguiente (diciembre → enero) y los vencidos hasta ayer', () => {
    assert.deepEqual(rangoDeVencimiento('este_mes', '2026-02-10'), { desde: '2026-02-01', hasta: '2026-02-28' });
    assert.deepEqual(rangoDeVencimiento('proximo_mes', '2026-12-15'), { desde: '2027-01-01', hasta: '2027-01-31' });
    assert.deepEqual(rangoDeVencimiento('vencidos', '2026-03-01'), { desde: null, hasta: '2026-02-28' });
    assert.deepEqual(rangoDeVencimiento('proximos_30', '2026-11-27'), { desde: '2026-11-27', hasta: '2026-12-27' });
  });

  it('de la pregunta solo queda lo que nombra el documento', () => {
    assert.equal(terminosDePregunta('¿Cuál es la vigencia del permiso?'), 'permiso');
    assert.equal(terminosDePregunta('Resume el protocolo de bioseguridad'), 'protocolo bioseguridad');
    assert.equal(terminosDePregunta('¿Qué documentos vencen este mes?'), '');
  });

  it('un texto largo va recortado alrededor de lo que se pregunta', () => {
    const texto = `${'relleno '.repeat(1000)}la bioseguridad exige guantes ${'otro '.repeat(1000)}`;
    const e = extractoDelTexto(texto, 'bioseguridad', 400);
    assert.ok(e.includes('bioseguridad exige guantes'));
    assert.ok(e.length <= 406);
  });

  it('el cliente de verdad no sale sin token de servicio', async () => {
    const cliente = new ClienteAgenteDocumental({ agenteTokenServicio: '' } as never);
    cliente.entorno = { AGENTE_IA_URL: 'http://agente-ia:3000' };
    const original = globalThis.fetch;
    let llamadas = 0;
    globalThis.fetch = (async () => {
      llamadas += 1;
      throw new Error('no debería salir');
    }) as typeof fetch;
    try {
      // El mensaje es para el negocio (sin nombres de variables): dice que la IA no está conectada y a quién avisar.
      await assert.rejects(cliente.responder({ pregunta: 'x', hoy: '2026-11-27', documentos: [] }), /La IA no está conectada al CRM/);
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(llamadas, 0, 'sin token no hay ninguna petición');
  });
});
