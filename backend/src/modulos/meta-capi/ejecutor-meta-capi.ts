import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { ConversacionChatwootLeida } from '../../integraciones/lector-chatwoot';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorNoEncontrado } from '../../nucleo/errores-http';
import { ConsultaChatwoot } from '../chatwoot-app/consulta-chatwoot';
import { personaPorHash } from '../chatwoot-app/persona-de-conversacion';
import { estadoDeLinea } from '../chatwoot-botones/interruptores';
import { bandejasRedesConIa } from '../crm/bandejas-redes';
import { identidadDe } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { ESPERA_BASE_MS, ESPERA_MAX_MS } from '../pipeline-asesoras/acciones-etapa';
import { botDeRedes } from '../redes-sociales/entorno-redes';
import { LectorMensajesChatwoot, type PuertoMensajes } from './mensajes-chatwoot';
import {
  DIAS_MAX_EVENTO,
  INTERRUPTOR_META_CAPI,
  MOTIVO_APAGADO,
  MOTIVO_APAGADO_PANEL,
  MOTIVO_CONVERSACION_BORRADA,
  MOTIVO_LINEA_APAGADA,
  MOTIVO_RED_SIN_IA,
  MOTIVO_SIN_CONTACTO,
  MOTIVO_SIN_LINEA,
  ENVIAR_FECHA_CITA,
  ORIGEN_ACCION,
  PREFIJO_CONFIG_PAGINA,
  PREFIJO_DUPLICADO,
  PREFIJO_FUERA_DE_PLAZO,
  PREFIJO_SIN_CONFIGURAR,
  type CampoEnviado,
  type ConfiguracionMetaCapi,
  type ModoMetaCapi,
  avisoPagina,
  clicDeAnuncio,
  configuracionMetaCapi,
  diaBogota,
  lineaMetaActiva,
  modoEfectivo,
  modoMetaCapi,
  motivoNoEnviable,
  motivoSinConfigurar,
  normalizarCorreo,
  normalizarTelefonoMeta,
  panelMetaCapiEncendido,
  sinDatos,
  textoPersona,
} from './reglas-meta-capi';

/** Cada cuánto se mira la cola. */
export const CADA_MS = 30_000;
/** Envíos por vuelta, como máximo. */
export const LOTE = 20;
/**
 * Tiempo máximo de una llamada a la página del negocio. La página contesta
 * «recibido» antes de llamar a Meta (`kmo_responder_ya`). Con 15 s, el reclamo
 * de 30 s (`ESPERA_BASE_MS`) deja 10 s para empezar otra llamada en la vuelta.
 */
export const TIEMPO_PAGINA_MS = 15_000;
/** Política de olvido: las terminadas se borran a los 90 días (como la 035). */
export const RETENCION_DIAS = 90;

const ERROR_MAX = 300;
const DIA_MS = 24 * 60 * 60_000;

/** Lo que el ejecutor necesita de la página del negocio. Las pruebas usan un doble: ninguna sale a la red. */
export interface PuertoMetaCapi {
  /**
   * `GET <url>?log=<secreto>`, las últimas líneas del registro de la página (lo que contestó Meta), como hace
   * `ops/compose/prod/verificar-meta-pagina.sh`. Solo lo usa «Probar». Opcional en los dobles del ejecutor.
   */
  leerRegistro?(datos: { url: string; secreto: string; tiempoMs: number }): Promise<{ estado: number; texto: string }>;
  /**
   * `POST <CRM_META_CAPI_PAGINA_URL>` con el aviso en JSON (modo JSON de la
   * página). El secreto va aparte del cuerpo para que nadie lo componga en
   * algo que acabe en un registro: la salida lo añade al serializar.
   */
  enviar(datos: { url: string; secreto: string; cuerpo: Record<string, string>; tiempoMs: number }): Promise<{ estado: number; respuesta: unknown }>;
}

/** Lo que se lee de Chatwoot: la conversación con su contacto (`GET /conversations/:id`). */
export type PuertoConversacion = Pick<ConsultaChatwoot, 'conversacion'>;

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal; redirect: 'manual' }) => Promise<{
  status: number;
  text(): Promise<string>;
}>;

/**
 * La salida real: la página del negocio. Solo la usa el ejecutor, y
 * solo con `CRM_META_CAPI` en `prueba` o `encendido`. El secreto va en el campo
 * `secret` del cuerpo (lo exige la página en su modo JSON) y NUNCA en un mensaje de
 * error: si la red falla se dice eso y nada más. Sin seguir redirecciones: un
 * 301 a otra dirección no se sigue con el secreto dentro (es un error de
 * configuración, `resultadoPagina`).
 */
@Injectable()
export class SalidaPaginaNegocio implements PuertoMetaCapi {
  /** Sin parámetros en el constructor (Nest lo inyecta); las pruebas lo cambian por un doble. */
  hacerFetch: Fetch = (url, init) => fetch(url, init) as never;

  async enviar(datos: { url: string; secreto: string; cuerpo: Record<string, string>; tiempoMs: number }): Promise<{ estado: number; respuesta: unknown }> {
    if (!urlSegura(datos.url)) throw new Error('La dirección de la página del negocio no es válida.');
    let respuesta: Awaited<ReturnType<Fetch>>;
    try {
      respuesta = await this.hacerFetch(datos.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'CRM-Negocio/meta-capi' },
        body: JSON.stringify({ secret: datos.secreto, ...datos.cuerpo }),
        signal: AbortSignal.timeout(datos.tiempoMs),
        redirect: 'manual',
      });
    } catch {
      // El error de fetch puede traer detalles de la petición: no se propaga.
      throw new Error(`La página del negocio no respondió (red o más de ${datos.tiempoMs / 1000} s).`);
    }
    // El hosting puede contestar HTML (error del servidor, página de mantenimiento): eso es «sin cuerpo».
    const texto = await respuesta.text().catch(() => '');
    let leida: unknown = null;
    try {
      leida = JSON.parse(texto);
    } catch {
      leida = null;
    }
    return { estado: respuesta.status, respuesta: leida };
  }

  /** el registro de la página (solo GET; nunca cambia nada). El secreto va en la consulta, como lo pide la página. */
  async leerRegistro(datos: { url: string; secreto: string; tiempoMs: number }): Promise<{ estado: number; texto: string }> {
    if (!urlSegura(datos.url)) throw new Error('La dirección de la página del negocio no es válida.');
    const url = new URL(datos.url);
    url.searchParams.set('log', datos.secreto);
    let respuesta: Awaited<ReturnType<Fetch>>;
    try {
      respuesta = await this.hacerFetch(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json, text/plain', 'User-Agent': 'CRM-Negocio/meta-capi' },
        signal: AbortSignal.timeout(datos.tiempoMs),
        redirect: 'manual',
      });
    } catch {
      throw new Error(`La página del negocio no respondió (red o más de ${datos.tiempoMs / 1000} s).`);
    }
    return { estado: respuesta.status, texto: await respuesta.text().catch(() => '') };
  }
}

/** HTTPS, o HTTP solo hacia la propia máquina (la prueba de contrato). La misma regla que `urlPaginaValida`. */
function urlSegura(valor: string): boolean {
  try {
    const url = new URL(valor);
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

interface FilaEnvio {
  id: string;
  cuenta_id: string;
  /** `null`: la persona del pipeline sin conversación de Chatwoot; los datos salen de su ficha. */
  chatwoot_conversacion_id: number | null;
  lead_id: string | null;
  cliente_id: string | null;
  event_name: string;
  event_id: string;
  event_time: Date | string;
  modo: 'prueba' | 'encendido';
  intentos: number;
  max_intentos: number;
}

export interface ResumenMetaCapi {
  /** `sin_configurar`: falta la página o el secreto; lo pendiente espera en la cola. */
  estado: 'apagado' | 'sin_configurar' | 'hecha' | 'en_curso';
  enviados: number;
  /** Fallaron y se reintentarán. */
  reintentos: number;
  /** Fallaron en su último intento, o con un error que no se arregla reintentando. */
  fallidos: number;
  omitidos: number;
}

/** No se envía, sin error (prueba con un contacto que no es del equipo, sin teléfono ni correo, duplicado…). */
class Omitir extends Error {
  constructor(
    mensaje: string,
    readonly codigo: number | null = null,
  ) {
    super(mensaje);
  }
}

/** Violación de unicidad de PostgreSQL (el candado por contacto y día de la 051). */
const VIOLACION_UNICA = '23505';

/**
 * La página respondió algo que no es un envío hecho; su código HTTP va a
 * `codigo_http`. `definitivo`: no se arregla reintentando (configuración,
 * datos, o Meta rechazó el evento).
 */
class ErrorEnvio extends Error {
  constructor(
    readonly estado: number,
    readonly definitivo: boolean,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

export type ResultadoPagina = { tipo: 'recibido' } | { tipo: 'error'; definitivo: boolean; mensaje: string };

/**
 * Qué hacer con la respuesta de `capi.php` en modo JSON. Pura:
 * la prueba de contrato la fija contra el PHP real. La página contesta ANTES
 * de llamar a Meta, así que solo dice si lo recibió:
 * - 200 `{"ok":true,"recibido":true}` → enviado: «entregado a la página»
 *   (`capi_ok`). Otro 200 → definitivo (no es la página esperada).
 * - 401 (secreto incorrecto), 400 (no entendió el JSON), 500 de la página (le
 *   falta su `shared_secret`), 405 y 3xx (la dirección redirige o no es la de
 *   la página) → error de configuración, definitivo: no se reintenta.
 * - 429 y 5xx del hosting (HTML, sin el `ok` de la página) → se reintenta, con
 *   el tope de intentos.
 * - Otro 4xx → definitivo.
 * El cuerpo de la página no se copia a la base: se nombra el caso.
 */
export function resultadoPagina(estado: number, respuesta: unknown): ResultadoPagina {
  const r = (respuesta && typeof respuesta === 'object' && !Array.isArray(respuesta) ? respuesta : {}) as { ok?: unknown; recibido?: unknown };
  const dePagina = typeof r.ok === 'boolean';
  if (estado >= 200 && estado < 300) {
    if (r.ok === true && r.recibido === true) return { tipo: 'recibido' };
    return { tipo: 'error', definitivo: true, mensaje: `${PREFIJO_CONFIG_PAGINA}la página respondió ${estado} sin decir «recibido»: no se reintenta.` };
  }
  if (estado >= 300 && estado < 400) return { tipo: 'error', definitivo: true, mensaje: `${PREFIJO_CONFIG_PAGINA}la dirección redirige a otra (HTTP ${estado}): no se reintenta.` };
  if (estado === 401) return { tipo: 'error', definitivo: true, mensaje: `${PREFIJO_CONFIG_PAGINA}la página rechazó el secreto compartido (HTTP 401): no se reintenta.` };
  if (estado === 400) return { tipo: 'error', definitivo: true, mensaje: `${PREFIJO_CONFIG_PAGINA}la página no entendió el aviso (HTTP 400): no se reintenta.` };
  if (estado === 405) return { tipo: 'error', definitivo: true, mensaje: `${PREFIJO_CONFIG_PAGINA}la página no acepta el envío (HTTP 405): no se reintenta.` };
  if (estado === 500 && dePagina) return { tipo: 'error', definitivo: true, mensaje: `${PREFIJO_CONFIG_PAGINA}la página no tiene su secreto compartido configurado (HTTP 500): no se reintenta.` };
  if (estado === 429 || estado >= 500) return { tipo: 'error', definitivo: false, mensaje: `La página del negocio respondió ${estado}: se reintenta.` };
  return { tipo: 'error', definitivo: true, mensaje: `La página del negocio respondió ${estado}: no se reintenta.` };
}

/**
 * Envía los `Schedule` («Agendó asesoría») que encoló el receptor de
 * Chatwoot (035) al añadirse `cita-agendada` (F-CAPI, migración 041)
 * a la página del negocio, que los pasa a Meta con su píxel y su token
 * El mismo diseño que `EjecutorAccionesPipeline`: cola en la base,
 * reclamo antes de ejecutar, reintentos acotados y política de olvido.
 *
 * - **Apagado por defecto** (`CRM_META_CAPI` vacío, `apagado` o cualquier otro
 *   valor): no llama a nadie y lo pendiente queda «omitido» (al volver a
 *   encender no sale lo viejo).
 * - **Sin configurar** (falta `CRM_META_CAPI_PAGINA_URL` o
 *   `CRM_META_CAPI_PAGINA_SECRETO`): no reclama nada; lo pendiente se queda en
 *   la cola con «Sin configurar: …» en `ultimo_error`, sin gastar intentos, y
 * se avisa en el registro. Nunca un error silencioso.
 * **Prueba**: no sale nada (la página no tiene modo prueba; sin
 *   `test_event_code`). Lo pendiente queda «omitido».
 * **Encendido**: sale, si el panel lo tiene encendido. Solo con
 *   cerrada (puerta humana: lo enciende el equipo).
 * **Todo el que entra a la etapa configurada**: ya no
 * se filtra por anuncio. Meta lo cruza por celular y correo.
 * **Por línea**: la línea (bandeja de Chatwoot) de la
 *   conversación debe tener «Enviar citas a Meta» activo, leído en cada envío;
 *   si no, «omitido» antes de leer el contacto. Vale para toda línea de
 *   WhatsApp: oficial, adicional, por QR o de pruebas. Una línea por QR no tiene
 *   clic de anuncio: no se leen sus mensajes y no lleva `ctwa_clid`.
 * **Sin conversación de Chatwoot**: no tiene línea, así que no
 * sale (`MOTIVO_SIN_LINEA`).
 * **Interruptor del panel**: `CRM_META_CAPI` es el tope; con
 *   `prueba` o `encendido`, cada envío lee `ajustes_cuenta.meta_capi_activo`
 *   de su cuenta y, apagado, queda «omitido» sin llamar a nadie.
 * **Datos** (`avisoPagina`): cada uno de su fuente única, leído al
 *   enviar y descartado después: el teléfono, el correo, el nombre, la ciudad y
 *   el país del contacto de Chatwoot; de la ficha del CRM, los nombres y el
 *   primer apellido (los que dio la persona) y el celular y el correo que falten
 *   en Chatwoot (061, LLENAR-IA-9NOV); el `ctwa_clid` de los primeros mensajes
 *   de la conversación. Sin fecha de la cita (`ENVIAR_FECHA_CITA`), y nunca el
 *   servicio ni el `lead_id`. A la base y al registro solo van ids, el
 *   `event_id` de la cola, el estado, el código HTTP y QUÉ campos se enviaron.
 *   Lo que contestó Meta queda en el registro de la página
 *   (`ops/compose/prod/verificar-meta-pagina.sh`).
 * - **Una cita, un evento**: el `event_id` (cuenta + conversación + día) es la
 *   marca de la cola (UNIQUE de la 041); antes de llamar a la página se toma
 *   además el candado por contacto y día (051). La página tiene su propia marca
 *   permanente (`schedule_<teléfono>`, compartida con otras herramientas), pero
 *   no se la dice al CRM.
 * - **Reintentos acotados**: 5 intentos con espera creciente (30 s, 1, 2, 4
 *   min…); la red, 429 y 5xx del hosting se reintentan; la configuración (401,
 *   400, 500 de la página, 405, 3xx) es definitiva (`resultadoPagina`). Más de
 *   7 días desde la etiqueta: omitido.
 * **Instagram y Facebook**: de una conversación de una bandeja de esas redes, o de un lead que nació por
 *   ellas, no sale nada mientras la IA de esa red esté apagada (`MOTIVO_RED_SIN_IA`, sin etiqueta ni nota de vuelta).
 *
 * Corre en la API (como `EjecutorAccionesPipeline`): usa `ConsultaChatwoot`.
 */
@Injectable()
export class EjecutorMetaCapi implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('MetaCapi');
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResumenMetaCapi> | null = null;
  /** El último aviso de «sin configurar» que se registró (para no repetirlo cada 30 s). */
  private avisoSinConfigurar: string | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Configuracion) private readonly configuracion: Configuracion,
    @Inject(ConsultaChatwoot) private readonly chatwoot: PuertoConversacion,
    @Inject(SalidaPaginaNegocio) private readonly pagina: PuertoMetaCapi,
    // el ctwa_clid de los primeros mensajes (la página lo pasa a Meta sin hash).
    @Inject(LectorMensajesChatwoot) private readonly mensajes: PuertoMensajes,
    // LLENAR-IA-9NOV: los nombres, el celular y el correo de la ficha del CRM. Sin ellos (pruebas
    // antiguas), solo Chatwoot.
    @Optional() @Inject(Cifrador) private readonly cifrador?: Pick<Cifrador, 'abrir'> | null,
    @Optional() @Inject(SelladorBusqueda) private readonly sellador?: Pick<SelladorBusqueda, 'hash'> | null,
    // qué bandejas son por QR (sin clic de anuncio: no se leen sus mensajes).: y las de Instagram y Facebook
    // (`bandejasRedesAlDia`), de las que no sale nada mientras su IA esté apagada (no tienen interruptor de línea).
    // Opcional: sin él (pruebas antiguas), toda bandeja se trata como línea de WhatsApp; `lineasQrAlDia` y
    // `bandejasRedesAlDia` opcionales en los dobles.
    @Optional() @Inject(SincronizadorChatwoot)
    private readonly lineasOficiales?: Partial<Pick<SincronizadorChatwoot, 'lineasQrAlDia' | 'bandejasRedesAlDia'>> | null,
  ) {}

  onModuleInit(): void {
    if (this.configuracion.modoProceso === 'worker') return;
    const modo = modoMetaCapi();
    if (modo === 'apagado') {
      // Apagado: nada sale. Lo pendiente de antes, omitido, una vez y después del migrador.
      this.temporizador = setTimeout(() => {
        void this.ejecutar().catch(error => this.log.warn(`No se pudieron omitir los envíos pendientes a Meta: ${sinDatos((error as Error).message)}`));
      }, CADA_MS);
      this.temporizador.unref?.();
      return;
    }
    this.log.log(`${INTERRUPTOR_META_CAPI}=${modo}: las citas agendadas se envían a la página del negocio (que las pasa a Meta) cada ${CADA_MS / 1000} s.`);
    this.programar();
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.ejecutar()
        .catch(error => this.log.warn(`La vuelta de envíos a Meta falló: ${sinDatos((error as Error).message)}`))
        .finally(() => this.programar());
    }, CADA_MS);
    this.temporizador.unref?.();
  }

  /** Una vuelta. Nunca dos a la vez. `ahora` y `entorno`, para las pruebas. */
  ejecutar(ahora: Date = new Date(), entorno: NodeJS.ProcessEnv = process.env): Promise<ResumenMetaCapi> {
    if (this.enCurso) return Promise.resolve({ estado: 'en_curso', enviados: 0, reintentos: 0, fallidos: 0, omitidos: 0 });
    this.enCurso = this.vuelta(ahora, entorno).finally(() => {
      this.enCurso = null;
    });
    return this.enCurso;
  }

  private async vuelta(ahora: Date, entorno: NodeJS.ProcessEnv): Promise<ResumenMetaCapi> {
    const resumen: ResumenMetaCapi = { estado: 'hecha', enviados: 0, reintentos: 0, fallidos: 0, omitidos: 0 };
    const modo = modoMetaCapi(entorno);
    if (modo === 'apagado') {
      resumen.omitidos += await this.omitirPendientes(MOTIVO_APAGADO, ahora);
      return { ...resumen, estado: 'apagado' };
    }

    // sin la página o sin el secreto no se reclama nada. Lo pendiente se queda en la cola, marcado.
    const configuracion = configuracionMetaCapi(entorno);
    if (!configuracion.config) {
      const motivo = motivoSinConfigurar(configuracion.faltan);
      const marcadas = await this.db.query(
        `UPDATE meta_capi_envios SET ultimo_error = $2, actualizado_en = $1 WHERE estado = 'pendiente' AND ultimo_error IS DISTINCT FROM $2`,
        [ahora.toISOString(), motivo],
      );
      if (this.avisoSinConfigurar !== motivo || (marcadas.rowCount ?? 0) > 0) {
        this.log.warn(`${motivo} (${marcadas.rowCount ?? 0} envío(s) nuevo(s) en espera). Ver ops/compose/prod/crm.env.example.`);
        this.avisoSinConfigurar = motivo;
      }
      return { ...resumen, estado: 'sin_configurar' };
    }
    this.avisoSinConfigurar = null;
    const config = configuracion.config;

    // Tope: uno que se quedó sin intentos (el proceso murió en el último) no se vuelve a intentar.
    const sinIntentos = await this.db.query(
      `UPDATE meta_capi_envios
       SET estado = 'fallido', terminado_en = $1, actualizado_en = $1,
           ultimo_error = coalesce(ultimo_error, 'Sin respuesta en el último intento.')
       WHERE estado = 'pendiente' AND intentos >= max_intentos AND proximo_intento_en <= $1`,
      [ahora.toISOString()],
    );
    resumen.fallidos += sinIntentos.rowCount ?? 0;

    // Reclamar: sube el intento y programa el siguiente ANTES de enviar.
    const lote = await this.db.query<FilaEnvio>(
      `UPDATE meta_capi_envios p
       SET intentos = p.intentos + 1,
           proximo_intento_en = $1::timestamptz + least($3::double precision, $2::double precision * power(2, p.intentos)) * interval '1 millisecond',
           actualizado_en = $1
       WHERE p.id IN (
         SELECT id FROM meta_capi_envios
         WHERE estado = 'pendiente' AND proximo_intento_en <= $1 AND intentos < max_intentos
         ORDER BY proximo_intento_en, creado_en, id
         LIMIT $4
         FOR UPDATE SKIP LOCKED)
       RETURNING p.id, p.cuenta_id, p.chatwoot_conversacion_id, p.lead_id, p.cliente_id, p.event_name, p.event_id, p.event_time, p.modo, p.intentos, p.max_intentos`,
      [ahora.toISOString(), ESPERA_BASE_MS, ESPERA_MAX_MS, LOTE],
    );

    const reclamadoEn = Date.now();
    for (const fila of lote.rows) {
      // El reclamo vale ESPERA_BASE_MS como mínimo: lo que no quepa, a la vuelta siguiente.
      if (Date.now() - reclamadoEn > ESPERA_BASE_MS - TIEMPO_PAGINA_MS - 5_000) {
        // Lo que no cupo devuelve el intento que el reclamo le gastó: no llegó a salir.
        await this.db.query(`UPDATE meta_capi_envios SET intentos = intentos - 1, proximo_intento_en = $2 WHERE id = $1 AND estado = 'pendiente' AND intentos > 0`, [fila.id, ahora.toISOString()]);
        continue;
      }
      const efectivo = modoEfectivo(fila.modo, modo);
      try {
        const traza = await this.enviar(fila, efectivo, config, ahora, entorno);
        await this.db.query(
          `UPDATE meta_capi_envios
           SET estado = 'enviado', modo = $2, con_codigo_prueba = $3, campos_enviados = $4::varchar(20)[], codigo_http = $5,
               eventos_recibidos = $6, fbtrace_id = $7, action_source = $9, ultimo_error = NULL, terminado_en = $8, actualizado_en = $8
           WHERE id = $1 AND estado = 'pendiente'`,
          // Sin código de prueba y sin events_received ni fbtrace_id: la página contesta antes de llamar a Meta.
          [fila.id, efectivo, false, traza.campos, traza.estado, null, null, ahora.toISOString(), ORIGEN_ACCION],
        );
        resumen.enviados += 1;
        // Solo ids y el resultado: nada de la persona (ni el ctwa_clid).
        this.log.log(`envío=${fila.id} conversación=${fila.chatwoot_conversacion_id ?? '-'} event_id=${fila.event_id} modo=${efectivo} entregado a la página campos=${traza.campos.join(',')} ficha=${traza.deLaFicha.join(',') || '-'} http=${traza.estado}`);
      } catch (error) {
        const mensaje = recortar(sinDatos((error as Error).message || 'Error desconocido.', [config.secreto]));
        const codigo = error instanceof ErrorEnvio ? error.estado : error instanceof Omitir ? error.codigo : null;
        if (error instanceof Omitir) {
          await this.terminar(fila.id, 'omitido', mensaje, codigo, ahora);
          resumen.omitidos += 1;
        } else if ((error instanceof ErrorEnvio && error.definitivo) || Number(fila.intentos) >= Number(fila.max_intentos)) {
          await this.terminar(fila.id, 'fallido', mensaje, codigo, ahora);
          resumen.fallidos += 1;
          this.log.warn(`envío=${fila.id} event_id=${fila.event_id} fallido tras ${fila.intentos} intento(s): ${mensaje}`);
        } else {
          await this.db.query(`UPDATE meta_capi_envios SET ultimo_error = $2, codigo_http = $3, actualizado_en = $4 WHERE id = $1`, [fila.id, mensaje, codigo, ahora.toISOString()]);
          resumen.reintentos += 1;
        }
      }
    }

    // Política de olvido (RETENCION_DIAS).
    await this.db.query(
      `DELETE FROM meta_capi_envios WHERE estado <> 'pendiente' AND terminado_en < $1::timestamptz - make_interval(days => $2::int)`,
      [ahora.toISOString(), RETENCION_DIAS],
    );
    // Con CRM_PIPELINE_ACCIONES apagado, el ejecutor de la 035 no olvida los eventos que este frente sigue recibiendo.
    await this.db.query(
      `DELETE FROM chatwoot_eventos_etiqueta ev
       WHERE ev.recibido_en < $1::timestamptz - make_interval(days => $2::int)
         AND NOT EXISTS (SELECT 1 FROM etiqueta_acciones_pendientes p WHERE p.evento_id = ev.id AND p.estado = 'pendiente')`,
      [ahora.toISOString(), RETENCION_DIAS],
    );
    return resumen;
  }

  private async omitirPendientes(motivo: string, ahora: Date): Promise<number> {
    const r = await this.db.query(
      `UPDATE meta_capi_envios SET estado = 'omitido', terminado_en = $1, actualizado_en = $1, ultimo_error = $2 WHERE estado = 'pendiente'`,
      [ahora.toISOString(), motivo],
    );
    return r.rowCount ?? 0;
  }

  private async terminar(id: string, estado: 'fallido' | 'omitido', error: string, codigo: number | null, ahora: Date): Promise<void> {
    await this.db.query(
      `UPDATE meta_capi_envios SET estado = $2, ultimo_error = $3, codigo_http = coalesce($4, codigo_http), terminado_en = $5, actualizado_en = $5
       WHERE id = $1 AND estado = 'pendiente'`,
      [id, estado, error, codigo, ahora.toISOString()],
    );
  }

  /**
   * El candado por contacto y día (índice único parcial de la 051 sobre las
   * filas pendientes o enviadas). Si ya lo tiene otra fila, esta no sale
   * («omitido», con la conversación que ganó). Una fila que reintenta vuelve a
   * poner los mismos valores sin chocar consigo misma. Si la que ganó acaba
   * «fallido» u «omitido», el candado se libera para una etiqueta posterior.
   */
  private async tomarCandado(fila: FilaEnvio, contactoId: number, dia: string, ahora: Date): Promise<void> {
    try {
      await this.db.query(
        `UPDATE meta_capi_envios SET chatwoot_contacto_id = $2, dia_bogota = $3, actualizado_en = $4 WHERE id = $1 AND estado = 'pendiente'`,
        [fila.id, contactoId, dia, ahora.toISOString()],
      );
    } catch (error) {
      if ((error as { code?: unknown }).code !== VIOLACION_UNICA) throw error;
      const otra = await this.db.query<{ chatwoot_conversacion_id: number }>(
        `SELECT chatwoot_conversacion_id FROM meta_capi_envios
         WHERE cuenta_id = $1 AND event_name = $2 AND chatwoot_contacto_id = $3 AND dia_bogota = $4
           AND estado IN ('pendiente', 'enviado') AND id <> $5
         ORDER BY creado_en, id LIMIT 1`,
        [fila.cuenta_id, fila.event_name, contactoId, dia, fila.id],
      );
      const conversacion = otra.rows[0] ? ` (conversación ${Number(otra.rows[0].chatwoot_conversacion_id)})` : '';
      throw new Omitir(`${PREFIJO_DUPLICADO}la misma persona ya tiene la cita de ese día en otro envío${conversacion}; no se envía otra.`);
    }
  }

  /** Un envío. Lanza `Omitir`, `ErrorEnvio` (definitivo o no) o un error que se reintenta. */
  private async enviar(
    fila: FilaEnvio,
    modo: ModoMetaCapi,
    config: ConfiguracionMetaCapi,
    ahora: Date,
    entorno: NodeJS.ProcessEnv = process.env,
  ): Promise<{ estado: number; campos: CampoEnviado[]; deLaFicha: ('ph' | 'em' | 'nombre')[] }> {
    const motivo = motivoNoEnviable(modo);
    if (motivo) throw new Omitir(motivo);
    // el interruptor del panel, leído en cada envío (sin caché): apagado allí, no sale y queda «omitido».
    if (!(await panelMetaCapiEncendido(this.db, fila.cuenta_id))) throw new Omitir(MOTIVO_APAGADO_PANEL);
    const eventTime = new Date(fila.event_time);
    if (ahora.getTime() - eventTime.getTime() > DIAS_MAX_EVENTO * DIA_MS) {
      throw new Omitir(`${PREFIJO_FUERA_DE_PLAZO}${DIAS_MAX_EVENTO} días: Meta rechaza ese event_time.`);
    }

    // sin conversación de Chatwoot no hay línea que autorice el envío (la tercera capa): no sale.
    if (fila.chatwoot_conversacion_id === null || fila.chatwoot_conversacion_id === undefined) throw new Omitir(MOTIVO_SIN_LINEA);

    let conversacion: ConversacionChatwootLeida;
    try {
      conversacion = await this.chatwoot.conversacion(Number(fila.chatwoot_conversacion_id));
    } catch (error) {
      if (error instanceof ErrorNoEncontrado) throw new Omitir(MOTIVO_CONVERSACION_BORRADA);
      throw error;
    }
    const bandeja = Number(conversacion.inbox_id);
    // una conversación de una bandeja de Instagram o Facebook con la IA de esa bandeja apagada: omitido, sin leer
    // el contacto ni llamar a la página. Si Chatwoot no contesta, se reintenta (nunca se supone encendida).
    const redes = this.lineasOficiales?.bandejasRedesAlDia ? await this.lineasOficiales.bandejasRedesAlDia() : null;
    if (redes?.has(bandeja)) {
      if (!(await this.iaEncendidaEnBandeja(bandeja, entorno))) throw new Omitir(MOTIVO_RED_SIN_IA);
    } else if (!(await lineaMetaActiva(this.db, fila.cuenta_id, bandeja))) {
      // la tercera capa, el interruptor de la línea, leído en cada envío (sin caché). Apagado (o sin tocar, como
      // nace toda línea): omitido antes de leer el contacto, sin hash ni llamada a la página.
      throw new Omitir(MOTIVO_LINEA_APAGADA);
    }
    // una línea por QR no tiene clic de anuncio (Evolution no trae `referral`): sus mensajes no se leen y el aviso
    // va sin `ctwa_clid`. Si no se sabe cuáles son las QR (Chatwoot no contesta), se reintenta.
    const deQr = this.lineasOficiales?.lineasQrAlDia ? (await this.lineasOficiales.lineasQrAlDia()).has(bandeja) : false;
    const contacto = (conversacion.meta?.sender ?? {}) as {
      id?: unknown;
      phone_number?: unknown;
      email?: unknown;
      name?: unknown;
      additional_attributes?: { city?: unknown; country_code?: unknown } | null;
    };
    const contactoId = Number(contacto.id);
    // La ficha del CRM de esa persona: los nombres y el primer apellido que dio, y el celular y el correo que
    // Chatwoot no tenga válidos (LLENAR-IA-9NOV: un contacto con usuario de WhatsApp y sin número).
    const lecturaFicha = await this.contactoDeLaFicha(fila.cuenta_id, conversacion, fila.id);
    // Auditoría (H2): si la ficha no se pudo leer, se reintenta con el tope de intentos de siempre (no se manda
    // un aviso a medias ni se da por «sin contacto»).
    if (lecturaFicha === 'error') throw new Error('No se pudo leer la ficha del CRM (nombre, teléfono o correo): se reintenta.');
    const ficha = lecturaFicha;
    const telefonoFicha = normalizarTelefonoMeta(contacto.phone_number) === null && normalizarTelefonoMeta(ficha?.telefono) !== null;
    const correoFicha = normalizarCorreo(contacto.email) === null && normalizarCorreo(ficha?.correo) !== null;
    const nombreFicha = textoPersona(ficha?.nombres) !== null || textoPersona(ficha?.apellido) !== null;
    // Solo nombres de campo (nunca valores): qué salió de la ficha, para la traza (auditoría).
    const deLaFicha: ('ph' | 'em' | 'nombre')[] = [
      ...(telefonoFicha ? (['ph'] as const) : []),
      ...(correoFicha ? (['em'] as const) : []),
      ...(nombreFicha ? (['nombre'] as const) : []),
    ];
    const telefono = telefonoFicha ? ficha!.telefono : contacto.phone_number;
    // Un segundo número: el celular de la ficha cuando Chatwoot ya tiene otro (la página manda los dos hashes).
    const telefono2 = !telefonoFicha ? (ficha?.telefono ?? null) : null;
    const correo = correoFicha ? ficha!.correo : contacto.email;
    if (normalizarTelefonoMeta(telefono) === null && normalizarCorreo(correo) === null) throw new Omitir(MOTIVO_SIN_CONTACTO);

    // La fecha de la cita que confirmó la IA: solo si se manda (hoy no, por la deduplicación con otras herramientas).
    const inicioCita = ENVIAR_FECHA_CITA ? await this.inicioCitaIa(fila.cuenta_id, Number(fila.chatwoot_conversacion_id)) : null;
    // El clic del anuncio (ctwa_clid) de los primeros mensajes, si la conversación llegó por uno (nunca en una línea por QR).
    let mensajes: unknown[] = [];
    if (!deQr) {
      try {
        mensajes = await this.mensajes.primerosMensajes(Number(fila.chatwoot_conversacion_id));
      } catch (error) {
        if (error instanceof ErrorNoEncontrado) throw new Omitir(MOTIVO_CONVERSACION_BORRADA);
        throw error;
      }
    }

    const aviso = avisoPagina({
        telefono,
        telefono2,
        correo,
        nombres: ficha?.nombres ?? null,
        apellido: ficha?.apellido ?? null,
        nombreCompleto: contacto.name,
        ciudad: contacto.additional_attributes?.city,
        pais: contacto.additional_attributes?.country_code,
        inicioCita,
        ctwaClid: deQr ? null : clicDeAnuncio(mensajes),
    });
    if (!aviso) throw new Omitir(MOTIVO_SIN_CONTACTO);

    // Una cita, un evento: el candado por contacto y día, ANTES de llamar a la página.
    if (Number.isSafeInteger(contactoId) && contactoId > 0) await this.tomarCandado(fila, contactoId, diaBogota(eventTime), ahora);

    const { estado, respuesta } = await this.pagina.enviar({ url: config.url, secreto: config.secreto, cuerpo: aviso.cuerpo, tiempoMs: TIEMPO_PAGINA_MS });
    const resultado = resultadoPagina(estado, respuesta);
    if (resultado.tipo === 'error') throw new ErrorEnvio(estado, resultado.definitivo, resultado.mensaje);
    return { estado, campos: aviso.campos, deLaFicha };
  }

  /**
   * ¿responde la IA en esa bandeja de Instagram o Facebook? El tope técnico (`CRM_REDES_DM` y la bandeja en
   * `CRM_BANDEJAS_IA`, `bandejasRedesConIa`) y el asistente de las redes conectado a la bandeja en Chatwoot (lo que
   * enciende el negocio en «Instagram y Facebook»; `estadoDeLinea`, lo mismo que mide esa pantalla). Sin tope, sin
   * Chatwoot configurado o sin asistente definido: `false` (cerrado). Lanza si Chatwoot no contesta (se reintenta).
   */
  private async iaEncendidaEnBandeja(bandeja: number, entorno: NodeJS.ProcessEnv): Promise<boolean> {
    if (!bandejasRedesConIa(entorno).has(bandeja)) return false;
    const bot = botDeRedes(entorno);
    const cw = this.configuracion.chatwoot;
    if (!bot || !cw) return false;
    const estado = await estadoDeLinea({ baseUrl: cw.url, accountId: cw.cuentaId, token: cw.token }, { bandeja: String(bandeja), botId: bot.botId, nombre: '' });
    return estado.encendido;
  }

  /**
   * El inicio de la última reserva CONFIRMADA de la agenda de la IA en esa conversación (042, 062): la fecha de la
   * cita. `null` si no hay (la cita la puso una asesora a mano). Solo se lee con `ENVIAR_FECHA_CITA`.
   */
  private async inicioCitaIa(cuentaId: string, conversacionId: number): Promise<Date | null> {
    const r = await this.db.query<{ inicio: Date | string }>(
      `SELECT inicio FROM agenda_ia_reservas
       WHERE cuenta_id = $1 AND chatwoot_conversacion_id = $2 AND estado = 'confirmada'
       ORDER BY coalesce(decidida_en, actualizado_en) DESC, inicio DESC LIMIT 1`,
      [cuentaId, String(conversacionId)],
    );
    const inicio = r.rows[0]?.inicio;
    return inicio ? new Date(inicio) : null;
  }

  /**
   * La ficha del CRM de la persona de esa conversación: la identidad del contacto, su hash y el lead o el cliente.
   * Los nombres y el primer apellido (del cliente, o los datos del lead, 056) y el celular y el
   * correo (061). Son los valores reales: la seudonimización del agente es solo hacia el modelo y nunca se guarda en la
   * ficha. A diferencia de la ficha de Chatwoot, sin comprobar el teléfono contra el wa_id (F2-2): son los de la
   * persona de ese mismo teléfono (auditoría, aceptado). `null` sin cifrador o sin persona; `'error'` si
   * la lectura falla (se reintenta, H2). Cada dato se abre aparte (H3). Nunca lanza ni registra valores.
   */
  private async contactoDeLaFicha(
    cuentaId: string,
    conversacion: ConversacionChatwootLeida,
    envioId?: string,
  ): Promise<{ telefono: string | null; correo: string | null; nombres: string | null; apellido: string | null } | null | 'error'> {
    if (!this.cifrador || !this.sellador) return null;
    try {
      const identidad = identidadDe(conversacion);
      if (!identidad) return null;
      const persona = await personaPorHash(this.db, cuentaId, this.sellador.hash(identidad));
      if (!persona) return null;
      // la fila sabe de quién es (para que el lote a mano no vuelva a encolar a quien ya salió). Solo ids.
      if (envioId) {
        await this.db.query(
          `UPDATE meta_capi_envios SET lead_id = $2, cliente_id = $3 WHERE id = $1 AND lead_id IS NULL AND cliente_id IS NULL`,
          [envioId, persona.tipo === 'lead' ? persona.id : null, persona.tipo === 'cliente' ? persona.id : null],
        );
      }
      const tabla = persona.tipo === 'cliente' ? 'clientes' : 'leads';
      const fila = (
        await this.db.query<FilaContactoFicha>(
          `SELECT celular_contacto_cifrado, email_cifrado, nombres_cifrado, primer_apellido_cifrado FROM ${tabla} WHERE id = $1 AND cuenta_id = $2`,
          [persona.id, cuentaId],
        )
      ).rows[0];
      if (!fila) return null;
      return {
        telefono: this.abrirSinLanzar(fila.celular_contacto_cifrado, conversacion.id),
        correo: this.abrirSinLanzar(fila.email_cifrado, conversacion.id),
        nombres: this.abrirSinLanzar(fila.nombres_cifrado, conversacion.id),
        apellido: this.abrirSinLanzar(fila.primer_apellido_cifrado, conversacion.id),
      };
    } catch (error) {
      this.log.warn(`No se pudo leer la ficha del CRM de la conversación ${conversacion.id} para Meta: ${sinDatos((error as Error).message)}`);
      return 'error';
    }
  }

  /** Un dato cifrado de la ficha; `null` (con aviso, sin el valor) si no se puede abrir. */
  private abrirSinLanzar(valor: string | null, conversacion: unknown): string | null {
    try {
      return this.cifrador!.abrir(valor);
    } catch (error) {
      this.log.warn(`Un dato de la ficha del CRM de la conversación ${String(conversacion)} no se pudo descifrar para Meta: ${sinDatos((error as Error).message)}`);
      return null;
    }
  }
}

/** La fila de la ficha (lead o cliente) con lo que sirve para el aviso. */
interface FilaContactoFicha {
  celular_contacto_cifrado: string | null;
  email_cifrado: string | null;
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
}

/** Recorta un texto para `ultimo_error`. */
function recortar(texto: string): string {
  return texto.length > ERROR_MAX ? `${texto.slice(0, ERROR_MAX - 1)}…` : texto;
}
