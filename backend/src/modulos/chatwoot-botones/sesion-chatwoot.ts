/**
 * quién pulsa, según Chatwoot. Portado de abogados
 * (`panel-incrustado/src/extensiones/sesion-chatwoot.ts`), con el ROL: encender o apagar la IA de
 * una línea es solo de administradores de Chatwoot.
 *
 * El script que corre dentro de Chatwoot (`frontend-crm/public/chatwoot/botones-ia.js`) manda la
 * sesión de quien está conectado (la cookie `cw_d_session_info`, que escribe el propio Chatwoot) en
 * las cabeceras `X-Cw-Access-Token`, `X-Cw-Client` y `X-Cw-Uid`. Aquí se le pregunta a
 * `GET /api/v1/profile` con ellas, y vale solo si la persona pertenece a la cuenta del negocio.
 *
 * ⚠️ Esas cabeceras SON la sesión de una persona: nunca se registran ni se guardan (solo su resumen
 * SHA-256, un minuto, para no preguntar a Chatwoot en cada clic). Chatwoot no cambia el token en
 * cada petición (`change_headers_on_each_request = false`, config/initializers/devise_token_auth.rb
 * de v4.17.1), así que preguntar no le cierra la sesión a nadie.
 */
import { createHash } from 'node:crypto';
import { fijarPersonaChatwoot } from '../../nucleo/traza';

export interface SesionChatwoot {
  accessToken: string;
  client: string;
  uid: string;
}

/**
 * el token de administración del CRM (`CHATWOOT_TOKEN`, el técnico «Sistema · CRM
 * administración»), para que un trabajo del CRM lea una conversación SIN la sesión de una persona (el llenado de la
 * ficha cuando la IA confirma una cita). Va en `api-access-token` (con guion, como `ia-continua.ts`). Nunca se registra.
 */
export interface TokenServicioChatwoot {
  apiAccessToken: string;
}

/** Con qué se lee de Chatwoot: la sesión de quien mira (lo normal) o el token de servicio del CRM. */
export type CredencialChatwoot = SesionChatwoot | TokenServicioChatwoot;

function cabecerasDe(s: CredencialChatwoot): Record<string, string> {
  return 'apiAccessToken' in s
    ? { 'api-access-token': s.apiAccessToken, Accept: 'application/json' }
    : { 'access-token': s.accessToken, client: s.client, uid: s.uid, 'token-type': 'Bearer', Accept: 'application/json' };
}

export interface PersonaDeChatwoot {
  id: number;
  nombre: string;
  /** El rol en LA cuenta del negocio: `administrator` o `agent`. */
  rol: string;
}

export function sesionDeCabeceras(get: (nombre: string) => string | string[] | undefined): SesionChatwoot {
  const una = (n: string) => {
    const v = get(n);
    return String((Array.isArray(v) ? v[0] : v) ?? '').trim();
  };
  return { accessToken: una('x-cw-access-token'), client: una('x-cw-client'), uid: una('x-cw-uid') };
}

const VERIFICADA_MS = 60_000;
const verificadas = new Map<string, { hasta: number; persona: PersonaDeChatwoot }>();

type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === 'object' ? (x as Obj) : {});

/** `null` si la sesión no es de una persona de esta cuenta. Lanza si Chatwoot no contesta. */
export async function quienEnChatwoot(
  baseUrl: string,
  accountId: string,
  s: SesionChatwoot,
  ahora = Date.now(),
): Promise<PersonaDeChatwoot | null> {
  if (!s.accessToken || !s.client || !s.uid) return null;
  const clave = createHash('sha256').update(`${s.accessToken}|${s.client}|${s.uid}|${accountId}`).digest('hex');
  const guardada = verificadas.get(clave);
  if (guardada && guardada.hasta > ahora) {
    // lo que se audite en esta petición lleva a esta persona de Chatwoot (`nucleo/traza.ts`).
    fijarPersonaChatwoot(guardada.persona, s.client);
    return guardada.persona;
  }
  const r = await fetch(`${baseUrl}/api/v1/profile`, {
    headers: { 'access-token': s.accessToken, client: s.client, uid: s.uid, 'token-type': 'Bearer' },
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (r.status === 401) return null;
  if (!r.ok) throw new Error(`Chatwoot /profile respondió ${r.status}`);
  const perfil = o(await r.json());
  const cuentas = Array.isArray(perfil.accounts) ? (perfil.accounts as Obj[]) : [];
  const cuenta = cuentas.find((a) => String(a.id) === accountId);
  if (!cuenta) return null;
  const persona: PersonaDeChatwoot = {
    id: Number(perfil.id),
    nombre: String(perfil.available_name || perfil.name || '?'),
    rol: String(cuenta.role ?? ''),
  };
  verificadas.set(clave, { hasta: ahora + VERIFICADA_MS, persona });
  for (const [k, v] of verificadas) if (v.hasta <= ahora) verificadas.delete(k);
  fijarPersonaChatwoot(persona, s.client);
  return persona;
}

/**
 * («La IA continúa» y la ficha del panel «Contacto»): lo que Chatwoot le deja LEER a esa persona de esa
 * conversación, con SU sesión (no con el token del CRM). Es el permiso de quien mira: si Chatwoot no le enseña la
 * conversación (no es de sus bandejas), el CRM tampoco le enseña ni le deja hacer nada sobre ella.
 *
 * `ruta` es lo que va después de `/conversations/:id` (vacío para `show`, `/messages` para los mensajes).
 * Devuelve el JSON; `{ estado: 401 }` si la sesión no vale, `{ estado: 403 }` si no puede verla (403 o 404 de Chatwoot).
 * Lanza si Chatwoot no contesta o responde otra cosa.
 */
export async function conversacionConSesion(
  baseUrl: string,
  accountId: string,
  s: CredencialChatwoot,
  conversacion: number,
  ruta = '',
): Promise<{ estado: 200; cuerpo: Obj } | { estado: 401 | 403 }> {
  const r = await fetch(`${baseUrl}/api/v1/accounts/${encodeURIComponent(accountId)}/conversations/${conversacion}${ruta}`, {
    headers: cabecerasDe(s),
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  if (r.status === 401) return { estado: 401 };
  if (r.status === 403 || r.status === 404) return { estado: 403 };
  if (!r.ok) throw new Error(`Chatwoot respondió ${r.status} al leer la conversación`);
  return { estado: 200, cuerpo: o(await r.json()) };
}

/**
 * (auditoría de la ficha v2, F2-2): el contacto con sus `contact_inboxes`, leído con la sesión de quien
 * mira (`contacts#show`, que en Chatwoot v4.17.1 incluye los `contact_inboxes` por defecto:
 * `set_include_contact_inboxes` de `contacts_controller.rb`; cada uno con `source_id` e `inbox {id, channel_type}`).
 * `{ estado: 401 }` si la sesión no vale; `{ estado: 403 }` si no puede verlo. Lanza si Chatwoot no contesta.
 */
export async function contactoConSesion(
  baseUrl: string,
  accountId: string,
  s: CredencialChatwoot,
  contacto: number,
): Promise<{ estado: 200; cuerpo: Obj } | { estado: 401 | 403 }> {
  const r = await fetch(`${baseUrl}/api/v1/accounts/${encodeURIComponent(accountId)}/contacts/${contacto}?include_contact_inboxes=true`, {
    headers: cabecerasDe(s),
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  if (r.status === 401) return { estado: 401 };
  if (r.status === 403 || r.status === 404) return { estado: 403 };
  if (!r.ok) throw new Error(`Chatwoot respondió ${r.status} al leer el contacto`);
  return { estado: 200, cuerpo: o(await r.json()) };
}

/** Solo para pruebas. */
export function olvidarSesionesChatwoot(): void {
  verificadas.clear();
}
