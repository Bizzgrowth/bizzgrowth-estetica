import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import type { MensajeEnviado, MensajeSaliente, ProveedorMensajeria } from '../src/integraciones/puertos';
import { type MensajesEntrantes, SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import {
  CasosAutorizacionComercial,
  decisionComercialDe,
  decisionDeBoton,
  modoAutorizacionDe,
  motivoComercial,
  PLANTILLAS_AUTORIZACION_COMERCIAL,
} from '../src/modulos/supervision/campanas-autorizacion';
import { CasosBajasCampanas, LISTA_BAJA_VACIA } from '../src/modulos/supervision/campanas-baja';
import { calcularExclusiones, TEXTO_MOTIVO } from '../src/modulos/supervision/campanas-exclusiones';
import { CasosCampanas } from '../src/modulos/supervision/casos-campanas';
import {
  ESTADO_ENVIO_CAMPANAS,
  type EstadoEnvioCampanas,
  OPCIONES_ENVIO_CAMPANAS,
  type OpcionesEnvioCampanas,
  proveedoresEnvioCampanas,
} from '../src/modulos/supervision/envio-campanas';
import { Auditor } from '../src/nucleo/auditor';
import { autorizarComercial } from './apoyo-autorizacion';
import { baseConTransaccion, cifradorTransparente, contextoDe } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * autorización comercial «solo con plantilla».
 *
 * - «Sí, acepto» (botón de la plantilla `autorizacion_novedades_v1`) →
 *   autorización con fecha, hash del texto exacto y plantilla de origen;
 * - «No, gracias» → rechazo; BAJA → retiro;
 * - toda campaña sale solo a quien tiene la autorización vigente, salvo la
 *   propia plantilla de autorización, que sale a quien no ha respondido.
 *
 * Contra PostgreSQL (PGlite con todas las migraciones, 053 incluida) y el
 * código real. La mensajería es un doble y el sincronizador lee un Chatwoot
 * falso: nada sale a la red.
 */

Logger.overrideLogger(false);

let pg: PGlite;

/** Lunes, 10:00 en la zona del negocio: dentro de la ventana de envío. */
const LUNES_10 = new Date('2026-10-26T15:00:00Z');
const CONFIGURADO = {
  CRM_ENVIO_CAMPANAS: 'encendido',
  CRM_ENVIO_CAMPANAS_BANDEJA: '4',
  CHATWOOT_URL: 'http://chatwoot.prueba',
  CHATWOOT_TOKEN: 'token-admin',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_TOKEN_ENVIO: 'token-envio',
};
const AUTORIZACION = 'autorizacion_novedades_v1';

/** El cuerpo tal como se creó en Meta (no se copia a mano: se lee de la copia de lo enviado, `fixtures/plantillas-meta-creadas.json`). */
const CUERPO_AUTORIZACION: string = (() => {
  const creadas = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'plantillas-meta-creadas.json'), 'utf8'),
  ) as { corridas: { intentos?: { nombre: string; enviado: { components: { type: string; text?: string }[] } }[] }[] };
  const intento = creadas.corridas.flatMap(c => c.intentos ?? []).find(i => i.nombre === AUTORIZACION)!;
  return intento.enviado.components.find(c => c.type === 'BODY')!.text!;
})();
const CUERPO_MARKETING = 'Hola {{1}}, ¿te ayudamos a reagendar tu asesoría con el profesional?';

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

//*************************************************//
//****  Apoyo                                  ****//
//*************************************************//

/** Mensajería falsa (no el simulador): ids numéricos como los de Chatwoot y un gancho antes de aceptar. */
class MensajeriaFalsa implements ProveedorMensajeria {
  readonly nombre = 'chatwoot-prueba';
  readonly enviados: MensajeSaliente[] = [];
  antesDeAceptar: ((mensaje: MensajeSaliente) => Promise<void>) | null = null;
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    await this.antesDeAceptar?.(mensaje);
    this.enviados.push(mensaje);
    const n = this.enviados.length;
    return { idExterno: String(7000 + n), estado: 'enviado', conversacionId: String(8000 + n) };
  }
}

function valorDe(proveedores: ReturnType<typeof proveedoresEnvioCampanas>, simbolo: symbol): unknown {
  const p = proveedores.find(x => typeof x === 'object' && x !== null && 'provide' in x && x.provide === simbolo) as { useValue?: unknown } | undefined;
  return p?.useValue;
}

function montar() {
  const proveedores = proveedoresEnvioCampanas(CONFIGURADO);
  const estado = valorDe(proveedores, ESTADO_ENVIO_CAMPANAS) as EstadoEnvioCampanas;
  const opciones = { ...(valorDe(proveedores, OPCIONES_ENVIO_CAMPANAS) as OpcionesEnvioCampanas), reloj: () => LUNES_10, dormir: async () => undefined };
  const db = baseConTransaccion(pg);
  const mensajeria = new MensajeriaFalsa();
  return {
    mensajeria,
    campanas: new CasosCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, mensajeria, opciones, null, null, estado, null),
    autorizacion: new CasosAutorizacionComercial(db as never, new Auditor(db as never), cifradorTransparente as never, null),
    bajas: new CasosBajasCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, null, { lista: LISTA_BAJA_VACIA, avisos: [] }),
  };
}

interface Escenario {
  cuentaId: string;
  autor: string;
  aprobador: string;
  profesionalId: string;
}

async function escenario(): Promise<Escenario> {
  const cuentaId = randomUUID();
  const autor = randomUUID();
  const aprobador = randomUUID();
  const profesionalId = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio de prueba')`, [cuentaId]);
  for (const [id, nombre] of [[autor, 'Autora'], [aprobador, 'Aprobadora']] as const) {
    await pg.query(`INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id) VALUES ($1, $2, $3, 'x', 'user', $4)`, [
      id,
      nombre,
      `${id}@prueba.co`,
      cuentaId,
    ]);
  }
  await pg.query(`INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible) VALUES ($1, $2, $3, 'Profesional Prueba')`, [profesionalId, cuentaId, aprobador]);
  return { cuentaId, autor, aprobador, profesionalId };
}

let telefonos = 0;
/** Cliente del segmento «no asistió», con consentimiento de datos y SIN autorización comercial. */
async function cliente(e: Escenario, nombre: string): Promise<{ id: string; telefono: string; hash: string }> {
  const id = randomUUID();
  telefonos += 1;
  const telefono = `+57303${String(telefonos).padStart(7, '0')}`;
  const hash = `h-${telefono}`;
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash) VALUES ($1, $2, $3, 'Pérez', $4, $5)`,
    [id, e.cuentaId, nombre, telefono, hash],
  );
  await pg.query(
    `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
     VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'no_asistio')`,
    [randomUUID(), e.cuentaId, id, e.profesionalId],
  );
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, accion, recurso, recurso_id, despues, ocurrido_en)
     VALUES ($1, $2, 'consentimiento_datos_aceptado', 'cliente', $3, '{"canal":"whatsapp"}'::jsonb, now() - interval '2 hours')`,
    [randomUUID(), e.cuentaId, id],
  );
  return { id, telefono, hash };
}

async function plantilla(e: Escenario, nombre: string, cuerpo: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, estado, meta_id, enviada_en)
     VALUES ($1, $2, $3, 'marketing', 'es', $4, '[]'::jsonb, 'aprobada', '990000000000999', now())`,
    [id, e.cuentaId, nombre, cuerpo],
  );
  return id;
}

/** Crea, prepara, aprueba y envía una campaña del segmento «no asistió» con esa plantilla. */
async function enviarCampana(c: CasosCampanas, e: Escenario, plantillaId: string): Promise<string> {
  const creada = await c.crear(contextoDe(e.cuentaId, e.autor), { nombre: 'Campaña de prueba', segmento: 'no_asistio', mensaje: 'se reemplaza', plantillaId });
  await c.preparar(contextoDe(e.cuentaId, e.autor), creada.id);
  await c.aprobar(contextoDe(e.cuentaId, e.aprobador), creada.id, { aprobar: true });
  await c.enviar(contextoDe(e.cuentaId, e.aprobador), creada.id);
  // «Un contacto comercial al día» (spec P5 l.55): lo enviado pasa a ayer para que la campaña siguiente de la prueba pueda salir.
  await pg.query(`UPDATE envios_campana SET reservado_en = reservado_en - interval '1 day' WHERE campana_id = $1 AND reservado_en IS NOT NULL`, [creada.id]);
  return creada.id;
}

async function envioDe(campanaId: string, clienteId: string): Promise<{ id: string; estado: string; motivo_exclusion: string | null; id_externo: string | null; conversacion_externa: string | null }> {
  const r = await pg.query<{ id: string; estado: string; motivo_exclusion: string | null; id_externo: string | null; conversacion_externa: string | null }>(
    `SELECT id, estado, motivo_exclusion, id_externo, conversacion_externa FROM envios_campana WHERE campana_id = $1 AND cliente_id = $2`,
    [campanaId, clienteId],
  );
  return r.rows[0]!;
}

/** Lo que el sincronizador avisa: un mensaje de la persona en su conversación de WhatsApp. */
function respuesta(
  hash: string,
  conversacion: string | number,
  texto: string,
  responde: { a?: string | number | null; externo?: string | null } = {},
  opciones: { porTelefono?: boolean; id?: number } = {},
): MensajesEntrantes {
  return {
    conversacionId: Number(conversacion),
    bandejaId: 4,
    identidadHash: hash,
    porTelefono: opciones.porTelefono ?? true,
    mensajes: [
      {
        id: opciones.id ?? 90_000 + Math.floor(Math.random() * 1e6),
        en: Date.now(),
        texto,
        respondeA: responde.a === undefined || responde.a === null ? null : Number(responde.a),
        respondeAExterno: responde.externo ?? null,
      },
    ],
  };
}

async function filasDe(cuentaId: string, hash: string) {
  return (
    await pg.query<{
      decision: string;
      origen: string;
      plantilla_nombre: string | null;
      boton_texto: string | null;
      texto_sha256: string | null;
      envio_id: string | null;
      baja_id: string | null;
    }>(
      `SELECT decision, origen, plantilla_nombre, boton_texto, texto_sha256, envio_id, baja_id
       FROM autorizaciones_comerciales WHERE cuenta_id = $1 AND telefono_hash = $2 ORDER BY respondida_en, registrada_en`,
      [cuentaId, hash],
    )
  ).rows;
}

async function auditorias(cuentaId: string, accion: string): Promise<Record<string, unknown>[]> {
  const r = await pg.query<{ despues: Record<string, unknown> }>(`SELECT despues FROM auditoria WHERE cuenta_id = $1 AND accion = $2 ORDER BY ocurrido_en`, [
    cuentaId,
    accion,
  ]);
  return r.rows.map(f => f.despues);
}

//*************************************************//
//****  Reglas puras                           ****//
//*************************************************//

describe('autorización comercial · reglas', () => {
  it('solo los dos botones de la plantilla de autorización cuentan (sin tildes, mayúsculas ni signos)', () => {
    assert.deepEqual(PLANTILLAS_AUTORIZACION_COMERCIAL[AUTORIZACION], { acepta: 'Sí, acepto', rechaza: 'No, gracias' });
    for (const texto of ['Sí, acepto', 'si acepto', 'SÍ, ACEPTO!', ' Sí,  acepto. ']) assert.equal(decisionDeBoton(texto, AUTORIZACION), 'aceptada', texto);
    for (const texto of ['No, gracias', 'no gracias', 'NO GRACIAS']) assert.equal(decisionDeBoton(texto, AUTORIZACION), 'rechazada', texto);
    for (const texto of ['Sí', 'Acepto', 'sí, acepto los términos', 'No', 'Sí, agendar', 'BAJA', '', 'Sí, autorizo']) {
      assert.equal(decisionDeBoton(texto, AUTORIZACION), null, texto);
    }
    assert.equal(decisionDeBoton('Sí, acepto', 'asesoria_revision_v2'), null, 'otra plantilla no da autorización');
  });

  it('toda campaña exige la autorización; la de autorización se pide a quien no ha respondido', () => {
    assert.equal(modoAutorizacionDe(AUTORIZACION), 'pedir');
    assert.equal(modoAutorizacionDe('asesoria_revision_v2'), 'exigir');
    assert.equal(modoAutorizacionDe(null), 'exigir', 'sin plantilla, ante la duda, se exige');
    const casos: [Parameters<typeof motivoComercial>[1], string | null, string | null][] = [
      [null, 'sinAutorizacionComercial', null],
      ['aceptada', null, 'decisionComercial'],
      ['rechazada', 'sinAutorizacionComercial', 'decisionComercial'],
      ['retirada', 'sinAutorizacionComercial', null],
    ];
    for (const [decision, exigir, pedir] of casos) {
      assert.equal(motivoComercial('exigir', decision), exigir, `exigir · ${decision}`);
      assert.equal(motivoComercial('pedir', decision), pedir, `pedir · ${decision}`);
    }
  });
});

//*************************************************//
//****  De punta a punta                       ****//
//*************************************************//

describe('autorización comercial · de punta a punta', () => {
  it('la plantilla de autorización sale a quien no la tiene; «Sí, acepto» la registra con fecha, hash del texto y plantilla; una campaña normal solo le llega a ella', async () => {
    const e = await escenario();
    const m = montar();
    const ana = await cliente(e, 'Ana');
    const bea = await cliente(e, 'Bea');
    const autorizacion = await plantilla(e, AUTORIZACION, CUERPO_AUTORIZACION);

    // 1. La plantilla de autorización sale a las dos: ninguna tiene autorización comercial.
    const pedida = await enviarCampana(m.campanas, e, autorizacion);
    assert.deepEqual(new Set(m.mensajeria.enviados.map(x => x.destinatario)), new Set([ana.telefono, bea.telefono]));
    assert.ok(m.mensajeria.enviados.every(x => x.plantilla === AUTORIZACION));
    // («La IA»): a una campaña le contesta la IA; el envío no saca la conversación del bot.
    assert.ok(m.mensajeria.enviados.every(x => x.conversacion === 'como_esta' && x.equipo === undefined));
    const envioAna = await envioDe(pedida, ana.id);
    assert.equal(envioAna.estado, 'enviado');

    // 2. Ana toca «Sí, acepto»: Chatwoot apunta (in_reply_to) al mensaje de la plantilla en su conversación.
    const textoMostrado = CUERPO_AUTORIZACION.replace('{{1}}', 'Ana');
    const lectura = respuesta(ana.hash, envioAna.conversacion_externa!, 'Sí, acepto', { a: envioAna.id_externo, externo: 'wamid.ANA' });
    assert.equal(await m.autorizacion.registrar(lectura, e.cuentaId), 1);
    assert.equal(await m.autorizacion.registrar(lectura, e.cuentaId), 0, 'releer la conversación no duplica');
    const filas = await filasDe(e.cuentaId, ana.hash);
    assert.deepEqual(filas, [
      {
        decision: 'aceptada',
        origen: 'boton_plantilla',
        plantilla_nombre: AUTORIZACION,
        boton_texto: 'Sí, acepto',
        texto_sha256: createHash('sha256').update(textoMostrado, 'utf8').digest('hex'),
        envio_id: envioAna.id,
        baja_id: null,
      },
    ]);
    const auditada = await auditorias(e.cuentaId, 'autorizacion_comercial_aceptada');
    assert.equal(auditada.length, 1);
    assert.equal(auditada[0]!['plantilla'], AUTORIZACION);
    assert.equal(auditada[0]!['textoSha256'], filas[0]!.texto_sha256);
    assert.deepEqual(auditada[0]!['clientes'], [ana.id]);
    assert.equal(JSON.stringify(auditada[0]).includes(ana.telefono), false, 'ni el teléfono en la auditoría');
    assert.equal(await decisionComercialDe(pg as never, e.cuentaId, ana.hash), 'aceptada');

    // 3. Una campaña normal (MARKETING) sale solo a Ana; Bea, sin autorización, queda fuera con su motivo.
    m.mensajeria.enviados.length = 0;
    const normal = await enviarCampana(m.campanas, e, await plantilla(e, 'reagendar_asesoria', CUERPO_MARKETING));
    assert.deepEqual(m.mensajeria.enviados.map(x => x.destinatario), [ana.telefono]);
    const fueraBea = await envioDe(normal, bea.id);
    assert.deepEqual([fueraBea.estado, fueraBea.motivo_exclusion], ['excluido', TEXTO_MOTIVO.sinAutorizacionComercial]);

    // 4. La plantilla de autorización no se le vuelve a pedir a Ana (ya aceptó); a Bea, sí.
    m.mensajeria.enviados.length = 0;
    const otraVez = await enviarCampana(m.campanas, e, autorizacion);
    assert.deepEqual(m.mensajeria.enviados.map(x => x.destinatario), [bea.telefono]);
    const fueraAna = await envioDe(otraVez, ana.id);
    assert.deepEqual([fueraAna.estado, fueraAna.motivo_exclusion], ['excluido', TEXTO_MOTIVO.decisionComercial]);
  });

  it('«No, gracias» queda como rechazo: no recibe campañas y no se le vuelve a pedir', async () => {
    const e = await escenario();
    const m = montar();
    const caro = await cliente(e, 'Caro');
    const autorizacion = await plantilla(e, AUTORIZACION, CUERPO_AUTORIZACION);
    const pedida = await enviarCampana(m.campanas, e, autorizacion);
    const envio = await envioDe(pedida, caro.id);

    assert.equal(await m.autorizacion.registrar(respuesta(caro.hash, envio.conversacion_externa!, 'No, gracias', { a: envio.id_externo }), e.cuentaId), 1);
    const filas = await filasDe(e.cuentaId, caro.hash);
    assert.deepEqual(
      filas.map(f => [f.decision, f.boton_texto, f.envio_id]),
      [['rechazada', 'No, gracias', envio.id]],
    );
    assert.equal((await auditorias(e.cuentaId, 'autorizacion_comercial_rechazada')).length, 1);

    m.mensajeria.enviados.length = 0;
    const normal = await enviarCampana(m.campanas, e, await plantilla(e, 'reagendar_asesoria', CUERPO_MARKETING));
    const otraVez = await enviarCampana(m.campanas, e, autorizacion);
    assert.deepEqual(m.mensajeria.enviados, []);
    assert.equal((await envioDe(normal, caro.id)).motivo_exclusion, TEXTO_MOTIVO.sinAutorizacionComercial);
    assert.equal((await envioDe(otraVez, caro.id)).motivo_exclusion, TEXTO_MOTIVO.decisionComercial);
  });

  it('BAJA retira la autorización (una vez, con la baja de origen) y levantar la baja no la devuelve', async () => {
    const e = await escenario();
    const m = montar();
    const dani = await cliente(e, 'Dani');
    await autorizarComercial(pg, e.cuentaId, 'cliente', dani.id);
    assert.equal(await decisionComercialDe(pg as never, e.cuentaId, dani.hash), 'aceptada');

    const baja = respuesta(dani.hash, 6001, 'BAJA');
    assert.equal(await m.bajas.registrar(baja, e.cuentaId), 1);
    assert.equal(await m.bajas.registrar(baja, e.cuentaId), 0);
    const bajaId = (await pg.query<{ id: string }>(`SELECT id FROM bajas_campanas WHERE cuenta_id = $1 AND telefono_hash = $2`, [e.cuentaId, dani.hash])).rows[0]!.id;
    const filas = await filasDe(e.cuentaId, dani.hash);
    assert.deepEqual(
      filas.map(f => [f.decision, f.origen, f.baja_id]),
      [
        ['aceptada', 'boton_plantilla', null],
        ['retirada', 'baja_whatsapp', bajaId],
      ],
      'un solo retiro aunque se relea la conversación',
    );
    assert.equal((await auditorias(e.cuentaId, 'autorizacion_comercial_retirada')).length, 1);
    assert.equal(await decisionComercialDe(pg as never, e.cuentaId, dani.hash), 'retirada');

    // Con la baja activa: fuera por la baja y por no tener autorización.
    const conBaja = await calcularExclusiones(pg as never, e.cuentaId, [{ tipo: 'cliente', id: dani.id }], []);
    assert.deepEqual(conBaja.get(`cliente:${dani.id}`), ['noContactar', 'sinAutorizacionComercial']);

    // Una persona levanta la baja: sigue sin autorización comercial hasta un «Sí, acepto» nuevo…
    await m.bajas.levantar(contextoDe(e.cuentaId, e.aprobador), bajaId, { motivo: 'Falso positivo revisado por la coordinadora.' });
    const levantada = await calcularExclusiones(pg as never, e.cuentaId, [{ tipo: 'cliente', id: dani.id }], []);
    assert.deepEqual(levantada.get(`cliente:${dani.id}`), ['sinAutorizacionComercial']);
    // …y a ella sí se le puede volver a pedir.
    const pedir = await calcularExclusiones(pg as never, e.cuentaId, [{ tipo: 'cliente', id: dani.id }], [], process.env, 'pedir');
    assert.equal(pedir.get(`cliente:${dani.id}`), undefined);
  });

  it('lo que no cuenta: un «Sí, acepto» escrito sin responder a la plantilla, en respuesta a otra campaña, a otra conversación, otro texto o por Instagram', async () => {
    const e = await escenario();
    const m = montar();
    const eva = await cliente(e, 'Eva');
    await autorizarComercial(pg, e.cuentaId, 'cliente', eva.id);
    const normal = await enviarCampana(m.campanas, e, await plantilla(e, 'reagendar_asesoria', CUERPO_MARKETING));
    const envioNormal = await envioDe(normal, eva.id);
    const hash = `h-sin-autorizacion-${randomUUID()}`;
    await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE id = $1`, [eva.id, hash]);
    const conv = envioNormal.conversacion_externa!;

    for (const [motivo, lectura] of [
      ['escrito a mano, sin responder a nada', respuesta(hash, conv, 'Sí, acepto')],
      ['responde a la campaña normal, no a la de autorización', respuesta(hash, conv, 'Sí, acepto', { a: envioNormal.id_externo })],
      ['un texto que no es el botón', respuesta(hash, conv, 'Sí, claro', { a: envioNormal.id_externo })],
      ['Instagram (no es un teléfono)', respuesta(hash, conv, 'Sí, acepto', { a: envioNormal.id_externo }, { porTelefono: false })],
    ] as const) {
      assert.equal(await m.autorizacion.registrar(lectura, e.cuentaId), 0, motivo);
    }
    assert.deepEqual(await filasDe(e.cuentaId, hash), []);
  });

  it('si Chatwoot no encuentra la plantilla en la conversación (otra conversación, solo `context.id`), no cuenta: el CRM no puede probar que cite su envío (auditoría C-1)', async () => {
    const e = await escenario();
    const m = montar();
    const flor = await cliente(e, 'Flor');
    const gina = await cliente(e, 'Gina');
    const autorizacion = await plantilla(e, AUTORIZACION, CUERPO_AUTORIZACION);
    // A Gina se le «envió» la plantilla desde Chatwoot, no desde el CRM: se le saca de esta campaña.
    await pg.query(`UPDATE citas SET estado = 'cancelada' WHERE cliente_id = $1`, [gina.id]);
    const pedida = await enviarCampana(m.campanas, e, autorizacion);
    const envio = await envioDe(pedida, flor.id);

    // En la misma conversación, con un id que no es el del envío: no cuenta.
    assert.equal(await m.autorizacion.registrar(respuesta(flor.hash, envio.conversacion_externa!, 'Sí, acepto', { a: 123456 }), e.cuentaId), 0);
    // Otra conversación (la anterior se cerró): solo `context.id`, que puede ser cualquier mensaje citado. No cuenta.
    assert.equal(await m.autorizacion.registrar(respuesta(flor.hash, 99_999, 'Sí, acepto', { externo: 'wamid.FLOR' }), e.cuentaId), 0);
    assert.deepEqual(await filasDe(e.cuentaId, flor.hash), []);
    assert.equal(await decisionComercialDe(pg as never, e.cuentaId, flor.hash), null);
    // Gina no tiene envío del CRM de la plantilla de autorización: no se registra.
    assert.equal(await m.autorizacion.registrar(respuesta(gina.hash, 99_998, 'Sí, acepto', { externo: 'wamid.GINA' }), e.cuentaId), 0);

    // El escenario del auditor: pulsó «No, gracias» en la conversación de la plantilla; días después,
    // en otra conversación, escribe «sí acepto» citando un mensaje de una asesora. Sigue rechazada.
    assert.equal(await m.autorizacion.registrar(respuesta(flor.hash, envio.conversacion_externa!, 'No, gracias', { a: envio.id_externo }), e.cuentaId), 1);
    assert.equal(await m.autorizacion.registrar(respuesta(flor.hash, 99_997, 'sí acepto', { externo: 'wamid.MENSAJE-DE-ASESORA' }), e.cuentaId), 0);
    assert.deepEqual((await filasDe(e.cuentaId, flor.hash)).map(f => f.decision), ['rechazada']);
    assert.equal(await decisionComercialDe(pg as never, e.cuentaId, flor.hash), 'rechazada');
  });

  it('«No, gracias» por otra conversación (solo `context.id`) SÍ cuenta: se atribuye al último envío de la plantilla de autorización a ese teléfono anterior a la respuesta (V-7)', async () => {
    const e = await escenario();
    const m = montar();
    const lina = await cliente(e, 'Lina');
    const autorizacion = await plantilla(e, AUTORIZACION, CUERPO_AUTORIZACION);
    const primera = await envioDe(await enviarCampana(m.campanas, e, autorizacion), lina.id);
    const segunda = await envioDe(await enviarCampana(m.campanas, e, autorizacion), lina.id);
    assert.deepEqual([primera.estado, segunda.estado], ['enviado', 'enviado'], 'sin respuesta, se le vuelve a pedir');
    // La primera salió hace dos días; la segunda, «después» de la respuesta (no es la que vio).
    await pg.query(`UPDATE envios_campana SET enviado_en = now() - interval '2 days', contenido_cifrado = $2 WHERE id = $1`, [primera.id, 'Texto de la primera']);
    await pg.query(`UPDATE envios_campana SET enviado_en = now() + interval '1 hour' WHERE id = $1`, [segunda.id]);

    // «Sí, acepto» por ese camino sigue sin contar (C-1).
    assert.equal(await m.autorizacion.registrar(respuesta(lina.hash, 99_996, 'Sí, acepto', { externo: 'wamid.LINA' }), e.cuentaId), 0);
    const no = respuesta(lina.hash, 99_996, 'No, gracias', { externo: 'wamid.LINA' });
    assert.equal(await m.autorizacion.registrar(no, e.cuentaId), 1);
    assert.equal(await m.autorizacion.registrar(no, e.cuentaId), 0, 'releer no duplica');
    assert.deepEqual(await filasDe(e.cuentaId, lina.hash), [
      {
        decision: 'rechazada',
        origen: 'boton_plantilla',
        plantilla_nombre: AUTORIZACION,
        boton_texto: 'No, gracias',
        texto_sha256: createHash('sha256').update('Texto de la primera', 'utf8').digest('hex'),
        envio_id: primera.id,
        baja_id: null,
      },
    ]);
    const auditada = await auditorias(e.cuentaId, 'autorizacion_comercial_rechazada');
    assert.deepEqual(auditada.map(a => [a['envio'], a['atribucion'], a['conversacion']]), [[primera.id, 'ultimo_envio_al_telefono', '99996']]);
    assert.equal(await decisionComercialDe(pg as never, e.cuentaId, lina.hash), 'rechazada');

    // Sin ningún envío del CRM de la plantilla a ese teléfono, no hay prueba de qué rechazó: no cuenta.
    const sinEnvio = await cliente(e, 'Mara');
    assert.equal(await m.autorizacion.registrar(respuesta(sinEnvio.hash, 99_995, 'No, gracias', { externo: 'wamid.MARA' }), e.cuentaId), 0);
    assert.deepEqual(await filasDe(e.cuentaId, sinEnvio.hash), []);
  });

  it('justo antes de cada mensaje se vuelve a mirar: un «No, gracias» que llega mientras sale el lote deja fuera a esa persona', async () => {
    const e = await escenario();
    const m = montar();
    const ines = await cliente(e, 'Inés');
    const juana = await cliente(e, 'Juana');
    await autorizarComercial(pg, e.cuentaId, 'cliente', ines.id);
    await autorizarComercial(pg, e.cuentaId, 'cliente', juana.id);
    let hecho = false;
    m.mensajeria.antesDeAceptar = async mensaje => {
      if (hecho) return;
      hecho = true;
      const otra = mensaje.destinatario === ines.telefono ? juana : ines;
      await autorizarComercial(pg, e.cuentaId, 'cliente', otra.id, { decision: 'rechazada', haceMinutos: 0 });
    };
    const normal = await enviarCampana(m.campanas, e, await plantilla(e, 'reagendar_asesoria', CUERPO_MARKETING));
    assert.equal(m.mensajeria.enviados.length, 1);
    const otra = m.mensajeria.enviados[0]!.destinatario === ines.telefono ? juana : ines;
    const fuera = await envioDe(normal, otra.id);
    assert.deepEqual([fuera.estado, fuera.motivo_exclusion], ['excluido', TEXTO_MOTIVO.sinAutorizacionComercial]);
  });
});

//*************************************************//
//****  El sincronizador pasa a qué responde   ****//
//*************************************************//

describe('autorización comercial · lo que lee el sincronizador de Chatwoot', () => {
  it('cada mensaje de la persona lleva `respondeA` (in_reply_to) y `respondeAExterno` (wamid) si Chatwoot los trae', async () => {
    const conv = {
      id: 41,
      inbox_id: 4,
      status: 'open',
      created_at: 1,
      updated_at: 2,
      last_activity_at: 2,
      labels: [],
      custom_attributes: {},
      meta: { sender: { id: 9, phone_number: '+573008887766' } },
    };
    const mensajes = [
      { id: 1, content: 'Hola', message_type: 0, created_at: 10, content_attributes: {} },
      { id: 2, content: 'Sí, acepto', message_type: 0, created_at: 11, content_attributes: { in_reply_to: 7001, in_reply_to_external_id: 'wamid.ABC' } },
      { id: 3, content: 'No, gracias', message_type: 0, created_at: 12, content_attributes: { in_reply_to: '7002' } },
      { id: 4, content: 'Sí, acepto', message_type: 0, created_at: 13, content_attributes: { in_reply_to_external_id: 'wamid.DEF' } },
      { id: 5, content: 'raro', message_type: 0, created_at: 14, content_attributes: { in_reply_to: 'abc', in_reply_to_external_id: '' } },
      { id: 6, content: 'sin atributos', message_type: 0, created_at: 15 },
    ];
    const lector = {
      configurado: () => true,
      bandejas: async () => [{ id: 4, name: 'WhatsApp' }],
      todasLasConversaciones: async () => [conv],
      conversacionesActualizadas: async () => [],
      mensajesDespuesDe: async (_id: number, desde: number) => ({ mensajes: mensajes.filter(x => x.id > desde), completo: true }),
      idDelToken: async () => null,
      cuenta: () => '1',
    };
    const sinc = new SincronizadorChatwoot(lector as never, { modoProceso: 'api' } as never, { hash: (t: string) => `h-${t}` } as never);
    const recibidas: MensajesEntrantes[] = [];
    sinc.alMensajesEntrantes(l => recibidas.push(l));
    await sinc.sincronizar();
    assert.deepEqual(
      recibidas[0]!.mensajes.map(x => [x.id, x.respondeA, x.respondeAExterno]),
      [
        [1, null, null],
        [2, 7001, 'wamid.ABC'],
        [3, 7002, null],
        [4, null, 'wamid.DEF'],
        [5, null, null],
        [6, null, null],
      ],
    );
  });
});
