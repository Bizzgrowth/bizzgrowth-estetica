import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it, mock } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { Logger } from '@nestjs/common';
import { MODULE_METADATA, SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../src/app.module';
import { AdministracionChatwoot, ErrorChatwootAdministracion } from '../src/integraciones/chatwoot';
import type { ConversacionChatwootLeida, MensajeChatwootLeido } from '../src/integraciones/lector-chatwoot';
import { ConsultaChatwoot } from '../src/modulos/chatwoot-app/consulta-chatwoot';
import { ReceptorWebhookChatwoot } from '../src/modulos/chatwoot-webhook/receptor-chatwoot';
import { acumular, conversacionNueva } from '../src/modulos/crm/conversaciones-derivadas';
import { PROVEEDORES_META_CAPI } from '../src/modulos/meta-capi';
import { EjecutorMetaCapi, type PuertoMetaCapi } from '../src/modulos/meta-capi/ejecutor-meta-capi';
import { LectorMensajesChatwoot, type PuertoMensajes } from '../src/modulos/meta-capi/mensajes-chatwoot';
import { ETIQUETA_CITA_AGENDADA, MOTIVO_PRUEBA_SIN_PAGINA, motivoNoEnviable } from '../src/modulos/meta-capi/reglas-meta-capi';
import {
  ETIQUETAS_RETORNO_CAPI,
  ETIQUETA_CAPI_DUPLICADO,
  ETIQUETA_CAPI_ERROR,
  ETIQUETA_CAPI_OK,
  MOTIVO_GANADOR_FALLO,
  PREFIJO_NOTA_CAPI,
  clasificarEnvio,
  deltaRetorno,
  eventIdGanador,
  resultadoDuplicado,
  retornoCapi,
  textoNotaCapi,
} from '../src/modulos/meta-capi/reglas-retorno-chatwoot';
import { CADA_MS_RETORNO, MAX_INTENTOS_RETORNO, RetornoMetaCapiChatwoot } from '../src/modulos/meta-capi/retorno-chatwoot';
import { RegistroReceptorEtiquetas } from '../src/modulos/pipeline-asesoras/acciones-etiqueta';
import { NotasPrivadasChatwoot, cuerpoNotaPrivada } from '../src/modulos/vigilancia-traspasos/notas-privadas';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Configuracion } from '../src/nucleo/configuracion';
import { ErrorNoEncontrado } from '../src/nucleo/errores-http';
import { baseConTransaccion, crearCuenta } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * retorno a Chatwoot del envío a Meta ( del
 * como `capi.php`, `CAPI_OK`,
 * `CAPI_DUPLICADO`, `CAPI_ERROR`). Contra PostgreSQL real (PGlite), el
 * receptor y el ejecutor reales, y dobles de Meta y de Chatwoot. El doble de
 * Chatwoot aplica el delta como `bulk_actions_job.rb` de 4.17.1 (primero quita
 * con un guardado, después añade con otro) y deja el `conversation_updated` de
 * cada guardado para entregárselo al receptor. NINGUNA prueba sale a la red.
 * Todo dato es inventado (los ejemplos de la documentación de Meta y
 * @ejemplo.invalid).
 */

const SECRETO = 'secretoChatwootFalsoRetorno12345';
const TOKEN = 'EAAtokenFalsoDePruebaRetorno0123456789';
const CONTACTO_EQUIPO = 501;
const OTRO_DEL_EQUIPO = 502;
const CONTACTO_CLIENTE = 777;
const TELEFONO = '+1 (650) 555-1212';
const TELEFONO_DIGITOS = '16505551212';
const CORREO = 'cliente_prueba@ejemplo.test';

const BASE = {
  CRM_ACCIONES_ETIQUETA: 'encendido',
  CRM_CHATWOOT_WEBHOOK_SECRETO: SECRETO,
  CHATWOOT_CUENTA_ID: '1',
  CRM_ACCIONES_ETIQUETA_BANDEJAS: '4',
  // la página del negocio (inventada) y su secreto compartido (inventado).
  CRM_META_CAPI_PAGINA_URL: 'https://pagina.ejemplo.invalid/api/capi.php',
  CRM_META_CAPI_PAGINA_SECRETO: TOKEN,
  CRM_META_CAPI_PRUEBA_CONTACTOS: `${CONTACTO_EQUIPO}, ${OTRO_DEL_EQUIPO}`,
  // Convención del repo: solo «encendido» actúa (vacía = apagado).
  CRM_META_CAPI_RETORNO: 'encendido',
} as NodeJS.ProcessEnv;
const PRUEBA = { ...BASE, CRM_META_CAPI: 'prueba' } as NodeJS.ProcessEnv;
const ENCENDIDO = { ...BASE, CRM_META_CAPI: 'encendido' } as NodeJS.ProcessEnv;
const APAGADO = { ...BASE, CRM_META_CAPI: 'apagado' } as NodeJS.ProcessEnv;

/** 10:00 en la zona del negocio: dos citas con segundos de diferencia caen el mismo día. */
const T0 = new Date('2026-11-04T15:00:00.000Z');
const minutos = (fecha: Date, n: number) => new Date(fecha.getTime() + n * 60_000);
const DIA_MS = 24 * 60 * 60_000;

let pg: PGlite;
let cuentaId: string;
let siguienteConversacion = 7000;
let marcaChatwoot = 1_770_000_000.5;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  // (096): el interruptor del panel nace apagado; el retorno se prueba con el envío encendido.
  await pg.query(`UPDATE ajustes_cuenta SET meta_capi_activo = true WHERE cuenta_id = $1`, [cuentaId]);
  // (161): y la línea 4 con «Enviar citas a Meta» activo (toda línea nace apagada).
  await pg.query(`INSERT INTO meta_capi_lineas (cuenta_id, bandeja_id, activo) VALUES ($1, 4, true)`, [cuentaId]);
});

after(async () => {
  await pg.close();
});

afterEach(async () => {
  mock.restoreAll();
  // Cada prueba empieza sin envíos ni eventos: el retorno mira las últimas 24 h de toda la tabla.
  await pg.query(`DELETE FROM meta_capi_envios`);
  await pg.query(`DELETE FROM etiqueta_acciones_pendientes`);
  await pg.query(`DELETE FROM etiqueta_marcas_crm`);
  await pg.query(`DELETE FROM chatwoot_eventos_etiqueta`);
  await pg.query(`DELETE FROM etiqueta_reglas`);
});

const db = () => baseConTransaccion(pg);

interface ContactoDoble {
  id: number;
  phone_number: string | null;
  email: string | null;
  name: string;
}

/** Un `conversation_updated` como el de Chatwoot 4.17.1 (`changed_attributes.label_list` antes y después). */
function cuerpoChatwoot(o: { conversacion: number; antes: string[]; despues: string[] }): string {
  marcaChatwoot += 1;
  return JSON.stringify({
    id: o.conversacion,
    inbox_id: 4,
    messages: [{ id: 9001, content: 'Mensaje [EJEMPLO] que no se guarda', message_type: 0 }],
    labels: o.despues,
    meta: { sender: { id: CONTACTO_EQUIPO, name: 'Contacto [EJEMPLO]', email: 'contacto@ejemplo.invalid', phone_number: null } },
    status: 'open',
    account: { id: 1, name: 'Negocio [EJEMPLO]' },
    updated_at: marcaChatwoot,
    event: 'conversation_updated',
    changed_attributes: [{ label_list: { previous_value: o.antes, current_value: o.despues } }],
  });
}

interface MensajeDoble {
  id: number;
  content: string;
  message_type: number;
  private: boolean;
  created_at: number;
}

let siguienteMensaje = 50_000;

/**
 * Doble de Chatwoot con las cuatro caras que usa el CRM: `ConsultaChatwoot`
 * (la conversación con sus etiquetas y su contacto), `AdministracionChatwoot`
 * (el delta de `bulk_actions`), `NotasPrivadasChatwoot` y las páginas de
 * mensajes de `LectorMensajesChatwoot` (como `MessageFinder`: 20 por página,
 * del más viejo al más nuevo; `before` = los anteriores a ese id).
 */
class ChatwootDoble {
  readonly contactos = new Map<number, ContactoDoble>();
  readonly etiquetas = new Map<number, string[]>();
  readonly mensajes = new Map<number, MensajeDoble[]>();
  /** Segundos para `created_at` de lo que se crea (después de los envíos de las pruebas). */
  reloj = Math.floor(T0.getTime() / 1000) + 3600;
  /** Orden de las llamadas: `leer:N`, `delta:N`, `nota:N`, `mensajes:N`. */
  readonly ops: string[] = [];
  readonly lecturas: { conversacion: number; etiquetas: string[] }[] = [];
  readonly deltas: { conversacion: number; quitar: string[]; poner: string[] }[] = [];
  readonly notas: { conversacion: number; texto: string }[] = [];
  /** Los `conversation_updated` que dejaron los deltas del CRM, para el receptor. */
  readonly eventos: string[] = [];
  falla: Error | null = null;
  fallaDelta: Error | null = null;
  fallaNota: Error | null = null;
  /** Aplica el delta y DESPUÉS lanza (Chatwoot lo hizo, pero la respuesta no llegó). */
  fallaTrasAplicar: Error | null = null;
  /** Como el trabajo de Chatwoot: el delta se aplica después, con `aplicarPendientes`. */
  asincrono = false;
  private readonly cola: (() => void)[] = [];

  configurada(): boolean {
    return true;
  }

  async conversacion(id: number): Promise<ConversacionChatwootLeida> {
    this.ops.push(`leer:${id}`);
    if (this.falla) throw this.falla;
    const contacto = this.contactos.get(id);
    if (!contacto) throw new ErrorNoEncontrado('Esa conversación no existe en Chatwoot.');
    const labels = [...(this.etiquetas.get(id) ?? [])];
    this.lecturas.push({ conversacion: id, etiquetas: labels });
    // la conversación llegó por un anuncio (sin `anuncio_id` no sale nada a Meta).
    const custom_attributes = { anuncio: 'Anuncio [EJEMPLO]', anuncio_id: '120200000000000001' };
    return { id, inbox_id: 4, status: 'open', created_at: 1_770_000_000, labels, custom_attributes, meta: { sender: { ...contacto } } } as ConversacionChatwootLeida;
  }

  async cambiarEtiquetas(id: number, quitar: readonly string[], poner: readonly string[]): Promise<void> {
    this.ops.push(`delta:${id}`);
    this.deltas.push({ conversacion: id, quitar: [...quitar], poner: [...poner] });
    if (this.fallaDelta) throw this.fallaDelta;
    const aplicar = () => this.aplicarDelta(id, quitar, poner);
    if (this.asincrono) this.cola.push(aplicar);
    else aplicar();
    if (this.fallaTrasAplicar) throw this.fallaTrasAplicar;
  }

  aplicarPendientes(): void {
    for (const trabajo of this.cola.splice(0)) trabajo();
  }

  /** `bulk_actions_job.rb`: `label_list - remove` (un guardado) y después `add_labels` (otro); un evento por cambio. */
  private aplicarDelta(id: number, quitar: readonly string[], poner: readonly string[]): void {
    const antes = [...(this.etiquetas.get(id) ?? [])];
    const sinQuitar = antes.filter(e => !quitar.includes(e));
    if (sinQuitar.length !== antes.length) {
      this.etiquetas.set(id, sinQuitar);
      this.eventos.push(cuerpoChatwoot({ conversacion: id, antes, despues: sinQuitar }));
    }
    const despues = [...new Set([...sinQuitar, ...poner])];
    if (despues.length !== sinQuitar.length) {
      this.etiquetas.set(id, despues);
      this.eventos.push(cuerpoChatwoot({ conversacion: id, antes: sinQuitar, despues }));
    }
  }

  async notaPrivada(id: number, texto: string): Promise<number | null> {
    this.ops.push(`nota:${id}`);
    if (this.fallaNota) throw this.fallaNota;
    this.notas.push({ conversacion: id, texto });
    return this.mensaje(id, { content: texto, message_type: 1, private: true });
  }

  /** Un mensaje más en la conversación (las pruebas añaden relleno público). */
  mensaje(id: number, m: Omit<MensajeDoble, 'id' | 'created_at'>): number {
    const nuevo = { ...m, id: ++siguienteMensaje, created_at: this.reloj };
    this.mensajes.set(id, [...(this.mensajes.get(id) ?? []), nuevo]);
    return nuevo.id;
  }

  async mensajesAnteriores(id: number, antesDe: number | null): Promise<unknown[]> {
    this.ops.push(`mensajes:${id}`);
    if (this.falla) throw this.falla;
    const todos = [...(this.mensajes.get(id) ?? [])].sort((a, b) => a.id - b.id);
    return (antesDe === null ? todos : todos.filter(m => m.id < antesDe)).slice(-20).map(m => ({ ...m }));
  }
}

/** Doble de la página del negocio: por defecto, 200 «recibido». */
class MetaDoble implements PuertoMetaCapi {
  llamadas = 0;
  respuestas: ({ estado: number; respuesta: unknown } | Error)[] = [];
  async enviar() {
    this.llamadas += 1;
    const r = this.respuestas.shift() ?? { estado: 200, respuesta: { ok: true, recibido: true } };
    if (r instanceof Error) throw r;
    return r;
  }
}

class MensajesDoble implements PuertoMensajes {
  async primerosMensajes(): Promise<unknown[]> {
    return [];
  }
}

const nuevoRetorno = (chatwoot: ChatwootDoble) => new RetornoMetaCapiChatwoot(db() as never, { modoProceso: 'api' } as never, chatwoot, chatwoot, chatwoot, chatwoot);

function escenario() {
  const chatwoot = new ChatwootDoble();
  const meta = new MetaDoble();
  const ejecutor = new EjecutorMetaCapi(db() as never, { modoProceso: 'api' } as never, chatwoot, meta, new MensajesDoble());
  return { chatwoot, meta, ejecutor, retorno: nuevoRetorno(chatwoot) };
}

const segundos = (fecha: Date) => String(Math.floor(fecha.getTime() / 1000));
const firmar = (cuerpo: string, marca: string) => `sha256=${createHmac('sha256', SECRETO).update(`${marca}.${cuerpo}`).digest('hex')}`;

function entregar(cuerpo: string, entorno: NodeJS.ProcessEnv, ahora: Date) {
  const marca = segundos(ahora);
  return new ReceptorWebhookChatwoot(db() as never, new RegistroReceptorEtiquetas()).recibir(
    { cuerpoCrudo: cuerpo, marca, firma: firmar(cuerpo, marca), entrega: randomUUID() },
    ahora,
    entorno,
  );
}

/** Una conversación nueva con su contacto y sus etiquetas en el doble; el receptor recibe «cita-agendada» añadida. */
async function citaAgendada(
  e: ReturnType<typeof escenario>,
  entorno: NodeJS.ProcessEnv,
  contacto: Partial<ContactoDoble> = {},
  ahora = T0,
  otras: string[] = [],
) {
  const conversacion = siguienteConversacion++;
  e.chatwoot.contactos.set(conversacion, {
    id: contacto.id ?? CONTACTO_EQUIPO,
    phone_number: contacto.phone_number === undefined ? TELEFONO : contacto.phone_number,
    email: contacto.email === undefined ? CORREO : contacto.email,
    name: contacto.name ?? 'Nombre Apellido [EJEMPLO]',
  });
  const despues = [...otras, ETIQUETA_CITA_AGENDADA];
  e.chatwoot.etiquetas.set(conversacion, despues);
  const r = await entregar(cuerpoChatwoot({ conversacion, antes: otras, despues }), entorno, ahora);
  return { conversacion, r, ahora };
}

async function fila(conversacion: number) {
  const r = await pg.query<Record<string, unknown>>(`SELECT * FROM meta_capi_envios WHERE chatwoot_conversacion_id = $1 ORDER BY creado_en, id`, [conversacion]);
  return r.rows;
}

const ordenadas = (lista: readonly string[] | undefined) => [...(lista ?? [])].sort();
const notasDe = (e: ReturnType<typeof escenario>, conversacion: number) => e.chatwoot.notas.filter(n => n.conversacion === conversacion);
const deltasDe = (e: ReturnType<typeof escenario>, conversacion: number) => e.chatwoot.deltas.filter(d => d.conversacion === conversacion);

/** Nada de la persona, del token ni del cuerpo en una nota. */
function sinDatosPersonales(texto: string): void {
  for (const dato of [TOKEN, TELEFONO, TELEFONO_DIGITOS, CORREO, CORREO.toLowerCase(), 'Nombre Apellido', '@', '{', 'access_token']) {
    assert.equal(texto.includes(dato), false, `la nota no lleva «${dato}»`);
  }
  assert.doesNotMatch(texto, /\b[0-9a-f]{64}\b/i, 'la nota no lleva hashes');
  assert.doesNotMatch(texto, /\d{7,}/, 'la nota no lleva series largas de dígitos');
}

//******************************************//
//****  Reglas puras: el mapeo de estados  ****//
//******************************************//

describe(' retorno · mapeo de estados (con los textos reales del ejecutor)', () => {
  const terminado = (estado: string, ultimo_error: string | null, extra: Partial<{ codigo_http: number | null; eventos_recibidos: number | null; intentos: number }> = {}) => ({
    estado,
    ultimo_error,
    codigo_http: extra.codigo_http ?? null,
    eventos_recibidos: extra.eventos_recibidos ?? null,
    fbtrace_id: null,
    intentos: extra.intentos ?? 1,
    event_id: 'cita-agendada-cw1-c7000-20261104',
  });

  it('ok, duplicado, error y nada, como capi.php (CAPI_OK, CAPI_DUPLICADO, CAPI_ERROR);: capi_ok = entregado a la página', () => {
    // la página contesta «recibido» antes de llamar a Meta: 2xx sin events_received es ok.
    assert.deepEqual(clasificarEnvio(terminado('enviado', null, { codigo_http: 200 })), { resultado: 'ok', motivo: null });
    assert.deepEqual(clasificarEnvio(terminado('enviado', null, { codigo_http: 200, eventos_recibidos: 1 })), { resultado: 'ok', motivo: null });
    assert.equal(clasificarEnvio(terminado('enviado', null, { codigo_http: 200, eventos_recibidos: 0 }))?.resultado, 'error');
    assert.equal(clasificarEnvio(terminado('enviado', null))?.resultado, 'error');
    assert.deepEqual(clasificarEnvio(terminado('omitido', 'Duplicado: la misma persona ya tiene la cita de ese día en otro envío (conversación 7001); no se envía otra.')), {
      resultado: 'duplicado',
      motivo: null,
    });
    for (const motivo of [
      'Falta configurar CRM_META_CAPI_PIXEL: no se envió.',
      'El contacto no tiene teléfono ni correo válidos: no hay nada que enviar.',
      'La etiqueta se puso hace más de 7 días: Meta rechaza ese event_time.',
      'un motivo que nadie previó',
    ]) {
      const c = clasificarEnvio(terminado('omitido', motivo));
      assert.equal(c?.resultado, 'error', String(motivo));
      assert.ok(c?.motivo, `con motivo: ${motivo}`);
    }
    // No se intentó, o a propósito no: nada (también la prueba, que con la página no envía).
    for (const motivo of [motivoNoEnviable('apagado'), MOTIVO_PRUEBA_SIN_PAGINA, 'Modo prueba: el contacto no es del equipo; no se envió.', 'La conversación ya no existe en Chatwoot.']) {
      assert.equal(clasificarEnvio(terminado('omitido', motivo)), null, String(motivo));
    }
    assert.equal(clasificarEnvio(terminado('pendiente', null)), null);
    // Fallido: siempre error, con el código HTTP; nunca el texto de la página ni de Meta.
    assert.deepEqual(clasificarEnvio(terminado('fallido', 'Configuración de la página: la página rechazó el secreto compartido (HTTP 401): no se reintenta.', { codigo_http: 401 })), {
      resultado: 'error',
      motivo: 'la conexión del CRM con la página del negocio no está configurada del todo (lo resuelve quien administra el CRM con el negocio)',
    });
    assert.equal(clasificarEnvio(terminado('fallido', 'La página del negocio respondió 404: no se reintenta.', { codigo_http: 404 }))?.motivo, 'la página del negocio rechazó el aviso (HTTP 404)');
    assert.equal(
      clasificarEnvio(terminado('fallido', 'La página del negocio respondió 502: se reintenta.', { codigo_http: 502, intentos: 5 }))?.motivo,
      'la página del negocio no respondió bien tras 5 intentos (última respuesta HTTP 502)',
    );
    // Antes de (filas viejas): el código de Meta.
    assert.equal(clasificarEnvio(terminado('fallido', 'Meta respondió 400 (código 190): no se reintenta.', { codigo_http: 400 }))?.motivo, 'Meta rechazó el evento (HTTP 400, código de Meta 190)');
    assert.equal(clasificarEnvio(terminado('fallido', 'Chatwoot respondió 503 al consultar la conversación.', { intentos: 5 }))?.motivo, 'el CRM no pudo leer este chat en Chatwoot tras 5 intentos');
    assert.equal(clasificarEnvio(terminado('fallido', 'Sin respuesta en el último intento.', { intentos: 5 }))?.motivo, 'la página del negocio no respondió tras 5 intentos');
  });

  it('el interruptor del retorno sigue la convención del repo: solo «encendido» actúa (vacía = apagado), y solo con CRM_META_CAPI en prueba o encendido', () => {
    assert.equal(retornoCapi(PRUEBA), 'encendido');
    assert.equal(retornoCapi(ENCENDIDO), 'encendido');
    assert.equal(retornoCapi({ ...PRUEBA, CRM_META_CAPI_RETORNO: ' Encendido ' } as NodeJS.ProcessEnv), 'encendido');
    const sinRetorno = { ...PRUEBA } as NodeJS.ProcessEnv;
    delete sinRetorno['CRM_META_CAPI_RETORNO'];
    assert.equal(retornoCapi(sinRetorno), 'apagado', 'vacía = apagado');
    assert.equal(retornoCapi({ ...PRUEBA, CRM_META_CAPI_RETORNO: '' } as NodeJS.ProcessEnv), 'apagado');
    assert.equal(retornoCapi(APAGADO), 'apagado');
    assert.equal(retornoCapi({ ...BASE, CRM_META_CAPI: '' } as NodeJS.ProcessEnv), 'apagado');
    assert.equal(retornoCapi({ ...PRUEBA, CRM_META_CAPI_RETORNO: 'apagado' } as NodeJS.ProcessEnv), 'apagado');
    assert.equal(retornoCapi({ ...PRUEBA, CRM_META_CAPI_RETORNO: 'si' } as NodeJS.ProcessEnv), 'desconocido');
  });

  it('el delta pone la del resultado y quita las otras dos capi_* (la etiqueta refleja el último resultado); el ganador de un duplicado decide', () => {
    assert.deepEqual(deltaRetorno('ok'), { quitar: [ETIQUETA_CAPI_DUPLICADO, ETIQUETA_CAPI_ERROR], poner: [ETIQUETA_CAPI_OK] });
    assert.deepEqual(deltaRetorno('duplicado'), { quitar: [ETIQUETA_CAPI_OK, ETIQUETA_CAPI_ERROR], poner: [ETIQUETA_CAPI_DUPLICADO] });
    assert.deepEqual(deltaRetorno('error'), { quitar: [ETIQUETA_CAPI_OK, ETIQUETA_CAPI_DUPLICADO], poner: [ETIQUETA_CAPI_ERROR] });
    const duplicado = { event_id: 'cita-agendada-cw1-c7001-20261104', ultimo_error: 'Duplicado: la misma persona ya tiene la cita de ese día en otro envío (conversación 7000); no se envía otra.' };
    assert.equal(eventIdGanador(duplicado), 'cita-agendada-cw1-c7000-20261104');
    assert.equal(eventIdGanador({ ...duplicado, ultimo_error: 'Duplicado: la misma persona ya tiene la cita de ese día en otro envío; no se envía otra.' }), null);
    assert.equal(resultadoDuplicado({ estado: 'pendiente' }), 'esperar');
    assert.deepEqual(resultadoDuplicado({ estado: 'enviado' }), { resultado: 'duplicado', motivo: null });
    for (const estado of ['fallido', 'omitido']) assert.deepEqual(resultadoDuplicado({ estado }), { resultado: 'error', motivo: MOTIVO_GANADOR_FALLO });
    assert.equal((resultadoDuplicado(null) as { resultado: string }).resultado, 'error');
  });
});

//******************************************//
//****  El retorno, de punta a punta  ****//
//******************************************//

describe(' retorno · etiquetas y nota en Chatwoot', () => {
  it('ok: entregado a la página del negocio (200 «recibido») → capi_ok, sin nota, con un solo delta que solo nombra capi_*', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    assert.equal((await fila(conversacion))[0]!['estado'], 'enviado');
    const r = await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    assert.deepEqual([r.estado, r.etiquetadas, r.notas], ['hecha', 1, 0]);
    assert.deepEqual(deltasDe(e, conversacion), [{ conversacion, quitar: [ETIQUETA_CAPI_DUPLICADO, ETIQUETA_CAPI_ERROR], poner: [ETIQUETA_CAPI_OK] }]);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(conversacion)), [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA]);
    assert.equal(e.chatwoot.notas.length, 0);
  });

  it('duplicado: la misma persona el mismo día en dos conversaciones → capi_ok en la que salió y capi_duplicado en la otra, sin nota', async () => {
    const e = escenario();
    const primera = await citaAgendada(e, ENCENDIDO, {}, T0);
    const segunda = await citaAgendada(e, ENCENDIDO, {}, new Date(T0.getTime() + 1_000));
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    assert.equal(e.meta.llamadas, 1);
    assert.match(String((await fila(segunda.conversacion))[0]!['ultimo_error']), /^Duplicado: /);
    const r = await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    assert.deepEqual([r.etiquetadas, r.notas], [2, 0]);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(primera.conversacion)), [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA]);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(segunda.conversacion)), [ETIQUETA_CAPI_DUPLICADO, ETIQUETA_CITA_AGENDADA]);
    assert.equal(e.chatwoot.notas.length, 0);
  });

  it('error con nota: sin teléfono ni correo, la página rechaza (404), 200 sin «recibido», secreto rechazado (401) y fuera de plazo → capi_error y UNA nota llana sin datos', async () => {
    const e = escenario();
    const sinContacto = await citaAgendada(e, ENCENDIDO, { phone_number: null, email: 'no-es-correo' });
    const rechazada = await citaAgendada(e, ENCENDIDO, { id: OTRO_DEL_EQUIPO });
    e.meta.respuestas = [{ estado: 404, respuesta: null }];
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    const sinConfirmar = await citaAgendada(e, ENCENDIDO, {}, minutos(T0, 2));
    e.meta.respuestas = [{ estado: 200, respuesta: { ok: false, modo: 'json' } }];
    await e.ejecutor.ejecutar(minutos(T0, 3), ENCENDIDO);
    const sinConfig = await citaAgendada(e, ENCENDIDO, { id: OTRO_DEL_EQUIPO }, minutos(T0, 4));
    e.meta.respuestas = [{ estado: 401, respuesta: { ok: false, modo: 'json', error: 'No autorizado (secret no coincide)' } }];
    await e.ejecutor.ejecutar(minutos(T0, 5), ENCENDIDO);
    const vieja = await citaAgendada(e, ENCENDIDO, { id: OTRO_DEL_EQUIPO }, new Date(T0.getTime() - 8 * DIA_MS));
    await e.ejecutor.ejecutar(minutos(T0, 6), ENCENDIDO);
    assert.deepEqual(
      (await Promise.all([sinContacto, rechazada, sinConfirmar, sinConfig, vieja].map(c => fila(c.conversacion)))).map(f => f[0]!['estado']),
      ['omitido', 'fallido', 'fallido', 'fallido', 'omitido'],
    );

    const r = await e.retorno.ejecutar(minutos(T0, 7), ENCENDIDO);
    assert.deepEqual([r.etiquetadas, r.notas], [5, 5]);
    const esperado: [number, RegExp][] = [
      [sinContacto.conversacion, /Motivo: el contacto no tiene teléfono ni correo válidos ni en Chatwoot ni en la ficha del CRM\./],
      [rechazada.conversacion, /Motivo: la página del negocio rechazó el aviso \(HTTP 404\)\./],
      [sinConfirmar.conversacion, /Motivo: la conexión del CRM con la página del negocio no está configurada del todo/],
      [sinConfig.conversacion, /Motivo: la conexión del CRM con la página del negocio no está configurada del todo/],
      [vieja.conversacion, /más de 7 días/],
    ];
    for (const [conversacion, motivo] of esperado) {
      assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(conversacion)), [ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA], `etiquetas de ${conversacion}`);
      const notas = notasDe(e, conversacion);
      assert.equal(notas.length, 1, `una nota en ${conversacion}`);
      const texto = notas[0]!.texto;
      assert.ok(texto.startsWith(PREFIJO_NOTA_CAPI));
      assert.match(texto, motivo);
      assert.match(texto, new RegExp(`Referencia: cita-agendada-cw1-c${conversacion}-\\d{8}\\.`));
      sinDatosPersonales(texto.replace(/cita-agendada-cw1-c\d+-\d{8}/, ''));
    }
    // En la misma vuelta: la etiqueta, buscar la nota de este envío (no está) y dejarla.
    const ops = e.chatwoot.ops.filter(o => o.endsWith(`:${sinContacto.conversacion}`));
    assert.deepEqual(ops.slice(-3), [`delta:${sinContacto.conversacion}`, `mensajes:${sinContacto.conversacion}`, `nota:${sinContacto.conversacion}`]);
  });

  it('apagado: con CRM_META_CAPI apagado no se toca Chatwoot, y lo omitido por apagado tampoco deja nada al volver a encender; CRM_META_CAPI_RETORNO=apagado lo calla', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(T0, 1), APAGADO);
    assert.equal((await fila(conversacion))[0]!['ultimo_error'], 'CRM_META_CAPI apagado: no se envió.');
    for (const entorno of [APAGADO, { ...BASE } as NodeJS.ProcessEnv, { ...BASE, CRM_META_CAPI: 'on' } as NodeJS.ProcessEnv]) {
      assert.equal((await e.retorno.ejecutar(minutos(T0, 2), entorno)).estado, 'apagado');
    }
    assert.deepEqual(e.chatwoot.ops.filter(o => !o.startsWith('leer')), []);
    // Encendido otra vez: lo omitido por apagado no se intentó, así que nada (ni siquiera se lee la conversación).
    const opsAntes = e.chatwoot.ops.length;
    const r = await e.retorno.ejecutar(minutos(T0, 3), ENCENDIDO);
    assert.deepEqual([r.estado, r.etiquetadas, r.notas, r.sinRetorno], ['hecha', 0, 0, 1]);
    assert.deepEqual(e.chatwoot.ops.slice(opsAntes), []);
    // Un envío que sí salió, con el retorno apagado por su interruptor (o con un valor raro): nada.
    const otra = await citaAgendada(e, ENCENDIDO, {}, minutos(T0, 4));
    await e.ejecutor.ejecutar(minutos(T0, 5), ENCENDIDO);
    for (const valor of ['apagado', 'quizas', '']) {
      const r2 = await nuevoRetorno(e.chatwoot).ejecutar(minutos(T0, 6), { ...ENCENDIDO, CRM_META_CAPI_RETORNO: valor } as NodeJS.ProcessEnv);
      assert.equal(r2.estado, 'apagado', valor);
    }
    assert.deepEqual(deltasDe(e, otra.conversacion), []);
    assert.equal(e.chatwoot.notas.length, 0);
  });

  it('un envío omitido que se vuelve a encolar y sale bien recibe capi_ok (el retorno no lo da por cerrado)', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(T0, 1), APAGADO);
    assert.equal((await fila(conversacion))[0]!['estado'], 'omitido');
    assert.deepEqual((await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO)).sinRetorno, 1);
    await pg.query(
      `UPDATE meta_capi_envios SET estado = 'pendiente', intentos = 0, proximo_intento_en = $2, terminado_en = NULL, ultimo_error = NULL
       WHERE chatwoot_conversacion_id = $1`,
      [conversacion, minutos(T0, 3)],
    );
    await e.ejecutor.ejecutar(minutos(T0, 4), ENCENDIDO);
    assert.equal((await fila(conversacion))[0]!['estado'], 'enviado');
    const r = await e.retorno.ejecutar(minutos(T0, 5), ENCENDIDO);
    assert.equal(r.etiquetadas, 1);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(conversacion)), [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA]);
  });

  it('prueba: con la página no sale nada y no deja etiqueta ni nota; lo enviado encendido, con el retorno en prueba, solo al equipo; encendido, sí', async () => {
    const e = escenario();
    // 1. En prueba no sale nada (la página no tiene modo prueba), ni del equipo.
    const omitida = await citaAgendada(e, PRUEBA);
    await e.ejecutor.ejecutar(minutos(T0, 1), PRUEBA);
    assert.equal((await fila(omitida.conversacion))[0]!['ultimo_error'], MOTIVO_PRUEBA_SIN_PAGINA);
    assert.equal(e.meta.llamadas, 0);
    // 2. Encolado y enviado encendido (un cliente), y el retorno ya en prueba.
    const enviada = await citaAgendada(e, ENCENDIDO, { id: CONTACTO_CLIENTE, phone_number: '+57 300 000 0000', email: null }, minutos(T0, 3));
    await e.ejecutor.ejecutar(minutos(T0, 4), ENCENDIDO);
    assert.equal((await fila(enviada.conversacion))[0]!['estado'], 'enviado');

    const r = await e.retorno.ejecutar(minutos(T0, 5), PRUEBA);
    assert.deepEqual([r.etiquetadas, r.notas], [0, 0]);
    assert.deepEqual(e.chatwoot.deltas, []);
    assert.deepEqual(e.chatwoot.notas, []);
    for (const c of [omitida, enviada]) assert.deepEqual(e.chatwoot.etiquetas.get(c.conversacion), [ETIQUETA_CITA_AGENDADA]);
    // Contraste: encendido (otro proceso), la enviada lleva capi_ok; la de prueba sigue sin nada.
    const r2 = await nuevoRetorno(e.chatwoot).ejecutar(minutos(T0, 6), ENCENDIDO);
    assert.deepEqual([r2.etiquetadas, r2.notas], [1, 0]);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(enviada.conversacion)), [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA]);
    assert.deepEqual(e.chatwoot.etiquetas.get(omitida.conversacion), [ETIQUETA_CITA_AGENDADA]);
    assert.deepEqual(e.chatwoot.notas, []);
  });

  it('relectura justo antes de escribir: lo que otra persona puso después no se pierde (tampoco si llega mientras Chatwoot aplica el delta)', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO, {}, T0, ['precio']);
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    // Después de la lectura del ejecutor, una asesora apaga la IA.
    e.chatwoot.etiquetas.set(conversacion, ['precio', ETIQUETA_CITA_AGENDADA, 'ia-apagada']);
    e.chatwoot.asincrono = true;
    await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    const i = e.chatwoot.ops.lastIndexOf(`delta:${conversacion}`);
    assert.equal(e.chatwoot.ops[i - 1], `leer:${conversacion}`, 'se relee la conversación justo antes del delta');
    assert.ok(e.chatwoot.lecturas.at(-1)!.etiquetas.includes('ia-apagada'), 'la relectura ve lo último');
    // Mientras Chatwoot no aplica el trabajo, otra persona añade «queja».
    e.chatwoot.etiquetas.set(conversacion, [...e.chatwoot.etiquetas.get(conversacion)!, 'queja']);
    e.chatwoot.aplicarPendientes();
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(conversacion)), [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA, 'ia-apagada', 'precio', 'queja']);
    for (const d of e.chatwoot.deltas) {
      for (const etiqueta of [...d.quitar, ...d.poner]) assert.ok((ETIQUETAS_RETORNO_CAPI as readonly string[]).includes(etiqueta), `el delta solo nombra capi_*: ${etiqueta}`);
    }
    // La vuelta siguiente lo ve aplicado y no escribe más.
    const r = await e.retorno.ejecutar(minutos(T0, 3), ENCENDIDO);
    assert.deepEqual([r.etiquetadas, e.chatwoot.deltas.length], [0, 1]);
  });

  it('idempotente: varias vueltas y un reinicio no escriben otra vez ni repiten la nota; el mismo resultado otro día no repite la etiqueta pero sí deja la nota de ESE envío', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO, { phone_number: null, email: null });
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    const r1 = await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    assert.deepEqual([r1.etiquetadas, r1.notas], [1, 1]);
    for (const m of [3, 10, 30, 90]) {
      const r = await e.retorno.ejecutar(minutos(T0, m), ENCENDIDO);
      assert.deepEqual([r.etiquetadas, r.notas], [0, 0], `vuelta del minuto ${m}`);
    }
    // Otro proceso (reinicio, sin memoria): relee, la etiqueta está, no escribe.
    const r2 = await nuevoRetorno(e.chatwoot).ejecutar(minutos(T0, 100), ENCENDIDO);
    assert.deepEqual([r2.yaEstaban, r2.etiquetadas, r2.notas], [1, 0, 0]);
    // Al día siguiente vuelve a marcar la cita y sigue sin teléfono: mismo resultado, ya está → nada.
    const dia2 = new Date(T0.getTime() + DIA_MS);
    e.chatwoot.etiquetas.set(conversacion, [ETIQUETA_CAPI_ERROR]);
    await entregar(cuerpoChatwoot({ conversacion, antes: [ETIQUETA_CAPI_ERROR], despues: [ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA] }), ENCENDIDO, dia2);
    e.chatwoot.etiquetas.set(conversacion, [ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA]);
    await e.ejecutor.ejecutar(minutos(dia2, 1), ENCENDIDO);
    assert.equal((await fila(conversacion)).length, 2);
    const r3 = await e.retorno.ejecutar(minutos(dia2, 2), ENCENDIDO);
    assert.deepEqual([r3.yaEstaban, r3.etiquetadas, r3.notas], [0, 0, 1]);
    for (const m of [3, 10]) assert.deepEqual((await e.retorno.ejecutar(minutos(dia2, m), ENCENDIDO)).notas, 0);
    assert.equal(deltasDe(e, conversacion).length, 1);
    const notas = notasDe(e, conversacion).map(n => /Referencia: (\S+)\./.exec(n.texto)![1]);
    assert.deepEqual(notas, (await fila(conversacion)).map(f => f['event_id']), 'una nota por envío, cada una con su referencia');
  });

  it('tras un reinicio: si el receptor vio que Chatwoot puso la etiqueta y una persona la quitó, no se vuelve a poner ni se repite la nota (capi_ok, sin leer Chatwoot)', async () => {
    const e = escenario();
    const error = await citaAgendada(e, ENCENDIDO, { phone_number: null, email: null });
    const ok = await citaAgendada(e, ENCENDIDO, { id: OTRO_DEL_EQUIPO });
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    // Los conversation_updated de los deltas llegan al receptor (035) y quedan en chatwoot_eventos_etiqueta.
    for (const cuerpo of e.chatwoot.eventos.splice(0)) await entregar(cuerpo, ENCENDIDO, minutos(T0, 3));
    // Las asesoras quitaron las etiquetas.
    for (const c of [error, ok]) e.chatwoot.etiquetas.set(c.conversacion, [ETIQUETA_CITA_AGENDADA]);
    const opsAntes = e.chatwoot.ops.length;
    const r = await nuevoRetorno(e.chatwoot).ejecutar(minutos(T0, 20), ENCENDIDO);
    assert.deepEqual([r.yaEstaban, r.etiquetadas, r.notas], [2, 0, 0]);
    const despues = e.chatwoot.ops.slice(opsAntes);
    assert.deepEqual(despues.filter(o => o.startsWith('delta') || o.startsWith('nota')), []);
    assert.deepEqual(despues.filter(o => o.endsWith(`:${ok.conversacion}`)), [], 'capi_ok: ni se lee Chatwoot');
    for (const c of [error, ok]) assert.deepEqual(e.chatwoot.etiquetas.get(c.conversacion), [ETIQUETA_CITA_AGENDADA]);
    assert.equal(notasDe(e, error.conversacion).length, 1, 'la nota se midió en Chatwoot: ya estaba');
  });

  it('error → ok: con capi_error de un envío anterior, el siguiente que sale bien pone capi_ok y quita capi_error, y nada más', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO, { phone_number: null, email: null }, T0, ['precio']);
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(conversacion)), [ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA, 'precio']);
    // La asesora completa el teléfono y al día siguiente vuelve a marcar la cita.
    e.chatwoot.contactos.get(conversacion)!.phone_number = TELEFONO;
    const dia2 = new Date(T0.getTime() + DIA_MS);
    e.chatwoot.etiquetas.set(conversacion, ['precio', ETIQUETA_CAPI_ERROR]);
    await entregar(cuerpoChatwoot({ conversacion, antes: ['precio', ETIQUETA_CAPI_ERROR], despues: ['precio', ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA] }), ENCENDIDO, dia2);
    e.chatwoot.etiquetas.set(conversacion, ['precio', ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA]);
    await e.ejecutor.ejecutar(minutos(dia2, 1), ENCENDIDO);
    assert.deepEqual((await fila(conversacion)).map(f => f['estado']), ['omitido', 'enviado']);
    const r = await e.retorno.ejecutar(minutos(dia2, 2), ENCENDIDO);
    assert.deepEqual([r.etiquetadas, r.notas], [1, 0]);
    assert.deepEqual(deltasDe(e, conversacion).at(-1), { conversacion, quitar: [ETIQUETA_CAPI_DUPLICADO, ETIQUETA_CAPI_ERROR], poner: [ETIQUETA_CAPI_OK] });
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(conversacion)), [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA, 'precio']);
    assert.equal(notasDe(e, conversacion).length, 1, 'solo la nota del error de ayer');
  });

  it('si Chatwoot falla, el envío a Meta no cambia: reintento acotado con espera y, a los 5, queda en el registro; nunca en bucle', async () => {
    const lineas: string[] = [];
    for (const nivel of ['log', 'warn', 'error'] as const) {
      mock.method(Logger.prototype, nivel, (...args: unknown[]) => {
        lineas.push(args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    const antes = JSON.stringify(await fila(conversacion));
    e.chatwoot.fallaDelta = new ErrorChatwootAdministracion(503, 'Chatwoot respondió 503 a POST /bulk_actions');
    let t = minutos(T0, 2);
    const r1 = await e.retorno.ejecutar(t, ENCENDIDO);
    assert.deepEqual([r1.fallidas, deltasDe(e, conversacion).length], [1, 1]);
    // Antes de la espera (30 s) no se reintenta.
    const r2 = await e.retorno.ejecutar(new Date(t.getTime() + 10_000), ENCENDIDO);
    assert.deepEqual([r2.esperando, deltasDe(e, conversacion).length], [1, 1]);
    let abandonadas = 0;
    for (let i = 0; i < 20; i++) {
      t = minutos(t, 15);
      abandonadas += (await e.retorno.ejecutar(t, ENCENDIDO)).abandonadas;
      await e.ejecutor.ejecutar(t, ENCENDIDO);
    }
    assert.equal(deltasDe(e, conversacion).length, MAX_INTENTOS_RETORNO);
    assert.equal(abandonadas, 1);
    assert.equal(JSON.stringify(await fila(conversacion)), antes, 'la fila del envío a Meta no cambió');
    assert.equal(e.meta.llamadas, 1, 'el envío a Meta no se repite');
    // Chatwoot vuelve: en este proceso ya no se intenta (quedó en el registro).
    e.chatwoot.fallaDelta = null;
    for (let i = 0; i < 3; i++) await e.retorno.ejecutar((t = minutos(t, 15)), ENCENDIDO);
    assert.equal(deltasDe(e, conversacion).length, MAX_INTENTOS_RETORNO);
    assert.ok(lineas.some(l => l.includes(`conversación=${conversacion}`) && l.includes('no se reintenta') && l.includes('El envío a Meta no cambia')));

    // La nota falla después de la etiqueta: se deja en la vuelta siguiente, una sola vez.
    const sinContacto = await citaAgendada(e, ENCENDIDO, { id: OTRO_DEL_EQUIPO, phone_number: null, email: null }, t);
    await e.ejecutor.ejecutar(minutos(t, 1), ENCENDIDO);
    const antesNota = JSON.stringify(await fila(sinContacto.conversacion));
    e.chatwoot.fallaNota = new Error('Chatwoot respondió 502 a POST /conversations/:id/messages');
    const rn = await e.retorno.ejecutar(minutos(t, 2), ENCENDIDO);
    assert.deepEqual([rn.etiquetadas, rn.notas, rn.fallidas], [1, 0, 1]);
    e.chatwoot.fallaNota = null;
    for (const m of [3, 4, 10]) await e.retorno.ejecutar(minutos(t, m), ENCENDIDO);
    assert.equal(notasDe(e, sinContacto.conversacion).length, 1);
    assert.equal(deltasDe(e, sinContacto.conversacion).length, 1);
    assert.equal(JSON.stringify(await fila(sinContacto.conversacion)), antesNota);

    // La lectura falla dos veces y después funciona: se etiqueta.
    const lectura = await citaAgendada(e, ENCENDIDO, { id: OTRO_DEL_EQUIPO }, minutos(t, 20 + 24 * 60));
    const t2 = minutos(t, 20 + 24 * 60);
    await e.ejecutor.ejecutar(minutos(t2, 1), ENCENDIDO);
    e.chatwoot.falla = new Error('Chatwoot respondió 503 al consultar la conversación.');
    await e.retorno.ejecutar(minutos(t2, 2), ENCENDIDO);
    await e.retorno.ejecutar(minutos(t2, 3), ENCENDIDO);
    e.chatwoot.falla = null;
    await e.retorno.ejecutar(minutos(t2, 10), ENCENDIDO);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(lectura.conversacion)), [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA]);
    // Ni en los registros: token, teléfono ni correo.
    for (const dato of [TOKEN, TELEFONO, TELEFONO_DIGITOS, CORREO]) assert.equal(lineas.join('\n').includes(dato), false, dato);
  });
});

//****************************************************************//
//**** Correcciones de la auditoría independiente ****//
//****************************************************************//

describe(' retorno · correcciones de la auditoría', () => {
  it('1 · la nota de capi_error no se pierde si cambiarEtiquetas lanza después de que Chatwoot aplicó el delta', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO, { phone_number: null, email: null });
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    e.chatwoot.fallaTrasAplicar = new ErrorChatwootAdministracion(null, 'Chatwoot no respondió a POST /bulk_actions: tiempo agotado');
    const r1 = await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    assert.deepEqual([r1.fallidas, r1.notas], [1, 0]);
    assert.ok(e.chatwoot.etiquetas.get(conversacion)!.includes(ETIQUETA_CAPI_ERROR), 'Chatwoot sí aplicó la etiqueta');
    e.chatwoot.fallaTrasAplicar = null;
    const r2 = await e.retorno.ejecutar(minutos(T0, 3), ENCENDIDO);
    assert.deepEqual([r2.etiquetadas, r2.notas], [0, 1]);
    for (const m of [4, 10]) await e.retorno.ejecutar(minutos(T0, m), ENCENDIDO);
    assert.equal(notasDe(e, conversacion).length, 1);
  });

  it('1 · la nota no se pierde tras un reinicio entre la etiqueta y la nota, ni se duplica aunque haya muchos mensajes después', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO, { phone_number: null, email: null });
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    e.chatwoot.fallaNota = new Error('Chatwoot respondió 502 a POST /conversations/:id/messages');
    const r1 = await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    assert.deepEqual([r1.etiquetadas, r1.notas, r1.fallidas], [1, 0, 1]);
    e.chatwoot.fallaNota = null;
    // El proceso se reinicia antes de reintentar la nota.
    const r2 = await nuevoRetorno(e.chatwoot).ejecutar(minutos(T0, 3), ENCENDIDO);
    assert.deepEqual([r2.etiquetadas, r2.notas], [0, 1]);
    assert.equal(notasDe(e, conversacion).length, 1);
    // 45 mensajes después (la nota queda en la tercera página): otro reinicio la encuentra y no la repite.
    for (let i = 0; i < 45; i++) e.chatwoot.mensaje(conversacion, { content: 'Mensaje [EJEMPLO]', message_type: i % 2, private: false });
    const opsAntes = e.chatwoot.ops.length;
    const r3 = await nuevoRetorno(e.chatwoot).ejecutar(minutos(T0, 30), ENCENDIDO);
    assert.deepEqual([r3.yaEstaban, r3.etiquetadas, r3.notas], [1, 0, 0]);
    assert.equal(e.chatwoot.ops.slice(opsAntes).filter(o => o === `mensajes:${conversacion}`).length, 3, 'tres páginas hacia atrás');
    assert.equal(notasDe(e, conversacion).length, 1);
  });

  it('2 · duplicado sin envío real: espera al ganador; si el ganador falla, capi_error con la nota llana (no capi_duplicado)', async () => {
    const e = escenario();
    e.meta.respuestas = [{ estado: 500, respuesta: { error: { code: 2 } } }, { estado: 400, respuesta: { error: { code: 100 } } }];
    const ganadora = await citaAgendada(e, ENCENDIDO, {}, T0);
    const duplicada = await citaAgendada(e, ENCENDIDO, {}, new Date(T0.getTime() + 1_000));
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    assert.equal((await fila(ganadora.conversacion))[0]!['estado'], 'pendiente');
    assert.match(String((await fila(duplicada.conversacion))[0]!['ultimo_error']), new RegExp(`\\(conversación ${ganadora.conversacion}\\)`));
    const r1 = await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    assert.deepEqual([r1.esperando, r1.etiquetadas], [1, 0], 'el ganador sigue pendiente: se espera');
    assert.deepEqual(e.chatwoot.deltas, []);
    await e.ejecutor.ejecutar(minutos(T0, 10), ENCENDIDO);
    assert.equal((await fila(ganadora.conversacion))[0]!['estado'], 'fallido');
    await e.retorno.ejecutar(minutos(T0, 11), ENCENDIDO);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(duplicada.conversacion)), [ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA]);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(ganadora.conversacion)), [ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA]);
    const [nota] = notasDe(e, duplicada.conversacion);
    assert.match(nota!.texto, new RegExp(`Motivo: ${MOTIVO_GANADOR_FALLO}\\.`));
    assert.equal(e.chatwoot.etiquetas.get(duplicada.conversacion)!.includes(ETIQUETA_CAPI_DUPLICADO), false);
  });

  it('3 · antes de reenviar una etiqueta sin ver aplicada, mira la huella del receptor: lo que una persona quitó no se repone', async () => {
    const e = escenario();
    const { conversacion } = await citaAgendada(e, ENCENDIDO);
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    e.chatwoot.asincrono = true;
    await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    e.chatwoot.aplicarPendientes();
    for (const cuerpo of e.chatwoot.eventos.splice(0)) await entregar(cuerpo, ENCENDIDO, minutos(T0, 3));
    // Una asesora la quita antes de que el retorno la vea.
    e.chatwoot.etiquetas.set(conversacion, [ETIQUETA_CITA_AGENDADA]);
    for (const m of [10, 20, 40]) await e.retorno.ejecutar(minutos(T0, m), ENCENDIDO);
    assert.equal(deltasDe(e, conversacion).length, 1, 'no se reenvía');
    assert.deepEqual(e.chatwoot.etiquetas.get(conversacion), [ETIQUETA_CITA_AGENDADA]);
  });

  it('5 · una vuelta buena rearma el aviso de fallo inesperado', async () => {
    const avisos: string[] = [];
    mock.method(Logger.prototype, 'warn', (...args: unknown[]) => {
      avisos.push(String(args[0]));
    });
    let rota = true;
    const base = db();
    const dbDoble = { ...base, query: (texto: string, params?: unknown[]) => (rota ? Promise.reject(new Error('la base no responde')) : base.query(texto, params)) };
    const chatwoot = new ChatwootDoble();
    const retorno = new RetornoMetaCapiChatwoot(dbDoble as never, { modoProceso: 'api' } as never, chatwoot, chatwoot, chatwoot, chatwoot);
    const fallos = () => avisos.filter(a => a.startsWith('La vuelta del retorno a Chatwoot falló')).length;
    await retorno.ejecutar(T0, ENCENDIDO);
    await retorno.ejecutar(T0, ENCENDIDO);
    assert.equal(fallos(), 1, 'el mismo fallo se avisa una vez');
    rota = false;
    assert.equal((await retorno.ejecutar(T0, ENCENDIDO)).estado, 'hecha');
    rota = true;
    await retorno.ejecutar(T0, ENCENDIDO);
    assert.equal(fallos(), 2, 'tras una vuelta buena, el fallo nuevo se vuelve a avisar');
  });

  it('6 · la etiqueta refleja el último resultado: poner una capi_* quita las otras dos', async () => {
    const e = escenario();
    const exDuplicada = await citaAgendada(e, ENCENDIDO, {}, T0, [ETIQUETA_CAPI_DUPLICADO, 'precio']);
    const exOk = await citaAgendada(e, ENCENDIDO, { id: OTRO_DEL_EQUIPO, phone_number: null, email: null }, T0, [ETIQUETA_CAPI_OK]);
    await e.ejecutor.ejecutar(minutos(T0, 1), ENCENDIDO);
    await e.retorno.ejecutar(minutos(T0, 2), ENCENDIDO);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(exDuplicada.conversacion)), [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA, 'precio']);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(exOk.conversacion)), [ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA]);
    assert.equal(notasDe(e, exOk.conversacion).length, 1);
  });
});

//*****************************************************************//
//****  El receptor no se dispara con capi_* (sin bucle)  ****//
//*****************************************************************//

describe(' retorno · el receptor de etiquetas ignora capi_*', () => {
  const CON_REGLAS = { ...ENCENDIDO, CRM_PIPELINE_ACCIONES: 'encendido' } as NodeJS.ProcessEnv;
  const regla = (etiqueta: string) =>
    pg.query(`INSERT INTO etiqueta_reglas (id, cuenta_id, etiqueta, tipo, nombre, url) VALUES ($1, $2, $3, 'webhook', 'Aviso [EJEMPLO]', 'https://ejemplo.invalid/gancho')`, [
      randomUUID(),
      cuentaId,
      etiqueta,
    ]);
  const contar = async () => {
    const envios = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM meta_capi_envios`);
    const acciones = await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM etiqueta_acciones_pendientes`);
    return [Number(envios.rows[0]!.n), Number(acciones.rows[0]!.n)];
  };
  /** Lo que Chatwoot devuelve al receptor por los deltas del CRM: los que añaden no disparan nada; los que solo quitan, no se procesan. */
  async function entregarDeltas(e: ReturnType<typeof escenario>, ahora: Date): Promise<number> {
    const eventos = e.chatwoot.eventos.splice(0);
    for (const cuerpo of eventos) {
      const { previous_value: antes, current_value: despues } = JSON.parse(cuerpo).changed_attributes[0].label_list as { previous_value: string[]; current_value: string[] };
      const r = await entregar(cuerpo, CON_REGLAS, ahora);
      if (despues.some(x => !antes.includes(x))) assert.deepEqual([r.procesado, r.encoladas, r.cortadas, r.metaCapi], [true, 0, 0, 0], cuerpo.slice(0, 80));
      else assert.deepEqual([r.procesado, r.motivo], [false, 'No se añadió ninguna etiqueta: no se dispara nada.']);
    }
    return eventos.length;
  }

  it('capi_ok, capi_duplicado y capi_error (y las que el delta quita) no encolan acciones ni otro envío a Meta con CRM_PIPELINE_ACCIONES encendido; y no hay bucle', async () => {
    await regla(ETIQUETA_CITA_AGENDADA);
    const e = escenario();
    const ok = await citaAgendada(e, CON_REGLAS, {}, T0);
    assert.deepEqual([ok.r.encoladas, ok.r.metaCapi], [1, 1], 'cita-agendada sí dispara su regla y un envío');
    const duplicada = await citaAgendada(e, CON_REGLAS, {}, new Date(T0.getTime() + 1_000));
    const conError = await citaAgendada(e, CON_REGLAS, { id: OTRO_DEL_EQUIPO, phone_number: null, email: null }, new Date(T0.getTime() + 2_000), [ETIQUETA_CAPI_OK]);
    await e.ejecutor.ejecutar(minutos(T0, 1), CON_REGLAS);
    await e.retorno.ejecutar(minutos(T0, 2), CON_REGLAS);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(ok.conversacion)), [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA]);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(duplicada.conversacion)), [ETIQUETA_CAPI_DUPLICADO, ETIQUETA_CITA_AGENDADA]);
    assert.deepEqual(ordenadas(e.chatwoot.etiquetas.get(conError.conversacion)), [ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA], 'el último resultado: capi_error quita capi_ok');

    const antes = await contar();
    assert.deepEqual(antes, [3, 3]);
    assert.equal(await entregarDeltas(e, minutos(T0, 3)), 4, 'tres que añaden y uno que solo quita capi_ok');
    assert.deepEqual(await contar(), antes);

    // Error → ok en la misma conversación al día siguiente.
    e.chatwoot.contactos.get(conError.conversacion)!.phone_number = TELEFONO;
    const dia2 = new Date(T0.getTime() + DIA_MS);
    await entregar(cuerpoChatwoot({ conversacion: conError.conversacion, antes: [ETIQUETA_CAPI_ERROR], despues: [ETIQUETA_CAPI_ERROR, ETIQUETA_CITA_AGENDADA] }), CON_REGLAS, dia2);
    await e.ejecutor.ejecutar(minutos(dia2, 1), CON_REGLAS);
    await e.retorno.ejecutar(minutos(dia2, 2), CON_REGLAS);
    assert.equal(await entregarDeltas(e, minutos(dia2, 3)), 2, 'el guardado que quita capi_error y el que pone capi_ok');
    const despues = await contar();
    assert.deepEqual(despues, [4, 4], 'solo el cita-agendada del día 2');

    // Sin bucle: más vueltas del ejecutor y del retorno, y lo que devuelvan al receptor, no generan nada.
    const llamadasMeta = e.meta.llamadas;
    const deltas = e.chatwoot.deltas.length;
    for (const m of [4, 5, 10, 30]) {
      await e.ejecutor.ejecutar(minutos(dia2, m), CON_REGLAS);
      await e.retorno.ejecutar(minutos(dia2, m), CON_REGLAS);
      await entregarDeltas(e, minutos(dia2, m));
    }
    assert.equal(e.meta.llamadas, llamadasMeta);
    assert.equal(e.chatwoot.deltas.length, deltas);
    assert.deepEqual(await contar(), despues);
  });

  it('una regla de /panel/equipos sobre capi_ok, capi_duplicado o capi_error nunca se ejecuta (el evento sí queda, como huella del retorno)', async () => {
    for (const etiqueta of [...ETIQUETAS_RETORNO_CAPI, ETIQUETA_CITA_AGENDADA]) await regla(etiqueta);
    let conversacion = 7900;
    for (const etiqueta of ETIQUETAS_RETORNO_CAPI) {
      conversacion += 1;
      const r = await entregar(cuerpoChatwoot({ conversacion, antes: [ETIQUETA_CITA_AGENDADA], despues: [ETIQUETA_CITA_AGENDADA, etiqueta] }), CON_REGLAS, T0);
      assert.deepEqual([r.procesado, r.encoladas, r.cortadas, r.metaCapi], [true, 0, 0, 0], etiqueta);
      const huella = await pg.query(`SELECT 1 FROM chatwoot_eventos_etiqueta WHERE chatwoot_conversacion_id = $1 AND $2::varchar = ANY (etiquetas_anadidas)`, [conversacion, etiqueta]);
      assert.equal(huella.rows.length, 1, `queda el evento de ${etiqueta}`);
    }
    // Con otra etiqueta en el mismo evento, esa sí sigue su regla.
    const mixto = await entregar(cuerpoChatwoot({ conversacion: 7950, antes: [], despues: [ETIQUETA_CAPI_OK, ETIQUETA_CITA_AGENDADA] }), CON_REGLAS, T0);
    assert.deepEqual([mixto.encoladas, mixto.metaCapi], [1, 1]);
    const acciones = await pg.query<{ etiqueta: string }>(`SELECT etiqueta FROM etiqueta_acciones_pendientes`);
    assert.deepEqual(acciones.rows.map(a => a.etiqueta), [ETIQUETA_CITA_AGENDADA]);
  });
});

//******************************************************************//
//****  La nota no despierta al agente ni cuenta como respuesta  ****//
//******************************************************************//

describe(' retorno · registro en la API, nota privada y métricas', () => {
  it('AppModule registra el retorno y todo lo que inyecta (consulta, delta de etiquetas y notas privadas); worker y apagado no arrancan el bucle', async () => {
    const proveedores = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) as unknown[];
    assert.ok(PROVEEDORES_META_CAPI.includes(RetornoMetaCapiChatwoot as never));
    assert.ok(proveedores.includes(RetornoMetaCapiChatwoot));
    const dependencias = (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, RetornoMetaCapiChatwoot) as { index: number; param: unknown }[]).map(d => d.param);
    assert.deepEqual(new Set(dependencias), new Set([BaseDatos, Configuracion, ConsultaChatwoot, AdministracionChatwoot, NotasPrivadasChatwoot, LectorMensajesChatwoot]));
    for (const d of dependencias) assert.ok(proveedores.includes(d), `${(d as { name?: string }).name} no está registrado en AppModule`);

    const programados: number[] = [];
    mock.method(globalThis, 'setTimeout', ((_: () => void, ms: number) => {
      programados.push(ms);
      return { unref() {} } as unknown as NodeJS.Timeout;
    }) as never);
    const anterior = { capi: process.env['CRM_META_CAPI'], retorno: process.env['CRM_META_CAPI_RETORNO'] };
    try {
      const chatwoot = new ChatwootDoble();
      process.env['CRM_META_CAPI'] = 'prueba';
      delete process.env['CRM_META_CAPI_RETORNO'];
      process.env['CRM_META_CAPI_RETORNO'] = 'encendido';
      new RetornoMetaCapiChatwoot(db() as never, { modoProceso: 'worker' } as never, chatwoot, chatwoot, chatwoot, chatwoot).onModuleInit();
      assert.deepEqual(programados, [], 'el worker no lo corre');
      delete process.env['CRM_META_CAPI'];
      nuevoRetorno(chatwoot).onModuleInit();
      assert.deepEqual(programados, [], 'CRM_META_CAPI apagado (por defecto): nada');
      process.env['CRM_META_CAPI'] = 'prueba';
      process.env['CRM_META_CAPI_RETORNO'] = 'apagado';
      nuevoRetorno(chatwoot).onModuleInit();
      assert.deepEqual(programados, [], 'CRM_META_CAPI_RETORNO=apagado: nada');
      delete process.env['CRM_META_CAPI_RETORNO'];
      nuevoRetorno(chatwoot).onModuleInit();
      assert.deepEqual(programados, [], 'CRM_META_CAPI_RETORNO vacía: apagado (convención del repo)');
      process.env['CRM_META_CAPI_RETORNO'] = 'encendido';
      nuevoRetorno(chatwoot).onModuleInit();
      assert.deepEqual(programados, [CADA_MS_RETORNO], 'prueba y retorno encendido: corre');
    } finally {
      for (const [clave, valor] of [['CRM_META_CAPI', anterior.capi], ['CRM_META_CAPI_RETORNO', anterior.retorno]] as const) {
        if (valor === undefined) delete process.env[clave];
        else process.env[clave] = valor;
      }
    }
  });

  it('la nota es privada y, tal como la guarda Chatwoot, no cuenta como respuesta de una persona en el CRM (el mismo texto en público sí contaría)', () => {
    const texto = textoNotaCapi({ fbtrace_id: 'AbC_trace-123', event_id: 'cita-agendada-cw1-c7000-20261104' }, 'el contacto no tiene teléfono ni correo válidos en Chatwoot');
    assert.deepEqual(cuerpoNotaPrivada(texto), { content: texto, message_type: 'outgoing', private: true, content_type: 'text' });
    const base = conversacionNueva({ id: 7000, inbox_id: 4, status: 'pending', created_at: 1_770_000_000 } as ConversacionChatwootLeida, null);
    const cliente: MensajeChatwootLeido = { id: 1, content: 'Hola [EJEMPLO]', message_type: 0, created_at: 1_770_000_010, sender: { id: 40, type: 'contact' } };
    // Escrita con CHATWOOT_TOKEN («Sistema · CRM administración»), aunque ese usuario no esté en CHATWOOT_USUARIOS_TECNICOS.
    const nota: MensajeChatwootLeido = { id: 2, content: texto, message_type: 1, private: true, created_at: 1_770_000_020, sender: { id: 7, type: 'user', name: 'Sistema · CRM administración' } };
    const conNota = acumular(base, [cliente, nota], new Set());
    assert.deepEqual([conNota.primeraAsesora, conNota.asesoras, conNota.ultimoNegocio], [null, {}, null]);
    const publico = acumular(base, [cliente, { ...nota, private: false }], new Set());
    assert.equal(publico.primeraAsesora, 1_770_000_020_000, 'control: en público sí contaría');
  });
});
