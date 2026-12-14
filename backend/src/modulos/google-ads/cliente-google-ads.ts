import { Injectable } from '@nestjs/common';
import { URL_TOKEN_GOOGLE, jwtCuentaServicio } from '../conectores-servicios/gcs';
import { ALCANCE_DATA_MANAGER, URL_INGESTA, resultadoIngesta, type ResultadoIngesta } from './reglas-google-ads';

/**
 * La salida hacia Google: el token de la cuenta de servicio (JWT firmado con RS256, el mismo flujo de la copia externa,
 * `conectores-servicios/gcs.ts`, con el alcance de Data Manager) y `POST events:ingest`. Nunca registra la clave, el
 * token ni el cuerpo de Google: solo el resultado ya clasificado.
 */

export type FetchGoogle = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  status: number;
  text(): Promise<string>;
}>;

export interface CuentaServicioGoogle {
  client_email: string;
  private_key: string;
}

/** Tiempo máximo de cada llamada a Google. */
export const TIEMPO_GOOGLE_MS = 15_000;
/** El token se reutiliza hasta 5 minutos antes de su hora (dura una hora). */
const MARGEN_TOKEN_MS = 5 * 60_000;

/** No hubo token: la clave no sirve (credenciales) o Google no respondió. */
export class ErrorTokenGoogle extends Error {
  constructor(
    mensaje: string,
    readonly credenciales: boolean,
  ) {
    super(mensaje);
  }
}

@Injectable()
export class ClienteGoogleAds {
  /** Las pruebas lo cambian por un doble: ninguna sale a la red. */
  hacerFetch: FetchGoogle = (url, init) => fetch(url, init) as never;
  urlToken = URL_TOKEN_GOOGLE;
  urlIngesta = URL_INGESTA;
  private cache: { correo: string; token: string; vence: number } | null = null;

  /** Olvida el token guardado (al cambiar la cuenta de servicio o cuando Google lo rechaza). */
  olvidarToken(): void {
    this.cache = null;
  }

  async token(cuenta: CuentaServicioGoogle, ahora: number = Date.now()): Promise<string> {
    if (this.cache && this.cache.correo === cuenta.client_email && this.cache.vence > ahora) return this.cache.token;
    let jwt: string;
    try {
      jwt = jwtCuentaServicio(cuenta, Math.floor(ahora / 1000), ALCANCE_DATA_MANAGER);
    } catch {
      throw new ErrorTokenGoogle('La clave privada del archivo no se puede leer. Descarga una clave nueva en formato JSON.', true);
    }
    let r: Awaited<ReturnType<FetchGoogle>>;
    try {
      r = await this.hacerFetch(this.urlToken, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`,
        signal: AbortSignal.timeout(TIEMPO_GOOGLE_MS),
      });
    } catch {
      throw new ErrorTokenGoogle('No pudimos hablar con Google. Se reintenta en unos minutos.', false);
    }
    let cuerpo: { access_token?: unknown; expires_in?: unknown } = {};
    try {
      cuerpo = JSON.parse(await r.text()) as typeof cuerpo;
    } catch {
      cuerpo = {};
    }
    if (r.status !== 200 || typeof cuerpo.access_token !== 'string') {
      if (r.status === 400 || r.status === 401 || r.status === 403) {
        throw new ErrorTokenGoogle('Google no aceptó la clave de la cuenta de servicio. Revisa que no esté borrada en Google Cloud y vuelve a subir el archivo.', true);
      }
      throw new ErrorTokenGoogle(`Google no entregó el permiso de acceso (HTTP ${r.status}). Se reintenta.`, false);
    }
    const segundos = typeof cuerpo.expires_in === 'number' && cuerpo.expires_in > 0 ? cuerpo.expires_in : 3600;
    this.cache = { correo: cuenta.client_email, token: cuerpo.access_token, vence: ahora + segundos * 1000 - MARGEN_TOKEN_MS };
    return cuerpo.access_token;
  }

  /** `POST events:ingest`. Nunca lanza: lo que pase, clasificado. */
  async ingerir(cuenta: CuentaServicioGoogle, cuerpo: Record<string, unknown>, ahora: number = Date.now()): Promise<ResultadoIngesta & { http: number }> {
    let token: string;
    try {
      token = await this.token(cuenta, ahora);
    } catch (error) {
      const e = error as ErrorTokenGoogle;
      return e.credenciales ? { tipo: 'credenciales', mensaje: e.message, http: 0 } : { tipo: 'error', definitivo: false, mensaje: e.message, http: 0 };
    }
    let r: Awaited<ReturnType<FetchGoogle>>;
    try {
      r = await this.hacerFetch(this.urlIngesta, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'User-Agent': 'CRM-Negocio/google-ads' },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(TIEMPO_GOOGLE_MS),
      });
    } catch {
      return { tipo: 'error', definitivo: false, mensaje: `Google no respondió (red o más de ${TIEMPO_GOOGLE_MS / 1000} s): se reintenta.`, http: 0 };
    }
    let leido: unknown = null;
    try {
      leido = JSON.parse(await r.text());
    } catch {
      leido = null;
    }
    const resultado = resultadoIngesta(r.status, leido);
    if (resultado.tipo === 'credenciales') this.olvidarToken();
    return { ...resultado, http: r.status };
  }
}
