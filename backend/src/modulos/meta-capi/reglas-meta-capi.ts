import { ZONA_HORARIA } from '../../nucleo/zona';
import { createHash, randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { referralsEntrantes } from '../../integraciones/referral-chatwoot';
import { normalizarTelefono } from '../crm/telefono-normalizado';

/**
 * «Agendó asesoría» (evento `Schedule` de la API de conversiones de Meta) al
 * marcar «cita agendada» ([ENT l.930–940];; F-CAPI): las reglas
 * puras. Decidir si se puede enviar y armar el aviso es código, no un modelo.
 *
 * («el negocio quiere que todo use
 * su endpoint y su configuración»): el CRM YA NO llama a `graph.facebook.com`.
 * Hace `POST` JSON a la página del negocio,
 * `https://pagina.ejemplo.invalid/api/capi.php` (el mismo archivo que
 * usan otras herramientas), en su «modo JSON» (`secret` en el cuerpo, comparado con
 * `hash_equals` contra su `shared_secret`). La página normaliza, hace el hash
 * SHA-256, pone el píxel, el token y la versión de la Graph API y envía el
 * `Schedule` a Meta. Por eso aquí no hay píxel, token, versión ni hash: el
 * aviso sale en claro hacia la página, por HTTPS.
 *
 * La página contesta 200 `{"ok":true,"recibido":true}` y cierra la conexión
 * ANTES de llamar a Meta (`kmo_responder_ya`): el CRM sabe que la página lo
 * recibió, no lo que dijo Meta. Ese resultado queda solo en el registro de la
 * página, que se consulta con `ops/compose/prod/verificar-meta-pagina.sh`. Por
 * eso `capi_ok` significa «entregado a la página del negocio».
 *
 * Campos que se mandan (los que lee la página): `phone`, `phone2`, `email`,
 * `first_name`/`last_name` o `full_name`, `city`, `country`,
 * `appointment_type` y `ctwa_clid` (`fbc` y `fbp` los lee, pero son cookies de
 * la web y el CRM no las tiene). NUNCA:
 * - `lead_id`: la página, con un `lead_id` numérico y sin teléfono ni correo,
 *   consulta ESE lead en la API de otro CRM y enviaría a Meta a otra persona;
 * - `treatment` (el servicio): dato de salud; Meta no admite datos de
 *   salud en la API de conversiones;
 * - `appointment_date`: ver {@link ENVIAR_FECHA_CITA};
 * `test_event_code`: no hay modo prueba hacia la página; el único
 *   control es el interruptor «Envío a Meta» del panel.
 *
 * La página deduplica con `event_id` `schedule_<teléfono normalizado>` y una
 * marca PERMANENTE en `api/_capi_data/`, compartida con otras herramientas: una
 * persona que ya salió por cualquiera de los tres no vuelve a salir. La página
 * no le dice al CRM que fue un duplicado (contesta antes).
 */

type Cliente = Pick<PoolClient, 'query'>;

//****  Interruptor y variables (solo en el servidor)  ****//

export const INTERRUPTOR_META_CAPI = 'CRM_META_CAPI';
/** La dirección de la página del negocio que pasa el aviso a Meta. */
export const VARIABLE_PAGINA_URL = 'CRM_META_CAPI_PAGINA_URL';
/** El secreto compartido con esa página (su `shared_secret`, modo JSON). Solo en el servidor; nunca en git ni en un registro. */
export const VARIABLE_PAGINA_SECRETO = 'CRM_META_CAPI_PAGINA_SECRETO';
/**
 * Ids de los contactos de Chatwoot del equipo, separados por comas (el retorno a Chatwoot en `prueba`).: el botón
 * «Probar» de cada línea solo envía el primero de ellos: nunca un cliente.
 */
export const VARIABLE_CONTACTOS_PRUEBA = 'CRM_META_CAPI_PRUEBA_CONTACTOS';
/** el código de prueba de Meta del servidor (si la cuenta no guardó uno en «Probar»). No es secreto. */
export const VARIABLE_CODIGO_PRUEBA = 'CRM_META_CAPI_TEST_CODE';

export const ETIQUETA_CITA_AGENDADA = 'cita-agendada';
/** El evento de Meta para «Agendó asesoría» (lo pone la página: `event_name` `Schedule`). */
export const EVENTO_CITA = 'Schedule';
/** La página siempre manda `action_source` `chat`. Se guarda en `meta_capi_envios.action_source`. */
export const ORIGEN_ACCION = 'chat';
/** `appointment_type` del aviso: el CRM solo avisa la cita de asesoría. */
export const TIPO_CITA = 'asesoria';
/** País por defecto del aviso (el mismo que pone la página). */
export const PAIS_POR_DEFECTO = 'CO';
/**
 * ¿Mandar `appointment_date`? NO: con fecha, la página usa
 * `schedule_<teléfono>_<fecha>` como `event_id` y ya no coincide con el de otras herramientas
 * y canal_externo (`schedule_<teléfono>`), así que la misma persona contaría dos
 * veces en Meta. A cambio, la página no manda otra cita de la misma persona
 * nunca (su marca es permanente). Cambiarlo a `true` manda la fecha de la cita
 * que confirmó la IA (`agenda_ia_reservas`).
 */
export const ENVIAR_FECHA_CITA = false;
/** Meta: «The event_time can be up to 7 days before you send an event». La página pone `time()`, pero una cita vieja ya no es útil. */
export const DIAS_MAX_EVENTO = 7;
/** Intentos de un envío (el mismo tope que las acciones de la 032 y la 035). */
export const MAX_INTENTOS_CAPI = 5;

export type ModoMetaCapi = 'apagado' | 'prueba' | 'encendido';
const ORDEN_MODO: Record<ModoMetaCapi, number> = { apagado: 0, prueba: 1, encendido: 2 };

/** Solo `prueba` y `encendido` hacen algo (sin importar mayúsculas ni espacios a los lados, como `interruptor()`); lo demás es `apagado`. */
export function modoMetaCapi(entorno: NodeJS.ProcessEnv = process.env): ModoMetaCapi {
  const valor = (entorno[INTERRUPTOR_META_CAPI] ?? '').trim().toLowerCase();
  if (valor === 'prueba') return 'prueba';
  if (valor === 'encendido') return 'encendido';
  return 'apagado';
}

//**** A quién se avisa (por línea) ****//
// Hasta solo salía la cita de quien llegó por un anuncio (atributo `anuncio_id` de la
// conversación) y nunca de una línea por QR.: sale todo el que el negocio
// pasa a la etapa que ella configura, o marca con `cita-agendada`; Meta lo cruza por celular y correo.
// dejaban fuera, siempre, las líneas por QR y las oficiales adicionales.
// cada línea de WhatsApp tiene su interruptor «Enviar citas a Meta»
// (`meta_capi_lineas`, 161; sin fila, activo). El envío real exige las tres
// capas: General (`CRM_META_CAPI=encendido`) Y Cuenta (`meta_capi_activo`) Y la línea de la conversación. Una persona
// sin conversación de Chatwoot no tiene línea: no sale (`MOTIVO_SIN_LINEA`). Instagram y Facebook siguen con su regla
// (solo con su IA encendida). Quedan: la deduplicación y que sin celular ni correo no sale nada.

//**** El interruptor del panel (migración 096) ****//

/**
 * ¿Está encendido el envío a Meta en el panel de esta cuenta
 * (`ajustes_cuenta.meta_capi_activo`)? Se lee en cada envío y en cada encolado,
 * sin caché: lo que se cambia en el panel vale al instante, sin reiniciar. Sin
 * fila, apagado.
 */
export async function panelMetaCapiEncendido(cliente: LectorPanel, cuentaId: string): Promise<boolean> {
  const r = await cliente.query(`SELECT meta_capi_activo FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
  return r.rows[0]?.['meta_capi_activo'] === true;
}

/**
 * ¿Tiene esta línea (bandeja de Chatwoot) «Enviar citas a Meta» activo? Sin fila, activo: toda línea envía por
 * defecto, también la que se conecte después; solo no envía la que se apagó en Conexiones (`activo = false`). Se lee
 * en cada envío, sin caché.
 */
export async function lineaMetaActiva(cliente: LectorPanel, cuentaId: string, bandejaId: number): Promise<boolean> {
  if (!Number.isSafeInteger(bandejaId) || bandejaId <= 0) return false;
  const r = await cliente.query(`SELECT activo FROM meta_capi_lineas WHERE cuenta_id = $1 AND bandeja_id = $2`, [cuentaId, bandejaId]);
  return r.rows[0] ? r.rows[0]['activo'] === true : true;
}

/** Lo que hace falta para leer el interruptor: la base o un cliente de una transacción. */
export interface LectorPanel {
  query(texto: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/**
 * El modo que vale de verdad: `CRM_META_CAPI` es el tope y el panel decide
 * debajo. Con el tope `apagado`, apagado aunque el panel diga encendido; con
 * `prueba` o `encendido`, ese modo si el panel está encendido y `apagado` si no.
 */
export function modoConPanel(tope: ModoMetaCapi, panelEncendido: boolean): ModoMetaCapi {
  return panelEncendido ? tope : 'apagado';
}

/**
 * El modo con el que se envía una fila: el MENOR entre el de cuando se encoló
 * y el de ahora. Lo encolado en `prueba` nunca sale como real aunque después
 * se encienda; lo encolado `encendido` sale como prueba (o no sale) si se baja.
 */
export function modoEfectivo(encolado: ModoMetaCapi, vigente: ModoMetaCapi): ModoMetaCapi {
  return ORDEN_MODO[encolado] <= ORDEN_MODO[vigente] ? encolado : vigente;
}

export interface ConfiguracionMetaCapi {
  /** La página del negocio ({@link VARIABLE_PAGINA_URL}). */
  url: string;
  /** El secreto compartido ({@link VARIABLE_PAGINA_SECRETO}). */
  secreto: string;
}

/**
 * Los ids de {@link VARIABLE_CONTACTOS_PRUEBA}, sin repetir y en orden. Aparte
 * de {@link configuracionMetaCapi} porque el retorno a Chatwoot los necesita
 * aunque falte la página o el secreto (para avisar del error solo al equipo).
 */
export function contactosPruebaMetaCapi(entorno: NodeJS.ProcessEnv = process.env): number[] {
  const contactos = (entorno[VARIABLE_CONTACTOS_PRUEBA] ?? '')
    .split(',')
    .map(c => c.trim())
    .filter(c => /^[0-9]{1,15}$/.test(c))
    .map(Number)
    .filter(c => Number.isSafeInteger(c) && c > 0);
  return [...new Set(contactos)].sort((a, b) => a - b);
}

/**
 * ¿Sirve esta dirección para la página? HTTPS siempre (el aviso va en claro y
 * con el secreto). HTTP solo hacia la propia máquina (`127.0.0.1`, `localhost`,
 * `[::1]`): la prueba de contrato contra el PHP levantado en local.
 */
export function urlPaginaValida(valor: string): boolean {
  let url: URL;
  try {
    url = new URL(valor);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash) return false;
  if (url.protocol === 'https:') return url.hostname.length > 0;
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

/** El marcador de la plantilla de la página: con él, la página no atiende. */
const MARCADOR_SECRETO = 'CAMBIAR_POR_SECRET';

/** ¿Sirve este secreto? Al menos 20 caracteres, sin espacios y no el marcador de la plantilla. */
export function secretoPaginaValido(valor: string): boolean {
  return valor.length >= 20 && valor.length <= 512 && !/\s/.test(valor) && valor !== MARCADOR_SECRETO;
}

/** Las variables, o qué falta. Nunca devuelve el secreto en un motivo. */
export function configuracionMetaCapi(entorno: NodeJS.ProcessEnv = process.env): { config: ConfiguracionMetaCapi | null; faltan: string[] } {
  const url = (entorno[VARIABLE_PAGINA_URL] ?? '').trim();
  const secreto = (entorno[VARIABLE_PAGINA_SECRETO] ?? '').trim();
  const faltan: string[] = [];
  if (!urlPaginaValida(url)) faltan.push(VARIABLE_PAGINA_URL);
  if (!secretoPaginaValido(secreto)) faltan.push(VARIABLE_PAGINA_SECRETO);
  if (faltan.length > 0) return { config: null, faltan };
  return { config: { url, secreto }, faltan };
}

/** Lo que queda en `ultimo_error` de las filas pendientes mientras falte la página o el secreto: siguen en la cola. */
export function motivoSinConfigurar(faltan: readonly string[]): string {
  return `${PREFIJO_SIN_CONFIGURAR}falta ${faltan.join(', ')}; el envío espera en la cola.`;
}

/**
 * ¿Se puede enviar en este modo? `null` si sí; si no, el motivo (sin valores).
 * la página no tiene modo prueba (no se le manda `test_event_code`), así
 * que con el tope en `prueba` no sale nada; el único control es el panel.
 */
export function motivoNoEnviable(modo: ModoMetaCapi): string | null {
  if (modo === 'apagado') return MOTIVO_APAGADO;
  if (modo === 'prueba') return MOTIVO_PRUEBA_SIN_PAGINA;
  return null;
}

//****  Motivos que quedan en `ultimo_error` (los lee el retorno a Chatwoot)  ****//
// Un solo sitio para el texto: el ejecutor los escribe y `reglas-retorno-chatwoot.ts`
// los clasifica. Cambiar uno aquí cambia los dos (las pruebas fijan los textos).

/** El interruptor estaba apagado: no se intentó. */
export const MOTIVO_APAGADO = `${INTERRUPTOR_META_CAPI} apagado: no se envió.`;
/**
 * La conversación no llegó por un anuncio. ya no se escribe (sale todo el que entra a la etapa
 * configurada); queda para leer las filas viejas en el retorno a Chatwoot.
 */
export const MOTIVO_SIN_ANUNCIO = 'Omitido: sin anuncio (la conversación no llegó por un anuncio); no se envió.';
/** El interruptor del panel estaba apagado: no se intentó. */
export const MOTIVO_APAGADO_PANEL = 'Apagado en el panel del CRM (Dirección › Conexiones): no se envió.';
/** falta la dirección de la página o el secreto. La fila sigue pendiente (no gasta intentos). */
export const PREFIJO_SIN_CONFIGURAR = 'Sin configurar: ';
/** Antes de: faltaba el píxel, el token o la versión (filas omitidas que aún puede leer el retorno). */
export const PREFIJO_FALTA_CONFIGURAR = 'Falta configurar ';
/** Modo prueba sin código de prueba o sin contactos del equipo. */
export const PREFIJO_PRUEBA_SIN = 'Modo prueba sin ';
/** con el tope en `prueba` no sale nada (la página no tiene modo prueba). */
export const MOTIVO_PRUEBA_SIN_PAGINA = `Modo prueba: la página del negocio no tiene modo prueba; no se envió. ${INTERRUPTOR_META_CAPI} va en «encendido» y se controla con el panel.`;
/** Modo prueba y un contacto que no es del equipo: no sale, a propósito. */
export const MOTIVO_PRUEBA_NO_EQUIPO = 'Modo prueba: el contacto no es del equipo; no se envió.';
/** La conversación ya no existe en Chatwoot. */
export const MOTIVO_CONVERSACION_BORRADA = 'La conversación ya no existe en Chatwoot.';
/** línea por QR. ya no se escribe (manda el interruptor de la línea); queda para leer filas viejas en el retorno. */
export const MOTIVO_LINEA_QR = 'Línea por QR: de estas conversaciones no se envía nada a Meta.';
/**
 * línea oficial adicional. ya no se escribe (manda el interruptor de la línea); queda
 * para leer filas viejas en el retorno.
 */
export const MOTIVO_LINEA_OFICIAL = 'Línea oficial adicional: de estas conversaciones no se envía nada a Meta.';
/**
 * la conversación es de Instagram o Facebook (una bandeja `Channel::Instagram` o
 * `Channel::FacebookPage`, o el lead nació por esas redes) y la IA de esa red está apagada: no sale nada hacia Meta
 * mientras el negocio no la encienda. Encendida = tope técnico (`CRM_REDES_DM` y la
 * bandeja en `CRM_BANDEJAS_IA`, `crm/bandejas-redes.ts`) y el asistente conectado a la bandeja en Chatwoot.
 */
export const MOTIVO_RED_SIN_IA = 'Instagram o Facebook con la IA apagada: de estas conversaciones no se envía nada a Meta.';
/** la línea de la conversación no tiene «Enviar citas a Meta» activo: no se intentó (sin etiqueta ni nota de vuelta). */
export const MOTIVO_LINEA_APAGADA = 'Línea sin «Enviar citas a Meta» (Conexiones › WhatsApp): no se envió.';
/** la persona no tiene conversación de Chatwoot, así que no tiene línea que lo autorice: no se envía. */
export const MOTIVO_SIN_LINEA = 'Sin línea de WhatsApp (la persona no tiene conversación en Chatwoot): no se envió.';
/** Sin teléfono ni correo válidos. */
export const MOTIVO_SIN_CONTACTO = 'El contacto no tiene teléfono ni correo válidos: no hay nada que enviar.';
/** Más de {@link DIAS_MAX_EVENTO} días desde la etiqueta. */
export const PREFIJO_FUERA_DE_PLAZO = 'La etiqueta se puso hace más de ';
/** El candado por contacto y día (051) lo tenía otro envío del CRM. */
export const PREFIJO_DUPLICADO = 'Duplicado: ';
/** la página rechazó la configuración (secreto, página sin `shared_secret`, dirección que redirige). */
export const PREFIJO_CONFIG_PAGINA = 'Configuración de la página: ';

//****  Normalización  ****//
// El CRM ya no hashea (lo hace la página). Se normaliza para saber si
// hay un teléfono o un correo que enviar y para mandarlos limpios. `sha256Hex`
// lo usa todavía «ya gestionado» (`ya-gestionado/reglas-ya-gestionado.ts`).

/** Correo sin espacios a los lados y en minúsculas. `null` si no parece un correo. */
export function normalizarCorreo(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const limpio = valor.trim().toLowerCase();
  if (limpio.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(limpio)) return null;
  return limpio;
}

/**
 * Teléfono solo con dígitos, con el código de país y sin ceros a la izquierda.
 * Primero la regla del CRM (`normalizarTelefono`: un celular colombiano sin
 * prefijo queda `+57…`; `00` es internacional), y luego sin el `+`.
 */
export function normalizarTelefonoMeta(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const e164 = normalizarTelefono(valor);
  if (!e164) return null;
  const digitos = e164.replace(/\D/g, '').replace(/^0+/, '');
  return /^[1-9][0-9]{7,14}$/.test(digitos) ? digitos : null;
}

/** SHA-256 en hexadecimal en minúsculas. Ya no lo usa el envío a Meta; sí «ya gestionado». */
export function sha256Hex(texto: string): string {
  return createHash('sha256').update(texto, 'utf8').digest('hex');
}

/**
 * Un nombre, apellido o ciudad que se puede mandar: texto sin marcadores. Se
 * descartan los que traen `[`, `]`, `{` o `}` (un seudónimo del agente hacia el
 * modelo, `[NOMBRE_1]`, o una variable sin resolver, `{ciudad}`, que la página
 * también descarta en `kmo_limpio`), los que tienen 7 o más dígitos (un perfil
 * de WhatsApp que es el número) y los de más de 80 caracteres.
 */
export function textoPersona(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const limpio = valor.replace(/\s+/g, ' ').trim();
  if (!limpio || limpio.length > 80 || /[[\]{}]/.test(limpio) || /\d{7,}/.test(limpio.replace(/[\s().+-]/g, ''))) return null;
  return /\p{L}/u.test(limpio) ? limpio : null;
}

/** País de 2 letras en minúsculas (`co`), como lo espera la página. `null` si no es eso. */
export function paisDosLetras(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const limpio = valor.trim().toLowerCase();
  return /^[a-z]{2}$/.test(limpio) ? limpio : null;
}

//****  El clic del anuncio  ****//

/** Forma del `ctwa_clid` (los ejemplos de Meta y de Chatwoot son base64url). Otra cosa no se envía. */
export const CLIC_VALIDO = /^[A-Za-z0-9_-]{8,512}$/;

/**
 * El `ctwa_clid` del PRIMER mensaje entrante que lo trae, de los mensajes de la
 * conversación (`GET /conversations/:id/messages?after=0`: los 100 primeros, en
 * orden). Chatwoot guarda el `referral` del anuncio de clic a WhatsApp en
 * `content_attributes.referral` del mensaje entrante y la API lo devuelve en
 * `content_attributes`. Leído en la copia local del código de Chatwoot
 *:
 * `app/services/whatsapp/incoming_message_base_service.rb:178-183`,
 * `incoming_message_service_helpers.rb:93-97`,
 * `app/views/api/v1/models/_message.json.jbuilder:9` y, para `after=0`,
 * `app/finders/message_finder.rb` (`messages_after`: id > 0, por fecha, 100).
 * Entrante: `message_type` 0 (la API) o `incoming` (los webhooks); no privado.
 * Se toma el primero que trae clic: el del anuncio que abrió la conversación.
 * El CRM no lo guarda: lo lee de Chatwoot al enviar (su fuente única).
 */
export function clicDeAnuncio(mensajes: unknown): string | null {
  for (const { referral } of referralsEntrantes(mensajes)) {
    const clic = referral['ctwa_clid'];
    if (typeof clic === 'string' && CLIC_VALIDO.test(clic.trim())) return clic.trim();
  }
  return null;
}

//**** El aviso a la página del negocio ****//

/** AAAAMMDD en la zona del negocio (sin horario de verano). */
export function diaBogota(fecha: Date): string {
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(fecha);
  return partes.replace(/-/g, '');
}

/** AAAA-MM-DD en la zona del negocio: la fecha de la cita en el aviso (`appointment_date`). */
export function fechaCitaBogota(fecha: Date): string {
  const d = diaBogota(fecha);
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
}

/**
 * La marca de la cola (columna `event_id`, UNIQUE de la 041): la cuenta de
 * Chatwoot, la conversación y el día (zona del negocio) en que se añadió la etiqueta.
 * Quitarla y volver a ponerla el mismo día no manda otra cita; una cita de
 * otro día en la misma conversación, sí. Se queda en el CRM: NO sale (la
 * página arma su propio `event_id`). La 051 añade un candado por contacto y
 * día que el ejecutor toma antes de enviar: dos conversaciones de la misma
 * persona marcadas el mismo día salen una sola vez.
 */
export function eventIdCita(cuentaChatwoot: number, conversacionId: number, fecha: Date): string {
  return `cita-agendada-cw${cuentaChatwoot}-c${conversacionId}-${diaBogota(fecha)}`;
}

/** Los datos de la persona y de la cita, ya leídos de su fuente (Chatwoot, la ficha del CRM, la agenda de la IA). */
export interface DatosAviso {
  /** Teléfono del contacto de Chatwoot (o, si no tiene, el celular de la ficha). */
  telefono: unknown;
  /** Un segundo teléfono: el celular de la ficha del CRM cuando es otro número. */
  telefono2?: unknown;
  correo: unknown;
  /** Nombres de la ficha del CRM (los que dio la persona). */
  nombres?: unknown;
  /** Primer apellido de la ficha del CRM. */
  apellido?: unknown;
  /** Nombre del contacto en Chatwoot (si la ficha no tiene nombres). */
  nombreCompleto?: unknown;
  ciudad?: unknown;
  pais?: unknown;
  /** Inicio de la cita confirmada por la IA, si la hay (solo sale con {@link ENVIAR_FECHA_CITA}). */
  inicioCita?: Date | null;
  ctwaClid?: string | null;
}

/**
 * Lo que se guarda en `campos_enviados` (051): las claves de `user_data` que la
 * página arma con lo enviado; nunca sus valores. `fbc` y `fbp` no están en la
 * base (051) porque el CRM no las tiene.
 */
export const CAMPOS_VALIDOS = ['em', 'ph', 'fn', 'ln', 'ct', 'country', 'external_id', 'ctwa_clid'] as const;
export type CampoEnviado = (typeof CAMPOS_VALIDOS)[number];

export interface AvisoPagina {
  /** El cuerpo JSON, SIN el secreto (se añade al enviar: así no llega a una traza). */
  cuerpo: Record<string, string>;
  /** Las claves de `user_data` que armará la página con lo enviado (puede descartar alguna que no valide). */
  campos: CampoEnviado[];
}

/**
 * El aviso para la página (`capi.php`, modo JSON), sin el secreto.
 * `null` si no hay teléfono ni correo válidos (la página no tendría con qué
 * identificar a la persona; ni se intenta). En claro: la página normaliza y
 * hashea.
 * - `phone` en E.164 (`+57…`); `phone2` si la ficha del CRM tiene otro
 *   celular; `email` en minúsculas.
 * - Nombre: `first_name` y `last_name` si la ficha del CRM tiene los dos; si
 *   no, `full_name` (los de la ficha juntos o, sin ellos, el nombre del
 *   contacto de Chatwoot; la página lo parte). Nunca un seudónimo
 *   (`textoPersona`).
 * - `city` si consta en el contacto de Chatwoot; `country` el de Chatwoot o `CO`.
 * - `appointment_type` siempre `asesoria`. `appointment_date` solo con
 *   `enviarFecha` (por defecto {@link ENVIAR_FECHA_CITA}, `false`).
 * - `ctwa_clid` si la conversación lo trae.
 * - NUNCA `lead_id`, `treatment` ni `test_event_code` (ver el encabezado).
 */
export function avisoPagina(datos: DatosAviso, enviarFecha: boolean = ENVIAR_FECHA_CITA): AvisoPagina | null {
  const telefono = normalizarTelefonoMeta(datos.telefono);
  const telefono2 = normalizarTelefonoMeta(datos.telefono2);
  const correo = normalizarCorreo(datos.correo);
  const primero = telefono ?? telefono2;
  if (!primero && !correo) return null;
  const cuerpo: Record<string, string> = {};
  const campos: CampoEnviado[] = [];
  if (primero) {
    cuerpo['phone'] = `+${primero}`;
    if (telefono && telefono2 && telefono2 !== telefono) cuerpo['phone2'] = `+${telefono2}`;
    campos.push('ph');
  }
  if (correo) {
    cuerpo['email'] = correo;
    campos.push('em');
  }
  const nombres = textoPersona(datos.nombres);
  const apellido = textoPersona(datos.apellido);
  const completo = nombres || apellido ? [nombres, apellido].filter(Boolean).join(' ') : textoPersona(datos.nombreCompleto);
  if (nombres && apellido) {
    // La página usa first_name y last_name solo si llegan los dos.
    cuerpo['first_name'] = nombres;
    cuerpo['last_name'] = apellido;
    campos.push('fn', 'ln');
  } else if (completo) {
    cuerpo['full_name'] = completo;
    campos.push('fn');
    if (completo.split(' ').length > 1) campos.push('ln');
  }
  const ciudad = textoPersona(datos.ciudad);
  if (ciudad) {
    cuerpo['city'] = ciudad;
    campos.push('ct');
  }
  cuerpo['country'] = paisDosLetras(datos.pais)?.toUpperCase() ?? PAIS_POR_DEFECTO;
  // La página siempre arma el external_id (con el teléfono o el correo).
  campos.push('country', 'external_id');
  // Sin fecha por defecto: ver ENVIAR_FECHA_CITA (la deduplicación con otras herramientas).
  if (enviarFecha && datos.inicioCita && Number.isFinite(datos.inicioCita.getTime())) cuerpo['appointment_date'] = fechaCitaBogota(datos.inicioCita);
  cuerpo['appointment_type'] = TIPO_CITA;
  if (typeof datos.ctwaClid === 'string' && CLIC_VALIDO.test(datos.ctwaClid)) {
    cuerpo['ctwa_clid'] = datos.ctwaClid;
    campos.push('ctwa_clid');
  }
  // NUNCA `lead_id`: con un lead_id numérico y sin teléfono ni correo, la página lee ESE lead de la API de otro CRM y
  // enviaría a Meta a otra persona. NUNCA `treatment`: el servicio es un dato de salud y Meta prohíbe datos de
  // salud en la API de conversiones. NUNCA `test_event_code`: no hay modo prueba hacia la página.
  return { cuerpo, campos };
}

/**
 * Quita de un texto que va a un registro o a la base el secreto, los correos y
 * las series de 7 o más dígitos (teléfonos), por si un error los trae.
 */
export function sinDatos(texto: string, secretos: readonly string[] = []): string {
  let limpio = texto;
  for (const s of secretos) if (s) limpio = limpio.split(s).join('[oculto]');
  return limpio
    .replace(/access_token=[^&\s]*/gi, 'access_token=[oculto]')
    .replace(/"secret"\s*:\s*"[^"]*"/gi, '"secret":"[oculto]"')
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '[correo]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, m => (m.replace(/\D/g, '').length >= 7 ? '[número]' : m))
    .replace(/\b[0-9a-f]{64}\b/gi, '[hash]');
}

//****  Encolar, dentro de la transacción del evento de Chatwoot (035)  ****//

/**
 * Si entre las etiquetas añadidas está {@link ETIQUETA_CITA_AGENDADA}, encola
 * UN envío con su `event_id` estable. Quien llama decide el modo (nunca
 * `apagado`); con el interruptor del panel apagado no encola nada.
 * Devuelve cuántas filas nuevas encoló (0 o 1).
 */
export async function encolarCitaAgendada(
  cliente: Cliente,
  datos: { cuentaId: string; eventoId: string; cuentaChatwoot: number; conversacionId: number; anadidas: readonly string[]; ahora: Date; modo: ModoMetaCapi },
): Promise<number> {
  if (datos.modo === 'apagado') return 0;
  if (!datos.anadidas.includes(ETIQUETA_CITA_AGENDADA)) return 0;
  // apagado en el panel, no se encola (al encenderlo no sale lo de antes).
  if (!(await panelMetaCapiEncendido(cliente, datos.cuentaId))) return 0;
  const r = await cliente.query(
    `INSERT INTO meta_capi_envios (id, cuenta_id, evento_etiqueta_id, chatwoot_conversacion_id, etiqueta, event_name, event_id, event_time, modo, max_intentos,
       proximo_intento_en, creado_en, actualizado_en)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $8, $8, $8)
     ON CONFLICT (cuenta_id, event_name, event_id) DO NOTHING`,
    [
      randomUUID(),
      datos.cuentaId,
      datos.eventoId,
      datos.conversacionId,
      ETIQUETA_CITA_AGENDADA,
      EVENTO_CITA,
      eventIdCita(datos.cuentaChatwoot, datos.conversacionId, datos.ahora),
      datos.ahora.toISOString(),
      datos.modo,
      MAX_INTENTOS_CAPI,
    ],
  );
  return r.rowCount ?? 0;
}


//**** Encolar desde una etapa del pipeline o desde el lote (migración 100) ****//

export type OrigenEnvioMeta = 'etiqueta' | 'etapa' | 'lote';

/**
 * La marca de la cola cuando la persona no tiene conversación de Chatwoot: su ficha del CRM y el día (zona del negocio).
 * `cita-agendada-l<lead>-<AAAAMMDD>` o `cita-agendada-p<cliente>-<AAAAMMDD>`. Con conversación se usa
 * {@link eventIdCita}, la misma de la etiqueta: si la etiqueta y la etapa coinciden el mismo día, sale una vez.
 */
export function eventIdCitaPersona(persona: { tipo: 'lead' | 'cliente'; id: string }, fecha: Date): string {
  return `cita-agendada-${persona.tipo === 'lead' ? 'l' : 'p'}${persona.id.toLowerCase()}-${diaBogota(fecha)}`;
}

export interface DatosCitaPipeline {
  cuentaId: string;
  /** `CHATWOOT_CUENTA_ID`: con conversación, la marca es la de la etiqueta (`cita-agendada-cw<cuenta>-c<conversación>-<día>`). */
  cuentaChatwoot: number | null;
  /** La conversación más reciente de la persona, si tiene. */
  conversacionId: number | null;
  persona: { tipo: 'lead' | 'cliente'; id: string };
  ahora: Date;
  /** Quien llama ya leyó el tope (`modoConPanel` no hace falta: aquí se lee el panel). Nunca `apagado`. */
  modo: ModoMetaCapi;
  origen: Exclude<OrigenEnvioMeta, 'etiqueta'>;
}

/** La marca de la cola para una persona del pipeline: la de la etiqueta si hay conversación y cuenta de Chatwoot; si no, la de su ficha. */
export function eventIdCitaPipeline(datos: Pick<DatosCitaPipeline, 'cuentaChatwoot' | 'conversacionId' | 'persona' | 'ahora'>): string {
  const conConversacion =
    datos.conversacionId !== null && Number.isSafeInteger(datos.conversacionId) && datos.conversacionId > 0 && datos.cuentaChatwoot !== null && Number.isSafeInteger(datos.cuentaChatwoot) && datos.cuentaChatwoot > 0;
  return conConversacion ? eventIdCita(datos.cuentaChatwoot!, datos.conversacionId!, datos.ahora) : eventIdCitaPersona(datos.persona, datos.ahora);
}

/**
 * Encola UN «Agendó asesoría» para una persona del pipeline (acción `meta_pagina` de una etapa, o el lote a mano):
 * la misma cola (`meta_capi_envios`) y la misma marca que la etiqueta, así que si coinciden el mismo día sale una sola
 * vez. Si esa marca ya existe pero quedó «omitido» o «fallido» (p. ej. omitida hoy por el filtro de anuncio que
 * quita), se vuelve a poner pendiente; si está pendiente o enviada, no se toca. Con el tope o el panel apagados no
 * encola nada. Devuelve 0 o 1.
 */
export async function encolarCitaPipeline(cliente: ClienteCola, datos: DatosCitaPipeline): Promise<number> {
  if (datos.modo === 'apagado') return 0;
  if (!(await panelMetaCapiEncendido(cliente, datos.cuentaId))) return 0;
  const conversacion = datos.conversacionId !== null && Number.isSafeInteger(datos.conversacionId) && datos.conversacionId > 0 ? datos.conversacionId : null;
  const r = await cliente.query(
    `INSERT INTO meta_capi_envios (id, cuenta_id, chatwoot_conversacion_id, lead_id, cliente_id, origen, etiqueta, event_name, event_id, event_time, modo,
       max_intentos, proximo_intento_en, creado_en, actualizado_en)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $10, $10, $10)
     ON CONFLICT (cuenta_id, event_name, event_id) DO UPDATE
       SET estado = 'pendiente', intentos = 0, proximo_intento_en = EXCLUDED.proximo_intento_en, terminado_en = NULL, ultimo_error = NULL,
           codigo_http = NULL, con_codigo_prueba = NULL, campos_enviados = '{}', chatwoot_contacto_id = NULL, dia_bogota = NULL,
           modo = EXCLUDED.modo, event_time = EXCLUDED.event_time, origen = EXCLUDED.origen,
           lead_id = coalesce(meta_capi_envios.lead_id, EXCLUDED.lead_id), cliente_id = coalesce(meta_capi_envios.cliente_id, EXCLUDED.cliente_id),
           actualizado_en = EXCLUDED.actualizado_en
       WHERE meta_capi_envios.estado IN ('omitido', 'fallido')`,
    [
      randomUUID(),
      datos.cuentaId,
      conversacion,
      datos.persona.tipo === 'lead' ? datos.persona.id : null,
      datos.persona.tipo === 'cliente' ? datos.persona.id : null,
      datos.origen,
      ETIQUETA_CITA_AGENDADA,
      EVENTO_CITA,
      eventIdCitaPipeline({ ...datos, conversacionId: conversacion }),
      datos.ahora.toISOString(),
      datos.modo,
      MAX_INTENTOS_CAPI,
    ],
  );
  return r.rowCount ?? 0;
}

/** La base o un cliente de una transacción: lo que hace falta para encolar desde el pipeline o el lote. */
export interface ClienteCola {
  query(texto: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
}
