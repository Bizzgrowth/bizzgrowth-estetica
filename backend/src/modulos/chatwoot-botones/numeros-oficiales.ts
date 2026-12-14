/**
 * «Números oficiales (API de Meta)» dentro de Chatwoot. El negocio conecta
 * sola uno o más números de WhatsApp por la API oficial de Meta (Cloud API, la vía que no se banea), ve su estado,
 * actualiza su token o su nombre y los quita. Junto a «Números por QR» (`numeros-qr.ts`), con la misma puerta:
 * el permiso «Conexiones» del CRM para quien tiene su usuario de Chatwoot vinculado y `CRM_NUMEROS_QR_USUARIOS` solo
 * como respaldo sin vínculo (`quien-conecta.ts`: un solo sitio dice quién gestiona números). Apagado por defecto
 * (`CRM_NUMEROS_OFICIALES`).
 *
 *   GET  /api/chatwoot-botones/numeros-oficiales                 apagado o no permitido: `{activo:false}`; si no,
 *                                                                `{activo:true, lineas:[{bandejaId, nombre, numero}]}`.
 *   POST /api/chatwoot-botones/numeros-oficiales                 `{nombre, phoneNumberId, wabaId, token}` → conecta.
 *   GET  /api/chatwoot-botones/numeros-oficiales/:bandeja/estado    conexión, calidad, límite y webhook (Meta, vía Chatwoot).
 *   POST /api/chatwoot-botones/numeros-oficiales/:bandeja/webhook   vuelve a registrar el webhook (Chatwoot lo hace).
 *   POST /api/chatwoot-botones/numeros-oficiales/:bandeja/actualizar `{nombre?, token?}`.
 * GET /api/chatwoot-botones/numeros-oficiales/:bandeja/quitar lo que borraría «Quitar número» (conteos).
 *   POST /api/chatwoot-botones/numeros-oficiales/:bandeja/quitar    `{confirmacion}` → borra la bandeja y lo asociado.
 *
 * **Qué líneas toca.** SOLO las líneas oficiales adicionales (`crm/bandejas-oficiales.ts`): Cloud API fuera de
 * `CHATWOOT_BANDEJAS_CRM` y de `CRM_BANDEJAS_IA`. Las de `CHATWOOT_BANDEJAS_CRM` y `CRM_BANDEJAS_IA` no salen en la lista y cualquier
 * ruta con su id da 422 sin tocar nada. Tampoco se conecta un número de la WABA de una línea fija: Chatwoot, al crear la
 * bandeja, vuelve a suscribir la app a la WABA (`subscribe_app_to_waba`) y eso tocaría la suscripción de las líneas oficiales.
 *
 * **Por qué conexión manual y no el registro insertado de Meta (Embedded Signup).** Chatwoot 4.17.1 lo trae, pero pide
 * `WHATSAPP_APP_ID`, `WHATSAPP_CONFIGURATION_ID` y `WHATSAPP_APP_SECRET` en su configuración (installation_config.yml#L154-L170)
 * y una app de Meta que sea Tech Provider (App Review). Medido en producción (solo lectura): los tres
 * vacíos; creó la app del negocio sin App Review. Queda como mejora en.
 *
 * **Lo que hace Chatwoot v4.17.1 (leído en el tag v4.17.1):**
 *  · `POST /inboxes` con `channel: {type: 'whatsapp', phone_number, provider: 'whatsapp_cloud', provider_config: {api_key,
 *    phone_number_id, business_account_id}}` (inboxes_controller.rb#L32-L45 y #L101-L105): valida las claves contra Meta
 *    (`validate_provider_config?`, whatsapp_cloud_service.rb#L64-L76: plantillas de la WABA y que el número sea de ella),
 *    genera el token de verificación (`webhook_verify_token`, channel/whatsapp.rb#L148-L150), copia las plantillas
 *    (`sync_templates`, #L41) y, al confirmar, REGISTRA EL WEBHOOK (`setup_webhooks`, #L44 y #L139-L144 →
 *    webhook_setup_service.rb): suscribe la app a la WABA y pone en el número la URL
 *    `FRONTEND_URL/webhooks/whatsapp/<número>` con su token (facebook_api_client.rb#L76-L108). Si falla, lo deja en el
 *    registro de Chatwoot y sigue: por eso el CRM lo comprueba después.
 *  · `GET /inboxes/:id/health` (whatsapp_health_management.rb#L33-L50 → health_service.rb): Chatwoot pregunta a Meta, en
 *    solo lectura y con el token guardado, el estado del número (`status`, `quality_rating`, límite de mensajes,
 *    `webhook_configuration`) y la URL que espera (`expected_webhook_url`). Así el CRM no vuelve a tocar el token guardado.
 *  · `POST /inboxes/:id/register_webhook` (#L52-L59): vuelve a registrar el webhook, solo administrador.
 *  · `PATCH /inboxes/:id` con `channel.provider_config` (#L47-L62, #L135-L138): REEMPLAZA el `provider_config` entero; por
 *    eso al cambiar el token se manda el que había con la clave nueva (si no, Chatwoot generaría otro token de
 *    verificación y el PIN se perdería).
 *  · Borrar la bandeja (`DELETE /inboxes/:id`) quita la URL del número en Meta (`teardown_webhooks`,
 *    webhook_teardown_service.rb#L160-L193); en la conexión manual no desregistra el número ni la app de la WABA.
 *
 * **El token.** Llega en el cuerpo del POST, se comprueba con una llamada de SOLO LECTURA a la Graph API (`GET
 * /<phone_number_id>` y `GET /<waba_id>/phone_numbers`) y se entrega a Chatwoot, que es quien lo guarda y lo usa. El CRM no
 * lo guarda, no lo devuelve nunca, no lo escribe en el registro ni en la auditoría; los mensajes de error se limpian de él.
 * El `provider_config` que devuelve Chatwoot (lleva el token) solo se lee para conservar sus campos al cambiar el token.
 *
 * **Lo asociado al quitar** (misma lógica, `quitar-linea.ts`): los contactos que solo tenían conversaciones en esa
 * bandeja, la bandeja (con sus conversaciones y mensajes) y los leads que nacieron en ella (`utm_origen = 'whatsapp'` y su
 * `lead_creado` con esa bandeja) sin actividad en otra línea. Auditoría por pasos, sin nombres ni números.
 */
import { Body, Catch, Controller, Get, Header, HttpCode, Inject, Logger, Optional, Param, Post, Req, UseFilters } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Configuracion } from '../../nucleo/configuracion';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Publico } from '../../nucleo/decoradores';
import { ErrorAplicacion, ErrorConflicto, ErrorNoAutenticado, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { FiltroErrores } from '../../nucleo/filtro-errores';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { CANAL_WHATSAPP, esLineaOficialAdicional, lineasFijas, PROVEEDOR_CLOUD_API } from '../crm/bandejas-oficiales';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import type { CuentaChatwoot } from './interruptores';
import { ErrorConfirmacionQuitar, ErrorNombreNumeroQr, textoQuienConecta, USUARIOS_NUMEROS_QR, validarNombreNumero } from './numeros-qr';
import type { Cabeceras } from './panel-comun';
import { comoQuien, QuitarLinea, textoQuien, type EstadoPaso, type PlanQuitar, type QuienQuita, type QuitarAnterior } from './quitar-linea';
import { formatearNumero } from './lineas';
import { decidirQuienConecta } from './quien-conecta';
import { quienEnChatwoot, sesionDeCabeceras, type PersonaDeChatwoot } from './sesion-chatwoot';

export const INTERRUPTOR_NUMEROS_OFICIALES = 'CRM_NUMEROS_OFICIALES';
/** La Graph API de Meta, solo lectura. La versión es la mínima con la que Chatwoot 4.17.1 lee la salud (health_service.rb#L18). */
export const GRAPH_URL = 'https://graph.facebook.com/v24.0';
/** El origen de los leads que nacen en una línea oficial adicional: el de las líneas oficiales. */
export const ORIGEN_LEAD_OFICIAL = 'whatsapp';
/** Cuánto vale una lectura del estado (cada una son tres llamadas de Chatwoot a Meta). */
export const ESTADO_VALE_MS = 20_000;

export interface OpcionesNumerosOficiales {
  /** true solo con `CRM_NUMEROS_OFICIALES=encendido` y todo lo necesario bien configurado. */
  activo: boolean;
  /** `null` si el CRM no tiene CHATWOOT_URL, CHATWOOT_TOKEN y CHATWOOT_CUENTA_ID. El token es el de un administrador. */
  cuenta: CuentaChatwoot | null;
  /** respaldo del servidor (`CRM_NUMEROS_QR_USUARIOS`) para un administrador de Chatwoot sin vínculo (`quien-conecta.ts`). */
  usuarios: number[];
  /** La Graph API (las pruebas ponen un servidor falso). */
  graphUrl: string;
  /** Las líneas fijas del `.env` (`crm/bandejas-oficiales.ts`); se leen en cada petición. */
  fijas: () => ReadonlySet<number> | null;
}

export const OPCIONES_NUMEROS_OFICIALES = Symbol('OPCIONES_NUMEROS_OFICIALES');

/**
 * Lee el `.env`. Un valor mal escrito NO tumba el CRM: deja el menú apagado y lo dice en el log (solo NOMBRES de variables).
 * Sin `CHATWOOT_BANDEJAS_CRM` (o con `CRM_BANDEJAS_IA` mal escrita) no se sabe cuáles son las líneas fijas: apagado.
 */
export function opcionesNumerosOficiales(chatwoot: Configuracion['chatwoot'], entorno: NodeJS.ProcessEnv = process.env): OpcionesNumerosOficiales {
  const registro = new Logger('NumerosOficiales');
  const crudo = (entorno[INTERRUPTOR_NUMEROS_OFICIALES] ?? '').trim().toLowerCase();
  const encendido = crudo === 'encendido';
  if (crudo && !encendido && crudo !== 'apagado') registro.error(`${INTERRUPTOR_NUMEROS_OFICIALES}=«${crudo}» no es «encendido» ni «apagado»: queda apagado`);
  const cuenta = chatwoot ? { baseUrl: chatwoot.url, accountId: chatwoot.cuentaId, token: chatwoot.token } : null;
  const listaCruda = (entorno[USUARIOS_NUMEROS_QR] ?? '').trim();
  const partes = listaCruda ? listaCruda.split(',').map((p) => p.trim()) : [];
  const usuariosOk = partes.every((p) => /^[1-9]\d{0,9}$/.test(p));
  const usuarios = usuariosOk ? [...new Set(partes.map(Number))] : [];
  const fijas = () => lineasFijas(process.env);
  let activo = encendido;
  if (encendido) {
    const faltan = [
      ...(cuenta ? [] : ['CHATWOOT_URL/CHATWOOT_TOKEN/CHATWOOT_CUENTA_ID']),
      ...(usuariosOk ? [] : [`${USUARIOS_NUMEROS_QR} (solo ids de Chatwoot separados por comas)`]),
      ...(lineasFijas(entorno) ? [] : ['CHATWOOT_BANDEJAS_CRM (las líneas fijas, p. ej. 4,6) o CRM_BANDEJAS_IA bien escrita']),
    ];
    if (faltan.length) {
      registro.error(`${INTERRUPTOR_NUMEROS_OFICIALES}=encendido, pero falta o no vale: ${faltan.join(', ')}. Queda apagado.`);
      activo = false;
    }
  }
  registro.log(
    `«Números oficiales (API de Meta)» ${activo ? 'ENCENDIDO' : 'apagado'}` +
      (activo ? ` · ${textoQuienConecta(usuarios)}` : ''),
  );
  return { activo, cuenta, usuarios, graphUrl: GRAPH_URL, fijas };
}

/** 422 con `errores` por campo (`nombre`, `phoneNumberId`, `wabaId`, `token`, `general`): el contrato del script. */
export class ErrorDatosNumeroOficial extends ErrorValidacion {
  constructor(readonly errores: Record<string, string>) {
    super(Object.values(errores)[0] ?? 'Revisa los datos.', Object.entries(errores).map(([campo, mensaje]) => ({ campo, mensaje })));
  }
}

/** 502 cuando Meta (la Graph API) no contesta. */
export class ErrorMetaNoDisponible extends ErrorAplicacion {
  readonly codigo = 'error_interno' as const;
  readonly estadoHttp = 502;
  constructor(mensaje = 'Meta no responde. Vuelve a intentarlo en un momento.') {
    super(mensaje);
  }
}

/** Todas las respuestas de error: `Cache-Control: no-store` y, en un 422 de datos, `errores`. */
@Catch()
export class FiltroNumerosOficiales implements ExceptionFilter {
  private readonly general = new FiltroErrores();

  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const respuesta = http.getResponse<{ setHeader(nombre: string, valor: string): unknown; status(codigo: number): { json(cuerpo: unknown): void } }>();
    respuesta.setHeader('Cache-Control', 'no-store');
    if (error instanceof ErrorDatosNumeroOficial || error instanceof ErrorNombreNumeroQr || error instanceof ErrorConfirmacionQuitar) {
      const peticion = http.getRequest<{ solicitudId?: string }>();
      respuesta.status(error.estadoHttp).json({ codigo: error.codigo, mensaje: error.message, detalles: error.detalles, errores: error.errores, solicitudId: peticion.solicitudId ?? 'sin-id' });
      return;
    }
    this.general.catch(error, host);
  }
}

type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const texto = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : null);
const clave = (nombre: string) => nombre.normalize('NFC').trim().toLocaleLowerCase('es');

/** Un id de Meta (Phone Number ID, WABA ID): solo dígitos. Pura. */
export function idDeMeta(crudo: unknown): string | null {
  const t = typeof crudo === 'string' || typeof crudo === 'number' ? String(crudo).trim() : '';
  return /^\d{5,25}$/.test(t) ? t : null;
}

/** Un token de acceso de Meta: sin espacios ni caracteres raros. No se comprueba aquí si vale: eso lo dice Meta. Pura. */
export function tokenDeMeta(crudo: unknown): string | null {
  const t = typeof crudo === 'string' ? crudo.trim() : '';
  return /^[A-Za-z0-9._|-]{30,2048}$/.test(t) ? t : null;
}

/** `+57 300 123 4567` (como lo da Meta) → `+573001234567`; `null` si no es un número. Pura. */
export function numeroE164(crudo: unknown): string | null {
  const d = typeof crudo === 'string' ? crudo.replace(/[^\d]/g, '') : '';
  return /^\d{8,15}$/.test(d) ? `+${d}` : null;
}

/** El id de una bandeja en la ruta: 422 si no es un entero positivo (antes de llamar a nadie). */
export function validarBandeja(crudo: unknown): number {
  const n = typeof crudo === 'string' && /^\d{1,9}$/.test(crudo) ? Number(crudo) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) throw new ErrorValidacion('Esa línea no existe.', [{ campo: 'bandeja', mensaje: 'un número de bandeja' }]);
  return n;
}

/** Un texto que puede llevar el token: se quita. Corto y en una línea. */
function sinSecreto(t: string, secretos: (string | null | undefined)[]): string {
  let r = t.replace(/[\u0000-\u001f\u007f]/g, ' ');
  for (const s of secretos) if (s) r = r.split(s).join('***');
  return r.slice(0, 200);
}

interface RespuestaGraph {
  estado: number;
  cuerpo: Obj;
}

/** `GET` a la Graph API con el token en la cabecera (nunca en la URL). Solo lanza si Meta no contesta. */
async function leerGraph(base: string, ruta: string, token: string): Promise<RespuestaGraph> {
  let r: Response;
  try {
    r = await fetch(`${base}${ruta}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ErrorMetaNoDisponible();
  }
  const crudo = await r.text().catch(() => '');
  try {
    return { estado: r.status, cuerpo: crudo ? o(JSON.parse(crudo)) : {} };
  } catch {
    return { estado: r.status, cuerpo: {} };
  }
}

/**
 * Lo que dice un error de Meta (`error.code`, `error_subcode`), en palabras para el negocio y en el campo del formulario
 * que corresponde. Códigos de la Graph API: 190 token no válido o vencido; 100 objeto inexistente o sin acceso; 10 y 200
 * sin permiso. Pura.
 */
export function errorDeMeta(cuerpo: Obj, estado: number, campo: 'phoneNumberId' | 'wabaId'): Record<string, string> {
  const e = o(cuerpo.error);
  const codigo = Number(e.code);
  if (codigo === 190 || estado === 401) return { token: 'Meta no acepta ese token (no es válido o venció). Genera un token permanente del usuario del sistema y pégalo de nuevo.' };
  if (codigo === 10 || codigo === 200 || estado === 403) {
    return { token: 'El token no tiene permiso sobre esa cuenta de WhatsApp. Asígnale la cuenta al usuario del sistema y dale los permisos whatsapp_business_management y whatsapp_business_messaging.' };
  }
  if (codigo === 100 || estado === 400 || estado === 404) {
    return campo === 'phoneNumberId'
      ? { phoneNumberId: 'Meta no encuentra ese identificador de número con este token. Cópialo de nuevo desde WhatsApp Manager › Números de teléfono.' }
      : { wabaId: 'Meta no encuentra esa cuenta de WhatsApp (WABA) con este token. Cópiala de nuevo desde WhatsApp Manager.' };
  }
  return { general: `Meta respondió ${estado}${Number.isFinite(codigo) ? ` (código ${codigo})` : ''}. Vuelve a intentarlo en un momento.` };
}

/** Lo que Meta dice del número, comprobado con el token (solo lectura). */
export interface NumeroEnMeta {
  phoneNumberId: string;
  wabaId: string;
  /** `+573001234567`. */
  numero: string;
  nombreVerificado: string | null;
}

/** Una bandeja de WhatsApp de la cuenta, con solo lo que se usa de su `provider_config` (nunca el token). */
interface BandejaWhatsapp {
  id: number;
  nombre: string;
  canal: string;
  proveedor: string | null;
  numero: string | null;
  phoneNumberId: string | null;
  wabaId: string | null;
}

export interface LineaOficial {
  bandejaId: number;
  nombre: string;
  /** `+573001234567`. */
  numero: string | null;
}

export type EstadoNumerosOficiales = { activo: false } | { activo: true; lineas: LineaOficial[] };

export type EstadoWebhook = 'registrado' | 'otro' | 'desconocido';

/** El estado de una línea, de `GET /inboxes/:id/health` de Chatwoot (que pregunta a Meta). Sin token ni datos de nadie. */
export interface EstadoLineaOficial {
  bandejaId: number;
  /** true si Meta dice `CONNECTED` y los mensajes del número llegan a Chatwoot. */
  conectado: boolean;
  /** Qué revisar, en palabras; `null` si está conectado. */
  motivo: string | null;
  /** `status` de Meta (CONNECTED, FLAGGED, RESTRICTED…). */
  estado: string | null;
  /** `quality_rating`: GREEN, YELLOW, RED, UNKNOWN. */
  calidad: string | null;
  /** El límite de mensajes (`whatsapp_business_manager_messaging_limit`): TIER_250, TIER_1K… */
  limite: string | null;
  nombreVerificado: string | null;
  /** `name_status`: APPROVED, PENDING_REVIEW, DECLINED… */
  estadoNombre: string | null;
  /** `account_mode`: LIVE o SANDBOX. */
  modo: string | null;
  webhook: EstadoWebhook;
  /** Meta dice que el número sigue en la app WhatsApp Business del teléfono (coexistencia). */
  enAppWhatsapp: boolean | null;
  /** true si el fallo es del token (Meta lo rechaza): hay que actualizarlo. */
  tokenRechazado: boolean;
  revisadoEn: string;
}

/** ¿Llegan a Chatwoot los mensajes del número? La URL que manda (número > WABA > app) frente a la que espera Chatwoot. Pura. */
export function estadoDelWebhook(salud: Obj): EstadoWebhook {
  const esperada = texto(salud.expected_webhook_url);
  const wc = o(salud.webhook_configuration);
  const efectiva = texto(wc.phone_number) ?? texto(wc.whatsapp_business_account) ?? texto(wc.application);
  if (!esperada || !efectiva) return 'desconocido';
  const norma = (u: string) => u.replace(/\/+$/, '').toLowerCase();
  return norma(esperada) === norma(efectiva) ? 'registrado' : 'otro';
}

/** El estado, con lo que devolvió Chatwoot (`/health`). Pura. */
export function estadoDeSalud(bandejaId: number, salud: Obj, ahora: Date): EstadoLineaOficial {
  const estado = texto(salud.status);
  const webhook = estadoDelWebhook(salud);
  const motivos: string[] = [];
  if (estado && estado !== 'CONNECTED') motivos.push(`Meta dice que el número está «${estado}».`);
  if (!estado) motivos.push('Meta no dijo el estado del número.');
  if (webhook === 'otro') motivos.push('Meta no manda los mensajes de este número a Chatwoot: pulsa «Volver a registrar el webhook».');
  if (webhook === 'desconocido') motivos.push('No se pudo saber a dónde manda Meta los mensajes de este número.');
  if (texto(salud.account_mode) === 'SANDBOX') motivos.push('El número está en modo de prueba de Meta (SANDBOX).');
  return {
    bandejaId,
    conectado: motivos.length === 0,
    motivo: motivos.length ? motivos.join(' ') : null,
    estado,
    calidad: texto(salud.quality_rating),
    limite: texto(salud.messaging_limit_tier),
    nombreVerificado: texto(salud.verified_name),
    estadoNombre: texto(salud.name_status),
    modo: texto(salud.account_mode),
    webhook,
    enAppWhatsapp: typeof salud.is_on_biz_app === 'boolean' ? salud.is_on_biz_app : null,
    tokenRechazado: false,
    revisadoEn: ahora.toISOString(),
  };
}

export type PasoQuitarOficial = 'chatwoot' | 'crm';

export interface InformeQuitarOficial {
  completo: boolean;
  pasos: { paso: PasoQuitarOficial; estado: EstadoPaso; detalle: string | null }[];
  conteos: { conversaciones: number; contactosBorrados: number; contactosConservados: number; leadsBorrados: number; leadsConservados: number };
}

export interface ResumenQuitarOficial {
  bandejaId: number;
  nombre: string;
  conversaciones: number;
  leads: number;
  contactos: number;
}

interface PeticionConCabeceras {
  headers: Cabeceras;
}

/** Lo que se quita: la bandeja (si sigue en Chatwoot) o, si un quitar anterior ya la borró, lo que planeó. */
interface ObjetivoQuitar {
  bandejaId: number;
  nombre: string;
  enChatwoot: boolean;
  anterior: QuitarAnterior | null;
}

/** Lo que se pide para conectar un número, ya validado. Sin `nombre`: «WhatsApp <número>». */
export interface AltaNumeroOficial {
  nombre: string | null;
  phoneNumberId: string;
  wabaId: string;
  token: string;
}

/**
 * el corazón de «Números oficiales», sin la puerta. Lo usan la ruta de Chatwoot (sesión de
 * administrador de Chatwoot) y el módulo «Conexiones» del CRM (`modulos/conexiones/`, permiso `conexiones:administrar`):
 * una sola lógica para leer las líneas, comprobar en Meta, crear la bandeja y revisar el webhook.
 */
export class NucleoNumerosOficiales {
  /** Las bandejas con una operación en curso (quitar o actualizar), desde Chatwoot o desde el CRM: una segunda a la vez es un 409. */
  static readonly ocupadas = new Set<number>();
  readonly estados = new Map<number, { hasta: number; valor: EstadoLineaOficial }>();
  private piezasQuitar: QuitarLinea | null = null;

  constructor(
    private readonly opciones: OpcionesNumerosOficiales,
    private readonly db: Pick<BaseDatos, 'query' | 'transaccion'> | undefined,
    private readonly auditor: Pick<Auditor, 'registrar'> | undefined,
    private readonly sincronizador: Pick<SincronizadorChatwoot, 'estado' | 'todas'> | undefined,
    private readonly registro: Logger,
  ) {}

  /** Encendido (`CRM_NUMEROS_OFICIALES`), con Chatwoot y con las líneas fijas conocidas. */
  get activo(): boolean {
    return !!this.opciones.activo && !!this.opciones.cuenta && this.opciones.fijas() !== null;
  }

  get piezas(): QuitarLinea {
    this.piezasQuitar ??= new QuitarLinea(this.opciones.cuenta as CuentaChatwoot, this.db, this.auditor, this.sincronizador, this.registro);
    return this.piezasQuitar;
  }

  // ── Chatwoot ──────────────────────────────────────────────────────────────

  /** Las bandejas de WhatsApp de la cuenta (y el nombre de todas), sin el token de ninguna. */
  async leerBandejas(): Promise<{ todas: { id: number; nombre: string }[]; whatsapp: BandejaWhatsapp[] }> {
    const r = await this.piezas.pedirChatwoot('GET', '/inboxes');
    if (r.estado < 200 || r.estado >= 300) throw this.piezas.falloChatwoot('leer las bandejas', r.estado);
    const lista = Array.isArray(r.cuerpo.payload) ? (r.cuerpo.payload as unknown[]).map(o) : [];
    const validas = lista.filter((b) => Number.isSafeInteger(Number(b.id)) && Number(b.id) > 0);
    return {
      todas: validas.map((b) => ({ id: Number(b.id), nombre: String(b.name ?? '') })),
      whatsapp: validas
        .filter((b) => b.channel_type === CANAL_WHATSAPP)
        .map((b) => {
          const pc = o(b.provider_config);
          return {
            id: Number(b.id),
            nombre: String(b.name ?? ''),
            canal: String(b.channel_type),
            proveedor: texto(b.provider),
            numero: texto(b.phone_number),
            phoneNumberId: idDeMeta(pc.phone_number_id),
            wabaId: idDeMeta(pc.business_account_id),
          };
        }),
    };
  }

  esAdicional(b: { id: number; canal: string; proveedor: string | null }): boolean {
    return esLineaOficialAdicional({ id: b.id, canal: b.canal, proveedor: b.proveedor }, this.opciones.fijas() ?? null);
  }

  /** La línea oficial adicional `id`; 422 si la bandeja existe y no lo es (las del `.env`), 404 si no existe. */
  async lineaAdicional(id: number): Promise<BandejaWhatsapp> {
    const { todas, whatsapp } = await this.leerBandejas();
    const b = whatsapp.find((x) => x.id === id);
    if (b && this.esAdicional(b)) return b;
    if (b || todas.some((x) => x.id === id)) {
      throw new ErrorValidacion('Esa no es una línea oficial adicional: no se cambia desde aquí.', [{ campo: 'bandeja', mensaje: 'línea fija o de otro tipo' }]);
    }
    throw new ErrorNoEncontrado('Esa línea no existe en Chatwoot.');
  }

  /** `GET /inboxes/:id/health`: Chatwoot pregunta a Meta (solo lectura, con el token guardado). */
  async salud(bandejaId: number): Promise<{ salud: Obj } | { tokenRechazado: boolean; detalle: string }> {
    const r = await this.piezas.pedirChatwoot('GET', `/inboxes/${bandejaId}/health`, undefined, 40_000);
    if (r.estado >= 200 && r.estado < 300) return { salud: r.cuerpo };
    if (r.estado === 422) {
      const e = o(r.cuerpo.error);
      const rechazado = e.type === 'authorization' || Number(e.code) === 190;
      this.registro.warn(`Chatwoot no pudo leer la salud de la bandeja ${bandejaId} en Meta (código ${Number(e.code) || 'sin código'})`);
      return { tokenRechazado: rechazado, detalle: rechazado ? 'Meta rechaza el token de esta línea: actualízalo con «Actualizar datos».' : 'Meta no contestó al revisar la línea.' };
    }
    throw this.piezas.falloChatwoot('revisar la línea', r.estado);
  }

  async estadoAhora(bandejaId: number): Promise<EstadoLineaOficial> {
    const ahora = new Date();
    const s = await this.salud(bandejaId);
    const valor: EstadoLineaOficial =
      'salud' in s
        ? estadoDeSalud(bandejaId, s.salud, ahora)
        : {
            bandejaId,
            conectado: false,
            motivo: s.detalle,
            estado: null,
            calidad: null,
            limite: null,
            nombreVerificado: null,
            estadoNombre: null,
            modo: null,
            webhook: 'desconocido',
            enAppWhatsapp: null,
            tokenRechazado: s.tokenRechazado,
            revisadoEn: ahora.toISOString(),
          };
    this.estados.set(bandejaId, { hasta: Date.now() + ESTADO_VALE_MS, valor });
    return valor;
  }

  /** `POST /inboxes/:id/register_webhook` (Chatwoot suscribe la app a la WABA y pone la URL en el número). */
  async registrarWebhook(bandejaId: number): Promise<boolean> {
    const r = await this.piezas.pedirChatwoot('POST', `/inboxes/${bandejaId}/register_webhook`, {}, 40_000);
    if (r.estado >= 200 && r.estado < 300) return true;
    if (r.estado === 422) {
      this.registro.warn(`Chatwoot no pudo registrar el webhook de la bandeja ${bandejaId} en Meta`);
      return false;
    }
    throw this.piezas.falloChatwoot('registrar el webhook', r.estado);
  }

  /** Comprueba el webhook y, si Meta no manda los mensajes a Chatwoot, lo vuelve a registrar una vez. */
  async asegurarWebhook(bandejaId: number): Promise<EstadoLineaOficial> {
    this.estados.delete(bandejaId);
    const antes = await this.estadoAhora(bandejaId);
    if (antes.webhook === 'registrado' || antes.tokenRechazado) return antes;
    await this.registrarWebhook(bandejaId);
    return this.estadoAhora(bandejaId);
  }

  // ── Meta (solo lectura) ───────────────────────────────────────────────────

  /**
   * Comprueba con el token, en SOLO LECTURA, que el número existe, que es de esa WABA y cuál es. Lanza el 422 con el campo
   * que falla. El token nunca sale en un mensaje.
   */
  async comprobarEnMeta(phoneNumberId: string, wabaId: string, token: string): Promise<NumeroEnMeta> {
    const base = this.opciones.graphUrl;
    const n = await leerGraph(base, `/${phoneNumberId}?fields=id,display_phone_number,verified_name,code_verification_status,status`, token);
    if (n.estado < 200 || n.estado >= 300) {
      this.registro.warn(`Meta respondió ${n.estado} (código ${Number(o(n.cuerpo.error).code) || 'sin código'}) al comprobar un número`);
      throw new ErrorDatosNumeroOficial(errorDeMeta(n.cuerpo, n.estado, 'phoneNumberId'));
    }
    const numero = numeroE164(n.cuerpo.display_phone_number);
    if (!numero || String(n.cuerpo.id ?? '') !== phoneNumberId) {
      throw new ErrorDatosNumeroOficial({ phoneNumberId: 'Ese identificador no es el de un número de WhatsApp. Cópialo de WhatsApp Manager › Números de teléfono.' });
    }
    const w = await leerGraph(base, `/${wabaId}/phone_numbers?fields=id&limit=100`, token);
    if (w.estado < 200 || w.estado >= 300) {
      this.registro.warn(`Meta respondió ${w.estado} (código ${Number(o(w.cuerpo.error).code) || 'sin código'}) al comprobar una WABA`);
      throw new ErrorDatosNumeroOficial(errorDeMeta(w.cuerpo, w.estado, 'wabaId'));
    }
    const ids = (Array.isArray(w.cuerpo.data) ? (w.cuerpo.data as unknown[]) : []).map((x) => String(o(x).id ?? ''));
    if (!ids.includes(phoneNumberId)) {
      throw new ErrorDatosNumeroOficial({ wabaId: 'Ese número no es de esa cuenta de WhatsApp (WABA). Revisa los dos identificadores en WhatsApp Manager.' });
    }
    return { phoneNumberId, wabaId, numero, nombreVerificado: texto(n.cuerpo.verified_name) };
  }

  // ── Alta ──────────────────────────────────────────────────────────────────

  /**
   * Todo lo que se comprueba antes de crear, sin crear nada: el nombre libre, el número sin conectar, la WABA que no es
   * la de una línea fija y, en Meta (solo lectura), que la clave sirve y el número es de esa WABA. Lanza el 422 del
   * campo que falla. Es «Probar conexión» del CRM y el primer paso de `crear`.
   */
  async comprobarAlta(alta: AltaNumeroOficial): Promise<{ meta: NumeroEnMeta; nombre: string }> {
    const { todas, whatsapp } = await this.leerBandejas();
    const nombreLibre = (nombre: string) => !todas.some((b) => clave(b.nombre) === clave(nombre));
    if (alta.nombre && !nombreLibre(alta.nombre)) throw new ErrorNombreNumeroQr({ nombre: 'Ya hay una línea con ese nombre en Chatwoot. Usa otro nombre.' });
    const fijas = this.opciones.fijas() ?? new Set<number>();
    if (whatsapp.some((b) => b.phoneNumberId === alta.phoneNumberId)) {
      throw new ErrorDatosNumeroOficial({ phoneNumberId: 'Ese número ya está conectado en Chatwoot.' });
    }
    // Chatwoot, al crear la bandeja, vuelve a suscribir la app a la WABA: no se toca la de una línea fija (las líneas oficiales).
    if (whatsapp.some((b) => fijas.has(b.id) && b.wabaId === alta.wabaId)) {
      throw new ErrorDatosNumeroOficial({
        wabaId: 'Esa cuenta de WhatsApp es la de una línea principal del negocio: ya está conectada.',
      });
    }
    const meta = await this.comprobarEnMeta(alta.phoneNumberId, alta.wabaId, alta.token);
    if (whatsapp.some((b) => b.numero === meta.numero)) throw new ErrorDatosNumeroOficial({ phoneNumberId: 'Ese número ya está conectado en Chatwoot.' });
    const nombre = alta.nombre ?? nombrePropuesto(meta.numero);
    if (!alta.nombre && !nombreLibre(nombre)) throw new ErrorNombreNumeroQr({ nombre: `Ya hay una línea llamada «${nombre}» en Chatwoot. Escribe otro nombre.` });
    return { meta, nombre };
  }

  /**
   * Conecta el número: `comprobarAlta`, crea la bandeja en Chatwoot (`POST /inboxes`, canal `whatsapp`, proveedor
   * `whatsapp_cloud`), audita con `auditar` y revisa el webhook (si no quedó, lo repite una vez). El token va solo a Chatwoot.
   */
  async crear(alta: AltaNumeroOficial, auditar: (bandejaId: number) => Promise<void>): Promise<{ linea: LineaOficial; estado: EstadoLineaOficial }> {
    const { meta, nombre } = await this.comprobarAlta(alta);
    const r = await this.piezas.pedirChatwoot(
      'POST',
      '/inboxes',
      {
        name: nombre,
        channel: {
          type: 'whatsapp',
          phone_number: meta.numero,
          provider: PROVEEDOR_CLOUD_API,
          provider_config: { api_key: alta.token, phone_number_id: meta.phoneNumberId, business_account_id: meta.wabaId },
        },
      },
      60_000,
    );
    if (r.estado === 422 || r.estado === 400) {
      const detalle = sinSecreto(String(r.cuerpo.message ?? r.cuerpo.error ?? ''), [alta.token]);
      this.registro.warn(`Chatwoot no creó la bandeja (${r.estado})${detalle ? `: ${detalle}` : ''}`);
      throw new ErrorDatosNumeroOficial({ general: `Chatwoot no aceptó el número${detalle ? ` (${detalle})` : ''}. Revisa los datos y vuelve a intentarlo.` });
    }
    if (r.estado < 200 || r.estado >= 300) throw this.piezas.falloChatwoot('crear la bandeja', r.estado);
    const bandejaId = Number(r.cuerpo.id);
    if (!Number.isSafeInteger(bandejaId) || bandejaId <= 0) throw new ErrorChatwootNoDisponible('Chatwoot creó la línea pero no dijo cuál es: búscala en Chatwoot.');
    await auditar(bandejaId);
    // Chatwoot ya intentó registrar el webhook al crear la bandeja: se comprueba (y, si no quedó, se repite una vez).
    let estado: EstadoLineaOficial;
    try {
      estado = await this.asegurarWebhook(bandejaId);
    } catch (e) {
      estado = { ...estadoDeSalud(bandejaId, {}, new Date()), motivo: `La línea quedó creada, pero no se pudo revisar: ${(e as Error).message}` };
    }
    return { linea: { bandejaId, nombre, numero: meta.numero }, estado };
  }

  // ── Quitar (misma lógica) ──────────────────────────────────────────

  /** La línea que se quita: la de Chatwoot (si es adicional) o, si un quitar anterior ya borró la bandeja, lo que planeó. */
  async objetivo(id: number): Promise<ObjetivoQuitar> {
    try {
      const b = await this.lineaAdicional(id);
      return { bandejaId: id, nombre: b.nombre || `Bandeja ${id}`, enChatwoot: true, anterior: null };
    } catch (e) {
      if (!(e instanceof ErrorNoEncontrado)) throw e;
      const anterior = await this.piezas.anterior('numero_oficial_quitar_iniciado', 'numero_oficial_quitado', 'bandejaId', String(id));
      if (!anterior) throw e;
      return { bandejaId: id, nombre: `Bandeja ${id}`, enChatwoot: false, anterior };
    }
  }

  planificar(obj: ObjetivoQuitar): Promise<PlanQuitar> {
    return this.piezas.planificar(obj.enChatwoot ? obj.bandejaId : null, obj.anterior, ORIGEN_LEAD_OFICIAL);
  }

  /**
   * cambia el nombre o la clave (token) de una línea oficial adicional, sin la puerta: lo usan el menú de Chatwoot
   * y «Conexiones» del CRM. Con clave nueva, la comprueba en Meta antes y vuelve a registrar el webhook después.
   */
  async actualizar(id: number, pedido: { nombre: string | null; token: string | null }, quien: QuienQuita): Promise<{ linea: LineaOficial; estado: EstadoLineaOficial | null }> {
    const { nombre, token } = pedido;
    if (NucleoNumerosOficiales.ocupadas.has(id)) throw new ErrorConflicto('Ya se está cambiando esa línea. Espera a que termine.');
    NucleoNumerosOficiales.ocupadas.add(id);
    try {
      const linea = await this.lineaAdicional(id);
      const cambios: Obj = {};
      if (nombre && clave(nombre) !== clave(linea.nombre)) {
        const { todas } = await this.leerBandejas();
        if (todas.some((b) => b.id !== id && clave(b.nombre) === clave(nombre))) throw new ErrorNombreNumeroQr({ nombre: 'Ya hay una línea con ese nombre en Chatwoot. Usa otro nombre.' });
        cambios.name = nombre;
      } else if (nombre && nombre !== linea.nombre) {
        cambios.name = nombre;
      }
      if (token) {
        if (!linea.phoneNumberId || !linea.wabaId) throw new ErrorDatosNumeroOficial({ general: 'A esta línea le faltan sus datos de Meta en Chatwoot: vuelve a conectarla desde «Conexiones».' });
        await this.comprobarEnMeta(linea.phoneNumberId, linea.wabaId, token);
        // Chatwoot reemplaza el provider_config entero: se manda el que tiene, con la clave nueva (conserva el token de
        // verificación del webhook y el PIN). Se lee aquí y no se guarda en ningún sitio.
        const actual = await this.piezas.pedirChatwoot('GET', `/inboxes/${id}`);
        if (actual.estado < 200 || actual.estado >= 300) throw this.piezas.falloChatwoot('leer la línea', actual.estado);
        const pc = o(actual.cuerpo.provider_config);
        if (Object.keys(pc).length === 0) throw new ErrorChatwootNoDisponible('Chatwoot no dejó leer la configuración de la línea: el CRM no tiene permiso para verla.');
        cambios.channel = { provider_config: { ...pc, api_key: token } };
      }
      if (Object.keys(cambios).length === 0) return { linea: { bandejaId: id, nombre: linea.nombre, numero: linea.numero }, estado: null };
      const r = await this.piezas.pedirChatwoot('PATCH', `/inboxes/${id}`, cambios, 60_000);
      if (r.estado === 422 || r.estado === 400) {
        const detalle = sinSecreto(String(r.cuerpo.message ?? r.cuerpo.error ?? ''), [token]);
        this.registro.warn(`Chatwoot no actualizó la bandeja ${id} (${r.estado})${detalle ? `: ${detalle}` : ''}`);
        throw new ErrorDatosNumeroOficial(token ? { token: `Chatwoot no aceptó el token nuevo${detalle ? ` (${detalle})` : ''}.` } : { general: `Chatwoot no aceptó el cambio${detalle ? ` (${detalle})` : ''}.` });
      }
      if (r.estado < 200 || r.estado >= 300) throw this.piezas.falloChatwoot('actualizar la línea', r.estado);
      this.registro.log(`línea oficial de la bandeja ${id} ACTUALIZADA (${[cambios.name ? 'nombre' : '', token ? 'token' : ''].filter(Boolean).join(' y ')}) por el ${textoQuien(quien)}`);
      await this.auditar('numero_oficial_actualizado', quien, id, { nombreCambiado: !!cambios.name, tokenCambiado: !!token });
      let estado: EstadoLineaOficial | null = null;
      if (token) {
        // La suscripción de la WABA y la URL del número se vuelven a registrar con el token nuevo.
        try {
          await this.registrarWebhook(id);
          this.estados.delete(id);
          estado = await this.estadoAhora(id);
        } catch (e) {
          estado = { ...estadoDeSalud(id, {}, new Date()), motivo: `El token quedó cambiado, pero no se pudo revisar la línea: ${(e as Error).message}` };
        }
      }
      return { linea: { bandejaId: id, nombre: (cambios.name as string | undefined) ?? linea.nombre, numero: linea.numero }, estado };
    } finally {
      NucleoNumerosOficiales.ocupadas.delete(id);
    }
  }

  /** lo que borraría «Quitar número», con los conteos reales (no toca nada). */
  async resumenQuitar(id: number): Promise<ResumenQuitarOficial> {
    const obj = await this.objetivo(id);
    const plan = await this.planificar(obj);
    return { bandejaId: id, nombre: obj.nombre, conversaciones: plan.conversaciones, leads: plan.leads.length, contactos: plan.contactosBorrar.length };
  }

  /** «Quitar número» con la confirmación (el nombre tal cual); con otra operación en curso sobre la línea, 409. */
  async quitar(id: number, confirmacion: unknown, quien: QuienQuita): Promise<InformeQuitarOficial> {
    if (NucleoNumerosOficiales.ocupadas.has(id)) throw new ErrorConflicto('Ya se está cambiando o quitando esa línea. Espera a que termine.');
    NucleoNumerosOficiales.ocupadas.add(id);
    try {
      const obj = await this.objetivo(id);
      if (typeof confirmacion !== 'string' || clave(confirmacion) !== clave(obj.nombre)) {
        throw new ErrorConfirmacionQuitar({ confirmacion: `Para confirmar, escribe el nombre del número tal cual: «${obj.nombre}».` });
      }
      return await this.ejecutarQuitar(obj, quien);
    } finally {
      NucleoNumerosOficiales.ocupadas.delete(id);
      this.estados.delete(id);
    }
  }

  async ejecutarQuitar(obj: ObjetivoQuitar, quien: QuienQuita): Promise<InformeQuitarOficial> {
    const pasos: InformeQuitarOficial['pasos'] = (['chatwoot', 'crm'] as PasoQuitarOficial[]).map((paso) => ({ paso, estado: 'pendiente', detalle: null }));
    const conteos: InformeQuitarOficial['conteos'] = { conversaciones: 0, contactosBorrados: 0, contactosConservados: 0, leadsBorrados: 0, leadsConservados: 0 };
    let plan: PlanQuitar | null = null;
    const correr = async (i: number, trabajo: () => Promise<EstadoPaso>): Promise<boolean> => {
      const paso = pasos[i]!;
      try {
        paso.estado = await trabajo();
        return true;
      } catch (e) {
        paso.estado = 'fallo';
        paso.detalle = e instanceof ErrorAplicacion ? e.message : 'Error inesperado del CRM.';
        if (!(e instanceof ErrorAplicacion)) this.registro.error(`Quitar la bandeja ${obj.bandejaId}, paso ${paso.paso}: ${(e as Error).message}`);
        return false;
      }
    };
    const ok =
      (await correr(0, async () => {
        const p = await this.planificar(obj);
        plan = p;
        conteos.conversaciones = p.conversaciones;
        conteos.contactosConservados = p.contactosConservados;
        conteos.leadsConservados = p.leadsConservados;
        // Antes de borrar nada: si esto no se escribe, no se sigue (sin él no se podría terminar un reintento).
        await this.auditar('numero_oficial_quitar_iniciado', quien, obj.bandejaId, { leads: p.leads, conversaciones: p.conversaciones, contactos: p.contactosBorrar.length }, true);
        const r = await this.piezas.borrarEnChatwoot(obj.enChatwoot ? obj.bandejaId : null, p);
        conteos.contactosBorrados = r.contactosBorrados;
        return r.estado;
      })) &&
      (await correr(1, async () => {
        const r = await this.piezas.borrarEnCrm(plan as PlanQuitar, {
          origen: 'numero_oficial_quitado',
          bandejaId: obj.bandejaId,
          chatwootUsuarioId: quien.chatwootUsuarioId,
          ...(quien.actorId ? { actorId: quien.actorId, desde: 'conexiones' } : {}),
        });
        conteos.leadsBorrados = r.leadsBorrados;
        return r.estado;
      }));
    this.registro.log(
      `línea oficial de la bandeja ${obj.bandejaId} ${ok ? 'QUITADA' : 'quitada A MEDIAS'} (${textoQuien(quien)}): ` +
        pasos.map((p) => `${p.paso}=${p.estado}`).join(' ') +
        ` · conversaciones=${conteos.conversaciones} contactos=${conteos.contactosBorrados} leads=${conteos.leadsBorrados}`,
    );
    await this.auditar(ok ? 'numero_oficial_quitado' : 'numero_oficial_quitar_incompleto', quien, obj.bandejaId, {
      ...conteos,
      pasos: Object.fromEntries(pasos.map((p) => [p.paso, p.estado])),
    });
    return { completo: ok, pasos, conteos };
  }

  // ── Auditoría ─────────────────────────────────────────────────────────────

  /**
   * La auditoría del CRM: quién (id de Chatwoot) y qué bandeja; nunca el nombre, el número ni el token. Si falla, lo hecho
   * se queda y queda en el log; `estricta`: lanza, y lo que venía detrás no se hace.
   */
  async auditar(accion: string, actor: number | QuienQuita, bandejaId: number, datos: Record<string, unknown>, estricta = false): Promise<void> {
    const quien = comoQuien(actor);
    if (!this.db || !this.auditor) {
      this.registro.error(`sin auditoría (el módulo no tiene BaseDatos o Auditor): ${accion} de la bandeja ${bandejaId} por el ${textoQuien(quien)}`);
      if (estricta) throw new Error(`sin auditoría para ${accion}`);
      return;
    }
    try {
      const cuentaId = await this.piezas.cuentaDelCrm();
      await this.auditor.registrar({
        cuentaId,
        actorId: quien.actorId,
        accion,
        recurso: 'numero_whatsapp_oficial',
        recursoId: null,
        solicitudId: randomUUID(),
        despues: { chatwootUsuarioId: quien.chatwootUsuarioId, bandejaId, ...datos, ...(quien.actorId ? { desde: 'conexiones' } : {}) },
      });
    } catch (e) {
      this.registro.error(`No se pudo auditar ${accion} (bandeja ${bandejaId}, ${textoQuien(quien)}): ${(e as Error).message}`);
      if (estricta) throw e;
    }
  }
}

/** El nombre de la línea si no se escribe otro: «WhatsApp +57 300 123 4567». Pura. */
export function nombrePropuesto(numero: string): string {
  return `WhatsApp ${formatearNumero(numero) ?? numero}`;
}

@Controller('chatwoot-botones/numeros-oficiales')
@UseFilters(FiltroNumerosOficiales)
export class ControladorNumerosOficiales {
  private readonly registro = new Logger('NumerosOficiales');
  /** la lógica compartida con «Conexiones». Sin `opciones`, apagado (`activo` es false y nada lo usa). */
  private readonly nucleo: NucleoNumerosOficiales;

  constructor(
    @Optional() @Inject(OPCIONES_NUMEROS_OFICIALES) private readonly opciones?: OpcionesNumerosOficiales,
    @Optional() @Inject(BaseDatos) private readonly db?: Pick<BaseDatos, 'query' | 'transaccion'>,
    @Optional() @Inject(Auditor) private readonly auditor?: Pick<Auditor, 'registrar'>,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'estado' | 'todas'>,
  ) {
    const apagado: OpcionesNumerosOficiales = { activo: false, cuenta: null, usuarios: [], graphUrl: GRAPH_URL, fijas: () => null };
    this.nucleo = new NucleoNumerosOficiales(opciones ?? apagado, db, auditor, sincronizador, this.registro);
  }

  // Sin lanzar: hay pruebas que leen las propiedades del prototipo (sin instancia, `nucleo` no existe).
  private get activo(): boolean {
    return !!this.opciones && !!this.nucleo?.activo;
  }

  // Sin `!` ni lanzar: hay pruebas que leen las propiedades del prototipo. Quien los usa ya pasó por `activo`.
  private get cuenta(): CuentaChatwoot {
    return this.opciones?.cuenta as CuentaChatwoot;
  }


  // ── Puerta ────────────────────────────────────────────────────────────────

  private async identificar(peticion: PeticionConCabeceras): Promise<PersonaDeChatwoot> {
    let persona: PersonaDeChatwoot | null;
    try {
      persona = await quienEnChatwoot(this.cuenta.baseUrl, this.cuenta.accountId, sesionDeCabeceras((n) => peticion.headers[n]));
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos comprobar la sesión en Chatwoot: ${(e as Error).message}`);
    }
    if (!persona) throw new ErrorNoAutenticado('Sesión de Chatwoot no válida para esta cuenta.');
    return persona;
  }

  /** el permiso del CRM (con vínculo) o el respaldo del servidor (sin vínculo); `quien-conecta.ts`. */
  private permitido(persona: PersonaDeChatwoot) {
    return decidirQuienConecta(this.db, persona, this.opciones?.usuarios ?? []);
  }

  /** Apagado: 404 sin preguntar a nadie. Encendido: sesión (401) y permiso (403, con el motivo). */
  private async puerta(peticion: PeticionConCabeceras): Promise<PersonaDeChatwoot> {
    if (!this.activo) throw new ErrorNoEncontrado();
    const persona = await this.identificar(peticion);
    const decision = await this.permitido(persona);
    if (!decision.permitido) throw new ErrorProhibido(decision.motivo ?? 'No puedes conectar números de WhatsApp.');
    return persona;
  }

  // ── Rutas ─────────────────────────────────────────────────────────────────

  @Get()
  @Publico()
  @Header('Cache-Control', 'no-store')
  async listar(@Req() peticion: PeticionConCabeceras): Promise<EstadoNumerosOficiales> {
    if (!this.activo) return { activo: false };
    const persona = await this.identificar(peticion);
    if (!(await this.permitido(persona)).permitido) return { activo: false };
    const { whatsapp } = await this.nucleo.leerBandejas();
    const lineas = whatsapp
      .filter((b) => this.nucleo.esAdicional(b))
      .map((b) => ({ bandejaId: b.id, nombre: b.nombre || `Bandeja ${b.id}`, numero: b.numero }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es') || a.bandejaId - b.bandejaId);
    return { activo: true, lineas };
  }

  /** Conecta un número: comprueba en Meta (solo lectura), crea la bandeja en Chatwoot y comprueba el webhook. */
  @Post()
  @Publico()
  @Header('Cache-Control', 'no-store')
  async conectar(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<{ linea: LineaOficial; estado: EstadoLineaOficial }> {
    const persona = await this.puerta(peticion);
    const c = o(cuerpo);
    const nombre = validarNombreNumero(c.nombre);
    const phoneNumberId = idDeMeta(c.phoneNumberId);
    const wabaId = idDeMeta(c.wabaId);
    const token = tokenDeMeta(c.token);
    const errores: Record<string, string> = {};
    if (!phoneNumberId) errores.phoneNumberId = 'Pega el identificador del número (Phone Number ID): solo números.';
    if (!wabaId) errores.wabaId = 'Pega el identificador de la cuenta de WhatsApp (WABA ID): solo números.';
    if (!token) errores.token = 'Pega el token permanente del usuario del sistema (sin espacios).';
    if (Object.keys(errores).length) throw new ErrorDatosNumeroOficial(errores);

    return this.nucleo.crear({ nombre, phoneNumberId: phoneNumberId!, wabaId: wabaId!, token: token! }, async (bandejaId) => {
      this.registro.log(`línea oficial CONECTADA en la bandeja ${bandejaId} por el usuario ${persona.id} de Chatwoot`);
      await this.nucleo.auditar('numero_oficial_conectado', persona.id, bandejaId, {});
    });
  }

  @Get(':bandeja/estado')
  @Publico()
  @Header('Cache-Control', 'no-store')
  async estado(@Req() peticion: PeticionConCabeceras, @Param('bandeja') crudo: string): Promise<EstadoLineaOficial> {
    await this.puerta(peticion);
    const id = validarBandeja(crudo);
    await this.nucleo.lineaAdicional(id);
    const guardado = this.nucleo.estados.get(id);
    if (guardado && guardado.hasta > Date.now()) return guardado.valor;
    return this.nucleo.estadoAhora(id);
  }

  @Post(':bandeja/webhook')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async webhook(@Req() peticion: PeticionConCabeceras, @Param('bandeja') crudo: string): Promise<EstadoLineaOficial> {
    const persona = await this.puerta(peticion);
    const id = validarBandeja(crudo);
    await this.nucleo.lineaAdicional(id);
    const ok = await this.nucleo.registrarWebhook(id);
    this.nucleo.estados.delete(id);
    const estado = await this.nucleo.estadoAhora(id);
    await this.nucleo.auditar('numero_oficial_webhook', persona.id, id, { registrado: ok && estado.webhook === 'registrado' });
    return estado;
  }

  /** Cambia el nombre de la bandeja y/o el token (comprobado antes en Meta). El token no se devuelve. */
  @Post(':bandeja/actualizar')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async actualizar(@Req() peticion: PeticionConCabeceras, @Param('bandeja') crudo: string, @Body() cuerpo: unknown): Promise<{ linea: LineaOficial; estado: EstadoLineaOficial | null }> {
    const persona = await this.puerta(peticion);
    const id = validarBandeja(crudo);
    const c = o(cuerpo);
    const quiereNombre = typeof c.nombre === 'string' && c.nombre.trim() !== '';
    const quiereToken = typeof c.token === 'string' && c.token.trim() !== '';
    if (!quiereNombre && !quiereToken) throw new ErrorDatosNumeroOficial({ general: 'No hay nada que cambiar: escribe un nombre nuevo o pega un token nuevo.' });
    const nombre = quiereNombre ? validarNombreNumero(c.nombre) : null;
    const token = quiereToken ? tokenDeMeta(c.token) : null;
    if (quiereToken && !token) throw new ErrorDatosNumeroOficial({ token: 'Pega el token permanente del usuario del sistema (sin espacios).' });
    return this.nucleo.actualizar(id, { nombre, token }, { chatwootUsuarioId: persona.id, actorId: null });
  }

  @Get(':bandeja/quitar')
  @Publico()
  @Header('Cache-Control', 'no-store')
  async resumenQuitar(@Req() peticion: PeticionConCabeceras, @Param('bandeja') crudo: string): Promise<ResumenQuitarOficial> {
    await this.puerta(peticion);
    return this.nucleo.resumenQuitar(validarBandeja(crudo));
  }

  /**
   * «Quitar número»: 1. en Chatwoot, los contactos que solo tenían conversaciones en la bandeja y la bandeja (Chatwoot
   * quita la URL del número en Meta y borra sus conversaciones en segundo plano); 2. en el CRM, los leads que nacieron en
   * ella sin actividad en otra línea, como `lead:eliminar`. Para en el primer fallo; todo es idempotente y se puede repetir.
   * Auditoría: `numero_oficial_quitar_iniciado` (estricta, antes de borrar), un `lead_eliminado` por lead y
   * `numero_oficial_quitado` (o `numero_oficial_quitar_incompleto`) con los conteos.
   */
  @Post(':bandeja/quitar')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async quitar(@Req() peticion: PeticionConCabeceras, @Param('bandeja') crudo: string, @Body() cuerpo: unknown): Promise<InformeQuitarOficial> {
    const persona = await this.puerta(peticion);
    return this.nucleo.quitar(validarBandeja(crudo), o(cuerpo).confirmacion, { chatwootUsuarioId: persona.id, actorId: null });
  }
}
