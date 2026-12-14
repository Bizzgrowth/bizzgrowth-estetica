import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { MensajeriaChatwoot, parametrosDePlantilla } from '../src/integraciones/chatwoot';
import type { ClienteMetaPlantillas, RespuestaMeta } from '../src/integraciones/meta-plantillas';
import { CasosPlantillasWhatsapp, leerPlantilla } from '../src/modulos/plantillas-whatsapp/casos-plantillas-whatsapp';
import { campanaConFechaIncoherente, fechasIncoherentes } from '../src/modulos/supervision/campanas-fechas';
import { CasosCampanas, FALLO_SIN_PRIMER_NOMBRE, PARADAS } from '../src/modulos/supervision/casos-campanas';
import {
  ESTADO_ENVIO_CAMPANAS,
  type EstadoEnvioCampanas,
  OPCIONES_ENVIO_CAMPANAS,
  type OpcionesEnvioCampanas,
  proveedoresEnvioCampanas,
  quedanVariables,
  rellenarCuerpo,
} from '../src/modulos/supervision/envio-campanas';
import { Auditor } from '../src/nucleo/auditor';
import { ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { baseConTransaccion, contextoDe } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { autorizarComercial } from './apoyo-autorizacion';

/**
 * R3 F-CW-CAMP · F-18 de la revisión del agente
 *:
 * salió a una conversación real un mensaje de campaña que empezaba «Hola 1,» y
 * ofrecía algo «este viernes 25 y sábado 26», cuando esa semana el viernes era
 * el 23 y el sábado el 24.
 *
 * Se fija que, por el módulo de campañas del CRM, eso no puede salir:
 * - ningún mensaje sale con un {{n}} sin rellenar ni con un número, un correo
 *   o un vacío en lugar del nombre;
 * - una fecha que no coincide con su día de la semana (o que no existe) no
 *   deja crear la plantilla ni la campaña, no se manda a Meta y para el envío,
 *   contada el día en que sale.
 *
 * Contra PostgreSQL real (PGlite, migrador real), el código real de las
 * campañas, el conector real de Chatwoot y un Chatwoot falso detrás de
 * `fetch`: ninguna prueba sale a la red. Los nombres y teléfonos son inventados.
 */

Logger.overrideLogger(false);

/** Lunes, 10:00 en la zona del negocio: el día de F-18. */
const LUNES_19 = new Date('2026-10-19T15:00:00Z');
/** Lunes, 10:00 en la zona del negocio. */
const LUNES_26 = new Date('2026-10-26T15:00:00Z');
/** Martes, 10:00 en la zona del negocio (el lunes 2 es festivo). */
const MARTES_3_NOV = new Date('2026-11-03T15:00:00Z');

/** El texto de F-18, con un nombre inventado. */
const TEXTO_F18 = 'Hola {{1}}, la asesoría es este viernes 25 y sábado 26. ¿Te reservo un espacio?';

//*************************************************//
//****  Fechas y día de la semana (puro)       ****//
//*************************************************//

describe('F-18 · la fecha coincide con el día de la semana', () => {
  it('el texto de F-18, escrito el lunes : el 25 es domingo y el 26 es lunes', () => {
    const problemas = fechasIncoherentes(TEXTO_F18, LUNES_19);
    assert.deepEqual(
      problemas.map(p => p.motivo),
      [
        '«viernes 25»: el 25 de octubre de 2026 es domingo, no viernes',
        '«sábado 26»: el 26 de octubre de 2026 es lunes, no sábado',
      ],
    );
    assert.match(campanaConFechaIncoherente(problemas), /No se envió a nadie/);
  });

  it('la misma oferta con las fechas de esa semana sí vale', () => {
    assert.deepEqual(fechasIncoherentes('Este viernes 23 y el sábado 24 te esperamos', LUNES_19), []);
    assert.deepEqual(fechasIncoherentes('VIERNES 23 y SÁBADO 24', LUNES_19), [], 'sin importar mayúsculas ni tildes');
    assert.deepEqual(fechasIncoherentes('Sabado 24', LUNES_19), []);
  });

  it('con mes y año: se comprueban en el calendario, también una fecha que no existe', () => {
    assert.deepEqual(fechasIncoherentes('Viernes, 30 de octubre de 2026', LUNES_19), []);
    assert.deepEqual(fechasIncoherentes('viernes 30/10 y viernes 6/11/2026 y viernes 13/11/26', LUNES_19), []);
    assert.deepEqual(
      fechasIncoherentes('jueves 30 de octubre', LUNES_19).map(p => p.motivo),
      ['«jueves 30 de octubre»: el 30 de octubre de 2026 es viernes, no jueves'],
    );
    assert.deepEqual(
      fechasIncoherentes('lunes 31 de noviembre', LUNES_19).map(p => p.motivo),
      ['«lunes 31 de noviembre»: noviembre de 2026 no tiene día 31'],
    );
    assert.deepEqual(fechasIncoherentes('viernes 30/13', LUNES_19).map(p => p.motivo), ['«viernes 30/13»: el mes 13 no existe']);
  });

  it('sin año: un mes que ya pasó es el del año siguiente; sin mes: un día que ya pasó es el del mes siguiente', () => {
    // 8 de enero de 2027: viernes.
    assert.deepEqual(fechasIncoherentes('viernes 8 de enero', LUNES_19), []);
    assert.equal(fechasIncoherentes('jueves 8 de enero', LUNES_19).length, 1);
    // El domingo 1 que viene es el 1 de noviembre de 2026.
    assert.deepEqual(fechasIncoherentes('el domingo 1', LUNES_19), []);
    // En diciembre, el «viernes 1» es el 1 de enero de 2027.
    assert.deepEqual(fechasIncoherentes('viernes 1', new Date('2026-12-10T15:00:00Z')), []);
  });

  it('un texto aprobado con una fecha buena deja de valer cuando la fecha pasa: «viernes 30» en noviembre es el lunes 30', () => {
    assert.deepEqual(fechasIncoherentes('Te esperamos el viernes 30', LUNES_26), []);
    assert.deepEqual(
      fechasIncoherentes('Te esperamos el viernes 30', MARTES_3_NOV).map(p => p.motivo),
      ['«viernes 30»: el 30 de noviembre de 2026 es lunes, no viernes'],
    );
  });

  it('no son fechas: horarios, rangos, horas ni porcentajes', () => {
    for (const texto of [
      'Atendemos de lunes a viernes 7 a 19 y sábados 8 a 15',
      'Abrimos el sábado 8:00',
      'el lunes 9 am o el martes 10 p. m.',
      'sábado 9-12',
      'Este sábado, 50 % en la asesoría',
      'sábado 20 % de descuento',
      'Este viernes 2x1 en limpieza general',
      'sábado 3 por 2',
      'el martes 3 horas de atención',
      'viernes 100 cupos',
      'Este viernes 10 cupos disponibles',
      'viernes 3 sesiones gratis',
      'viernes 9 hasta las 12',
      'sábado 8 y 30 am',
    ]) {
      assert.deepEqual(fechasIncoherentes(texto, LUNES_19), [], texto);
    }
  });

  it('un texto vacío o sin fechas no tiene problemas', () => {
    assert.deepEqual(fechasIncoherentes(null, LUNES_19), []);
    assert.deepEqual(fechasIncoherentes('', LUNES_19), []);
    assert.deepEqual(fechasIncoherentes('Hola {{1}}, ¿te ayudamos a reagendar tu asesoría?', LUNES_19), []);
  });
});

describe('F-18 · ninguna variable sale sin rellenar (puro)', () => {
  it('quedanVariables ve {{1}}, {{ 2 }} y {{nombre}}; un texto relleno no tiene ninguna', () => {
    for (const texto of ['Hola {{1}},', 'Hola {{ 2 }}', 'Hola {{nombre}}', 'Hola {{}}']) assert.equal(quedanVariables(texto), true, texto);
    for (const texto of ['Hola Ana,', 'Hola {1}', '', null]) assert.equal(quedanVariables(texto), false, String(texto));
    assert.equal(quedanVariables(rellenarCuerpo('Hola {{1}}, ¿vienes?', [])), true, 'sin valor, rellenarCuerpo deja la variable: la barrera la ve');
    assert.equal(quedanVariables(rellenarCuerpo('Hola {{1}}, ¿vienes?', ['Ana'])), false);
  });

  it('el conector de Chatwoot tampoco manda una variable vacía', () => {
    const plantilla = { name: 'reagendar', language: 'es', status: 'APPROVED', components: [{ type: 'BODY', text: 'Hola {{1}}' }] };
    for (const vacio of [[], [''], ['  ']]) {
      assert.throws(() => parametrosDePlantilla(plantilla, { body: vacio }), /necesita la variable \{\{1\}\}/);
    }
  });
});

//*************************************************//
//****  Contra la base y el conector real     ****//
//*************************************************//

const URL_CHATWOOT = 'http://chatwoot.prueba';
const BANDEJA = '4';
const CONFIG_CHATWOOT = {
  chatwoot: { url: URL_CHATWOOT, token: 'token-admin', tokenEnvio: 'token-envio', cuentaId: '1', inboxId: '1', equipoRecepcionId: null },
};
const ENCENDIDO = {
  CRM_ENVIO_CAMPANAS: 'encendido',
  CRM_ENVIO_CAMPANAS_BANDEJA: BANDEJA,
  CHATWOOT_URL: URL_CHATWOOT,
  CHATWOOT_TOKEN: 'token-admin',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_TOKEN_ENVIO: 'token-envio',
};

/** Chatwoot falso: plantillas de la bandeja, contactos, conversaciones y mensajes. Nada sale a la red. */
class ChatwootFalso {
  readonly mensajes: { telefono: string; cuerpo: Record<string, unknown> }[] = [];
  readonly peticiones: string[] = [];
  plantillas: unknown[] = [];
  private readonly contactos = new Map<string, number>();
  private readonly conversaciones = new Map<number, number>();
  private siguiente = 100;

  readonly fetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const completa = String(url);
    assert.ok(completa.startsWith(`${URL_CHATWOOT}/api/v1/accounts/1/`), `nada sale del Chatwoot falso: ${completa}`);
    const ruta = completa.slice(`${URL_CHATWOOT}/api/v1/accounts/1`.length);
    const metodo = init?.method ?? 'GET';
    const cuerpo = init?.body ? JSON.parse(String(init.body)) : undefined;
    this.peticiones.push(`${metodo} ${ruta}`);
    const json = (valor: unknown, estado = 200) => new Response(JSON.stringify(valor), { status: estado });
    const [camino, consulta] = ruta.split('?');
    let m: RegExpExecArray | null;
    if ((m = /^\/inboxes\/(\d+)$/.exec(camino ?? '')) && metodo === 'GET') return json({ id: Number(m[1]), message_templates: this.plantillas });
    if (camino === '/contacts/search') {
      const telefono = decodeURIComponent(new URLSearchParams(consulta ?? '').get('q') ?? '');
      const id = this.contactos.get(telefono);
      return json({ payload: id ? [{ id, phone_number: telefono }] : [] });
    }
    if (camino === '/contacts' && metodo === 'POST') {
      const id = this.siguiente++;
      this.contactos.set((cuerpo as { phone_number: string }).phone_number, id);
      return json({ payload: { contact: { id } } });
    }
    if ((m = /^\/contacts\/(\d+)\/conversations$/.exec(camino ?? ''))) return json({ payload: [] });
    if ((m = /^\/contacts\/(\d+)\/contact_inboxes$/.exec(camino ?? ''))) return json({ source_id: `src-${m[1]}` });
    if (camino === '/conversations' && metodo === 'POST') {
      const id = this.siguiente++;
      this.conversaciones.set(id, (cuerpo as { contact_id: number }).contact_id);
      return json({ id, status: 'open', meta: {} });
    }
    if ((m = /^\/conversations\/(\d+)\/labels$/.exec(camino ?? ''))) return json({ payload: [] });
    if ((m = /^\/conversations\/(\d+)\/messages$/.exec(camino ?? '')) && metodo === 'POST') {
      const contacto = this.conversaciones.get(Number(m[1]));
      const telefono = [...this.contactos].find(([, id]) => id === contacto)?.[0] ?? '?';
      this.mensajes.push({ telefono, cuerpo: cuerpo as Record<string, unknown> });
      return json({ id: this.siguiente++ });
    }
    if (/^\/conversations\/(\d+)\/(toggle_status|assignments)$/.test(camino ?? '')) return json({});
    return json({ error: `ruta no prevista: ${metodo} ${ruta}` }, 404);
  };
}

let pg: PGlite;
let chatwoot: ChatwootFalso;
const fetchOriginal = globalThis.fetch;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});
after(async () => {
  await pg.close();
});
beforeEach(() => {
  chatwoot = new ChatwootFalso();
  globalThis.fetch = chatwoot.fetch as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

const cifrador = { cifrar: (texto: string) => texto, descifrar: (texto: string) => texto };

function valorDe(proveedores: ReturnType<typeof proveedoresEnvioCampanas>, simbolo: symbol): unknown {
  const p = proveedores.find(x => typeof x === 'object' && x !== null && 'provide' in x && x.provide === simbolo) as { useValue?: unknown } | undefined;
  return p?.useValue;
}

/**
 * Los casos de uso con lo que registraría `app.module.ts` encendido, el reloj
 * que pida la prueba y, si se da, una plantilla global (solo en pruebas: en
 * producción va vacía y una campaña sin plantilla propia no sale).
 */
function montar(reloj: () => Date, plantillaGlobal = '') {
  const proveedores = proveedoresEnvioCampanas(ENCENDIDO);
  const estado = valorDe(proveedores, ESTADO_ENVIO_CAMPANAS) as EstadoEnvioCampanas;
  const registradas = valorDe(proveedores, OPCIONES_ENVIO_CAMPANAS) as OpcionesEnvioCampanas;
  assert.ok(registradas, 'encendido y configurado se registra');
  const opciones: OpcionesEnvioCampanas = { ...registradas, plantilla: plantillaGlobal, reloj, dormir: async () => undefined };
  const db = baseConTransaccion(pg);
  return new CasosCampanas(db as never, new Auditor(db as never), cifrador as never, new MensajeriaChatwoot(CONFIG_CHATWOOT as never), opciones, null, null, estado);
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
/** Cliente del segmento «no asistió», con consentimiento aceptado. Teléfono inventado. */
async function cliente(e: Escenario, nombre: string): Promise<{ id: string; telefono: string }> {
  const id = randomUUID();
  telefonos += 1;
  const telefono = `+57302${String(telefonos).padStart(7, '0')}`;
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash)
     VALUES ($1, $2, $3, 'Pérez', $4, $5)`,
    [id, e.cuentaId, nombre, telefono, `h-${telefono}`],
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
  return { id, telefono };
}

/** Plantilla aprobada en el CRM (directo a la base: así puede llevar una fecha que hoy vale) y la misma en la bandeja de Chatwoot. */
async function plantillaAprobada(e: Escenario, nombre: string, cuerpo: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, estado, meta_id, enviada_en)
     VALUES ($1, $2, $3, 'marketing', 'es', $4, $5::jsonb, 'aprobada', '990000000000777', now())`,
    [id, e.cuentaId, nombre, cuerpo, JSON.stringify(cuerpo.includes('{{1}}') ? ['Ana'] : [])],
  );
  chatwoot.plantillas.push({ name: nombre, language: 'es', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: cuerpo }] });
  return id;
}

async function campanaAprobada(c: CasosCampanas, e: Escenario, datos: { plantillaId?: string; mensaje?: string }): Promise<string> {
  const creada = await c.crear(contextoDe(e.cuentaId, e.autor), {
    nombre: 'Reagendar asesorías',
    segmento: 'no_asistio',
    mensaje: datos.mensaje ?? 'se reemplaza por el cuerpo de la plantilla',
    ...(datos.plantillaId ? { plantillaId: datos.plantillaId } : {}),
  });
  await c.preparar(contextoDe(e.cuentaId, e.autor), creada.id);
  await c.aprobar(contextoDe(e.cuentaId, e.aprobador), creada.id, { aprobar: true });
  return creada.id;
}

async function estados(campanaId: string): Promise<Map<string, { estado: string; motivo_fallo: string | null }>> {
  const r = await pg.query<{ cliente_id: string; estado: string; motivo_fallo: string | null }>(
    `SELECT cliente_id, estado, motivo_fallo FROM envios_campana WHERE campana_id = $1`,
    [campanaId],
  );
  return new Map(r.rows.map(f => [f.cliente_id, { estado: f.estado, motivo_fallo: f.motivo_fallo }]));
}

async function auditado(recursoId: string, accion: string): Promise<number> {
  return (await pg.query(`SELECT 1 FROM auditoria WHERE recurso_id = $1 AND accion = $2`, [recursoId, accion])).rows.length;
}

/** Lo que de verdad llega a Chatwoot: el texto guardado y el valor de {{1}}. */
function salidas(): { telefono: string; contenido: string; variable: string | undefined }[] {
  return chatwoot.mensajes.map(m => {
    const parametros = m.cuerpo['template_params'] as { processed_params?: { body?: Record<string, string> } } | undefined;
    return { telefono: m.telefono, contenido: String(m.cuerpo['content'] ?? ''), variable: parametros?.processed_params?.body?.['1'] };
  });
}

describe('F-18 · por el módulo de campañas no sale «Hola 1,» ni un {{n}} vacío', () => {
  it('con nombres que no son un nombre («1», un teléfono, un correo, vacío…) no se le escribe a esa persona; a las demás, con su primer nombre', async () => {
    const c = montar(() => LUNES_26);
    const e = await escenario();
    const malos = await Promise.all(['1', '1 Ana', '3001234567', 'ana@ejemplo.invalid', ' ', '😀', 'A'].map(n => cliente(e, n)));
    const ana = await cliente(e, 'ana maría');
    const bea = await cliente(e, 'BEATRIZ');
    const id = await campanaAprobada(c, e, { plantillaId: await plantillaAprobada(e, 'reagendar_f18', 'Hola {{1}}, ¿te ayudamos a reagendar tu asesoría?') });

    const resultado = await c.enviar(contextoDe(e.cuentaId, e.aprobador), id);

    assert.equal(resultado.enviados, 2);
    assert.equal(resultado.fallidos, malos.length);
    assert.deepEqual(salidas().map(s => s.telefono).sort(), [ana.telefono, bea.telefono].sort());
    for (const s of salidas()) {
      assert.equal(quedanVariables(s.contenido), false, `sale con una variable sin rellenar: ${s.contenido}`);
      assert.doesNotMatch(s.contenido, /^Hola [^\p{L}]/u, `el saludo no lleva un nombre: ${s.contenido}`);
      assert.match(s.variable ?? '', /^\p{Lu}\p{Ll}+$/u, 'el {{1}} es un primer nombre');
      assert.equal(s.contenido, `Hola ${s.variable}, ¿te ayudamos a reagendar tu asesoría?`);
    }
    assert.deepEqual(salidas().map(s => s.variable).sort(), ['Ana', 'Beatriz']);
    const filas = await estados(id);
    for (const malo of malos) assert.deepEqual(filas.get(malo.id), { estado: 'fallido', motivo_fallo: FALLO_SIN_PRIMER_NOMBRE });
  });

  it('un texto de campaña con {{1}} que el CRM no rellena (sin plantilla propia) no sale: se para sin tocar a nadie', async () => {
    // Solo en pruebas hay plantilla global (en producción va vacía): así el texto de la campaña sería el que se guarda como enviado.
    const c = montar(() => LUNES_26, 'reagendar_global');
    chatwoot.plantillas.push({ name: 'reagendar_global', language: 'es', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Hola, ¿te ayudamos?' }] });
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const id = await campanaAprobada(c, e, { mensaje: 'Hola {{1}}, ¿te ayudamos a reagendar tu asesoría?' });

    const resultado = await c.enviar(contextoDe(e.cuentaId, e.aprobador), id);

    assert.equal(resultado.enviados, 0);
    assert.deepEqual(resultado.detenidaPor, [PARADAS.plantillaNoEnviable]);
    assert.deepEqual(chatwoot.mensajes, [], 'ningún mensaje');
    assert.equal((await estados(id)).get(ana.id)?.estado, 'pendiente', 'la persona sigue pendiente: no se le escribió');
  });
});

describe('F-18 · una fecha que no cuadra no sale', () => {
  it('crear una campaña con el texto de F-18  se rechaza y dice por qué', async () => {
    const c = montar(() => LUNES_19);
    const e = await escenario();
    await assert.rejects(
      c.crear(contextoDe(e.cuentaId, e.autor), {
        nombre: 'Asesoría del fin de semana',
        segmento: 'no_asistio',
        mensaje: 'La asesoría es este viernes 25 y sábado 26. ¿Te reservo un espacio?',
      }),
      (error: unknown) =>
        error instanceof ErrorValidacion &&
        error.detalles.some(d => d.campo === 'mensaje' && /viernes 25.*es domingo/.test(d.mensaje) && /sábado 26.*es lunes/.test(d.mensaje)),
    );
  });

  it('crear la plantilla con esa fecha tampoco deja; con las fechas de esa semana, sí', () => {
    const plantilla = (cuerpo: string) => ({ nombre: 'asesoria_finde', categoria: 'marketing', idioma: 'es', cuerpo, ejemplos: ['Ana'] });
    assert.throws(
      () => leerPlantilla(plantilla(TEXTO_F18), LUNES_19),
      (error: unknown) => error instanceof ErrorValidacion && error.detalles.some(d => d.campo === 'cuerpo' && /es domingo, no viernes/.test(d.mensaje)),
    );
    assert.equal(leerPlantilla(plantilla('Hola {{1}}, la asesoría es este viernes 23 y sábado 24. ¿Te reservo un espacio?'), LUNES_19).cuerpo.length > 0, true);
  });

  it('una plantilla con una fecha que no existe no se manda a Meta, aunque esté encendido, y queda auditado', async () => {
    const e = await escenario();
    const id = randomUUID();
    await pg.query(
      `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, estado)
       VALUES ($1, $2, 'fecha_imposible', 'marketing', 'es', 'Hola {{1}}, te esperamos el lunes 31 de noviembre.', '["Ana"]'::jsonb, 'borrador')`,
      [id, e.cuentaId],
    );
    let llamadas = 0;
    const meta: ClienteMetaPlantillas = {
      crear: async (): Promise<RespuestaMeta> => {
        llamadas += 1;
        return { id: '1', status: 'PENDING' };
      },
      consultar: async (): Promise<RespuestaMeta> => ({ id: '1' }),
    };
    const db = baseConTransaccion(pg);
    const casos = new CasosPlantillasWhatsapp(db as never, new Auditor(db as never), meta, {
      MEJORAS_PLANTILLAS_META: '1',
      META_WABA_ID: '100000000000001',
      META_TOKEN_PLANTILLAS: 'token-de-prueba',
      META_GRAPH_VERSION: 'v99.0',
    });
    await assert.rejects(
      casos.enviarAMeta(contextoDe(e.cuentaId, e.aprobador), id),
      (error: unknown) => error instanceof ErrorReglaNegocio && /noviembre de \d{4} no tiene día 31/.test(error.message),
    );
    assert.equal(llamadas, 0, 'no se llamó a Meta');
    assert.equal(await auditado(id, 'plantilla_meta_fecha_incoherente'), 1);
  });

  it('una campaña aprobada con «viernes 30» sale el lunes; en noviembre ya no sale (el 30 es lunes) y no se llama a Chatwoot', async () => {
    let ahora = LUNES_26;
    const c = montar(() => ahora);
    const e = await escenario();
    const ana = await cliente(e, 'Ana');
    const bea = await cliente(e, 'Beatriz');
    const id = await campanaAprobada(c, e, {
      plantillaId: await plantillaAprobada(e, 'asesoria_viernes_30', 'Hola {{1}}, te esperamos el viernes 30 para tu asesoría.'),
    });

    ahora = MARTES_3_NOV;
    const antes = chatwoot.peticiones.length;
    await assert.rejects(
      c.enviar(contextoDe(e.cuentaId, e.aprobador), id),
      (error: unknown) => error instanceof ErrorReglaNegocio && /el 30 de noviembre de 2026 es lunes, no viernes/.test(error.message) && /No se envió a nadie/.test(error.message),
    );
    assert.equal(chatwoot.peticiones.length, antes, 'ni una llamada a Chatwoot');
    assert.equal(await auditado(id, 'campana_fecha_incoherente'), 1);
    const filas = await estados(id);
    assert.deepEqual([filas.get(ana.id)?.estado, filas.get(bea.id)?.estado], ['pendiente', 'pendiente']);

    ahora = LUNES_26;
    const resultado = await c.enviar(contextoDe(e.cuentaId, e.aprobador), id);
    assert.equal(resultado.enviados, 2, 'el la fecha cuadra y sale');
    for (const s of salidas()) assert.match(s.contenido, /^Hola (Ana|Beatriz), te esperamos el viernes 30 para tu asesoría\.$/);
  });
});
