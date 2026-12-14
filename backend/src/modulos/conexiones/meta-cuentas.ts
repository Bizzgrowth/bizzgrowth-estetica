import type { CuentaMetaConexion, PruebaPaginaMeta } from '../../comun/contratos';
import { api, type CuentaChatwoot } from '../chatwoot-botones/interruptores';
import { ErrorDatosNumeroOficial, ErrorMetaNoDisponible } from '../chatwoot-botones/numeros-oficiales';

/**
 * lo que hace el CRM con Meta y con Chatwoot para la aplicación y las cuentas de Facebook e
 * Instagram. Leído en el código de Chatwoot v4.17.1 (imagen oficial) y en la documentación de Meta (Graph API v24.0)
 * consultados:
 *
 *  · La aplicación se comprueba con `GET /oauth/access_token` (`grant_type=client_credentials`): si el App ID y la clave
 *    secreta son de la misma aplicación, Meta devuelve una clave de aplicación. Es una llamada del servidor a Meta (así la
 *    documenta Meta; nunca desde el navegador) y su URL no se registra. El nombre se lee después con esa clave
 *    (`GET /{app-id}?fields=name`).
 *  · Si el negocio pega la clave de SU USUARIO en vez de la de la página (es la que da el «Explorador de la API Graph»),
 *    el CRM la cambia por una de larga duración (`GET /oauth/access_token`, `grant_type=fb_exchange_token`) y lee con ella
 *    las páginas (`GET /me/accounts`): la clave de página que sale de ahí no vence (documentación de Meta «Get Long-Lived
 * Tokens», consultada).
 *  · Chatwoot no tiene una API para su configuración de instalación (Super Admin › App config es un formulario con sesión
 *    de superadministrador; la API de plataforma solo trae usuarios, cuentas y bots). El App ID que tiene SÍ se ve: su
 *    página de entrada lo publica (`window.chatwootConfig.fbAppId`, `app/views/layouts/vueapp.html.erb:37`), y así se
 *    mide si ya tiene la aplicación del CRM.
 *  · Una bandeja de Facebook se crea con `POST /api/v1/accounts/:id/callbacks/register_facebook_page` (`page_id`,
 *    `page_access_token`, `user_access_token`, `inbox_name`; `callbacks_controller.rb:4-26`): es lo que hace el botón
 *    «Messenger» de Chatwoot después de entrar con Facebook. Chatwoot anota el Instagram vinculado a la página
 *    (`set_instagram_id`), así que esa bandeja también recibe los mensajes de ese Instagram si no hay una bandeja propia de
 *    Instagram (`webhooks/instagram_events_job.rb`, `find_channel`). Al crearla, Chatwoot suscribe la página a la app con
 *    los campos de mensajes (`channel/facebook_page.rb:49-56`).
 *  · Una bandeja de Instagram propia (`Channel::Instagram`, «Instagram» con inicio de sesión de Instagram) solo nace del
 *    inicio de sesión en Chatwoot (`instagram/callbacks_controller.rb`); no hay llamada de API. Si el negocio la conecta
 *    allí, aparece aquí igual (la lista sale de Chatwoot).
 */

type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const texto = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : null);

export const CANAL_FACEBOOK = 'Channel::FacebookPage';
export const CANAL_INSTAGRAM = 'Channel::Instagram';

/** Los campos de la página que se suscriben a la app: los de mensajes que pide Chatwoot y `feed` (los comentarios). */
export const CAMPOS_PAGINA = 'messages,message_deliveries,message_echoes,message_reads,standby,messaging_handovers,feed';

/** El cuerpo de una respuesta de Meta, sin fallar si no es JSON. */
async function cuerpoDe(r: Response): Promise<Obj> {
  try {
    return o(JSON.parse((await r.text()) || '{}'));
  } catch {
    return {};
  }
}

/**
 * Comprueba en Meta que el App ID y la clave secreta son de la misma aplicación y devuelve su nombre. Lanza el 422 del
 * campo que falla (en palabras del negocio) o el 502 si Meta no contesta. Nunca pone la clave en un mensaje.
 */
export async function probarAppMeta(graphUrl: string, appId: string, secreto: string): Promise<{ appNombre: string | null }> {
  let r: Response;
  try {
    const q = new URLSearchParams({ client_id: appId, client_secret: secreto, grant_type: 'client_credentials' });
    r = await fetch(`${graphUrl}/oauth/access_token?${q.toString()}`, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new ErrorMetaNoDisponible();
  }
  const cuerpo = await cuerpoDe(r);
  if (!r.ok) {
    const error = o(cuerpo.error);
    const codigo = Number(error.code);
    const mensaje = String(error.message ?? '').toLowerCase();
    if (mensaje.includes('secret') || codigo === 1) throw new ErrorDatosNumeroOficial({ appSecret: 'Meta no acepta esa clave secreta para esta aplicación. Cópiala otra vez desde Configuración › Básica.' });
    if (codigo === 101 || codigo === 803 || codigo === 100) throw new ErrorDatosNumeroOficial({ appId: 'Meta no encuentra una aplicación con ese identificador. Revísalo en Configuración › Básica.' });
    throw new ErrorDatosNumeroOficial({ general: `Meta respondió ${r.status}${Number.isFinite(codigo) ? ` (código ${codigo})` : ''}. Vuelve a intentarlo en un momento.` });
  }
  const clave = texto(cuerpo.access_token);
  if (!clave) throw new ErrorDatosNumeroOficial({ general: 'Meta no confirmó la aplicación. Vuelve a intentarlo en un momento.' });
  try {
    const n = await fetch(`${graphUrl}/${appId}?fields=name`, {
      headers: { Authorization: `Bearer ${clave}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    return { appNombre: n.ok ? texto((await cuerpoDe(n)).name) : null };
  } catch {
    return { appNombre: null };
  }
}

/**
 * El App ID de Meta que tiene Chatwoot ahora (vacío si ninguno), leído de su página de entrada; null si no contesta.
 * Solo lectura, sin sesión.
 */
export async function appIdEnChatwoot(cuenta: Pick<CuentaChatwoot, 'baseUrl'>): Promise<string | null> {
  try {
    const r = await fetch(`${cuenta.baseUrl.replace(/\/+$/, '')}/app/login`, { headers: { Accept: 'text/html' }, redirect: 'manual', signal: AbortSignal.timeout(5_000) });
    if (!r.ok) return null;
    const m = /fbAppId:\s*'([0-9]*)'/.exec(await r.text());
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

/**
 * Suscribe la página a la aplicación con los campos de mensajes y `feed` (`POST /{page-id}/subscribed_apps`, con la clave
 * de la página en el cuerpo). Meta reemplaza la lista de campos de esa app, por eso van todos. Devuelve si Meta lo aceptó.
 */
export async function suscribirPagina(graphUrl: string, paginaId: string, clave: string): Promise<boolean> {
  try {
    const r = await fetch(`${graphUrl}/${paginaId}/subscribed_apps`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ subscribed_fields: CAMPOS_PAGINA, access_token: clave }).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/** El nombre de la bandeja nueva: «Facebook · <página>» o «Instagram · <cuenta>» (la convención). Pura. */
export function nombreDeBandeja(canal: 'facebook' | 'instagram', p: PruebaPaginaMeta): string {
  const base = canal === 'instagram' ? (p.instagramUsuario ? `@${p.instagramUsuario}` : p.paginaNombre) : p.paginaNombre;
  return `${canal === 'instagram' ? 'Instagram' : 'Facebook'} · ${base}`.slice(0, 80);
}

/**
 * Crea la bandeja de la página en Chatwoot y devuelve su id. Si Chatwoot no lo dice (su controlador traga los errores y
 * contesta sin cuerpo), se busca en sus bandejas por la página. Lanza si no quedó creada.
 */
export async function crearBandejaDePagina(cuenta: CuentaChatwoot, p: PruebaPaginaMeta, clave: string, nombre: string): Promise<number> {
  let creada: Obj = {};
  try {
    creada = await api(cuenta, '/callbacks/register_facebook_page', 'POST', { page_id: p.paginaId, page_access_token: clave, user_access_token: clave, inbox_name: nombre });
  } catch {
    creada = {};
  }
  const id = Number(creada.id);
  if (Number.isSafeInteger(id) && id > 0) return id;
  const r = await api(cuenta, '/inboxes');
  const b = (Array.isArray(r.payload) ? (r.payload as unknown[]).map(o) : []).find((x) => x.channel_type === CANAL_FACEBOOK && String(x.page_id ?? '') === p.paginaId);
  const encontrada = Number(b?.id);
  if (!Number.isSafeInteger(encontrada) || encontrada <= 0) throw new Error('Chatwoot no creó la bandeja');
  return encontrada;
}

/** Lo que sabe el CRM de una página (sin la clave). */
export interface PaginaDelCrm {
  paginaId: string;
  paginaNombre: string;
  instagramId: string | null;
  instagramUsuario: string | null;
  claveTermina: string;
  bandejaId: number | null;
  canal: 'facebook' | 'instagram' | null;
}

/**
 * Las cuentas de Facebook e Instagram: una por bandeja de Chatwoot de esos dos tipos (la fuente), con lo que sabe el CRM
 * de su página (por la bandeja que creó o por el id de la página o de Instagram), más las páginas del CRM que no tienen
 * bandeja (solo comentarios). `huerfanas`: las páginas que el CRM conectó con bandeja y cuya bandeja ya no está en
 * Chatwoot (la borraron allí). Pura.
 */
export function cuentasDesdeBandejas(
  bandejas: readonly Obj[],
  paginas: readonly PaginaDelCrm[],
  extra: (b: Obj) => Pick<CuentaMetaConexion, 'ia' | 'enlaceChatwoot'>,
): { cuentas: CuentaMetaConexion[]; huerfanas: PaginaDelCrm[] } {
  const usadas = new Set<string>();
  const cuentas: CuentaMetaConexion[] = [];
  const delTipo = bandejas
    .filter((b) => b.channel_type === CANAL_FACEBOOK || b.channel_type === CANAL_INSTAGRAM)
    .filter((b) => Number.isSafeInteger(Number(b.id)) && Number(b.id) > 0)
    .sort((a, b) => Number(a.id) - Number(b.id));
  for (const b of delTipo) {
    const id = Number(b.id);
    const esInstagram = b.channel_type === CANAL_INSTAGRAM;
    const paginaDeBandeja = texto(b.page_id);
    const instagramDeBandeja = texto(b.instagram_id);
    const p =
      paginas.find((x) => x.bandejaId === id) ??
      paginas.find((x) => (esInstagram ? !!instagramDeBandeja && x.instagramId === instagramDeBandeja : !!paginaDeBandeja && x.paginaId === paginaDeBandeja)) ??
      null;
    if (p) usadas.add(p.paginaId);
    const revisar = b.reauthorization_required === true;
    cuentas.push({
      id: String(id),
      canal: esInstagram ? 'instagram' : (p?.canal ?? 'facebook'),
      nombre: texto(b.name) ?? `Bandeja ${id}`,
      bandejaId: id,
      paginaId: paginaDeBandeja ?? p?.paginaId ?? null,
      instagramId: instagramDeBandeja ?? p?.instagramId ?? null,
      instagramUsuario: p?.instagramUsuario ?? null,
      estado: revisar ? 'revisar' : 'conectada',
      motivo: revisar ? 'Meta pide volver a conectar esta cuenta: quítala y conéctala otra vez con una clave nueva de la página.' : null,
      claveTermina: p?.claveTermina ?? null,
      origen: p && p.bandejaId === id ? 'crm' : 'chatwoot',
      ...extra(b),
    });
  }
  const huerfanas: PaginaDelCrm[] = [];
  for (const p of paginas) {
    if (usadas.has(p.paginaId)) continue;
    if (p.bandejaId !== null) {
      huerfanas.push(p);
      continue;
    }
    cuentas.push({
      id: `pagina-${p.paginaId}`,
      canal: p.canal ?? 'facebook',
      nombre: p.paginaNombre,
      bandejaId: null,
      paginaId: p.paginaId,
      instagramId: p.instagramId,
      instagramUsuario: p.instagramUsuario,
      estado: 'solo_comentarios',
      motivo: 'Solo responde comentarios: sus mensajes no llegan a Chatwoot. Quítala y conéctala otra vez para tener su bandeja.',
      claveTermina: p.claveTermina,
      origen: 'crm',
      ia: { disponible: false, encendida: null },
      enlaceChatwoot: null,
    });
  }
  return { cuentas, huerfanas };
}

/**
 * La clave de página que no vence, a partir de la clave de un USUARIO que administra la página: se cambia por una de larga
 * duración y se leen sus páginas. Con varias páginas hace falta `paginaId`; sin ella (o si no está), 422 con los nombres.
 * Lanza el 422 del campo `tokenPagina` o el 502 si Meta no contesta. Ninguna clave va en un mensaje.
 */
export async function claveDePaginaDesdeUsuario(graphUrl: string, app: { appId: string; secreto: string }, claveUsuario: string, paginaId: string | null): Promise<string> {
  let larga: string | null = null;
  try {
    const q = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: app.appId, client_secret: app.secreto, fb_exchange_token: claveUsuario });
    const r = await fetch(`${graphUrl}/oauth/access_token?${q.toString()}`, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
    larga = r.ok ? texto((await cuerpoDe(r)).access_token) : null;
    if (!r.ok) throw new ErrorDatosNumeroOficial({ tokenPagina: 'Meta no acepta esa clave con la aplicación guardada: genérala con la aplicación del negocio.' });
  } catch (e) {
    if (e instanceof ErrorDatosNumeroOficial) throw e;
    throw new ErrorMetaNoDisponible();
  }
  if (!larga) throw new ErrorDatosNumeroOficial({ tokenPagina: 'Meta no devolvió una clave de larga duración. Vuelve a intentarlo en un momento.' });
  let paginas: Obj[] = [];
  try {
    const r = await fetch(`${graphUrl}/me/accounts?fields=id,name,access_token&limit=100`, {
      headers: { Authorization: `Bearer ${larga}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    const cuerpo = await cuerpoDe(r);
    paginas = Array.isArray(cuerpo.data) ? (cuerpo.data as unknown[]).map(o) : [];
  } catch {
    throw new ErrorMetaNoDisponible();
  }
  const validas = paginas.filter((p) => typeof p.id === 'string' && /^\d{1,40}$/.test(p.id) && texto(p.access_token));
  if (validas.length === 0) throw new ErrorDatosNumeroOficial({ tokenPagina: 'Esa clave no administra ninguna página. Al generarla, elige la página y acepta todos los permisos.' });
  const elegida = paginaId ? validas.find((p) => p.id === paginaId) : validas.length === 1 ? validas[0] : undefined;
  if (!elegida) {
    const nombres = validas.map((p) => texto(p.name) ?? String(p.id)).slice(0, 10).join(', ');
    throw new ErrorDatosNumeroOficial({ tokenPagina: `Esa clave tiene varias páginas (${nombres}): elige cuál conectar.` });
  }
  return texto(elegida.access_token)!;
}
