import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { MensajeEnviado, MensajeSaliente, ProveedorMensajeria } from '../src/integraciones/puertos';
import { excluidaPorDefecto, MOTIVOS_T19 } from '../src/modulos/supervision/campanas-exclusiones';
import { SIN_ETIQUETAS, type ConversacionLeida, type LecturaConversaciones } from '../src/modulos/supervision/campanas-segmentos';
import { CasosCampanasSegmentos } from '../src/modulos/supervision/casos-campanas-segmentos';
import { CasosCampanas, MOTIVOS_EXCLUSION, type OpcionesEnvioCampanas } from '../src/modulos/supervision/casos-campanas';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe } from './apoyo-casos';
import { aplicar, baseNueva, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';
import { autorizarComercial } from './apoyo-autorizacion';

/**
 * (exclusión por etapa) (segmentos por filtros, pipeline y
 * selección manual) de la-2026, contra
 * PostgreSQL de verdad (PGlite) con el migrador real (033 incluida).
 *
 * Nacen de lo que dijo el negocio: «este ya compró, ya no le voy a hacer
 * remarketing ni nada» [ENT l.333]; «Y no, era asesoría. Un frío que era
 * asesoría» [ENT l.335]; «selecciono tres leads y mando difusión» [ENT l.761].
 */

let pg: PGlite;

class MensajeriaFalsa implements ProveedorMensajeria {
  readonly nombre = 'falsa';
  readonly enviados: MensajeSaliente[] = [];
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    this.enviados.push(mensaje);
    return { idExterno: `wamid.${this.enviados.length}`, estado: 'enviado' };
  }
}

function lecturaFalsa(conversaciones: ConversacionLeida[] = [], disponible = true): LecturaConversaciones {
  return { disponible: () => disponible, conversaciones: () => conversaciones };
}

function casosCampanas(opciones: { envio?: OpcionesEnvioCampanas; mensajeria?: ProveedorMensajeria; lectura?: LecturaConversaciones } = {}) {
  const db = baseConTransaccion(pg);
  return new CasosCampanas(
    db as never,
    new Auditor(db as never),
    cifradorTransparente as never,
    opciones.mensajeria ?? new MensajeriaFalsa(),
    opciones.envio,
    null,
    opciones.lectura ?? lecturaFalsa([], false),
  );
}

function casosSegmentos(lectura: LecturaConversaciones = lecturaFalsa([], false)) {
  const db = baseConTransaccion(pg);
  return new CasosCampanasSegmentos(db as never, new Auditor(db as never), cifradorTransparente as never, null, lectura);
}

interface Escenario {
  cuentaId: string;
  autor: string;
  aprobador: string;
  profesionalId: string;
  /** Etapas del pipeline de leads de contact center, por nombre (las de la 029). */
  etapas: Record<string, string>;
  pipelineLeads: string;
}

const ETAPAS_029 = ['Asesoría', 'Compra efectiva', 'Pendiente de pago', 'Seguimiento (no me contestó)', 'Ya compró'];

async function pipeline(cuentaId: string, nombre: string, tipo: 'lead' | 'cliente', equipo = 'contact_center'): Promise<{ id: string; etapas: Record<string, string> }> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1, $2, $3, $4, $5)`,
    [id, cuentaId, nombre, equipo, tipo],
  );
  const etapas: Record<string, string> = {};
  for (const [orden, etapa] of ETAPAS_029.entries()) {
    const etapaId = randomUUID();
    await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden, provisional) VALUES ($1, $2, $3, $4, true)`, [
      etapaId,
      id,
      etapa,
      orden,
    ]);
    etapas[etapa] = etapaId;
  }
  return { id, etapas };
}

async function escenario(): Promise<Escenario> {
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
  const cc = await pipeline(cuentaId, 'Contact center', 'lead');
  return { cuentaId, autor, aprobador, profesionalId, etapas: cc.etapas, pipelineLeads: cc.id };
}

interface OpcionesLead {
  nombre?: string;
  nivel?: 'frio' | 'tibio' | 'caliente';
  servicioId?: string;
  origen?: string;
  /** Consentimiento en WhatsApp como lead; `null` = ninguno. Por defecto aceptado. */
  consentimiento?: 'aceptado' | 'rechazado' | null;
  /** Escribió hace estas horas y nadie le ha respondido. */
  sinResponderHaceHoras?: number;
  /** Etapa del pipeline de leads. */
  etapa?: string;
  /** Ya se convirtió en cliente. */
  convertido?: boolean;
  esDemo?: boolean;
  creadoHaceDias?: number;
}

async function registrarConsentimiento(e: Escenario, recurso: 'lead' | 'cliente', id: string, estado: 'aceptado' | 'rechazado'): Promise<void> {
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, despues, solicitud_id, ocurrido_en)
     VALUES ($1, $2, NULL, $3, $4, $5, $6::jsonb, $7, now() - interval '1 hour')`,
    [
      randomUUID(),
      e.cuentaId,
      estado === 'aceptado' ? 'consentimiento_datos_aceptado' : 'consentimiento_datos_rechazado',
      recurso,
      id,
      JSON.stringify({ canal: 'whatsapp' }),
      randomUUID(),
    ],
  );
}

let telefonos = 0;
async function lead(e: Escenario, opciones: OpcionesLead = {}): Promise<{ id: string; telefono: string; telefonoHash: string; clienteId: string | null }> {
  const id = randomUUID();
  telefonos += 1;
  const telefono = `+57301${String(telefonos).padStart(7, '0')}`;
  const telefonoHash = randomUUID().replace(/-/g, '');
  let clienteId: string | null = null;
  if (opciones.convertido) {
    clienteId = randomUUID();
    await pg.query(
      `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash)
       VALUES ($1, $2, 'Cliente', 'Prueba', $3, $4)`,
      [clienteId, e.cuentaId, telefono, randomUUID().replace(/-/g, '')],
    );
  }
  const horas = opciones.sinResponderHaceHoras;
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, cliente_id,
                        utm_origen, servicio_interes_id, es_demo, creado_en, primera_respuesta_en)
     VALUES ($1, $2, $3, $4, $5, 'whatsapp', $6, $7, $8, $9, $10,
             CASE WHEN $11::int IS NULL THEN now() - make_interval(days => $12::int) ELSE now() - make_interval(hours => $11::int) END,
             CASE WHEN $11::int IS NULL THEN now() - interval '10 minutes' ELSE NULL END)`,
    [
      id,
      e.cuentaId,
      opciones.nombre ?? 'Laura Gómez',
      telefono,
      telefonoHash,
      clienteId ? 'convertido' : 'nuevo',
      clienteId,
      opciones.origen ?? 'meta_ads',
      opciones.servicioId ?? null,
      opciones.esDemo ?? false,
      horas ?? null,
      opciones.creadoHaceDias ?? 1,
    ],
  );
  // toda campaña exige la autorización comercial por plantilla; esta persona la tiene (apoyo-autorizacion.ts).
  await autorizarComercial(pg, e.cuentaId, 'lead', id);
  if (clienteId) await autorizarComercial(pg, e.cuentaId, 'cliente', clienteId);
  if (opciones.nivel) {
    await pg.query(`INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel) VALUES ($1, $2, 50, $3)`, [id, e.cuentaId, opciones.nivel]);
  }
  const consentimiento = opciones.consentimiento === undefined ? 'aceptado' : opciones.consentimiento;
  if (consentimiento) await registrarConsentimiento(e, 'lead', id, consentimiento);
  if (opciones.etapa) await ponerEnEtapa(e, e.pipelineLeads, { tipo: 'lead', id }, opciones.etapa);
  return { id, telefono, telefonoHash, clienteId };
}

async function ponerEnEtapa(e: Escenario, pipelineId: string, persona: { tipo: 'lead' | 'cliente'; id: string }, etapaId: string): Promise<void> {
  await pg.query(
    `INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, lead_id, cliente_id, etapa_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (pipeline_id, lead_id) DO UPDATE SET etapa_id = EXCLUDED.etapa_id`,
    [randomUUID(), pipelineId, e.cuentaId, persona.tipo, persona.tipo === 'lead' ? persona.id : null, persona.tipo === 'cliente' ? persona.id : null, etapaId],
  );
}

async function servicio(e: Escenario, categoria: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica) VALUES ($1, $2, $3, $4, $5, 'Prueba')`,
    [id, e.cuentaId, `P-${id.slice(0, 8)}`, `Servicio ${categoria}`, categoria],
  );
  return id;
}

async function guardarManual(e: Escenario, leadIds: string[], nombre = `Manual ${randomUUID().slice(0, 6)}`): Promise<string> {
  const segmento = await casosSegmentos().guardarSegmento(contextoDe(e.cuentaId, e.autor), { nombre, definicion: { modo: 'manual', leadIds } });
  return segmento.id;
}

async function campanaDeSegmento(c: CasosCampanas, e: Escenario, segmentoGuardadoId: string, extra: Record<string, unknown> = {}) {
  return c.crear(contextoDe(e.cuentaId, e.autor), {
    nombre: 'Remarketing de leads',
    segmentoGuardadoId,
    mensaje: 'Hola, ¿quieres agendar tu asesoría esta semana?',
    ...extra,
  });
}

async function envios(campanaId: string): Promise<Map<string, { estado: string; claves: string[] | null; motivo: string | null }>> {
  const r = await pg.query<{ lead_id: string | null; cliente_id: string | null; estado: string; motivos_codigos: string[] | null; motivo_exclusion: string | null }>(
    `SELECT lead_id, cliente_id, estado, motivos_codigos, motivo_exclusion FROM envios_campana WHERE campana_id = $1`,
    [campanaId],
  );
  return new Map(r.rows.map(f => [(f.lead_id ?? f.cliente_id)!, { estado: f.estado, claves: f.motivos_codigos, motivo: f.motivo_exclusion }]));
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

//**** ****//

describe('exclusión por etapa del pipeline de las asesoras', () => {
  it('la regla por defecto excluye compra y asesoría y deja «Pendiente de pago» y «Seguimiento»', () => {
    assert.deepEqual(ETAPAS_029.filter(excluidaPorDefecto), ['Asesoría', 'Compra efectiva', 'Ya compró']);
  });

  it(' (PIPELINE-AUTO): con las 12 etapas reales del «Contact center» excluye Asesoría, PROMO, més, pago sin confirmar y Logrado; NO «enviar a Asesoría perdida» (reactivación)', () => {
    const reales = [
      'General', 'Pendiente seguimiento diario', 'potencial', 'pendiente datos', 'Seguimiento llamada', 'pago sin confirmar',
      'Asesoría', 'ASesoría PROMO', 'asesorías més', 'enviar a Asesoría perdida', 'Logrado con éxito', 'Ventas Perdidos',
    ];
    assert.deepEqual(reales.filter(excluidaPorDefecto), ['pago sin confirmar', 'Asesoría', 'ASesoría PROMO', 'asesorías més', 'Logrado con éxito']);
    assert.equal(excluidaPorDefecto('enviar a Asesoría perdida'), false);
    // También en minúscula, como las guarda el negocio a veces.
    assert.deepEqual(reales.map(n => n.toLowerCase()).filter(excluidaPorDefecto).length, 5);
  });

  it('por defecto: quien está en compra o asesoría, o ya es cliente, no entra; en otra etapa, sí', async () => {
    const e = await escenario();
    const compra = await lead(e, { etapa: e.etapas['Compra efectiva'] });
    const asesoria = await lead(e, { etapa: e.etapas['Asesoría'] });
    const yaCompro = await lead(e, { etapa: e.etapas['Ya compró'] });
    const pendientePago = await lead(e, { etapa: e.etapas['Pendiente de pago'] });
    const sinEtapa = await lead(e);
    const convertido = await lead(e, { convertido: true });
    const c = casosCampanas();
    const segmento = await guardarManual(e, [compra, asesoria, yaCompro, pendientePago, sinEtapa, convertido].map(l => l.id));
    const campana = await campanaDeSegmento(c, e, segmento);

    const preparada = await c.preparar(contextoDe(e.cuentaId, e.autor), campana.id);

    const filas = await envios(campana.id);
    for (const fuera of [compra, asesoria, yaCompro]) {
      assert.equal(filas.get(fuera.id)?.estado, 'excluido');
      assert.deepEqual(filas.get(fuera.id)?.claves, ['etapa']);
      assert.equal(filas.get(fuera.id)?.motivo, MOTIVOS_T19.etapa);
    }
    assert.equal(filas.get(convertido.id)?.estado, 'excluido');
    assert.deepEqual(filas.get(convertido.id)?.claves, ['cliente']);
    assert.equal(filas.get(pendientePago.id)?.estado, 'pendiente');
    assert.equal(filas.get(sinEtapa.id)?.estado, 'pendiente');
    assert.deepEqual(preparada, { destinatarios: 2, excluidosPorControl: 0, excluidos: 4, estado: 'en_revision' });
  });

  it('quitar una etapa de la exclusión deja entrar a quien está en ella (y la campaña vuelve a borrador)', async () => {
    const e = await escenario();
    const compra = await lead(e, { etapa: e.etapas['Compra efectiva'] });
    const asesoria = await lead(e, { etapa: e.etapas['Asesoría'] });
    const c = casosCampanas();
    const s = casosSegmentos();
    const ctx = contextoDe(e.cuentaId, e.autor);
    const campana = await campanaDeSegmento(c, e, await guardarManual(e, [compra.id, asesoria.id]));
    await c.preparar(ctx, campana.id);
    assert.equal((await envios(campana.id)).get(compra.id)?.estado, 'excluido');

    const vista = await s.cambiarEtapasExcluidas(ctx, campana.id, { etapaIds: [e.etapas['Asesoría'], e.etapas['Ya compró']] });
    assert.equal(vista.propia, true);
    assert.equal(vista.etapas.find(x => x.id === e.etapas['Compra efectiva'])?.excluida, false);
    assert.equal(vista.etapas.find(x => x.id === e.etapas['Compra efectiva'])?.porDefecto, true);
    const tras = (await c.listar(ctx)).items.find(x => x.id === campana.id)!;
    assert.equal(tras.estado, 'borrador');
    assert.equal((await envios(campana.id)).size, 0, 'el alcance anterior se descarta');

    await c.preparar(ctx, campana.id);
    const filas = await envios(campana.id);
    assert.equal(filas.get(compra.id)?.estado, 'pendiente');
    assert.equal(filas.get(asesoria.id)?.estado, 'excluido');

    // Y vuelve a las de por defecto.
    await s.cambiarEtapasExcluidas(ctx, campana.id, { porDefecto: true });
    await c.preparar(ctx, campana.id);
    assert.equal((await envios(campana.id)).get(compra.id)?.estado, 'excluido');
  });

  it('una campaña creada con sus etapas excluye exactamente esas (también ninguna)', async () => {
    const e = await escenario();
    const compra = await lead(e, { etapa: e.etapas['Compra efectiva'] });
    const c = casosCampanas();
    const campana = await campanaDeSegmento(c, e, await guardarManual(e, [compra.id]), { etapasExcluidas: [] });
    await c.preparar(contextoDe(e.cuentaId, e.autor), campana.id);
    assert.equal((await envios(campana.id)).get(compra.id)?.estado, 'pendiente');

    await assert.rejects(
      campanaDeSegmento(c, e, await guardarManual(e, [compra.id]), { etapasExcluidas: [randomUUID()] }),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'etapasExcluidas'),
    );
  });

  it('también en una campaña del ciclo del cliente: el cliente en una etapa de compra de su pipeline no entra', async () => {
    const e = await escenario();
    const clientes = await pipeline(e.cuentaId, 'Recepción', 'cliente', 'recepcion');
    const ids: string[] = [];
    for (const etapa of ['Ya compró', 'Pendiente de pago']) {
      const id = randomUUID();
      await pg.query(
        `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash)
         VALUES ($1, $2, 'Ana', 'Prueba', '+573005550000', $3)`,
        [id, e.cuentaId, randomUUID().replace(/-/g, '')],
      );
      await autorizarComercial(pg, e.cuentaId, 'cliente', id);
      await pg.query(
        `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
         VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'no_asistio')`,
        [randomUUID(), e.cuentaId, id, e.profesionalId],
      );
      await registrarConsentimiento(e, 'cliente', id, 'aceptado');
      await ponerEnEtapa(e, clientes.id, { tipo: 'cliente', id }, clientes.etapas[etapa]!);
      ids.push(id);
    }
    const c = casosCampanas();
    const ctx = contextoDe(e.cuentaId, e.autor);
    const campana = await c.crear(ctx, { nombre: 'Reagendar', segmento: 'no_asistio', mensaje: 'Hola, ¿te ayudamos a reagendar tu asesoría?' });
    await c.preparar(ctx, campana.id);
    const filas = await envios(campana.id);
    assert.deepEqual(filas.get(ids[0]!)?.claves, ['etapa']);
    assert.equal(filas.get(ids[1]!)?.estado, 'pendiente');
  });

  it('en cada lote se vuelve a mirar: quien pasa a «Ya compró» después de aprobar no recibe nada; a un lead se le escribe a su teléfono', async () => {
    const e = await escenario();
    const ana = await lead(e, { etapa: e.etapas['Pendiente de pago'] });
    const bea = await lead(e, { etapa: e.etapas['Seguimiento (no me contestó)'] });
    const mensajeria = new MensajeriaFalsa();
    const c = casosCampanas({ mensajeria, envio: { plantilla: 'p', tamanoLote: 1 } });
    const campana = await campanaDeSegmento(c, e, await guardarManual(e, [ana.id, bea.id]));
    await c.preparar(contextoDe(e.cuentaId, e.autor), campana.id);
    await c.aprobar(contextoDe(e.cuentaId, e.aprobador), campana.id, { aprobar: true });

    await ponerEnEtapa(e, e.pipelineLeads, { tipo: 'lead', id: bea.id }, e.etapas['Ya compró']!);
    const resultado = await c.enviar(contextoDe(e.cuentaId, e.aprobador), campana.id);

    assert.deepEqual(resultado, { enviados: 1, excluidos: 1, fallidos: 0, pendientes: 0, detenidaPor: [] });
    assert.deepEqual(mensajeria.enviados.map(m => m.destinatario), [ana.telefono]);
    assert.equal(mensajeria.enviados[0]?.plantilla, 'p');
    assert.deepEqual((await envios(campana.id)).get(bea.id)?.claves, ['etapa']);
  });

  it('la lista dice cuántos quedan fuera y por qué motivo', async () => {
    const e = await escenario();
    const compra = await lead(e, { etapa: e.etapas['Compra efectiva'] });
    const convertido = await lead(e, { convertido: true, etapa: e.etapas['Asesoría'] });
    const sinConsentimiento = await lead(e, { consentimiento: null });
    const bien = await lead(e);
    const c = casosCampanas();
    const ctx = contextoDe(e.cuentaId, e.autor);
    const campana = await campanaDeSegmento(c, e, await guardarManual(e, [compra.id, convertido.id, sinConsentimiento.id, bien.id]));
    await c.preparar(ctx, campana.id);

    const vista = (await c.listar(ctx)).items.find(x => x.id === campana.id)!;
    assert.equal(vista.destinatarios, 1);
    assert.equal(vista.excluidos, 3);
    assert.deepEqual(
      vista.excluidosPorMotivo.map(m => [m.clave, m.total]),
      [['sinConsentimiento', 1], ['etapa', 2], ['cliente', 1]],
    );
    assert.equal(vista.segmentoGuardado?.id, campana.segmentoGuardado?.id);
    assert.equal(vista.segmento, 'guardado');
  });

  it('las etapas no se cambian después de aprobar, ni las de otra cuenta', async () => {
    const e = await escenario();
    const otra = await escenario();
    const ana = await lead(e);
    const c = casosCampanas();
    const s = casosSegmentos();
    const campana = await campanaDeSegmento(c, e, await guardarManual(e, [ana.id]));
    await assert.rejects(
      s.cambiarEtapasExcluidas(contextoDe(e.cuentaId, e.autor), campana.id, { etapaIds: [otra.etapas['Asesoría']] }),
      (error: unknown) => error instanceof ErrorValidacion,
    );
    await assert.rejects(s.etapasExcluidas(contextoDe(otra.cuentaId, otra.autor), campana.id), (error: unknown) => error instanceof ErrorNoEncontrado);
    await c.preparar(contextoDe(e.cuentaId, e.autor), campana.id);
    await c.aprobar(contextoDe(e.cuentaId, e.aprobador), campana.id, { aprobar: true });
    await assert.rejects(
      s.cambiarEtapasExcluidas(contextoDe(e.cuentaId, e.autor), campana.id, { porDefecto: true }),
      (error: unknown) => error instanceof ErrorReglaNegocio,
    );
  });
});

//**** ****//

describe('segmentos por filtros, por pipeline y etapa, y a mano', () => {
  it('por filtros (temperatura y categoría de interés): la muestra cuenta lo mismo que la campaña y no trae teléfonos', async () => {
    const e = await escenario();
    const facial = await servicio(e, 'general');
    const corporal = await servicio(e, 'corporal');
    const dentro = await lead(e, { nivel: 'tibio', servicioId: facial, nombre: 'Marta Lucía Ríos' });
    const sinConsentimiento = await lead(e, { nivel: 'tibio', servicioId: facial, consentimiento: null });
    await lead(e, { nivel: 'caliente', servicioId: facial });
    await lead(e, { nivel: 'tibio', servicioId: corporal });
    await lead(e, { nivel: 'tibio', servicioId: facial, esDemo: true });
    await lead(e, { servicioId: facial });
    const definicion = { modo: 'filtros', filtros: { temperaturas: ['tibio'], categoriasInteres: ['General'] } };
    const s = casosSegmentos();
    const ctx = contextoDe(e.cuentaId, e.autor);

    const vista = await s.vistaPrevia(ctx, { definicion });

    assert.equal(vista.total, 2);
    assert.equal(vista.destinatarios, 1);
    assert.equal(vista.excluidos, 1);
    assert.deepEqual(vista.porMotivo.map(m => [m.clave, m.total]), [['sinConsentimiento', 1]]);
    assert.deepEqual(new Set(vista.muestra.map(m => m.id)), new Set([dentro.id, sinConsentimiento.id]));
    const marta = vista.muestra.find(m => m.id === dentro.id)!;
    assert.equal(marta.nombre, 'Marta', 'solo el primer nombre');
    assert.equal(marta.temperatura, 'tibio');
    assert.doesNotMatch(JSON.stringify(vista), /\+57/, 'ningún teléfono en la muestra');

    const segmento = await s.guardarSegmento(ctx, { nombre: 'Tibios con interés en facial', definicion });
    const c = casosCampanas();
    const campana = await campanaDeSegmento(c, e, segmento.id);
    const preparada = await c.preparar(ctx, campana.id);
    assert.equal(preparada.destinatarios, vista.destinatarios);
    assert.equal(preparada.excluidos, vista.excluidos);
    const filas = await envios(campana.id);
    assert.equal(filas.get(dentro.id)?.estado, 'pendiente');
    assert.equal(filas.size, vista.total);
  });

  it('por pipeline y etapa: solo las etapas elegidas, con las exclusiones encima', async () => {
    const e = await escenario();
    const seguimiento = await lead(e, { etapa: e.etapas['Seguimiento (no me contestó)'] });
    const asesoria = await lead(e, { etapa: e.etapas['Asesoría'] });
    await lead(e, { etapa: e.etapas['Pendiente de pago'] });
    const definicion = {
      modo: 'pipeline',
      pipeline: { pipelineId: e.pipelineLeads, etapaIds: [e.etapas['Seguimiento (no me contestó)'], e.etapas['Asesoría']] },
    };
    const s = casosSegmentos();
    const ctx = contextoDe(e.cuentaId, e.autor);

    const vista = await s.vistaPrevia(ctx, { definicion });
    assert.equal(vista.total, 2);
    assert.equal(vista.destinatarios, 1);
    assert.deepEqual(vista.porMotivo.map(m => m.clave), ['etapa']);
    assert.equal(vista.muestra.find(m => m.id === asesoria.id)?.etapa, 'Contact center · Asesoría');

    const segmento = await s.guardarSegmento(ctx, { nombre: 'Seguimiento y asesoría', definicion });
    const c = casosCampanas();
    const campana = await campanaDeSegmento(c, e, segmento.id);
    const preparada = await c.preparar(ctx, campana.id);
    assert.deepEqual([preparada.destinatarios, preparada.excluidos], [1, 1]);
    assert.equal((await envios(campana.id)).get(seguimiento.id)?.estado, 'pendiente');

    // Todo el pipeline, sin elegir etapas.
    const todo = await s.vistaPrevia(ctx, { definicion: { modo: 'pipeline', pipeline: { pipelineId: e.pipelineLeads } } });
    assert.equal(todo.total, 3);
  });

  it('a mano: las exclusiones de siempre se aplican igual encima de la selección', async () => {
    const e = await escenario();
    const bien = await lead(e);
    const sinConsentimiento = await lead(e, { consentimiento: null });
    const rechazo = await lead(e, { consentimiento: 'rechazado' });
    const esperando = await lead(e, { sinResponderHaceHoras: 1 });
    const convertido = await lead(e, { convertido: true });
    // El cliente en que se convirtió pidió no recibir mensajes y tiene una cita próxima.
    await pg.query(`UPDATE clientes SET modo_comunicacion = 'no_escribir' WHERE id = $1`, [convertido.clienteId]);
    await pg.query(
      `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
       VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() + interval '2 days', now() + interval '2 days 30 minutes', 'propuesta')`,
      [randomUUID(), e.cuentaId, convertido.clienteId, e.profesionalId],
    );
    const ids = [bien, sinConsentimiento, rechazo, esperando, convertido].map(l => l.id);
    const s = casosSegmentos();
    const ctx = contextoDe(e.cuentaId, e.autor);

    const vista = await s.vistaPrevia(ctx, { definicion: { modo: 'manual', leadIds: ids } });
    assert.equal(vista.total, 5);
    assert.equal(vista.destinatarios, 1);
    assert.deepEqual(
      vista.porMotivo.map(m => [m.clave, m.total]),
      [['noContactar', 1], ['sinConsentimiento', 2], ['citaProxima', 1], ['sinResponder', 1], ['cliente', 1]],
    );

    const c = casosCampanas();
    const campana = await campanaDeSegmento(c, e, await guardarManual(e, ids));
    const preparada = await c.preparar(ctx, campana.id);
    assert.deepEqual([preparada.destinatarios, preparada.excluidos], [1, 4]);
    const filas = await envios(campana.id);
    assert.equal(filas.get(bien.id)?.estado, 'pendiente');
    assert.equal(filas.get(rechazo.id)?.motivo, MOTIVOS_EXCLUSION.sinConsentimiento);
    assert.deepEqual(filas.get(convertido.id)?.claves, ['noContactar', 'citaProxima', 'cliente']);
  });

  it('por etiquetas: con la lectura de Chatwoot filtra por la etiqueta de su conversación; sin ella, lo dice y no adivina', async () => {
    const e = await escenario();
    const porFicha = await lead(e);
    const porTelefono = await lead(e);
    await lead(e);
    const lectura = lecturaFalsa([
      { etiquetas: ['tibio', 'Oferta'], ultimaActividad: Date.now(), leadId: porFicha.id, identidadHash: null },
      { etiquetas: ['oferta'], ultimaActividad: Date.now(), leadId: null, identidadHash: porTelefono.telefonoHash },
      { etiquetas: ['otra'], ultimaActividad: Date.now(), leadId: null, identidadHash: randomUUID() },
    ]);
    const ctx = contextoDe(e.cuentaId, e.autor);
    const definicion = { modo: 'filtros', filtros: { etiquetas: ['oferta'] } };

    const vista = await casosSegmentos(lectura).vistaPrevia(ctx, { definicion });
    assert.deepEqual(new Set(vista.muestra.map(m => m.id)), new Set([porFicha.id, porTelefono.id]));
    assert.ok((await casosSegmentos(lectura).opciones(ctx)).etiquetas.includes('Oferta'));

    await assert.rejects(
      casosSegmentos(lecturaFalsa([], false)).vistaPrevia(ctx, { definicion }),
      (error: unknown) => error instanceof ErrorReglaNegocio && error.message === SIN_ETIQUETAS,
    );
  });

  it('por fecha de creación y de último contacto (la gestión registrada en el CRM cuenta)', async () => {
    const e = await escenario();
    const viejo = await lead(e, { creadoHaceDias: 40 });
    const viejoConLlamada = await lead(e, { creadoHaceDias: 40 });
    const reciente = await lead(e, { creadoHaceDias: 2 });
    await pg.query(
      `INSERT INTO interacciones (id, cuenta_id, lead_id, tipo, resultado, creado_en)
       VALUES ($1, $2, $3, 'llamada_saliente', 'contesto', now() - interval '1 day')`,
      [randomUUID(), e.cuentaId, viejoConLlamada.id],
    );
    const dia = (dias: number) => new Date(Date.now() - dias * 86_400_000 - 5 * 3_600_000).toISOString().slice(0, 10);
    const s = casosSegmentos();
    const ctx = contextoDe(e.cuentaId, e.autor);

    const creados = await s.vistaPrevia(ctx, { definicion: { modo: 'filtros', filtros: { creadoHasta: dia(30) } } });
    assert.deepEqual(new Set(creados.muestra.map(m => m.id)), new Set([viejo.id, viejoConLlamada.id]));

    const sinContacto = await s.vistaPrevia(ctx, { definicion: { modo: 'filtros', filtros: { ultimoContactoHasta: dia(30) } } });
    assert.deepEqual(sinContacto.muestra.map(m => m.id), [viejo.id]);
    assert.ok(sinContacto.avisos.some(a => /gestiones registradas en el CRM/.test(a)));

    const contactados = await s.vistaPrevia(ctx, { definicion: { modo: 'filtros', filtros: { ultimoContactoDesde: dia(7) } } });
    assert.deepEqual(new Set(contactados.muestra.map(m => m.id)), new Set([viejoConLlamada.id, reciente.id]));
  });

  it('sin ningún filtro no se guarda (serían todos los leads); una selección manual con un lead de otra cuenta, tampoco', async () => {
    const e = await escenario();
    const otra = await escenario();
    const ajeno = await lead(otra);
    const s = casosSegmentos();
    const ctx = contextoDe(e.cuentaId, e.autor);
    await assert.rejects(
      s.guardarSegmento(ctx, { nombre: 'Todos', definicion: { modo: 'filtros', filtros: {} } }),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'filtros'),
    );
    await assert.rejects(
      s.guardarSegmento(ctx, { nombre: 'Ajeno', definicion: { modo: 'manual', leadIds: [ajeno.id] } }),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'leadIds'),
    );
    await assert.rejects(
      s.guardarSegmento(ctx, { nombre: 'Pipeline ajeno', definicion: { modo: 'pipeline', pipeline: { pipelineId: otra.pipelineLeads } } }),
      (error: unknown) => error instanceof ErrorNoEncontrado,
    );
    await assert.rejects(
      s.guardarSegmento(ctx, { nombre: '[EJEMPLO] Mío', definicion: { modo: 'manual', leadIds: [(await lead(e)).id] } }),
      (error: unknown) => error instanceof ErrorValidacion,
    );
    const total = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM segmentos_campana WHERE cuenta_id = $1`, [e.cuentaId]);
    assert.equal(total.rows[0]?.n, 0);
  });

  it('una campaña lleva un segmento del ciclo o uno guardado: ni los dos ni ninguno, y el guardado es de la cuenta', async () => {
    const e = await escenario();
    const otra = await escenario();
    const segmento = await guardarManual(e, [(await lead(e)).id]);
    const ajeno = await guardarManual(otra, [(await lead(otra)).id]);
    const c = casosCampanas();
    const ctx = contextoDe(e.cuentaId, e.autor);
    const mensaje = 'Hola, ¿quieres agendar tu asesoría esta semana?';
    for (const cuerpo of [
      { nombre: 'Los dos', segmento: 'no_asistio', segmentoGuardadoId: segmento, mensaje },
      { nombre: 'Ninguno', mensaje },
      { nombre: 'Ajeno', segmentoGuardadoId: ajeno, mensaje },
    ]) {
      await assert.rejects(c.crear(ctx, cuerpo), (error: unknown) => error instanceof ErrorValidacion, cuerpo.nombre);
    }
    // Y la base lo exige aunque el código fallara: con segmento guardado, el
    // segmento del ciclo es siempre el relleno, y el guardado es de la cuenta.
    await assert.rejects(
      pg.query(
        `INSERT INTO campanas (id, cuenta_id, nombre, segmento, segmento_guardado_id, mensaje, creada_por) VALUES ($1, $2, 'x', 'control_vencido', $3, 'mensaje de prueba', $4)`,
        [randomUUID(), e.cuentaId, segmento, e.autor],
      ),
      /campana_publico_guardado/,
    );
    await assert.rejects(
      pg.query(
        `INSERT INTO campanas (id, cuenta_id, nombre, segmento, segmento_guardado_id, mensaje, creada_por) VALUES ($1, $2, 'x', 'no_asistio', $3, 'mensaje de prueba', $4)`,
        [randomUUID(), e.cuentaId, ajeno, e.autor],
      ),
      /campana_segmento_guardado/,
    );
  });

  it('vuelta atrás: el código anterior no puede preparar una campaña de segmento guardado (queda quieta en borrador)', async () => {
    const e = await escenario();
    const c = casosCampanas();
    const campana = await campanaDeSegmento(c, e, await guardarManual(e, [(await lead(e)).id]));
    const fila = await pg.query<{ segmento: string }>(`SELECT segmento FROM campanas WHERE id = $1`, [campana.id]);
    assert.equal(fila.rows[0]?.segmento, 'no_asistio', 'el relleno de la 033');
    assert.equal(campana.segmento, 'guardado', 'la vista no enseña el relleno');
    // El UPDATE con el que `preparar` pasaba la campaña a revisión.
    await assert.rejects(
      pg.query(`UPDATE campanas SET destinatarios = 1, excluidos_por_control = 0, estado = 'en_revision' WHERE id = $1`, [campana.id]),
      /campana_guardada_inerte/,
    );
    // Esta versión sí la prepara.
    await c.preparar(contextoDe(e.cuentaId, e.autor), campana.id);
    assert.equal((await c.obtener(contextoDe(e.cuentaId, e.autor), campana.id)).estado, 'en_revision');
    // Ya en revisión, el `preparar` tampoco la vuelve a preparar con el relleno (A-CAM).
    await assert.rejects(
      pg.query(`UPDATE campanas SET destinatarios = 1, excluidos_por_control = 0, estado = 'en_revision' WHERE id = $1`, [campana.id]),
      /campana_guardada_inerte/,
    );
  });

  it('la vista previa no lee el segmento de otra cuenta', async () => {
    const e = await escenario();
    const otra = await escenario();
    const ajeno = await casosSegmentos().guardarSegmento(contextoDe(otra.cuentaId, otra.autor), {
      nombre: 'De otra cuenta',
      definicion: { modo: 'filtros', filtros: { temperaturas: ['tibio'] } },
    });
    await assert.rejects(
      casosSegmentos().vistaPrevia(contextoDe(e.cuentaId, e.autor), { segmentoId: ajeno.id }),
      (error: unknown) => error instanceof ErrorNoEncontrado,
    );
  });

  it('un lead suprimido sale solo de la selección manual', async () => {
    const e = await escenario();
    const ana = await lead(e);
    const bea = await lead(e);
    const segmento = await guardarManual(e, [ana.id, bea.id]);
    await pg.query(`DELETE FROM lead_scores WHERE lead_id = $1`, [bea.id]);
    await pg.query(`DELETE FROM leads WHERE id = $1`, [bea.id]);
    const lista = await casosSegmentos().listarSegmentos(contextoDe(e.cuentaId, e.autor));
    const guardado = lista.items.find(x => x.id === segmento)!;
    assert.deepEqual(guardado.definicion, { modo: 'manual', leadIds: [ana.id] });
  });
});

//****  La migración 033  ****//

describe('migración 033 · solo añade', () => {
  const ARCHIVO = join(process.cwd(), 'sql', '033_campanas_segmentos_plantillas.sql');






});
