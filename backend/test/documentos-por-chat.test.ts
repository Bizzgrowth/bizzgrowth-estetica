import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { PAGINA_ENLACE_VENCIDO, TEXTO_ENVIO_DEFECTO, textoDelEnvio } from '../../contratos/src/index';
import type { PuertoChatwootDocumental } from '../src/modulos/documental/chatwoot-envio-documental';
import { ControladorEnlaceDocumento, FALLOS_MAXIMOS, IntentosEnlace, VENTANA_FALLOS_MS, paginaEnlace } from '../src/modulos/documental/controlador-envio-documental';
import { CasosEnvioDocumental, documentosParaElAgente, esCodigoEnlace, huellaCodigo, nombreDescarga } from '../src/modulos/documental/envio-documental';
import type { PuertoConversacionesPersona } from '../src/modulos/documental/puerto-conversaciones-persona';
import { CasosConversaciones } from '../src/modulos/crm/casos-conversaciones';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, crearLead } from './apoyo-casos';
import { CONFIGURACION_PRUEBA, casosDocumentales, escenarioDocumental, pdf, txt } from './apoyo-documental';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Documentos › «Enviar por chat»: el documento le llega al cliente como un enlace que vence. Se prueba lo que la
 * negocio configura, que solo salgan las categorías marcadas y visibles, que el código no se guarde, que el enlace
 * venza, se gaste y se anule, que cada envío y apertura queden en Auditoría y lo que la IA puede enviar. Chatwoot es
 * un doble; datos inventados.
 */

let pg: PGlite;
const PANEL = 'https://crm.ejemplo.invalid';

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg?.close();
});

interface ChatwootDoble extends PuertoChatwootDocumental {
  mensajes: { conversacion: number; texto: string }[];
  notas: { conversacion: number; texto: string }[];
  falla: boolean;
}

function chatwootDoble(): ChatwootDoble {
  const doble: ChatwootDoble = {
    mensajes: [],
    notas: [],
    falla: false,
    configurado: () => true,
    enviar: async (conversacion, texto) => {
      if (doble.falla) throw new Error('Chatwoot respondió 404');
      doble.mensajes.push({ conversacion, texto });
      return 9000 + doble.mensajes.length;
    },
    nota: async (conversacion, texto) => {
      doble.notas.push({ conversacion, texto });
    },
  };
  return doble;
}

function casosEnvio(chatwoot: PuertoChatwootDocumental = chatwootDoble(), entorno: { CRM_PANEL_URL?: string } = { CRM_PANEL_URL: PANEL }) {
  const db = baseConTransaccion(pg);
  return new CasosEnvioDocumental(db as never, new Auditor(db as never), CONFIGURACION_PRUEBA as never, chatwoot, entorno);
}

/** El código del enlace que salió en el mensaje. */
function codigoDe(texto: string): string {
  const m = /\/api\/d\/([A-Za-z0-9_-]{43})/.exec(texto);
  assert.ok(m, `el mensaje lleva el enlace: ${texto}`);
  return m[1]!;
}

describe('Documentos por chat · configuración', () => {
  it('trae los valores por defecto y solo deja marcar categorías que no son negocios ni sensibles', async () => {
    const e = await escenarioDocumental(pg);
    const envio = casosEnvio();
    const ajustes = await envio.ajustes(e.ctx.admin);
    assert.equal(ajustes.horasVigencia, 24);
    assert.equal(ajustes.aperturas, 3);
    assert.equal(ajustes.texto, TEXTO_ENVIO_DEFECTO);
    assert.deepEqual([...ajustes.categorias].sort(), ['consentimiento_plantilla', 'para_clientes']);
    const posibles = ajustes.categoriasPosibles.map(c => c.codigo);
    for (const reservada of ['consentimiento_firmado', 'historia_negocio', 'contrato', 'nomina']) assert.ok(!posibles.includes(reservada), reservada);

    await assert.rejects(
      envio.cambiarAjustes(e.ctx.admin, { horasVigencia: 24, aperturas: 3, texto: 'Hola {enlace}', categorias: ['historia_negocio'] }),
      ErrorValidacion,
    );
    await assert.rejects(envio.cambiarAjustes(e.ctx.admin, { horasVigencia: 0, aperturas: 11, texto: 'x', categorias: [] }), ErrorValidacion);
    await assert.rejects(
      envio.cambiarAjustes(e.ctx.supervisor, { horasVigencia: 24, aperturas: 3, texto: 'Hola {enlace}', categorias: [] }),
      ErrorProhibido,
    );
    const cambiados = await envio.cambiarAjustes(e.ctx.admin, {
      horasVigencia: 48,
      aperturas: 1,
      texto: 'Te mandamos {documento}: {enlace}',
      categorias: ['para_clientes', 'otro', 'consentimiento_plantilla'],
    });
    assert.equal(cambiados.horasVigencia, 48);
    assert.equal(cambiados.aperturas, 1);
    assert.deepEqual([...cambiados.categorias].sort(), ['consentimiento_plantilla', 'otro', 'para_clientes']);
    const evento = (await pg.query<{ despues: { categorias: string[] } }>(
      `SELECT despues FROM auditoria WHERE accion = 'documental_envio_ajustes_cambiados' AND actor_id = $1`,
      [e.ids.admin],
    )).rows[0];
    assert.ok(evento, 'el cambio queda en Auditoría');
    // Se deja como al nacer para las demás pruebas.
    await envio.cambiarAjustes(e.ctx.admin, { horasVigencia: 24, aperturas: 3, texto: TEXTO_ENVIO_DEFECTO, categorias: ['consentimiento_plantilla', 'para_clientes'] });
  });

  it('el texto sin {enlace} lleva el enlace al final; las marcas se reemplazan', () => {
    const t = textoDelEnvio('Hola, te mandamos {documento}.', { documento: 'Cuidados [EJEMPLO]', enlace: 'https://x.invalid/api/d/abc', vence: '1 de diciembre' });
    assert.equal(t, 'Hola, te mandamos Cuidados [EJEMPLO].\nhttps://x.invalid/api/d/abc');
    const conHora = textoDelEnvio('Sirve hasta el {vence}.', { documento: 'x', enlace: 'https://x.invalid/api/d/abc', vence: '1 de diciembre a las 3:40 p. m.' });
    assert.equal(conHora, 'Sirve hasta el 1 de diciembre a las 3:40 p. m.\nhttps://x.invalid/api/d/abc', 'sin dos puntos seguidos');
  });
});

describe('Documentos por chat · enviar', () => {
  it('envía un documento permitido: el mensaje lleva el enlace, se guarda solo su huella y queda en Auditoría', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doble = chatwootDoble();
    const envio = casosEnvio(doble);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Cuidados después de la plan [EJEMPLO]' }, pdf());
    assert.equal(doc.envioChat?.permitido, true);

    const enviado = await envio.enviar(e.ctx.admin, doc.id, { conversacionId: 321 });
    assert.equal(enviado.estado, 'vigente');
    assert.equal(enviado.conversacionId, 321);
    assert.equal(enviado.aperturasMaximas, 3);
    assert.equal(doble.mensajes.length, 1);
    assert.match(doble.mensajes[0]!.texto, /Cuidados después de la plan \[EJEMPLO\]/);
    const codigo = codigoDe(doble.mensajes[0]!.texto);
    assert.ok(doble.mensajes[0]!.texto.startsWith('Hola, te compartimos'));
    assert.ok(doble.mensajes[0]!.texto.includes(`${PANEL}/api/d/${codigo}`));
    assert.equal(doble.notas.length, 1, 'nota para el equipo');
    assert.doesNotMatch(doble.notas[0]!.texto, /\/api\/d\//, 'la nota no lleva el enlace');

    const guardado = (await pg.query<Record<string, unknown>>(`SELECT * FROM documental_envios WHERE id = $1`, [enviado.id])).rows[0]!;
    assert.equal(guardado['token_hash'], huellaCodigo(codigo));
    assert.ok(!JSON.stringify(guardado).includes(codigo), 'el código no se guarda');
    const evento = (await pg.query<{ despues: Record<string, unknown> }>(
      `SELECT despues FROM auditoria WHERE accion = 'documental_documento_enviado' AND recurso_id = $1`,
      [doc.id],
    )).rows[0]!;
    assert.equal(evento.despues['conversacion'], 321);
    assert.ok(!JSON.stringify(evento.despues).includes(codigo), 'Auditoría no guarda el código');

    const lista = await envio.envios(e.ctx.admin, doc.id);
    assert.equal(lista.items.length, 1);
    assert.equal(lista.items[0]!.enviadoPor, 'Gerencia Admin');
  });

  it('no envía categorías que no se envían, documentos sin archivo ni de categorías que el rol no ve', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const envio = casosEnvio();
    const permiso = await c.documentos.cargar(e.ctx.admin, { categoria: 'permiso', titulo: 'Permiso sede [EJEMPLO]', fechaVencimiento: '2030-01-01' }, pdf());
    assert.equal(permiso.envioChat?.permitido, false);
    await assert.rejects(envio.enviar(e.ctx.admin, permiso.id, { conversacionId: 5 }), ErrorConflicto);
    const firmado = await c.documentos.cargar(e.ctx.admin, { categoria: 'consentimiento_firmado', titulo: 'Consentimiento firmado [EJEMPLO]', referenciaExterna: 'MK-1' });
    await assert.rejects(envio.enviar(e.ctx.admin, firmado.id, { conversacionId: 5 }), ErrorConflicto);
    const permitido = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Política de datos [EJEMPLO]' }, txt('Política inventada'));
    // La asesora no tiene la categoría marcada en «Acceso por rol»: para ella no existe.
    await assert.rejects(envio.enviar(e.ctx.asesor, permitido.id, { conversacionId: 5 }), ErrorNoEncontrado);
    await assert.rejects(envio.enviar(e.ctx.admin, permitido.id, { conversacionId: 0 }), ErrorValidacion);
    // Sin la dirección pública del CRM no hay enlace que armar.
    await assert.rejects(casosEnvio(chatwootDoble(), {}).enviar(e.ctx.admin, permitido.id, { conversacionId: 5 }), ErrorConflicto);
  });

  it('si Chatwoot no lo acepta, el enlace queda «No salió», no abre y queda en Auditoría', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doble = chatwootDoble();
    doble.falla = true;
    const envio = casosEnvio(doble);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Indicaciones fallidas [EJEMPLO]' }, pdf());
    await assert.rejects(envio.enviar(e.ctx.admin, doc.id, { conversacionId: 77 }), ErrorConflicto);
    const [enlace] = (await envio.envios(e.ctx.admin, doc.id)).items;
    assert.equal(enlace?.estado, 'no_salio');
    const fallo = await pg.query(`SELECT 1 FROM auditoria WHERE accion = 'documental_documento_envio_fallido' AND recurso_id = $1`, [doc.id]);
    assert.equal(fallo.rows.length, 1);
  });
});

describe('Documentos por chat · el enlace', () => {
  it('se abre las veces permitidas con el archivo descifrado; después dice que ya se usó; cada apertura en Auditoría', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doble = chatwootDoble();
    const envio = casosEnvio(doble);
    const archivo = pdf('cuidados.pdf');
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Cuidados [EJEMPLO]' }, archivo);
    await envio.enviar(e.ctx.admin, doc.id, { conversacionId: 400 });
    const codigo = codigoDe(doble.mensajes[0]!.texto);
    assert.ok(esCodigoEnlace(codigo));

    const vista = await envio.consultar(codigo);
    assert.equal(vista.estado, 'ok');
    assert.equal(vista.quedan, 3, 'ver la página no gasta aperturas');
    for (let i = 0; i < 3; i++) {
      const r = await envio.abrir(codigo);
      assert.equal(r.estado, 'ok');
      if (r.estado === 'ok') {
        assert.deepEqual(r.contenido, archivo.buffer);
        assert.equal(r.tipoMime, 'application/pdf');
      }
    }
    assert.deepEqual(await envio.abrir(codigo), { estado: 'usado' });
    const aperturas = await pg.query(`SELECT 1 FROM auditoria WHERE accion = 'documental_enlace_abierto' AND recurso_id = $1`, [doc.id]);
    assert.equal(aperturas.rows.length, 3);
    assert.deepEqual(await envio.abrir('x'.repeat(43)), { estado: 'invalido' });
    assert.deepEqual(await envio.abrir('corto'), { estado: 'invalido' });
  });

  it('vence, se anula y deja de servir si el documento se anula o su categoría deja de enviarse', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doble = chatwootDoble();
    const envio = casosEnvio(doble);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Formato de autorización [EJEMPLO]' }, pdf());
    const primero = await envio.enviar(e.ctx.admin, doc.id, { conversacionId: 10 });
    const segundo = await envio.enviar(e.ctx.admin, doc.id, { conversacionId: 11, texto: 'Aquí está: {enlace}' });
    const tercero = await envio.enviar(e.ctx.admin, doc.id, { conversacionId: 12 });
    const [c1, c2, c3] = doble.mensajes.map(m => codigoDe(m.texto));
    assert.equal(doble.mensajes[1]!.texto.startsWith('Aquí está: '), true, 'el texto de este envío');

    await pg.query(`UPDATE documental_envios SET vence_en = now() - interval '1 minute' WHERE id = $1`, [primero.id]);
    assert.deepEqual(await envio.consultar(c1!), { estado: 'vencido' });
    assert.deepEqual(await envio.abrir(c1!), { estado: 'vencido' });

    const anulado = await envio.anular(e.ctx.admin, segundo.id);
    assert.equal(anulado.estado, 'anulado');
    assert.deepEqual(await envio.abrir(c2!), { estado: 'no_disponible' });
    await assert.rejects(envio.anular(e.ctx.admin, segundo.id), ErrorConflicto);

    assert.equal((await envio.consultar(c3!)).estado, 'ok');
    await pg.query(`UPDATE documental_categorias SET se_envia = false WHERE codigo = 'para_clientes'`);
    try {
      assert.deepEqual(await envio.abrir(c3!), { estado: 'no_disponible' });
    } finally {
      await pg.query(`UPDATE documental_categorias SET se_envia = true WHERE codigo = 'para_clientes'`);
    }
    await c.documentos.borrar(e.ctx.admin, doc.id);
    assert.deepEqual(await envio.consultar(c3!), { estado: 'no_disponible' });
    assert.equal(tercero.documentoId, doc.id);
  });

  it('la página: sin caché ni buscadores, el texto de vencido y el código escapado; los intentos fallidos se topan', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doble = chatwootDoble();
    const envio = casosEnvio(doble);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Cuidados <b>piel</b> [EJEMPLO]' }, pdf());
    const enviado = await envio.enviar(e.ctx.admin, doc.id, { conversacionId: 55 });
    const codigo = codigoDe(doble.mensajes[0]!.texto);
    const controlador = new ControladorEnlaceDocumento(envio);
    const respuesta = () => {
      const r = { codigo: 0, cabeceras: {} as Record<string, string>, cuerpo: '' as string | Buffer };
      const res = {
        status(n: number) { r.codigo = n; return res; },
        setHeader(n: string, v: string) { r.cabeceras[n.toLowerCase()] = v; },
        send(b: string | Buffer) { r.cuerpo = b; },
      };
      return { r, res };
    };

    const ok = respuesta();
    await controlador.ver(codigo, { contexto: null as never, ip: '203.0.113.5' }, ok.res);
    assert.equal(ok.r.codigo, 200);
    assert.equal(ok.r.cabeceras['cache-control'], 'no-store, max-age=0');
    assert.match(ok.r.cabeceras['x-robots-tag']!, /noindex/);
    assert.match(String(ok.r.cuerpo), /Cuidados &lt;b&gt;piel&lt;\/b&gt;/);
    assert.match(String(ok.r.cuerpo), /<form method="post">/);
    assert.doesNotMatch(String(ok.r.cuerpo), /documental_|\/var\/|sql/i, 'sin rutas internas');

    const archivo = respuesta();
    await controlador.abrir(codigo, { contexto: null as never, ip: '203.0.113.5' }, archivo.res);
    assert.equal(archivo.r.codigo, 200);
    assert.equal(archivo.r.cabeceras['content-type'], 'application/pdf');
    assert.match(archivo.r.cabeceras['content-disposition']!, /^inline;/);
    assert.equal(archivo.r.cabeceras['cache-control'], 'no-store, max-age=0');

    await pg.query(`UPDATE documental_envios SET vence_en = now() - interval '1 minute' WHERE id = $1`, [enviado.id]);
    const vencido = respuesta();
    await controlador.ver(codigo, { contexto: null as never, ip: '203.0.113.5' }, vencido.res);
    assert.equal(vencido.r.codigo, 410);
    assert.ok(String(vencido.r.cuerpo).includes(PAGINA_ENLACE_VENCIDO));

    const intentos = new IntentosEnlace();
    for (let i = 0; i < FALLOS_MAXIMOS; i++) intentos.fallo('198.51.100.9', 1000);
    assert.equal(intentos.bloqueado('198.51.100.9', 2000), true);
    assert.equal(intentos.bloqueado('198.51.100.10', 2000), false);
    assert.equal(intentos.bloqueado('198.51.100.9', 1000 + 16 * 60_000), false);
    assert.doesNotMatch(paginaEnlace({ mensaje: '<script>' }), /<script>/);
  });
});

describe('Documentos por chat · la IA', () => {
  it('solo ofrece y envía los documentos marcados «La IA lo puede enviar», con su cuándo', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const envio = casosEnvio();
    const marcado = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Cuidados del producto [EJEMPLO]' }, pdf());
    const sinMarcar = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Otro formato [EJEMPLO]' }, pdf());
    const permiso = await c.documentos.cargar(e.ctx.admin, { categoria: 'permiso', titulo: 'Permiso [EJEMPLO]', fechaVencimiento: '2030-01-01' }, pdf());

    await assert.rejects(envio.cambiarIa(e.ctx.admin, marcado.id, { ia: true }), ErrorValidacion, 'pide el cuándo');
    await assert.rejects(envio.cambiarIa(e.ctx.admin, permiso.id, { ia: true, iaCuando: 'cuando lo pida el cliente' }), ErrorValidacion);
    await assert.rejects(envio.cambiarIa(e.ctx.supervisor, marcado.id, { ia: true, iaCuando: 'cuando pregunte por cuidados' }), ErrorProhibido);
    const marca = await envio.cambiarIa(e.ctx.admin, marcado.id, { ia: true, iaCuando: 'cuando pregunte por los cuidados después de la compra' });
    assert.deepEqual(marca, { permitido: true, ia: true, iaCuando: 'cuando pregunte por los cuidados después de la compra' });

    const material = await documentosParaElAgente(baseConTransaccion(pg) as never, e.cuentaId);
    assert.deepEqual(material.map(m => m.id), [marcado.id]);
    assert.equal(material[0]!.clave, `documento-${marcado.id}`);
    assert.equal(material[0]!.tipo, 'documento');

    await assert.rejects(envio.enlaceParaElAgente(sinMarcar.id, { conversacionId: 8 }), ErrorNoEncontrado);
    const r = await envio.enlaceParaElAgente(marcado.id, { conversacionId: 8 });
    assert.match(r.texto, /Cuidados del producto/);
    assert.equal((await envio.consultar(codigoDe(r.texto))).estado, 'ok');
    const evento = (await pg.query<{ actor_id: string | null; despues: { origen: string } }>(
      `SELECT actor_id, despues FROM auditoria WHERE accion = 'documental_documento_enviado' AND recurso_id = $1`,
      [marcado.id],
    )).rows[0]!;
    assert.equal(evento.actor_id, null);
    assert.equal(evento.despues.origen, 'ia');

    await envio.cambiarIa(e.ctx.admin, marcado.id, { ia: false });
    assert.deepEqual(await documentosParaElAgente(baseConTransaccion(pg) as never, e.cuentaId), []);
    await assert.rejects(envio.enlaceParaElAgente(marcado.id, { conversacionId: 8 }), ErrorNoEncontrado);
  });
});

describe('Documentos por chat · a quién y cómo llega', () => {
  it('desde el panel: la persona tiene que verse con el ámbito de quien envía y la conversación ser de ella', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doble = chatwootDoble();
    const db = baseConTransaccion(pg);
    const sincronizador = { todas: () => [], estado: () => ({}) };
    const conversaciones = new CasosConversaciones(db as never, { descifrar: (t: string) => t } as never, new Auditor(db as never), sincronizador as never);
    const conPuerto = (puerto: PuertoConversacionesPersona) =>
      new CasosEnvioDocumental(db as never, new Auditor(db as never), CONFIGURACION_PRUEBA as never, doble, { CRM_PANEL_URL: PANEL }, puerto);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Indicaciones [EJEMPLO]' }, pdf());
    const leadDeOtra = await crearLead(pg, e.cuentaId);
    await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [leadDeOtra, e.ids.admin]);
    const persona = { tipo: 'lead', id: leadDeOtra };

    // Primero el documento: si no existe o el rol no lo ve, 404, sin mirar a la persona ni su conversación.
    const preguntas: number[] = [];
    const espia: PuertoConversacionesPersona = { esDeLaPersona: async (_c, _t, _id, conv) => (preguntas.push(conv), true) };
    const otroDoc = '00000000-0000-4000-8000-000000000000';
    await assert.rejects(conPuerto(espia).enviarDesdeElPanel(e.ctx.admin, otroDoc, { conversacionId: 2 }), ErrorNoEncontrado, 'documento que no existe, aun sin persona');
    await assert.rejects(conPuerto(espia).enviarDesdeElPanel(e.ctx.admin, 'no-es-un-id', { persona, conversacionId: 2 }), ErrorNoEncontrado, 'id que no es de un documento');
    await assert.rejects(conPuerto(espia).enviarDesdeElPanel(e.ctx.asesor, doc.id, { persona, conversacionId: 2 }), ErrorNoEncontrado, 'categoría que la asesora no ve');
    await assert.rejects(conPuerto(espia).enviarDesdeElPanel(e.ctx.asesor, doc.id, { conversacionId: 2 }), ErrorNoEncontrado, 'categoría que no ve, aun sin persona');
    assert.deepEqual(preguntas, [], 'con el documento fuera de su alcance, no se mira la conversación');

    // Con el documento a la vista, la persona.
    await assert.rejects(conPuerto(conversaciones).enviarDesdeElPanel(e.ctx.admin, doc.id, { conversacionId: 2 }), ErrorValidacion, 'sin persona no se envía');
    await pg.query(
      `INSERT INTO documental_rol_categorias (cuenta_id, rol_id, categoria) SELECT $1, id, 'para_clientes' FROM roles WHERE codigo = 'ASESOR'`,
      [e.cuentaId],
    );
    await assert.rejects(conPuerto(conversaciones).enviarDesdeElPanel(e.ctx.asesor, doc.id, { persona, conversacionId: 2 }), ErrorNoEncontrado, 'el lead de otra persona');
    await assert.rejects(
      conPuerto(conversaciones).enviarDesdeElPanel(e.ctx.admin, doc.id, { persona, conversacionId: 2 }),
      (x: Error) => x instanceof ErrorValidacion && /no es de la persona/.test(x.message),
    );
    assert.equal(doble.mensajes.length, 0, 'nada salió a Chatwoot');

    const suya: PuertoConversacionesPersona = { esDeLaPersona: async (_c, _t, id, conv) => id === leadDeOtra && conv === 321 };
    const enviado = await conPuerto(suya).enviarDesdeElPanel(e.ctx.admin, doc.id, { persona, conversacionId: 321 });
    assert.equal(enviado.conversacionId, 321);
    assert.equal(doble.mensajes.length, 1);
  });

  it('el archivo llega con el título del documento, no con el nombre con que se subió; el 429 dice cuándo volver', async () => {
    const e = await escenarioDocumental(pg);
    const c = casosDocumentales(pg);
    const doble = chatwootDoble();
    const envio = casosEnvio(doble);
    const doc = await c.documentos.cargar(e.ctx.admin, { categoria: 'para_clientes', titulo: 'Cuidados: después / antes [EJEMPLO]' }, pdf('Nombre Interno Equipo.pdf'));
    await envio.enviar(e.ctx.admin, doc.id, { conversacionId: 77 });
    const codigo = codigoDe(doble.mensajes[0]!.texto);
    const controlador = new ControladorEnlaceDocumento(envio);
    const respuesta = () => {
      const r = { codigo: 0, cabeceras: {} as Record<string, string[]> };
      const res = {
        status(n: number) { r.codigo = n; return res; },
        setHeader(n: string, v: string) { (r.cabeceras[n.toLowerCase()] ??= []).push(v); },
        send() {},
      };
      return { r, res };
    };

    const archivo = respuesta();
    await controlador.abrir(codigo, { contexto: null as never, ip: '203.0.113.7' }, archivo.res);
    assert.equal(archivo.r.codigo, 200);
    const disposicion = archivo.r.cabeceras['content-disposition']![0]!;
    assert.match(disposicion, /^inline; filename="Cuidados despues antes \[EJEMPLO\]\.pdf"/);
    assert.doesNotMatch(disposicion, /Interno/);
    assert.equal(nombreDescarga('  ', 'image/png'), 'documento.png');
    assert.deepEqual(archivo.r.cabeceras['x-robots-tag'], ['noindex, nofollow, noarchive, nosnippet'], 'una sola vez');

    for (let i = 0; i < FALLOS_MAXIMOS; i++) await controlador.ver('x'.repeat(43), { contexto: null as never, ip: '198.51.100.20' }, respuesta().res);
    const tope = respuesta();
    await controlador.ver(codigo, { contexto: null as never, ip: '198.51.100.20' }, tope.res);
    assert.equal(tope.r.codigo, 429);
    const segundos = Number(tope.r.cabeceras['retry-after']?.[0]);
    assert.ok(segundos > 0 && segundos <= VENTANA_FALLOS_MS / 1000, `Retry-After en segundos: ${segundos}`);
  });
});
