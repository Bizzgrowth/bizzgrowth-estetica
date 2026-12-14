import { createSign, randomUUID } from 'crypto';

/**
 * «Probar conexión» de la copia externa: sube un objeto pequeño al bucket del negocio y lo intenta borrar,
 * con la API JSON de Cloud Storage y la clave de la cuenta de servicio, sin dependencias nuevas (Node firma el JWT).
 *
 * Fuentes, consultadas:
 *  - JWT de cuenta de servicio: developers.google.com/identity/protocols/oauth2/service-account («iss», «scope»,
 *    «aud» = https://oauth2.googleapis.com/token, «exp» como mucho 1 hora después de «iat»; RS256; POST a ese token con
 *    grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer y la aserción).
 *  - Alcance: cloud.google.com/storage/docs/oauth-scopes («devstorage.read_write: read and change data, but not
 *    metadata like IAM policies»). El permiso real lo pone el rol del bucket, no el alcance.
 *  - Subida: cloud.google.com/storage/docs/uploading-objects (POST
 *    https://storage.googleapis.com/upload/storage/v1/b/BUCKET/o?uploadType=media&name=OBJETO).
 *  - Borrado: cloud.google.com/storage/docs/deleting-objects (DELETE https://storage.googleapis.com/storage/v1/b/BUCKET/o/OBJETO).
 *  - Roles: cloud.google.com/storage/docs/access-control/iam-roles («Storage Object Creator… Does not give permission
 *    to view, delete, or overwrite objects»). Con el rol mínimo el borrado devuelve 403, y eso se dice bien.
 *
 * Nunca se registra la clave, el token ni la respuesta de Google: solo códigos HTTP.
 */

export const URL_TOKEN_GOOGLE = 'https://oauth2.googleapis.com/token';
export const ALCANCE_GCS = 'https://www.googleapis.com/auth/devstorage.read_write';
/** Prefijo de los objetos de prueba (la prueba los borra al terminar). */
export const PREFIJO_PRUEBA = 'prueba-conexion/';

export type FetchGcs = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  json(): Promise<unknown>;
}>;

export interface CuentaServicioGcs {
  client_email: string;
  private_key: string;
}

function base64url(texto: string | Buffer): string {
  return Buffer.from(texto).toString('base64url');
}

/** El JWT firmado (RS256) que se cambia por un token de acceso. `ahora` en segundos Unix. */
export function jwtCuentaServicio(cuenta: CuentaServicioGcs, ahora: number, alcance = ALCANCE_GCS): string {
  const cabecera = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const carga = base64url(JSON.stringify({ iss: cuenta.client_email, scope: alcance, aud: URL_TOKEN_GOOGLE, iat: ahora, exp: ahora + 3600 }));
  const firma = createSign('RSA-SHA256').update(`${cabecera}.${carga}`).sign(cuenta.private_key);
  return `${cabecera}.${carga}.${base64url(firma)}`;
}

export type ResultadoPruebaGcs =
  | { ok: true; borrado: true; mensaje: string }
  | { ok: false; mensaje: string };

export interface OpcionesGcs {
  fetch?: FetchGcs;
  ahora?: () => number;
  tiempoMs?: number;
}

/** Sube `prueba-conexion/<fecha>-<id>.txt` (pocos bytes, sin datos), lo lee y lo borra. Nunca lanza. */
export async function probarBucket(cuenta: CuentaServicioGcs, bucket: string, opciones: OpcionesGcs = {}): Promise<ResultadoPruebaGcs> {
  const pedir = opciones.fetch ?? (globalThis.fetch as unknown as FetchGcs);
  const ahora = opciones.ahora ?? (() => Date.now());
  const tiempoMs = opciones.tiempoMs ?? 15_000;
  const conTope = () => AbortSignal.timeout(tiempoMs);

  let token: string;
  try {
    const jwt = jwtCuentaServicio(cuenta, Math.floor(ahora() / 1000));
    const r = await pedir(URL_TOKEN_GOOGLE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`,
      signal: conTope(),
    });
    const cuerpo = (await r.json().catch(() => ({}))) as { access_token?: unknown };
    if (r.status !== 200 || typeof cuerpo.access_token !== 'string') {
      return { ok: false, mensaje: `Google no aceptó la clave de la cuenta de servicio (HTTP ${r.status}). Revisa que la clave no esté borrada en Google Cloud y vuelve a subir el archivo.` };
    }
    token = cuerpo.access_token;
  } catch (error) {
    if (error instanceof Error && /key|pem|asn1|decoder/iu.test(error.message)) {
      return { ok: false, mensaje: 'La clave privada del archivo no se puede leer. Descarga una clave nueva en formato JSON.' };
    }
    return { ok: false, mensaje: 'No pudimos hablar con Google. Inténtalo de nuevo en unos minutos.' };
  }

  const fecha = new Date(ahora()).toISOString().replace(/[-:]/gu, '').slice(0, 15);
  const objeto = `${PREFIJO_PRUEBA}${fecha}-${randomUUID().slice(0, 8)}.txt`;
  const autorizacion = { Authorization: `Bearer ${token}` };
  try {
    const subida = await pedir(
      `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(objeto)}`,
      { method: 'POST', headers: { ...autorizacion, 'Content-Type': 'text/plain' }, body: 'Prueba de conexion del CRM. Sin datos.\n', signal: conTope() },
    );
    if (subida.status === 404) return { ok: false, mensaje: `No existe un bucket llamado «${bucket}», o la cuenta de servicio no lo ve. Revisa el nombre.` };
    if (subida.status === 403) {
      return { ok: false, mensaje: 'La cuenta de servicio no puede guardar archivos en ese bucket. Dale el rol «Usuario de objetos de Storage» sobre el bucket.' };
    }
    if (subida.status === 402 || subida.status === 400) {
      return { ok: false, mensaje: `Google rechazó la subida (HTTP ${subida.status}). Revisa que el proyecto tenga la facturación activa.` };
    }
    if (subida.status !== 200) return { ok: false, mensaje: `Google rechazó la subida (HTTP ${subida.status}). Inténtalo de nuevo en unos minutos.` };
  } catch {
    return { ok: false, mensaje: 'No pudimos subir el archivo de prueba: Google no respondió a tiempo.' };
  }

  const url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(objeto)}`;
  // Leer lo que se subió (la poda de copias viejas y la restauración necesitan leer y borrar, no solo crear).
  try {
    const lectura = await pedir(`${url}?alt=media`, { method: 'GET', headers: autorizacion, signal: conTope() });
    if (lectura.status !== 200) {
      return { ok: false, mensaje: 'La cuenta de servicio guardó el archivo pero no puede leerlo. Dale el rol «Usuario de objetos de Storage» sobre el bucket.' };
    }
  } catch {
    return { ok: false, mensaje: 'Subimos el archivo de prueba, pero Google no respondió al leerlo. Inténtalo de nuevo.' };
  }
  try {
    const borrado = await pedir(url, { method: 'DELETE', headers: autorizacion, signal: conTope() });
    if (borrado.status === 204 || borrado.status === 200) {
      return { ok: true, borrado: true, mensaje: 'Funciona: subimos un archivo de prueba, lo leímos y lo borramos.' };
    }
    return {
      ok: false,
      mensaje:
        'La cuenta de servicio no puede borrar archivos, y hace falta para quitar las copias viejas. Dale el rol «Usuario de objetos de Storage» sobre el bucket y revisa que el bucket no tenga un período de retención más largo que las copias que quieres guardar.',
    };
  } catch {
    return { ok: false, mensaje: 'Subimos y leímos el archivo de prueba, pero Google no respondió al borrarlo. Inténtalo de nuevo.' };
  }
}
