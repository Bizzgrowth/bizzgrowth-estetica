import { createHmac, timingSafeEqual } from 'crypto';
import type { ModoComentarios, RedSocial } from '../../comun/contratos';
import { leerInterruptores } from '../chatwoot-botones/interruptores';
import { VERSION_GRAPH_CHATWOOT, type AppMetaGuardada } from './app-meta';

/**
 * lo que el equipo técnico pone en el `.env` del CRM para Instagram y Facebook (la
 * aplicación y las páginas las pega ahora el negocio en «Conexiones»; las variables quedan de respaldo). Todo apagado por
 * defecto; ningún valor se enseña en pantalla (solo si falta algo, en palabras del negocio).
 *
 *  · `CRM_REDES_DM` (`crm/bandejas-redes.ts`): los mensajes directos entran al CRM como leads.
 *  · `CRM_REDES_COMENTARIOS`: `apagado` (por defecto), `sombra` (se recibe, se busca la regla y se registra lo que se
 *    respondería, sin publicar nada) o `encendido` (se responde, si el negocio lo encendió para esa red).
 *  · `CRM_META_APP_SECRETO`: la clave secreta de la app de Meta; firma cada aviso (`X-Hub-Signature-256`). Sin ella, el
 *    receptor responde 503 y no lee nada.
 *  · `CRM_META_TOKEN_VERIFICACION`: el texto que se pone en «Verify Token» al suscribir el webhook en la app.
 *  · `CRM_META_TOKEN_PAGINA`: el token de acceso de la página (con permisos de comentarios y mensajes).
 *  · `CRM_META_PAGINA_ID` y `CRM_META_INSTAGRAM_ID`: la página y la cuenta profesional de Instagram (para no responder
 *    los comentarios propios y para las respuestas privadas).
 * estas tres las pone ahora el negocio en «Conexiones» (`conexiones_meta_pagina`); en el `.env` solo valen
 *    mientras no haya una página guardada allí (`configMeta`).
 *  · `CRM_META_GRAPH_VERSION`: la versión de la Graph API (`v27.0` en el ejemplo de la documentación de Meta consultada
 * ): se pone la que tenga la app el día que se conecte. Sin ella no se publica nada.
 *  · `CRM_REDES_BOT` (opcional): `bot[:equipo]` del asistente en Chatwoot para las bandejas de Instagram y Facebook. Sin
 *    ella, el bot y el equipo de la primera línea de `CRM_INTERRUPTORES_IA` (el mismo asistente de la línea con IA).
 */

export const VARIABLE_COMENTARIOS = 'CRM_REDES_COMENTARIOS';

export function modoComentarios(entorno: NodeJS.ProcessEnv = process.env): ModoComentarios {
  const v = (entorno[VARIABLE_COMENTARIOS] ?? '').trim().toLowerCase();
  return v === 'encendido' || v === 'sombra' ? v : 'apagado';
}

export interface ConfigMeta {
  appSecreto: string | null;
  tokenVerificacion: string | null;
  tokenPagina: string | null;
  paginaId: string | null;
  instagramId: string | null;
  version: string | null;
}

const ID = /^[0-9]{1,40}$/;
const VERSION = /^v[0-9]{1,3}\.[0-9]$/;

function limpio(v: string | undefined): string | null {
  const t = (v ?? '').trim();
  return t || null;
}

/** La página que conectó el negocio en «Conexiones» (`conexiones_meta_pagina`), ya descifrada. */
export interface PaginaMetaGuardada {
  paginaId: string;
  instagramId: string | null;
  clave: string;
}

/**
 * Lo que usa el CRM para hablar con Meta.: si el negocio conectó la página en «Conexiones», su clave, su página y
 * su Instagram mandan (`guardada`); las tres variables del `.env` (`CRM_META_TOKEN_PAGINA`, `CRM_META_PAGINA_ID`,
 * `CRM_META_INSTAGRAM_ID`) solo valen mientras no haya ninguna guardada.
 *
 * lo mismo con la aplicación: si el negocio la pegó en «Conexiones» (`app`), su clave secreta y el texto de
 * verificación que generó el CRM mandan sobre `CRM_META_APP_SECRETO` y `CRM_META_TOKEN_VERIFICACION`. La versión de la
 * Graph API, si `CRM_META_GRAPH_VERSION` no dice otra válida, es la misma que usa el CRM con Meta ({@link VERSION_GRAPH_CHATWOOT}):
 * ya no hay nada que dependa del equipo técnico.
 */
export function configMeta(entorno: NodeJS.ProcessEnv = process.env, guardada: PaginaMetaGuardada | null = null, app: AppMetaGuardada | null = null): ConfigMeta {
  const paginaId = guardada ? guardada.paginaId : limpio(entorno.CRM_META_PAGINA_ID);
  const instagramId = guardada ? guardada.instagramId : limpio(entorno.CRM_META_INSTAGRAM_ID);
  const version = limpio(entorno.CRM_META_GRAPH_VERSION);
  return {
    appSecreto: app ? app.secreto : limpio(entorno.CRM_META_APP_SECRETO),
    tokenVerificacion: app ? app.verificacion.crm : limpio(entorno.CRM_META_TOKEN_VERIFICACION),
    tokenPagina: guardada ? guardada.clave : limpio(entorno.CRM_META_TOKEN_PAGINA),
    paginaId: paginaId && ID.test(paginaId) ? paginaId : null,
    instagramId: instagramId && ID.test(instagramId) ? instagramId : null,
    version: version && VERSION.test(version) ? version : VERSION_GRAPH_CHATWOOT,
  };
}

/** Lo que falta de la aplicación de Meta, en palabras del negocio (la pega ella en «Conexiones»). Vacío si nada. */
export function faltaTecnicoMeta(c: ConfigMeta): string[] {
  return !c.appSecreto || !c.tokenVerificacion ? [FALTA_APP_META] : [];
}

const FALTA_APP_META = 'Pegar los datos de la aplicación de Meta en «Conexiones»';

/** Lo que falta para responder comentarios de esa red, en palabras del negocio (vacío si nada). */
export function faltaParaComentarios(red: RedSocial, c: ConfigMeta): string[] {
  // la clave y la página se conectan juntas en «Conexiones» (la página sale de la clave): una sola cosa que hacer.
  const falta: string[] = [];
  if (!c.appSecreto || !c.tokenVerificacion) falta.push(FALTA_APP_META);
  if (!c.tokenPagina || !c.paginaId) falta.push('Conectar la página de Facebook en «Conexiones»');
  if (red === 'instagram' && !c.instagramId) falta.push('La cuenta profesional de Instagram vinculada a la página');
  return falta;
}

/**
 * La firma de Meta: `X-Hub-Signature-256: sha256=<HMAC-SHA256 en hexadecimal del cuerpo exacto con la clave secreta de
 * la app>`. Compara en tiempo constante. Sin cuerpo crudo, sin cabecera o sin secreto: falso. Pura.
 */
export function firmaMetaValida(cuerpoCrudo: Buffer | string | undefined, cabecera: string | undefined, secreto: string | null): boolean {
  if (!secreto || cuerpoCrudo === undefined || !cabecera) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(cabecera.trim());
  if (!m) return false;
  const esperado = createHmac('sha256', secreto).update(typeof cuerpoCrudo === 'string' ? Buffer.from(cuerpoCrudo, 'utf8') : cuerpoCrudo).digest();
  const recibido = Buffer.from(m[1]!.toLowerCase(), 'hex');
  return recibido.length === esperado.length && timingSafeEqual(recibido, esperado);
}

/** El asistente en Chatwoot para las bandejas de las redes: `CRM_REDES_BOT` o la primera línea de `CRM_INTERRUPTORES_IA`. */
export function botDeRedes(entorno: NodeJS.ProcessEnv = process.env): { botId: number; equipo?: number } | null {
  const propio = /^\s*(\d+)\s*(?::\s*(\d+)\s*)?$/.exec(entorno.CRM_REDES_BOT ?? '');
  if (propio) return { botId: Number(propio[1]), ...(propio[2] ? { equipo: Number(propio[2]) } : {}) };
  try {
    const primera = leerInterruptores(entorno.CRM_INTERRUPTORES_IA)[0];
    return primera ? { botId: primera.botId, ...(primera.equipo ? { equipo: primera.equipo } : {}) } : null;
  } catch {
    return null;
  }
}
