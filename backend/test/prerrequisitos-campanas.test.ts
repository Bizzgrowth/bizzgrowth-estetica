import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import type { MensajeEnviado, MensajeSaliente, ProveedorMensajeria } from '../src/integraciones/puertos';
import type { ClienteMetaPlantillas, PlantillaParaMeta, RespuestaMeta } from '../src/integraciones/meta-plantillas';
import { type MensajesEntrantes, SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { avisosDePlantilla, CasosPlantillasWhatsapp } from '../src/modulos/plantillas-whatsapp/casos-plantillas-whatsapp';
import { esHabil, FESTIVOS_NACIONALES } from '../src/modulos/protocolos/motor-protocolos';
import {
  bajaActiva,
  CasosBajasCampanas,
  detectarBaja,
  LISTA_BAJA_VACIA,
  type ListaBaja,
  listaBajaDesdeEntorno,
  MENSAJES_BAJA_INICIALES,
  proveedoresBajasCampanas,
  REGLAS_BAJA,
  SIN_LECTURA_DE_BAJAS,
} from '../src/modulos/supervision/campanas-baja';
import { avisosDeContenido, contenidoSalud } from '../src/modulos/supervision/campanas-contenido';
import { calcularExclusiones } from '../src/modulos/supervision/campanas-exclusiones';
import {
  aMillonesimas,
  deMillonesimas,
  leerPresupuesto,
  PRESUPUESTO_SIN_TARIFA,
  presupuestoDesdeEntorno,
} from '../src/modulos/supervision/campanas-presupuesto';
import { CasosCampanas, contienePrecio, MOTIVOS_EXCLUSION, PARADAS, problemasDeContenido } from '../src/modulos/supervision/casos-campanas';
import { CasosEnvioCampanas } from '../src/modulos/supervision/casos-envio-campanas';
import {
  ENVIO_SIN_LECTURA_CHATWOOT,
  ESTADO_ENVIO_CAMPANAS,
  type EstadoEnvioCampanas,
  estadoEnvioDesdeEntorno,
  FESTIVOS_CONOCIDOS_HASTA,
  fueraDeVentana,
  OPCIONES_ENVIO_CAMPANAS,
  type OpcionesEnvioCampanas,
  proveedoresEnvioCampanas,
} from '../src/modulos/supervision/envio-campanas';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, cifradorTransparente, contextoDe } from './apoyo-casos';
import { aplicar, baseNueva, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';
import { autorizarComercial } from './apoyo-autorizacion';

/**
 * Prerrequisitos para poder encender el envío de campañas (,
 * P5): la baja por palabra clave (6), el contenido
 * de salud (13), el detector de montos (14), los festivos de una sola fuente
 * (2) y el presupuesto con alerta 80/100 % (4).
 *
 * Contra PostgreSQL de verdad (PGlite, con la 038) y el código real. Ninguna
 * prueba sale a la red: la mensajería y Meta son dobles, y el sincronizador
 * lee un Chatwoot falso.
 */

Logger.overrideLogger(false);

let pg: PGlite;
/** La primera cuenta: la «cuenta de Chatwoot» del CRM (la activa más antigua). */
let cuentaChatwoot: string;

/** Lunes, 10:00 en la zona del negocio: dentro de la ventana de la spec de P5 l.55. */
const LUNES_10 = new Date('2026-10-26T15:00:00Z');
const CONFIGURADO = {
  CRM_ENVIO_CAMPANAS: 'encendido',
  CRM_ENVIO_CAMPANAS_BANDEJA: '4',
  CHATWOOT_URL: 'http://chatwoot.prueba',
  CHATWOOT_TOKEN: 'token-admin',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_TOKEN_ENVIO: 'token-envio',
};
const CUERPO = 'Hola, ¿te ayudamos a reagendar tu asesoría con el profesional?';

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaChatwoot = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Cuenta de Chatwoot')`, [cuentaChatwoot]);
});

after(async () => {
  await pg.close();
});

//*************************************************//
//****  Apoyo                                  ****//
//*************************************************//

/** Mensajería falsa que no es el simulador: lo que «sale», y un gancho antes de aceptar cada mensaje. */
class MensajeriaFalsa implements ProveedorMensajeria {
  readonly nombre = 'chatwoot-prueba';
  readonly enviados: string[] = [];
  antesDeAceptar: ((mensaje: MensajeSaliente) => Promise<void>) | null = null;
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    await this.antesDeAceptar?.(mensaje);
    this.enviados.push(mensaje.destinatario);
    return { idExterno: `m-${this.enviados.length}`, estado: 'enviado', conversacionId: String(this.enviados.length) };
  }
}

/** Un sincronizador de mentira para el servicio de bajas: solo `estado()` y `alMensajesEntrantes`. */
function sincronizadorFalso(disponible = true) {
  const oyentes: ((l: MensajesEntrantes) => void)[] = [];
  return {
    disponible,
    oyentes,
    estado() {
      return { disponible: this.disponible };
    },
    alMensajesEntrantes(oyente: (l: MensajesEntrantes) => void) {
      oyentes.push(oyente);
    },
  };
}

function servicioBajas(sinc: ReturnType<typeof sincronizadorFalso> | null = sincronizadorFalso(), lista: ListaBaja = LISTA_BAJA_VACIA) {
  const db = baseConTransaccion(pg);
  const servicio = new CasosBajasCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, sinc as never, { lista, avisos: [] });
  servicio.onModuleInit();
  return servicio;
}

function valorDe(proveedores: ReturnType<typeof proveedoresEnvioCampanas>, simbolo: symbol): unknown {
  const p = proveedores.find(x => typeof x === 'object' && x !== null && 'provide' in x && x.provide === simbolo) as { useValue?: unknown } | undefined;
  return p?.useValue;
}

/** Los casos de uso con lo que registraría `app.module.ts` para ese entorno. */
function montar(entorno: NodeJS.ProcessEnv, extra: { bajas?: CasosBajasCampanas | null; mensajeria?: MensajeriaFalsa } = {}) {
  const proveedores = proveedoresEnvioCampanas(entorno);
  const estado = valorDe(proveedores, ESTADO_ENVIO_CAMPANAS) as EstadoEnvioCampanas;
  const registradas = valorDe(proveedores, OPCIONES_ENVIO_CAMPANAS) as OpcionesEnvioCampanas | undefined;
  const opciones = registradas ? { ...registradas, reloj: () => LUNES_10, dormir: async () => undefined } : null;
  const db = baseConTransaccion(pg);
  const mensajeria = extra.mensajeria ?? new MensajeriaFalsa();
  const bajas = extra.bajas === undefined ? null : extra.bajas;
  return {
    estado,
    opciones,
    mensajeria,
    campanas: new CasosCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, mensajeria, opciones, null, null, estado, bajas),
    envio: new CasosEnvioCampanas(db as never, new Auditor(db as never), mensajeria, estado, opciones, bajas),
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

let telefonos = 0;
/** Cliente del segmento «no asistió», con consentimiento aceptado. Teléfono fuera del rango de la demo. */
async function cliente(e: Escenario, nombre: string): Promise<{ id: string; telefono: string; hash: string }> {
  const id = randomUUID();
  telefonos += 1;
  const telefono = `+57302${String(telefonos).padStart(7, '0')}`;
  const hash = `h-${telefono}`;
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash)
     VALUES ($1, $2, $3, 'Pérez', $4, $5)`,
    [id, e.cuentaId, nombre, telefono, hash],
  );
  // toda campaña exige la autorización comercial por plantilla; esta persona la tiene (apoyo-autorizacion.ts).
  await autorizarComercial(pg, e.cuentaId, 'cliente', id);
  await pg.query(
    `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
     VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'no_asistio')`,
    [randomUUID(), e.cuentaId, id, e.profesionalId],
  );
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, accion, recurso, recurso_id, despues, ocurrido_en)
     VALUES ($1, $2, 'consentimiento_datos_aceptado', 'cliente', $3, '{"canal":"whatsapp"}'::jsonb, now() - interval '1 hour')`,
    [randomUUID(), e.cuentaId, id],
  );
  return { id, telefono, hash };
}

async function plantilla(e: Escenario, cuerpo = CUERPO): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, estado, meta_id, enviada_en)
     VALUES ($1, $2, $3, 'marketing', 'es', $4, '[]'::jsonb, 'aprobada', '990000000000999', now())`,
    [id, e.cuentaId, `reagendar_${telefonos}_${Math.floor(Math.random() * 1e6)}`, cuerpo],
  );
  return id;
}

async function campanaAprobada(c: CasosCampanas, e: Escenario, plantillaId: string): Promise<string> {
  const creada = await c.crear(contextoDe(e.cuentaId, e.autor), { nombre: 'Reagendar asesorías', segmento: 'no_asistio', mensaje: 'se reemplaza', plantillaId });
  await c.preparar(contextoDe(e.cuentaId, e.autor), creada.id);
  await c.aprobar(contextoDe(e.cuentaId, e.aprobador), creada.id, { aprobar: true });
  return creada.id;
}

async function estadosDe(campanaId: string): Promise<Map<string, { estado: string; motivo: string | null }>> {
  const r = await pg.query<{ cliente_id: string; estado: string; motivo_exclusion: string | null }>(
    `SELECT cliente_id, estado, motivo_exclusion FROM envios_campana WHERE campana_id = $1`,
    [campanaId],
  );
  return new Map(r.rows.map(f => [f.cliente_id, { estado: f.estado, motivo: f.motivo_exclusion }]));
}

async function auditorias(accion: string, recursoId?: string): Promise<{ despues: Record<string, unknown> | null; actor_id: string | null }[]> {
  const r = await pg.query<{ despues: Record<string, unknown> | null; actor_id: string | null }>(
    `SELECT despues, actor_id FROM auditoria WHERE accion = $1 AND ($2::uuid IS NULL OR recurso_id = $2::uuid) ORDER BY ocurrido_en`,
    [accion, recursoId ?? null],
  );
  return r.rows;
}

/** Una lectura del sincronizador: una conversación de WhatsApp con mensajes de la persona. */
function lectura(hash: string, textos: string[], opciones: { conversacion?: number; porTelefono?: boolean; primerId?: number } = {}): MensajesEntrantes {
  const primerId = opciones.primerId ?? 1000 + Math.floor(Math.random() * 1e6);
  return {
    conversacionId: opciones.conversacion ?? 500 + Math.floor(Math.random() * 1e6),
    bandejaId: 4,
    identidadHash: hash,
    porTelefono: opciones.porTelefono ?? true,
    mensajes: textos.map((texto, i) => ({ id: primerId + i, en: LUNES_10.getTime() - 60_000, texto })),
  };
}

//*************************************************//
//****  6 · Baja por palabra clave: el detector ****//
//*************************************************//

describe('baja por WhatsApp · qué pide la baja (prerrequisito 6)', () => {
  it('los mensajes enteros: BAJA, STOP, SALIR, «no más»… con saludo, cortesía, signos, emojis o letras repetidas', () => {
    for (const texto of [
      'BAJA',
      'baja',
      'Baja.',
      'Baja por favor',
      'Hola, BAJA',
      'bajaaaa',
      'BAJA BAJA',
      'STOP',
      'Stop!!!',
      'stop 🛑',
      'SALIR',
      'Basta ya',
      'No más',
      'ya no más',
      'No más mensajes, gracias',
      'Unsubscribe',
      'Detener promociones',
      'ＢＡＪＡ',
    ]) {
      const baja = detectarBaja(texto);
      assert.ok(baja, `debería pedir la baja: «${texto}»`);
      assert.match(baja.regla, /^mensaje:/, texto);
    }
  });

  it('las frases dentro de un mensaje más largo', () => {
    const casos: [string, string][] = [
      ['Quiero darme de baja', 'darse-de-baja'],
      ['Buenas tardes, denme de baja por favor', 'darse-de-baja'],
      ['¿Cómo me doy de baja?', 'darse-de-baja'],
      ['Solicito la baja de sus mensajes', 'darse-de-baja'],
      ['Quiero desuscribirme de esto', 'desuscribirse'],
      ['Sáquenme de la lista, gracias', 'borrar-de-la-lista'],
      ['por favor bórrenme de su base de datos', 'borrar-de-la-lista'],
      ['Quiero que me saquen de la lista de difusión', 'borrar-de-la-lista'],
      ['No quiero recibir más mensajes', 'no-recibir'],
      ['no quiero recibir mas promociones gracias', 'no-recibir'],
      ['Ya no deseo recibir publicidad de ustedes', 'no-recibir'],
      ['¿Qué hago para no recibir más mensajes?', 'no-recibir'],
      ['No quiero más mensajes', 'no-quiero-mas'],
      ['NO ME ESCRIBAN MÁS', 'no-me-escriban'],
      ['Por favor no me contacten', 'no-me-escriban'],
      ['no me vuelvan a escribir', 'no-me-escriban'],
      ['Les pido que no me escriban', 'no-me-escriban'],
      ['No me manden más mensajes', 'no-me-envien'],
      ['Hola buenas, no me envíen más publicidad', 'no-me-envien'],
      ['Dejen de escribirme', 'dejen-de'],
      ['quiero dejar de recibir mensajes', 'dejen-de'],
      ['Revoco mi autorización', 'revocar'],
      ['retiro mi consentimiento para esto', 'revocar'],
      ['No, gracias. Denme de baja', 'darse-de-baja'],
    ];
    for (const [texto, regla] of casos) {
      assert.equal(detectarBaja(texto)?.regla, regla, `«${texto}»`);
    }
  });

  it('NO se dispara con lo que no es una baja (casos límite)', () => {
    for (const texto of [
      'bájale el precio',
      'Bájale un poquito al precio porfa',
      '¿Me puedes bajar el precio?',
      'Quiero bajar de peso',
      'quiero baja de peso',
      'Quiero la baja de la grasa del abdomen',
      'la baja de peso que quiero',
      '¿Baja la inflamación con el tratamiento?',
      'Ya me bajó la hinchazón',
      'Me dieron de baja en el trabajo',
      'stop, espera',
      'Stop espera un momento',
      'Stop. Espera',
      'STOP no entendí',
      'Alto',
      'Cancelar',
      'Quiero cancelar la cita',
      'No',
      'No gracias',
      'No me interesa',
      '¿Por qué no me escriben?',
      'No me han escrito todavía',
      'No me envió la cotización',
      'No recibí el mensaje',
      'No estoy recibiendo mensajes',
      'No quiero recibir mensajes de voz, mejor texto',
      'No quiero darme de baja',
      'no se si quiero darme de baja',
      'No dejen de escribirme',
      'No, no quiero que me saquen de la lista',
      'Hola',
      'Gracias',
      'Quiero agendar una asesoría',
      '¿Tienen promociones?',
      'Quiero recibir información de la plan',
      '',
    ]) {
      assert.equal(detectarBaja(texto), null, `no es una baja: «${texto}»`);
    }
    assert.equal(detectarBaja(null), null);
  });

  it('la lista se amplía por configuración: mensajes, frases y excepciones (las excepciones no tocan BAJA ni STOP)', () => {
    const { lista, avisos } = listaBajaDesdeEntorno({
      CRM_BAJA_CAMPANAS_MENSAJES: 'Chao | NO MÁS WHATSAPP',
      CRM_BAJA_CAMPANAS_FRASES: 'ya no me interesan sus promos\nno insistan',
      CRM_BAJA_CAMPANAS_EXCEPCIONES: 'por ahora | x',
    });
    assert.deepEqual(lista.mensajes, ['chao', 'no mas whatsapp']);
    assert.deepEqual(lista.frases, ['ya no me interesan sus promos', 'no insistan']);
    assert.deepEqual(lista.excepciones, ['por ahora']);
    assert.match(avisos.join(' '), /«x» no se usa/);
    assert.equal(detectarBaja('Chao', lista)?.regla, 'mensaje:chao');
    assert.equal(detectarBaja('chao', LISTA_BAJA_VACIA), null, 'sin configurar, «chao» no es baja');
    assert.equal(detectarBaja('Hola, ya no me interesan sus promos.', lista)?.regla, 'frase:ya no me interesan sus promos');
    assert.equal(detectarBaja('No quiero recibir más mensajes por ahora', lista), null, 'la excepción gana a las reglas');
    assert.equal(detectarBaja('BAJA', lista)?.regla, 'mensaje:baja', 'la excepción no toca los mensajes enteros');
    assert.ok(MENSAJES_BAJA_INICIALES.includes('baja') && MENSAJES_BAJA_INICIALES.includes('stop'));
    assert.ok(REGLAS_BAJA.length >= 8);
  });
});

//*************************************************//
//****  6 · Baja: registro, auditoría, campañas ****//
//*************************************************//

describe('baja por WhatsApp · el CRM la registra, la audita y la aplica a las campañas', () => {
  it('registra «no contactar» por teléfono, con auditoría y sin el texto ni el teléfono', async () => {
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const servicio = servicioBajas();
    const leadId = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1, $2, 'Ana lead', $3, $4, 'whatsapp', 'nuevo')`,
      [leadId, e.cuentaId, ana.telefono, ana.hash],
    );

    const nuevas = await servicio.registrar(lectura(ana.hash, ['Hola, por favor no me escriban más']), e.cuentaId);
    assert.equal(nuevas, 1);
    assert.equal(await bajaActiva(pg as never, e.cuentaId, ana.hash), true);
    const fila = (await pg.query<{ id: string; regla: string; canal: string }>(`SELECT id, regla, canal FROM bajas_campanas WHERE cuenta_id = $1`, [e.cuentaId])).rows;
    assert.equal(fila.length, 1);
    assert.equal(fila[0]!.regla, 'no-me-escriban');
    assert.equal(fila[0]!.canal, 'whatsapp');

    const registro = await auditorias('campana_baja_por_whatsapp', fila[0]!.id);
    assert.equal(registro.length, 1, 'una baja, una auditoría');
    const despues = JSON.stringify(registro[0]!.despues);
    for (const prohibido of ['por favor', 'me escriban más', ana.telefono, ana.telefono.slice(3), ana.hash]) {
      assert.ok(!despues.includes(prohibido), `ni el texto ni el teléfono en la auditoría: ${prohibido}`);
    }
    assert.deepEqual(registro[0]!.despues?.clientes, [ana.id]);
    assert.deepEqual(registro[0]!.despues?.leads, [leadId]);

    // Cliente y lead quedan fuera de las campañas por «Pidió no recibir mensajes».
    const motivos = await calcularExclusiones(pg as never, e.cuentaId, [{ tipo: 'cliente', id: ana.id }, { tipo: 'lead', id: leadId }], []);
    assert.ok(motivos.get(`cliente:${ana.id}`)?.includes('noContactar'));
    assert.ok(motivos.get(`lead:${leadId}`)?.includes('noContactar'));
  });

  it('idempotente: releer la conversación (al arrancar se relee todo) no duplica ni la baja ni la auditoría', async () => {
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const servicio = servicioBajas();
    const misma = lectura(ana.hash, ['STOP'], { conversacion: 77, primerId: 9001 });
    assert.equal(await servicio.registrar(misma, e.cuentaId), 1);
    assert.equal(await servicio.registrar(misma, e.cuentaId), 0);
    const filas = (await pg.query<{ id: string }>(`SELECT id FROM bajas_campanas WHERE cuenta_id = $1`, [e.cuentaId])).rows;
    assert.equal(filas.length, 1);
    assert.equal((await auditorias('campana_baja_por_whatsapp', filas[0]!.id)).length, 1);
  });

  it('no registra nada si no es una baja, si no es un teléfono (Instagram) o si no hay identidad', async () => {
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const servicio = servicioBajas();
    assert.equal(await servicio.registrar(lectura(ana.hash, ['bájale el precio', 'stop, espera']), e.cuentaId), 0);
    assert.equal(await servicio.registrar(lectura(ana.hash, ['BAJA'], { porTelefono: false }), e.cuentaId), 0);
    assert.equal(await servicio.registrar({ ...lectura(ana.hash, ['BAJA']), identidadHash: null }, e.cuentaId), 0);
    assert.equal((await pg.query(`SELECT 1 FROM bajas_campanas WHERE cuenta_id = $1`, [e.cuentaId])).rows.length, 0);
  });

  it('una persona la levanta con motivo (auditado); releer el mismo mensaje no la reactiva; un mensaje nuevo, sí', async () => {
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const servicio = servicioBajas();
    await servicio.registrar(lectura(ana.hash, ['BAJA'], { conversacion: 88, primerId: 7001 }), e.cuentaId);
    const lista = await servicio.listar(contextoDe(e.cuentaId, e.aprobador));
    assert.equal(lista.activas, 1);
    assert.equal(lista.items[0]!.personas[0]!.nombre, 'Ana', 'solo el primer nombre');
    assert.ok(lista.lista.mensajes.includes('baja'));
    const id = lista.items[0]!.id;

    await assert.rejects(servicio.levantar(contextoDe(e.cuentaId, e.aprobador), id, { motivo: 'no' }), ErrorValidacion);
    const levantada = await servicio.levantar(contextoDe(e.cuentaId, e.aprobador), id, { motivo: 'El cliente pidió por escrito volver a recibir promociones' });
    assert.ok(levantada.levantada);
    assert.equal(levantada.levantada?.por, 'Aprobadora');
    assert.equal(await bajaActiva(pg as never, e.cuentaId, ana.hash), false);
    const registro = await auditorias('campana_baja_levantada', id);
    assert.equal(registro.length, 1);
    assert.equal(registro[0]!.actor_id, e.aprobador);
    await assert.rejects(servicio.levantar(contextoDe(e.cuentaId, e.aprobador), id, { motivo: 'otra vez lo mismo' }), ErrorReglaNegocio);

    await servicio.registrar(lectura(ana.hash, ['BAJA'], { conversacion: 88, primerId: 7001 }), e.cuentaId);
    assert.equal(await bajaActiva(pg as never, e.cuentaId, ana.hash), false, 'el mismo mensaje releído no la reactiva');
    await servicio.registrar(lectura(ana.hash, ['Stop'], { conversacion: 88, primerId: 7002 }), e.cuentaId);
    assert.equal(await bajaActiva(pg as never, e.cuentaId, ana.hash), true, 'un mensaje nuevo, sí');
  });

  it('al preparar una campaña, quien pidió la baja queda fuera por «Pidió no recibir mensajes»', async () => {
    const m = montar(CONFIGURADO, { bajas: servicioBajas() });
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const bea = await cliente(e, 'Bea');
    await servicioBajas().registrar(lectura(bea.hash, ['Quiero darme de baja']), e.cuentaId);
    const id = await campanaAprobada(m.campanas, e, await plantilla(e));
    const estados = await estadosDe(id);
    assert.equal(estados.get(ana.id)?.estado, 'pendiente');
    assert.equal(estados.get(bea.id)?.estado, 'excluido');
    assert.equal(estados.get(bea.id)?.motivo, MOTIVOS_EXCLUSION.noContactar);
  });

  it('una baja que llega mientras sale el lote se mira justo antes de cada mensaje: no le llega', async () => {
    const mensajeria = new MensajeriaFalsa();
    const bajas = servicioBajas();
    const m = montar(CONFIGURADO, { bajas, mensajeria });
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const bea = await cliente(e, 'Bea');
    const id = await campanaAprobada(m.campanas, e, await plantilla(e));
    // Al salir el primer mensaje, la otra escribe «BAJA» (el lote ya calculó sus exclusiones).
    let primero: string | null = null;
    mensajeria.antesDeAceptar = async mensaje => {
      if (primero) return;
      primero = mensaje.destinatario;
      const otra = mensaje.destinatario === ana.telefono ? bea : ana;
      await bajas.registrar(lectura(otra.hash, ['BAJA']), e.cuentaId);
    };
    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.ok(primero);
    assert.deepEqual(mensajeria.enviados, [primero]);
    assert.equal(resultado.enviados, 1);
    assert.equal(resultado.excluidos, 1);
    const otra = primero === ana.telefono ? bea : ana;
    assert.equal((await estadosDe(id)).get(otra.id)?.motivo, MOTIVOS_EXCLUSION.noContactar);
  });

  it('sin leer Chatwoot no se ven las bajas: «Enviar» se niega, lo audita y la pantalla no ofrece enviar', async () => {
    const sinc = sincronizadorFalso(false);
    const m = montar(CONFIGURADO, { bajas: servicioBajas(sinc) });
    const e = await escenario();
    await cliente(e, 'Ana');
    const id = await campanaAprobada(m.campanas, e, await plantilla(e));
    await assert.rejects(
      m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id),
      (error: unknown) => error instanceof ErrorReglaNegocio && error.message === SIN_LECTURA_DE_BAJAS,
    );
    assert.equal(m.mensajeria.enviados.length, 0);
    assert.equal((await auditorias('campana_sin_lectura_de_bajas', id)).length, 1);
    const vista = m.envio.estado();
    assert.equal(vista.configurado, false);
    assert.equal(vista.motivo, SIN_LECTURA_DE_BAJAS);
    // Con la lectura activa, sí.
    sinc.disponible = true;
    assert.equal(m.envio.estado().configurado, true);
  });

  it('encendido sin leer Chatwoot, o con la bandeja de la línea fuera de lo que lee, queda sin configurar', () => {
    const apagadaLectura = estadoEnvioDesdeEntorno({ ...CONFIGURADO, CRM_LEER_CHATWOOT: 'apagado' });
    assert.equal(apagadaLectura.estado, 'sin_configurar');
    assert.match(apagadaLectura.motivo ?? '', new RegExp(ENVIO_SIN_LECTURA_CHATWOOT.slice(0, 40)));
    const otraBandeja = estadoEnvioDesdeEntorno({ ...CONFIGURADO, CHATWOOT_BANDEJAS_CRM: '1,2' });
    assert.equal(otraBandeja.estado, 'sin_configurar');
    assert.match(otraBandeja.motivo ?? '', /no lee la línea de las campañas \(\d+; lee 1,2\)/);
    assert.equal(estadoEnvioDesdeEntorno({ ...CONFIGURADO, CHATWOOT_BANDEJAS_CRM: '1, 4' }).estado, 'encendido');
    assert.equal(estadoEnvioDesdeEntorno({ ...CONFIGURADO, CRM_LEER_CHATWOOT: 'encendido' }).estado, 'encendido');
  });

  it('de punta a punta: el sincronizador lee «BAJA» en Chatwoot y el CRM lo registra; solo lo entrante, público y con texto', async () => {
    const conv = {
      id: 31,
      inbox_id: 4,
      status: 'open',
      created_at: 1,
      updated_at: 2,
      last_activity_at: 2,
      labels: [],
      custom_attributes: {},
      meta: { sender: { id: 9, phone_number: '+573009998877' } },
    };
    const instagram = { ...conv, id: 32, meta: { sender: { id: 10, phone_number: null } } };
    const mensajes = new Map<number, unknown[]>([
      [
        31,
        [
          { id: 1, content: 'Hola', message_type: 0, created_at: 10 },
          { id: 2, content: 'BAJA', message_type: 1, created_at: 11, sender: { type: 'user', id: 3 } },
          { id: 3, content: 'nota: BAJA', message_type: 0, private: true, created_at: 12 },
          { id: 4, content: 'BAJA', message_type: 0, created_at: 13 },
        ],
      ],
      [32, [{ id: 5, content: 'BAJA', message_type: 0, created_at: 14 }]],
    ]);
    const lector = {
      configurado: () => true,
      bandejas: async () => [{ id: 4, name: 'WhatsApp' }],
      todasLasConversaciones: async () => [conv, instagram],
      conversacionesActualizadas: async () => [],
      mensajesDespuesDe: async (id: number, desde: number) => ({
        mensajes: (mensajes.get(id) ?? []).filter(m => (m as { id: number }).id > desde),
        completo: true,
      }),
      idDelToken: async () => null,
      cuenta: () => '1',
    };
    const sinc = new SincronizadorChatwoot(lector as never, { modoProceso: 'api' } as never, { hash: (t: string) => `h-${t}` } as never);
    const recibidas: MensajesEntrantes[] = [];
    sinc.alMensajesEntrantes(l => recibidas.push(l));
    sinc.alMensajesEntrantes(() => {
      throw new Error('oyente roto');
    });
    const db = baseConTransaccion(pg);
    const servicio = new CasosBajasCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, sinc, { lista: LISTA_BAJA_VACIA, avisos: [] });
    servicio.onModuleInit();

    await sinc.sincronizar();
    await servicio.alDia();
    assert.equal(sinc.estado().error, null, 'un oyente roto no tira la pasada');
    assert.equal(servicio.lecturaActiva(), true);
    const deWhatsapp = recibidas.find(l => l.conversacionId === 31)!;
    assert.deepEqual(deWhatsapp.mensajes.map(m => [m.id, m.texto]), [[1, 'Hola'], [4, 'BAJA']], 'ni lo saliente ni las notas privadas');
    assert.equal(deWhatsapp.porTelefono, true);
    assert.equal(deWhatsapp.identidadHash, 'h-+573009998877');
    assert.equal(recibidas.find(l => l.conversacionId === 32)?.porTelefono, false);
    assert.equal(await bajaActiva(pg as never, cuentaChatwoot, 'h-+573009998877'), true);
    assert.equal((await pg.query(`SELECT 1 FROM bajas_campanas WHERE conversacion_externa = '32'`)).rows.length, 0, 'Instagram no es el canal de las campañas');

    // Una pasada nueva no vuelve a avisar lo ya leído.
    recibidas.length = 0;
    await sinc.sincronizar(Date.now() + 11 * 60_000);
    assert.deepEqual(recibidas, []);
  });
});

//*************************************************//
//****  13 y 14 · Montos y contenido sensible   ****//
//*************************************************//

describe('contenido de campañas y plantillas · montos (prerrequisito 14)', () => {
  it('rechaza montos escondidos: ancho completo, espacios duros, invisibles, teclas de emoji, emojis de dinero', () => {
    for (const texto of [
      'Plan a ９００．０００',
      'Plan a 900 000',
      'Plan a 900 000',
      'Plan a 9​00.000',
      'Plan a 9️⃣0️⃣0️⃣.0️⃣0️⃣0️⃣',
      'Plan ＄900',
      '💲 especial para ti',
      'Precio 💰',
      'Hilos por £500',
    ]) {
      assert.equal(contienePrecio(texto), true, texto);
    }
  });

  it('rechaza las formas de decir el precio sin cifra larga', () => {
    for (const texto of [
      'Asesoría gratis este mes',
      'Asesoría gratuita',
      'El tratamiento más barato de la ciudad',
      'Plan económico',
      'Págalo en cómodas cuotas',
      'Financiación disponible',
      'Sin intereses',
      'Paga solo la mitad',
      'Plan desde 90',
      'Hilos solo 900',
      'Plan a 900.',
      'Plan en 900 la sesión',
      'Paquete por 900 cada zona',
      'Plan por 900 lukas',
      'Hilos en 2 barras',
      'Te lo dejamos en 50 dólares',
      'Aceptamos dólares',
      'Precio especial',
      'Preciazo en limpieza',
    ]) {
      assert.equal(contienePrecio(texto), true, texto);
    }
  });

  it('sigue dejando pasar promociones, porcentajes, horas, cupos, plazos, años y fechas', () => {
    for (const texto of [
      'Hola, ¿te gustaría agendar tu asesoría con el profesional?',
      'Este sábado, 50 % en la asesoría. ¿Te reservo un espacio?',
      'Promoción 2x1 en limpieza general',
      'Atendemos desde 8 am',
      'Atendemos desde las 7',
      'Solo 15 cupos esta semana',
      'Te esperamos en 15 minutos',
      'Del 1 al 15, mil gracias por venir',
      'Novedades desde 2027',
      'Llevamos 20 años cuidando tu piel',
      'Más de 500 clientes felices',
      'Contenido según tus intereses',
      '¡Precioso resultado!',
      CUERPO,
      'Hola {{1}}, ¿te ayudamos a reagendar tu asesoría?',
    ]) {
      assert.equal(contienePrecio(texto), false, texto);
    }
  });
});

describe('contenido de campañas y plantillas · lo sensible (prerrequisito 13)', () => {
  it('rechaza promesas de resultado, diagnósticos e indicaciones médicas, cada uno con su regla', () => {
    const casos: [string, string, string][] = [
      ['Garantizamos el resultado', 'promesa_negocio', 'garantia'],
      ['Resultados garantizados', 'promesa_negocio', 'garantia'],
      ['Te garantizamos que vas a lucir más joven', 'promesa_negocio', 'garantia'],
      ['Tratamiento 100% efectivo', 'promesa_negocio', 'efectividad_total'],
      ['Es totalmente seguro', 'promesa_negocio', 'efectividad_total'],
      ['Sin dolor y sin riesgos', 'promesa_negocio', 'sin_riesgo'],
      ['Sin efectos secundarios', 'promesa_negocio', 'sin_riesgo'],
      ['Servicio indoloro', 'promesa_negocio', 'sin_riesgo'],
      ['Resultados permanentes', 'promesa_negocio', 'permanente'],
      ['Adiós a los problemas para siempre', 'promesa_negocio', 'permanente'],
      ['La cura para el acné', 'promesa_negocio', 'cura'],
      ['Un tratamiento milagroso', 'promesa_negocio', 'milagro'],
      ['Eliminamos los problemas', 'promesa_negocio', 'elimina'],
      ['Dile adiós a los problemas', 'promesa_negocio', 'elimina'],
      ['Quita 10 años de encima', 'promesa_negocio', 'anos_menos'],
      ['Luce diez años más joven', 'promesa_negocio', 'anos_menos'],
      ['Pierde 5 kilos en un mes', 'promesa_negocio', 'peso'],
      ['Tu diagnóstico está listo', 'diagnostico', 'diagnostico'],
      ['Si tienes alguna enfermedad de la piel', 'diagnostico', 'enfermedad'],
      ['Revisamos tu ficha del cliente', 'diagnostico', 'historia_negocio'],
      ['Trae tus exámenes de laboratorio', 'diagnostico', 'historia_negocio'],
      ['Aplicamos 50 unidades', 'indicacion_dosis', 'dosis'],
      ['Toma una dosis cada 8 horas', 'indicacion_dosis', 'dosis'],
      ['Suspende el medicamento antes', 'indicacion_dosis', 'medicamento'],
      ['Sin necesidad de fórmula médica', 'indicacion_dosis', 'medicamento'],
    ];
    for (const [texto, tipo, regla] of casos) {
      const problemas = contenidoSalud(texto);
      assert.ok(
        problemas.some(p => p.tipo === tipo && p.regla === regla),
        `«${texto}» debería dar ${tipo}/${regla}; dio ${JSON.stringify(problemas)}`,
      );
    }
  });

  it('deja pasar el texto comercial de un negocio: tratamientos, asesoría, profesional, resultados naturales', () => {
    for (const texto of [
      CUERPO,
      'Conoce nuestro tratamiento de servicio de ejemplo',
      'Agenda tu asesoría con el profesional',
      'Resultados naturales, con el profesional de siempre',
      'Tu piel sana y luminosa',
      'Garantizamos tu privacidad',
      'Seguro que te encanta',
      'Procura hidratarte',
      '¿Quieres saber más? Escríbenos',
      'Promoción de aniversario en limpieza general',
    ]) {
      assert.deepEqual(contenidoSalud(texto), [], texto);
    }
  });

  it('problemasDeContenido junta montos y sensible, con el trozo que saltó', () => {
    const problemas = problemasDeContenido('Plan desde $900.000, sin dolor');
    assert.deepEqual(
      problemas.map(p => p.tipo),
      ['monto', 'promesa_negocio'],
    );
    assert.equal(problemas[0]!.fragmento, '$');
    assert.equal(problemas[1]!.fragmento, 'sin dolor');
  });
});

describe('contenido ·  «Permitir con aviso»: lo sensible es un aviso que quien aprueba marca como revisado', () => {
  class MetaFalsa implements ClienteMetaPlantillas {
    readonly creadas: PlantillaParaMeta[] = [];
    async crear(plantilla: PlantillaParaMeta): Promise<RespuestaMeta> {
      this.creadas.push(plantilla);
      return { id: '990000000000777', status: 'PENDING', category: 'MARKETING' };
    }
    async consultar(): Promise<RespuestaMeta> {
      return { id: '990000000000777', status: 'APPROVED', category: 'MARKETING' };
    }
  }
  const ENCENDIDO_META = {
    MEJORAS_PLANTILLAS_META: '1',
    META_WABA_ID: '100000000000001',
    META_TOKEN_PLANTILLAS: 'token-de-prueba',
    META_GRAPH_VERSION: 'v99.0',
  };
  const CON_DOSIS = 'Hola, en tu control ajustamos la dosis de plan. ¿Te reservo un espacio?';

  it('el aviso es una línea tranquila, con el trozo tal como está escrito; los precios no dan aviso', () => {
    const [aviso, ...otros] = avisosDeContenido(CON_DOSIS);
    assert.equal(otros.length, 0);
    assert.equal(aviso!.tipo, 'indicacion_dosis');
    assert.equal(aviso!.fragmento, 'dosis');
    assert.equal(aviso!.texto, 'Este texto menciona «dosis». Revísalo antes de aprobar: los mensajes de campaña no deberían dar indicaciones de dosis ni de medicamentos.');
    assert.doesNotMatch(aviso!.texto, /bloque|peligro|prohibid/i);
    assert.equal(avisosDeContenido('Tu Diagnóstico está listo')[0]!.fragmento, 'Diagnóstico', 'con su tilde y su mayúscula');
    for (const texto of ['Asesoría sin costo', 'Servicio HD en $1.700.000 (su valor es $2.300.000)', '50 % OFF', 'Limpieza gratis', 'Plan en 900 mil']) {
      assert.deepEqual(avisosDeContenido(texto), [], texto);
    }
  });

  it('crear una plantilla: un monto en los ejemplos o en el cuerpo ya no la frena, y lo sensible tampoco (queda como aviso)', async () => {
    const e = await escenario();
    const db = baseConTransaccion(pg);
    const casos = new CasosPlantillasWhatsapp(db as never, new Auditor(db as never), new MetaFalsa(), ENCENDIDO_META);
    const ctx = contextoDe(e.cuentaId, e.autor);
    const conPrecio = await casos.crear(ctx, {
      nombre: 'promo_octubre',
      categoria: 'marketing',
      idioma: 'es',
      cuerpo: 'Hola {{1}}, asesoría sin costo y la plan a $900.000',
      ejemplos: ['$900.000'],
    });
    assert.equal(conPrecio.estado, 'borrador');
    assert.deepEqual(conPrecio.avisos, []);
    const negocio = await casos.crear(ctx, { nombre: 'promo_octubre_b', categoria: 'marketing', idioma: 'es', cuerpo: 'Hola {{1}}, plan sin dolor y con resultados garantizados', ejemplos: ['Ana'] });
    assert.equal(negocio.estado, 'borrador');
    assert.deepEqual(negocio.avisos?.map(a => a.regla).sort(), ['garantia', 'sin_riesgo']);
    assert.deepEqual(avisosDePlantilla('Hola {{1}}', ['dosis doble']).map(a => a.regla), ['dosis'], 'los ejemplos también van a Meta');
  });

  it('enviar a Meta: con aviso pide la marca; sin ella no llama a Meta; con ella la manda y lo audita sin el texto', async () => {
    const e = await escenario();
    const id = randomUUID();
    await pg.query(
      `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, estado)
       VALUES ($1, $2, 'con_aviso', 'marketing', 'es', 'Hola {{1}}, resultados permanentes', '["Ana"]'::jsonb, 'borrador')`,
      [id, e.cuentaId],
    );
    const meta = new MetaFalsa();
    const db = baseConTransaccion(pg);
    const casos = new CasosPlantillasWhatsapp(db as never, new Auditor(db as never), meta, ENCENDIDO_META);
    await assert.rejects(
      casos.enviarAMeta(contextoDe(e.cuentaId, e.autor), id),
      (error: unknown) => error instanceof ErrorValidacion && /Lo revisé, apruebo el texto así/.test(error.message),
    );
    assert.equal(meta.creadas.length, 0, 'Meta no recibe nada');
    const enviada = await casos.enviarAMeta(contextoDe(e.cuentaId, e.autor), id, { avisoRevisado: true });
    assert.equal(enviada.estado, 'en_revision');
    assert.equal(meta.creadas.length, 1);
    const [auditoria] = await auditorias('plantilla_enviada_a_meta', id);
    assert.deepEqual(auditoria!.despues!.avisos, { total: 1, porTipo: { promesa_negocio: 1 }, reglas: ['promesa_negocio:permanente'], revisados: true });
    assert.doesNotMatch(JSON.stringify(auditoria!.despues), /permanentes/, 'sin el texto de la plantilla');
  });

  it('una campaña con precio en la plantilla: se crea, se aprueba sin marca y sale', async () => {
    const m = montar(CONFIGURADO, { bajas: servicioBajas() });
    const e = await escenario();
    await cliente(e, 'Ana');
    const plantillaId = await plantilla(e, 'Hola {{1}}, Asesoría sin costo y la Servicio HD en $1.700.000 (su valor es $2.300.000). 50 % OFF.');
    const id = await campanaAprobada(m.campanas, e, plantillaId);
    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(resultado.enviados, 1);
    assert.equal(m.mensajeria.enviados.length, 1);
    assert.equal((await auditorias('campana_bloqueada_precio', id)).length, 0);
  });

  it('una campaña con «dosis» en la plantilla: se ve el aviso, sin la marca no se aprueba, con ella se aprueba y sale', async () => {
    const m = montar(CONFIGURADO, { bajas: servicioBajas() });
    const e = await escenario();
    await cliente(e, 'Ana');
    const plantillaId = await plantilla(e, CON_DOSIS);
    const creada = await m.campanas.crear(contextoDe(e.cuentaId, e.autor), { nombre: 'Control de plan', segmento: 'no_asistio', mensaje: 'se reemplaza', plantillaId });
    assert.deepEqual(
      creada.avisos?.map(a => a.texto),
      ['Este texto menciona «dosis». Revísalo antes de aprobar: los mensajes de campaña no deberían dar indicaciones de dosis ni de medicamentos.'],
    );
    await m.campanas.preparar(contextoDe(e.cuentaId, e.autor), creada.id);

    // Sin la marca: no se aprueba, y se dice qué falta.
    for (const cuerpo of [{ aprobar: true }, { aprobar: true, avisoRevisado: 'sí' }]) {
      await assert.rejects(
        m.campanas.aprobar(contextoDe(e.cuentaId, e.aprobador), creada.id, cuerpo),
        (error: unknown) => error instanceof ErrorValidacion && /«dosis»/.test(error.message) && /Lo revisé, apruebo el texto así/.test(error.message),
      );
    }
    assert.equal((await m.campanas.obtener(contextoDe(e.cuentaId, e.aprobador), creada.id)).estado, 'en_revision');
    // Con la marca: aprobada, y la auditoría dice que había un aviso y que se revisó (sin el texto).
    const aprobada = await m.campanas.aprobar(contextoDe(e.cuentaId, e.aprobador), creada.id, { aprobar: true, avisoRevisado: true });
    assert.equal(aprobada.estado, 'aprobada');
    const [auditoria] = await auditorias('campana_aprobada', creada.id);
    assert.deepEqual(auditoria!.despues!.avisos, { total: 1, porTipo: { indicacion_dosis: 1 }, reglas: ['indicacion_dosis:dosis'], revisados: true });
    assert.doesNotMatch(JSON.stringify(auditoria!.despues), /plan|Ana/, 'ni el texto ni datos de nadie');

    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), creada.id);
    assert.equal(resultado.enviados, 1);
    assert.equal(m.mensajeria.enviados.length, 1);
  });

  it('rechazar una campaña con aviso no pide la marca', async () => {
    const m = montar(CONFIGURADO, { bajas: servicioBajas() });
    const e = await escenario();
    await cliente(e, 'Ana');
    const plantillaId = await plantilla(e, CON_DOSIS);
    const creada = await m.campanas.crear(contextoDe(e.cuentaId, e.autor), { nombre: 'Control', segmento: 'no_asistio', mensaje: 'x', plantillaId });
    await m.campanas.preparar(contextoDe(e.cuentaId, e.autor), creada.id);
    const rechazada = await m.campanas.aprobar(contextoDe(e.cuentaId, e.aprobador), creada.id, { aprobar: false, motivo: 'Quita lo de la dosis' });
    assert.equal(rechazada.estado, 'rechazada');
  });

  it('un aviso que nadie revisó (el cuerpo cambió después de aprobar, o se aprobó antes) frena «Enviar» y lo audita', async () => {
    const m = montar(CONFIGURADO, { bajas: servicioBajas() });
    const e = await escenario();
    await cliente(e, 'Ana');
    const plantillaId = await plantilla(e);
    const id = await campanaAprobada(m.campanas, e, plantillaId);
    // La plantilla cambia de cuerpo después de aprobar la campaña (p. ej. otra lectura de la bandeja).
    await pg.query(`UPDATE plantillas_whatsapp SET cuerpo = 'Hola, vuelve por tu tratamiento indoloro' WHERE id = $1`, [plantillaId]);
    await assert.rejects(
      m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id),
      (error: unknown) => error instanceof ErrorReglaNegocio && /«indoloro»/.test(error.message) && /nadie lo revisó/.test(error.message),
    );
    assert.equal(m.mensajeria.enviados.length, 0);
    assert.equal((await auditorias('campana_aviso_sin_revisar', id)).length, 1);
  });
});

//*************************************************//
//****  2 · Festivos: una sola fuente          ****//
//*************************************************//

describe('festivos · una sola lista para el CRM (prerrequisito 2)', () => {
  /** Los festivos que cita CLAUDE.md  para la ventana del proyecto. */
  const DE_CLAUDE_MD = ['2026-10-12', '2026-11-02', '2026-11-16', '2026-12-08', '2026-12-25', '2027-01-01'];

  it('FESTIVOS_CONOCIDOS_HASTA sale de FESTIVOS_NACIONALES (motor-protocolos), no de una fecha escrita a mano', () => {
    assert.equal(FESTIVOS_CONOCIDOS_HASTA, [...FESTIVOS_NACIONALES].sort().reverse()[0]);
    const fuente = readFileSync(join(__dirname, '../src/modulos/supervision/envio-campanas.ts'), 'utf8');
    assert.doesNotMatch(fuente, /FESTIVOS_CONOCIDOS_HASTA[^=\n]*=\s*'\d{4}-/, 'sin fecha a mano');
    assert.match(fuente, /FESTIVOS_NACIONALES/);
  });

  it('cada festivo de la lista cierra la ventana de campañas, también el que cae en día laborable', () => {
    for (const fecha of DE_CLAUDE_MD) {
      assert.ok(FESTIVOS_NACIONALES.has(fecha), `${fecha} está en la lista`);
      const a_las_10 = new Date(`${fecha}T10:00:00-05:00`);
      assert.equal(esHabil(a_las_10), false, `${fecha} no es hábil`);
      assert.notEqual(fueraDeVentana(a_las_10), null, `${fecha}: no se envía`);
    }
    // Un lunes normal sí.
    assert.equal(fueraDeVentana(LUNES_10), null);
  });

  it('después del último festivo conocido no se envía, y se dice por qué (desde 5928017 la lista se calcula con la Ley 51 de 1983 hasta 2100: E-P4, K-25)', () => {
    assert.equal(FESTIVOS_CONOCIDOS_HASTA, '2100-12-25');
    assert.match(fueraDeVentana(new Date('2100-12-27T10:00:00-05:00')) ?? '', /calendario de festivos del CRM llega hasta el 2100-12-25/);
  });
});

//*************************************************//
//****  4 · Presupuesto con alerta 80/100 %    ****//
//*************************************************//

describe('presupuesto · alerta al 80 % y pausa al 100 %, sin tarifa inventada (prerrequisito 4)', () => {
  it('los importes se leen sin coma flotante', () => {
    assert.equal(aMillonesimas('0.0125'), 12_500);
    assert.equal(aMillonesimas('120'), 120_000_000);
    assert.equal(aMillonesimas('1,5'), 1_500_000);
    assert.equal(aMillonesimas('0'), null);
    assert.equal(aMillonesimas('1.500.000'), null, 'sin separador de miles');
    assert.equal(aMillonesimas('-3'), null);
    assert.equal(deMillonesimas(12_500), '0.0125');
    assert.equal(deMillonesimas(100_000_000), '100');
  });

  it('por defecto (vacío) no hay tarifa: ni alerta ni pausa, y la pantalla lo dice', async () => {
    const lectura = presupuestoDesdeEntorno({});
    assert.deepEqual(lectura.config, { costoMensaje: null, presupuestoMes: null, moneda: null });
    assert.deepEqual(lectura.faltas, []);
    const estado = estadoEnvioDesdeEntorno(CONFIGURADO);
    assert.equal(estado.presupuesto.activo, false);
    assert.equal(estado.presupuesto.motivo, PRESUPUESTO_SIN_TARIFA);
    const e = await escenario();
    const leido = await leerPresupuesto(pg as never, e.cuentaId, lectura.config, LUNES_10);
    assert.equal(leido.activo, false);
    assert.equal(leido.alerta, null);
    assert.equal(leido.agotado, false);
  });

  it('un presupuesto que no se entiende deja el envío sin configurar; solo uno de los dos, avisa', () => {
    const raro = estadoEnvioDesdeEntorno({ ...CONFIGURADO, CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES: 'mucho' });
    assert.equal(raro.estado, 'sin_configurar');
    assert.match(raro.motivo ?? '', /presupuesto del mes está mal configurado/);
    const soloPresupuesto = estadoEnvioDesdeEntorno({ ...CONFIGURADO, CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES: '100' });
    assert.equal(soloPresupuesto.estado, 'encendido');
    assert.equal(soloPresupuesto.presupuesto.activo, false);
    assert.match(soloPresupuesto.avisos.join(' '), /Aún no hay un límite mensual de mensajes de campaña/);
  });

  it('el escalón: 80 % alerta; cuando no cabe un mensaje más, 100 % y agotado', async () => {
    const e = await escenario();
    const config = { costoMensaje: 1_000_000, presupuestoMes: 10_000_000, moneda: 'COP' };
    const reservar = async (n: number) => {
      const campana = randomUUID();
      await pg.query(
        `INSERT INTO campanas (id, cuenta_id, nombre, segmento, mensaje, estado, creada_por) VALUES ($1, $2, 'C', 'no_asistio', 'Mensaje de prueba', 'borrador', $3)`,
        [campana, e.cuentaId, e.autor],
      );
      for (let i = 0; i < n; i++) {
        const p = await cliente(e, `P${i}`);
        await pg.query(
          `INSERT INTO envios_campana (id, campana_id, cuenta_id, cliente_id, estado, reservado_en, token_envio) VALUES ($1, $2, $3, $4, 'enviado', $5, $6)`,
          [randomUUID(), campana, e.cuentaId, p.id, LUNES_10, randomUUID()],
        );
      }
    };
    await reservar(7);
    let leido = await leerPresupuesto(pg as never, e.cuentaId, config, LUNES_10);
    assert.deepEqual([leido.alerta, leido.agotado, leido.porcentaje, leido.restantes], [null, false, 70, 3]);
    await reservar(1);
    leido = await leerPresupuesto(pg as never, e.cuentaId, config, LUNES_10);
    assert.deepEqual([leido.alerta, leido.agotado, leido.porcentaje], [80, false, 80]);
    await reservar(2);
    leido = await leerPresupuesto(pg as never, e.cuentaId, config, LUNES_10);
    assert.deepEqual([leido.alerta, leido.agotado, leido.porcentaje, leido.consumo], [100, true, 100, '10']);
    // El mes que viene empieza de cero.
    leido = await leerPresupuesto(pg as never, e.cuentaId, config, new Date('2026-11-02T15:00:00Z'));
    assert.deepEqual([leido.mensajesMes, leido.alerta, leido.agotado], [0, null, false]);
  });

  it('al enviar: sale hasta el presupuesto y se pausa; la alerta 80 y la 100 quedan una vez, auditadas', async () => {
    const m = montar({ ...CONFIGURADO, CRM_ENVIO_CAMPANAS_COSTO_MENSAJE: '1', CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES: '3', CRM_ENVIO_CAMPANAS_MONEDA: 'usd' });
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Cata', 'Dora', 'Eva']) await cliente(e, nombre);
    const id = await campanaAprobada(m.campanas, e, await plantilla(e));
    const primero = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(primero.enviados, 3);
    assert.ok(primero.detenidaPor.includes(PARADAS.presupuesto), JSON.stringify(primero));
    assert.equal(primero.pendientes, 2, 'lo que no cupo sigue pendiente');
    const segundo = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(segundo.enviados, 0);
    assert.ok(segundo.detenidaPor.includes(PARADAS.presupuesto));
    assert.equal(m.mensajeria.enviados.length, 3);

    const alertas = await pg.query<{ umbral: number }>(`SELECT umbral FROM alertas_presupuesto_campanas WHERE cuenta_id = $1 ORDER BY umbral`, [e.cuentaId]);
    assert.deepEqual(alertas.rows.map(a => Number(a.umbral)), [80, 100]);
    assert.equal((await pg.query(`SELECT 1 FROM auditoria WHERE cuenta_id = $1 AND accion = 'campanas_presupuesto_alerta_80'`, [e.cuentaId])).rows.length, 1);
    assert.equal((await pg.query(`SELECT 1 FROM auditoria WHERE cuenta_id = $1 AND accion = 'campanas_presupuesto_pausa_100'`, [e.cuentaId])).rows.length, 1);

    const vista = await m.envio.presupuesto(contextoDe(e.cuentaId, e.aprobador));
    assert.equal(vista.activo, true);
    assert.equal(vista.agotado, true);
    // el freno sigue, pero la API no dice dinero, tarifa, moneda ni cifras de gasto.
    assert.doesNotMatch(JSON.stringify(vista), /costo|presupuestoMes|consumo|moneda|USD|porcentaje|restantes|mensajesMes/i);
    assert.match(vista.motivo ?? '', /límite de mensajes de campaña de este mes; los envíos siguen el mes próximo/);
    assert.deepEqual(vista.alertasRegistradas.map(a => a.umbral), [80, 100]);
  });

  it('cruzar el 80 % con el último mensaje del lote deja la alerta al momento, sin pausa', async () => {
    const m = montar({ ...CONFIGURADO, CRM_ENVIO_CAMPANAS_COSTO_MENSAJE: '1', CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES: '10' });
    const e = await escenario();
    for (let i = 0; i < 8; i++) await cliente(e, `Cliente${'abcdefgh'[i]}`);
    const id = await campanaAprobada(m.campanas, e, await plantilla(e));
    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(resultado.enviados, 8);
    assert.ok(!resultado.detenidaPor.includes(PARADAS.presupuesto));
    const alertas = await pg.query<{ umbral: number }>(`SELECT umbral FROM alertas_presupuesto_campanas WHERE cuenta_id = $1`, [e.cuentaId]);
    assert.deepEqual(alertas.rows.map(a => Number(a.umbral)), [80]);
  });

  it('sin tarifa (solo presupuesto) sale todo, sin alertas ni pausa', async () => {
    const m = montar({ ...CONFIGURADO, CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES: '3' });
    assert.equal(m.opciones?.presupuesto, undefined);
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Cata', 'Dora', 'Eva']) await cliente(e, nombre);
    const id = await campanaAprobada(m.campanas, e, await plantilla(e));
    const resultado = await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(resultado.enviados, 5);
    assert.equal((await pg.query(`SELECT 1 FROM alertas_presupuesto_campanas WHERE cuenta_id = $1`, [e.cuentaId])).rows.length, 0);
  });

  it('si otro proceso toma el último hueco después de `paradas`, la reserva no lo pasa (A-PRE)', async () => {
    const m = montar({ ...CONFIGURADO, CRM_ENVIO_CAMPANAS_COSTO_MENSAJE: '1', CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES: '3' });
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Cata', 'Dora', 'Eva']) await cliente(e, nombre);
    const plantillaId = await plantilla(e);
    const a = await campanaAprobada(m.campanas, e, plantillaId);
    const b = await campanaAprobada(m.campanas, e, plantillaId);
    const db = (m.campanas as unknown as { db: { transaccion: (f: (c: unknown) => Promise<unknown>) => Promise<unknown> } }).db;
    const original = db.transaccion.bind(db);
    let inyectado = false;
    db.transaccion = async f =>
      original(async (clienteBd: unknown) => {
        const c = clienteBd as { query: (sql: string, p?: unknown[]) => Promise<unknown> };
        const consulta = c.query.bind(c);
        c.query = async (sql: string, params?: unknown[]) => {
          const r = await consulta(sql, params);
          if (!inyectado && /pg_advisory_xact_lock/.test(sql) && String(params?.[0] ?? '').startsWith('campanas-presupuesto:')) {
            const tomados = ((await consulta(`SELECT count(*)::int AS n FROM envios_campana WHERE cuenta_id = $1 AND reservado_en IS NOT NULL`, [e.cuentaId])) as { rows: { n: number }[] }).rows[0]!.n;
            if (tomados === 2) {
              inyectado = true;
              // El otro «Enviar» (campaña b) tomó el tercer hueco después de que este pasara `paradas`.
              await consulta(
                `UPDATE envios_campana SET reservado_en = $2, token_envio = $3
                 WHERE id = (SELECT id FROM envios_campana WHERE campana_id = $1 AND estado = 'pendiente' AND reservado_en IS NULL LIMIT 1)`,
                [b, LUNES_10, randomUUID()],
              );
            }
          }
          return r;
        };
        return f(c);
      });
    await m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), a);
    const tomados = (await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM envios_campana WHERE cuenta_id = $1 AND reservado_en IS NOT NULL`, [e.cuentaId])).rows[0]!.n;
    assert.ok(inyectado, 'la carrera se simuló');
    assert.equal(tomados, 3, `tomados ${tomados}: el presupuesto de 3 no se pasa`);
    assert.equal(m.mensajeria.enviados.length, 2);
  });

  it('dos «Enviar» a la vez de dos campañas no pasan el presupuesto de la cuenta', async () => {
    const m = montar({ ...CONFIGURADO, CRM_ENVIO_CAMPANAS_COSTO_MENSAJE: '1', CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES: '4' });
    const e = await escenario();
    for (const nombre of ['Ana', 'Bea', 'Cata']) await cliente(e, nombre);
    const plantillaId = await plantilla(e);
    const a = await campanaAprobada(m.campanas, e, plantillaId);
    // Otra campaña al mismo público (no comparten teléfono con la primera hasta reservar).
    const b = await campanaAprobada(m.campanas, e, plantillaId);
    await Promise.all([
      m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), a),
      m.campanas.enviar(contextoDe(e.cuentaId, e.aprobador), b),
    ]);
    const tomados = await pg.query<{ total: number }>(`SELECT count(*)::int AS total FROM envios_campana WHERE cuenta_id = $1 AND reservado_en IS NOT NULL`, [e.cuentaId]);
    assert.ok((tomados.rows[0]?.total ?? 0) <= 4, `tomados ${tomados.rows[0]?.total}`);
  });
});

//*************************************************//
//****  038 y .env.example                     ****//
//*************************************************//

describe('038 y configuración', () => {


  it('borrar una cuenta se lleva sus bajas y alertas (ON DELETE CASCADE)', async () => {
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    await servicioBajas().registrar(lectura(ana.hash, ['BAJA']), e.cuentaId);
    await pg.query(
      `INSERT INTO alertas_presupuesto_campanas (id, cuenta_id, periodo, umbral, mensajes, consumo, presupuesto) VALUES ($1, $2, '2026-10-01', 80, 8, 8, 10)`,
      [randomUUID(), e.cuentaId],
    );
    const restricciones = await pg.query<{ confdeltype: string; tabla: string }>(
      `SELECT c.confdeltype, c.conrelid::regclass::text AS tabla FROM pg_constraint c
       WHERE c.contype = 'f' AND c.confrelid = 'cuentas'::regclass AND c.conrelid::regclass::text IN ('bajas_campanas', 'alertas_presupuesto_campanas')`,
    );
    assert.deepEqual(restricciones.rows.map(r => `${r.tabla}:${r.confdeltype}`).sort(), ['alertas_presupuesto_campanas:c', 'bajas_campanas:c']);
  });

  it('el .env.example del CRM documenta la baja y el presupuesto, vacíos, en su bloque', () => {
    const texto = readFileSync(join(process.cwd(), '..', '.env.example'), 'utf8');
    assert.match;
    for (const variable of [
      'CRM_ENVIO_CAMPANAS_COSTO_MENSAJE',
      'CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES',
      'CRM_ENVIO_CAMPANAS_MONEDA',
      'CRM_BAJA_CAMPANAS_MENSAJES',
      'CRM_BAJA_CAMPANAS_FRASES',
      'CRM_BAJA_CAMPANAS_EXCEPCIONES',
    ]) {
      assert.match(texto, new RegExp(`^${variable}=$`, 'm'), `${variable} vacía`);
    }
  });

  it('lo que registra app.module.ts: la lista del entorno y el servicio', () => {
    const proveedores = proveedoresBajasCampanas({ CRM_BAJA_CAMPANAS_MENSAJES: 'chao' });
    assert.equal(proveedores.length, 2);
    const fuente = readFileSync(join(__dirname, '../src/app.module.ts'), 'utf8');
    assert.match(fuente, /\.\.\.proveedoresBajasCampanas\(\)/);
  });
});
