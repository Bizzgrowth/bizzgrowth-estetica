import type { PublicacionRed, RedSocial } from '../../comun/contratos';
import { configMeta, type ConfigMeta } from './entorno-redes';

/**
 * las dos respuestas a un comentario por la Graph API de Meta (Meta ya es destinataria de los datos; no es
 * un proveedor nuevo). Documentación de Meta consultada:
 *  · Respuesta pública. Facebook: `POST /{comment-id}/comments` con `message` (token de la página con
 *    `pages_manage_engagement`, `graph-api/reference/object/comments`). Instagram: `POST /{ig-comment-id}/replies` con
 *    `message` (`instagram_basic`, `instagram_manage_comments`, `ig-comment/replies`).
 *  · Respuesta privada (un solo mensaje por comentario, en los 7 días siguientes). Facebook: `POST /{page-id}/messages`
 *    con `recipient.comment_id` y `message` (`pages_messaging`, `messenger-platform/discovery/private-replies`).
 *    Instagram: `POST /{ig-id}/messages` con `recipient.comment_id` y `message.text`, con el token de la página
 *    (`instagram_manage_messages`, `instagram-platform/private-replies`).
 * El token va en el cuerpo (`access_token`), nunca en la URL ni en el registro. Plazo corto. Lanza con el código de Meta
 * (sin el token) si no responde 2xx.
 */
export interface PuertoGraph {
  /** `cuentaRed` es la página o la cuenta de Instagram donde se comentó: se responde con la clave de SU página. */
  responderPublico(red: RedSocial, comentarioId: string, texto: string, cuentaRed?: string | null): Promise<void>;
  responderPrivado(red: RedSocial, comentarioId: string, texto: string, cuentaRed?: string | null): Promise<void>;
  /** las publicaciones recientes de una cuenta (para limitar una regla). Opcional: los dobles de prueba no la traen. */
  publicaciones?(red: RedSocial, cuentaRed: string): Promise<PublicacionRed[]>;
}

export const PLAZO_GRAPH_MS = 8_000;

export class ClienteGraph implements PuertoGraph {
  constructor(private readonly config: (cuentaRed?: string | null) => ConfigMeta = () => configMeta()) {}

  async responderPublico(red: RedSocial, comentarioId: string, texto: string, cuentaRed?: string | null): Promise<void> {
    await this.llamar(this.config(cuentaRed), red === 'instagram' ? `${comentarioId}/replies` : `${comentarioId}/comments`, { message: texto });
  }

  async responderPrivado(red: RedSocial, comentarioId: string, texto: string, cuentaRed?: string | null): Promise<void> {
    const c = this.config(cuentaRed);
    const desde = red === 'instagram' ? c.instagramId : c.paginaId;
    if (!desde) throw new Error(`falta el id de ${red === 'instagram' ? 'la cuenta de Instagram' : 'la página'}`);
    await this.llamar(c, `${desde}/messages`, { recipient: { comment_id: comentarioId }, message: { text: texto } });
  }

  /**
   * las 25 publicaciones más recientes de la cuenta, en SOLO LECTURA. Facebook: `GET /{page-id}/posts` (`id`,
   * `message`, `permalink_url`, `created_time`); Instagram: `GET /{ig-id}/media` (`id`, `caption`, `permalink`,
   * `timestamp`), con la clave de la página en la cabecera. Solo el comienzo del texto.
   */
  async publicaciones(red: RedSocial, cuentaRed: string): Promise<PublicacionRed[]> {
    const c = this.config(cuentaRed);
    if (!c.tokenPagina || !c.version) throw new Error('falta la conexión con Meta');
    const campos = red === 'instagram' ? 'id,caption,permalink,timestamp' : 'id,message,permalink_url,created_time';
    const ruta = red === 'instagram' ? `${cuentaRed}/media` : `${cuentaRed}/posts`;
    const r = await fetch(`https://graph.facebook.com/${c.version}/${ruta}?fields=${campos}&limit=25`, {
      headers: { Authorization: `Bearer ${c.tokenPagina}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(PLAZO_GRAPH_MS),
    });
    if (!r.ok) throw new Error(`Meta respondió ${r.status}`);
    const datos = ((await r.json()) as { data?: unknown }).data;
    return (Array.isArray(datos) ? datos : []).flatMap((crudo): PublicacionRed[] => {
      const d = (crudo && typeof crudo === 'object' ? crudo : {}) as Record<string, unknown>;
      const id = typeof d['id'] === 'string' && /^[0-9_]{1,120}$/.test(d['id']) ? d['id'] : null;
      if (!id) return [];
      const texto = String((red === 'instagram' ? d['caption'] : d['message']) ?? '').replace(/\s+/g, ' ').trim();
      const enlace = String((red === 'instagram' ? d['permalink'] : d['permalink_url']) ?? '');
      const fecha = String((red === 'instagram' ? d['timestamp'] : d['created_time']) ?? '');
      return [{ id, red, cuenta: cuentaRed, texto: texto ? texto.slice(0, 120) : null, enlace: /^https:\/\//.test(enlace) ? enlace : null, fecha: fecha || null }];
    });
  }

  private async llamar(c: ConfigMeta, ruta: string, cuerpo: Record<string, unknown>): Promise<void> {
    if (!c.tokenPagina || !c.version) throw new Error('falta la conexión con Meta');
    const r = await fetch(`https://graph.facebook.com/${c.version}/${ruta}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...cuerpo, access_token: c.tokenPagina }),
      redirect: 'error',
      signal: AbortSignal.timeout(PLAZO_GRAPH_MS),
    });
    if (r.ok) return;
    let codigo = '';
    try {
      const e = ((await r.json()) as { error?: { code?: unknown; error_subcode?: unknown; message?: unknown } }).error ?? {};
      codigo = `${e.code ?? ''}${e.error_subcode ? `/${e.error_subcode}` : ''}: ${String(e.message ?? '').slice(0, 160)}`;
    } catch {
      // Sin cuerpo legible: solo el estado.
    }
    throw new Error(`Meta respondió ${r.status}${codigo ? ` (${codigo})` : ''}`);
  }
}
