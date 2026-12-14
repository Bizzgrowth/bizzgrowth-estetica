import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import {
  celularEnTexto,
  normalizarPalabra,
  reglaQueAplica,
  validarEntradaRegla,
  type EstadoRedesSociales,
  type NombreRol,
  type RedSocial,
} from '../../contratos/src/index';
import { idDelCanal } from '../src/modulos/crm/bandejas-redes';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { comentariosDelAviso } from '../src/modulos/redes-sociales/aviso-meta';
import { CasosRedes, ENTORNO_REDES } from '../src/modulos/redes-sociales/casos-redes';
import { ControladorRedes, ControladorWebhookMeta } from '../src/modulos/redes-sociales/controladores-redes';
import { botDeRedes, faltaParaComentarios, firmaMetaValida, configMeta, modoComentarios } from '../src/modulos/redes-sociales/entorno-redes';
import { Auditor } from '../src/nucleo/auditor';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { cifradorTransparente, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (lista única fila 68, M3 «Instagram y Facebook»). Contra PostgreSQL real (PGlite, con la 125 del
 * migrador), la guardia real y HTTP: quien no tiene `redes:administrar` recibe 403 en las cinco rutas y no llega al caso
 * de uso; el receptor de Meta exige la firma; los comentarios se responden solo con los textos de una regla; quien
 * escribe por Instagram sin celular abre un lead con ese origen y, al dar su celular, se une al mismo. Sin Meta real: el
 * cliente de la Graph API es un doble. Datos [EJEMPLO].
 */

let pg: PGlite;
let cuenta: string;
const personas: Record<string, { id: string; rol: NombreRol }> = {};
const sellar = (t: string) => createHmac('sha256', 'prueba').update(t).digest('hex');
const sellador = { hash: sellar };

async function persona(nombre: string, rolesNegocio: string[], plataforma: NombreRol = 'user') {
  const id = await crearUsuario(pg, cuenta, `${nombre} [EJEMPLO]`, rolesNegocio);
  if (plataforma !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, plataforma]);
  personas[nombre] = { id, rol: plataforma };
}

const SIN_PERMISO = ['asesora', 'sinRol', 'supervisora', 'recepcion', 'auditoria', 'profesional', 'auxiliar', 'gestoraEtiquetas', 'gestoraIa'];
const CON_PERMISO = ['admin', 'plataformaAdmin', 'plataformaOwner'];

const SECRETO = 'secreto-de-prueba';
const META = {
  CRM_META_APP_SECRETO: SECRETO,
  CRM_META_TOKEN_VERIFICACION: 'verifica-ejemplo',
  CRM_META_TOKEN_PAGINA: 'token-ejemplo',
  CRM_META_PAGINA_ID: '1000',
  CRM_META_INSTAGRAM_ID: '2000',
  CRM_META_GRAPH_VERSION: 'v27.0',
};

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuenta = await crearCuenta(pg);
  await persona('asesora', ['ASESOR']);
  await persona('sinRol', []);
  await persona('supervisora', ['SUPERVISOR']);
  await persona('recepcion', ['RECEPCION']);
  await persona('auditoria', ['AUDITORIA']);
  await persona('profesional', ['PROFESIONAL']);
  await persona('auxiliar', ['AUXILIAR']);
  await persona('gestoraEtiquetas', ['ETIQUETAS']);
  await persona('gestoraIa', ['IA']);
  await persona('admin', ['ADMIN']);
  await persona('plataformaAdmin', [], 'admin');
  await persona('plataformaOwner', [], 'owner');
});

after(async () => {
  await pg.close();
});

const reglaPrecio = {
  nombre: 'Precio [EJEMPLO]',
  redes: ['instagram', 'facebook'],
  palabras: ['Precio', 'más información'],
  respuestasPublicas: ['Te escribimos por mensaje privado 💕'],
  mensajesPrivados: ['Hola, gracias por escribirnos. ¿Qué servicio te interesa?'],
  // aquí se prueba el camino de la respuesta: todas, sin espera y aunque sea la misma persona (el porcentaje, el
  // tope, la espera y «una por persona» los prueba `meta-desde-crm.test.ts`).
  porcentaje: 100,
  esperaMinima: 0,
  esperaMaxima: 0,
  unaPorPersona: false,
  activa: true,
  orden: 1,
};

describe('reglas, celular y avisos de Meta (sin base)', () => {
  it('valida la regla: nombre, redes, palabras sin repetir, al menos una respuesta, la pública corta y sin marcadores (en versiones)', () => {
    const bien = validarEntradaRegla(reglaPrecio);
    assert.ok(bien.valor);
    assert.deepEqual(bien.valor!.palabras, ['precio', 'mas informacion']);
    const campos = (c: unknown) => validarEntradaRegla(c).detalles.map((d) => d.campo);
    assert.deepEqual(campos({ ...reglaPrecio, nombre: ' ' }), ['nombre']);
    assert.deepEqual(campos({ ...reglaPrecio, redes: [] }), ['redes']);
    assert.deepEqual(campos({ ...reglaPrecio, redes: ['tiktok'] }), ['redes']);
    assert.deepEqual(campos({ ...reglaPrecio, palabras: ['a'] }), ['palabras']);
    assert.deepEqual(campos({ ...reglaPrecio, respuestasPublicas: [], mensajesPrivados: [''] }), ['respuestasPublicas']);
    assert.deepEqual(campos({ ...reglaPrecio, respuestasPublicas: ['x'.repeat(301)] }), ['respuestasPublicas']);
    assert.deepEqual(campos({ ...reglaPrecio, respuestasPublicas: ['Hola {nombre}'] }), ['respuestasPublicas']);
    assert.deepEqual(campos({ ...reglaPrecio, mensajesPrivados: ['Hola [NOMBRE_1]'] }), ['mensajesPrivados']);
    assert.ok(validarEntradaRegla({ ...reglaPrecio, respuestasPublicas: [] }).valor, 'solo privada');
  });

  it('la regla que aplica: palabra completa, sin mayúsculas ni tildes, la de orden menor y solo en su red', () => {
    const reglas = [
      { id: 'b', redes: ['instagram' as RedSocial], palabras: ['precio'], activa: true, orden: 5 },
      { id: 'a', redes: ['instagram' as RedSocial, 'facebook' as RedSocial], palabras: ['asesoria', 'precio'], activa: true, orden: 1 },
      { id: 'c', redes: ['facebook' as RedSocial], palabras: ['oferta'], activa: false, orden: 0 },
    ];
    assert.equal(reglaQueAplica('¿PRECIO de la asesoría?', 'instagram', reglas)?.regla.id, 'a');
    assert.equal(reglaQueAplica('preciosa foto', 'instagram', reglas), null, 'no es la palabra completa');
    assert.equal(reglaQueAplica('Oferta?', 'facebook', reglas), null, 'la apagada no cuenta');
    assert.equal(reglaQueAplica('precio', 'facebook', [reglas[0]!]), null, 'la de Instagram no aplica en Facebook');
    assert.equal(normalizarPalabra('  Más   INFORMACIÓN! '), 'mas informacion');
  });

  it('el celular dentro de un texto: solo celulares colombianos', () => {
    assert.equal(celularEnTexto('mi número es 300 123 4567'), '3001234567');
    assert.equal(celularEnTexto('+57 315-987-6543 gracias'), '3159876543');
    assert.equal(celularEnTexto('cedula 1000000001'), null);
    assert.equal(celularEnTexto('cuesta 350000'), null);
    assert.equal(celularEnTexto('sin número'), null);
  });

  it('la firma de Meta: sha256= y HMAC del cuerpo exacto con la clave de la app', () => {
    const cuerpo = Buffer.from('{"object":"page","entry":[]}', 'utf8');
    const firma = `sha256=${createHmac('sha256', SECRETO).update(cuerpo).digest('hex')}`;
    assert.equal(firmaMetaValida(cuerpo, firma, SECRETO), true);
    assert.equal(firmaMetaValida(cuerpo, firma.toUpperCase().replace('SHA256=', 'sha256='), SECRETO), true);
    assert.equal(firmaMetaValida(Buffer.from('{"object":"page","entry":[ ]}'), firma, SECRETO), false, 'otro cuerpo');
    assert.equal(firmaMetaValida(cuerpo, firma, 'otro'), false);
    assert.equal(firmaMetaValida(cuerpo, firma.slice(7), SECRETO), false, 'sin el prefijo');
    assert.equal(firmaMetaValida(cuerpo, undefined, SECRETO), false);
    assert.equal(firmaMetaValida(undefined, firma, SECRETO), false);
    assert.equal(firmaMetaValida(cuerpo, firma, null), false);
  });

  it('lee los comentarios nuevos del aviso (página e Instagram) y marca los propios', () => {
    const c = configMeta(META);
    const pagina = {
      object: 'page',
      entry: [
        {
          id: '1000',
          changes: [
            { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: '1000_55', post_id: '1000_9', parent_id: '1000_9', message: 'precio?', from: { id: '77', name: 'Persona [EJEMPLO]' } } },
            { field: 'feed', value: { item: 'comment', verb: 'edited', comment_id: '1000_56', message: 'precio' } },
            { field: 'feed', value: { item: 'reaction', verb: 'add' } },
            { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: '1000_57', post_id: '1000_9', parent_id: '1000_55', message: 'Te escribimos', from: { id: '1000' } } },
          ],
        },
      ],
    };
    const fb = comentariosDelAviso(pagina, c);
    assert.deepEqual(fb.map((x) => [x.red, x.comentarioId, x.autorId, x.propio, x.respuesta]), [
      ['facebook', '1000_55', '77', false, false],
      ['facebook', '1000_57', '1000', true, true],
    ]);
    const ig = comentariosDelAviso(
      { object: 'instagram', entry: [{ id: '2000', changes: [{ field: 'comments', value: { comment_id: '1789', text: 'Info', from: { id: '88', username: 'x' }, media: { id: '5' } } }, { field: 'mentions', value: {} }] }] },
      c,
    );
    assert.deepEqual(ig.map((x) => [x.red, x.comentarioId, x.texto, x.propio]), [['instagram', '1789', 'Info', false]]);
    assert.deepEqual(comentariosDelAviso({ object: 'whatsapp_business_account', entry: [] }, c), []);
    assert.deepEqual(comentariosDelAviso({ object: 'page', entry: [{ changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: '1; DROP' } }] }] }, c), []);
  });

  it('el entorno: todo apagado por defecto; lo que falta en palabras del negocio; el bot de la línea B si no hay otro', () => {
    assert.equal(modoComentarios({}), 'apagado');
    assert.equal(modoComentarios({ CRM_REDES_COMENTARIOS: 'Sombra' }), 'sombra');
    assert.equal(modoComentarios({ CRM_REDES_COMENTARIOS: 'si' }), 'apagado');
    assert.ok(faltaParaComentarios('instagram', configMeta({})).length >= 3);
    assert.deepEqual(faltaParaComentarios('facebook', configMeta(META)), []);
    assert.deepEqual(faltaParaComentarios('instagram', configMeta({ ...META, CRM_META_INSTAGRAM_ID: '' })), ['La cuenta profesional de Instagram vinculada a la página']);
    // sin una versión válida, la misma que usa el CRM con Meta (ya no depende del equipo técnico).
    assert.equal(configMeta({ ...META, CRM_META_GRAPH_VERSION: '27' }).version, 'v24.0');
    assert.deepEqual(botDeRedes({ CRM_INTERRUPTORES_IA: '6:1:WhatsApp 304:1' }), { botId: 1, equipo: 1 });
    assert.deepEqual(botDeRedes({ CRM_REDES_BOT: '3', CRM_INTERRUPTORES_IA: '6:1:WhatsApp 304:1' }), { botId: 3 });
    assert.equal(botDeRedes({}), null);
  });

  it('el id del canal: el contact_inbox de esa bandeja y de ese canal', () => {
    const contacto = { id: 9, contact_inboxes: [{ source_id: '5551', inbox: { id: 8, channel_type: 'Channel::Instagram' } }, { source_id: '5552', inbox: { id: 6, channel_type: 'Channel::Whatsapp' } }] };
    assert.equal(idDelCanal(contacto, 9, 8, 'instagram'), '5551');
    assert.equal(idDelCanal(contacto, 9, 8, 'facebook'), null);
    assert.equal(idDelCanal(contacto, 9, 6, 'instagram'), null);
    assert.equal(idDelCanal(contacto, 10, 8, 'instagram'), null);
  });
});

describe('por HTTP con la guardia real', () => {
  let app: INestApplication;
  let base = '';
  let casos: CasosRedes;
  let llamadasCaso = 0;
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const entorno: NodeJS.ProcessEnv = {};
  const enviados: { tipo: 'publico' | 'privado'; red: RedSocial; comentario: string; texto: string }[] = [];
  let fallarPrivado = false;
  const graph = {
    responderPublico: async (red: RedSocial, comentario: string, texto: string) => {
      enviados.push({ tipo: 'publico', red, comentario, texto });
    },
    responderPrivado: async (red: RedSocial, comentario: string, texto: string) => {
      if (fallarPrivado) throw new Error('Meta respondió 400 (10/2018278: fuera de plazo)');
      enviados.push({ tipo: 'privado', red, comentario, texto });
    },
  };

  before(async () => {
    const db = comoBaseDatos(pg);
    const guardia = new GuardiaAcceso(
      new Reflector(),
      { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never,
      db as never,
    );
    casos = new CasosRedes(db as never, new Auditor(db as never), sellador, cifradorTransparente, graph, null, null, entorno);
    const contador = new Proxy(casos, {
      get(objetivo, prop, receptor) {
        const v = Reflect.get(objetivo, prop, receptor);
        if (typeof v !== 'function') return v;
        return (...args: unknown[]) => {
          if (prop !== 'recibirAviso') llamadasCaso += 1;
          return (v as (...a: unknown[]) => unknown).apply(objetivo, args);
        };
      },
    });
    @Module({
      controllers: [ControladorRedes, ControladorWebhookMeta],
      providers: [
        { provide: CasosRedes, useValue: contador },
        { provide: ENTORNO_REDES, useValue: entorno },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio, rawBody: true });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
  });

  beforeEach(() => {
    llamadasCaso = 0;
    enviados.length = 0;
    fallarPrivado = false;
  });

  afterEach(() => {
    for (const k of Object.keys(entorno)) delete entorno[k];
  });

  async function pedir(metodo: string, nombre: string, ruta = '', cuerpo?: unknown): Promise<{ estado: number; json: any }> {
    const p = personas[nombre];
    assert.ok(p, nombre);
    const r = await fetch(`${base}/api/redes-sociales${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuenta },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    return { estado: r.status, json: texto ? JSON.parse(texto) : null };
  }

  async function aviso(cuerpo: unknown, firma?: string): Promise<{ estado: number; json: any }> {
    const crudo = JSON.stringify(cuerpo);
    const r = await fetch(`${base}/api/webhooks/meta`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': firma ?? `sha256=${createHmac('sha256', SECRETO).update(crudo).digest('hex')}` },
      body: crudo,
    });
    const t = await r.text();
    return { estado: r.status, json: t ? JSON.parse(t) : null };
  }

  const comentarioIg = (id: string, texto: string, autor = '88') => ({
    object: 'instagram',
    entry: [{ id: '2000', time: 1, changes: [{ field: 'comments', value: { comment_id: id, text: texto, from: { id: autor, username: 'persona' }, media: { id: '5' } } }] }],
  });

  it('sin «Instagram y Facebook» (también Supervisión, Auditoría, IA y Etiquetas): 403 en las cinco rutas, sin llegar al caso de uso', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    for (const nombre of SIN_PERMISO) {
      const leer = await pedir('GET', nombre);
      assert.equal(leer.estado, 403, nombre);
      assert.equal(leer.json.codigo, 'prohibido', nombre);
      assert.equal((await pedir('PUT', nombre, '/interruptores', { red: 'instagram', que: 'comentarios', encendido: true })).estado, 403, nombre);
      assert.equal((await pedir('POST', nombre, '/reglas', reglaPrecio)).estado, 403, nombre);
      assert.equal((await pedir('PUT', nombre, `/reglas/${id}`, reglaPrecio)).estado, 403, nombre);
      assert.equal((await pedir('DELETE', nombre, `/reglas/${id}`)).estado, 403, nombre);
    }
    assert.equal(llamadasCaso, 0);
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM redes_reglas`)).rows[0]!.n, 0);
  });

  it('con el permiso (Gestión y la plataforma): lee todo sin conectar y apagado', async () => {
    for (const nombre of CON_PERMISO) {
      const r = await pedir('GET', nombre);
      assert.equal(r.estado, 200, nombre);
      const e = r.json as EstadoRedesSociales;
      assert.deepEqual(e.redes.map((x) => [x.red, x.mensajes.estado, x.comentarios.estado, x.comentarios.activos]), [
        ['instagram', 'sin_conectar', 'sin_conectar', false],
        ['facebook', 'sin_conectar', 'sin_conectar', false],
      ]);
      assert.deepEqual(e.tope, { mensajes: false, comentarios: 'apagado' });
      assert.equal(e.puedeCambiarIa, false);
    }
    // Sin la conexión con Meta no se encienden los comentarios (409) y nada cambia.
    const r = await pedir('PUT', 'admin', '/interruptores', { red: 'instagram', que: 'comentarios', encendido: true });
    assert.equal(r.estado, 409);
    // Sin Chatwoot ni asistente, la IA tampoco (409).
    assert.equal((await pedir('PUT', 'admin', '/interruptores', { red: 'instagram', que: 'ia', encendido: true })).estado, 409);
    assert.equal((await pedir('PUT', 'admin', '/interruptores', { red: 'tiktok', que: 'ia', encendido: true })).estado, 422);
  });

  it('las reglas: crear, editar, 422 con el campo, borrar; todo en la auditoría', async () => {
    const creada = await pedir('POST', 'admin', '/reglas', reglaPrecio);
    assert.equal(creada.estado, 201, JSON.stringify(creada.json));
    const regla = (creada.json as EstadoRedesSociales).reglas[0]!;
    assert.deepEqual(regla.palabras, ['precio', 'mas informacion']);
    assert.match(regla.actualizadoPor!, /admin \[EJEMPLO\]/);
    const mal = await pedir('PUT', 'admin', `/reglas/${regla.id}`, { ...reglaPrecio, palabras: [] });
    assert.equal(mal.estado, 422);
    assert.deepEqual(mal.json.detalles.map((d: { campo: string }) => d.campo), ['palabras']);
    const editada = await pedir('PUT', 'plataformaAdmin', `/reglas/${regla.id}`, { ...reglaPrecio, nombre: 'Precios [EJEMPLO]' });
    assert.equal(editada.estado, 200);
    assert.equal((editada.json as EstadoRedesSociales).reglas[0]!.nombre, 'Precios [EJEMPLO]');
    const otra = await pedir('POST', 'admin', '/reglas', { ...reglaPrecio, nombre: 'Borrar [EJEMPLO]', palabras: ['adios'], orden: 9 });
    const idOtra = (otra.json as EstadoRedesSociales).reglas.find((r) => r.nombre === 'Borrar [EJEMPLO]')!.id;
    const borrada = await pedir('DELETE', 'admin', `/reglas/${idOtra}`);
    assert.equal(borrada.estado, 200);
    assert.equal((borrada.json as EstadoRedesSociales).reglas.length, 1);
    assert.equal((await pedir('DELETE', 'admin', `/reglas/${idOtra}`)).estado, 404);
    const acciones = (await pg.query<{ accion: string }>(`SELECT accion FROM auditoria WHERE recurso = 'redes_regla' ORDER BY ocurrido_en, id`)).rows.map((f) => f.accion).sort();
    assert.deepEqual(acciones, ['redes_regla_borrada', 'redes_regla_creada', 'redes_regla_creada', 'redes_regla_editada']);
  });

  it('el receptor de Meta: la verificación con el token, 503 sin secreto, 401 con la firma mal y nada con los comentarios apagados', async () => {
    const verificar = (q: string) => fetch(`${base}/api/webhooks/meta?${q}`).then(async (r) => ({ estado: r.status, texto: await r.text() }));
    assert.equal((await verificar('hub.mode=subscribe&hub.verify_token=verifica-ejemplo&hub.challenge=123')).estado, 403, 'sin token configurado');
    Object.assign(entorno, META);
    assert.deepEqual(await verificar('hub.mode=subscribe&hub.verify_token=verifica-ejemplo&hub.challenge=123'), { estado: 200, texto: '123' });
    assert.equal((await verificar('hub.mode=subscribe&hub.verify_token=otro&hub.challenge=123')).estado, 403);
    delete entorno.CRM_META_APP_SECRETO;
    assert.equal((await aviso(comentarioIg('1', 'precio'))).estado, 503);
    entorno.CRM_META_APP_SECRETO = SECRETO;
    assert.equal((await aviso(comentarioIg('1', 'precio'), 'sha256=' + '0'.repeat(64))).estado, 401);
    assert.equal((await aviso(comentarioIg('1', 'precio'), 'nada')).estado, 401);
    const apagado = await aviso(comentarioIg('1', 'precio'));
    assert.deepEqual([apagado.estado, apagado.json.procesado], [200, false]);
    await casos.esperar();
    assert.equal((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM redes_comentarios`)).rows[0]!.n, 0, 'apagado: ni se guarda');
  });

  it('en prueba (sombra): registra qué regla respondería, sin publicar nada ni abrir lead', async () => {
    Object.assign(entorno, META, { CRM_REDES_COMENTARIOS: 'sombra' });
    assert.equal((await pedir('PUT', 'admin', '/interruptores', { red: 'instagram', que: 'comentarios', encendido: true })).estado, 200);
    const r = await aviso(comentarioIg('11', '¿Qué PRECIO tiene?'));
    assert.deepEqual([r.estado, r.json.procesado], [200, true]);
    await casos.esperar();
    assert.equal(enviados.length, 0);
    const e = (await pedir('GET', 'admin')).json as EstadoRedesSociales;
    assert.deepEqual(e.registro.map((x) => [x.red, x.accion, x.regla, x.palabra, x.publica, x.privada, x.leadId]), [['instagram', 'sombra', 'Precios [EJEMPLO]', 'precio', false, false, null]]);
    // No se guarda el texto del comentario en ninguna columna.
    const fila = JSON.stringify((await pg.query(`SELECT * FROM redes_comentarios`)).rows);
    assert.doesNotMatch(fila, /tiene/i);
  });

  it('encendido: responde en público y en privado con los textos de la regla, abre el lead y nunca repite ni se responde a sí mismo', async () => {
    Object.assign(entorno, META, { CRM_REDES_COMENTARIOS: 'encendido' });
    assert.equal((await pedir('PUT', 'admin', '/interruptores', { red: 'instagram', que: 'comentarios', encendido: true })).estado, 200);
    await aviso(comentarioIg('21', 'precio por favor', '501'));
    await aviso(comentarioIg('21', 'precio por favor', '501'));
    await aviso(comentarioIg('22', 'precio', '2000'));
    await aviso(comentarioIg('23', 'qué linda foto', '502'));
    await casos.esperar();
    assert.deepEqual(enviados.map((x) => [x.tipo, x.red, x.comentario]), [
      ['publico', 'instagram', '21'],
      ['privado', 'instagram', '21'],
    ]);
    assert.equal(enviados[0]!.texto, reglaPrecio.respuestasPublicas[0]);
    const filas = (await pg.query<{ comentario_id: string; accion: string; lead_id: string | null }>(`SELECT comentario_id, accion, lead_id FROM redes_comentarios WHERE comentario_id IN ('21','22','23') ORDER BY comentario_id`)).rows;
    assert.deepEqual(filas.map((f) => [f.comentario_id, f.accion]), [['21', 'respondido'], ['22', 'propio'], ['23', 'sin_regla']]);
    const lead = (await pg.query<{ utm_origen: string; canal: string; telefono_hash: string }>(`SELECT utm_origen, canal, telefono_hash FROM leads WHERE id = $1`, [filas[0]!.lead_id])).rows[0]!;
    assert.deepEqual([lead.utm_origen, lead.canal, lead.telefono_hash], ['instagram', 'instagram', sellar('instagram:501')]);
    // Un segundo comentario de la misma persona no abre otro lead; si Meta rechaza el privado, queda como fallo con el motivo.
    fallarPrivado = true;
    await aviso(comentarioIg('24', 'más información', '501'));
    await casos.esperar();
    const f = (await pg.query<{ accion: string; publica: boolean; privada: boolean; error: string; lead_id: string }>(`SELECT accion, publica, privada, error, lead_id FROM redes_comentarios WHERE comentario_id = '24'`)).rows[0]!;
    assert.deepEqual([f.accion, f.publica, f.privada, f.lead_id], ['fallo', true, false, filas[0]!.lead_id]);
    assert.match(f.error, /Mensaje privado: Meta respondió 400/);
    // Con los de Facebook apagados por el negocio, un comentario de la página se registra como apagado.
    await aviso({ object: 'page', entry: [{ id: '1000', changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: '1000_1', post_id: '1000_2', message: 'precio', from: { id: '600' } } }] }] });
    await casos.esperar();
    assert.equal((await pg.query<{ accion: string }>(`SELECT accion FROM redes_comentarios WHERE comentario_id = '1000_1'`)).rows[0]!.accion, 'apagado');
  });
});

describe('mensajes directos sin celular: el lead de la red y el celular unido al mismo', () => {
  let agente: CasosAgenteInterno;
  before(() => {
    const db = comoBaseDatos(pg);
    agente = new CasosAgenteInterno(db as never, cifradorTransparente as never, sellador as never, new Auditor(db as never));
  });

  it('quien escribe por Instagram sin celular abre un lead con ese origen; al dar el celular se une y por WhatsApp cae en el mismo', async () => {
    const ctx = await agente.contexto({ telefono: null, chatwootContactoId: '9001', nombre: null, chatwootConversacionId: '70', canal: 'instagram' });
    assert.equal(ctx.persona.tipo, 'lead');
    assert.equal(ctx.persona.nueva, true);
    assert.equal(ctx.persona.conCelular, false);
    assert.equal(ctx.persona.nombre, 'Contacto de Instagram');
    const lead = (await pg.query<{ utm_origen: string; canal: string }>(`SELECT utm_origen, canal FROM leads WHERE id = $1`, [ctx.persona.id])).rows[0]!;
    assert.deepEqual([lead.utm_origen, lead.canal], ['instagram', 'instagram']);

    assert.deepEqual(await agente.unirCelular({ chatwootContactoId: '9001', chatwootConversacionId: '70', celular: 'no es', red: 'instagram' }), { resultado: 'invalido', persona: null });
    const unido = await agente.unirCelular({ chatwootContactoId: '9001', chatwootConversacionId: '70', celular: '300 555 0101', red: 'instagram' });
    assert.deepEqual(unido, { resultado: 'unido', persona: { tipo: 'lead', id: ctx.persona.id } });
    assert.equal((await agente.unirCelular({ chatwootContactoId: '9001', chatwootConversacionId: '70', celular: '3005550101', red: 'instagram' })).resultado, 'ya_estaba');
    const despues = await agente.contexto({ telefono: null, chatwootContactoId: '9001', nombre: null, chatwootConversacionId: '70', canal: 'instagram' });
    assert.deepEqual([despues.persona.id, despues.persona.conCelular, despues.persona.nueva], [ctx.persona.id, true, false]);
    const porWhatsapp = await agente.contexto({ telefono: '+573005550101', chatwootContactoId: '9100', nombre: null, chatwootConversacionId: '71' });
    assert.deepEqual([porWhatsapp.persona.id, porWhatsapp.persona.nueva], [ctx.persona.id, false]);
    assert.equal(porWhatsapp.persona.conCelular, undefined, 'por WhatsApp no se manda');
    const celular = (await pg.query<{ celular_contacto_cifrado: string }>(`SELECT celular_contacto_cifrado FROM leads WHERE id = $1`, [ctx.persona.id])).rows[0]!;
    assert.equal(celular.celular_contacto_cifrado, '+573005550101');
    const audit = (await pg.query<{ despues: unknown }>(`SELECT despues FROM auditoria WHERE accion = 'lead_celular_unido'`)).rows;
    assert.doesNotMatch(JSON.stringify(audit), /5550101/, 'la auditoría no lleva el número');
  });

  it('si el celular ya era de otro lead (escribió antes por WhatsApp), su contacto de Facebook pasa a ser de ese lead', async () => {
    const wa = await agente.contexto({ telefono: '+573005550202', chatwootContactoId: '9200', nombre: 'Persona [EJEMPLO]', chatwootConversacionId: '80' });
    const fb = await agente.contexto({ telefono: null, chatwootContactoId: '9201', nombre: null, chatwootConversacionId: '81', canal: 'facebook' });
    assert.notEqual(wa.persona.id, fb.persona.id);
    const r = await agente.unirCelular({ chatwootContactoId: '9201', chatwootConversacionId: '81', celular: '3005550202', red: 'facebook' });
    assert.deepEqual(r, { resultado: 'con_otro', persona: { tipo: 'lead', id: wa.persona.id } });
    const otra = await agente.contexto({ telefono: null, chatwootContactoId: '9201', nombre: null, chatwootConversacionId: '81', canal: 'facebook' });
    assert.deepEqual([otra.persona.id, otra.persona.conCelular], [wa.persona.id, true]);
    const sobrante = (await pg.query<{ estado: string; notas: string }>(`SELECT estado, notas FROM leads WHERE id = $1`, [fb.persona.id])).rows[0]!;
    assert.equal(sobrante.estado, 'perdido');
    assert.match(sobrante.notas, /Unido a otro lead/);
  });

  it('un canal que no es Instagram ni Facebook se ignora (como WhatsApp)', async () => {
    const ctx = await agente.contexto({ telefono: '+573005550303', chatwootContactoId: '9300', nombre: null, chatwootConversacionId: '90', canal: 'tiktok' as never });
    const lead = (await pg.query<{ utm_origen: string }>(`SELECT utm_origen FROM leads WHERE id = $1`, [ctx.persona.id])).rows[0]!;
    assert.equal(lead.utm_origen, 'whatsapp');
    assert.equal(ctx.persona.conCelular, undefined);
  });
});
