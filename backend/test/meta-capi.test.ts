import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { MODULE_METADATA, SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../src/app.module';
import type { ConversacionChatwootLeida } from '../src/integraciones/lector-chatwoot';
import { ConsultaChatwoot } from '../src/modulos/chatwoot-app/consulta-chatwoot';
import { ReceptorWebhookChatwoot } from '../src/modulos/chatwoot-webhook/receptor-chatwoot';
import { PROVEEDORES_META_CAPI } from '../src/modulos/meta-capi';
import { CADA_MS, EjecutorMetaCapi, SalidaPaginaNegocio, resultadoPagina, type PuertoMetaCapi } from '../src/modulos/meta-capi/ejecutor-meta-capi';
import { LectorMensajesChatwoot, type PuertoMensajes } from '../src/modulos/meta-capi/mensajes-chatwoot';
import {
  ENVIAR_FECHA_CITA,
  ETIQUETA_CITA_AGENDADA,
  MAX_INTENTOS_CAPI,
  MOTIVO_APAGADO_PANEL,
  MOTIVO_LINEA_APAGADA,
  MOTIVO_LINEA_OFICIAL,
  MOTIVO_LINEA_QR,
  MOTIVO_PRUEBA_SIN_PAGINA,
  MOTIVO_RED_SIN_IA,
  MOTIVO_SIN_ANUNCIO,
  MOTIVO_SIN_LINEA,
  avisoPagina,
  encolarCitaPipeline,
  eventIdCitaPersona,
  clicDeAnuncio,
  configuracionMetaCapi,
  diaBogota,
  eventIdCita,
  modoEfectivo,
  modoMetaCapi,
  motivoNoEnviable,
  normalizarCorreo,
  normalizarTelefonoMeta,
  secretoPaginaValido,
  sinDatos,
  textoPersona,
  urlPaginaValida,
} from '../src/modulos/meta-capi/reglas-meta-capi';
import { RegistroReceptorEtiquetas } from '../src/modulos/pipeline-asesoras/acciones-etiqueta';
import { MOTIVO_NOTA_CONFIGURACION, clasificarEnvio } from '../src/modulos/meta-capi/reglas-retorno-chatwoot';
import { BaseDatos } from '../src/nucleo/base-datos';
import { SincronizadorChatwoot } from '../src/modulos/crm/sincronizador-chatwoot';
import { identidadDeContacto } from '../src/modulos/crm/telefono-normalizado';
import { Cifrador, SelladorBusqueda } from '../src/nucleo/cifrador';
import { Configuracion } from '../src/nucleo/configuracion';
import { ErrorNoEncontrado, ErrorValidacion } from '../src/nucleo/errores-http';
import { CasosAjustes, MENSAJE_TOPE_APAGADO } from '../src/modulos/ajustes/casos-ajustes';
import { AvisosMarketing } from '../src/modulos/conectores-servicios/avisos-marketing';
import { ControladorAjustes } from '../src/modulos/http/controladores';
import { Auditor } from '../src/nucleo/auditor';
import { PERMISO, PERMISOS_ACEPTADOS } from '../src/nucleo/decoradores';
import { puedeEfectivo } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * R3 F-CAPI: «cita-agendada» en Chatwoot → aviso
 * a la página del negocio (`capi.php`, modo JSON), que lo pasa a Meta
 * como `Schedule`. Contra PostgreSQL real (PGlite) y con dobles de la página y
 * de Chatwoot. NINGUNA prueba sale a la red.
 *
 * Lo que se fija:
 * - el cuerpo EXACTO que va a la página: `phone`, `phone2`, `email`, nombre,
 *   `city`, `country`, `appointment_type` y `ctwa_clid`; nunca `treatment`,
 *   `lead_id`, `appointment_date` ni `test_event_code`; el secreto aparte;
 * - el mapeo de respuestas: 200 «recibido», 401, 400, 500, 405, 3xx, 5xx, red;
 * - sin configurar: lo pendiente se queda en la cola, marcado, sin gastar intentos;
 * - prueba: no sale nada (la página no tiene modo prueba);
 * apagado, panel apagado, línea apagada y sin conversación: no sale nada;
 * - idempotencia, reintento acotado, candado por contacto y día;
 * - ni en los registros ni en la base hay datos en claro ni el secreto.
 * Todo dato es inventado: el teléfono y el correo de los ejemplos de Meta, un
 * teléfono +57 300 000 0000 de relleno y correos @ejemplo.invalid.
 */

const SECRETO = 'secretoChatwootFalsoFcapi12345';
const SECRETO_PAGINA = 'secretoPaginaInventado_Prueba_2026';
const URL_PAGINA = 'https://pagina.ejemplo.invalid/api/capi.php';
const CONTACTO_EQUIPO = 501;
const CONTACTO_CLIENTE = 777;

/** Los ejemplos de la documentación de Meta (customer-information-parameters), como datos inventados. */
const DOC = {
  correo: 'cliente_prueba@ejemplo.test',
  correoNormalizado: 'cliente_prueba@ejemplo.test',
  telefono: '+1 (650) 555-1212',
  telefonoNormalizado: '16505551212',
};

/** Lo que NUNCA va a la página. */
const NUNCA = ['treatment', 'lead_id', 'appointment_date', 'test_event_code', 'secret', 'contact_id'];

function sinProhibidos(cuerpo: Record<string, unknown>): void {
  for (const clave of NUNCA) assert.equal(clave in cuerpo, false, `el aviso no lleva ${clave}`);
}

/** Un clic de relleno (con la forma del ejemplo de Chatwoot 4.17.1). */
const CLIC = 'AfhcQdP2E4A8wWpeb1FqUzUi';

const BASE = {
  CRM_ACCIONES_ETIQUETA: 'encendido',
  CRM_CHATWOOT_WEBHOOK_SECRETO: SECRETO,
  CHATWOOT_CUENTA_ID: '1',
  CRM_ACCIONES_ETIQUETA_BANDEJAS: '4',
  CRM_META_CAPI_PAGINA_URL: URL_PAGINA,
  CRM_META_CAPI_PAGINA_SECRETO: SECRETO_PAGINA,
  CRM_META_CAPI_PRUEBA_CONTACTOS: `${CONTACTO_EQUIPO}, 502`,
} as NodeJS.ProcessEnv;
const PRUEBA = { ...BASE, CRM_META_CAPI: 'prueba' } as NodeJS.ProcessEnv;
const ENCENDIDO = { ...BASE, CRM_META_CAPI: 'encendido' } as NodeJS.ProcessEnv;
const APAGADO = { ...BASE, CRM_META_CAPI: 'apagado' } as NodeJS.ProcessEnv;

let pg: PGlite;
let cuentaId: string;
let siguienteConversacion = 3000;
let marcaChatwoot = 1_760_000_000.5;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  // (096): el interruptor del panel nace apagado; estas pruebas son de lo que pasa con él encendido. Las del
  // propio interruptor están al final (« · el interruptor del panel»).
  await pg.query(`UPDATE ajustes_cuenta SET meta_capi_activo = true WHERE cuenta_id = $1`, [cuentaId]);
  // (161): y la línea 4 con «Enviar citas a Meta» activo (toda línea nace apagada). Las pruebas de las tres capas
  // y de las líneas por QR están en `meta-lineas.test.ts`.
  await pg.query(`INSERT INTO meta_capi_lineas (cuenta_id, bandeja_id, activo) VALUES ($1, 4, true)`, [cuentaId]);
});

after(async () => {
  await pg.close();
});

afterEach(async () => {
  mock.restoreAll();
  await pg.query(`UPDATE meta_capi_envios SET estado = 'omitido', terminado_en = now(), ultimo_error = 'fin de la prueba' WHERE estado = 'pendiente'`);
  // El candado por contacto y día (051) no pasa de una prueba a otra: todas usan el contacto del equipo hoy.
  await pg.query(`UPDATE meta_capi_envios SET chatwoot_contacto_id = NULL, dia_bogota = NULL`);
});

const db = () => baseConTransaccion(pg);
const receptor = () => new ReceptorWebhookChatwoot(db() as never, new RegistroReceptorEtiquetas());

interface ContactoDoble {
  id: number;
  phone_number: string | null;
  email: string | null;
  name: string;
  additional_attributes?: { city?: string; country_code?: string };
}

/** Doble de Chatwoot: la conversación con su contacto (lo que da `GET /conversations/:id` en 4.17.1). */
class ChatwootDoble {
  readonly contactos = new Map<number, ContactoDoble>();
  /** las conversaciones que NO llegaron por un anuncio. Las demás traen `anuncio_id` (las pruebas de siempre). */
  readonly sinAnuncio = new Set<number>();
  llamadas = 0;
  falla: Error | null = null;
  async conversacion(id: number): Promise<ConversacionChatwootLeida> {
    this.llamadas += 1;
    if (this.falla) throw this.falla;
    const contacto = this.contactos.get(id);
    if (!contacto) throw new ErrorNoEncontrado('Esa conversación no existe en Chatwoot.');
    const custom_attributes = this.sinAnuncio.has(id) ? {} : { anuncio: 'Anuncio [EJEMPLO]', anuncio_id: ANUNCIO_ID };
    return { id, inbox_id: 4, status: 'open', created_at: 1_760_000_000, custom_attributes, meta: { sender: contacto } } as ConversacionChatwootLeida;
  }
}

/** Un id de anuncio de relleno (dígitos, como los de Meta). */
const ANUNCIO_ID = '120200000000000001';

interface LlamadaPagina {
  url: string;
  secreto: string;
  cuerpo: Record<string, string>;
  crudo: string;
}

/** Doble de la página del negocio: guarda lo que recibe y contesta lo que se le diga (por defecto, 200 «recibido»). */
class PaginaDoble implements PuertoMetaCapi {
  readonly llamadas: LlamadaPagina[] = [];
  respuestas: ({ estado: number; respuesta: unknown } | Error)[] = [];
  async enviar(datos: { url: string; secreto: string; cuerpo: Record<string, string>; tiempoMs: number }) {
    this.llamadas.push({ url: datos.url, secreto: datos.secreto, cuerpo: { ...datos.cuerpo }, crudo: JSON.stringify(datos.cuerpo) });
    const r = this.respuestas.shift() ?? { estado: 200, respuesta: { ok: true, recibido: true } };
    if (r instanceof Error) throw r;
    return r;
  }
}

/** Doble de los mensajes de Chatwoot (`GET /conversations/:id/messages?after=0`). */
class MensajesDoble implements PuertoMensajes {
  readonly porConversacion = new Map<number, unknown[]>();
  readonly llamadas: number[] = [];
  falla: Error | null = null;
  async primerosMensajes(conversacionId: number): Promise<unknown[]> {
    this.llamadas.push(conversacionId);
    if (this.falla) throw this.falla;
    return this.porConversacion.get(conversacionId) ?? [];
  }
}

/** Un mensaje como lo devuelve la API de Chatwoot 4.17.1 (`_message.json.jbuilder`); el referral, con la forma de su spec. */
function mensajeChatwoot(id: number, o: { tipo?: number | string; privado?: boolean; clic?: string | null } = {}) {
  return {
    id,
    content: 'Mensaje [EJEMPLO]',
    message_type: o.tipo ?? 0,
    private: o.privado ?? false,
    content_attributes: o.clic
      ? { referral: { source_url: 'https://fb.me/EJEMPLO', source_id: '52558118838064', source_type: 'ad', headline: 'Anuncio [EJEMPLO]', ctwa_clid: o.clic } }
      : {},
    created_at: 1_760_000_000 + id,
  };
}

function escenario() {
  const chatwoot = new ChatwootDoble();
  const meta = new PaginaDoble();
  const mensajes = new MensajesDoble();
  const ejecutor = new EjecutorMetaCapi(db() as never, { modoProceso: 'api' } as never, chatwoot, meta, mensajes);
  return { chatwoot, meta, mensajes, ejecutor };
}

/** Un `conversation_updated` como el de Chatwoot 4.17.1, con el contacto (que el receptor NO guarda). */
function cuerpoChatwoot(o: { conversacion: number; antes?: string[]; despues?: string[]; actualizado?: number }): string {
  marcaChatwoot += 1;
  const despues = o.despues ?? [ETIQUETA_CITA_AGENDADA];
  return JSON.stringify({
    id: o.conversacion,
    inbox_id: 4,
    messages: [{ id: 9001, content: 'Mensaje [EJEMPLO] que no se guarda', message_type: 0 }],
    labels: despues,
    meta: { sender: { id: CONTACTO_EQUIPO, name: 'Contacto [EJEMPLO]', email: 'contacto@ejemplo.invalid', phone_number: null } },
    status: 'open',
    account: { id: 1, name: 'Negocio [EJEMPLO]' },
    updated_at: o.actualizado ?? marcaChatwoot,
    event: 'conversation_updated',
    changed_attributes: [{ label_list: { previous_value: o.antes ?? [], current_value: despues } }],
  });
}

const segundos = (fecha: Date) => String(Math.floor(fecha.getTime() / 1000));
const firmar = (cuerpo: string, marca: string) => `sha256=${createHmac('sha256', SECRETO).update(`${marca}.${cuerpo}`).digest('hex')}`;

function entregar(cuerpo: string, entorno: NodeJS.ProcessEnv, ahora = new Date(), entrega: string = randomUUID()) {
  const marca = segundos(ahora);
  return receptor().recibir({ cuerpoCrudo: cuerpo, marca, firma: firmar(cuerpo, marca), entrega }, ahora, entorno);
}

interface FilaEnvio {
  id: string;
  estado: string;
  modo: string;
  action_source: string | null;
  chatwoot_contacto_id: number | null;
  dia_bogota: string | null;
  event_id: string;
  intentos: number;
  con_codigo_prueba: boolean | null;
  campos_enviados: string[] | string;
  codigo_http: number | null;
  eventos_recibidos: number | null;
  fbtrace_id: string | null;
  ultimo_error: string | null;
}

async function envios(conversacion: number): Promise<FilaEnvio[]> {
  const r = await pg.query<FilaEnvio>(`SELECT * FROM meta_capi_envios WHERE chatwoot_conversacion_id = $1 ORDER BY creado_en, id`, [conversacion]);
  return r.rows;
}

/** `varchar[]` de PostgreSQL: un arreglo o su texto `{a,b}`. */
const campos = (v: string[] | string) => (Array.isArray(v) ? v : v.replace(/^\{|\}$/g, '').split(',').filter(Boolean));

const minutos = (fecha: Date, n: number) => new Date(fecha.getTime() + n * 60_000);

/** Una conversación nueva con su contacto en el doble, y la etiqueta añadida por el receptor. */
async function citaAgendada(
  e: ReturnType<typeof escenario>,
  entorno: NodeJS.ProcessEnv,
  contacto: Partial<ContactoDoble> = {},
  ahora = new Date(),
) {
  const conversacion = siguienteConversacion++;
  e.chatwoot.contactos.set(conversacion, {
    id: contacto.id ?? CONTACTO_EQUIPO,
    phone_number: contacto.phone_number === undefined ? DOC.telefono : contacto.phone_number,
    email: contacto.email === undefined ? DOC.correo : contacto.email,
    name: contacto.name ?? 'Nombre Apellido [EJEMPLO]',
    ...(contacto.additional_attributes ? { additional_attributes: contacto.additional_attributes } : {}),
  });
  const r = await entregar(cuerpoChatwoot({ conversacion }), entorno, ahora);
  return { conversacion, r, ahora };
}

//*****************************************************************//
//**** El aviso a la página y sus reglas ****//
//*****************************************************************//

describe('el aviso a la página del negocio (reglas)', () => {
  it('normaliza el correo y el teléfono (para saber si hay con qué identificar a la persona)', () => {
    assert.equal(normalizarCorreo(`  ${DOC.correo} `), DOC.correoNormalizado);
    assert.equal(normalizarCorreo('no es un correo'), null);
    assert.equal(normalizarTelefonoMeta(DOC.telefono), DOC.telefonoNormalizado);
    assert.equal(normalizarTelefonoMeta('300 000 0000'), '573000000000');
    for (const malo of ['abc', '', '12', null, undefined, 573000000000]) assert.equal(normalizarTelefonoMeta(malo), null, String(malo));
  });

  it('el cuerpo exacto: en claro, sin hash; nombre de la ficha por separado; país por defecto CO; nunca treatment, lead_id, fecha ni código de prueba', () => {
    const aviso = avisoPagina({
      telefono: '+57 300 000 0000',
      telefono2: '3000000001',
      correo: ' Valentina.Prueba@Ejemplo.invalid ',
      nombres: 'Valentina',
      apellido: 'Inventada',
      nombreCompleto: 'Vale WhatsApp',
      ciudad: 'zona del negocio',
      inicioCita: new Date('2026-11-20T15:00:00Z'),
      ctwaClid: CLIC,
    });
    assert.deepEqual(aviso, {
      cuerpo: {
        phone: '+573000000000',
        phone2: '+573000000001',
        email: 'valentina.prueba@ejemplo.invalid',
        first_name: 'Valentina',
        last_name: 'Inventada',
        city: 'zona del negocio',
        country: 'CO',
        appointment_type: 'asesoria',
        ctwa_clid: CLIC,
      },
      campos: ['ph', 'em', 'fn', 'ln', 'ct', 'country', 'external_id', 'ctwa_clid'],
    });
    sinProhibidos(aviso!.cuerpo);
    assert.equal(ENVIAR_FECHA_CITA, false, 'sin appointment_date: la clave de la página es schedule_<teléfono>, como otras herramientas');
    // Si algún día se enciende la fecha, va en AAAA-MM-DD del negocio.
    assert.equal(avisoPagina({ telefono: '+57 300 000 0000', correo: null, inicioCita: new Date('2026-11-21T03:00:00Z') }, true)!.cuerpo['appointment_date'], '2026-11-20');
  });

  it('sin nombres en la ficha, full_name del contacto de Chatwoot; con un solo dato de la ficha, full_name; un seudónimo o un número no salen', () => {
    assert.deepEqual(avisoPagina({ telefono: DOC.telefono, correo: null, nombreCompleto: 'María José Pérez', pais: 'mx' })!.cuerpo, {
      phone: `+${DOC.telefonoNormalizado}`,
      full_name: 'María José Pérez',
      country: 'MX',
      appointment_type: 'asesoria',
    });
    assert.equal(avisoPagina({ telefono: DOC.telefono, correo: null, nombres: 'Valentina', nombreCompleto: 'Otro Nombre' })!.cuerpo['full_name'], 'Valentina');
    for (const raro of ['[NOMBRE_1] [NOMBRE_2]', 'Contacto [EJEMPLO]', '{nombre}', '+57 300 000 0000', '', '   ']) {
      const cuerpo = avisoPagina({ telefono: DOC.telefono, correo: null, nombreCompleto: raro, ciudad: raro })!.cuerpo;
      assert.equal('full_name' in cuerpo, false, raro);
      assert.equal('city' in cuerpo, false, raro);
    }
    assert.equal(textoPersona('[NOMBRE_1]'), null);
    // El mismo número en Chatwoot y en la ficha no se manda dos veces.
    assert.equal('phone2' in avisoPagina({ telefono: '3000000000', telefono2: '+57 300 000 0000', correo: null })!.cuerpo, false);
    // Sin teléfono ni correo válidos: no hay aviso.
    assert.equal(avisoPagina({ telefono: null, correo: 'malo', nombreCompleto: 'Valentina Inventada' }), null);
    // Solo el correo: sin phone.
    assert.deepEqual(Object.keys(avisoPagina({ telefono: null, correo: DOC.correo })!.cuerpo), ['email', 'country', 'appointment_type']);
  });

  it('la marca de la cola (event_id, se queda en el CRM) es estable: cuenta, conversación y día del negocio', () => {
    assert.equal(diaBogota(new Date('2026-10-27T03:00:00Z')), '20261026');
    assert.equal(eventIdCita(1, 42, new Date('2026-10-27T03:00:00Z')), 'cita-agendada-cw1-c42-20261026');
    assert.equal(eventIdCita(1, 42, new Date('2026-10-26T13:00:00Z')), eventIdCita(1, 42, new Date('2026-10-27T04:59:00Z')));
    assert.notEqual(eventIdCita(1, 42, new Date('2026-10-26T13:00:00Z')), eventIdCita(1, 42, new Date('2026-10-27T05:00:00Z')));
  });

  it('el interruptor: solo «prueba» y «encendido» hacen algo; con la página, «prueba» no envía (no hay modo prueba)', () => {
    for (const valor of [undefined, '', 'apagado', '1', 'si', 'ENCENDIDO ya', 'pruebas', 'on']) {
      assert.equal(modoMetaCapi({ CRM_META_CAPI: valor } as NodeJS.ProcessEnv), 'apagado', String(valor));
    }
    assert.equal(modoMetaCapi({ CRM_META_CAPI: ' Prueba ' } as NodeJS.ProcessEnv), 'prueba');
    assert.equal(modoMetaCapi({ CRM_META_CAPI: 'encendido' } as NodeJS.ProcessEnv), 'encendido');
    assert.equal(modoEfectivo('prueba', 'encendido'), 'prueba');
    assert.equal(modoEfectivo('encendido', 'apagado'), 'apagado');
    assert.equal(motivoNoEnviable('encendido'), null);
    assert.equal(motivoNoEnviable('prueba'), MOTIVO_PRUEBA_SIN_PAGINA);
    assert.match(motivoNoEnviable('apagado') ?? '', /apagado/);
  });

  it('configuración: la dirección (HTTPS; HTTP solo local) y el secreto; el motivo nunca trae el secreto', () => {
    assert.deepEqual(configuracionMetaCapi({} as NodeJS.ProcessEnv).faltan, ['CRM_META_CAPI_PAGINA_URL', 'CRM_META_CAPI_PAGINA_SECRETO']);
    assert.deepEqual(configuracionMetaCapi(BASE).config, { url: URL_PAGINA, secreto: SECRETO_PAGINA });
    for (const url of [URL_PAGINA, 'https://pagina.ejemplo.invalid/api/capi.php', 'http://127.0.0.1:8099/capi.php', 'http://localhost:8099/x.php']) {
      assert.equal(urlPaginaValida(url), true, url);
    }
    for (const url of ['http://pagina.ejemplo.invalid/api/capi.php', 'ftp://x', 'no es url', '', 'https://u:p@x.invalid/a', 'https://x.invalid/a#b']) {
      assert.equal(urlPaginaValida(url), false, url);
    }
    for (const malo of ['corto', 'CAMBIAR_POR_SECRET', 'con espacios dentro de un secreto largo', '']) assert.equal(secretoPaginaValido(malo), false, malo);
    assert.equal(secretoPaginaValido(SECRETO_PAGINA), true);
    const faltan = configuracionMetaCapi({ ...BASE, CRM_META_CAPI_PAGINA_SECRETO: 'corto' } as NodeJS.ProcessEnv);
    assert.deepEqual(faltan.faltan, ['CRM_META_CAPI_PAGINA_SECRETO']);
    assert.equal(JSON.stringify(faltan).includes('corto'), false);
  });

  it('sinDatos quita el secreto, el campo secret, correos y teléfonos de un mensaje', () => {
    const sucio = `fallo {"secret":"${SECRETO_PAGINA}"} ${SECRETO_PAGINA} de ${DOC.correo} al ${DOC.telefono} (${DOC.telefonoNormalizado})`;
    const limpio = sinDatos(sucio, [SECRETO_PAGINA]);
    for (const dato of [SECRETO_PAGINA, DOC.correo, DOC.telefono, DOC.telefonoNormalizado]) assert.equal(limpio.includes(dato), false, dato);
    assert.equal(sinDatos('{"secret":"otro-que-no-se-conoce"}'), '{"secret":"[oculto]"}');
  });

  it('el clic del anuncio: el ctwa_clid del primer mensaje ENTRANTE que lo trae; ni salientes, ni privados, ni formas raras', () => {
    const mensajes = [
      mensajeChatwoot(14, { clic: 'SegundoClicDeOtroAnuncio' }),
      mensajeChatwoot(10, { tipo: 1, clic: 'SalienteNoCuenta123' }),
      mensajeChatwoot(11, { privado: true, clic: 'PrivadoNoCuenta123' }),
      mensajeChatwoot(12),
      mensajeChatwoot(13, { clic: CLIC }),
    ];
    assert.equal(clicDeAnuncio(mensajes), CLIC, 'ordena por id y toma el primero entrante con clic');
    assert.equal(clicDeAnuncio([mensajeChatwoot(1, { tipo: 'incoming', clic: CLIC })]), CLIC, 'los webhooks dicen «incoming»');
    assert.equal(clicDeAnuncio([mensajeChatwoot(1, { clic: 'con espacios dentro' }), mensajeChatwoot(2, { clic: '<script>' })]), null);
    assert.equal(clicDeAnuncio([mensajeChatwoot(1)]), null);
    assert.equal(clicDeAnuncio({ payload: [] }), null);
  });

  it('las respuestas de la página: 200 «recibido»; 401, 400, 500 de la página, 405 y 3xx son configuración (definitivos); 5xx del hosting, 429 se reintentan', () => {
    assert.deepEqual(resultadoPagina(200, { ok: true, recibido: true }), { tipo: 'recibido' });
    const casos: [number, unknown, boolean, RegExp][] = [
      [200, { ok: false, modo: 'json' }, true, /^Configuración de la página: .*sin decir «recibido»/],
      [200, null, true, /sin decir «recibido»/],
      [401, { ok: false, modo: 'json', error: 'No autorizado (secret no coincide)' }, true, /^Configuración de la página: .*secreto compartido \(HTTP 401\)/],
      [400, { ok: false, error: 'Body no reconocido' }, true, /^Configuración de la página: .*HTTP 400/],
      [500, { ok: false, error: 'Falta configurar shared_secret en capi.php' }, true, /^Configuración de la página: .*HTTP 500/],
      [405, { ok: false, error: 'Usa POST' }, true, /^Configuración de la página: .*HTTP 405/],
      [301, null, true, /^Configuración de la página: la dirección redirige/],
      [404, null, true, /respondió 404: no se reintenta/],
      [500, null, false, /respondió 500: se reintenta/],
      [502, null, false, /respondió 502: se reintenta/],
      [503, null, false, /respondió 503: se reintenta/],
      [429, null, false, /respondió 429: se reintenta/],
    ];
    for (const [estado, respuesta, definitivo, texto] of casos) {
      const r = resultadoPagina(estado, respuesta);
      assert.equal(r.tipo, 'error', `${estado}`);
      if (r.tipo !== 'error') continue;
      assert.equal(r.definitivo, definitivo, `${estado} ${JSON.stringify(respuesta)}`);
      assert.match(r.mensaje, texto);
    }
  });
});

//*****************************************************************//
//****  Receptor (035): encolar solo con el interruptor         ****//
//*****************************************************************//

describe('F-CAPI · receptor de etiquetas', () => {
  it('apagado (por defecto, vacío o cualquier otro valor): no se encola nada y las reglas siguen como antes', async () => {
    const e = escenario();
    for (const valor of [undefined, '', 'apagado', 'si']) {
      const entorno = { ...BASE, CRM_META_CAPI: valor, CRM_PIPELINE_ACCIONES: 'encendido' } as NodeJS.ProcessEnv;
      const { conversacion, r } = await citaAgendada(e, entorno);
      assert.equal(r.procesado, true, String(valor));
      assert.equal('metaCapi' in r, false, 'apagado, la respuesta es la de antes');
      assert.deepEqual(await envios(conversacion), [], String(valor));
    }
    // Sin CRM_PIPELINE_ACCIONES y con Meta apagado: 200 y nada, como antes de F-CAPI.
    const { conversacion, r } = await citaAgendada(e, APAGADO);
    assert.deepEqual([r.procesado, r.motivo], [false, 'CRM_PIPELINE_ACCIONES apagado: no se encola nada.']);
    assert.deepEqual(await envios(conversacion), []);
  });

  it('CRM_ACCIONES_ETIQUETA apagado manda también sobre Meta: el receptor no procesa nada', async () => {
    const e = escenario();
    const { conversacion, r } = await citaAgendada(e, { ...PRUEBA, CRM_ACCIONES_ETIQUETA: 'apagado' } as NodeJS.ProcessEnv);
    assert.equal(r.procesado, false);
    assert.deepEqual(await envios(conversacion), []);
  });

  it('prueba (sin CRM_PIPELINE_ACCIONES): añadir cita-agendada encola UN envío con su event_id; otra etiqueta o quitarla, no', async () => {
    const e = escenario();
    const ahora = new Date('2026-10-26T15:00:00Z');
    const { conversacion, r } = await citaAgendada(e, PRUEBA, {}, ahora);
    assert.deepEqual([r.procesado, r.encoladas, r.metaCapi], [true, 0, 1]);
    const filas = await envios(conversacion);
    assert.equal(filas.length, 1);
    assert.deepEqual([filas[0]!.estado, filas[0]!.modo, filas[0]!.event_id], ['pendiente', 'prueba', `cita-agendada-cw1-c${conversacion}-20261026`]);

    const otra = siguienteConversacion++;
    await entregar(cuerpoChatwoot({ conversacion: otra, despues: ['asesoria'] }), PRUEBA, ahora);
    await entregar(cuerpoChatwoot({ conversacion: otra, antes: [ETIQUETA_CITA_AGENDADA], despues: [] }), PRUEBA, ahora);
    assert.deepEqual(await envios(otra), []);
    assert.equal(e.meta.llamadas.length, 0, 'el receptor nunca llama a Meta');
  });

  it('idempotente: la misma entrega dos veces, o quitar y volver a poner la etiqueta el mismo día, es un solo envío; otro día, otro', async () => {
    const ahora = new Date('2026-10-26T15:00:00Z');
    const conversacion = siguienteConversacion++;
    const cuerpo = cuerpoChatwoot({ conversacion });
    const entrega = randomUUID();
    await entregar(cuerpo, PRUEBA, ahora, entrega);
    const repetida = await entregar(cuerpo, PRUEBA, ahora, entrega);
    assert.equal(repetida.duplicado, true);
    await entregar(cuerpoChatwoot({ conversacion, antes: [ETIQUETA_CITA_AGENDADA], despues: [] }), PRUEBA, minutos(ahora, 1));
    const otraVez = await entregar(cuerpoChatwoot({ conversacion }), PRUEBA, minutos(ahora, 2));
    assert.deepEqual([otraVez.procesado, otraVez.metaCapi], [true, 0]);
    assert.equal((await envios(conversacion)).length, 1);
    const otroDia = await entregar(cuerpoChatwoot({ conversacion }), PRUEBA, new Date('2026-10-28T15:00:00Z'));
    assert.equal(otroDia.metaCapi, 1);
    assert.deepEqual((await envios(conversacion)).map(f => f.event_id), [`cita-agendada-cw1-c${conversacion}-20261026`, `cita-agendada-cw1-c${conversacion}-20261028`]);
  });

  it('el receptor no guarda el contacto: ni en el evento ni en el envío', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, PRUEBA);
    const ev = await pg.query(`SELECT * FROM chatwoot_eventos_etiqueta WHERE chatwoot_conversacion_id = $1`, [conversacion]);
    const fila = JSON.stringify([ev.rows, await envios(conversacion)]);
    for (const dato of ['contacto@ejemplo.invalid', 'Contacto [EJEMPLO]', 'Mensaje [EJEMPLO]']) assert.equal(fila.includes(dato), false, dato);
  });
});

//*****************************************************************//
//****  Ejecutor: lo que sale (y lo que no) hacia la página      ****//
//*****************************************************************//

describe('ejecutor hacia la página del negocio', () => {
  it('apagado: no llama a la página ni a Chatwoot y lo pendiente queda omitido', async () => {
    const e = escenario();
    const { conversacion, ahora } = await citaAgendada(e, ENCENDIDO);
    for (const entorno of [APAGADO, { ...BASE } as NodeJS.ProcessEnv, { ...BASE, CRM_META_CAPI: 'on' } as NodeJS.ProcessEnv]) {
      const r = await e.ejecutor.ejecutar(minutos(ahora, 1), entorno);
      assert.equal(r.estado, 'apagado');
    }
    assert.equal(e.meta.llamadas.length, 0);
    assert.equal(e.chatwoot.llamadas, 0);
    const [fila] = await envios(conversacion);
    assert.deepEqual([fila!.estado, fila!.ultimo_error], ['omitido', 'CRM_META_CAPI apagado: no se envió.']);
    await e.ejecutor.ejecutar(minutos(ahora, 2), ENCENDIDO);
    assert.equal(e.meta.llamadas.length, 0, 'volver a encender no saca lo viejo');
  });

  it('encendido: POST a la dirección configurada con el secreto aparte y el cuerpo exacto, sin treatment, lead_id, fecha ni código de prueba', async () => {
    const e = escenario();
    const conversacion = siguienteConversacion;
    e.mensajes.porConversacion.set(conversacion, [mensajeChatwoot(1, { clic: CLIC })]);
    const { ahora } = await citaAgendada(e, ENCENDIDO, {
      id: CONTACTO_CLIENTE,
      phone_number: '+57 300 000 0000',
      email: 'valentina.prueba@ejemplo.invalid',
      name: 'Valentina Inventada Prueba',
      additional_attributes: { city: 'Medellín' },
    });
    const r = await e.ejecutor.ejecutar(minutos(ahora, 1), ENCENDIDO);
    assert.deepEqual([r.enviados, r.omitidos, r.fallidos], [1, 0, 0]);
    assert.equal(e.meta.llamadas.length, 1);
    const llamada = e.meta.llamadas[0]!;
    assert.deepEqual([llamada.url, llamada.secreto], [URL_PAGINA, SECRETO_PAGINA]);
    assert.deepEqual(llamada.cuerpo, {
      phone: '+573000000000',
      email: 'valentina.prueba@ejemplo.invalid',
      full_name: 'Valentina Inventada Prueba',
      city: 'Medellín',
      country: 'CO',
      appointment_type: 'asesoria',
      ctwa_clid: CLIC,
    });
    sinProhibidos(llamada.cuerpo);
    assert.deepEqual(e.mensajes.llamadas, [conversacion], 'lee los primeros mensajes para el clic del anuncio');
    const [fila] = await envios(conversacion);
    assert.deepEqual(
      [fila!.estado, fila!.modo, fila!.con_codigo_prueba, campos(fila!.campos_enviados), fila!.action_source, fila!.codigo_http, fila!.eventos_recibidos, fila!.fbtrace_id],
      ['enviado', 'encendido', false, ['ph', 'em', 'fn', 'ln', 'ct', 'country', 'external_id', 'ctwa_clid'], 'chat', 200, null, null],
    );
    assert.deepEqual([Number(fila!.chatwoot_contacto_id), fila!.dia_bogota], [CONTACTO_CLIENTE, diaBogota(ahora)]);
    // En Chatwoot: capi_ok = «entregado a la página del negocio».
    assert.deepEqual(clasificarEnvio(fila as never), { resultado: 'ok', motivo: null });
  });

  it('prueba: no sale nada (la página no tiene modo prueba) y no deja etiqueta ni nota', async () => {
    const e = escenario();
    const { conversacion, ahora } = await citaAgendada(e, PRUEBA);
    const r = await e.ejecutor.ejecutar(minutos(ahora, 1), PRUEBA);
    assert.deepEqual([r.enviados, r.omitidos], [0, 1]);
    assert.equal(e.meta.llamadas.length, 0);
    const [fila] = await envios(conversacion);
    assert.deepEqual([fila!.estado, fila!.ultimo_error], ['omitido', MOTIVO_PRUEBA_SIN_PAGINA]);
    assert.equal(clasificarEnvio(fila as never), null);
    // Encolado en prueba y encendido después: sigue sin salir (el menor de los dos modos).
    const otra = await citaAgendada(e, PRUEBA, { id: 502 }, minutos(ahora, 2));
    await e.ejecutor.ejecutar(minutos(ahora, 3), ENCENDIDO);
    assert.equal(e.meta.llamadas.length, 0);
    assert.equal((await envios(otra.conversacion))[0]!.estado, 'omitido');
  });

  it('sin configurar: no llama, lo pendiente se queda en la cola marcado «Sin configurar» y sin gastar intentos; al configurar, sale', async () => {
    const lineas: string[] = [];
    mock.method(Logger.prototype, 'warn', (...args: unknown[]) => {
      lineas.push(args.map(String).join(' '));
    });
    const e = escenario();
    const sinSecreto = { ...ENCENDIDO, CRM_META_CAPI_PAGINA_SECRETO: '' } as NodeJS.ProcessEnv;
    const sinNada = { ...ENCENDIDO, CRM_META_CAPI_PAGINA_SECRETO: '', CRM_META_CAPI_PAGINA_URL: '' } as NodeJS.ProcessEnv;
    const { conversacion, ahora } = await citaAgendada(e, sinSecreto);
    const r = await e.ejecutor.ejecutar(minutos(ahora, 1), sinSecreto);
    assert.equal(r.estado, 'sin_configurar');
    await e.ejecutor.ejecutar(minutos(ahora, 2), sinSecreto);
    await e.ejecutor.ejecutar(minutos(ahora, 3), sinNada);
    assert.equal(e.meta.llamadas.length, 0);
    assert.equal(e.chatwoot.llamadas, 0);
    const [fila] = await envios(conversacion);
    assert.deepEqual(
      [fila!.estado, fila!.intentos, fila!.ultimo_error],
      ['pendiente', 0, 'Sin configurar: falta CRM_META_CAPI_PAGINA_URL, CRM_META_CAPI_PAGINA_SECRETO; el envío espera en la cola.'],
    );
    assert.equal(lineas.filter(l => l.includes('Sin configurar')).length, 2, 'se avisa al cambiar el motivo, no en cada vuelta');
    assert.equal(lineas.join('\n').includes(SECRETO_PAGINA), false);
    const ya = await e.ejecutor.ejecutar(minutos(ahora, 4), ENCENDIDO);
    assert.equal(ya.enviados, 1);
    assert.equal((await envios(conversacion))[0]!.estado, 'enviado');
  });

  it('idempotente: dos vueltas no envían dos veces; un envío terminado no vuelve a salir', async () => {
    const e = escenario();
    const { conversacion, ahora } = await citaAgendada(e, ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(ahora, 1), ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(ahora, 30), ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(ahora, 60), ENCENDIDO);
    assert.equal(e.meta.llamadas.length, 1);
    const otra = await citaAgendada(e, ENCENDIDO, { id: 502 });
    const [a, b] = await Promise.all([e.ejecutor.ejecutar(minutos(otra.ahora, 1), ENCENDIDO), e.ejecutor.ejecutar(minutos(otra.ahora, 1), ENCENDIDO)]);
    assert.deepEqual([a.estado, b.estado].sort(), ['en_curso', 'hecha']);
    assert.equal(e.meta.llamadas.length, 2);
    assert.equal((await envios(conversacion)).length, 1);
  });

  it('reintento acotado: 5xx del hosting, red y 429 se reintentan con espera creciente; al quinto, fallido', async () => {
    const e = escenario();
    e.meta.respuestas = [
      { estado: 500, respuesta: null },
      new Error('La página del negocio no respondió (red o más de 15 s).'),
      { estado: 429, respuesta: null },
      { estado: 503, respuesta: null },
      { estado: 502, respuesta: null },
      { estado: 200, respuesta: { ok: true, recibido: true } },
    ];
    const { conversacion, ahora } = await citaAgendada(e, ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(ahora, 1), ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(ahora, 1.2), ENCENDIDO);
    assert.equal(e.meta.llamadas.length, 1, 'antes de la espera no se reintenta');
    const esperas: number[] = [];
    for (let i = 2; i <= 12; i++) {
      await e.ejecutor.ejecutar(minutos(ahora, i * 10), ENCENDIDO);
      const p = await pg.query<{ s: number }>(`SELECT extract(epoch FROM proximo_intento_en - actualizado_en)::int AS s FROM meta_capi_envios WHERE chatwoot_conversacion_id = $1 AND estado = 'pendiente'`, [conversacion]);
      if (p.rows[0]) esperas.push(Number(p.rows[0].s));
    }
    assert.deepEqual(esperas, [60, 120, 240], 'espera creciente: 30 s, 1, 2, 4 min');
    assert.equal(e.meta.llamadas.length, MAX_INTENTOS_CAPI);
    const [fila] = await envios(conversacion);
    assert.deepEqual([fila!.estado, fila!.intentos, fila!.codigo_http], ['fallido', MAX_INTENTOS_CAPI, 502]);
    assert.match(fila!.ultimo_error ?? '', /La página del negocio respondió 502/);
    assert.match(clasificarEnvio(fila as never)?.motivo ?? '', /la página del negocio no respondió bien tras 5 intentos \(última respuesta HTTP 502\)/);
  });

  it('401, 400 y 500 de la página son configuración: un intento, fallido, y en Chatwoot «la conexión … no está configurada»', async () => {
    for (const [estado, respuesta] of [
      [401, { ok: false, modo: 'json', error: 'No autorizado (secret no coincide)', campos_recibidos: ['secret'] }],
      [400, { ok: false, error: 'Body no reconocido (ni webhook ni JSON)' }],
      [500, { ok: false, error: 'Falta configurar shared_secret en capi.php' }],
    ] as const) {
      const e = escenario();
      e.meta.respuestas = [{ estado, respuesta }];
      const { conversacion, ahora } = await citaAgendada(e, ENCENDIDO);
      await e.ejecutor.ejecutar(minutos(ahora, 1), ENCENDIDO);
      await e.ejecutor.ejecutar(minutos(ahora, 60), ENCENDIDO);
      assert.equal(e.meta.llamadas.length, 1, `${estado}: no se reintenta`);
      const [fila] = await envios(conversacion);
      assert.deepEqual([fila!.estado, fila!.intentos, fila!.codigo_http], ['fallido', 1, estado]);
      assert.match(fila!.ultimo_error ?? '', /^Configuración de la página: /);
      assert.deepEqual(clasificarEnvio(fila as never), { resultado: 'error', motivo: MOTIVO_NOTA_CONFIGURACION });
    }
  });

  it('Chatwoot caído se reintenta; la conversación borrada, o sin teléfono ni correo, se omite; más de 7 días, también', async () => {
    const e = escenario();
    const caida = await citaAgendada(e, ENCENDIDO);
    e.chatwoot.falla = new Error('Chatwoot respondió 503 al consultar la conversación.');
    await e.ejecutor.ejecutar(minutos(caida.ahora, 1), ENCENDIDO);
    assert.equal((await envios(caida.conversacion))[0]!.estado, 'pendiente');
    e.chatwoot.falla = null;
    await e.ejecutor.ejecutar(minutos(caida.ahora, 10), ENCENDIDO);
    assert.equal((await envios(caida.conversacion))[0]!.estado, 'enviado');

    const borrada = await citaAgendada(e, ENCENDIDO, { id: 502 });
    e.chatwoot.contactos.delete(borrada.conversacion);
    const sinDatosContacto = await citaAgendada(e, ENCENDIDO, { id: 503, phone_number: null, email: 'no-es-correo' });
    await e.ejecutor.ejecutar(minutos(borrada.ahora, 1), ENCENDIDO);
    assert.deepEqual((await envios(borrada.conversacion)).map(f => [f.estado, f.ultimo_error]), [['omitido', 'La conversación ya no existe en Chatwoot.']]);
    assert.equal((await envios(sinDatosContacto.conversacion))[0]!.estado, 'omitido');

    const vieja = await citaAgendada(e, ENCENDIDO, { id: 504 }, new Date(Date.now() - 8 * 24 * 60 * 60_000));
    await e.ejecutor.ejecutar(new Date(), ENCENDIDO);
    assert.match((await envios(vieja.conversacion))[0]!.ultimo_error ?? '', /más de 7 días/);
    assert.equal(e.meta.llamadas.length, 1);
  });

  it('la ficha del CRM: nombres y apellido reales (first_name y last_name), el celular si Chatwoot no tiene número, y phone2 si es otro', async () => {
    const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
    const sellador = new SelladorBusqueda({ hmacClave: randomBytes(32) } as never);
    const chatwoot = new ChatwootDoble();
    const meta = new PaginaDoble();
    const e = { chatwoot, meta, mensajes: new MensajesDoble(), ejecutor: new EjecutorMetaCapi(db() as never, { modoProceso: 'api' } as never, chatwoot, meta, new MensajesDoble(), cifrador, sellador) };
    // Un contacto con usuario de WhatsApp y sin número: el lead de la identidad `chatwoot:<contacto>`.
    const leadId = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, celular_contacto_cifrado, email_cifrado, nombres_cifrado, primer_apellido_cifrado)
       VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo',$6,$7,$8,$9)`,
      [
        leadId,
        cuentaId,
        cifrador.cifrar('Perfil WhatsApp'),
        cifrador.cifrar(`chatwoot:${CONTACTO_EQUIPO}`),
        sellador.hash(`chatwoot:${CONTACTO_EQUIPO}`),
        cifrador.sellar('3000000000'),
        cifrador.sellar(DOC.correo),
        cifrador.sellar('Valentina'),
        cifrador.sellar('Inventada'),
      ],
    );
    const sinNumero = await citaAgendada(e, ENCENDIDO, { phone_number: null, email: null, name: 'Perfil WhatsApp' });
    await e.ejecutor.ejecutar(minutos(sinNumero.ahora, 1), ENCENDIDO);
    assert.equal((await envios(sinNumero.conversacion))[0]!.estado, 'enviado');
    assert.deepEqual(e.meta.llamadas[0]!.cuerpo, {
      phone: '+573000000000',
      email: DOC.correoNormalizado,
      first_name: 'Valentina',
      last_name: 'Inventada',
      country: 'CO',
      appointment_type: 'asesoria',
    });
    await pg.query(`DELETE FROM leads WHERE id = $1`, [leadId]);

    // Identidad por teléfono: el lead de ese número tiene OTRO celular en la ficha → phone2.
    const identidad = identidadDeContacto(DOC.telefono, 502)!;
    const otroLead = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, celular_contacto_cifrado) VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo',$6)`,
      [otroLead, cuentaId, cifrador.cifrar('Lead Inventado'), cifrador.cifrar(identidad), sellador.hash(identidad), cifrador.sellar('3000000001')],
    );
    const conNumero = await citaAgendada(e, ENCENDIDO, { id: 502, phone_number: DOC.telefono, email: null });
    await e.ejecutor.ejecutar(minutos(conNumero.ahora, 2), ENCENDIDO);
    const segundo = e.meta.llamadas[1]!.cuerpo;
    assert.deepEqual([segundo['phone'], segundo['phone2']], [`+${DOC.telefonoNormalizado}`, '+573000000001']);
    await pg.query(`DELETE FROM leads WHERE id = $1`, [otroLead]);

    // La ficha no se puede leer: se reintenta, no se manda un aviso a medias.
    const roto = new EjecutorMetaCapi(db() as never, { modoProceso: 'api' } as never, chatwoot, meta, new MensajesDoble(), cifrador, {
      hash: () => {
        throw new Error('la base no responde');
      },
    });
    const sinFicha = await citaAgendada(e, ENCENDIDO, { id: 503 });
    await roto.ejecutar(minutos(sinFicha.ahora, 1), ENCENDIDO);
    const fila = (await envios(sinFicha.conversacion))[0]!;
    assert.equal(fila.estado, 'pendiente');
    assert.match(fila.ultimo_error ?? '', /No se pudo leer la ficha del CRM/);
  });

  it('ni en los registros ni en la base: teléfono, correo, nombre, clic ni secreto, ni siquiera cuando un error los trae', async () => {
    const lineas: string[] = [];
    for (const nivel of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      mock.method(Logger.prototype, nivel, (...args: unknown[]) => {
        lineas.push(args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
    const e = escenario();
    const filtrado = `Fallo {"secret":"${SECRETO_PAGINA}"} con ${DOC.correoNormalizado} y ${DOC.telefono}`;
    e.meta.respuestas = [new Error(filtrado), new Error(filtrado), new Error(filtrado), new Error(filtrado), new Error(filtrado)];
    const fallido = await citaAgendada(e, ENCENDIDO, { name: 'Valentina Inventada' });
    for (let i = 1; i <= 12; i++) await e.ejecutor.ejecutar(minutos(fallido.ahora, i * 10), ENCENDIDO);
    const conversacion = siguienteConversacion;
    e.mensajes.porConversacion.set(conversacion, [mensajeChatwoot(1, { clic: CLIC })]);
    const enviado = await citaAgendada(e, ENCENDIDO, { id: 502, name: 'Valentina Inventada' });
    await e.ejecutor.ejecutar(minutos(enviado.ahora, 1), ENCENDIDO);

    assert.ok(lineas.some(l => l.includes('event_id=')), 'hay trazas (con ids)');
    assert.ok(lineas.some(l => l.includes('fallido tras 5')), 'el fallo queda en el registro');
    const filas = JSON.stringify(await pg.query(`SELECT * FROM meta_capi_envios`).then(r => r.rows));
    for (const dato of [SECRETO_PAGINA, DOC.correo, DOC.correoNormalizado, DOC.telefono, DOC.telefonoNormalizado, 'Valentina', CLIC]) {
      assert.equal(lineas.join('\n').includes(dato), false, `registro: ${dato}`);
      assert.equal(filas.includes(dato), false, `base: ${dato}`);
    }
  });

  it('política de olvido: las terminadas de hace más de 90 días se borran; las recientes y las pendientes, no', async () => {
    const e = escenario();
    const t0 = new Date();
    const vieja = await citaAgendada(e, ENCENDIDO, {}, t0);
    await e.ejecutor.ejecutar(minutos(t0, 1), ENCENDIDO);
    e.meta.respuestas = [{ estado: 500, respuesta: null }];
    const pendiente = await citaAgendada(e, ENCENDIDO, { id: 502 }, minutos(t0, 2));
    await e.ejecutor.ejecutar(minutos(t0, 3), ENCENDIDO);
    const despues = new Date(t0.getTime() + 91 * 24 * 60 * 60_000);
    const final = new Date(despues.getTime() + 24 * 60 * 60_000);
    await pg.query(`UPDATE meta_capi_envios SET proximo_intento_en = $2 WHERE chatwoot_conversacion_id = $1`, [pendiente.conversacion, minutos(final, 60).toISOString()]);
    const reciente = await citaAgendada(e, ENCENDIDO, {}, despues);
    await e.ejecutor.ejecutar(minutos(despues, 1), ENCENDIDO);
    await e.ejecutor.ejecutar(final, ENCENDIDO);
    assert.deepEqual(await envios(vieja.conversacion), []);
    assert.deepEqual((await envios(reciente.conversacion)).map(f => f.estado), ['enviado']);
    assert.deepEqual((await envios(pendiente.conversacion)).map(f => f.estado), ['pendiente']);
  });

  it('una cita, un evento: dos conversaciones de la misma persona el mismo día salen UNA vez; otro día, otra; el candado se suelta si la primera falla en firme', async () => {
    const e = escenario();
    const ahora = new Date();
    const primera = await citaAgendada(e, ENCENDIDO, {}, ahora);
    const segunda = await citaAgendada(e, ENCENDIDO, {}, minutos(ahora, 5));
    const r = await e.ejecutor.ejecutar(minutos(ahora, 6), ENCENDIDO);
    assert.deepEqual([r.enviados, r.omitidos], [1, 1]);
    assert.equal((await envios(primera.conversacion))[0]!.estado, 'enviado');
    const [dup] = await envios(segunda.conversacion);
    assert.deepEqual(
      [dup!.estado, dup!.ultimo_error],
      ['omitido', `Duplicado: la misma persona ya tiene la cita de ese día en otro envío (conversación ${primera.conversacion}); no se envía otra.`],
    );
    const despues = new Date(ahora.getTime() + 2 * 24 * 60 * 60_000);
    const otroDia = await citaAgendada(e, ENCENDIDO, {}, despues);
    await e.ejecutor.ejecutar(minutos(despues, 1), ENCENDIDO);
    assert.equal((await envios(otroDia.conversacion))[0]!.estado, 'enviado');
    assert.equal(e.meta.llamadas.length, 2);

    // El candado se suelta si el que lo tenía falla en firme.
    const f = escenario();
    const t = new Date(ahora.getTime() + 4 * 24 * 60 * 60_000);
    f.meta.respuestas = [{ estado: 500, respuesta: null }, { estado: 401, respuesta: { ok: false } }];
    const a = await citaAgendada(f, ENCENDIDO, { id: 502 }, t);
    await f.ejecutor.ejecutar(minutos(t, 1), ENCENDIDO);
    await f.ejecutor.ejecutar(minutos(t, 10), ENCENDIDO);
    assert.deepEqual((await envios(a.conversacion)).map(x => [x.estado, x.intentos]), [['fallido', 2]]);
    const b = await citaAgendada(f, ENCENDIDO, { id: 502 }, minutos(t, 11));
    await f.ejecutor.ejecutar(minutos(t, 12), ENCENDIDO);
    assert.equal((await envios(b.conversacion))[0]!.estado, 'enviado');
  });
});

//*****************************************************************//
//****  Salida https real (con fetch doble), migración y registro  ****//
//*****************************************************************//

describe('salida a la página, migraciones y registro en la API', () => {
  it('la salida hace POST JSON a la dirección con el secreto en el campo secret, sin seguir redirecciones', async () => {
    const salida = new SalidaPaginaNegocio();
    const vistas: { url: string; init: { method: string; headers: Record<string, string>; body: string; redirect: string } }[] = [];
    salida.hacerFetch = async (url, init) => {
      vistas.push({ url, init });
      return { status: 200, text: async () => '{"ok":true,"recibido":true}' };
    };
    const r = await salida.enviar({ url: URL_PAGINA, secreto: SECRETO_PAGINA, cuerpo: { phone: '+573000000000', appointment_type: 'asesoria' }, tiempoMs: 1000 });
    assert.deepEqual(r, { estado: 200, respuesta: { ok: true, recibido: true } });
    assert.equal(vistas[0]!.url, URL_PAGINA);
    assert.equal(vistas[0]!.init.method, 'POST');
    assert.equal(vistas[0]!.init.headers['Content-Type'], 'application/json');
    assert.equal(vistas[0]!.init.redirect, 'manual');
    assert.deepEqual(JSON.parse(vistas[0]!.init.body), { secret: SECRETO_PAGINA, phone: '+573000000000', appointment_type: 'asesoria' });
  });

  it('la salida nunca propaga el error de red (podría traer el cuerpo con el secreto), no acepta una dirección insegura y tolera HTML', async () => {
    const salida = new SalidaPaginaNegocio();
    salida.hacerFetch = async (_url, init) => {
      throw new Error(`fetch failed: ${init.body}`);
    };
    await assert.rejects(salida.enviar({ url: URL_PAGINA, secreto: SECRETO_PAGINA, cuerpo: {}, tiempoMs: 1000 }), (error: Error) => {
      assert.equal(error.message.includes(SECRETO_PAGINA), false);
      return true;
    });
    let llamado = false;
    salida.hacerFetch = async () => {
      llamado = true;
      return { status: 200, text: async () => '{}' };
    };
    await assert.rejects(salida.enviar({ url: 'http://pagina.ejemplo.invalid/api/capi.php', secreto: SECRETO_PAGINA, cuerpo: {}, tiempoMs: 1000 }));
    assert.equal(llamado, false);
    salida.hacerFetch = async () => ({ status: 503, text: async () => '<html>Servicio no disponible</html>' });
    assert.deepEqual(await salida.enviar({ url: URL_PAGINA, secreto: SECRETO_PAGINA, cuerpo: {}, tiempoMs: 1000 }), { estado: 503, respuesta: null });
  });



  it('el lector de mensajes hace GET …/conversations/:id/messages?after=0 con api-access-token; 404 es «no existe»; nunca el cuerpo de Chatwoot en el error', async () => {
    const lector = new LectorMensajesChatwoot({ chatwoot: { url: 'http://chatwoot.invalid', token: 'tokenChatwootFalso', cuentaId: '1' } } as never);
    const vistas: { url: string; headers: Record<string, string> }[] = [];
    lector.hacerFetch = async (url, init) => {
      vistas.push({ url, headers: init.headers });
      return { status: 200, ok: true, json: async () => ({ meta: {}, payload: [mensajeChatwoot(1, { clic: CLIC })] }) };
    };
    assert.deepEqual(await lector.primerosMensajes(42), [mensajeChatwoot(1, { clic: CLIC })]);
    assert.equal(vistas[0]!.url, 'http://chatwoot.invalid/api/v1/accounts/1/conversations/42/messages?after=0');
    assert.equal(vistas[0]!.headers['api-access-token'], 'tokenChatwootFalso');
    lector.hacerFetch = async () => ({ status: 404, ok: false, json: async () => ({}) });
    await assert.rejects(lector.primerosMensajes(42), ErrorNoEncontrado);
    lector.hacerFetch = async () => ({ status: 500, ok: false, json: async () => ({ error: 'Mensaje [EJEMPLO] del cliente' }) });
    await assert.rejects(lector.primerosMensajes(42), (error: Error) => !error.message.includes('[EJEMPLO]') && /500/.test(error.message));
    lector.hacerFetch = async () => ({ status: 200, ok: true, json: async () => ({ payload: 'no' }) });
    await assert.rejects(lector.primerosMensajes(42), /forma inesperada/);
    lector.hacerFetch = async url => {
      throw new Error(`fetch failed ${url}`);
    };
    await assert.rejects(lector.primerosMensajes(42), (error: Error) => !error.message.includes('chatwoot.invalid'));
    await assert.rejects(lector.primerosMensajes(0), /no válido/);
    await assert.rejects(new LectorMensajesChatwoot({ chatwoot: null } as never).primerosMensajes(42), /Chatwoot no está conectado al CRM/);
  });



  it('AppModule registra el ejecutor y la salida, y todo lo que inyecta el ejecutor está registrado; apagado no arranca el bucle', async () => {
    const proveedores = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) as unknown[];
    for (const p of PROVEEDORES_META_CAPI) assert.ok(proveedores.includes(p), `${p.name} no está en AppModule`);
    const dependencias = (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, EjecutorMetaCapi) as { index: number; param: unknown }[]).map(d => d.param);
    // el sincronizador (las líneas oficiales adicionales, de las que no sale nada a Meta).
    assert.deepEqual(new Set(dependencias), new Set([BaseDatos, Configuracion, ConsultaChatwoot, SalidaPaginaNegocio, LectorMensajesChatwoot, Cifrador, SelladorBusqueda, SincronizadorChatwoot]));
    for (const d of dependencias) assert.ok(proveedores.includes(d), `${(d as { name?: string }).name} no está registrado en AppModule`);
    // El worker no lo corre; apagado, solo programa UNA vuelta para omitir lo pendiente.
    const programados: number[] = [];
    mock.method(globalThis, 'setTimeout', ((_: () => void, ms: number) => {
      programados.push(ms);
      return { unref() {} } as unknown as NodeJS.Timeout;
    }) as never);
    const anterior = process.env['CRM_META_CAPI'];
    delete process.env['CRM_META_CAPI'];
    try {
      new EjecutorMetaCapi(db() as never, { modoProceso: 'worker' } as never, new ChatwootDoble(), new PaginaDoble(), new MensajesDoble()).onModuleInit();
      assert.deepEqual(programados, []);
      new EjecutorMetaCapi(db() as never, { modoProceso: 'api' } as never, new ChatwootDoble(), new PaginaDoble(), new MensajesDoble()).onModuleInit();
      assert.deepEqual(programados, [CADA_MS]);
    } finally {
      if (anterior === undefined) delete process.env['CRM_META_CAPI'];
      else process.env['CRM_META_CAPI'] = anterior;
    }
  });
});

//*****************************************************************//
//**** las barreras fijas de pasan al interruptor de cada línea ****//
//*****************************************************************//

describe('las líneas por QR y las oficiales adicionales siguen el interruptor de su línea (antes, : nunca)', () => {
  it('el receptor encola como siempre (la barrera es una sola, en el ejecutor)', async () => {
    const entorno = { ...ENCENDIDO, CRM_ACCIONES_ETIQUETA_BANDEJAS: '4,7' } as NodeJS.ProcessEnv;
    const conversacion = siguienteConversacion++;
    const cuerpo = cuerpoChatwoot({ conversacion }).replace('"inbox_id":4', '"inbox_id":7');
    const marca = segundos(new Date());
    const r = await receptor().recibir({ cuerpoCrudo: cuerpo, marca, firma: firmar(cuerpo, marca), entrega: randomUUID() }, new Date(), entorno);
    assert.equal(r.metaCapi, 1);
    assert.equal((await envios(conversacion)).length, 1);
  });

  it('el retorno a Chatwoot sigue sin dejar etiqueta ni nota por las omisiones de antes (QR, oficial adicional) ni por las nuevas', () => {
    for (const motivo of [MOTIVO_LINEA_QR, MOTIVO_LINEA_OFICIAL, MOTIVO_LINEA_APAGADA, MOTIVO_SIN_LINEA]) {
      assert.equal(clasificarEnvio({ estado: 'omitido', ultimo_error: motivo, codigo_http: null, intentos: 1 } as never), null, motivo);
    }
  });
});

//*****************************************************************//
//**** Instagram y Facebook, nada con su IA apagada ****//
//*****************************************************************//

describe('de Instagram y Facebook no sale nada a Meta mientras su IA esté apagada', () => {
  /** Una conversación de la bandeja 11 (`Channel::Instagram` en Chatwoot). */
  const deLaOnce = () =>
    new (class extends ChatwootDoble {
      override async conversacion(id: number) {
        return { ...(await super.conversacion(id)), inbox_id: 11 } as ConversacionChatwootLeida;
      }
    })();
  const redes = { lineasOficialesAlDia: async () => new Set<number>(), bandejasRedesAlDia: async () => new Map([[11, 'instagram' as const]]) };
  const conChatwoot = { modoProceso: 'api', chatwoot: { url: 'http://chatwoot.prueba', token: 'token-de-prueba', cuentaId: '1', inboxId: null, equipoRecepcionId: null } };
  /** El tope técnico encendido para la 11, con el asistente de las redes (bot 3). */
  const TOPE = { ...ENCENDIDO, CRM_REDES_DM: 'encendido', CRM_BANDEJAS_IA: '6,11', CRM_REDES_BOT: '3' } as NodeJS.ProcessEnv;
  /** Lo que contesta Chatwoot a `GET /inboxes/11/agent_bot`: el bot conectado (o ninguno). */
  const botConectado = (id: number | null) =>
    mock.method(globalThis, 'fetch', async (url: string | URL) => {
      assert.match(String(url), /\/api\/v1\/accounts\/1\/inboxes\/11\/agent_bot$/);
      return new Response(JSON.stringify(id === null ? {} : { agent_bot: { id } }), { status: 200 });
    });
  const montar = () => {
    const chatwoot = deLaOnce();
    const meta = new PaginaDoble();
    const ejecutor = new EjecutorMetaCapi(db() as never, conChatwoot as never, chatwoot, meta, new MensajesDoble(), null, null, redes);
    return { chatwoot, meta, mensajes: new MensajesDoble(), ejecutor };
  };

  it('apagada (tope sin encender, o con el asistente desconectado o con otro): omitida sin llamar a la página; sin etiqueta ni nota', async () => {
    for (const [entorno, bot] of [[ENCENDIDO, 3], [TOPE, null], [TOPE, 9]] as const) {
      mock.restoreAll();
      const llamada = botConectado(bot);
      const e = montar();
      const { conversacion, ahora } = await citaAgendada(e, entorno);
      const r = await e.ejecutor.ejecutar(minutos(ahora, 1), entorno);
      assert.deepEqual([r.enviados, r.omitidos], [0, 1]);
      assert.equal(e.meta.llamadas.length, 0);
      const [fila] = await envios(conversacion);
      assert.deepEqual([fila!.estado, fila!.ultimo_error], ['omitido', MOTIVO_RED_SIN_IA]);
      // Sin el tope, ni se pregunta a Chatwoot por el asistente.
      assert.equal(llamada.mock.callCount(), entorno === ENCENDIDO ? 0 : 1);
    }
    assert.equal(clasificarEnvio({ estado: 'omitido', ultimo_error: MOTIVO_RED_SIN_IA, codigo_http: null, intentos: 1 } as never), null);
  });

  it('encendida (tope y asistente conectado): sale como las demás; si Chatwoot no contesta, se reintenta', async () => {
    botConectado(3);
    const e = montar();
    const { ahora } = await citaAgendada(e, TOPE);
    assert.equal((await e.ejecutor.ejecutar(minutos(ahora, 1), TOPE)).enviados, 1);

    mock.restoreAll();
    mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 502 }));
    const e2 = montar();
    const c2 = await citaAgendada(e2, TOPE);
    const r2 = await e2.ejecutor.ejecutar(minutos(c2.ahora, 1), TOPE);
    assert.deepEqual([r2.enviados, r2.omitidos], [0, 0]);
    assert.equal(e2.meta.llamadas.length, 0);
    assert.equal((await envios(c2.conversacion))[0]!.estado, 'pendiente');
  });

  it('un lead que nació por Instagram, sin conversación: no sale (sin conversación no hay línea)', async () => {
    const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
    const sellador = new SelladorBusqueda({ hmacClave: randomBytes(32) } as never);
    const meta = new PaginaDoble();
    const ejecutor = new EjecutorMetaCapi(db() as never, conChatwoot as never, new ChatwootDoble(), meta, new MensajesDoble(), cifrador, sellador, redes);
    const id = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, celular_contacto_cifrado, utm_origen)
       VALUES ($1,$2,$3,$4,$5,'instagram','nuevo',$6,'instagram')`,
      [id, cuentaId, cifrador.cifrar('Contacto de Instagram'), cifrador.cifrar('chatwoot:888888'), sellador.hash('chatwoot:888888'), cifrador.sellar('+573000000098')],
    );
    const ahora = new Date();
    assert.equal(await encolarCitaPipeline(db() as never, { cuentaId, cuentaChatwoot: 1, conversacionId: null, persona: { tipo: 'lead', id }, ahora, modo: 'encendido', origen: 'lote' }), 1);
    const r = await ejecutor.ejecutar(minutos(ahora, 1), ENCENDIDO);
    assert.deepEqual([r.enviados, r.omitidos], [0, 1]);
    assert.equal(meta.llamadas.length, 0);
    const fila = (await pg.query<{ estado: string; ultimo_error: string }>(`SELECT estado, ultimo_error FROM meta_capi_envios WHERE lead_id = $1`, [id])).rows[0];
    assert.deepEqual([fila!.estado, fila!.ultimo_error], ['omitido', MOTIVO_SIN_LINEA]);
    await pg.query(`DELETE FROM meta_capi_envios WHERE lead_id = $1`, [id]);
    await pg.query(`DELETE FROM leads WHERE id = $1`, [id]);
  });
});

//*****************************************************************//
//**** el interruptor del panel (migración 096) ****//
//*****************************************************************//

describe('el interruptor del panel (CRM_META_CAPI es el tope)', () => {
  let direccion: string;
  const casos = () => new CasosAjustes(db() as never, new Auditor(db() as never));
  const panel = async () =>
    (await pg.query<{ meta_capi_activo: boolean }>(`SELECT meta_capi_activo FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId])).rows[0]!.meta_capi_activo;
  const comoDireccion = () => contextoDe(cuentaId, direccion, 'owner', 'Dirección Prueba');

  before(async () => {
    direccion = await crearUsuario(pg, cuentaId, 'Dirección Prueba');
    await pg.query(`UPDATE usuarios SET rol = 'owner', cuenta_id = NULL WHERE id = $1`, [direccion]);
  });

  after(async () => {
    // Las demás pruebas del archivo cuentan con el panel encendido.
    await pg.query(`UPDATE ajustes_cuenta SET meta_capi_activo = true WHERE cuenta_id = $1`, [cuentaId]);
  });

  it('la 096 lo deja apagado en una cuenta nueva', async () => {
    const otra = await crearCuenta(pg);
    const vista = await casos().leerMetaCapi(contextoDe(otra, direccion, 'owner'), ENCENDIDO);
    assert.deepEqual(
      [vista.encendidoEnPanel, vista.tope, vista.efectivo, vista.puedeEncender, vista.cambiadoEn, vista.cambiadoPor],
      [false, 'encendido', 'apagado', true, null, null],
    );
  });

  it('el panel apaga y el envío no sale: lo pendiente queda «omitido» sin llamar a Meta, y lo nuevo no se encola', async () => {
    const e = escenario();
    await casos().guardarMetaCapi(comoDireccion(), { encendido: true }, ENCENDIDO);
    const pendiente = await citaAgendada(e, ENCENDIDO);
    assert.equal(pendiente.r.metaCapi, 1, 'encolada con el panel encendido');
    // Se apaga en el panel ANTES de la vuelta, con el mismo ejecutor y sin reiniciar nada.
    await casos().guardarMetaCapi(comoDireccion(), { encendido: false, motivo: 'Prueba del equipo' }, ENCENDIDO);
    const resumen = await e.ejecutor.ejecutar(minutos(pendiente.ahora, 1), ENCENDIDO);
    assert.equal(e.meta.llamadas.length, 0, 'nada a Meta');
    assert.equal(e.chatwoot.llamadas, 0, 'ni siquiera lee el contacto');
    assert.equal(resumen.enviados, 0);
    const [fila] = await envios(pendiente.conversacion);
    assert.deepEqual([fila!.estado, fila!.ultimo_error], ['omitido', MOTIVO_APAGADO_PANEL]);
    // Sin etiqueta ni nota de vuelta en Chatwoot: se apagó a propósito.
    assert.equal(clasificarEnvio(fila as never), null);
    // Una cita nueva con el panel apagado no se encola.
    const nueva = await citaAgendada(e, ENCENDIDO);
    assert.equal(nueva.r.metaCapi, 0);
    assert.equal((await envios(nueva.conversacion)).length, 0);
  });

  it('el panel enciende y sale, al instante y sin reiniciar (el mismo ejecutor)', async () => {
    const e = escenario();
    await casos().guardarMetaCapi(comoDireccion(), { encendido: false, motivo: 'Prueba del equipo' }, ENCENDIDO);
    const antes = await citaAgendada(e, ENCENDIDO);
    assert.equal(antes.r.metaCapi, 0, 'apagado: no se encola');
    await e.ejecutor.ejecutar(minutos(antes.ahora, 1), ENCENDIDO);
    assert.equal(e.meta.llamadas.length, 0);
    const vista = await casos().guardarMetaCapi(comoDireccion(), { encendido: true }, ENCENDIDO);
    assert.deepEqual([vista.encendidoEnPanel, vista.efectivo], [true, 'encendido']);
    const despues = await citaAgendada(e, ENCENDIDO);
    assert.equal(despues.r.metaCapi, 1);
    const resumen = await e.ejecutor.ejecutar(minutos(despues.ahora, 1), ENCENDIDO);
    assert.equal(resumen.enviados, 1);
    assert.equal(e.meta.llamadas.length, 1, 'sale a Meta');
    assert.equal((await envios(despues.conversacion))[0]!.estado, 'enviado');
    // Lo de cuando estaba apagado no sale al encender.
    assert.equal((await envios(antes.conversacion)).length, 0);
  });

  it('con CRM_META_CAPI=apagado el panel no puede encenderlo (422 que lo dice) y nada sale aunque el panel diga encendido', async () => {
    await casos().guardarMetaCapi(comoDireccion(), { encendido: false, motivo: 'Prueba del equipo' }, ENCENDIDO);
    await assert.rejects(casos().guardarMetaCapi(comoDireccion(), { encendido: true }, APAGADO), (error: unknown) => {
      assert.ok(error instanceof ErrorValidacion);
      assert.equal(error.estadoHttp, 422);
      assert.deepEqual(error.detalles, [{ campo: 'encendido', mensaje: MENSAJE_TOPE_APAGADO }]);
      assert.match(MENSAJE_TOPE_APAGADO, /^Falta activar: General\./);
      return true;
    });
    assert.equal(await panel(), false, 'no cambió');
    const vista = await casos().leerMetaCapi(comoDireccion(), APAGADO);
    assert.deepEqual([vista.tope, vista.puedeEncender, vista.efectivo], ['apagado', false, 'apagado']);

    // Panel encendido (con el tope arriba) y luego el tope abajo: manda el tope.
    await casos().guardarMetaCapi(comoDireccion(), { encendido: true }, ENCENDIDO);
    const e = escenario();
    const cita = await citaAgendada(e, APAGADO);
    assert.equal(cita.r.metaCapi, undefined, 'con el tope apagado el receptor ni mira Meta');
    await e.ejecutor.ejecutar(minutos(cita.ahora, 1), APAGADO);
    assert.equal(e.meta.llamadas.length, 0);
    const conTope = await casos().leerMetaCapi(comoDireccion(), APAGADO);
    assert.deepEqual([conTope.encendidoEnPanel, conTope.efectivo], [true, 'apagado']);
    // Apagarlo desde el panel, en cambio, siempre se puede.
    const apagado = await casos().guardarMetaCapi(comoDireccion(), { encendido: false, motivo: 'Prueba del equipo' }, APAGADO);
    assert.equal(apagado.encendidoEnPanel, false);
  });

  it('cada cambio deja auditoría con quién y cuándo; repetir el mismo valor no escribe; un cuerpo malo es 422', async () => {
    await casos().guardarMetaCapi(comoDireccion(), { encendido: false, motivo: 'Prueba del equipo' }, ENCENDIDO);
    const antes = (await auditoriaDe(pg, 'meta_capi_panel')).length;
    const vista = await casos().guardarMetaCapi(comoDireccion(), { encendido: true }, ENCENDIDO);
    const eventos = await auditoriaDe(pg, 'meta_capi_panel');
    assert.equal(eventos.length, antes + 1);
    const ultimo = eventos[eventos.length - 1]!;
    assert.equal(ultimo.actor_id, direccion);
    assert.deepEqual(ultimo.antes, { encendido: false, tope: 'encendido' });
    assert.deepEqual(ultimo.despues, { encendido: true, tope: 'encendido' });
    assert.equal(vista.cambiadoPor, 'Dirección Prueba');
    assert.ok(vista.cambiadoEn && Math.abs(Date.now() - Date.parse(vista.cambiadoEn)) < 60_000, 'cuándo');
    await casos().guardarMetaCapi(comoDireccion(), { encendido: true }, ENCENDIDO);
    assert.equal((await auditoriaDe(pg, 'meta_capi_panel')).length, antes + 1, 'el mismo valor no deja otro evento');
    for (const malo of [{}, { encendido: 'sí' }, null]) {
      await assert.rejects(casos().guardarMetaCapi(comoDireccion(), malo, ENCENDIDO), ErrorValidacion);
    }
  });

  it('apagar pide motivo (422 sin él, nada cambia) y deja el correo a marketing en cola, con el motivo en la auditoría; encender no lo pide', async () => {
    const conAviso = () => new CasosAjustes(db() as never, new Auditor(db() as never), null, new AvisosMarketing(db() as never, new Auditor(db() as never)));
    await conAviso().guardarMetaCapi(comoDireccion(), { encendido: true }, ENCENDIDO);
    for (const sinMotivo of [{ encendido: false }, { encendido: false, motivo: '  no ' }, { encendido: false, motivo: 'x'.repeat(301) }]) {
      await assert.rejects(conAviso().guardarMetaCapi(comoDireccion(), sinMotivo, ENCENDIDO), (error: unknown) => {
        assert.ok(error instanceof ErrorValidacion);
        assert.equal(error.detalles[0]!.campo, 'motivo');
        return true;
      });
    }
    assert.equal(await panel(), true, 'sin motivo no se apaga');
    await pg.query(`INSERT INTO avisos_marketing (id, destinatarios) VALUES (1, '{mercadeo@ejemplo.test}') ON CONFLICT (id) DO UPDATE SET destinatarios = EXCLUDED.destinatarios`);
    const vista = await conAviso().guardarMetaCapi(comoDireccion(), { encendido: false, motivo: '  Revisión   de la página web ' }, ENCENDIDO);
    assert.deepEqual([vista.encendidoEnPanel, vista.avisosMarketing], [false, 1]);
    const cola = (await pg.query<{ id: string; alcance: string; motivo: string; quien: string; destinatarios: string[]; estado: string }>(
      `SELECT id, alcance, motivo, quien, destinatarios, estado FROM avisos_marketing_envios WHERE cuenta_id = $1 ORDER BY creado_en DESC LIMIT 1`,
      [cuentaId],
    )).rows[0]!;
    assert.deepEqual([cola.alcance, cola.motivo, cola.quien, cola.destinatarios, cola.estado], ['cuenta', 'Revisión de la página web', 'Dirección Prueba', ['mercadeo@ejemplo.test'], 'pendiente']);
    const evento = (await auditoriaDe(pg, 'meta_capi_panel')).at(-1)!;
    assert.deepEqual(evento.despues, { encendido: false, tope: 'encendido', motivo: 'Revisión de la página web', avisoMarketing: { id: cola.id, destinatarios: 1 } });
    // Encender no pide motivo ni avisa.
    const antesCola = Number((await pg.query<{ n: string }>(`SELECT count(*) AS n FROM avisos_marketing_envios`)).rows[0]!.n);
    await conAviso().guardarMetaCapi(comoDireccion(), { encendido: true }, ENCENDIDO);
    assert.equal(Number((await pg.query<{ n: string }>(`SELECT count(*) AS n FROM avisos_marketing_envios`)).rows[0]!.n), antesCola);
    await pg.query(`DELETE FROM avisos_marketing_envios`);
    await pg.query(`DELETE FROM avisos_marketing`);
  });

  it('permisos: lo ve quien ve Dirección; lo cambian solo Dirección y Administración (ajuste:cuenta)', async () => {
    const proto = ControladorAjustes.prototype as unknown as Record<string, object>;
    const aceptados = (metodo: string) => Reflect.getMetadata(PERMISOS_ACEPTADOS, proto[metodo]!) ?? [Reflect.getMetadata(PERMISO, proto[metodo]!)];
    assert.deepEqual(aceptados('metaCapi'), ['panel:ejecutivo']);
    assert.deepEqual(aceptados('guardarMetaCapi'), ['ajuste:cuenta']);
    const consultable = db() as never;
    const quien = async (rolPlataforma: 'owner' | 'admin' | 'user', rolesNegocio: string[] = []) => {
      const id = await crearUsuario(pg, cuentaId, `Persona ${rolPlataforma} ${rolesNegocio.join('-')}`, rolesNegocio);
      if (rolPlataforma !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, rolPlataforma]);
      return contextoDe(cuentaId, id, rolPlataforma);
    };
    assert.equal(await puedeEfectivo(consultable, await quien('owner'), 'ajuste:cuenta'), true, 'Dirección');
    assert.equal(await puedeEfectivo(consultable, await quien('admin'), 'ajuste:cuenta'), true, 'Administración');
    for (const rol of ['ADMIN', 'SUPERVISOR', 'AUDITORIA', 'ASESOR']) {
      assert.equal(await puedeEfectivo(consultable, await quien('user', [rol]), 'ajuste:cuenta'), false, `${rol} no lo cambia`);
    }
    // Gestión del negocio (ADMIN de negocio), Supervisión y Auditoría ven Dirección: ven el interruptor.
    for (const rol of ['ADMIN', 'SUPERVISOR', 'AUDITORIA']) {
      assert.equal(await puedeEfectivo(consultable, await quien('user', [rol]), 'panel:ejecutivo'), true, `${rol} lo ve`);
    }
  });
});

//*****************************************************************//
//**** todo el que entra a la etapa ****//
//*****************************************************************//

describe('sale todo el que entra a la etapa configurada (sin filtro de anuncio) y la persona sin conversación', () => {
  it('sin anuncio también sale (ya no se omite «sin anuncio»)', async () => {
    const e = escenario();
    const con = await citaAgendada(e, ENCENDIDO);
    const sin = await citaAgendada(e, ENCENDIDO, { id: 777 });
    e.chatwoot.sinAnuncio.add(sin.conversacion);
    const resumen = await e.ejecutor.ejecutar(minutos(con.ahora, 1), ENCENDIDO);
    assert.deepEqual([resumen.enviados, resumen.omitidos], [2, 0]);
    assert.equal(e.meta.llamadas.length, 2);
    assert.equal((await envios(sin.conversacion))[0]!.estado, 'enviado');
    // El retorno sigue entendiendo las filas viejas «sin anuncio».
    assert.equal(clasificarEnvio({ estado: 'omitido', ultimo_error: MOTIVO_SIN_ANUNCIO, codigo_http: null, intentos: 1 } as never), null);
  });

  it('desde una etapa: con conversación usa la MISMA marca que la etiqueta (sale una vez); sin conversación, la de la ficha', async () => {
    const e = escenario();
    const { conversacion, ahora } = await citaAgendada(e, ENCENDIDO);
    const persona = { tipo: 'lead' as const, id: randomUUID() };
    // La etiqueta ya encoló hoy esa conversación: la acción de etapa no encola otra.
    assert.equal(await encolarCitaPipeline(db() as never, { cuentaId, cuentaChatwoot: 1, conversacionId: conversacion, persona, ahora, modo: 'encendido', origen: 'etapa' }), 0);
    assert.equal((await envios(conversacion)).length, 1);
    // Apagado (tope o panel): nada.
    assert.equal(await encolarCitaPipeline(db() as never, { cuentaId, cuentaChatwoot: 1, conversacionId: null, persona, ahora, modo: 'apagado', origen: 'etapa' }), 0);
    await pg.query(`UPDATE ajustes_cuenta SET meta_capi_activo = false WHERE cuenta_id = $1`, [cuentaId]);
    try {
      assert.equal(await encolarCitaPipeline(db() as never, { cuentaId, cuentaChatwoot: 1, conversacionId: null, persona, ahora, modo: 'encendido', origen: 'etapa' }), 0);
    } finally {
      await pg.query(`UPDATE ajustes_cuenta SET meta_capi_activo = true WHERE cuenta_id = $1`, [cuentaId]);
    }
    assert.match(eventIdCitaPersona(persona, ahora), /^cita-agendada-l[0-9a-f-]{36}-\d{8}$/);
  });

  it('la persona del pipeline sin conversación de Chatwoot se encola, pero no sale: no tiene línea', async () => {
    const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
    const sellador = new SelladorBusqueda({ hmacClave: randomBytes(32) } as never);
    const meta = new PaginaDoble();
    const ejecutor = new EjecutorMetaCapi(db() as never, { modoProceso: 'api' } as never, new ChatwootDoble(), meta, new MensajesDoble(), cifrador, sellador);
    const id = randomUUID();
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, email_cifrado)
       VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo',$6)`,
      [id, cuentaId, cifrador.cifrar('Valentina Inventada'), cifrador.cifrar('+573000000099'), sellador.hash('+573000000099'), cifrador.sellar(DOC.correo)],
    );
    const ahora = new Date();
    assert.equal(await encolarCitaPipeline(db() as never, { cuentaId, cuentaChatwoot: 1, conversacionId: null, persona: { tipo: 'lead', id }, ahora, modo: 'encendido', origen: 'lote' }), 1);
    // Otra vez el mismo día: la misma marca, no se repite.
    assert.equal(await encolarCitaPipeline(db() as never, { cuentaId, cuentaChatwoot: 1, conversacionId: null, persona: { tipo: 'lead', id }, ahora, modo: 'encendido', origen: 'lote' }), 0);
    const r = await ejecutor.ejecutar(minutos(ahora, 1), ENCENDIDO);
    assert.deepEqual([r.enviados, r.omitidos], [0, 1]);
    assert.equal(meta.llamadas.length, 0);
    const fila = (await pg.query<{ estado: string; origen: string; ultimo_error: string | null }>(`SELECT estado, origen, ultimo_error FROM meta_capi_envios WHERE lead_id = $1`, [id])).rows[0]!;
    assert.deepEqual([fila.estado, fila.origen, fila.ultimo_error], ['omitido', 'lote', MOTIVO_SIN_LINEA]);
    await pg.query(`DELETE FROM meta_capi_envios WHERE lead_id = $1`, [id]);
    await pg.query(`DELETE FROM leads WHERE id = $1`, [id]);
  });
});

