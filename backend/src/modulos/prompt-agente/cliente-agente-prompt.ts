import { Inject, Injectable } from '@nestjs/common';
import type { TonoAgente } from '../../comun/contratos';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorAplicacion } from '../../nucleo/errores-http';

/** El agente no responde, rechaza al CRM o responde algo que no se entiende: 502 con el motivo, sin datos. */
export class ErrorAgenteNoDisponible extends ErrorAplicacion {
  readonly codigo = 'error_interno' as const;
  readonly estadoHttp = 502;
  constructor(mensaje = 'No pudimos consultar el agente de IA. Vuelve a intentarlo en un momento.') {
    super(mensaje);
  }
}

/** Dónde vive el agente para el CRM: por la red Docker `interna` (alias `agente-ia`, ops/compose/prod/agente.yml). */
export const URL_AGENTE_POR_DEFECTO = 'http://agente-ia:4100';
/** La ruta del agente (agente-ia/src/http/prompt-interno.ts, `RUTA_PROMPT_INTERNO`). */
export const RUTA_PROMPT_AGENTE = '/interno/prompt';
/** Tiempo máximo: la página la está mirando una persona. */
export const TIEMPO_MAXIMO_MS = 8_000;
/** Tope de lo que se lee de la respuesta. */
export const BYTES_MAXIMOS = 512 * 1024;

/**
 * `AGENTE_IA_URL` (opcional; por defecto `http://agente-ia:4100`). El token de
 * servicio viaja a esta URL, así que solo se acepta un servicio de la red
 * interna: http(s), un nombre de host sin puntos (un servicio de Docker) o
 * 127.0.0.1/localhost, sin usuario, ruta ni consulta. Una URL que no cumpla no
 * tumba el CRM: la consulta responde 502 diciendo por qué.
 */
export function urlDelAgente(entorno: Record<string, string | undefined>): { url: string } | { error: string } {
  const crudo = (entorno['AGENTE_IA_URL'] ?? '').trim() || URL_AGENTE_POR_DEFECTO;
  let url: URL;
  try {
    url = new URL(crudo);
  } catch {
    return { error: 'La dirección de la IA está mal configurada.' };
  }
  const interno = /^[a-z0-9][a-z0-9-]*$/i.test(url.hostname) || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (!['http:', 'https:'].includes(url.protocol) || !interno || url.username || url.password || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    return { error: 'La dirección de la IA está mal configurada.' };
  }
  return { url: url.origin };
}

/**
 * Lee `GET /interno/prompt` del agente con el token de servicio que el CRM ya
 * tiene para la API interna (`AGENTE_TOKEN_SERVICIO`, el mismo en los dos
 * `.env`; `agente-ia/despliegue/preparar-entorno.sh`). Solo lectura. No sigue
 * redirecciones (el token no viaja a otro sitio) y nunca escribe el token en un
 * error.
 */
@Injectable()
export class ClienteAgentePrompt {
  /** El entorno de donde sale `AGENTE_IA_URL`. Solo las pruebas lo cambian. */
  entorno: Record<string, string | undefined> = process.env;

  constructor(@Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'agenteTokenServicio'>) {}

  async leer(ajustes: { tono: TonoAgente; costoAsesoriaCop: number }): Promise<unknown> {
    const token = this.configuracion.agenteTokenServicio;
    if (!token) throw new ErrorAgenteNoDisponible('La IA no está conectada al CRM.');
    const destino = urlDelAgente(this.entorno);
    if ('error' in destino) throw new ErrorAgenteNoDisponible(destino.error);
    const consulta = new URLSearchParams({ tono: ajustes.tono, costo: String(ajustes.costoAsesoriaCop) });
    let respuesta: Response;
    try {
      respuesta = await fetch(`${destino.url}${RUTA_PROMPT_AGENTE}?${consulta.toString()}`, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
      });
    } catch {
      throw new ErrorAgenteNoDisponible('La IA no responde. Vuelve a intentarlo en un momento.');
    }
    if (respuesta.status === 401) throw new ErrorAgenteNoDisponible('La IA no reconoce la conexión del CRM.');
    if (respuesta.status === 404) throw new ErrorAgenteNoDisponible('La IA instalada en el servidor no trae esta consulta: hay que actualizarla.');
    if (!respuesta.ok) throw new ErrorAgenteNoDisponible('La IA respondió con un error. Vuelve a intentarlo en un momento.');
    if (Number(respuesta.headers.get('content-length') ?? 0) > BYTES_MAXIMOS) throw new ErrorAgenteNoDisponible('La IA respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
    let cuerpo: string;
    try {
      cuerpo = await respuesta.text();
    } catch {
      throw new ErrorAgenteNoDisponible('La IA no responde. Vuelve a intentarlo en un momento.');
    }
    if (Buffer.byteLength(cuerpo) > BYTES_MAXIMOS) throw new ErrorAgenteNoDisponible('La IA respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
    try {
      return JSON.parse(cuerpo) as unknown;
    } catch {
      throw new ErrorAgenteNoDisponible('La IA respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
    }
  }
}
