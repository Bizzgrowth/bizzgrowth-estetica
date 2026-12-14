import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { type INestApplication, type LoggerService, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import {
  MATRIZ_ROLES,
  PERMISO_CONEXIONES,
  capasQueFaltan,
  textoFaltaActivar,
  validarEntradaProbarMetaLinea,
  type EstadoConexiones,
  type NombreRol,
} from '../../contratos/src/index';
import type { ConversacionChatwootLeida } from '../src/integraciones/lector-chatwoot';
import { CasosAjustes } from '../src/modulos/ajustes/casos-ajustes';
import { CasosConexiones, OPCIONES_CONEXIONES } from '../src/modulos/conexiones/casos-conexiones';
import { AvisosMarketing } from '../src/modulos/conectores-servicios/avisos-marketing';
import { ControladorConexiones, PERMISO_META_LINEA } from '../src/modulos/conexiones/controlador-conexiones';
import { EjecutorMetaCapi, type PuertoMetaCapi } from '../src/modulos/meta-capi/ejecutor-meta-capi';
import { ProbadorMetaCapi, respuestaMetaEnRegistro } from '../src/modulos/meta-capi/prueba-meta-capi';
import { MOTIVO_APAGADO_PANEL, MOTIVO_LINEA_APAGADA, MOTIVO_PRUEBA_SIN_PAGINA, MOTIVO_SIN_LINEA, diaBogota } from '../src/modulos/meta-capi/reglas-meta-capi';
import { clasificarEnvio } from '../src/modulos/meta-capi/reglas-retorno-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador, SelladorBusqueda } from '../src/nucleo/cifrador';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * «Enviar citas a Meta» por línea de WhatsApp (también QR), con el estado real de las tres capas
 * (General = `CRM_META_CAPI`, Cuenta = `meta_capi_activo`, Línea = `meta_capi_lineas`) y «Probar». Contra PostgreSQL
 * real (PGlite, con la 161 del migrador) y la guardia real por HTTP; Chatwoot y la página del negocio son dobles.
 * NINGUNA prueba sale a la red. Lo que se fija:
 *  · la matriz: un evento real sale SOLO con General «encendido», la Cuenta y la línea activas;
 *  · la garantía de la demo: General activo (o «prueba») con la Cuenta apagada ⇒ cero eventos reales; solo la prueba
 *    del botón, con el contacto de prueba del equipo y el código de prueba;
 *  · el aviso de una línea por QR: sin `ctwa_clid` y sin leer sus mensajes;
 *  · sin conversación no hay línea: no sale;
 *  · la API expone por línea el «Envío real» y lo que falta; el interruptor audita y respeta el General;
 *  · permisos: solo Dirección y Administración (`ajuste:cuenta`), con 403 sin llegar al caso de uso.
 * Datos [EJEMPLO]; el teléfono y el correo del contacto de prueba son inventados.
 */

const SECRETO_PAGINA = 'secretoPaginaInventado_Prueba_2026';
const URL_PAGINA = 'https://pagina.ejemplo.invalid/api/capi.php';
const CONTACTO_EQUIPO = 501;
const TELEFONO_EQUIPO = '+573000000501';
const CODIGO = 'TEST12345';
const BASE = {
  CHATWOOT_CUENTA_ID: '1',
  CRM_META_CAPI_PAGINA_URL: URL_PAGINA,
  CRM_META_CAPI_PAGINA_SECRETO: SECRETO_PAGINA,
  CRM_META_CAPI_PRUEBA_CONTACTOS: `${CONTACTO_EQUIPO}`,
} as NodeJS.ProcessEnv;
const ENCENDIDO = { ...BASE, CRM_META_CAPI: 'encendido' } as NodeJS.ProcessEnv;
const PRUEBA = { ...BASE, CRM_META_CAPI: 'prueba' } as NodeJS.ProcessEnv;
const APAGADO = { ...BASE, CRM_META_CAPI: 'apagado' } as NodeJS.ProcessEnv;
const TOPES = { apagado: APAGADO, prueba: PRUEBA, encendido: ENCENDIDO } as const;

/** Bandejas: la 4 oficial, la 7 por QR (el webhook de Evolution). */
const QR = 7;
const OFICIAL = 4;

let pg: PGlite;
let cuentaId: string;
let direccion: string;
let conversacion = 9000;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  direccion = await crearUsuario(pg, cuentaId, 'Dirección [EJEMPLO]');
  await pg.query(`UPDATE usuarios SET rol = 'owner', cuenta_id = NULL WHERE id = $1`, [direccion]);
});

after(async () => {
  await pg.close();
});

afterEach(async () => {
  await pg.query(`UPDATE meta_capi_envios SET estado = 'omitido', terminado_en = now(), ultimo_error = 'fin de la prueba' WHERE estado = 'pendiente'`);
  await pg.query(`UPDATE meta_capi_envios SET chatwoot_contacto_id = NULL, dia_bogota = NULL`);
});

const db = () => baseConTransaccion(pg);
const cuenta = (activo: boolean) => pg.query(`UPDATE ajustes_cuenta SET meta_capi_activo = $2 WHERE cuenta_id = $1`, [cuentaId, activo]);
const linea = (bandeja: number, activo: boolean) =>
  pg.query(
    `INSERT INTO meta_capi_lineas (cuenta_id, bandeja_id, activo) VALUES ($1, $2, $3) ON CONFLICT (cuenta_id, bandeja_id) DO UPDATE SET activo = EXCLUDED.activo`,
    [cuentaId, bandeja, activo],
  );

/** Doble de Chatwoot: la conversación (de la bandeja que se diga) y el contacto de prueba. */
class ChatwootDoble {
  readonly bandejas = new Map<number, number>();
  readonly contactosPedidos: number[] = [];
  async conversacion(id: number): Promise<ConversacionChatwootLeida> {
    // Un contacto por conversación: el candado por contacto y día (051) no mezcla las pruebas.
    const sender = { id, phone_number: '+573000000777', email: 'persona@ejemplo.invalid', name: 'Persona Inventada' };
    return { id, inbox_id: this.bandejas.get(id) ?? OFICIAL, status: 'open', created_at: 1_760_000_000, custom_attributes: {}, meta: { sender } } as ConversacionChatwootLeida;
  }
  async contacto(id: number) {
    this.contactosPedidos.push(id);
    return { id, phone_number: TELEFONO_EQUIPO, email: 'equipo@ejemplo.invalid', name: 'Equipo Prueba', additional_attributes: { city: 'zona del negocio' } };
  }
}

/** Doble de la página del negocio: guarda lo que recibe; su registro lo arma la prueba. */
class PaginaDoble implements PuertoMetaCapi {
  readonly llamadas: Record<string, string>[] = [];
  registro = '';
  lecturas = 0;
  async enviar(datos: { cuerpo: Record<string, string> }) {
    this.llamadas.push({ ...datos.cuerpo });
    return { estado: 200, respuesta: { ok: true, recibido: true } };
  }
  async leerRegistro() {
    this.lecturas += 1;
    return { estado: 200, texto: this.registro };
  }
}

/** Mensajes de Chatwoot: el primero trae un clic de anuncio (para ver que en una línea por QR NO se lee). */
class MensajesDoble {
  readonly leidas: number[] = [];
  async primerosMensajes(id: number) {
    this.leidas.push(id);
    return [{ id: 1, message_type: 0, private: false, content_attributes: { referral: { ctwa_clid: 'AfhcQdP2E4A8wWpeb1FqUzUi' } } }];
  }
}

function escenario() {
  const chatwoot = new ChatwootDoble();
  const pagina = new PaginaDoble();
  const mensajes = new MensajesDoble();
  const sincronizador = { lineasQrAlDia: async () => new Set([QR]), bandejasRedesAlDia: async () => new Map() };
  const ejecutor = new EjecutorMetaCapi(db() as never, { modoProceso: 'api' } as never, chatwoot, pagina, mensajes, null, null, sincronizador as never);
  const probador = new ProbadorMetaCapi(db() as never, chatwoot, pagina, new Auditor(db() as never));
  probador.esperar = async () => undefined;
  return { chatwoot, pagina, mensajes, ejecutor, probador };
}

/** Una cita encolada (como la deja la etiqueta o la etapa) en una conversación de esa bandeja. */
async function encolar(e: ReturnType<typeof escenario>, bandeja: number, ahora = new Date()): Promise<number> {
  const id = conversacion++;
  e.chatwoot.bandejas.set(id, bandeja);
  await pg.query(
    `INSERT INTO meta_capi_envios (id, cuenta_id, chatwoot_conversacion_id, etiqueta, event_name, event_id, event_time, modo, max_intentos, proximo_intento_en, creado_en, actualizado_en)
     VALUES ($1, $2, $3, 'cita-agendada', 'Schedule', $4, $5, 'encendido', 5, $5, $5, $5)`,
    [randomUUID(), cuentaId, id, `cita-agendada-cw1-c${id}-${diaBogota(ahora)}`, ahora.toISOString()],
  );
  return id;
}

async function fila(conv: number) {
  return (await pg.query<{ estado: string; ultimo_error: string | null }>(`SELECT estado, ultimo_error FROM meta_capi_envios WHERE chatwoot_conversacion_id = $1`, [conv])).rows[0]!;
}

const enUnMinuto = () => new Date(Date.now() + 60_000);

describe('las tres capas (regla pura)', () => {
  it('lo que falta, en orden; «Solo pruebas» no deja salir eventos reales; el texto de la pantalla', () => {
    assert.deepEqual(capasQueFaltan('activo', true, true), []);
    assert.deepEqual(capasQueFaltan('solo_pruebas', true, true), ['general']);
    assert.deepEqual(capasQueFaltan('inactivo', false, false), ['general', 'cuenta', 'linea']);
    assert.deepEqual(capasQueFaltan('activo', false, true), ['cuenta']);
    assert.equal(textoFaltaActivar(['general', 'linea']), 'Falta activar: General, Esta línea');
  });

  it('el código de prueba: opcional; si viene, con la forma de Meta', () => {
    assert.deepEqual(validarEntradaProbarMetaLinea({}).valor, { codigoPrueba: null });
    assert.deepEqual(validarEntradaProbarMetaLinea({ codigoPrueba: ' TEST12345 ' }).valor, { codigoPrueba: 'TEST12345' });
    assert.equal(validarEntradaProbarMetaLinea({ codigoPrueba: 'TEST 123; DROP' }).valor, null);
  });
});

describe('el ejecutor: sale solo con General, Cuenta y Línea', () => {
  it('la matriz: 3 topes × Cuenta × Línea; un evento real SOLO con encendido + Cuenta + Línea', async () => {
    for (const [tope, entorno] of Object.entries(TOPES)) {
      for (const conCuenta of [false, true]) {
        for (const conLinea of [false, true]) {
          await cuenta(conCuenta);
          await linea(OFICIAL, conLinea);
          const e = escenario();
          const conv = await encolar(e, OFICIAL);
          await e.ejecutor.ejecutar(enUnMinuto(), entorno);
          const debe = tope === 'encendido' && conCuenta && conLinea;
          assert.equal(e.pagina.llamadas.length, debe ? 1 : 0, `${tope} cuenta=${conCuenta} línea=${conLinea}`);
          const f = await fila(conv);
          assert.equal(f.estado, debe ? 'enviado' : 'omitido', `${tope} cuenta=${conCuenta} línea=${conLinea}`);
          if (!debe && tope === 'encendido') assert.equal(f.ultimo_error, conCuenta ? MOTIVO_LINEA_APAGADA : MOTIVO_APAGADO_PANEL);
          if (tope === 'prueba') assert.equal(f.ultimo_error, MOTIVO_PRUEBA_SIN_PAGINA);
        }
      }
    }
  });

  it('sin fila, toda línea envía (también una QR nueva); la apagada en Conexiones no', async () => {
    await cuenta(true);
    await pg.query(`DELETE FROM meta_capi_lineas WHERE cuenta_id = $1`, [cuentaId]);
    const nueva = escenario();
    const qr = await encolar(nueva, QR);
    const oficial = await encolar(nueva, OFICIAL);
    await nueva.ejecutor.ejecutar(enUnMinuto(), ENCENDIDO);
    assert.equal(nueva.pagina.llamadas.length, 2, 'sin fila: las dos líneas envían');
    assert.equal((await fila(qr)).estado, 'enviado');
    assert.equal((await fila(oficial)).estado, 'enviado');
    await linea(OFICIAL, false);
    const e = escenario();
    const conv = await encolar(e, OFICIAL);
    await e.ejecutor.ejecutar(enUnMinuto(), ENCENDIDO);
    assert.equal(e.pagina.llamadas.length, 0);
    assert.deepEqual(await fila(conv), { estado: 'omitido', ultimo_error: MOTIVO_LINEA_APAGADA });
    // Sin etiqueta ni nota de vuelta en Chatwoot: se apagó a propósito.
    assert.equal(clasificarEnvio({ estado: 'omitido', ultimo_error: MOTIVO_LINEA_APAGADA, codigo_http: null, intentos: 1 } as never), null);
  });

  it('línea por QR activa: sale con teléfono, correo, nombre y ciudad, SIN ctwa_clid y sin leer sus mensajes; la oficial sí lo lleva', async () => {
    await cuenta(true);
    await linea(QR, true);
    await linea(OFICIAL, true);
    const e = escenario();
    const qr = await encolar(e, QR);
    const oficial = await encolar(e, OFICIAL);
    await e.ejecutor.ejecutar(enUnMinuto(), ENCENDIDO);
    assert.equal(e.pagina.llamadas.length, 2);
    const [delQr, deLaOficial] = e.pagina.llamadas;
    assert.equal(delQr!['phone'], '+573000000777');
    assert.equal(delQr!['email'], 'persona@ejemplo.invalid');
    assert.equal(delQr!['full_name'], 'Persona Inventada');
    assert.equal('ctwa_clid' in delQr!, false, 'una línea por QR no tiene clic de anuncio');
    assert.equal('test_event_code' in delQr!, false, 'un evento real nunca lleva código de prueba');
    assert.equal(deLaOficial!['ctwa_clid'], 'AfhcQdP2E4A8wWpeb1FqUzUi');
    assert.deepEqual(e.mensajes.leidas, [oficial], 'los mensajes de la QR no se leen');
    assert.equal((await fila(qr)).estado, 'enviado');
  });

  it('línea por QR apagada: omitida sin llamar a la página; si no se sabe cuáles son QR, se reintenta', async () => {
    await cuenta(true);
    await linea(QR, false);
    const e = escenario();
    const conv = await encolar(e, QR);
    await e.ejecutor.ejecutar(enUnMinuto(), ENCENDIDO);
    assert.equal(e.pagina.llamadas.length, 0);
    assert.deepEqual(await fila(conv), { estado: 'omitido', ultimo_error: MOTIVO_LINEA_APAGADA });

    await linea(QR, true);
    const roto = escenario();
    const ejecutor = new EjecutorMetaCapi(db() as never, { modoProceso: 'api' } as never, roto.chatwoot, roto.pagina, roto.mensajes, null, null, {
      lineasQrAlDia: async () => Promise.reject(new Error('Chatwoot no contesta')),
      bandejasRedesAlDia: async () => new Map(),
    } as never);
    const otra = await encolar(roto, QR);
    const r = await ejecutor.ejecutar(enUnMinuto(), ENCENDIDO);
    assert.deepEqual([r.enviados, r.reintentos], [0, 1]);
    assert.equal(roto.pagina.llamadas.length, 0);
    assert.equal((await fila(otra)).estado, 'pendiente');
  });

  it('sin conversación de Chatwoot no hay línea: no sale (ni se abre la ficha)', async () => {
    await cuenta(true);
    const e = escenario();
    const lead = randomUUID();
    const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
    const sellador = new SelladorBusqueda({ hmacClave: randomBytes(32) } as never);
    await pg.query(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo')`,
      [lead, cuentaId, cifrador.cifrar('Lead Inventado'), cifrador.cifrar('+573000000098'), sellador.hash('+573000000098')],
    );
    await pg.query(
      `INSERT INTO meta_capi_envios (id, cuenta_id, chatwoot_conversacion_id, lead_id, origen, etiqueta, event_name, event_id, event_time, modo, max_intentos, proximo_intento_en, creado_en, actualizado_en)
       VALUES ($1, $2, NULL, $3, 'lote', 'cita-agendada', 'Schedule', $4, now(), 'encendido', 5, now(), now(), now())`,
      [randomUUID(), cuentaId, lead, `cita-agendada-l${lead}-${diaBogota(new Date())}`],
    );
    await e.ejecutor.ejecutar(enUnMinuto(), ENCENDIDO);
    assert.equal(e.pagina.llamadas.length, 0);
    const f = (await pg.query<{ estado: string; ultimo_error: string }>(`SELECT estado, ultimo_error FROM meta_capi_envios WHERE event_id = $1`, [`cita-agendada-l${lead}-${diaBogota(new Date())}`])).rows[0]!;
    assert.deepEqual([f.estado, f.ultimo_error], ['omitido', MOTIVO_SIN_LINEA]);
  });
});

describe('«Probar» y la garantía de la demo', () => {
  const datos = () => ({ cuentaId, actorId: direccion, solicitudId: randomUUID(), bandeja: { id: QR, nombre: 'WhatsApp QR · Sede [EJEMPLO]', tipo: 'qr' as const } });

  it('General activo + Cuenta APAGADA: cero eventos reales; «Probar» manda UNO, de prueba, con el contacto del equipo', async () => {
    await cuenta(false);
    await linea(QR, true);
    await linea(OFICIAL, true);
    const e = escenario();
    const real1 = await encolar(e, QR);
    const real2 = await encolar(e, OFICIAL);
    const r = await e.probador.probar(datos(), { codigoPrueba: CODIGO }, new Date(), ENCENDIDO);
    await e.ejecutor.ejecutar(enUnMinuto(), ENCENDIDO);
    // Una sola salida a la página: la prueba.
    assert.equal(e.pagina.llamadas.length, 1);
    const prueba = e.pagina.llamadas[0]!;
    assert.equal(prueba['test_event_code'], CODIGO);
    assert.equal(prueba['phone'], TELEFONO_EQUIPO, 'el contacto de prueba del equipo, nunca un cliente');
    assert.match(prueba['appointment_date'] ?? '', /^\d{4}-\d{2}-\d{2}$/);
    assert.equal('ctwa_clid' in prueba, false);
    assert.deepEqual(e.chatwoot.contactosPedidos, [CONTACTO_EQUIPO]);
    for (const conv of [real1, real2]) assert.deepEqual(await fila(conv), { estado: 'omitido', ultimo_error: MOTIVO_APAGADO_PANEL });
    assert.equal(r.pagina.recibido, true);
  });

  it('General «Solo pruebas» con todo lo demás activo: cero eventos reales; «Probar» sí sale', async () => {
    await cuenta(true);
    await linea(QR, true);
    const e = escenario();
    const real = await encolar(e, QR);
    await e.ejecutor.ejecutar(enUnMinuto(), PRUEBA);
    assert.equal(e.pagina.llamadas.length, 0);
    assert.equal((await fila(real)).estado, 'omitido');
    await e.probador.probar(datos(), { codigoPrueba: CODIGO }, new Date(), PRUEBA);
    assert.equal(e.pagina.llamadas.length, 1);
    assert.equal(e.pagina.llamadas[0]!['test_event_code'], CODIGO);
  });

  it('General inactivo: ni la prueba (422 que lo dice) y nada sale', async () => {
    const e = escenario();
    await assert.rejects(e.probador.probar(datos(), { codigoPrueba: CODIGO }, new Date(), APAGADO), (error: unknown) => {
      assert.ok(error instanceof ErrorValidacion);
      assert.equal(error.message, 'Falta activar: General.');
      return true;
    });
    assert.equal(e.pagina.llamadas.length, 0);
    assert.deepEqual(e.chatwoot.contactosPedidos, []);
  });

  it('sin código de prueba, 422 en el campo; con código, se guarda para la próxima; sin contacto de prueba, 422', async () => {
    await pg.query(`UPDATE ajustes_cuenta SET meta_capi_codigo_prueba = NULL WHERE cuenta_id = $1`, [cuentaId]);
    const e = escenario();
    await assert.rejects(e.probador.probar(datos(), { codigoPrueba: null }, new Date(), ENCENDIDO), (error: unknown) => {
      assert.ok(error instanceof ErrorValidacion);
      assert.equal(error.detalles?.[0]?.campo, 'codigoPrueba');
      return true;
    });
    await e.probador.probar(datos(), { codigoPrueba: 'TEST777' }, new Date(), ENCENDIDO);
    const guardado = (await pg.query<{ c: string }>(`SELECT meta_capi_codigo_prueba AS c FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId])).rows[0]!.c;
    assert.equal(guardado, 'TEST777');
    await e.probador.probar(datos(), { codigoPrueba: null }, new Date(), ENCENDIDO);
    assert.equal(e.pagina.llamadas.at(-1)!['test_event_code'], 'TEST777');
    await assert.rejects(e.probador.probar(datos(), { codigoPrueba: CODIGO }, new Date(), { ...ENCENDIDO, CRM_META_CAPI_PRUEBA_CONTACTOS: '' } as NodeJS.ProcessEnv), ErrorValidacion);
  });

  it('el resultado de Meta sale del registro de la página (estado, eventos, fbtrace, duplicado); la auditoría no lleva datos de la persona', async () => {
    const e = escenario();
    const hoy = new Date();
    const fecha = `${diaBogota(hoy).slice(0, 4)}-${diaBogota(hoy).slice(4, 6)}-${diaBogota(hoy).slice(6, 8)}`;
    e.pagina.registro = [
      '2026-11-24 10:00:00 {"ok":true,"event_id":"schedule_573000000999_x","status":200,"meta_response":{"events_received":1,"fbtrace_id":"OTRA"}}',
      `2026-11-24 10:00:01 {"ok":true,"event_id":"schedule_573000000501_${fecha}","status":200,"meta_response":{"events_received":1,"fbtrace_id":"AbC_123-x"}}`,
    ].join('\n');
    const r = await e.probador.probar(datos(), { codigoPrueba: CODIGO }, hoy, ENCENDIDO);
    assert.deepEqual(r.meta, { encontrado: true, estado: 200, eventosRecibidos: 1, fbtraceId: 'AbC_123-x', duplicado: false, error: null });
    assert.equal(e.pagina.lecturas, 1, 'encontrado a la primera: no se vuelve a leer');
    const ultimo = (await auditoriaDe(pg, 'meta_capi_prueba')).at(-1)!;
    assert.equal(ultimo.actor_id, direccion);
    assert.equal(ultimo.despues.bandeja, String(QR));
    assert.doesNotMatch(JSON.stringify(ultimo), /573000000501|equipo@ejemplo|Equipo Prueba/);

    assert.deepEqual(respuestaMetaEnRegistro('{"skipped":"duplicado","event_id":"schedule_573000000501"}', '573000000501').duplicado, true);
    assert.equal(respuestaMetaEnRegistro('nada que ver', '573000000501').encontrado, false);
    const rechazo = respuestaMetaEnRegistro('{"ok":false,"status":400,"event_id":"schedule_573000000501","meta_response":{"error":{"message":"Invalid parameter","fbtrace_id":"Z9"}}}', '573000000501');
    assert.deepEqual([rechazo.estado, rechazo.error, rechazo.fbtraceId], [400, 'Invalid parameter', 'Z9']);
  });
});

// ── «Conexiones»: la API con la guardia real ─────────────────────────────────

const BANDEJAS = [
  { id: OFICIAL, name: 'WhatsApp 304 [EJEMPLO]', channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud', phone_number: '+573000000304' },
  { id: QR, name: 'WhatsApp QR · Sede [EJEMPLO]', channel_type: 'Channel::Api', webhook_url: 'http://evolution:8080/chatwoot/webhook/qr-0123456789abcdef' },
];

function responder(res: ServerResponse, estado: number, cuerpo: unknown) {
  res.writeHead(estado, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(cuerpo));
}

const servidorChatwoot: Server = createServer((req: IncomingMessage, res) => {
  req.resume();
  const ruta = new URL(req.url ?? '/', 'http://x').pathname.replace('/api/v1/accounts/1', '');
  if (ruta === '/inboxes') return responder(res, 200, { payload: BANDEJAS });
  if (ruta === '/conversations') return responder(res, 200, { data: { payload: [] } });
  return responder(res, 404, { error: 'no' });
});

describe('«Conexiones»: el estado real por línea, el interruptor y los permisos', () => {
  let app: INestApplication;
  let base = '';
  let llamadas = 0;
  const personas: Record<string, { id: string; rol: NombreRol }> = {};
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined };
  const sondeo = { probar: async () => ({ bandejaId: QR }) };
  const casosCon = (entorno: NodeJS.ProcessEnv, marketing: AvisosMarketing | null = null) =>
    new CasosConexiones(
      { graphUrl: 'http://127.0.0.1:1', chatwootPublico: null, entorno, cacheMs: 0 },
      { cuenta: { baseUrl: `http://127.0.0.1:${(servidorChatwoot.address() as AddressInfo).port}`, accountId: '1', token: 'token-crm' }, lineas: [] },
      new Auditor(comoBaseDatos(pg) as never),
      { actual: () => null, vista: async () => null, guardar: async () => undefined, quitar: async () => false } as never,
      null,
      comoBaseDatos(pg) as never,
      null,
      null,
      null,
      null,
      sondeo as never,
      marketing,
    );

  before(async () => {
    await new Promise<void>(ok => servidorChatwoot.listen(0, '127.0.0.1', ok));
    for (const [nombre, roles, plataforma] of [
      ['gestion', ['ADMIN'], 'user'],
      ['supervision', ['SUPERVISOR'], 'user'],
      ['administracion', [], 'admin'],
      ['direccion', [], 'owner'],
    ] as const) {
      const id = await crearUsuario(pg, cuentaId, `${nombre} [EJEMPLO]`, [...roles]);
      if (plataforma !== 'user') await pg.query(`UPDATE usuarios SET rol = $2, cuenta_id = NULL WHERE id = $1`, [id, plataforma]);
      personas[nombre] = { id, rol: plataforma };
    }
    const casos = casosCon(ENCENDIDO);
    const contador = new Proxy(casos, {
      get(objetivo, prop, receptor) {
        const v = Reflect.get(objetivo, prop, receptor);
        if (typeof v !== 'function') return v;
        return (...args: unknown[]) => {
          llamadas += 1;
          return (v as (...a: unknown[]) => unknown).apply(objetivo, args);
        };
      },
    });
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token.split(':')[0], rol: token.split(':')[1] }) } as never, comoBaseDatos(pg) as never);
    @Module({
      controllers: [ControladorConexiones],
      providers: [
        { provide: CasosConexiones, useValue: contador },
        { provide: OPCIONES_CONEXIONES, useValue: {} },
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
    servidorChatwoot.close();
  });

  async function pedir(metodo: string, nombre: string, ruta: string, cuerpo?: unknown): Promise<{ estado: number; json: any }> {
    const p = personas[nombre]!;
    const r = await fetch(`${base}/api/conexiones${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.id}:${p.rol}`, 'X-Cuenta-Id': cuentaId },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const t = await r.text();
    return { estado: r.status, json: t ? JSON.parse(t) : null };
  }

  it('permisos: el interruptor y «Probar» los usan solo Dirección y Administración; Gestión del negocio ve Conexiones pero recibe 403', async () => {
    assert.equal(PERMISO_META_LINEA, 'ajuste:cuenta');
    assert.ok(MATRIZ_ROLES.ADMIN[PERMISO_CONEXIONES], 'Gestión del negocio sí ve Conexiones');
    for (const nombre of ['gestion', 'supervision']) {
      for (const [metodo, ruta, cuerpo] of [
        ['PUT', `/whatsapp/${QR}/meta`, { encendido: true }],
        ['POST', `/whatsapp/${QR}/meta/probar`, { codigoPrueba: CODIGO }],
      ] as const) {
        llamadas = 0;
        const r = await pedir(metodo, nombre, ruta, cuerpo);
        assert.equal(r.estado, 403, `${nombre} ${metodo} ${ruta}`);
        assert.equal(llamadas, 0, 'la guardia corta antes del caso de uso');
      }
    }
    assert.equal((await pedir('POST', 'administracion', `/whatsapp/${QR}/meta/probar`, { codigoPrueba: CODIGO })).estado, 200);
    assert.equal((await pedir('GET', 'gestion', '')).estado, 200, 'Gestión del negocio ve el estado (solo lectura)');
  });

  it('GET expone por línea el «Envío real» y lo que falta; activar con la Cuenta apagada se puede, audita y dice que no se envía', async () => {
    await cuenta(false);
    await pg.query(`DELETE FROM meta_capi_lineas WHERE cuenta_id = $1`, [cuentaId]);
    const antes = (await pedir('GET', 'direccion', '')).json as EstadoConexiones;
    assert.deepEqual(antes.whatsapp.meta.general, { estado: 'activo', paginaConfigurada: true, contactoPrueba: true });
    assert.equal(antes.whatsapp.meta.cuenta.activo, false);
    // Sin fila, toda línea está activa: solo falta la Cuenta.
    for (const l of antes.whatsapp.lineas) assert.deepEqual([l.meta.activo, l.meta.envioReal, l.meta.falta], [true, false, ['cuenta']], `bandeja ${l.bandejaId}`);
    await pedir('PUT', 'direccion', `/whatsapp/${QR}/meta`, { encendido: false, motivo: 'Prueba del equipo' });
    await pedir('PUT', 'direccion', `/whatsapp/${OFICIAL}/meta`, { encendido: false, motivo: 'Prueba del equipo' });

    const eventos = (await auditoriaDe(pg, 'meta_capi_linea')).length;
    const r = await pedir('PUT', 'direccion', `/whatsapp/${QR}/meta`, { encendido: true });
    assert.equal(r.estado, 200);
    const qr = (r.json as EstadoConexiones).whatsapp.lineas.find(l => l.bandejaId === QR)!;
    assert.deepEqual([qr.meta.activo, qr.meta.envioReal, qr.meta.falta, qr.meta.cambiadoPor], [true, false, ['cuenta'], 'direccion [EJEMPLO]']);
    const ultimo = (await auditoriaDe(pg, 'meta_capi_linea')).at(-1)!;
    assert.equal(ultimo.actor_id, personas['direccion']!.id);
    assert.deepEqual(ultimo.antes, { bandeja: String(QR), activo: false });
    assert.equal(ultimo.despues.activo, true);
    assert.equal(ultimo.despues.tipo, 'qr');
    // El mismo valor no deja otro evento.
    await pedir('PUT', 'direccion', `/whatsapp/${QR}/meta`, { encendido: true });
    assert.equal((await auditoriaDe(pg, 'meta_capi_linea')).length, eventos + 1);

    await cuenta(true);
    const despues = (await pedir('GET', 'direccion', '')).json as EstadoConexiones;
    const ya = despues.whatsapp.lineas.find(l => l.bandejaId === QR)!;
    assert.deepEqual([ya.meta.envioReal, ya.meta.falta], [true, []]);
    assert.deepEqual(despues.whatsapp.lineas.find(l => l.bandejaId === OFICIAL)!.meta.falta, ['linea']);
    assert.equal((await pedir('PUT', 'direccion', '/whatsapp/99/meta', { encendido: true })).estado, 404, 'una bandeja que no es una línea');
    assert.equal((await pedir('PUT', 'direccion', `/whatsapp/${QR}/meta`, { encendido: 'sí' })).estado, 422);
  });

  it('con el General inactivo: «Envío real: No» aunque la Cuenta y la línea estén activas; activar es 422, desactivar se puede', async () => {
    await cuenta(true);
    await linea(QR, true);
    await linea(OFICIAL, false);
    const casos = casosCon(APAGADO);
    const ctx = contextoDe(cuentaId, personas['direccion']!.id, 'owner', 'direccion [EJEMPLO]');
    const vista = await casos.resumen(ctx);
    assert.equal(vista.whatsapp.meta.general.estado, 'inactivo');
    const qr = vista.whatsapp.lineas.find(l => l.bandejaId === QR)!;
    assert.deepEqual([qr.meta.activo, qr.meta.envioReal, qr.meta.falta], [true, false, ['general']]);
    await assert.rejects(casos.metaDeLinea(ctx, String(OFICIAL), { encendido: true }), ErrorValidacion);
    const apagada = await casos.metaDeLinea(ctx, String(QR), { encendido: false, motivo: 'Prueba del equipo' });
    assert.equal(apagada.whatsapp.lineas.find(l => l.bandejaId === QR)!.meta.activo, false);
  });

  it('apagar una línea pide motivo (422 sin él, nada cambia); con él, el correo a marketing queda en cola y el motivo en la auditoría', async () => {
    await linea(QR, true);
    const marketing = new AvisosMarketing(comoBaseDatos(pg) as never, new Auditor(comoBaseDatos(pg) as never));
    const casos = casosCon(ENCENDIDO, marketing);
    const ctx = contextoDe(cuentaId, personas['direccion']!.id, 'owner', 'direccion [EJEMPLO]');
    const sinMotivo = await pedir('PUT', 'direccion', `/whatsapp/${QR}/meta`, { encendido: false });
    assert.equal(sinMotivo.estado, 422);
    assert.equal(sinMotivo.json.detalles[0].campo, 'motivo');
    await assert.rejects(casos.metaDeLinea(ctx, String(QR), { encendido: false, motivo: 'ok' }), ErrorValidacion);
    assert.equal((await casos.resumen(ctx)).whatsapp.lineas.find(l => l.bandejaId === QR)!.meta.activo, true, 'sin motivo no se apaga');
    // Sin lista de marketing: se apaga igual y el correo queda «sin destinatarios» (fuera de la cola).
    await pg.query(`DELETE FROM avisos_marketing`);
    const vista = await casos.metaDeLinea(ctx, String(QR), { encendido: false, motivo: 'La sede cierra por obras' });
    assert.equal(vista.whatsapp.meta.avisosMarketing, 0);
    const fila = (await pg.query<{ id: string; alcance: string; linea: string; motivo: string; estado: string }>(
      `SELECT id, alcance, linea, motivo, estado FROM avisos_marketing_envios ORDER BY creado_en DESC LIMIT 1`,
    )).rows[0]!;
    assert.deepEqual([fila.alcance, fila.linea, fila.motivo, fila.estado], ['linea', 'WhatsApp QR · Sede [EJEMPLO]', 'La sede cierra por obras', 'sin_destinatarios']);
    assert.deepEqual((await marketing.pendientes()).avisos, []);
    const ultimo = (await auditoriaDe(pg, 'meta_capi_linea')).at(-1)!;
    assert.deepEqual([ultimo.despues.activo, ultimo.despues.motivo, ultimo.despues.avisoMarketing], [false, 'La sede cierra por obras', { id: fila.id, destinatarios: 0 }]);
    // Encender no pide motivo ni deja correo.
    await casos.metaDeLinea(ctx, String(QR), { encendido: true });
    assert.equal((await pg.query(`SELECT 1 FROM avisos_marketing_envios`)).rows.length, 1);
    await pg.query(`DELETE FROM avisos_marketing_envios`);
  });

  it('el interruptor de la cuenta también dice cuántas líneas tienen el envío activo', async () => {
    await linea(QR, true);
    await linea(OFICIAL, false);
    const vista = await new CasosAjustes(db() as never, new Auditor(db() as never)).leerMetaCapi(contextoDe(cuentaId, direccion, 'owner'), ENCENDIDO);
    assert.equal(vista.lineasActivas, 1);
  });
});
