import { desfaseZona, desfaseZonaMs } from '../../nucleo/zona';
import { createHash } from 'crypto';
import type { EstadoConector, EventoGoogleAds } from '../../comun/contratos';
import { EVENTOS_GOOGLE_ADS } from '../../comun/contratos';
import { objetoJson, esEntrantePublico, referralDe } from '../../integraciones/referral-chatwoot';
import type { FilaConector } from '../conectores-servicios/almacen-conectores';
import { normalizarTelefono } from '../crm/telefono-normalizado';

/**
 * Las reglas puras de las conversiones en Google Ads: qué se configura, cómo se normaliza y se hashea, de dónde sale el
 * identificador del clic, cómo se arma el aviso y qué hacer con la respuesta de Google. Sin red ni base.
 *
 * Fuentes (consultadas):
 *  - API: https://developers.google.com/data-manager/api/reference/rest/v1/events/ingest
 *    («POST https://datamanager.googleapis.com/v1/events:ingest»; alcance https://www.googleapis.com/auth/datamanager).
 *  - Campos del evento: https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events
 *    (`operatingAccount` GOOGLE_ADS con el id de 10 dígitos; `productDestinationId` = id de la acción de conversión;
 *    `adIdentifiers` gclid/gbraid/wbraid; `userData.userIdentifiers` emailAddress/phoneNumber con SHA-256;
 *    `transactionId` para no duplicar: «Google Ads uses the first event received and treats subsequent events as
 *    conversion adjustments»; `eventTimestamp` ISO 8601 con desfase; `validateOnly`; respuesta `requestId`; un evento
 *    inválido hace fallar toda la solicitud).
 *  - Normalización: https://developers.google.com/data-manager/api/devguides/concepts/formatting (correo en minúsculas,
 *    sin espacios; en gmail.com y googlemail.com sin puntos y sin lo que va después de «+»; teléfono en E.164 con «+»).
 */

export const URL_INGESTA = 'https://datamanager.googleapis.com/v1/events:ingest';
export const ALCANCE_DATA_MANAGER = 'https://www.googleapis.com/auth/datamanager';
export const MONEDA = 'COP';
/** Intentos de un envío (el mismo tope que el envío a Meta). */
export const MAX_INTENTOS = 5;
/** Lo que pasó hace más de esto ya no se busca al encender (y nunca antes de encender). */
export const DIAS_VENTANA = 7;

//****  La configuración guardada  ****//

export interface ConfiguracionGoogleAds {
  idCliente: string;
  acciones: Partial<Record<EventoGoogleAds, string>>;
  cuenta: { client_email: string; private_key: string };
}

/** Lo guardado en `datos.acciones`, solo con ids válidos. */
export function accionesGuardadas(fila: FilaConector | null): Partial<Record<EventoGoogleAds, string>> {
  const crudas = fila?.datos['acciones'];
  const salida: Partial<Record<EventoGoogleAds, string>> = {};
  if (!crudas || typeof crudas !== 'object' || Array.isArray(crudas)) return salida;
  for (const evento of EVENTOS_GOOGLE_ADS) {
    const valor = (crudas as Record<string, unknown>)[evento];
    if (typeof valor === 'string' && /^\d{1,20}$/u.test(valor)) salida[evento] = valor;
  }
  return salida;
}

export function idClienteGuardado(fila: FilaConector | null): string | null {
  const valor = fila?.datos['idCliente'];
  return typeof valor === 'string' && /^\d{10}$/u.test(valor) ? valor : null;
}

/** Lo que falta para enviar, en palabras del negocio. */
export function faltantes(fila: FilaConector | null): string[] {
  const faltan: string[] = [];
  if (!idClienteGuardado(fila)) faltan.push('El ID de cliente de Google Ads');
  if (!fila?.secretoCifrado) faltan.push('El archivo de la cuenta de servicio');
  if (Object.keys(accionesGuardadas(fila)).length === 0) faltan.push('Al menos una acción de conversión');
  return faltan;
}

/**
 * El estado de la fila. Lo usan la vista y el ejecutor (que solo envía si es `conectado`).
 * - `pendiente` («Sin conectar»): nada guardado y apagada.
 * - `apagado`: con algo guardado, pero apagada.
 * - `falta`: encendida, pero falta un dato o probar.
 * - `falla`: encendida y completa, pero la última prueba salió mal.
 * - `conectado`: encendida, completa y con la última prueba bien.
 */
export function estadoGoogleAds(fila: FilaConector | null): { estado: EstadoConector; faltan: string[] } {
  const faltan = faltantes(fila);
  if (!fila?.encendido) return { estado: faltan.length === 3 ? 'pendiente' : 'apagado', faltan };
  if (faltan.length === 0 && fila.pruebaOk === false) return { estado: 'falla', faltan: ['Que la prueba de conexión salga bien'] };
  if (faltan.length === 0 && fila.pruebaOk !== true) faltan.push('Probar la conexión');
  return { estado: faltan.length ? 'falta' : 'conectado', faltan };
}

/** Cuándo se encendió (lo de antes no se envía). null si no consta. */
export function desdeGuardado(fila: FilaConector | null): Date | null {
  const valor = fila?.datos['desde'];
  if (typeof valor !== 'string') return null;
  const fecha = new Date(valor);
  return Number.isFinite(fecha.getTime()) ? fecha : null;
}

//****  Normalización y hash  ****//

/**
 * El correo como lo pide Google antes del hash: sin espacios (ni en medio), en minúsculas y, en gmail.com y
 * googlemail.com, sin puntos ni lo que va después de «+» en la parte de antes de la @. null si no parece un correo.
 */
export function correoParaGoogle(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const limpio = valor.replace(/\s+/gu, '').toLowerCase();
  if (limpio.length > 254 || !/^[^@]+@[^@]+\.[^@]+$/u.test(limpio)) return null;
  const [local, dominio] = limpio.split('@') as [string, string];
  if (dominio === 'gmail.com' || dominio === 'googlemail.com') {
    const sinMas = local.split('+')[0]!.replace(/\./gu, '');
    return sinMas ? `${sinMas}@${dominio}` : null;
  }
  return limpio;
}

/** El teléfono en E.164 con «+» (un celular colombiano sin prefijo queda +57…). null si no se reconoce. */
export function telefonoParaGoogle(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const e164 = normalizarTelefono(valor);
  if (!e164) return null;
  const digitos = e164.replace(/\D/gu, '').replace(/^0+/u, '');
  return /^[1-9][0-9]{7,14}$/u.test(digitos) ? `+${digitos}` : null;
}

export function sha256Hex(texto: string): string {
  return createHash('sha256').update(texto, 'utf8').digest('hex');
}

//****  El identificador del clic  ****//

export type TipoClic = 'gclid' | 'gbraid' | 'wbraid';
export interface ClicGoogle {
  tipo: TipoClic;
  valor: string;
}

/** La forma de un identificador de clic de Google (base64url). Otra cosa no se envía. */
export const CLIC_GOOGLE_VALIDO = /^[A-Za-z0-9_-]{10,255}$/u;
const PRIORIDAD: readonly TipoClic[] = ['gclid', 'gbraid', 'wbraid'];
const EN_TEXTO = /\b(gclid|gbraid|wbraid)\s*[=:]\s*([A-Za-z0-9_-]{10,255})/giu;

function clicesDeTexto(texto: string): ClicGoogle[] {
  const salida: ClicGoogle[] = [];
  for (const m of texto.matchAll(EN_TEXTO)) salida.push({ tipo: m[1]!.toLowerCase() as TipoClic, valor: m[2]! });
  return salida;
}

function clicesDeAtributos(atributos: unknown): ClicGoogle[] {
  const o = objetoJson(atributos);
  if (!o) return [];
  const salida: ClicGoogle[] = [];
  for (const tipo of PRIORIDAD) {
    const valor = o[tipo];
    if (typeof valor === 'string' && CLIC_GOOGLE_VALIDO.test(valor.trim())) salida.push({ tipo, valor: valor.trim() });
  }
  return salida;
}

/**
 * El identificador del clic de Google de una persona, donde llegue:
 *  - en los atributos de la conversación o del contacto de Chatwoot (`gclid`, `gbraid` o `wbraid`), si la web o el
 *    widget los guardan ahí;
 *  - en los primeros mensajes entrantes: el botón de WhatsApp de la web puede escribirlo en el mensaje inicial
 *    («… gclid=XXXX») o venir dentro de la dirección del anuncio (`referral.source_url`).
 * Gana gclid sobre gbraid y gbraid sobre wbraid; entre iguales, el primero que aparezca. null si no hay ninguno.
 */
export function clicDeGoogle(datos: { atributos?: readonly unknown[]; mensajes?: unknown }): ClicGoogle | null {
  const encontrados: ClicGoogle[] = [];
  for (const a of datos.atributos ?? []) encontrados.push(...clicesDeAtributos(a));
  for (const crudo of Array.isArray(datos.mensajes) ? datos.mensajes : []) {
    const m = objetoJson(crudo);
    if (!m || !esEntrantePublico(m)) continue;
    if (typeof m['content'] === 'string') encontrados.push(...clicesDeTexto(m['content']));
    const referral = referralDe(m);
    if (referral && typeof referral['source_url'] === 'string') encontrados.push(...clicesDeTexto(referral['source_url'].replace(/[?&]/gu, ' ')));
  }
  for (const tipo of PRIORIDAD) {
    const primero = encontrados.find(c => c.tipo === tipo && CLIC_GOOGLE_VALIDO.test(c.valor));
    if (primero) return primero;
  }
  return null;
}

//****  El aviso a Google  ****//

/** ISO 8601 con el desfase de la zona del negocio. */
export function marcaBogota(fecha: Date): string {
  const local = new Date(fecha.getTime() + desfaseZonaMs(fecha));
  return `${local.toISOString().slice(0, 19)}${desfaseZona(fecha)}`;
}

/** De dónde salió la conversión, en la lista de Google (`EventSource`): el chat o el negocio. */
export function origenEvento(evento: EventoGoogleAds): 'MESSAGE' | 'IN_STORE' {
  return evento === 'lead_calificado' || evento === 'asesoria_agendada' ? 'MESSAGE' : 'IN_STORE';
}

export interface DatosEvento {
  evento: EventoGoogleAds;
  /** La marca estable del evento: va como `transactionId`. */
  referencia: string;
  ocurridoEn: Date;
  valorCop: number | null;
  clic: ClicGoogle | null;
  correo?: unknown;
  telefonos?: readonly unknown[];
}

export interface EventoArmado {
  evento: Record<string, unknown>;
  identificador: TipoClic | 'datos';
}

/**
 * El evento para Google. Con identificador de clic, SOLO ese identificador (sin datos de la persona). Sin él, el correo
 * y los celulares normalizados y con hash SHA-256 en hexadecimal (conversiones avanzadas). null si no hay con qué
 * identificar a la persona. El consentimiento va concedido para datos de anuncios (solo se envía de quien autorizó) y
 * negado para personalización.
 */
export function armarEvento(datos: DatosEvento): EventoArmado | null {
  const base: Record<string, unknown> = {
    transactionId: datos.referencia,
    eventTimestamp: marcaBogota(datos.ocurridoEn),
    eventSource: origenEvento(datos.evento),
    consent: { adUserData: 'CONSENT_GRANTED', adPersonalization: 'CONSENT_DENIED' },
  };
  if (datos.valorCop !== null && Number.isFinite(datos.valorCop) && datos.valorCop > 0) {
    base['conversionValue'] = datos.valorCop;
    base['currency'] = MONEDA;
  }
  if (datos.clic && CLIC_GOOGLE_VALIDO.test(datos.clic.valor)) {
    return { evento: { ...base, adIdentifiers: { [datos.clic.tipo]: datos.clic.valor } }, identificador: datos.clic.tipo };
  }
  const identificadores: Record<string, string>[] = [];
  const correo = correoParaGoogle(datos.correo);
  if (correo) identificadores.push({ emailAddress: sha256Hex(correo) });
  const vistos = new Set<string>();
  for (const t of datos.telefonos ?? []) {
    const tel = telefonoParaGoogle(t);
    if (tel && !vistos.has(tel)) {
      vistos.add(tel);
      identificadores.push({ phoneNumber: sha256Hex(tel) });
    }
  }
  if (identificadores.length === 0) return null;
  return { evento: { ...base, userData: { userIdentifiers: identificadores.slice(0, 5) } }, identificador: 'datos' };
}

/** El cuerpo de `events:ingest` para una acción de conversión. */
export function cuerpoIngesta(datos: { idCliente: string; idAccion: string; eventos: Record<string, unknown>[]; validateOnly: boolean }): Record<string, unknown> {
  return {
    destinations: [{ operatingAccount: { accountType: 'GOOGLE_ADS', accountId: datos.idCliente }, productDestinationId: datos.idAccion }],
    encoding: 'HEX',
    events: datos.eventos,
    validateOnly: datos.validateOnly,
  };
}

/**
 * El evento sintético de «Probar»: un correo inventado con hash, sin ninguna persona. Con `validateOnly`, Google lo
 * revisa entero (cuenta, acción, permisos y formato) sin registrarlo.
 */
export function eventoDePrueba(ahora: Date): Record<string, unknown> {
  return armarEvento({ evento: 'asesoria_agendada', referencia: `prueba-${ahora.getTime()}`, ocurridoEn: ahora, valorCop: null, clic: null, correo: 'prueba-conexion@example.com' })!.evento;
}

//****  La respuesta de Google  ****//

export type ResultadoIngesta =
  | { tipo: 'ok'; solicitud: string | null; aviso: string | null }
  | { tipo: 'duplicado'; mensaje: string }
  | { tipo: 'credenciales'; mensaje: string }
  | { tipo: 'error'; definitivo: boolean; mensaje: string };

const texto = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : null);

/** Las violaciones de campo de un error de Google (`error.details[].fieldViolations`), en una línea corta. */
function violaciones(cuerpo: unknown): string[] {
  const error = objetoJson(objetoJson(cuerpo)?.['error']);
  const detalles = Array.isArray(error?.['details']) ? (error!['details'] as unknown[]) : [];
  const salida: string[] = [];
  for (const d of detalles) {
    const lista = objetoJson(d)?.['fieldViolations'];
    if (!Array.isArray(lista)) continue;
    for (const v of lista) {
      const o = objetoJson(v);
      const campo = texto(o?.['field']);
      const desc = texto(o?.['description']);
      if (campo || desc) salida.push([campo, desc].filter(Boolean).join(': '));
    }
  }
  return salida;
}

/**
 * Qué hacer con la respuesta de `events:ingest`. Pura:
 * - 200 con `requestId` → enviado; si trae `fieldWarnings` (un campo opcional no se aceptó), enviado con aviso.
 * - 409 o un error que dice que el evento ya existe → duplicado (Google ya lo tenía: no se reintenta).
 * - 401 y 403 → credenciales: la cuenta de servicio no tiene acceso. No se reintenta.
 * - 400 y 404 → definitivo: la cuenta, la acción o el evento no sirven; se dice qué campo.
 * - 429 y 5xx → se reintenta.
 * El cuerpo de Google no se copia entero: se nombra el caso y, como mucho, los campos.
 */
export function resultadoIngesta(estado: number, cuerpo: unknown): ResultadoIngesta {
  const o = objetoJson(cuerpo);
  if (estado >= 200 && estado < 300) {
    const avisos = Array.isArray(o?.['fieldWarnings']) ? (o!['fieldWarnings'] as unknown[]).map(w => texto(objetoJson(w)?.['field'])).filter(Boolean) : [];
    return {
      tipo: 'ok',
      solicitud: texto(o?.['requestId'])?.slice(0, 120) ?? null,
      aviso: avisos.length ? `Google aceptó el envío, pero no tomó: ${avisos.join(', ')}.` : null,
    };
  }
  const error = objetoJson(o?.['error']);
  const estadoGoogle = texto(error?.['status']) ?? '';
  const mensajeGoogle = texto(error?.['message']) ?? '';
  const campos = violaciones(cuerpo);
  if (estado === 409 || estadoGoogle === 'ALREADY_EXISTS' || /duplicat|already exists/iu.test(`${mensajeGoogle} ${campos.join(' ')}`)) {
    return { tipo: 'duplicado', mensaje: 'Google ya tenía esta conversión: no se cuenta dos veces.' };
  }
  if (estado === 401 || estado === 403) {
    return {
      tipo: 'credenciales',
      mensaje: 'Google no dejó usar la cuenta de servicio. Revisa que su correo esté agregado en Google Ads y que la API de Data Manager esté habilitada.',
    };
  }
  if (estado === 404) return { tipo: 'error', definitivo: true, mensaje: 'Google no encontró la cuenta o la acción de conversión. Revisa el ID de cliente y el de la acción.' };
  if (estado === 400) {
    const detalle = campos.length ? ` Campos: ${campos.slice(0, 3).join('; ')}.` : '';
    return { tipo: 'error', definitivo: true, mensaje: `Google rechazó el envío (HTTP 400).${detalle}` };
  }
  if (estado === 429 || estado >= 500) return { tipo: 'error', definitivo: false, mensaje: `Google respondió ${estado}: se reintenta.` };
  return { tipo: 'error', definitivo: true, mensaje: `Google respondió ${estado}: no se reintenta.` };
}

/** Quita correos, series de dígitos largas, hashes y tokens de un texto que va a la base o al registro. */
export function sinDatos(textoCrudo: string): string {
  return textoCrudo
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gu, 'Bearer [oculto]')
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+/gu, '[correo]')
    .replace(/\b[0-9a-f]{64}\b/giu, '[hash]')
    .replace(/\+?\d[\d\s().-]{5,}\d/gu, m => (m.replace(/\D/gu, '').length >= 7 ? '[número]' : m))
    .slice(0, 300);
}

//****  Motivos (quedan en `ultimo_error`)  ****//

export const MOTIVO_APAGADO = 'Google Ads apagado en «Conexiones»: no se envió.';
export const MOTIVO_SIN_ACCION = 'Ese evento no tiene acción de conversión en «Conexiones»: no se envió.';
export const MOTIVO_SIN_LINEA = 'La persona no tiene conversación de WhatsApp en Chatwoot: no se envió.';
export const MOTIVO_LINEA_APAGADA = 'La línea de WhatsApp tiene apagado «Enviar a Google Ads»: no se envió.';
export const MOTIVO_SIN_FICHA = 'La conversación no tiene ficha en el CRM: no sabemos si autorizó el uso de sus datos. No se envió.';
export const MOTIVO_SIN_AUTORIZACION = 'No autorizó el tratamiento de sus datos: no se envió.';
export const MOTIVO_NO_CONTACTAR = 'Pidió no recibir mensajes o no aceptó la autorización comercial: no se envió.';
export const MOTIVO_SIN_IDENTIFICADOR = 'Sin clic de un anuncio de Google y sin correo ni celular válidos: no hay con qué identificarla.';
