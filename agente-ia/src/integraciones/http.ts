import { ErrorDependencia } from '../nucleo/errores';

/** GET con tope de tiempo; mismas reglas de error que `postJson`. */
export function getJson<T>(servicio: 'crm' | 'chatwoot', url: string, cabeceras: Record<string, string>, milisegundos = 8_000): Promise<T> {
  return pedir<T>(servicio, 'GET', url, cabeceras, undefined, milisegundos);
}

/**
 * POST con JSON y tope de tiempo. Sin tope, un CRM o un Chatwoot colgado
 * retendría el turno —y con él el candado de la conversación— para siempre.
 */
export function postJson<T>(
  servicio: 'crm' | 'chatwoot',
  url: string,
  cabeceras: Record<string, string>,
  cuerpo: unknown,
  milisegundos = 8_000,
): Promise<T> {
  return pedir<T>(servicio, 'POST', url, cabeceras, cuerpo, milisegundos);
}

/** PATCH con JSON (la ficha del cliente en el CRM), con las mismas reglas de error. */
export function patchJson<T>(servicio: 'crm' | 'chatwoot', url: string, cabeceras: Record<string, string>, cuerpo: unknown, milisegundos = 8_000): Promise<T> {
  return pedir<T>(servicio, 'PATCH', url, cabeceras, cuerpo, milisegundos);
}

async function pedir<T>(
  servicio: 'crm' | 'chatwoot',
  metodo: 'GET' | 'POST' | 'PATCH',
  url: string,
  cabeceras: Record<string, string>,
  cuerpo: unknown,
  milisegundos: number,
): Promise<T> {
  let respuesta: Response;
  try {
    respuesta = await fetch(url, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...cabeceras },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(milisegundos),
    });
  } catch (error) {
    throw new ErrorDependencia(servicio, `sin respuesta de ${new URL(url).pathname}: ${String(error)}`);
  }
  if (!respuesta.ok) {
    // El cuerpo del error se recorta: puede traer datos y va al log. El de un 422 (validación) va entero en `cuerpo`.
    const texto = await respuesta.text().catch(() => '');
    let cuerpo: unknown = null;
    if (respuesta.status === 422) {
      try {
        cuerpo = JSON.parse(texto);
      } catch {
        cuerpo = null;
      }
    }
    throw new ErrorDependencia(servicio, `${respuesta.status} en ${new URL(url).pathname}: ${texto.slice(0, 200)}`, respuesta.status, cuerpo);
  }
  return (await respuesta.json().catch(() => ({}))) as T;
}

/**
 * POST multipart (notas de voz). Sin `Content-Type`: lo pone
 * fetch con el separador del formulario. Mismas reglas de error que `postJson`.
 */
export async function postFormulario<T>(
  servicio: 'crm' | 'chatwoot',
  url: string,
  cabeceras: Record<string, string>,
  formulario: FormData,
  milisegundos = 8_000,
): Promise<T> {
  let respuesta: Response;
  try {
    respuesta = await fetch(url, { method: 'POST', headers: { Accept: 'application/json', ...cabeceras }, body: formulario, signal: AbortSignal.timeout(milisegundos) });
  } catch (error) {
    throw new ErrorDependencia(servicio, `sin respuesta de ${new URL(url).pathname}: ${String(error)}`);
  }
  if (!respuesta.ok) {
    const detalle = (await respuesta.text().catch(() => '')).slice(0, 200);
    throw new ErrorDependencia(servicio, `${respuesta.status} en ${new URL(url).pathname}: ${detalle}`, respuesta.status);
  }
  return (await respuesta.json().catch(() => ({}))) as T;
}

/** Ruta de Active Storage de Chatwoot donde viven los archivos de los mensajes. */
export const RUTA_ALMACENAMIENTO = '/rails/active_storage/';

/**
 * Ruta (con su consulta) de un archivo de Chatwoot a partir de una URL
 * cualquiera, o error si no es de Active Storage. El host de la URL NO se usa
 * nunca (anti-SSRF): la descarga va siempre al origen interno de Chatwoot.
 */
export function rutaDeAlmacenamiento(url: string, base = 'http://chatwoot.invalid'): string {
  let ruta: URL;
  try {
    ruta = new URL(url, base);
  } catch {
    throw new Error('URL de adjunto ilegible');
  }
  if (!ruta.pathname.startsWith(RUTA_ALMACENAMIENTO)) throw new Error(`el adjunto no está en ${RUTA_ALMACENAMIENTO}`);
  return `${ruta.pathname}${ruta.search}`;
}

/**
 * Descarga un archivo de Chatwoot (la nota de voz de un cliente) del origen
 * interno `origen`, sea cual sea el host de `url` (anti-SSRF): solo rutas de
 * Active Storage, redirecciones seguidas a mano y solo dentro de ese origen
 * (como mucho 3), tope de bytes (también si el servidor no dice el tamaño) y
 * plazo. Lanza `ErrorDependencia` con el estado HTTP si Chatwoot responde con
 * error (un 404 puede ser que aún no terminó de guardarlo).
 */
export async function descargarDeChatwoot(origen: string, url: string, topeBytes: number, milisegundos = 8_000): Promise<{ datos: Buffer; tipo: string | null }> {
  const senal = AbortSignal.timeout(milisegundos);
  let ruta = rutaDeAlmacenamiento(url);
  for (let salto = 0; salto <= 3; salto++) {
    let respuesta: Response;
    try {
      respuesta = await fetch(`${origen}${ruta}`, { method: 'GET', redirect: 'manual', signal: senal });
    } catch (error) {
      throw new ErrorDependencia('chatwoot', `sin respuesta al descargar el adjunto: ${String(error).slice(0, 120)}`);
    }
    if (respuesta.status >= 300 && respuesta.status < 400) {
      const destino = respuesta.headers.get('location');
      await respuesta.body?.cancel().catch(() => undefined);
      if (!destino) throw new ErrorDependencia('chatwoot', `${respuesta.status} sin Location al descargar el adjunto`, respuesta.status);
      ruta = rutaDeAlmacenamiento(destino, `${origen}${ruta}`);
      continue;
    }
    if (!respuesta.ok) {
      await respuesta.body?.cancel().catch(() => undefined);
      throw new ErrorDependencia('chatwoot', `${respuesta.status} al descargar el adjunto`, respuesta.status);
    }
    const declarado = Number(respuesta.headers.get('content-length') ?? '0');
    if (declarado > topeBytes) {
      await respuesta.body?.cancel().catch(() => undefined);
      throw new Error(`adjunto de ${declarado} bytes (tope ${topeBytes})`);
    }
    const partes: Uint8Array[] = [];
    let total = 0;
    const lector = respuesta.body?.getReader();
    if (lector) {
      for (;;) {
        const { done, value } = await lector.read();
        if (done) break;
        total += value.byteLength;
        if (total > topeBytes) {
          await lector.cancel().catch(() => undefined);
          throw new Error(`adjunto de más de ${topeBytes} bytes`);
        }
        partes.push(value);
      }
    }
    return { datos: Buffer.concat(partes), tipo: respuesta.headers.get('content-type') };
  }
  throw new Error('demasiadas redirecciones al descargar el adjunto');
}
