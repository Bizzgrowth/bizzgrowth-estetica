import { desfaseZona, desfaseZonaMs } from '../../nucleo/zona';
import { createHmac, timingSafeEqual } from 'crypto';
import type { EstadoPagoExterno } from '../puertos';

/**
 * Cliente HTTP de Mercado Pago (Checkout Pro con preferencias). Solo lo que usa el CRM: crear el enlace de pago,
 * leer un pago, buscar los pagos de una referencia y verificar la firma de un aviso (webhook). Las fuentes, con su
 * fecha de consulta, están en  de esta carpeta.
 *
 * No guarda nada ni sabe de la base: recibe el Access Token en cada llamada. Nunca devuelve el cuerpo crudo de una
 * respuesta ni el token en un mensaje de error.
 */

export const URL_API_MERCADO_PAGO = 'https://api.mercadopago.com';

/** Tiempo máximo de cada llamada. Un aviso de Mercado Pago espera la respuesta 22 s (ver LEEME). */
export const TIEMPO_MERCADO_PAGO_MS = 10_000;

/** Ventana de la marca de tiempo de un aviso firmado: ±5 minutos, la misma de `firma-webhook.ts`. */
export const TOLERANCIA_FIRMA_SEGUNDOS = 300;

/** Lo que se lee como mucho de una respuesta. */
const BYTES_MAXIMOS = 512 * 1024;

export type FetchMercadoPago = (url: string, init: RequestInit) => Promise<Response>;

export interface OpcionesMercadoPago {
  fetch?: FetchMercadoPago;
  /** Solo las pruebas la cambian (un servidor falso en 127.0.0.1). */
  base?: string;
  tiempoMs?: number;
}

export type TipoErrorMercadoPago = 'credenciales' | 'no_encontrado' | 'rechazado' | 'red' | 'respuesta';

export class ErrorMercadoPago extends Error {
  constructor(
    readonly tipo: TipoErrorMercadoPago,
    readonly status: number | null,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

/** Un pago leído de Mercado Pago, solo con lo que usa el CRM (sin datos del pagador). */
export interface PagoMercadoPago {
  id: string;
  estado: EstadoPagoExterno;
  /** El `status` tal como lo dio Mercado Pago (para la auditoría). */
  estadoOriginal: string;
  /** `external_reference`: el id del pago en el CRM. */
  referencia: string | null;
  monto: number | null;
  moneda: string | null;
  aprobadoEn: string | null;
}

export interface PreferenciaCreada {
  id: string;
  url: string;
}

/**
 * El `status` de un pago en las palabras del puerto. `approved`, `authorized`, `in_process`, `pending` y `rejected` son
 * los de la página de resultados de cobro (ver LEEME). `cancelled`, `refunded`, `charged_back` e `in_mediation` aparecen
 * en otras páginas de Mercado Pago y no en esa `[VERIFICAR]`: un valor desconocido queda `pendiente`, que no mueve nada.
 */
export function estadoDesdeMercadoPago(status: unknown): EstadoPagoExterno {
  switch (status) {
    case 'approved':
      return 'aprobado';
    case 'rejected':
    case 'cancelled':
      return 'rechazado';
    case 'refunded':
    case 'charged_back':
      return 'reintegrado';
    default:
      return 'pendiente';
  }
}

/** Fecha y hora con el desfase de la zona del negocio, como pide `expiration_date_to`. */
export function isoBogota(fecha: Date): string {
  const local = new Date(fecha.getTime() + desfaseZonaMs(fecha));
  return `${local.toISOString().slice(0, 23)}${desfaseZona(fecha)}`;
}

async function pedir(
  token: string,
  metodo: 'GET' | 'POST',
  ruta: string,
  cuerpo: unknown,
  opciones: OpcionesMercadoPago,
): Promise<{ status: number; datos: unknown }> {
  const hacer = opciones.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  let respuesta: Response;
  try {
    respuesta = await hacer(`${opciones.base ?? URL_API_MERCADO_PAGO}${ruta}`, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(cuerpo === undefined ? {} : { body: JSON.stringify(cuerpo) }),
      // El token no viaja a otro sitio por una redirección.
      redirect: 'error',
      signal: AbortSignal.timeout(opciones.tiempoMs ?? TIEMPO_MERCADO_PAGO_MS),
    });
  } catch (error) {
    const nombre = (error as { name?: string } | null)?.name;
    const vencido = nombre === 'TimeoutError' || nombre === 'AbortError';
    throw new ErrorMercadoPago('red', null, vencido ? 'Mercado Pago no respondió a tiempo.' : 'No se pudo conectar con Mercado Pago.');
  }
  let datos: unknown = null;
  try {
    const texto = await respuesta.text();
    if (texto.length <= BYTES_MAXIMOS) datos = JSON.parse(texto);
  } catch {
    datos = null;
  }
  if (respuesta.status === 401 || respuesta.status === 403) {
    throw new ErrorMercadoPago('credenciales', respuesta.status, 'Mercado Pago no aceptó el Access Token.');
  }
  if (respuesta.status === 404) throw new ErrorMercadoPago('no_encontrado', 404, 'Mercado Pago no encontró ese registro.');
  if (respuesta.status === 400) {
    // Mercado Pago responde 400 también para un token inválido (`invalid_access_token`, ver LEEME).
    const d = (datos ?? {}) as { error?: unknown; message?: unknown; cause?: unknown };
    const codigos = [d.error, d.message, ...(Array.isArray(d.cause) ? d.cause.map(c => (c as { code?: unknown } | null)?.code) : [])];
    if (codigos.includes('invalid_access_token')) {
      throw new ErrorMercadoPago('credenciales', 400, 'Mercado Pago no aceptó el Access Token.');
    }
    throw new ErrorMercadoPago('rechazado', 400, 'Mercado Pago rechazó la solicitud.');
  }
  if (respuesta.status < 200 || respuesta.status >= 300) {
    throw new ErrorMercadoPago('respuesta', respuesta.status, `Mercado Pago respondió ${respuesta.status}.`);
  }
  return { status: respuesta.status, datos };
}

/**
 * Crea la preferencia de pago (`POST /checkout/preferences`) y devuelve su id y el enlace (`init_point`). Un ítem, en
 * pesos colombianos, con la referencia del CRM en `external_reference` y fecha de vencimiento. No se manda
 * `notification_url`: los avisos se configuran en la aplicación de Mercado Pago, que es donde se firman (ver LEEME).
 */
export async function crearPreferencia(
  token: string,
  datos: { referencia: string; titulo: string; montoCop: number; expiraEn: Date },
  opciones: OpcionesMercadoPago = {},
): Promise<PreferenciaCreada> {
  const { datos: r } = await pedir(
    token,
    'POST',
    '/checkout/preferences',
    {
      items: [{ id: datos.referencia, title: datos.titulo.slice(0, 200), quantity: 1, unit_price: datos.montoCop, currency_id: 'COP' }],
      external_reference: datos.referencia,
      expires: true,
      expiration_date_to: isoBogota(datos.expiraEn),
    },
    opciones,
  );
  const cuerpo = (r ?? {}) as { id?: unknown; init_point?: unknown; sandbox_init_point?: unknown };
  const url = typeof cuerpo.init_point === 'string' ? cuerpo.init_point : typeof cuerpo.sandbox_init_point === 'string' ? cuerpo.sandbox_init_point : null;
  if (typeof cuerpo.id !== 'string' || !cuerpo.id || !url || !url.startsWith('https://')) {
    throw new ErrorMercadoPago('respuesta', null, 'Mercado Pago respondió sin el enlace de pago.');
  }
  return { id: cuerpo.id, url };
}

function pagoDesde(crudo: unknown): PagoMercadoPago | null {
  const p = (crudo ?? {}) as Record<string, unknown>;
  const id = typeof p['id'] === 'number' || typeof p['id'] === 'string' ? String(p['id']) : '';
  if (!id) return null;
  const monto = typeof p['transaction_amount'] === 'number' ? p['transaction_amount'] : typeof p['transaction_amount'] === 'string' ? Number(p['transaction_amount']) : null;
  return {
    id,
    estado: estadoDesdeMercadoPago(p['status']),
    estadoOriginal: typeof p['status'] === 'string' ? p['status'] : '',
    referencia: typeof p['external_reference'] === 'string' && p['external_reference'] ? p['external_reference'] : null,
    monto: monto !== null && Number.isFinite(monto) ? monto : null,
    moneda: typeof p['currency_id'] === 'string' ? p['currency_id'] : null,
    aprobadoEn: typeof p['date_approved'] === 'string' ? p['date_approved'] : null,
  };
}

/** Lee un pago (`GET /v1/payments/{id}`). Es lo que manda: el cuerpo del aviso no se usa para decidir nada. */
export async function obtenerPago(token: string, id: string, opciones: OpcionesMercadoPago = {}): Promise<PagoMercadoPago> {
  if (!/^\d{1,30}$/u.test(id)) throw new ErrorMercadoPago('no_encontrado', null, 'Ese no es un número de pago de Mercado Pago.');
  const { datos } = await pedir(token, 'GET', `/v1/payments/${id}`, undefined, opciones);
  const pago = pagoDesde(datos);
  if (!pago) throw new ErrorMercadoPago('respuesta', null, 'Mercado Pago respondió algo que no es un pago.');
  return pago;
}

/**
 * Los pagos de una referencia en los últimos `dias` (`GET /v1/payments/search`). La búsqueda pide `sort`, `criteria` y
 * `range`, y el intervalo debe ser menor de 365 días (error 9062, ver LEEME). La sintaxis `NOW-<n>DAYS` sale del ejemplo
 * de la referencia `[VERIFICAR]`.
 */
export async function buscarPorReferencia(token: string, referencia: string, dias = 90, opciones: OpcionesMercadoPago = {}): Promise<PagoMercadoPago[]> {
  const consulta = new URLSearchParams({
    sort: 'date_created',
    criteria: 'desc',
    external_reference: referencia,
    range: 'date_created',
    begin_date: `NOW-${dias}DAYS`,
    end_date: 'NOW',
  });
  const { datos } = await pedir(token, 'GET', `/v1/payments/search?${consulta.toString()}`, undefined, opciones);
  // La referencia enseña la respuesta como `{ paging, results }` (en algún ejemplo, dentro de una lista).
  const sobre = (Array.isArray(datos) ? datos[0] : datos) as { results?: unknown } | null;
  if (!sobre || !Array.isArray(sobre.results)) throw new ErrorMercadoPago('respuesta', null, 'Mercado Pago respondió algo que no es una búsqueda de pagos.');
  return sobre.results.map(pagoDesde).filter((p): p is PagoMercadoPago => p !== null);
}

/**
 * El estado de una referencia a partir de todos sus pagos: basta uno aprobado; si no, uno devuelto; si no, uno en curso;
 * si todos fueron rechazados, rechazado. Sin pagos, pendiente (nadie ha pagado aún). Pura.
 */
export function estadoDeLaReferencia(pagos: readonly PagoMercadoPago[]): EstadoPagoExterno {
  for (const estado of ['aprobado', 'reintegrado', 'pendiente', 'rechazado'] as const) {
    if (pagos.some(p => p.estado === estado)) return estado;
  }
  return 'pendiente';
}

/** La referencia que usa «Probar conexión»: no corresponde a ningún pago del CRM (los del CRM son UUID). */
export const REFERENCIA_PRUEBA = 'crm-prueba-de-conexion';

/** «Probar conexión»: una búsqueda de un día por una referencia que no existe. Solo lee; no crea ningún cobro. */
export async function probarMercadoPago(token: string, opciones: OpcionesMercadoPago = {}): Promise<{ ok: boolean; mensaje: string }> {
  try {
    await buscarPorReferencia(token, REFERENCIA_PRUEBA, 1, opciones);
    return { ok: true, mensaje: 'Funciona: Mercado Pago aceptó el Access Token. La prueba solo consultó; no se creó ningún cobro.' };
  } catch (error) {
    return { ok: false, mensaje: mensajeMercadoPago(error) };
  }
}

/** El texto para el negocio de un fallo de Mercado Pago. Sin el mensaje ni el cuerpo de Mercado Pago. */
export function mensajeMercadoPago(error: unknown): string {
  const tipo = error instanceof ErrorMercadoPago ? error.tipo : null;
  if (tipo === 'credenciales') return 'Mercado Pago no aceptó el Access Token. Revisa que sea el de producción y vuelve a probar.';
  if (tipo === 'red') return 'Mercado Pago no respondió. Vuelve a probar en unos minutos.';
  if (tipo === 'rechazado') return 'Mercado Pago rechazó la solicitud. Revisa en Mercado Pago que la cuenta del negocio no tenga datos pendientes de validar.';
  return 'Mercado Pago respondió con un error. Vuelve a probar en unos minutos.';
}

//*********************************************//
//****  Firma de los avisos (webhooks)      ****//
//*********************************************//

export type MotivoFirmaInvalida = 'sin_firma' | 'firma_mal_formada' | 'sin_marca' | 'sin_hash' | 'no_coincide' | 'fuera_de_tiempo';

export class ErrorFirmaMercadoPago extends Error {
  constructor(readonly motivo: MotivoFirmaInvalida) {
    super(`Firma de Mercado Pago no válida: ${motivo}`);
  }
}

export interface AvisoFirmado {
  /** La cabecera `x-signature`: `ts=<segundos>,v1=<hex>`. */
  xSignature: string | undefined;
  /** La cabecera `x-request-id`. */
  xRequestId: string | undefined;
  /** El parámetro `data.id` de la dirección del aviso (no el del cuerpo). */
  dataId: string | undefined;
}

/** El texto que se firma: `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, omitiendo el par que falte. Pura. */
export function manifiestoMercadoPago(dataId: string | undefined, xRequestId: string | undefined, ts: string): string {
  const partes: string[] = [];
  if (dataId) partes.push(`id:${dataId}`);
  if (xRequestId) partes.push(`request-id:${xRequestId}`);
  partes.push(`ts:${ts}`);
  return `${partes.join(';')};`;
}

/**
 * Verifica un aviso de Mercado Pago: HMAC-SHA256 del manifiesto con la clave secreta de los avisos, comparado en tiempo
 * constante con `v1` de `x-signature`, y la marca `ts` (segundos) dentro de ±`tolerancia`. Lanza `ErrorFirmaMercadoPago`
 * si algo no cuadra. Es la misma regla del validador del SDK oficial de Node (ver LEEME).
 */
export function verificarFirmaMercadoPago(aviso: AvisoFirmado, secreto: string, ahora: Date = new Date(), tolerancia = TOLERANCIA_FIRMA_SEGUNDOS): void {
  const cabecera = (aviso.xSignature ?? '').trim();
  if (!cabecera) throw new ErrorFirmaMercadoPago('sin_firma');
  let ts: string | undefined;
  const hashes: Record<string, string> = {};
  for (const parte of cabecera.split(',')) {
    const igual = parte.indexOf('=');
    if (igual === -1) continue;
    const clave = parte.slice(0, igual).trim().toLowerCase();
    const valor = parte.slice(igual + 1).trim();
    if (!clave || !valor) continue;
    if (clave === 'ts') ts = valor;
    else if (/^v\d+$/u.test(clave)) hashes[clave] = valor;
  }
  if (!ts && Object.keys(hashes).length === 0) throw new ErrorFirmaMercadoPago('firma_mal_formada');
  if (!ts) throw new ErrorFirmaMercadoPago('sin_marca');
  if (!/^\d+$/u.test(ts)) throw new ErrorFirmaMercadoPago('firma_mal_formada');
  const recibido = hashes['v1'];
  if (!recibido) throw new ErrorFirmaMercadoPago('sin_hash');
  const dataId = aviso.dataId?.trim() || undefined;
  const requestId = aviso.xRequestId?.trim() || undefined;
  const esperado = createHmac('sha256', secreto).update(manifiestoMercadoPago(dataId, requestId, ts)).digest('hex');
  const a = Buffer.from(esperado, 'utf8');
  const b = Buffer.from(recibido, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ErrorFirmaMercadoPago('no_coincide');
  if (Math.abs(Math.floor(ahora.getTime() / 1000) - Number(ts)) > tolerancia) throw new ErrorFirmaMercadoPago('fuera_de_tiempo');
}
