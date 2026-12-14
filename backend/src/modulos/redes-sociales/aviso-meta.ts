import type { RedSocial } from '../../comun/contratos';
import type { ConfigMeta } from './entorno-redes';

/**
 * los comentarios nuevos que trae un aviso de Meta (webhook), ya leídos. Fuentes (documentación de Meta consultada
 * ):
 *  · Página, campo `feed` (`graph-api/webhooks/reference/page`): `object: 'page'`, `entry[].id` = la página,
 *    `changes[].field = 'feed'` y `value` con `item` (`comment`), `verb` (`add`, `edited`, `remove`…), `comment_id`,
 *    `post_id`, `parent_id`, `message` y `from { id, name }`.
 *  · Instagram, campo `comments` (`instagram-platform/webhooks/examples`): `object: 'instagram'`, `entry[].id` = la cuenta
 *    profesional, `changes[].field = 'comments'` y `value` con `comment_id` (o `id` en «Business Login for
 *    Instagram»), `text`, `from { id, username }`, `parent_id` y `media { id, media_product_type }`.
 * Solo los comentarios NUEVOS (`verb: add` en la página). Todo lo demás (reacciones, publicaciones, ediciones, borrados,
 * menciones) se descarta sin leerlo. Nada de esto sale del proceso: el nombre de quien comenta no se guarda. Pura.
 */
export interface ComentarioRecibido {
  red: RedSocial;
  /** El id del comentario en Meta (solo dígitos y «_»). */
  comentarioId: string;
  /** El id de quien comentó en esa red. */
  autorId: string | null;
  /** El comentario es de la propia página o cuenta (una respuesta nuestra, o alguien del equipo): nunca se responde. */
  propio: boolean;
  /** Lo que escribió (solo en memoria, para buscar la regla). */
  texto: string;
  /** Es la respuesta a otro comentario (un hilo): también se mira. */
  respuesta: boolean;
  /** la cuenta donde se comentó (`entry[].id`: la página o la cuenta de Instagram). */
  cuentaRed: string | null;
  /** la publicación (Facebook: `post_id`; Instagram: `media.id`). */
  publicacionId: string | null;
}

const ID_COMENTARIO = /^[0-9_]{1,120}$/;
const ID = /^[0-9]{1,40}$/;

const obj = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const lista = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const cadena = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : typeof x === 'number' ? String(x) : null);

/** Tope de comentarios por aviso: un aviso enorme no ocupa al CRM más de la cuenta. */
export const COMENTARIOS_POR_AVISO_MAX = 50;

export function comentariosDelAviso(cuerpo: unknown, c: Pick<ConfigMeta, 'paginaId' | 'instagramId'>): ComentarioRecibido[] {
  const raiz = obj(cuerpo);
  const red: RedSocial | null = raiz['object'] === 'page' ? 'facebook' : raiz['object'] === 'instagram' ? 'instagram' : null;
  if (!red) return [];
  const salida: ComentarioRecibido[] = [];
  for (const e of lista(raiz['entry'])) {
    const entrada = obj(e);
    const cuentaRed = cadena(entrada['id']);
    const propia = red === 'facebook' ? c.paginaId : c.instagramId;
    for (const cambio of lista(entrada['changes'])) {
      const ch = obj(cambio);
      const v = obj(ch['value']);
      let comentarioId: string | null = null;
      let texto: string | null = null;
      let publicacion: string | null = null;
      if (red === 'facebook') {
        if (ch['field'] !== 'feed' || v['item'] !== 'comment' || v['verb'] !== 'add') continue;
        comentarioId = cadena(v['comment_id']);
        texto = cadena(v['message']);
        publicacion = cadena(v['post_id']);
      } else {
        if (ch['field'] !== 'comments') continue;
        comentarioId = cadena(v['comment_id']) ?? cadena(v['id']);
        texto = cadena(v['text']);
        publicacion = cadena(obj(v['media'])['id']);
      }
      if (!comentarioId || !ID_COMENTARIO.test(comentarioId)) continue;
      const autor = cadena(obj(v['from'])['id']);
      const autorId = autor && ID.test(autor) ? autor : null;
      salida.push({
        red,
        comentarioId,
        autorId,
        propio: autorId !== null && (autorId === cuentaRed || (propia !== null && autorId === propia)),
        texto: (texto ?? '').slice(0, 2_000),
        respuesta: cadena(v['parent_id']) !== null && cadena(v['parent_id']) !== cadena(v['post_id']),
        cuentaRed: cuentaRed && ID.test(cuentaRed) ? cuentaRed : null,
        publicacionId: publicacion && ID_COMENTARIO.test(publicacion) ? publicacion : null,
      });
      if (salida.length >= COMENTARIOS_POR_AVISO_MAX) return salida;
    }
  }
  return salida;
}
