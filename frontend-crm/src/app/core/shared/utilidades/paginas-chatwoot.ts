/**
 * Lo común a las páginas del CRM que se abren dentro de Chatwoot (pipeline,
 * respuestas de la IA, campañas, prompt, claves): la sesión del CRM y el
 * contexto que manda Chatwoot por `postMessage`.
 *
 * Vivía en la Ficha CRM (`paginas/chatwoot-app/`), que se quitó.
 */

import { Observable, catchError, throwError } from 'rxjs';
import { SesionPerdida } from '../services/sesion.service';

/** El CRM dijo que la sesión ya no sirve: hay que entrar al CRM. */
export class SinSesion extends Error {}

/**
 * Renueva la sesión antes de pedir, con la misma renovación del panel (`SesionService.renovar`). Solo el rechazo
 * explícito de la API es `SinSesion`; si el servidor no contestó, llega ese fallo y la sesión queda guardada: borrarla
 * aquí sacaría también al panel abierto en otra pestaña.
 */
export function renovarParaPagina(sesion: { renovar(): Observable<string> }): Observable<string> {
  return sesion.renovar().pipe(
    catchError((error: unknown) => throwError(() => (error instanceof SesionPerdida ? new SinSesion() : error))),
  );
}

/** Lo que la página pide a Chatwoot para recibir el contexto (v4.17.1 `DashboardApp/Frame.vue:64`). */
export const PEDIR_CONTEXTO = 'chatwoot-dashboard-app:fetch-info';

/**
 * El número de conversación que trae un mensaje de Chatwoot, o `null` si el
 * mensaje no es de Chatwoot o no es el contexto.
 *
 * Chatwoot v4.17.1 envía `JSON.stringify({ event: 'appContext', data: {
 * conversation, contact, currentAgent } })` con `postMessage(…, '*')`
 * (`DashboardApp/Frame.vue:33-46,76-77`). Ese `'*'` es la razón de mirar el
 * origen aquí: cualquiera que logre enmarcar la página podría hablarle. Del
 * contexto solo se usa `conversation.id`; contacto y agente no van firmados y
 * no se usan para nada (la persona la resuelve el backend preguntando a
 * Chatwoot, y quién mira lo dice la sesión del CRM).
 */
export function conversacionDelMensaje(
  evento: Pick<MessageEvent, 'origin' | 'data' | 'source'>,
  origenChatwoot: string | null,
  padre: unknown,
): number | null {
  if (!origenChatwoot || evento.origin !== origenChatwoot) return null;
  if (padre && evento.source !== padre) return null;
  let cuerpo: unknown = evento.data;
  if (typeof cuerpo === 'string') {
    try {
      cuerpo = JSON.parse(cuerpo);
    } catch {
      return null;
    }
  }
  if (!cuerpo || typeof cuerpo !== 'object') return null;
  const { event, data } = cuerpo as { event?: unknown; data?: { conversation?: { id?: unknown } } };
  if (event !== 'appContext') return null;
  const id = data?.conversation?.id;
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;
}

/** Origen (`protocolo://host[:puerto]`) de una URL, o `null` si no es una URL válida. */
export function origenDe(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** ¿Vence el token de acceso en menos de `margenSeg`? Sin `exp` legible se trata como vencido. */
export function tokenPorVencer(token: string | null, ahoraMs: number = Date.now(), margenSeg = 30): boolean {
  if (!token) return true;
  const partes = token.split('.');
  if (partes.length !== 3) return true;
  try {
    const carga = JSON.parse(atob(partes[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown };
    return typeof carga.exp !== 'number' || carga.exp * 1000 - ahoraMs < margenSeg * 1000;
  } catch {
    return true;
  }
}
