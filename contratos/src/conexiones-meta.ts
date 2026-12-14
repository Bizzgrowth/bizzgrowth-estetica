import type { DetalleCampo } from './errores';
import { claveDeMeta } from './conexiones';

/**
 * Facebook e Instagram de punta a punta desde el CRM. El negocio pega en «Conexiones» los
 * datos de su aplicación de Meta y la clave de cada página, y el CRM hace el resto:
 *
 *  · La aplicación (`PUT /api/conexiones/meta/app`): el CRM comprueba el App ID y la clave secreta en Meta, los guarda
 *    cifrados y genera el texto de verificación del webhook. Chatwoot la recibe del CRM (la tarea programada del servidor,
 *    `chatwoot/configurar-meta.sh --desde-crm`): Chatwoot 4.17.1 no tiene una API para su configuración de instalación.
 *  · Las cuentas (`POST /api/conexiones/meta/cuentas`): con la clave de una página, el CRM la comprueba en Meta y crea la
 *    bandeja en Chatwoot (`register_facebook_page`, la misma llamada que hace el botón de Chatwoot). La lista sale de las
 *    bandejas de Chatwoot: lo que se conecta o se borra allí también aparece o desaparece aquí.
 *
 * Lo comparten la API (`backend/src/modulos/conexiones/`) y el panel.
 */

/** Lo que se ve de la aplicación de Meta guardada. Nunca la clave secreta: solo sus 4 últimos caracteres. */
export interface AppMetaConexion {
  configurada: boolean;
  /** Los 4 últimos dígitos del App ID («Guardada ••••1234»). */
  appIdFinal: string | null;
  /** El nombre de la aplicación, como lo dice Meta. */
  appNombre: string | null;
  secretoTermina: string | null;
  guardadaEn: string | null;
  guardadaPor: string | null;
  /**
   * Si Chatwoot ya tiene esta aplicación (el CRM lo mide en la página de entrada de Chatwoot, que publica el App ID):
   * `aplicada`, `pendiente` (la tarea del servidor la pasa en unos minutos) o `sin_dato` (Chatwoot no contestó).
   */
  chatwoot: 'aplicada' | 'pendiente' | 'sin_dato';
  /**
   * Lo que el negocio pega en su aplicación de Meta › Webhooks (página e Instagram): la dirección y el texto de
   * verificación que generó el CRM. `url` es null si falta la dirección pública del CRM. null sin aplicación.
   */
  webhook: { url: string | null; tokenVerificacion: string } | null;
}

/** El estado de una cuenta conectada, en palabras del negocio (`TEXTO_ESTADO_CUENTA_META`). */
export type EstadoCuentaMeta = 'conectada' | 'revisar' | 'sin_bandeja' | 'solo_comentarios';

export const TEXTO_ESTADO_CUENTA_META: Readonly<Record<EstadoCuentaMeta, string>> = {
  conectada: 'Conectada',
  revisar: 'Volver a conectar',
  sin_bandeja: 'No llega a Chatwoot',
  solo_comentarios: 'Solo comentarios',
};

/** Una cuenta de Facebook o Instagram: una bandeja de Chatwoot, con lo que sabe el CRM de su página. */
export interface CuentaMetaConexion {
  /** Lo que se usa en `DELETE /api/conexiones/meta/cuentas/:id`: el id de la bandeja o `pagina-<id>` sin bandeja. */
  id: string;
  canal: 'facebook' | 'instagram';
  nombre: string;
  bandejaId: number | null;
  /** La página de Facebook (si el CRM la conoce). */
  paginaId: string | null;
  /** El id de la cuenta profesional de Instagram (si lo hay). */
  instagramId: string | null;
  instagramUsuario: string | null;
  estado: EstadoCuentaMeta;
  /** Por qué no está «Conectada», en palabras del negocio (null si lo está). */
  motivo: string | null;
  /** Los 4 últimos caracteres de la clave de la página que guarda el CRM (null si se conectó solo en Chatwoot). */
  claveTermina: string | null;
  /** `crm`: se conectó aquí; `chatwoot`: se conectó en Chatwoot. */
  origen: 'crm' | 'chatwoot';
  /** La IA en los mensajes de esa bandeja: `disponible` = el CRM puede encenderla; `encendida` medido en Chatwoot. */
  ia: { disponible: boolean; encendida: boolean | null };
  enlaceChatwoot: string | null;
}

/** `PUT /api/conexiones/meta/app`. */
export interface EntradaAppMeta {
  appId: string;
  appSecret: string;
}

/**
 * `POST /api/conexiones/meta/cuentas`. `tokenPagina` puede ser la clave de la página o la del usuario que la administra
 * (la que da el «Explorador de la API Graph»): el CRM la cambia por la de la página, que no vence. Con varias páginas en
 * esa clave, `paginaId` dice cuál.
 */
export interface EntradaCuentaMeta {
  canal: 'facebook' | 'instagram';
  tokenPagina: string;
  paginaId?: string;
}

const APP_ID = /^\d{5,25}$/;
const APP_SECRETO = /^[0-9a-f]{32}$/;

function objeto(cuerpo: unknown): Record<string, unknown> | null {
  return cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
}

/** El App ID (solo números) y la clave secreta (32 caracteres de 0-9 y a-f, como la da Meta). Pura. */
export function validarEntradaAppMeta(cuerpo: unknown): { valor: EntradaAppMeta | null; detalles: DetalleCampo[] } {
  const o = objeto(cuerpo);
  if (!o) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const detalles: DetalleCampo[] = [];
  const appId = typeof o['appId'] === 'string' || typeof o['appId'] === 'number' ? String(o['appId']).replace(/\s+/g, '') : '';
  if (!APP_ID.test(appId)) detalles.push({ campo: 'appId', mensaje: 'Pega el identificador de la aplicación: solo números.' });
  const appSecret = typeof o['appSecret'] === 'string' ? o['appSecret'].trim().toLowerCase() : '';
  if (!APP_SECRETO.test(appSecret)) detalles.push({ campo: 'appSecret', mensaje: 'Pega la clave secreta completa: 32 letras y números, sin espacios.' });
  if (detalles.length) return { valor: null, detalles };
  return { valor: { appId, appSecret }, detalles };
}

/** El canal y la clave de la página (la misma limpieza que la clave de WhatsApp). Pura. */
export function validarEntradaCuentaMeta(cuerpo: unknown): { valor: EntradaCuentaMeta | null; detalles: DetalleCampo[] } {
  const o = objeto(cuerpo);
  if (!o) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const detalles: DetalleCampo[] = [];
  const canal = o['canal'];
  if (canal !== 'facebook' && canal !== 'instagram') detalles.push({ campo: 'canal', mensaje: 'Elige Facebook o Instagram.' });
  const tokenPagina = claveDeMeta(o['tokenPagina']);
  if (!tokenPagina) detalles.push({ campo: 'tokenPagina', mensaje: 'Pega la clave de acceso de la página completa, sin espacios.' });
  if (detalles.length) return { valor: null, detalles };
  return { valor: { canal: canal as 'facebook' | 'instagram', tokenPagina: tokenPagina! }, detalles };
}

/** Los 4 últimos dígitos de un App ID. Pura. */
export function finalDeAppId(appId: string | null | undefined): string | null {
  return appId && APP_ID.test(appId) ? appId.slice(-4) : null;
}
