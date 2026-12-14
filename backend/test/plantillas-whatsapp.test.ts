import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  ClienteMetaPlantillasHttp,
  type ClienteMetaPlantillas,
  type PlantillaParaMeta,
  type RespuestaMeta,
} from '../src/integraciones/meta-plantillas';
import type { MensajeEnviado, MensajeSaliente, ProveedorMensajeria } from '../src/integraciones/puertos';
import {
  CasosPlantillasWhatsapp,
  EJEMPLO_NO_SALE,
  estadoDesdeMeta,
  META_APAGADO,
  META_SIN_CONFIGURAR,
} from '../src/modulos/plantillas-whatsapp/casos-plantillas-whatsapp';
import { CasosCampanas, PLANTILLA_NO_APROBADA } from '../src/modulos/supervision/casos-campanas';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorConflicto, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { autorizarComercial } from './apoyo-autorizacion';

/**
 * plantillas de WhatsApp desde el CRM, con la categoría obligatoria y
 * visible, y el envío a Meta detrás de `MEJORAS_PLANTILLAS_META` (apagado por
 * defecto). Ninguna prueba sale a la red: Meta es un doble.
 *
 * Nacen de la-2026: «en meta solamente tengo
 * acceso a ello» [ENT l.854]; «no sea que queramos mandar una utilidad y
 * estemos mandando una de marketing que cuesta cuatro veces más» [ENT l.793].
 */

let pg: PGlite;

/** Las tres variables de Meta, con el interruptor como se pida. */
function entorno(interruptor: string | undefined): NodeJS.ProcessEnv {
  return {
    MEJORAS_PLANTILLAS_META: interruptor,
    META_WABA_ID: '100000000000001',
    META_TOKEN_PLANTILLAS: 'token-de-prueba',
    META_GRAPH_VERSION: 'v99.0',
  };
}

/** Doble de Meta que falla si alguien lo llama. */
class MetaQueNoSeLlama implements ClienteMetaPlantillas {
  llamadas = 0;
  async crear(): Promise<RespuestaMeta> {
    this.llamadas += 1;
    throw new Error('No se debía llamar a Meta');
  }
  async consultar(): Promise<RespuestaMeta> {
    this.llamadas += 1;
    throw new Error('No se debía llamar a Meta');
  }
}

/** Doble de Meta que guarda lo que recibe y responde lo que se le diga. */
class MetaFalsa implements ClienteMetaPlantillas {
  readonly creadas: PlantillaParaMeta[] = [];
  readonly consultadas: string[] = [];
  constructor(
    private readonly alCrear: RespuestaMeta = { id: '990000000000777', status: 'PENDING', category: 'MARKETING' },
    private readonly alConsultar: RespuestaMeta = { id: '990000000000777', status: 'APPROVED', category: 'MARKETING' },
  ) {}
  async crear(plantilla: PlantillaParaMeta): Promise<RespuestaMeta> {
    this.creadas.push(plantilla);
    return this.alCrear;
  }
  async consultar(metaId: string): Promise<RespuestaMeta> {
    this.consultadas.push(metaId);
    return this.alConsultar;
  }
}

class MensajeriaFalsa implements ProveedorMensajeria {
  readonly nombre = 'falsa';
  readonly enviados: MensajeSaliente[] = [];
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    this.enviados.push(mensaje);
    return { idExterno: 'wamid.1', estado: 'enviado' };
  }
}

function casos(meta: ClienteMetaPlantillas | null, env: NodeJS.ProcessEnv): CasosPlantillasWhatsapp {
  const db = baseConTransaccion(pg);
  return new CasosPlantillasWhatsapp(db as never, new Auditor(db as never), meta, env);
}

async function cuenta(): Promise<{ cuentaId: string; autor: string; aprobador: string; profesionalId: string }> {
  const cuentaId = randomUUID();
  const autor = randomUUID();
  const aprobador = randomUUID();
  const profesionalId = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio de prueba')`, [cuentaId]);
  for (const [id, nombre] of [[autor, 'Autora'], [aprobador, 'Aprobadora']] as const) {
    await pg.query(
      `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', 'user', $4)`,
      [id, nombre, `${id}@prueba.co`, cuentaId],
    );
  }
  await pg.query(`INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible) VALUES ($1, $2, $3, 'Profesional Prueba')`, [
    profesionalId,
    cuentaId,
    aprobador,
  ]);
  return { cuentaId, autor, aprobador, profesionalId };
}

const BORRADOR = {
  nombre: 'reagendar_asesoria',
  categoria: 'marketing',
  idioma: 'es',
  cuerpo: 'Hola {{1}}, ¿te ayudamos a reagendar tu asesoría de {{2}}?',
  ejemplos: ['Nombre', 'limpieza general'],
};

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('crear plantillas con su categoría', () => {
  it('la plantilla sin categoría no se guarda, y la base tampoco la acepta', async () => {
    const c = await cuenta();
    const sinCategoria = { ...BORRADOR, categoria: undefined };
    await assert.rejects(
      casos(null, entorno('0')).crear(contextoDe(c.cuentaId, c.autor), sinCategoria),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'categoria'),
    );
    await assert.rejects(
      casos(null, entorno('0')).crear(contextoDe(c.cuentaId, c.autor), { ...BORRADOR, categoria: 'servicio' }),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'categoria'),
    );
    const filas = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM plantillas_whatsapp WHERE cuenta_id = $1`, [c.cuentaId]);
    assert.equal(filas.rows[0]?.n, 0);
    await assert.rejects(
      pg.query(
        `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, idioma, cuerpo) VALUES ($1, $2, 'sin_categoria', 'es', 'Hola')`,
        [randomUUID(), c.cuentaId],
      ),
      /categoria/,
    );
  });

  it('se guarda como borrador, con la categoría y sin costo por mensaje', async () => {
    const c = await cuenta();
    const p = casos(null, entorno('0'));
    const creada = await p.crear(contextoDe(c.cuentaId, c.autor), BORRADOR);
    assert.equal(creada.estado, 'borrador');
    assert.equal(creada.categoria, 'marketing');
    assert.equal('costo' in creada, false);
    assert.deepEqual(creada.ejemplos, ['Nombre', 'limpieza general']);
    const lista = await p.listar(contextoDe(c.cuentaId, c.autor));
    assert.deepEqual(lista.items.map(x => [x.nombre, x.categoria, x.estado]), [['reagendar_asesoria', 'marketing', 'borrador']]);
    assert.equal(lista.meta.encendido, false);
    assert.equal(lista.meta.motivo, META_APAGADO);
    await assert.rejects(p.crear(contextoDe(c.cuentaId, c.autor), BORRADOR), (error: unknown) => error instanceof ErrorConflicto);
  });

  it('valida el formato de Meta: nombre, variables en orden con un ejemplo cada una; un precio sí vale', async () => {
    const c = await cuenta();
    const p = casos(null, entorno('0'));
    const ctx = contextoDe(c.cuentaId, c.autor);
    for (const [cuerpo, campo] of [
      [{ ...BORRADOR, nombre: 'Reagendar Asesoría' }, 'nombre'],
      [{ ...BORRADOR, nombre: 'ejemplo_mio' }, 'nombre'],
      [{ ...BORRADOR, ejemplos: ['Nombre'] }, 'ejemplos'],
      [{ ...BORRADOR, cuerpo: 'Hola {{2}}, ¿te ayudamos?', ejemplos: ['x'] }, 'cuerpo'],
      [{ ...BORRADOR, cuerpo: 'Hola {{nombre}}', ejemplos: ['x'] }, 'cuerpo'],
      [{ ...BORRADOR, idioma: 'español' }, 'idioma'],
      [{ ...BORRADOR, descripcion: '[EJEMPLO] mía' }, 'descripcion'],
    ] as const) {
      await assert.rejects(
        p.crear(ctx, cuerpo),
        (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === campo),
        JSON.stringify(cuerpo),
      );
    }
    // un precio o una oferta en el cuerpo ya no impiden crearla, y no dan aviso.
    const conPrecio = await p.crear(ctx, { ...BORRADOR, nombre: 'plan_noviembre', cuerpo: 'La plan a $900.000 solo hoy, asesoría sin costo', ejemplos: [] });
    assert.equal(conPrecio.estado, 'borrador');
    assert.deepEqual(conPrecio.avisos, []);
  });
});

describe('enviar a Meta y sincronizar, detrás de MEJORAS_PLANTILLAS_META', () => {
  for (const valor of [undefined, '', '0', 'si', 'encendido']) {
    it(`con el interruptor en ${JSON.stringify(valor)} no se llama a Meta, se dice por qué y queda auditado`, async () => {
      const c = await cuenta();
      const meta = new MetaQueNoSeLlama();
      const p = casos(meta, entorno(valor));
      const creada = await p.crear(contextoDe(c.cuentaId, c.autor), BORRADOR);

      await assert.rejects(
        p.enviarAMeta(contextoDe(c.cuentaId, c.aprobador), creada.id),
        (error: unknown) => error instanceof ErrorReglaNegocio && error.message === META_APAGADO,
      );
      await assert.rejects(
        p.sincronizar(contextoDe(c.cuentaId, c.aprobador)),
        (error: unknown) => error instanceof ErrorReglaNegocio && error.message === META_APAGADO,
      );
      assert.equal(meta.llamadas, 0);
      const fila = await pg.query<{ estado: string; meta_id: string | null }>(`SELECT estado, meta_id FROM plantillas_whatsapp WHERE id = $1`, [creada.id]);
      assert.deepEqual(fila.rows[0], { estado: 'borrador', meta_id: null });
      const auditado = await pg.query(`SELECT 1 FROM auditoria WHERE recurso_id = $1 AND accion = 'plantilla_meta_apagado'`, [creada.id]);
      assert.equal(auditado.rows.length, 1);
    });
  }

  it('encendido pero sin las variables de Meta, tampoco llama', async () => {
    const c = await cuenta();
    const meta = new MetaQueNoSeLlama();
    const p = casos(meta, { MEJORAS_PLANTILLAS_META: '1' });
    const creada = await p.crear(contextoDe(c.cuentaId, c.autor), BORRADOR);
    await assert.rejects(
      p.enviarAMeta(contextoDe(c.cuentaId, c.aprobador), creada.id),
      (error: unknown) => error instanceof ErrorReglaNegocio && error.message === META_SIN_CONFIGURAR,
    );
    assert.equal(meta.llamadas, 0);
  });

  it('encendido, la llamada lleva la categoría; el estado y la categoría que da Meta quedan a la vista', async () => {
    const c = await cuenta();
    const meta = new MetaFalsa({ id: '990000000000777', status: 'PENDING', category: 'MARKETING' }, { id: '990000000000777', status: 'APPROVED', category: 'MARKETING' });
    const p = casos(meta, entorno('1'));
    const ctx = contextoDe(c.cuentaId, c.aprobador);
    const creada = await p.crear(contextoDe(c.cuentaId, c.autor), { ...BORRADOR, nombre: 'recordatorio_asesoria', categoria: 'utility' });

    const enviada = await p.enviarAMeta(ctx, creada.id);
    assert.deepEqual(meta.creadas, [
      {
        nombre: 'recordatorio_asesoria',
        categoria: 'utility',
        idioma: 'es',
        cuerpo: BORRADOR.cuerpo,
        ejemplos: BORRADOR.ejemplos,
      },
    ]);
    assert.equal(enviada.estado, 'en_revision');
    assert.equal(enviada.metaId, '990000000000777');
    // Meta la clasificó como marketing: se ve al lado de la pedida.
    assert.equal(enviada.categoria, 'utility');
    assert.equal(enviada.categoriaMeta, 'marketing');
    await assert.rejects(p.enviarAMeta(ctx, creada.id), (error: unknown) => error instanceof ErrorReglaNegocio, 'no se reenvía');

    const resultado = await p.sincronizar(ctx);
    assert.deepEqual(resultado, { revisadas: 1, cambiadas: 1, fallidas: 0 });
    assert.deepEqual(meta.consultadas, ['990000000000777']);
    const lista = await p.listar(ctx);
    assert.equal(lista.items[0]?.estado, 'aprobada');
    assert.equal(lista.items[0]?.estadoMeta, 'APPROVED');
  });

  it('una plantilla de ejemplo nunca sale a Meta, aunque esté encendido', async () => {
    const c = await cuenta();
    const meta = new MetaQueNoSeLlama();
    const p = casos(meta, entorno('1'));
    const id = randomUUID();
    await pg.query(
      `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, descripcion)
       VALUES ($1, $2, 'ejemplo_prueba', 'utility', 'es', 'Hola', '[EJEMPLO] prueba')`,
      [id, c.cuentaId],
    );
    await assert.rejects(
      p.enviarAMeta(contextoDe(c.cuentaId, c.aprobador), id),
      (error: unknown) => error instanceof ErrorReglaNegocio && error.message === EJEMPLO_NO_SALE,
    );
    assert.equal(meta.llamadas, 0);
  });

  it('los estados de Meta: solo APPROVED se puede usar; lo desconocido queda en revisión', () => {
    assert.equal(estadoDesdeMeta('APPROVED'), 'aprobada');
    assert.equal(estadoDesdeMeta('REJECTED'), 'rechazada');
    assert.equal(estadoDesdeMeta('PAUSED'), 'pausada');
    assert.equal(estadoDesdeMeta('DISABLED'), 'deshabilitada');
    assert.equal(estadoDesdeMeta('IN_APPEAL'), 'en_revision');
    assert.equal(estadoDesdeMeta(undefined), 'en_revision');
  });
});

describe('conector HTTP de Meta (con un fetch doble, sin red)', () => {
  it('encendido: POST a message_templates de la WABA con la categoría, el idioma y un ejemplo por variable', async () => {
    const llamadas: { url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } }[] = [];
    const cliente = new ClienteMetaPlantillasHttp(
      { wabaId: '100000000000001', token: 'token-de-prueba', version: 'v99.0' },
      entorno('1'),
      async (url, init) => {
        llamadas.push({ url, init });
        return { ok: true, status: 200, json: async () => ({ id: '100000000000011', status: 'PENDING', category: 'UTILITY' }) };
      },
    );
    const respuesta = await cliente.crear({ nombre: 'recordatorio', categoria: 'utility', idioma: 'es', cuerpo: 'Hola {{1}}', ejemplos: ['Nombre'] });
    assert.equal(respuesta.id, '100000000000011');
    assert.equal(llamadas[0]?.url, 'https://graph.facebook.com/v99.0/100000000000001/message_templates');
    assert.equal(llamadas[0]?.init?.method, 'POST');
    assert.deepEqual(JSON.parse(llamadas[0]!.init!.body!), {
      name: 'recordatorio',
      language: 'es',
      category: 'utility',
      parameter_format: 'positional',
      components: [{ type: 'body', text: 'Hola {{1}}', example: { body_text: [['Nombre']] } }],
    });

    await cliente.consultar('100000000000011');
    assert.equal(llamadas[1]?.url, 'https://graph.facebook.com/v99.0/100000000000011?fields=status,category');
  });

  it('apagado: ni el conector llama (segunda barrera); y un error de Meta no deja ver el token', async () => {
    let llamadas = 0;
    const apagado = new ClienteMetaPlantillasHttp({ wabaId: '1', token: 'secreto-123', version: 'v99.0' }, entorno('0'), async () => {
      llamadas += 1;
      return { ok: true, status: 200, json: async () => ({ id: '1' }) };
    });
    await assert.rejects(apagado.crear({ nombre: 'x', categoria: 'utility', idioma: 'es', cuerpo: 'Hola', ejemplos: [] }), /apagado/);
    assert.equal(llamadas, 0);

    const conError = new ClienteMetaPlantillasHttp({ wabaId: '1', token: 'secreto-123', version: 'v99.0' }, entorno('1'), async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: { message: 'Invalid parameter' } }),
    }));
    await assert.rejects(
      conError.crear({ nombre: 'x', categoria: 'utility', idioma: 'es', cuerpo: 'Hola', ejemplos: [] }),
      (error: unknown) => error instanceof Error && /Invalid parameter/.test(error.message) && !error.message.includes('secreto-123'),
    );
  });
});

describe('una campaña solo usa plantillas aprobadas', () => {
  async function plantillaEn(cuentaId: string, estado: string): Promise<string> {
    const id = randomUUID();
    await pg.query(
      `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, estado, enviada_en, meta_id)
       VALUES ($1, $2, $3, 'marketing', 'es', 'Hola {{1}}, ¿agendamos tu asesoría esta semana?', $4::text,
               CASE WHEN $4::text = 'borrador' THEN NULL ELSE now() END, CASE WHEN $4::text = 'borrador' THEN NULL ELSE '990000000000123' END)`,
      [id, cuentaId, `plantilla_${id.slice(0, 8)}`, estado],
    );
    return id;
  }

  async function clienteNoAsistio(c: Awaited<ReturnType<typeof cuenta>>): Promise<string> {
    const id = randomUUID();
    await pg.query(
      `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash)
       VALUES ($1, $2, 'Ana', 'Prueba', '+573004440000', $3)`,
      [id, c.cuentaId, randomUUID().replace(/-/g, '')],
    );
    // toda campaña exige la autorización comercial por plantilla; esta persona la tiene (apoyo-autorizacion.ts).
    await autorizarComercial(pg, c.cuentaId, 'cliente', id);
    await pg.query(
      `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
       VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'no_asistio')`,
      [randomUUID(), c.cuentaId, id, c.profesionalId],
    );
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, accion, recurso, recurso_id, despues, ocurrido_en)
       VALUES ($1, $2, 'consentimiento_datos_aceptado', 'cliente', $3, '{"canal":"whatsapp"}'::jsonb, now() - interval '1 hour')`,
      [randomUUID(), c.cuentaId, id],
    );
    return id;
  }

  function campanas(mensajeria: ProveedorMensajeria) {
    const db = baseConTransaccion(pg);
    return new CasosCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, mensajeria, { plantilla: 'global' }, null);
  }

  it('no se crea con una plantilla en borrador, en revisión o rechazada', async () => {
    const c = await cuenta();
    const casosC = campanas(new MensajeriaFalsa());
    for (const estado of ['borrador', 'en_revision', 'rechazada']) {
      const plantillaId = await plantillaEn(c.cuentaId, estado);
      await assert.rejects(
        casosC.crear(contextoDe(c.cuentaId, c.autor), { nombre: 'Con plantilla', segmento: 'no_asistio', mensaje: 'x'.repeat(20), plantillaId }),
        (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'plantillaId'),
        estado,
      );
    }
  });

  it('una campaña cuya plantilla deja de estar aprobada no se puede ejecutar: no sale nada y queda auditado', async () => {
    const c = await cuenta();
    const ana = await clienteNoAsistio(c);
    const mensajeria = new MensajeriaFalsa();
    const casosC = campanas(mensajeria);
    const plantillaId = await plantillaEn(c.cuentaId, 'aprobada');
    const creada = await casosC.crear(contextoDe(c.cuentaId, c.autor), { nombre: 'Con plantilla', segmento: 'no_asistio', mensaje: 'lo que sea', plantillaId });
    // Con plantilla, el mensaje que se aprueba es su cuerpo.
    assert.equal(creada.mensaje, 'Hola {{1}}, ¿agendamos tu asesoría esta semana?');
    assert.deepEqual([creada.plantilla?.categoria, creada.plantilla?.estado], ['marketing', 'aprobada']);
    await casosC.preparar(contextoDe(c.cuentaId, c.autor), creada.id);
    await casosC.aprobar(contextoDe(c.cuentaId, c.aprobador), creada.id, { aprobar: true });

    await pg.query(`UPDATE plantillas_whatsapp SET estado = 'pausada' WHERE id = $1`, [plantillaId]);
    await assert.rejects(
      casosC.enviar(contextoDe(c.cuentaId, c.aprobador), creada.id),
      (error: unknown) => error instanceof ErrorReglaNegocio && error.message === PLANTILLA_NO_APROBADA,
    );
    assert.equal(mensajeria.enviados.length, 0);
    const auditado = await pg.query(`SELECT 1 FROM auditoria WHERE recurso_id = $1 AND accion = 'campana_plantilla_no_aprobada'`, [creada.id]);
    assert.equal(auditado.rows.length, 1);

    // Aprobada otra vez, sale con SU plantilla y no con la de las opciones.
    await pg.query(`UPDATE plantillas_whatsapp SET estado = 'aprobada' WHERE id = $1`, [plantillaId]);
    const resultado = await casosC.enviar(contextoDe(c.cuentaId, c.aprobador), creada.id);
    assert.equal(resultado.enviados, 1);
    assert.equal(mensajeria.enviados[0]?.plantilla, `plantilla_${plantillaId.slice(0, 8)}`);
    const fila = await pg.query<{ estado: string }>(`SELECT estado FROM envios_campana WHERE campana_id = $1 AND cliente_id = $2`, [creada.id, ana]);
    assert.equal(fila.rows[0]?.estado, 'enviado');
  });

  // QA: «Eliminar» del menú de cada plantilla.
  it('eliminar: no si una campaña la usa; si no, sale de la lista, queda auditado y dice si seguía en Meta', async () => {
    const c = await cuenta();
    const ctx = contextoDe(c.cuentaId, c.autor);
    const usada = await plantillaEn(c.cuentaId, 'aprobada');
    await campanas(new MensajeriaFalsa()).crear(ctx, { nombre: 'La usa', segmento: 'no_asistio', mensaje: 'x'.repeat(20), plantillaId: usada });
    const p = casos(null, entorno('0'));
    await assert.rejects(p.eliminar(ctx, usada), (error: unknown) => error instanceof ErrorConflicto && /La usa/.test(error.message));

    const libre = await plantillaEn(c.cuentaId, 'aprobada');
    assert.deepEqual(await p.eliminar(ctx, libre), { eliminada: true, seguiaEnMeta: true });
    const borrador = await p.crear(ctx, { ...BORRADOR, nombre: 'para_borrar' });
    assert.deepEqual(await p.eliminar(ctx, borrador.id), { eliminada: true, seguiaEnMeta: false });
    const quedan = (await p.listar(ctx)).items.map(x => x.id);
    assert.deepEqual(quedan, [usada]);
    const auditadas = await pg.query(`SELECT 1 FROM auditoria WHERE cuenta_id = $1 AND accion = 'plantilla_whatsapp_eliminada'`, [c.cuentaId]);
    assert.equal(auditadas.rows.length, 2);
  });
});

// QA: «Editar» del menú de cada plantilla, solo en un borrador del CRM.
describe('QA · editar una plantilla y el nombre de su línea', () => {
  it('un borrador se corrige con las mismas reglas que al crear; lo que ya está en Meta, no', async () => {
    const c = await cuenta();
    const ctx = contextoDe(c.cuentaId, c.autor);
    const p = casos(null, entorno('0'));
    const borrador = await p.crear(ctx, BORRADOR);
    const editada = await p.editar(ctx, borrador.id, { ...BORRADOR, nombre: 'reagendar_v2', categoria: 'utility', cuerpo: 'Hola {{1}}, ¿reagendamos?', ejemplos: ['Ana'] });
    assert.deepEqual([editada.nombre, editada.categoria, editada.cuerpo, editada.estado], ['reagendar_v2', 'utility', 'Hola {{1}}, ¿reagendamos?', 'borrador']);
    await assert.rejects(
      p.editar(ctx, borrador.id, { ...BORRADOR, ejemplos: [] }),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'ejemplos'),
    );
    const otra = await p.crear(ctx, { ...BORRADOR, nombre: 'otra_plantilla' });
    await assert.rejects(p.editar(ctx, otra.id, { ...BORRADOR, nombre: 'reagendar_v2' }), (error: unknown) => error instanceof ErrorConflicto);
    await pg.query(`UPDATE plantillas_whatsapp SET estado = 'aprobada', meta_id = '990000000000555', enviada_en = now() WHERE id = $1`, [otra.id]);
    await assert.rejects(p.editar(ctx, otra.id, BORRADOR), (error: unknown) => error instanceof ErrorReglaNegocio);
    const auditada = await pg.query(`SELECT 1 FROM auditoria WHERE recurso_id = $1 AND accion = 'plantilla_whatsapp_editada'`, [borrador.id]);
    assert.equal(auditada.rows.length, 1);
  });

  it('la lista dice el nombre de la línea en Chatwoot, nunca «Bandeja 4»', async () => {
    const c = await cuenta();
    const ctx = contextoDe(c.cuentaId, c.autor);
    for (const [bandeja, nombre] of [['4', 'n_cuatro'], ['6', 'n_seis'], ['9', 'n_nueve']] as const) {
      await pg.query(
        `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, estado, origen, bandeja_origen, meta_id, componentes)
         VALUES ($1, $2, $3, 'marketing', 'es', 'Hola', 'aprobada', 'meta', $4, $5, '[]'::jsonb)`,
        [randomUUID(), c.cuentaId, nombre, bandeja, `99000000000${bandeja}`],
      );
    }
    const db = baseConTransaccion(pg);
    const nombres = { nombreBandeja: (id: number) => (id === 4 ? 'WhatsApp A' : id === 6 ? 'WhatsApp B' : `Bandeja ${id}`) };
    const p = new CasosPlantillasWhatsapp(db as never, new Auditor(db as never), null, entorno('0'), null, nombres);
    const lineas = Object.fromEntries((await p.listar(ctx)).items.map(x => [x.nombre, x.lineaNombre]));
    assert.deepEqual(lineas, { n_cuatro: 'WhatsApp A', n_seis: 'WhatsApp B', n_nueve: null });
  });
});

describe('el .env.example del CRM documenta el interruptor apagado', () => {
  it('MEJORAS_PLANTILLAS_META=0 y las tres variables de Meta, sin valores', () => {
    // Un solo ejemplo de variables del CRM para todos los frentes del cierre (integración).
    const texto = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match(texto, /^MEJORAS_PLANTILLAS_META=0$/m);
    for (const variable of ['META_WABA_ID', 'META_TOKEN_PLANTILLAS', 'META_GRAPH_VERSION']) assert.match(texto, new RegExp(`^${variable}=$`, 'm'));
  });
});
