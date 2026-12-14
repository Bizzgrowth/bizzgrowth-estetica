import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  bandejasDePlantillas,
  configuracionLectorPlantillas,
  crearLectorPlantillasBandeja,
  faltaParaLeerPlantillas,
  type LecturaPlantillasBandeja,
  type LectorPlantillasBandeja,
  LectorPlantillasChatwootHttp,
} from '../src/integraciones/chatwoot-plantillas';
import type { ClienteMetaPlantillas, RespuestaMeta } from '../src/integraciones/meta-plantillas';
import { ErrorEnvioNoIntentado, type MensajeEnviado, type MensajeSaliente, type ProveedorMensajeria } from '../src/integraciones/puertos';
import { bandejaDePlantilla } from '../src/modulos/plantillas-whatsapp/bandeja-de-plantilla';
import {
  BANDEJA_SIN_PLANTILLAS,
  BANDEJA_SIN_VALIDAS,
  CasosPlantillasWhatsapp,
  YA_ESTA_EN_META,
} from '../src/modulos/plantillas-whatsapp/casos-plantillas-whatsapp';
import { avisosDeCampana, bloqueosDeCampana, plantillaDesdeBandeja, type PlantillaDeBandeja } from '../src/modulos/plantillas-whatsapp/importar-de-bandeja';
import { CasosCampanas, PLANTILLA_NO_APROBADA } from '../src/modulos/supervision/casos-campanas';
import { estadoEnvioDesdeEntorno, OPCIONES_ENVIO_CAMPANAS, proveedoresEnvioCampanas } from '../src/modulos/supervision/envio-campanas';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { interruptorDelPanelEncendido, olvidarDecisionesNegocio } from '../src/modulos/interruptores/estado';
import { baseConTransaccion, cifradorTransparente, contextoDe } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * (fase 2 del marco): el CRM ve las plantillas que la
 * WABA ya tiene aprobadas, leídas de la bandeja de WhatsApp de Chatwoot.
 * Solo lectura hacia Chatwoot y Meta; nada se envía; el envío de campañas
 * sigue apagado. Ninguna prueba sale a la red: Chatwoot es un doble.
 *
 * Los dobles copian la FORMA medida en la bandeja 4
 * (`channel_whatsapp.message_templates`): claves `id`, `name`, `language`,
 * `status`, `category`, `parameter_format`, `components` (HEADER TEXT o IMAGE,
 * BODY con `example.body_text`, FOOTER, BUTTONS QUICK_REPLY). Los textos son
 * inventados.
 */

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

//*************************************************//
//****  Dobles                                 ****//
//*************************************************//

/** Plantilla con encabezado de texto, {{1}}, pie y dos respuestas rápidas (como la primera de la bandeja 4). */
function conNombre(estado = 'APPROVED'): Record<string, unknown> {
  return {
    id: '900000000000001',
    name: 'prueba_reactivacion_v1',
    language: 'es',
    status: estado,
    category: 'MARKETING',
    parameter_format: 'POSITIONAL',
    disable_ios_autofill: false,
    components: [
      { type: 'HEADER', format: 'TEXT', text: 'Te extrañamos' },
      { type: 'BODY', text: 'Hola {{1}}, ¿agendamos tu asesoría esta semana?', example: { body_text: [['Mariana']] } },
      { type: 'FOOTER', text: 'Negocio de prueba' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Sí, agendar' }, { type: 'QUICK_REPLY', text: 'Más información' }] },
    ],
  };
}

/** Solo cuerpo y botones, sin variables. */
function sinVariables(): Record<string, unknown> {
  return {
    id: '900000000000002',
    name: 'prueba_sin_variables',
    language: 'es',
    status: 'APPROVED',
    category: 'MARKETING',
    parameter_format: 'POSITIONAL',
    components: [
      { type: 'BODY', text: '¿Quieres que te apartemos un espacio para tu asesoría?' },
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Sí' }] },
    ],
  };
}

/** Encabezado de imagen (como la tercera de la bandeja 4): el envío del CRM aún no lo soporta. */
function conImagen(): Record<string, unknown> {
  return {
    id: '900000000000003',
    name: 'prueba_con_imagen',
    language: 'es',
    status: 'APPROVED',
    category: 'MARKETING',
    parameter_format: 'POSITIONAL',
    components: [
      { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://scontent.example.invalid/firma-que-caduca'] } },
      { type: 'BODY', text: 'Ven a conocer nuestras promociones de temporada.' },
    ],
  };
}

/** Doble de la bandeja: devuelve lo que se le diga y cuenta las lecturas. */
class BandejaFalsa implements LectorPlantillasBandeja {
  lecturas = 0;
  constructor(
    public plantillas: unknown[] | Error,
    readonly bandeja = '4',
  ) {}
  async leer(): Promise<LecturaPlantillasBandeja> {
    this.lecturas += 1;
    if (this.plantillas instanceof Error) throw this.plantillas;
    return { bandeja: this.bandeja, plantillas: structuredClone(this.plantillas), intentoSincronizacion: '2026-10-31T00:10:24.294Z' };
  }
}

/** Meta no se llama nunca en este frente. */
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

const ENTORNO_META_ENCENDIDA: NodeJS.ProcessEnv = {
  MEJORAS_PLANTILLAS_META: '1',
  META_WABA_ID: '100000000000001',
  META_TOKEN_PLANTILLAS: 'token-de-prueba',
  META_GRAPH_VERSION: 'v99.0',
};

function casos(lector: LectorPlantillasBandeja | null, meta: ClienteMetaPlantillas | null = new MetaQueNoSeLlama()): CasosPlantillasWhatsapp {
  const db = baseConTransaccion(pg);
  return new CasosPlantillasWhatsapp(db as never, new Auditor(db as never), meta, ENTORNO_META_ENCENDIDA, lector);
}

async function cuenta(): Promise<{ cuentaId: string; autor: string; aprobador: string }> {
  const cuentaId = randomUUID();
  const autor = randomUUID();
  const aprobador = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio de prueba')`, [cuentaId]);
  for (const [id, nombre] of [[autor, 'Autora'], [aprobador, 'Aprobadora']] as const) {
    await pg.query(
      `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', 'user', $4)`,
      [id, nombre, `${id}@prueba.co`, cuentaId],
    );
  }
  return { cuentaId, autor, aprobador };
}

interface Fila {
  id: string;
  nombre: string;
  origen: string;
  estado: string;
  estado_meta: string | null;
  meta_id: string | null;
  categoria: string;
  cuerpo: string;
  ejemplos: unknown;
  componentes: unknown;
  activa: boolean;
  inactiva_desde: Date | null;
  bandeja_origen: string | null;
  enviada_en: Date | null;
  actualizado_en: Date;
}

async function filas(cuentaId: string): Promise<Fila[]> {
  return (await pg.query<Fila>(`SELECT * FROM plantillas_whatsapp WHERE cuenta_id = $1 ORDER BY nombre`, [cuentaId])).rows;
}

async function auditadas(cuentaId: string, accion: string): Promise<number> {
  return (await pg.query(`SELECT 1 FROM auditoria WHERE cuenta_id = $1 AND accion = $2`, [cuentaId, accion])).rows.length;
}

//*************************************************//
//****  Lector HTTP: solo GET                   ****//
//*************************************************//

describe('el lector de la bandeja solo lee', () => {
  const entorno: NodeJS.ProcessEnv = {
    CHATWOOT_URL: 'http://chatwoot-negocio-rails:3000/',
    CHATWOOT_CUENTA_ID: '1',
    CHATWOOT_TOKEN: 'token-admin',
    CHATWOOT_TOKEN_LECTURA: 'token-lectura',
    CRM_ENVIO_CAMPANAS_BANDEJA: '4',
  };

  it('hace un único GET a message_templates de la bandeja, con el token de lectura y sin cuerpo', async () => {
    const llamadas: { url: string; init: { method: string; headers: Record<string, string>; body?: unknown } }[] = [];
    const lector = new LectorPlantillasChatwootHttp(configuracionLectorPlantillas(entorno)!, async (url, init) => {
      llamadas.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ payload: [conNombre()], meta: { last_sync_attempt_at: '2026-10-31T00:10:24.294Z' } }) };
    });
    const lectura = await lector.leer();
    assert.equal(llamadas.length, 1);
    assert.equal(llamadas[0]!.url, 'http://chatwoot-negocio-rails:3000/api/v1/accounts/1/inboxes/4/message_templates');
    assert.equal(llamadas[0]!.init.method, 'GET');
    assert.equal(llamadas[0]!.init.body, undefined);
    assert.equal(llamadas[0]!.init.headers.api_access_token, 'token-lectura');
    assert.equal(lectura.bandeja, '4');
    assert.equal(lectura.plantillas.length, 1);
    assert.equal(lectura.intentoSincronizacion, '2026-10-31T00:10:24.294Z');
    // El conector no tiene ningún método que escriba.
    const metodos = Object.getOwnPropertyNames(LectorPlantillasChatwootHttp.prototype).filter(m => m !== 'constructor');
    assert.deepEqual(metodos, ['leer']);
  });

  it('sin token de lectura usa el de administración; sin bandeja no existe y dice qué falta', () => {
    assert.equal(configuracionLectorPlantillas({ ...entorno, CHATWOOT_TOKEN_LECTURA: '' })?.token, 'token-admin');
    const sinBandeja = { ...entorno, CRM_ENVIO_CAMPANAS_BANDEJA: '' };
    assert.equal(crearLectorPlantillasBandeja(sinBandeja), null);
    assert.match(faltaParaLeerPlantillas(sinBandeja) ?? '', /la línea de WhatsApp de las plantillas/);
    assert.equal(crearLectorPlantillasBandeja({ ...entorno, CRM_ENVIO_CAMPANAS_BANDEJA: 'cuatro' }), null);
  });

  it('un 401 o una respuesta sin lista fallan con un error claro y sin el token', async () => {
    const config = configuracionLectorPlantillas(entorno)!;
    const sinPermiso = new LectorPlantillasChatwootHttp(config, async () => ({ ok: false, status: 401, json: async () => ({}) }));
    await assert.rejects(sinPermiso.leer(), (e: unknown) => e instanceof Error && /401/.test(e.message) && /miembro/.test(e.message) && !e.message.includes('token-lectura'));
    const raro = new LectorPlantillasChatwootHttp(config, async () => ({ ok: true, status: 200, json: async () => ({ payload: 'x' }) }));
    await assert.rejects(raro.leer(), /lista de plantillas/);
    const caido = new LectorPlantillasChatwootHttp(config, async () => {
      throw new Error('ECONNREFUSED');
    });
    await assert.rejects(caido.leer(), (e: unknown) => e instanceof Error && /ECONNREFUSED/.test(e.message) && !e.message.includes('token-lectura'));
  });
});

//*************************************************//
//****  De la bandeja a la fila                 ****//
//*************************************************//

describe('traducción de una plantilla de la bandeja', () => {
  it('trae nombre, idioma, categoría, estado, componentes, id de Meta y el ejemplo del cuerpo; sin los example', () => {
    const leida = plantillaDesdeBandeja(conImagen());
    assert.equal(leida.ok, true);
    const p = (leida as { plantilla: PlantillaDeBandeja }).plantilla;
    assert.deepEqual([p.nombre, p.idioma, p.metaId, p.categoria, p.estadoMeta, p.estado], ['prueba_con_imagen', 'es', '900000000000003', 'marketing', 'APPROVED', 'aprobada']);
    assert.ok(!JSON.stringify(p.componentes).includes('scontent'), 'la URL firmada del encabezado no se guarda');
    const otra = (plantillaDesdeBandeja(conNombre()) as { plantilla: PlantillaDeBandeja }).plantilla;
    assert.deepEqual(otra.ejemplos, ['Mariana']);
    assert.equal(otra.componentes.length, 4);
  });

  it('lo que no se puede guardar se omite con su motivo, sin lanzar', () => {
    for (const [cambio, patron] of [
      [{ id: undefined }, /id de Meta/],
      [{ category: 'PROMO' }, /Categoría/],
      [{ name: 'Con Mayúsculas' }, /nombre/],
      [{ components: [{ type: 'HEADER', format: 'TEXT', text: 'x' }] }, /BODY/],
      [{ status: '' }, /estado/],
    ] as const) {
      const leida = plantillaDesdeBandeja({ ...conNombre(), ...cambio });
      assert.equal(leida.ok, false, JSON.stringify(cambio));
      assert.match((leida as { motivo: string }).motivo, patron);
    }
    assert.equal(plantillaDesdeBandeja('no').ok, false);
  });

  it('dice por qué una campaña con ella no saldría: encabezado de imagen, {{2}}; y nada si no hay barrera', () => {
    const ahora = new Date('2026-10-31T15:00:00Z');
    const de = (crudo: Record<string, unknown>) => (plantillaDesdeBandeja(crudo) as { plantilla: PlantillaDeBandeja }).plantilla;
    assert.deepEqual(bloqueosDeCampana(de(conNombre()), true, ahora), []);
    assert.deepEqual(bloqueosDeCampana(de(sinVariables()), true, ahora), []);
    assert.ok(bloqueosDeCampana(de(conImagen()), true, ahora).some(b => /IMAGE/.test(b)));
    // un monto o una oferta ya no son una barrera («No sale por este canal» se acabó), y lo sensible es un aviso.
    const conMonto = de({ ...sinVariables(), components: [{ type: 'BODY', text: 'Tu asesoría sin costo (valor habitual $300.000). 50 % OFF.' }] });
    assert.deepEqual(bloqueosDeCampana(conMonto, true, ahora), []);
    assert.deepEqual(avisosDeCampana(conMonto), []);
    const conDosis = de({ ...sinVariables(), components: [{ type: 'BODY', text: 'En tu control revisamos la dosis.' }] });
    assert.deepEqual(bloqueosDeCampana(conDosis, true, ahora), []);
    assert.deepEqual(avisosDeCampana(conDosis), [
      'Este texto menciona «dosis». Revísalo antes de aprobar: los mensajes de campaña no deberían dar indicaciones de dosis ni de medicamentos.',
    ]);
    const conDos = de({ ...conNombre(), components: [{ type: 'BODY', text: 'Hola {{1}}, tu cita es el {{2}}.', example: { body_text: [['A', 'B']] } }] });
    assert.ok(bloqueosDeCampana(conDos, true, ahora).some(b => /\{\{2\}\}/.test(b)));
    assert.ok(bloqueosDeCampana(de(conNombre('PAUSED')), false, ahora).some(b => /PAUSED/.test(b)));
    assert.ok(bloqueosDeCampana(de(conNombre()), false, ahora).some(b => /ya no la trae/.test(b)));
  });
});

//*************************************************//
//****  Importar: idempotente e inactivas       ****//
//*************************************************//

describe('importar de la bandeja', () => {
  it('sin lector no lee nada, dice qué falta y queda auditado', async () => {
    const c = await cuenta();
    await assert.rejects(casos(null).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador)), (e: unknown) => e instanceof ErrorReglaNegocio);
    assert.equal((await filas(c.cuentaId)).length, 0);
    assert.equal(await auditadas(c.cuentaId, 'plantillas_bandeja_sin_configurar'), 1);
  });

  it('crea las tres como origen meta, aprobadas y activas, sin llamar a Meta ni enviar nada', async () => {
    const c = await cuenta();
    const bandeja = new BandejaFalsa([conNombre(), sinVariables(), conImagen()]);
    const meta = new MetaQueNoSeLlama();
    const resultado = await casos(bandeja, meta).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual(
      [resultado.leidas, resultado.creadas, resultado.actualizadas, resultado.sinCambios, resultado.inactivadas, resultado.conflictos, resultado.omitidas],
      [3, 3, 0, 0, 0, 0, 0],
    );
    assert.equal(resultado.bandeja, '4');
    assert.equal(resultado.intentoSincronizacionChatwoot, '2026-10-31T00:10:24.294Z');
    assert.equal(meta.llamadas, 0);
    const todas = await filas(c.cuentaId);
    assert.deepEqual(
      todas.map(f => [f.nombre, f.origen, f.estado, f.estado_meta, f.meta_id, f.categoria, f.activa, f.bandeja_origen, f.enviada_en]),
      [
        ['prueba_con_imagen', 'meta', 'aprobada', 'APPROVED', '900000000000003', 'marketing', true, '4', null],
        ['prueba_reactivacion_v1', 'meta', 'aprobada', 'APPROVED', '900000000000001', 'marketing', true, '4', null],
        ['prueba_sin_variables', 'meta', 'aprobada', 'APPROVED', '900000000000002', 'marketing', true, '4', null],
      ],
    );
    assert.equal(todas[1]!.cuerpo, 'Hola {{1}}, ¿agendamos tu asesoría esta semana?');
    assert.deepEqual(todas[1]!.ejemplos, ['Mariana']);
    assert.equal((todas[1]!.componentes as unknown[]).length, 4);
    // El detalle dice que la de imagen no saldría en una campaña.
    assert.ok(resultado.detalle.find(d => d.nombre === 'prueba_con_imagen')!.bloqueosCampana.some(b => /IMAGE/.test(b)));
    assert.equal(await auditadas(c.cuentaId, 'plantillas_importadas_bandeja'), 1);
    // Y el panel las ve.
    const lista = await casos(bandeja).listar(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual(lista.items.map(i => [i.nombre, i.origen, i.activa]).sort(), [
      ['prueba_con_imagen', 'meta', true],
      ['prueba_reactivacion_v1', 'meta', true],
      ['prueba_sin_variables', 'meta', true],
    ]);
  });

  it('las de la línea B con precio u oferta se leen sin «No sale por este canal», y una campaña las usa', async () => {
    const c = await cuenta();
    const oferta = {
      ...sinVariables(),
      id: '900000000000020',
      name: 'lipo_hd_noviembre',
      components: [{ type: 'BODY', text: 'Asesoría sin costo y Servicio HD en $1.700.000 (su valor es $2.300.000). 50 % OFF.' }],
    };
    const conDosis = { ...sinVariables(), id: '900000000000021', name: 'control_plan', components: [{ type: 'BODY', text: 'En tu control revisamos la dosis.' }] };
    const resultado = await casos(new BandejaFalsa([oferta, conDosis])).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.equal(resultado.creadas, 2);
    const deOferta = resultado.detalle.find(d => d.nombre === 'lipo_hd_noviembre')!;
    assert.deepEqual(deOferta.bloqueosCampana, []);
    assert.deepEqual(deOferta.avisosCampana, []);
    assert.doesNotMatch(JSON.stringify(resultado.detalle), /No sale por este canal/);
    const deDosis = resultado.detalle.find(d => d.nombre === 'control_plan')!;
    assert.deepEqual(deDosis.bloqueosCampana, []);
    assert.equal(deDosis.avisosCampana?.length, 1);
    // La lista del panel trae el aviso de la de «dosis» y ninguno de la oferta.
    const lista = await casos(null).listar(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual(lista.items.find(i => i.nombre === 'lipo_hd_noviembre')!.avisos, []);
    assert.equal(lista.items.find(i => i.nombre === 'control_plan')!.avisos?.[0]?.fragmento, 'dosis');
    // Y una campaña se crea con la de la oferta (antes: «Por este canal no se envían precios ni montos»).
    const plantillaId = (await filas(c.cuentaId)).find(f => f.nombre === 'lipo_hd_noviembre')!.id;
    const db = baseConTransaccion(pg);
    const campanas = new CasosCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, {} as never);
    const campana = await campanas.crear(contextoDe(c.cuentaId, c.autor), { nombre: 'Servicio HD', segmento: 'no_asistio', mensaje: 'x', plantillaId });
    assert.match(campana.mensaje, /\$1\.700\.000/);
    assert.deepEqual(campana.avisos, []);
  });

  it('repetirla no duplica ni reescribe: todo «sin cambios» y el mismo número de filas', async () => {
    const c = await cuenta();
    const bandeja = new BandejaFalsa([conNombre(), sinVariables(), conImagen()]);
    await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    const antes = await filas(c.cuentaId);
    // Chatwoot puede devolver las claves en otro orden: el jsonb se compara por su valor.
    bandeja.plantillas = [conImagen(), sinVariables(), Object.fromEntries(Object.entries(conNombre()).reverse())];
    const segunda = await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    const tercera = await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    for (const r of [segunda, tercera]) assert.deepEqual([r.creadas, r.actualizadas, r.sinCambios, r.inactivadas], [0, 0, 3, 0]);
    const despues = await filas(c.cuentaId);
    assert.equal(despues.length, 3);
    assert.deepEqual(despues.map(f => [f.id, f.actualizado_en.toISOString()]), antes.map(f => [f.id, f.actualizado_en.toISOString()]));
  });

  it('marca inactivas las que Meta ya no tiene aprobadas o que la bandeja ya no trae; y las reactiva si vuelven', async () => {
    const c = await cuenta();
    const bandeja = new BandejaFalsa([conNombre(), sinVariables(), conImagen()]);
    await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));

    bandeja.plantillas = [conNombre('PAUSED'), sinVariables()];
    const r = await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual([r.creadas, r.actualizadas, r.sinCambios, r.inactivadas], [0, 0, 1, 2]);
    let todas = await filas(c.cuentaId);
    const por = (nombre: string) => todas.find(f => f.nombre === nombre)!;
    assert.deepEqual([por('prueba_reactivacion_v1').estado, por('prueba_reactivacion_v1').activa], ['pausada', false]);
    assert.deepEqual([por('prueba_con_imagen').estado, por('prueba_con_imagen').activa], ['aprobada', false]);
    assert.ok(por('prueba_con_imagen').inactiva_desde);
    assert.equal(por('prueba_sin_variables').activa, true);
    assert.equal(todas.length, 3, 'inactivar no borra');

    bandeja.plantillas = [conNombre(), sinVariables(), conImagen()];
    const vuelta = await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual([vuelta.actualizadas, vuelta.sinCambios, vuelta.inactivadas], [2, 1, 0]);
    todas = await filas(c.cuentaId);
    assert.ok(todas.every(f => f.activa && f.inactiva_desde === null && f.estado === 'aprobada'));
  });

  it('una lista vacía o una lectura fallida no cambian nada', async () => {
    const c = await cuenta();
    const bandeja = new BandejaFalsa([conNombre()]);
    await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    const antes = await filas(c.cuentaId);

    bandeja.plantillas = [];
    await assert.rejects(casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador)), (e: unknown) => e instanceof ErrorReglaNegocio && e.message === BANDEJA_SIN_PLANTILLAS);
    bandeja.plantillas = new Error('Chatwoot respondió 500');
    await assert.rejects(casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador)), /500.*No se cambió nada/);
    assert.deepEqual(await filas(c.cuentaId), antes);
    assert.equal(await auditadas(c.cuentaId, 'plantillas_bandeja_vacia'), 1);
    assert.equal(await auditadas(c.cuentaId, 'plantillas_bandeja_fallo_lectura'), 1);
  });

  // A-T34 (auditoría, media): las tres maneras de inactivar con un motivo falso.
  it('si la bandeja trae plantillas pero ninguna es válida, se rechaza y no inactiva ninguna (tampoco las del CRM)', async () => {
    const c = await cuenta();
    const delCrm = randomUUID();
    await pg.query(
      `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, estado, estado_meta, meta_id, enviada_en)
       VALUES ($1, $2, 'aprobada_desde_crm', 'utility', 'es', 'Hola {{1}}', 'aprobada', 'APPROVED', '900000000000055', now())`,
      [delCrm, c.cuentaId],
    );
    // La del CRM también está en la bandeja (Chatwoot lista todas las de la WABA).
    const bandeja = new BandejaFalsa([conNombre(), { ...sinVariables(), id: '900000000000055', name: 'aprobada_desde_crm', category: 'UTILITY' }]);
    await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual((await filas(c.cuentaId)).map(f => [f.nombre, f.origen, f.activa]), [
      ['aprobada_desde_crm', 'crm', true],
      ['prueba_reactivacion_v1', 'meta', true],
    ]);
    bandeja.plantillas = [{ ...conNombre(), category: 'PROMO' }, { ...sinVariables(), id: undefined }];
    await assert.rejects(
      casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador)),
      (e: unknown) => e instanceof ErrorReglaNegocio && e.message.startsWith(BANDEJA_SIN_VALIDAS),
    );
    assert.ok((await filas(c.cuentaId)).every(f => f.activa && f.inactiva_desde === null));
    assert.equal(await auditadas(c.cuentaId, 'plantillas_bandeja_sin_validas'), 1);
  });

  it('una que sigue en la bandeja pero se omite por su formato no se da por ausente', async () => {
    const c = await cuenta();
    const bandeja = new BandejaFalsa([conNombre(), sinVariables()]);
    await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    bandeja.plantillas = [{ ...conNombre(), category: 'PROMO' }, sinVariables()];
    const r = await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual([r.omitidas, r.inactivadas, r.sinCambios], [1, 0, 1]);
    assert.ok((await filas(c.cuentaId)).every(f => f.activa));
  });

  it('solo inactiva las de su bandeja: leer otra bandeja no toca las de la primera', async () => {
    const c = await cuenta();
    await casos(new BandejaFalsa([conNombre(), sinVariables()], '4')).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    const r = await casos(new BandejaFalsa([conImagen()], '5')).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual([r.creadas, r.inactivadas], [1, 0]);
    const todas = await filas(c.cuentaId);
    assert.deepEqual(todas.map(f => [f.nombre, f.bandeja_origen, f.activa]), [
      ['prueba_con_imagen', '5', true],
      ['prueba_reactivacion_v1', '4', true],
      ['prueba_sin_variables', '4', true],
    ]);
  });

  it('no pisa un borrador del CRM con el mismo nombre e idioma, omite las repetidas y las mal formadas', async () => {
    const c = await cuenta();
    const crm = casos(null);
    const borrador = await crm.crear(contextoDe(c.cuentaId, c.autor), {
      nombre: 'prueba_reactivacion_v1',
      categoria: 'utility',
      idioma: 'es',
      cuerpo: 'Hola {{1}}, texto del CRM.',
      ejemplos: ['Ana'],
    });
    const bandeja = new BandejaFalsa([conNombre(), { ...sinVariables() }, { ...sinVariables(), id: '900000000000099' }, { ...conImagen(), id: 'abc' }]);
    const r = await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual([r.leidas, r.creadas, r.conflictos, r.omitidas], [4, 1, 1, 2]);
    const todas = await filas(c.cuentaId);
    const delCrm = todas.find(f => f.id === borrador.id)!;
    assert.deepEqual([delCrm.origen, delCrm.estado, delCrm.cuerpo, delCrm.meta_id], ['crm', 'borrador', 'Hola {{1}}, texto del CRM.', null]);
    assert.equal(todas.length, 2);
  });

  it('una del CRM ya enviada a Meta se reconoce por su id: se actualiza su estado, no su texto', async () => {
    const c = await cuenta();
    const id = randomUUID();
    await pg.query(
      `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, estado, estado_meta, meta_id, enviada_en)
       VALUES ($1, $2, 'enviada_desde_crm', 'utility', 'es', 'Texto del CRM {{1}}', 'en_revision', 'PENDING', '900000000000077', now())`,
      [id, c.cuentaId],
    );
    const bandeja = new BandejaFalsa([{ ...conNombre(), id: '900000000000077', name: 'enviada_desde_crm', category: 'MARKETING' }]);
    const r = await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual([r.creadas, r.actualizadas], [0, 1]);
    const [fila] = await filas(c.cuentaId);
    assert.deepEqual([fila!.origen, fila!.estado, fila!.estado_meta, fila!.categoria, fila!.cuerpo, fila!.activa], ['crm', 'aprobada', 'APPROVED', 'utility', 'Texto del CRM {{1}}', true]);
    const categoriaMeta = await pg.query<{ categoria_meta: string }>(`SELECT categoria_meta FROM plantillas_whatsapp WHERE id = $1`, [id]);
    assert.equal(categoriaMeta.rows[0]?.categoria_meta, 'marketing');
  });

  it('una leída de la bandeja no se vuelve a mandar a Meta', async () => {
    const c = await cuenta();
    const meta = new MetaQueNoSeLlama();
    await casos(new BandejaFalsa([sinVariables()])).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    const [fila] = await filas(c.cuentaId);
    await assert.rejects(casos(null, meta).enviarAMeta(contextoDe(c.cuentaId, c.aprobador), fila!.id), (e: unknown) => e instanceof ErrorReglaNegocio && e.message === YA_ESTA_EN_META);
    assert.equal(meta.llamadas, 0);
  });

  it('la base exige id de Meta, componentes y bandeja a una de origen meta, y fecha a una inactiva', async () => {
    const c = await cuenta();
    await assert.rejects(
      pg.query(
        `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, estado, origen) VALUES ($1, $2, 'sin_meta', 'marketing', 'es', 'Hola', 'aprobada', 'meta')`,
        [randomUUID(), c.cuentaId],
      ),
      /plantilla_/,
    );
    await assert.rejects(
      pg.query(`INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, activa) VALUES ($1, $2, 'sin_fecha', 'marketing', 'es', 'Hola', false)`, [
        randomUUID(),
        c.cuentaId,
      ]),
      /plantilla_inactiva_con_fecha/,
    );
  });
});

//*************************************************//
//****  Campañas: inactiva no sale; envío apagado ****//
//*************************************************//

describe('campañas con plantillas de la bandeja', () => {
  function campanas(mensajeria: ProveedorMensajeria) {
    const db = baseConTransaccion(pg);
    return new CasosCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, mensajeria, { plantilla: '' }, null);
  }

  it('una campaña no se crea ni se envía con una plantilla inactiva; con la activa se crea con su cuerpo', async () => {
    const c = await cuenta();
    const bandeja = new BandejaFalsa([conNombre(), sinVariables()]);
    await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    const todas = await filas(c.cuentaId);
    const activa = todas.find(f => f.nombre === 'prueba_reactivacion_v1')!;
    const mensajeria = new MensajeriaFalsa();
    const casosC = campanas(mensajeria);
    const creada = await casosC.crear(contextoDe(c.cuentaId, c.autor), { nombre: 'Reactivación', segmento: 'no_asistio', mensaje: 'x', plantillaId: activa.id });
    assert.equal(creada.mensaje, 'Hola {{1}}, ¿agendamos tu asesoría esta semana?');
    await casosC.preparar(contextoDe(c.cuentaId, c.autor), creada.id);
    await casosC.aprobar(contextoDe(c.cuentaId, c.aprobador), creada.id, { aprobar: true });

    // La bandeja deja de traerla: la siguiente lectura la inactiva.
    bandeja.plantillas = [sinVariables()];
    await casos(bandeja).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    await assert.rejects(
      casosC.crear(contextoDe(c.cuentaId, c.autor), { nombre: 'Otra', segmento: 'no_asistio', mensaje: 'x', plantillaId: activa.id }),
      (e: unknown) => e instanceof ErrorValidacion && e.detalles.some(d => d.campo === 'plantillaId'),
    );
    await assert.rejects(casosC.enviar(contextoDe(c.cuentaId, c.aprobador), creada.id), (e: unknown) => e instanceof ErrorReglaNegocio && e.message === PLANTILLA_NO_APROBADA);
    assert.equal(mensajeria.enviados.length, 0);
  });

  it('poner la bandeja para leer las plantillas NO enciende el envío de campañas', () => {
    const entorno: NodeJS.ProcessEnv = {
      CHATWOOT_URL: 'http://chatwoot-negocio-rails:3000',
      CHATWOOT_CUENTA_ID: '1',
      CHATWOOT_TOKEN: 'x',
      CHATWOOT_TOKEN_ENVIO: 'y',
      CRM_ENVIO_CAMPANAS_BANDEJA: '4',
    };
    assert.equal(estadoEnvioDesdeEntorno(entorno).estado, 'apagado');
    const proveedores = proveedoresEnvioCampanas(entorno) as { provide: unknown }[];
    assert.ok(!proveedores.some(p => p.provide === OPCIONES_ENVIO_CAMPANAS));
    assert.ok(crearLectorPlantillasBandeja(entorno));
  });

  it('retirar las importadas borra solo las de la bandeja que ninguna campaña usa', async () => {
    const c = await cuenta();
    const crm = casos(null);
    await crm.crear(contextoDe(c.cuentaId, c.autor), { nombre: 'del_crm', categoria: 'utility', idioma: 'es', cuerpo: 'Hola {{1}}', ejemplos: ['Ana'] });
    await casos(new BandejaFalsa([conNombre(), sinVariables()])).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    const usada = (await filas(c.cuentaId)).find(f => f.nombre === 'prueba_sin_variables')!;
    await campanas(new MensajeriaFalsa()).crear(contextoDe(c.cuentaId, c.autor), { nombre: 'Usa una', segmento: 'no_asistio', mensaje: 'x', plantillaId: usada.id });

    const r = await crm.retirarImportadas(contextoDe(c.cuentaId, c.aprobador));
    assert.deepEqual(r, { retiradas: 1, enUso: 1 });
    assert.deepEqual((await filas(c.cuentaId)).map(f => [f.nombre, f.origen]), [
      ['del_crm', 'crm'],
      ['prueba_sin_variables', 'meta'],
    ]);
    assert.equal(await auditadas(c.cuentaId, 'plantillas_importadas_retiradas'), 1);
  });
});

describe('el ejemplo de variables', () => {
  it('.env.example deja CRM_ENVIO_CAMPANAS en manos del negocio (sin decisión, apagado) y explica la bandeja de las plantillas', () => {
    const texto = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match(texto, /^CRM_ENVIO_CAMPANAS=panel$/m);
    olvidarDecisionesNegocio();
    assert.equal(interruptorDelPanelEncendido('envio_campanas', { CRM_ENVIO_CAMPANAS: /^CRM_ENVIO_CAMPANAS=(.*)$/m.exec(texto)![1] }), false);
  });

});

//*************************************************//
//**** la línea A y la línea B son WABAs distintas ****//
//*************************************************//

/** Doble de dos bandejas (la línea A = 4, la línea B = 6), cada una con su lista. */
class DosBandejas implements LectorPlantillasBandeja {
  readonly bandeja = '6';
  readonly bandejas = ['6', '4'];
  pedidas: (string | undefined)[] = [];
  constructor(public readonly listas: Record<string, unknown[]>) {}
  async leer(bandeja?: string): Promise<LecturaPlantillasBandeja> {
    this.pedidas.push(bandeja);
    const b = bandeja ?? this.bandeja;
    return { bandeja: b, plantillas: structuredClone(this.listas[b] ?? []), intentoSincronizacion: null };
  }
}

/** Una plantilla de la bandeja con su id de Meta (cada WABA da ids distintos a la «misma» plantilla). */
function deMeta(id: string, name: string, texto = '¿Agendamos tu asesoría esta semana?'): Record<string, unknown> {
  return { id, name, language: 'es', status: 'APPROVED', category: 'MARKETING', parameter_format: 'POSITIONAL', components: [{ type: 'BODY', text: texto }] };
}

describe('plantillas por bandeja (WABA): 300 = bandeja 4, 304 = bandeja 6', () => {
  const LISTAS = {
    '4': [deMeta('400000000000001', 'recordatorio_cita_v1', 'Te recordamos tu cita de asesoría.'), deMeta('400000000000002', 'rmk_dia1_prueba')],
    '6': [deMeta('600000000000001', 'temporada_prueba'), deMeta('600000000000002', 'rmk_dia1_prueba')],
  };
  function casosCon(lector: LectorPlantillasBandeja, entorno: NodeJS.ProcessEnv = { CRM_ENVIO_CAMPANAS_BANDEJA: '6' }) {
    const db = baseConTransaccion(pg);
    return new CasosPlantillasWhatsapp(db as never, new Auditor(db as never), new MetaQueNoSeLlama(), entorno, lector);
  }

  it('la 103 cambia el único: por bandeja, nombre e idioma (el viejo ya no está)', async () => {
    const indices = (await pg.query<{ indexname: string; indexdef: string }>(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'plantillas_whatsapp'`)).rows;
    assert.ok(!indices.some(i => i.indexname === 'plantillas_whatsapp_nombre_idioma'));
    const nuevo = indices.find(i => i.indexname === 'plantillas_whatsapp_bandeja_nombre_idioma');
    assert.ok(nuevo && /UNIQUE/.test(nuevo.indexdef) && /bandeja_origen/.test(nuevo.indexdef), JSON.stringify(indices));
  });

  it('leer la 4 y la 6: la misma plantilla por nombre queda dos veces, cada una con su bandeja y su id; releer no pisa la otra', async () => {
    const c = await cuenta();
    const lector = new DosBandejas(LISTAS);
    const r6 = await casosCon(lector).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    const r4 = await casosCon(lector).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador), { bandeja: '4' });
    assert.deepEqual([r6.bandeja, r6.creadas, r4.bandeja, r4.creadas], ['6', 2, '4', 2]);
    assert.deepEqual(lector.pedidas, [undefined, '4']);
    const todas = await filas(c.cuentaId);
    assert.deepEqual(
      todas.map(f => [f.bandeja_origen, f.nombre, f.meta_id]).sort(),
      [
        ['4', 'recordatorio_cita_v1', '400000000000001'],
        ['4', 'rmk_dia1_prueba', '400000000000002'],
        ['6', 'rmk_dia1_prueba', '600000000000002'],
        ['6', 'temporada_prueba', '600000000000001'],
      ],
    );
    // Releer la 6 no inactiva ni cambia las de la 4.
    const otra = await casosCon(lector).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador), { bandeja: '6' });
    assert.equal(otra.inactivadas, 0);
    assert.ok((await filas(c.cuentaId)).every(f => f.activa));
  });

  it('con varias bandejas, una del CRM ya en Meta y nunca leída no se da por inactiva porque falte en una de ellas', async () => {
    const c = await cuenta();
    await pg.query(
      `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, estado, meta_id, enviada_en)
       VALUES ($1, $2, 'del_crm_en_la_300', 'marketing', 'es', 'Hola', '[]'::jsonb, 'aprobada', '400000000000099', now())`,
      [randomUUID(), c.cuentaId],
    );
    await casosCon(new DosBandejas(LISTAS)).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    assert.equal((await filas(c.cuentaId)).find(f => f.nombre === 'del_crm_en_la_300')!.activa, true);
  });

  it('una bandeja que no está configurada no se lee (ni llega a la URL)', async () => {
    const c = await cuenta();
    const lector = new DosBandejas(LISTAS);
    await assert.rejects(
      casosCon(lector).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador), { bandeja: '5' }),
      (e: unknown) => e instanceof ErrorReglaNegocio && /El CRM no lee la línea 5/.test(e.message),
    );
    await assert.rejects(casosCon(lector).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador), { bandeja: '6/../4' }), ErrorReglaNegocio);
    assert.deepEqual(lector.pedidas, []);
    assert.equal(await auditadas(c.cuentaId, 'plantillas_bandeja_no_permitida'), 2);
  });

  it('el panel de campañas (para=campana) solo ofrece las de la bandeja de campañas y las del CRM sin bandeja', async () => {
    const c = await cuenta();
    const lector = new DosBandejas(LISTAS);
    await casosCon(lector).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    await casosCon(lector).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador), { bandeja: '4' });
    await casosCon(lector).crear(contextoDe(c.cuentaId, c.autor), { nombre: 'del_crm_sin_bandeja', categoria: 'marketing', idioma: 'es', cuerpo: 'Hola {{1}}', ejemplos: ['Ana'] });
    const paraCampana = await casosCon(lector).listar(contextoDe(c.cuentaId, c.autor), 'campana');
    assert.deepEqual(paraCampana.items.map(p => [p.bandejaOrigen ?? '-', p.nombre]).sort(), [
      ['-', 'del_crm_sin_bandeja'],
      ['6', 'rmk_dia1_prueba'],
      ['6', 'temporada_prueba'],
    ]);
    assert.deepEqual(paraCampana.bandejas, { campanas: '6', lectura: ['6'] });
    const todas = await casosCon(lector).listar(contextoDe(c.cuentaId, c.autor));
    assert.equal(todas.items.length, 5, 'la lista completa (la página de plantillas) trae las de las dos bandejas');
    // Una del CRM no puede repetir el nombre de una de cualquier bandeja.
    await assert.rejects(
      casosCon(lector).crear(contextoDe(c.cuentaId, c.autor), { nombre: 'rmk_dia1_prueba', categoria: 'marketing', idioma: 'es', cuerpo: 'Hola', ejemplos: [] }),
      /Ya hay una plantilla con ese nombre/,
    );
  });

  it('los avisos con plantilla fija salen por la bandeja de su WABA (dd_* = la 4); ambigua o desconocida, lo dicen', async () => {
    const c = await cuenta();
    const lector = new DosBandejas(LISTAS);
    await casosCon(lector).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador));
    await casosCon(lector).importarDeBandeja(contextoDe(c.cuentaId, c.aprobador), { bandeja: '4' });
    const db = baseConTransaccion(pg) as never;
    assert.equal(await bandejaDePlantilla(db, c.cuentaId, 'recordatorio_cita_v1', 'es'), '4');
    assert.equal(await bandejaDePlantilla(db, c.cuentaId, 'temporada_prueba'), '6');
    assert.equal(await bandejaDePlantilla(db, c.cuentaId, 'no_existe'), undefined, 'sin copia en el CRM: la del conector, como antes');
    await assert.rejects(
      bandejaDePlantilla(db, c.cuentaId, 'rmk_dia1_prueba'),
      (e: unknown) => e instanceof ErrorEnvioNoIntentado && /varias líneas \(4, 6\)/.test(e.message),
    );
  });

  it('CRM_PLANTILLAS_BANDEJAS: la de campañas primero, sin repetir; un id que no es número se dice', () => {
    assert.deepEqual(bandejasDePlantillas({ CRM_ENVIO_CAMPANAS_BANDEJA: '6', CRM_PLANTILLAS_BANDEJAS: '4, 6' }), { bandejas: ['6', '4'], invalidas: [] });
    assert.deepEqual(bandejasDePlantillas({ CRM_ENVIO_CAMPANAS_BANDEJA: '6' }).bandejas, ['6']);
    const base = { CHATWOOT_URL: 'http://x', CHATWOOT_CUENTA_ID: '1', CHATWOOT_TOKEN: 't', CRM_ENVIO_CAMPANAS_BANDEJA: '6' };
    assert.match(faltaParaLeerPlantillas({ ...base, CRM_PLANTILLAS_BANDEJAS: '4,linea-a' }) ?? '', /corregir las líneas adicionales \(linea-a/);
    assert.deepEqual(configuracionLectorPlantillas({ ...base, CRM_PLANTILLAS_BANDEJAS: '4' })?.bandejas, ['6', '4']);
  });

  it('el lector HTTP solo pide bandejas configuradas', async () => {
    const urls: string[] = [];
    const lector = new LectorPlantillasChatwootHttp({ url: 'http://chatwoot', cuentaId: '1', token: 't', bandeja: '6', bandejas: ['6', '4'] }, async url => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => ({ payload: [] }) };
    });
    await lector.leer('4');
    await lector.leer();
    await assert.rejects(lector.leer('5'), /no está entre las que lee el CRM/);
    assert.deepEqual(urls, ['http://chatwoot/api/v1/accounts/1/inboxes/4/message_templates', 'http://chatwoot/api/v1/accounts/1/inboxes/6/message_templates']);
  });
});
